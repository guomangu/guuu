#!/usr/bin/env python3
"""Prepare local media for a Peergos library without changing source files.

Only the standard library is required. ffprobe and ffmpeg are optional system
programs needed for video conversion and subtitle extraction.
"""

from __future__ import annotations

import argparse
import contextlib
import hashlib
import json
import math
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import uuid
from datetime import date, datetime, timezone
from pathlib import Path
from pathlib import PurePosixPath
from typing import Any, Callable, Iterable, Iterator, Mapping

try:
    import fcntl
except ImportError:  # pragma: no cover - unavailable on Windows
    fcntl = None


TMDB_API = "https://api.themoviedb.org/3"
TMDB_IMAGES = "https://image.tmdb.org"
TMDB_ATTRIBUTION = "This product uses the TMDB API but is not endorsed or certified by TMDB."
USER_AGENT = "guuu-media-ingest/1.0"
HTTP_TIMEOUT = 20
PROCESS_TIMEOUT = 60 * 60 * 2
DEFAULT_FFMPEG_MEMORY_LIMIT_BYTES = 1024 * 1024**2
MIN_FFMPEG_MEMORY_LIMIT_BYTES = 256 * 1024**2
MAX_FFMPEG_MEMORY_LIMIT_BYTES = 2 * 1024**3
DEFAULT_FFMPEG_CPU_QUOTA_PERCENT = 30
MAX_FFMPEG_CPU_QUOTA_PERCENT = 30
CPU_BUDGET_SAMPLE_INTERVAL_SECONDS = 5.0
CPU_BUDGET_START_WAIT_SECONDS = 30.0
CPU_BUDGET_PAUSE_QUOTA_PERCENT = 1
DEFAULT_FFMPEG_HOST_MIN_AVAILABLE_BYTES = 1024 * 1024**2
MIN_FFMPEG_HOST_MIN_AVAILABLE_BYTES = 512 * 1024**2
MAX_FFMPEG_HOST_MIN_AVAILABLE_BYTES = 4 * 1024**3
HOST_MEMORY_CHECK_INTERVAL_SECONDS = 1
MAX_FFPROBE_STDOUT_BYTES = 16 * 1024**2
MAX_FFMPEG_STDERR_BYTES = 2 * 1024**2
PROCESS_PIPE_READ_BYTES = 64 * 1024
_RETAINED_MEDIA_LOCK_FDS: list[int] = []
_ENV_FILE_UNSET = object()

# These are safe defaults for modest workstations. Hard bounds prevent an
# accidental .env value from removing the resource limits altogether.
MEDIA_LIMIT_SPECS = {
    "MEDIA_FFMPEG_THREADS": (1, 1, 2),
    "MEDIA_FFMPEG_CPU_QUOTA_PERCENT": (
        DEFAULT_FFMPEG_CPU_QUOTA_PERCENT,
        1,
        MAX_FFMPEG_CPU_QUOTA_PERCENT,
    ),
    "MEDIA_FFMPEG_TIMEOUT_SECONDS": (PROCESS_TIMEOUT, 60, 60 * 60 * 4),
    "MEDIA_FFMPEG_MEMORY_LIMIT_BYTES": (
        DEFAULT_FFMPEG_MEMORY_LIMIT_BYTES,
        MIN_FFMPEG_MEMORY_LIMIT_BYTES,
        MAX_FFMPEG_MEMORY_LIMIT_BYTES,
    ),
    "MEDIA_FFMPEG_HOST_MIN_AVAILABLE_BYTES": (
        DEFAULT_FFMPEG_HOST_MIN_AVAILABLE_BYTES,
        MIN_FFMPEG_HOST_MIN_AVAILABLE_BYTES,
        MAX_FFMPEG_HOST_MIN_AVAILABLE_BYTES,
    ),
    "MEDIA_MAX_INPUT_BYTES": (20 * 1024**3, 1024**2, 100 * 1024**3),
    "MEDIA_MAX_OUTPUT_BYTES": (30 * 1024**3, 1024**2, 120 * 1024**3),
}


class IngestError(Exception):
    """An expected, safe-to-display ingestion failure."""


def load_media_limits(*, environ: dict[str, str] | None = None,
                      env_file: Path | str | None | object = _ENV_FILE_UNSET) -> dict[str, int]:
    """Load only the non-secret media resource keys from .env and the process.

    The process environment takes precedence. This deliberately does not use a
    shell, expand values, or print configuration contents.
    """
    if env_file is _ENV_FILE_UNSET:
        env_path: Path | None = Path(__file__).resolve().with_name(".env")
    elif env_file is None:
        env_path = None
    else:
        env_path = Path(env_file)

    raw_values: dict[str, str] = {}
    if env_path is not None:
        try:
            for line in env_path.read_text(encoding="utf-8").splitlines():
                stripped = line.strip()
                if not stripped or stripped.startswith("#") or "=" not in stripped:
                    continue
                key, value = stripped.split("=", 1)
                key = key.strip()
                if key in MEDIA_LIMIT_SPECS:
                    raw_values[key] = value.strip()
        except FileNotFoundError:
            pass
        except OSError:
            raise IngestError("Could not read the media resource settings file.") from None

    process_values = os.environ if environ is None else environ
    raw_values.update({key: str(process_values[key]).strip()
                       for key in MEDIA_LIMIT_SPECS if key in process_values})

    limits: dict[str, int] = {}
    for key, (default, minimum, maximum) in MEDIA_LIMIT_SPECS.items():
        raw = raw_values.get(key, str(default))
        if not re.fullmatch(r"[0-9]+", raw):
            raise IngestError(f"{key} must be a positive whole number.")
        value = int(raw)
        if not minimum <= value <= maximum:
            raise IngestError(f"{key} is outside its supported safe range.")
        limits[key] = value
    return limits


def available_cpu_ids() -> frozenset[int]:
    """Return the CPU IDs both visible to /proc/stat and allowed by process affinity."""
    affinity_reader = getattr(os, "sched_getaffinity", None)
    if affinity_reader is not None:
        try:
            raw_ids = affinity_reader(0)
            cpu_ids = frozenset(raw_ids)
        except (OSError, NotImplementedError, TypeError, ValueError):
            raise IngestError("Could not determine the process CPU affinity; media work was not allowed to continue.") from None
        if (not cpu_ids or any(isinstance(cpu_id, bool) or not isinstance(cpu_id, int) or cpu_id < 0
                               for cpu_id in cpu_ids)):
            raise IngestError("The process CPU affinity mask is invalid; media work was not allowed to continue.")
        return cpu_ids

    # Platforms without sched_getaffinity have no narrower process affinity API.
    try:
        count = os.cpu_count()
    except (OSError, NotImplementedError):
        count = None
    if isinstance(count, bool) or not isinstance(count, int) or count <= 0:
        raise IngestError("Could not determine available CPU capacity; media work was not allowed to continue.")
    return frozenset(range(count))


def parse_proc_stat_counters(
    text: str, cpu_ids: Iterable[int] | None = None,
) -> dict[int, tuple[int, int]]:
    """Parse per-CPU total/idle ticks, optionally selecting only affinity CPU IDs.

    Aggregate ``cpu`` is deliberately ignored: multiplying its host-wide idle
    fraction by a narrower process affinity can overstate capacity available to
    a process pinned to busy CPUs.
    """
    wanted: frozenset[int] | None = None
    if cpu_ids is not None:
        wanted = frozenset(cpu_ids)
        if (not wanted or any(isinstance(cpu_id, bool) or not isinstance(cpu_id, int) or cpu_id < 0
                              for cpu_id in wanted)):
            raise ValueError("CPU IDs must be a non-empty set of non-negative integers")

    parsed: dict[int, tuple[int, int]] = {}
    for line in text.splitlines():
        fields = line.split()
        if not fields or not re.fullmatch(r"cpu[0-9]+", fields[0]):
            continue
        cpu_id = int(fields[0][3:])
        if wanted is not None and cpu_id not in wanted:
            continue
        if cpu_id in parsed or len(fields) < 5 or any(not field.isdecimal() for field in fields[1:]):
            raise ValueError(f"/proc/stat counters for cpu{cpu_id} are malformed")
        counters = [int(field) for field in fields[1:9]]
        total_ticks = sum(counters)
        idle_ticks = counters[3] + (counters[4] if len(counters) > 4 else 0)
        if total_ticks <= 0 or idle_ticks > total_ticks:
            raise ValueError(f"/proc/stat counters for cpu{cpu_id} are invalid")
        parsed[cpu_id] = (total_ticks, idle_ticks)

    expected = wanted if wanted is not None else frozenset(parsed)
    if not expected or set(parsed) != set(expected):
        raise ValueError("/proc/stat is missing one or more CPUs allowed by the process affinity")
    return {cpu_id: parsed[cpu_id] for cpu_id in sorted(expected)}


def read_proc_stat_counters(
    path: Path | str = "/proc/stat", cpu_ids: Iterable[int] | None = None,
) -> dict[int, tuple[int, int]]:
    try:
        selected_ids = available_cpu_ids() if cpu_ids is None else frozenset(cpu_ids)
        return parse_proc_stat_counters(Path(path).read_text(encoding="ascii"), selected_ids)
    except (OSError, UnicodeError, ValueError):
        raise IngestError("Could not sample CPU availability for the current affinity; media work was not allowed to continue.") from None


def cpu_idle_fraction(
    previous: Mapping[int, tuple[int, int]], current: Mapping[int, tuple[int, int]],
) -> float:
    """Compute idle fraction only across the same CPUs selected by process affinity."""
    if not previous or set(previous) != set(current):
        raise ValueError("CPU samples do not cover the same affinity mask")
    total_delta = 0
    idle_delta = 0
    for cpu_id in previous:
        previous_counters = previous[cpu_id]
        current_counters = current[cpu_id]
        if (len(previous_counters) != 2 or len(current_counters) != 2
                or any(isinstance(value, bool) or not isinstance(value, int)
                       for value in (*previous_counters, *current_counters))
                or min(*previous_counters, *current_counters) < 0):
            raise ValueError("CPU counter samples must be non-negative integer pairs")
        cpu_total_delta = current_counters[0] - previous_counters[0]
        cpu_idle_delta = current_counters[1] - previous_counters[1]
        if cpu_total_delta <= 0 or cpu_idle_delta < 0 or cpu_idle_delta > cpu_total_delta:
            raise ValueError("CPU counter samples did not advance monotonically")
        total_delta += cpu_total_delta
        idle_delta += cpu_idle_delta
    return idle_delta / total_delta


def available_cpu_count() -> int:
    """Return the number of online CPUs allowed by the current process affinity."""
    return len(available_cpu_ids())


def compute_cpu_quota_percent(idle_fraction: float, available_cpus: int,
                              hard_cap_percent: int = DEFAULT_FFMPEG_CPU_QUOTA_PERCENT) -> int:
    """Use at most 30% of sampled free CPU, capped at 30% of one core."""
    if (isinstance(idle_fraction, bool) or not isinstance(idle_fraction, (int, float))
            or not math.isfinite(idle_fraction) or not 0 <= idle_fraction <= 1):
        raise ValueError("idle_fraction must be finite and between zero and one")
    if isinstance(available_cpus, bool) or not isinstance(available_cpus, int) or available_cpus <= 0:
        raise ValueError("available_cpus must be a positive integer")
    if (isinstance(hard_cap_percent, bool) or not isinstance(hard_cap_percent, int)
            or not 1 <= hard_cap_percent <= MAX_FFMPEG_CPU_QUOTA_PERCENT):
        raise ValueError("hard_cap_percent is outside the safe range")
    return max(0, min(hard_cap_percent, math.floor(idle_fraction * available_cpus * 30)))


def wait_for_initial_cpu_budget(
    hard_cap_percent: int, *,
    cpu_stat_reader: Callable[[], dict[int, tuple[int, int]]] = read_proc_stat_counters,
    available_cpu_count_provider: Callable[[], int] = available_cpu_count,
    sleeper: Callable[[float], None] = time.sleep,
    sample_interval_seconds: float = CPU_BUDGET_SAMPLE_INTERVAL_SECONDS,
    timeout_seconds: float | None = CPU_BUDGET_START_WAIT_SECONDS,
    headroom_check: Callable[[], None] | None = None,
) -> tuple[int, dict[int, tuple[int, int]]]:
    """Wait outside any scope until a synthetic-testable affinity sample grants CPU."""
    if (isinstance(hard_cap_percent, bool) or not isinstance(hard_cap_percent, int)
            or not 1 <= hard_cap_percent <= MAX_FFMPEG_CPU_QUOTA_PERCENT):
        raise IngestError("The configured CPU budget is outside its safe range.")
    if (isinstance(sample_interval_seconds, bool) or not isinstance(sample_interval_seconds, (int, float))
            or not math.isfinite(sample_interval_seconds) or sample_interval_seconds <= 0
            or (timeout_seconds is not None and (
                isinstance(timeout_seconds, bool) or not isinstance(timeout_seconds, (int, float))
                or not math.isfinite(timeout_seconds) or timeout_seconds <= 0
            ))):
        raise IngestError("The adaptive CPU sampling interval or startup timeout is invalid.")
    try:
        cpu_count = available_cpu_count_provider()
        baseline = cpu_stat_reader()
        if cpu_count != len(baseline):
            raise ValueError("The process affinity and sampled CPU IDs differ")
        sample_count = None if timeout_seconds is None else max(1, math.ceil(timeout_seconds / sample_interval_seconds))
        sample_index = 0
        while sample_count is None or sample_index < sample_count:
            wait_seconds = (sample_interval_seconds if timeout_seconds is None else
                            min(sample_interval_seconds, timeout_seconds - sample_index * sample_interval_seconds))
            if wait_seconds > 0:
                sleeper(wait_seconds)
            current = cpu_stat_reader()
            if len(current) != cpu_count:
                raise ValueError("The process affinity changed during CPU sampling")
            idle_fraction = cpu_idle_fraction(baseline, current)
            budget = compute_cpu_quota_percent(idle_fraction, cpu_count, hard_cap_percent)
            if budget > 0:
                if headroom_check is not None:
                    headroom_check()
                return budget, current
            baseline = current
            sample_index += 1
            if headroom_check is not None:
                headroom_check()
    except (OSError, ValueError, TypeError) as error:
        raise IngestError("Could not calculate a safe initial CPU budget; media work was not started.") from error
    raise IngestError("No free CPU budget became available before the media startup timeout.")


def check_input_size(source: Path, maximum: int) -> int:
    try:
        size = source.stat().st_size
    except OSError:
        raise IngestError("Input must be an existing regular file.") from None
    if not source.is_file():
        raise IngestError("Input must be an existing regular file.")
    if size > maximum:
        raise IngestError("Input exceeds MEDIA_MAX_INPUT_BYTES; no conversion was started.")
    return size


def read_host_mem_available_bytes(meminfo_path: Path | str = Path("/proc/meminfo")) -> int:
    """Read MemAvailable in bytes; reject missing or malformed host telemetry."""
    try:
        lines = Path(meminfo_path).read_text(encoding="ascii").splitlines()
    except (OSError, UnicodeError):
        raise IngestError("Could not read host memory telemetry; the media process was not allowed to continue.") from None
    matches = [line.split() for line in lines if line.startswith("MemAvailable:")]
    if (
        len(matches) != 1
        or len(matches[0]) != 3
        or matches[0][0] != "MemAvailable:"
        or matches[0][2] != "kB"
        or not matches[0][1].isdecimal()
    ):
        raise IngestError("Host MemAvailable telemetry is missing or malformed; the media process was not allowed to continue.")
    kibibytes = int(matches[0][1])
    available = kibibytes * 1024
    if available <= 0:
        raise IngestError("Host MemAvailable telemetry is not positive; the media process was not allowed to continue.")
    return available


def check_host_memory_headroom(memory_limit_bytes: int, reserve_bytes: int) -> int:
    """Require enough available host RAM for the job cap plus a free-memory reserve."""
    if (
        isinstance(memory_limit_bytes, bool)
        or not isinstance(memory_limit_bytes, int)
        or not MIN_FFMPEG_MEMORY_LIMIT_BYTES <= memory_limit_bytes <= MAX_FFMPEG_MEMORY_LIMIT_BYTES
    ):
        raise IngestError("The configured FFmpeg memory ceiling is outside its supported safe range; no media process was started.")
    if (
        isinstance(reserve_bytes, bool)
        or not isinstance(reserve_bytes, int)
        or not MIN_FFMPEG_HOST_MIN_AVAILABLE_BYTES <= reserve_bytes <= MAX_FFMPEG_HOST_MIN_AVAILABLE_BYTES
    ):
        raise IngestError("The configured host memory reserve is outside its supported safe range; no media process was started.")
    available = read_host_mem_available_bytes()
    required = memory_limit_bytes + reserve_bytes
    if available < required:
        raise IngestError(
            f"Host MemAvailable is {available} bytes; the FFmpeg ceiling plus reserve requires {required} bytes. "
            "No media process was started."
        )
    return available


class _TrustedHostRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Allow HTTPS redirects only when the destination stays on the same host."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        source = urllib.parse.urlsplit(req.full_url)
        target = urllib.parse.urlsplit(newurl)
        if (source.scheme != "https" or target.scheme != "https" or
                source.hostname != target.hostname or source.port != target.port or
                target.username is not None or target.password is not None):
            return None
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _trusted_host_opener(hostname: str):
    opener = urllib.request.build_opener(_TrustedHostRedirectHandler)

    def open_request(request, *, timeout):
        initial = urllib.parse.urlsplit(request.full_url)
        if (initial.scheme != "https" or initial.hostname != hostname or initial.port not in (None, 443) or
                initial.username is not None or initial.password is not None):
            raise IngestError("Refusing a request outside the official TMDb host.")
        return opener.open(request, timeout=timeout)

    return open_request


def _response_stays_on_host(response: Any, requested_url: str, hostname: str) -> bool:
    geturl = getattr(response, "geturl", None)
    final_url = geturl() if callable(geturl) else requested_url
    parsed = urllib.parse.urlsplit(final_url)
    return (parsed.scheme == "https" and parsed.hostname == hostname and parsed.port in (None, 443)
            and parsed.username is None and parsed.password is None)


def safe_name(value: str, *, fallback: str = "Untitled", limit: int = 120) -> str:
    """Return a portable single path component with no traversal characters."""
    value = unicodedata.normalize("NFKC", str(value or ""))
    value = "".join(" " if unicodedata.category(char).startswith("C") else char for char in value)
    value = re.sub(r"[\\/:*?\"<>|]+", " ", value)
    value = re.sub(r"\s+", " ", value).strip(" .")
    if value in {"", ".", ".."}:
        value = fallback
    return value[:limit].rstrip(" .") or fallback


def ensure_destination(root: Path, parts: list[str], filename: str) -> Path:
    root = root.expanduser().resolve()
    destination = root.joinpath(*(safe_name(part) for part in parts), safe_name(filename))
    try:
        # Resolve existing symlink parents before asserting containment.
        destination.resolve(strict=False).relative_to(root)
    except ValueError as exc:
        raise IngestError("Destination escaped the selected output directory.") from exc
    return destination


def validate_year(year: int | None) -> int | None:
    if year is not None and not 1800 <= year <= 2200:
        raise IngestError("Year must be between 1800 and 2200.")
    return year


def _temp_path(destination: Path) -> Path:
    destination.parent.mkdir(parents=True, exist_ok=True)
    return destination.with_name(f".{destination.stem}.part-{uuid.uuid4().hex}{destination.suffix}")


@contextlib.contextmanager
def _music_stage_lock(album_dir: Path) -> Iterator[None]:
    """Serialize complete music staging transactions for one canonical album directory."""
    if fcntl is None:
        raise IngestError("Music staging requires POSIX file locking; no files were staged.")
    try:
        canonical_album = album_dir.resolve(strict=False)
    except OSError:
        raise IngestError("Could not resolve the music album output directory.") from None
    key = hashlib.sha256(os.fsencode(str(canonical_album))).hexdigest()
    lock_path = Path(tempfile.gettempdir()) / f"guuu-music-stage-{os.getuid()}-{key}.lock"
    flags = os.O_RDWR | os.O_CREAT | getattr(os, "O_CLOEXEC", 0) | getattr(os, "O_NOFOLLOW", 0)
    lock_fd: int | None = None
    try:
        lock_fd = os.open(lock_path, flags, 0o600)
        details = os.fstat(lock_fd)
        if not stat.S_ISREG(details.st_mode) or details.st_uid != os.getuid() or details.st_nlink != 1:
            raise IngestError("Refusing an unsafe music staging lock file.")
        os.fchmod(lock_fd, 0o600)
        fcntl.flock(lock_fd, fcntl.LOCK_EX)
    except OSError:
        if lock_fd is not None:
            os.close(lock_fd)
        raise IngestError("Could not safely lock the music album for staging.") from None
    except IngestError:
        if lock_fd is not None:
            os.close(lock_fd)
        raise
    try:
        yield
    finally:
        try:
            fcntl.flock(lock_fd, fcntl.LOCK_UN)
        finally:
            os.close(lock_fd)


def finalize_no_clobber(temporary: Path, destination: Path) -> None:
    """Atomically create destination and refuse to replace any existing file."""
    try:
        os.link(temporary, destination)
    except FileExistsError as exc:
        raise IngestError(f"Refusing to overwrite existing file: {destination}") from exc
    except OSError as exc:
        raise IngestError(f"Could not safely finalize output: {destination}") from exc
    finally:
        try:
            temporary.unlink(missing_ok=True)
        except OSError:
            pass


def atomic_write(destination: Path, data: bytes) -> None:
    temporary = _temp_path(destination)
    try:
        with temporary.open("xb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        finalize_no_clobber(temporary, destination)
    finally:
        temporary.unlink(missing_ok=True)


def atomic_replace(destination: Path, data: bytes) -> None:
    """Atomically replace a validated sidecar without exposing partial JSON."""
    temporary = _temp_path(destination)
    try:
        with temporary.open("xb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, destination)
        try:
            directory_fd = os.open(destination.parent, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
        except OSError:
            return
        try:
            try:
                os.fsync(directory_fd)
            except OSError:
                # The atomic rename has already succeeded; do not make the caller
                # remove the new audio file while its sidecar now references it.
                pass
        finally:
            try:
                os.close(directory_fd)
            except OSError:
                pass
    finally:
        temporary.unlink(missing_ok=True)


def tmdb_request(path: str, api_key: str, params: dict[str, str] | None = None,
                 *, opener: Callable[..., Any] | None = None) -> dict[str, Any]:
    """Request a TMDb v3 JSON endpoint; never surface its credential URL."""
    query = dict(params or {})
    query["api_key"] = api_key
    url = f"{TMDB_API}/{path.lstrip('/')}?{urllib.parse.urlencode(query)}"
    request = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": USER_AGENT})
    opener = opener or _trusted_host_opener("api.themoviedb.org")
    try:
        with opener(request, timeout=HTTP_TIMEOUT) as response:
            if not _response_stays_on_host(response, url, "api.themoviedb.org"):
                raise IngestError("TMDb response used an unexpected host.")
            payload = response.read(8 * 1024 * 1024 + 1)
    except urllib.error.HTTPError as exc:
        status = exc.code
        exc.close()
        raise IngestError(f"TMDb returned HTTP {status} for the requested resource.") from None
    except urllib.error.URLError:
        raise IngestError("TMDb could not be reached. Check the connection and try again.") from None
    except TimeoutError:
        raise IngestError("TMDb request timed out.") from None
    except OSError:
        raise IngestError("TMDb request failed due to a local network error.") from None
    except IngestError:
        raise
    except Exception:
        # A custom opener or platform HTTP stack may include the full URL in its message.
        raise IngestError("TMDb request failed.") from None
    if len(payload) > 8 * 1024 * 1024:
        raise IngestError("TMDb response exceeded the 8 MiB safety limit.")
    try:
        parsed = json.loads(payload.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise IngestError("TMDb returned invalid JSON.") from None
    if not isinstance(parsed, dict):
        raise IngestError("TMDb returned an unexpected response shape.")
    return parsed


def tmdb_image(url: str, *, opener: Callable[..., Any] | None = None) -> bytes:
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme != "https" or parsed.hostname not in {"image.tmdb.org"}:
        raise IngestError("Refusing an image URL outside the official TMDb image host.")
    opener = opener or _trusted_host_opener("image.tmdb.org")
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with opener(request, timeout=HTTP_TIMEOUT) as response:
            if not _response_stays_on_host(response, url, "image.tmdb.org"):
                raise IngestError("TMDb image response used an unexpected host.")
            data = response.read(20 * 1024 * 1024 + 1)
    except urllib.error.HTTPError as exc:
        status = exc.code
        exc.close()
        raise IngestError(f"TMDb image request returned HTTP {status}.") from None
    except (urllib.error.URLError, TimeoutError, OSError):
        raise IngestError("TMDb image download failed.") from None
    except IngestError:
        raise
    except Exception:
        raise IngestError("TMDb image download failed.") from None
    if len(data) > 20 * 1024 * 1024:
        raise IngestError("TMDb image exceeded the 20 MiB safety limit.")
    if not data:
        raise IngestError("TMDb returned an empty image.")
    return data


def year_from_date(value: Any) -> int | None:
    normalized = normalized_iso_date(value)
    year = int(normalized[:4]) if normalized else None
    return year if year is not None and 1800 <= year <= 2200 else None


def normalized_iso_date(value: Any) -> str | None:
    """Return a bounded real calendar date in YYYY-MM-DD form, otherwise None."""
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        return None
    if value < "0001-01-01" or value > "9998-12-31":
        return None
    try:
        parsed = date.fromisoformat(value)
    except ValueError:
        return None
    return value if parsed.isoformat() == value else None


RFC3339_DATETIME_PATTERN = re.compile(
    r"\A[0-9]{4}-[0-9]{2}-[0-9]{2}[Tt]"
    r"(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](?:\.[0-9]+)?"
    r"(?:[Zz]|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])\Z"
)


def is_supported_rfc3339_datetime(value: Any) -> bool:
    """Check RFC3339 syntax, a real calendar/time and an explicit UTC offset.

    Python's datetime does not represent leap seconds, so the supported profile
    rejects second 60 even though RFC3339 permits it at scheduled leap seconds.
    """
    if not isinstance(value, str) or not RFC3339_DATETIME_PATTERN.fullmatch(value):
        return False
    normalized = value[:-1] + "+00:00" if value[-1].lower() == "z" else value
    try:
        parsed = datetime.fromisoformat(normalized)
    except ValueError:
        return False
    return parsed.tzinfo is not None and parsed.utcoffset() is not None


def tmdb_metadata(kind: str, title: str, year: int | None, language: str, api_key: str,
                  *, opener: Callable[..., Any] | None = None) -> tuple[dict[str, Any], dict[str, bytes]]:
    media_kind = "movie" if kind == "movie" else "tv"
    search_path = "search/movie" if kind == "movie" else "search/tv"
    params = {"query": title, "language": language}
    if year:
        params["year" if kind == "movie" else "first_air_date_year"] = str(year)
    results = tmdb_request(search_path, api_key, params, opener=opener).get("results")
    if not isinstance(results, list) or not results:
        raise IngestError("TMDb did not find a matching title.")
    result = next((item for item in results if isinstance(item, dict)), None)
    if result is None:
        raise IngestError("TMDb search response did not contain a media object.")
    media_id = result.get("id")
    if isinstance(media_id, bool) or not isinstance(media_id, int):
        raise IngestError("TMDb search result did not contain a valid media id.")
    detail_path = f"{media_kind}/{media_id}"
    detail = tmdb_request(detail_path, api_key, {"language": language, "append_to_response": "credits"}, opener=opener)
    shown_title = detail.get("title") or detail.get("name") or result.get("title") or result.get("name") or title
    release = detail.get("release_date") or detail.get("first_air_date") or result.get("release_date") or result.get("first_air_date")
    credits = detail.get("credits") if isinstance(detail.get("credits"), dict) else {}
    cast = credits.get("cast", []) if isinstance(credits, dict) else []
    genres = detail.get("genres", [])
    if not isinstance(genres, list):
        genres = []
    valid_release = normalized_iso_date(release)
    metadata: dict[str, Any] = {
        "schemaVersion": 1,
        "type": "movie" if kind == "movie" else "series",
        "title": str(shown_title),
        "originalTitle": str(detail.get("original_title") or detail.get("original_name") or shown_title),
        "year": year_from_date(valid_release),
        "overview": str(detail.get("overview") or ""),
        "genres": [str(item.get("name")) for item in genres if isinstance(item, dict) and item.get("name")],
        "rating": detail.get("vote_average"),
        "durationMinutes": detail.get("runtime") if kind == "movie" else None,
        "cast": [str(item.get("name")) for item in cast if isinstance(item, dict) and item.get("name")][:20],
        "source": {"provider": "TMDb", "id": media_id, "mediaType": kind,
                   "url": f"https://www.themoviedb.org/{media_kind}/{media_id}",
                   "retrievedAt": datetime.now(timezone.utc).isoformat()},
    }
    if valid_release:
        metadata["releaseDate" if kind == "movie" else "airDate"] = valid_release
    config = tmdb_request("configuration", api_key, opener=opener).get("images", {})
    base = config.get("secure_base_url") if isinstance(config, dict) else None
    sizes = config.get("poster_sizes", []) if isinstance(config, dict) else []
    backdrop_sizes = config.get("backdrop_sizes", []) if isinstance(config, dict) else []
    if not isinstance(sizes, list):
        sizes = []
    if not isinstance(backdrop_sizes, list):
        backdrop_sizes = []
    if not isinstance(base, str) or not base.startswith("https://image.tmdb.org/"):
        raise IngestError("TMDb returned an unsupported image configuration.")
    poster_size = "w500" if "w500" in sizes else next((size for size in sizes if isinstance(size, str)), "")
    backdrop_size = "w1280" if "w1280" in backdrop_sizes else next((size for size in reversed(backdrop_sizes) if isinstance(size, str)), "")
    images: dict[str, bytes] = {}
    for field, prefix, size in (("poster_path", "poster", poster_size), ("backdrop_path", "backdrop", backdrop_size)):
        image_path = detail.get(field) or result.get(field)
        if isinstance(image_path, str) and image_path.startswith("/") and size:
            suffix = PurePosixPath(image_path).suffix.lower()
            if suffix in {".jpg", ".jpeg", ".png"}:
                name = prefix + (".png" if suffix == ".png" else ".jpg")
                images[name] = tmdb_image(base.rstrip("/") + "/" + size + image_path, opener=opener)
    return metadata, images


def require_program(name: str) -> str:
    path = shutil.which(name)
    if not path:
        raise IngestError(f"Required program '{name}' was not found on PATH.")
    return path


def _media_process_lock() -> int:
    """Acquire a per-user nonblocking lock so concurrent CLI runs cannot stack FFmpeg RAM."""
    if os.name != "posix" or fcntl is None or not hasattr(os, "getuid"):
        raise IngestError("Le verrouillage global des tâches média n’est pas disponible; FFmpeg n’a pas été lancé.")
    lock_path = Path(tempfile.gettempdir()) / f"guuu-ffmpeg-{os.getuid()}.lock"
    flags = os.O_CREAT | os.O_RDWR
    if not hasattr(os, "O_NOFOLLOW"):
        raise IngestError("L’ouverture sûre du verrou FFmpeg n’est pas disponible; FFmpeg n’a pas été lancé.")
    flags |= os.O_NOFOLLOW
    if hasattr(os, "O_CLOEXEC"):
        flags |= os.O_CLOEXEC
    try:
        lock_fd = os.open(lock_path, flags, 0o600)
    except OSError:
        raise IngestError("Impossible de créer le fichier de verrouillage des tâches FFmpeg.") from None

    def close_unacquired_lock(primary_error: BaseException) -> None:
        nonlocal lock_fd
        if lock_fd is None:
            return
        fd, lock_fd = lock_fd, None
        try:
            os.close(fd)
        except OSError as close_error:
            add_note = getattr(primary_error, "add_note", None)
            if callable(add_note):
                add_note(f"La fermeture du descripteur de verrou a aussi échoué ({type(close_error).__name__}).")

    try:
        details = os.fstat(lock_fd)
        if not stat.S_ISREG(details.st_mode) or details.st_uid != os.getuid():
            raise IngestError("Le fichier de verrouillage FFmpeg est invalide; FFmpeg n’a pas été lancé.")
        os.fchmod(lock_fd, 0o600)
    except IngestError as error:
        close_unacquired_lock(error)
        raise
    except OSError as error:
        close_unacquired_lock(error)
        raise IngestError("Impossible de vérifier ou sécuriser le fichier de verrouillage des tâches FFmpeg.") from error

    try:
        fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError as error:
        close_unacquired_lock(error)
        raise IngestError("Une autre tâche FFmpeg est déjà active pour cet utilisateur; réessayez après sa fin.") from error
    except OSError as error:
        close_unacquired_lock(error)
        raise IngestError("Impossible de verrouiller le fichier des tâches FFmpeg.") from error
    return lock_fd


def _run_user_systemctl(arguments: list[str], *, timeout: int = 10) -> subprocess.CompletedProcess[str]:
    systemctl = shutil.which("systemctl")
    if not systemctl:
        raise IngestError("systemctl est requis pour piloter le budget CPU adaptatif.")
    try:
        result = subprocess.run(
            [systemctl, "--user", *arguments], check=False, capture_output=True,
            text=True, timeout=timeout, shell=False,
        )
    except (OSError, subprocess.SubprocessError):
        raise IngestError("Impossible de piloter le budget CPU de la scope média.") from None
    if result.returncode != 0:
        raise IngestError("systemd a refusé la mise à jour du budget CPU média.")
    return result


def _scope_cgroup_directory(unit: str) -> Path:
    if not re.fullmatch(r"guuu-media-[0-9]+-[a-f0-9]{32}\.scope", unit):
        raise IngestError("Le nom de scope CPU média est invalide.")
    control_group = _run_user_systemctl(["show", unit, "--property=ControlGroup", "--value"]).stdout.strip()
    if not control_group.startswith("/"):
        raise IngestError("systemd n’a pas retourné le chemin cgroup de la scope média.")
    relative = PurePosixPath(control_group.lstrip("/"))
    if not relative.parts or any(part in {".", ".."} for part in relative.parts):
        raise IngestError("systemd a retourné un chemin cgroup invalide.")
    root = Path("/sys/fs/cgroup").resolve()
    directory = root.joinpath(*relative.parts).resolve()
    try:
        directory.relative_to(root)
    except ValueError:
        raise IngestError("Le chemin cgroup de la scope sort de la racine autorisée.") from None
    if not directory.is_dir():
        raise IngestError("Le cgroup de la scope média est absent.")
    return directory


def _read_finite_cgroup_integer(path: Path) -> int:
    try:
        raw = path.read_text(encoding="ascii").strip()
    except (OSError, UnicodeError):
        raise IngestError(f"Impossible de lire la limite cgroup {path.name}.") from None
    if not raw.isdecimal():
        raise IngestError(f"La limite cgroup {path.name} est invalide.")
    return int(raw)


def _verify_scope_limits(unit: str, memory_limit_bytes: int, cpu_quota_percent: int) -> None:
    if (isinstance(cpu_quota_percent, bool) or not isinstance(cpu_quota_percent, int)
            or not 1 <= cpu_quota_percent <= MAX_FFMPEG_CPU_QUOTA_PERCENT):
        raise IngestError("Le budget CPU appliqué à la scope est invalide.")
    directory = _scope_cgroup_directory(unit)
    memory_max = _read_finite_cgroup_integer(directory / "memory.max")
    swap_max = _read_finite_cgroup_integer(directory / "memory.swap.max")
    try:
        cpu_values = (directory / "cpu.max").read_text(encoding="ascii").split()
    except (OSError, UnicodeError):
        raise IngestError("Impossible de lire cpu.max pour vérifier le budget média.") from None
    if len(cpu_values) != 2 or not all(value.isdecimal() for value in cpu_values):
        raise IngestError("cpu.max ne contient pas un quota fini vérifiable.")
    quota, period = map(int, cpu_values)
    if period <= 0 or quota <= 0 or quota * 100 != cpu_quota_percent * period:
        raise IngestError("cpu.max ne correspond pas au budget CPU demandé.")
    if memory_max <= 0 or memory_max > memory_limit_bytes:
        raise IngestError("La scope média a dépassé son plafond mémoire.")
    if swap_max != 0:
        raise IngestError("Le swap est actif dans la scope média.")


def _scope_frozen_state(unit: str) -> bool:
    directory = _scope_cgroup_directory(unit)
    try:
        lines = (directory / "cgroup.events").read_text(encoding="ascii").splitlines()
    except (OSError, UnicodeError):
        raise IngestError("Impossible de vérifier l’état freezer de la scope média.") from None
    values = [line.split() for line in lines if line.startswith("frozen ")]
    if len(values) != 1 or len(values[0]) != 2 or values[0][1] not in {"0", "1"}:
        raise IngestError("L’état freezer de la scope média est inconnu.")
    return values[0][1] == "1"


def _verify_scope_frozen(unit: str, expected_frozen: bool) -> None:
    if _scope_frozen_state(unit) is not expected_frozen:
        state = "gelée" if expected_frozen else "active"
        raise IngestError(f"La scope média n’a pas confirmé son état {state}.")


def _set_scope_cpu_quota(unit: str, cpu_quota_percent: int) -> None:
    if (isinstance(cpu_quota_percent, bool) or not isinstance(cpu_quota_percent, int)
            or not 1 <= cpu_quota_percent <= MAX_FFMPEG_CPU_QUOTA_PERCENT):
        raise IngestError("Le budget CPU demandé à systemd est invalide.")
    _run_user_systemctl(["set-property", "--runtime", unit, f"CPUQuota={cpu_quota_percent}%"])


def _set_scope_frozen(unit: str, frozen: bool) -> None:
    _run_user_systemctl(["freeze" if frozen else "thaw", unit])


def apply_adaptive_cpu_budget(
    unit: str, memory_limit_bytes: int, desired_quota_percent: int,
    applied_quota_percent: int, frozen: bool, *,
    quota_setter: Callable[[str, int], None] = _set_scope_cpu_quota,
    freezer: Callable[[str, bool], None] = _set_scope_frozen,
    limits_verifier: Callable[[str, int, int], None] = _verify_scope_limits,
    state_verifier: Callable[[str, bool], None] = _verify_scope_frozen,
) -> tuple[int, bool]:
    """Apply one adaptive budget step; fail closed unless quota and freezer verify."""
    if (isinstance(desired_quota_percent, bool) or not isinstance(desired_quota_percent, int)
            or not 0 <= desired_quota_percent <= MAX_FFMPEG_CPU_QUOTA_PERCENT):
        raise IngestError("Le budget CPU calculé est invalide.")
    if (isinstance(applied_quota_percent, bool) or not isinstance(applied_quota_percent, int)
            or not 1 <= applied_quota_percent <= MAX_FFMPEG_CPU_QUOTA_PERCENT
            or not isinstance(frozen, bool)):
        raise IngestError("L’état courant du budget CPU média est invalide.")
    effective_quota = max(CPU_BUDGET_PAUSE_QUOTA_PERCENT, desired_quota_percent)
    try:
        if effective_quota != applied_quota_percent:
            quota_setter(unit, effective_quota)
        limits_verifier(unit, memory_limit_bytes, effective_quota)
        should_freeze = desired_quota_percent == 0
        if frozen != should_freeze:
            freezer(unit, should_freeze)
        state_verifier(unit, should_freeze)
    except IngestError:
        raise
    except (OSError, RuntimeError, subprocess.SubprocessError, ValueError):
        raise IngestError("La mise à jour ou la vérification du budget CPU média a échoué.") from None
    return effective_quota, should_freeze


def cpu_quota_sample_due(now: float, last_sample_at: float,
                         interval_seconds: float = CPU_BUDGET_SAMPLE_INTERVAL_SECONDS) -> bool:
    if (not math.isfinite(now) or not math.isfinite(last_sample_at)
            or not math.isfinite(interval_seconds) or interval_seconds <= 0):
        raise ValueError("CPU sampling times must be finite and the interval positive")
    return now - last_sample_at >= interval_seconds


def _systemd_media_command(
    argv: list[str], *, memory_limit_bytes: int,
    cpu_quota_percent: int = DEFAULT_FFMPEG_CPU_QUOTA_PERCENT,
) -> tuple[list[str], str]:
    """Place a media child in a verified user cgroup with RAM, swap and CPU caps."""
    if (isinstance(cpu_quota_percent, bool) or not isinstance(cpu_quota_percent, int)
            or not 1 <= cpu_quota_percent <= MAX_FFMPEG_CPU_QUOTA_PERCENT):
        raise IngestError("Le plafond CPU FFmpeg est invalide.")
    if not sys.platform.startswith("linux") or not Path("/sys/fs/cgroup/cgroup.controllers").is_file():
        raise IngestError("Le plafonnement mémoire/CPU par cgroup v2 n’est pas disponible; FFmpeg n’a pas été lancé.")
    systemd_run = shutil.which("systemd-run")
    if not systemd_run or not shutil.which("systemctl"):
        raise IngestError("systemd-run/systemctl est requis pour borner les ressources de FFmpeg; aucun processus n’a été lancé.")
    helper = Path(__file__).resolve().parent / "tools" / "run_limited_media_process.py"
    if not helper.is_file():
        raise IngestError("Le vérificateur de plafonds cgroup FFmpeg est absent; aucun processus n’a été lancé.")
    unit = f"guuu-media-{os.getuid()}-{uuid.uuid4().hex}.scope"
    command = [
        systemd_run, "--user", "--scope", "--quiet", f"--unit={unit}",
        f"--property=MemoryMax={memory_limit_bytes}", "--property=MemorySwapMax=0",
        f"--property=CPUQuota={cpu_quota_percent}%", "--",
        sys.executable, str(helper), str(memory_limit_bytes), str(cpu_quota_percent), "--", *argv,
    ]
    return command, unit


def _stop_systemd_scope(unit: str) -> bool:
    """Stop and confirm a scope, returning whether Ctrl-C arrived during cleanup."""
    systemctl = shutil.which("systemctl")
    if not systemctl:
        raise IngestError("systemctl a disparu pendant l’arrêt de la tâche FFmpeg; le scope n’a pas pu être vérifié.")
    interrupted = False
    for action in (
        [systemctl, "--user", "kill", "--kill-whom=all", "--signal=KILL", unit],
        [systemctl, "--user", "stop", unit],
    ):
        while True:
            try:
                subprocess.run(action, check=False, capture_output=True, text=True, timeout=5, shell=False)
                break
            except KeyboardInterrupt:
                # The stop operation is idempotent; retry it before checking
                # the unit so Ctrl-C cannot skip termination confirmation.
                interrupted = True
            except (OSError, subprocess.SubprocessError):
                break
    while True:
        try:
            state = subprocess.run([systemctl, "--user", "is-active", unit],
                                   check=False, capture_output=True, text=True, timeout=5, shell=False)
            break
        except KeyboardInterrupt:
            # Keep checking until systemd confirms the child scope is inactive.
            interrupted = True
        except (OSError, subprocess.SubprocessError):
            raise IngestError("Impossible de confirmer l’arrêt du scope FFmpeg; le verrou média reste nécessaire.") from None
    state_name = state.stdout.strip()
    if state_name in {"active", "activating", "deactivating", "reloading"}:
        raise IngestError("Le scope FFmpeg est encore actif après son arrêt; aucune autre tâche média ne doit démarrer.")
    if state_name not in {"inactive", "failed"}:
        raise IngestError("Impossible de confirmer que le scope FFmpeg est arrêté.")
    return interrupted


def _confirm_systemd_scope_inactive(unit: str) -> None:
    systemctl = shutil.which("systemctl")
    if not systemctl:
        raise IngestError("systemctl a disparu avant la confirmation d’arrêt du scope FFmpeg.")
    try:
        state = subprocess.run([systemctl, "--user", "is-active", unit],
                               check=False, capture_output=True, text=True, timeout=5, shell=False)
    except (OSError, subprocess.SubprocessError):
        raise IngestError("Impossible de confirmer l’arrêt du scope FFmpeg.") from None
    state_name = state.stdout.strip()
    if state_name in {"active", "activating", "deactivating", "reloading"}:
        _stop_systemd_scope(unit)
        raise IngestError("Le scope FFmpeg contenait encore un processus après la fin du lanceur; il a été arrêté.")
    if state_name not in {"inactive", "failed"}:
        raise IngestError("Impossible de confirmer que le scope FFmpeg est arrêté.")


def _reap_stopped_process(process: Any) -> bool:
    """Reap the systemd-run launcher with bounded waits after scope shutdown."""
    interrupted = False
    killed = False
    while True:
        try:
            process.wait(timeout=5)
            return interrupted
        except KeyboardInterrupt:
            # Keep the flock until the launcher is reaped, then propagate Ctrl-C.
            interrupted = True
        except subprocess.TimeoutExpired:
            if killed:
                raise IngestError("Impossible de confirmer la fin du lanceur systemd-run après son arrêt.") from None
            try:
                process.kill()
            except OSError:
                pass
            killed = True
        except OSError:
            raise IngestError("Impossible de confirmer la fin du lanceur systemd-run.") from None


def _systemd_scope_result(unit: str) -> str:
    systemctl = shutil.which("systemctl")
    if not systemctl:
        return ""
    try:
        result = subprocess.run([systemctl, "--user", "show", unit, "-p", "Result", "--value"],
                                check=False, capture_output=True, text=True, timeout=5, shell=False)
    except (OSError, subprocess.SubprocessError):
        return ""
    value = result.stdout.strip() if result.returncode == 0 else ""
    if value == "oom-kill":
        try:
            subprocess.run([systemctl, "--user", "reset-failed", unit], check=False,
                           capture_output=True, text=True, timeout=5, shell=False)
        except (OSError, subprocess.SubprocessError):
            pass
    return value


def run_program(argv: list[str], *, timeout: int | None = PROCESS_TIMEOUT,
                memory_limit_bytes: int = DEFAULT_FFMPEG_MEMORY_LIMIT_BYTES,
                cpu_quota_percent: int = DEFAULT_FFMPEG_CPU_QUOTA_PERCENT,
                host_min_available_bytes: int = DEFAULT_FFMPEG_HOST_MIN_AVAILABLE_BYTES,
                _cpu_stat_reader: Callable[[], dict[int, tuple[int, int]]] | None = None,
                _available_cpu_count_provider: Callable[[], int] | None = None,
                _budget_applier: Callable[[str, int, int, int, bool], tuple[int, bool]] | None = None,
                _process_factory: Callable[..., Any] | None = None,
                _clock: Callable[[], float] | None = None,
                _sleeper: Callable[[float], None] | None = None,
                _headroom_checker: Callable[[], None] | None = None,
                _initial_budget_waiter: Callable[..., tuple[int, dict[int, tuple[int, int]]]] | None = None
                ) -> subprocess.CompletedProcess[str]:
    """Run ffmpeg/ffprobe under cgroup caps and a live host-memory reserve."""
    cpu_stat_reader = _cpu_stat_reader or read_proc_stat_counters
    cpu_count_provider = _available_cpu_count_provider or available_cpu_count
    budget_applier = _budget_applier or apply_adaptive_cpu_budget
    process_factory = _process_factory or subprocess.Popen
    clock = _clock or time.monotonic
    sleeper = _sleeper or time.sleep
    headroom_checker = _headroom_checker or (
        lambda: check_host_memory_headroom(memory_limit_bytes, host_min_available_bytes)
    )
    initial_budget_waiter = _initial_budget_waiter or wait_for_initial_cpu_budget
    headroom_checker()
    lock_fd = _media_process_lock()
    scope_confirmed_stopped = False
    process: Any | None = None
    process_terminated = False
    interrupted_during_stop = False
    unit: str | None = None
    try:
        try:
            initial_wait_options: dict[str, Any] = {}
            if timeout is None:
                # Clip conversion may wait indefinitely for CPU headroom. It
                # still checks host memory and samples at the normal cadence.
                initial_wait_options["timeout_seconds"] = None
            initial_quota, previous_cpu_sample = initial_budget_waiter(
                cpu_quota_percent, cpu_stat_reader=cpu_stat_reader,
                available_cpu_count_provider=cpu_count_provider,
                sleeper=sleeper, headroom_check=headroom_checker,
                **initial_wait_options,
            )
        except IngestError:
            raise
        except (OSError, ValueError, TypeError):
            raise IngestError("Could not calculate an initial CPU budget; media work was not started.") from None
        limited_command, unit = _systemd_media_command(
            argv, memory_limit_bytes=memory_limit_bytes, cpu_quota_percent=initial_quota,
        )
        try:
            process = process_factory(limited_command, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                      shell=False, bufsize=0)
        except (OSError, subprocess.SubprocessError, ValueError):
            raise IngestError(f"Could not start {Path(argv[0]).name} with the configured resource limits.") from None

        stdout_data = bytearray()
        stderr_data = bytearray()
        output_limit_hit = threading.Event()
        reader_errors: list[BaseException] = []

        def drain(pipe: Any, storage: bytearray, limit: int) -> None:
            try:
                while True:
                    chunk = pipe.read(PROCESS_PIPE_READ_BYTES)
                    if not chunk:
                        break
                    if output_limit_hit.is_set():
                        continue
                    remaining = limit - len(storage)
                    if len(chunk) > remaining:
                        if remaining > 0:
                            storage.extend(chunk[:remaining])
                        output_limit_hit.set()
                        try:
                            process.kill()
                        except OSError:
                            pass
                    else:
                        storage.extend(chunk)
            except BaseException as error:
                reader_errors.append(error)
                try:
                    process.kill()
                except OSError:
                    pass
            finally:
                try:
                    pipe.close()
                except OSError:
                    pass

        stdout_thread = threading.Thread(target=drain, args=(process.stdout, stdout_data, MAX_FFPROBE_STDOUT_BYTES), daemon=True)
        stderr_thread = threading.Thread(target=drain, args=(process.stderr, stderr_data, MAX_FFMPEG_STDERR_BYTES), daemon=True)
        stdout_thread.start()
        stderr_thread.start()
        timed_out = False
        host_memory_failure = ""
        adaptive_cpu_failure = ""
        applied_cpu_quota = initial_quota
        scope_frozen = False
        last_cpu_sample_at = clock()
        deadline = None if timeout is None else last_cpu_sample_at + timeout
        while True:
            remaining = None if deadline is None else deadline - clock()
            if remaining is not None and remaining <= 0:
                timed_out = True
                break
            try:
                wait_timeout = HOST_MEMORY_CHECK_INTERVAL_SECONDS if remaining is None else min(
                    HOST_MEMORY_CHECK_INTERVAL_SECONDS, remaining,
                )
                process.wait(timeout=wait_timeout)
                process_terminated = True
                break
            except subprocess.TimeoutExpired:
                try:
                    headroom_checker()
                except IngestError as error:
                    host_memory_failure = str(error)
                if host_memory_failure:
                    break
                now = clock()
                if cpu_quota_sample_due(now, last_cpu_sample_at):
                    try:
                        current_cpu_sample = cpu_stat_reader()
                        idle_fraction = cpu_idle_fraction(previous_cpu_sample, current_cpu_sample)
                        current_cpu_count = cpu_count_provider()
                        if current_cpu_count != len(current_cpu_sample):
                            raise ValueError("The process affinity changed during CPU sampling")
                        desired_quota = compute_cpu_quota_percent(
                            idle_fraction, current_cpu_count, cpu_quota_percent,
                        )
                        applied_cpu_quota, scope_frozen = budget_applier(
                            unit, memory_limit_bytes, desired_quota,
                            applied_cpu_quota, scope_frozen,
                        )
                        previous_cpu_sample = current_cpu_sample
                        last_cpu_sample_at = clock()
                    except (IngestError, OSError, ValueError, TypeError) as error:
                        adaptive_cpu_failure = str(error)
                        break

        if timed_out or host_memory_failure or adaptive_cpu_failure:
            interrupted_during_stop = _stop_systemd_scope(unit)
            scope_confirmed_stopped = True
            try:
                process.wait(timeout=5)
                process_terminated = True
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
                process_terminated = True
                scope_confirmed_stopped = False
                interrupted_during_stop = _stop_systemd_scope(unit) or interrupted_during_stop
                scope_confirmed_stopped = True
        else:
            _confirm_systemd_scope_inactive(unit)
            scope_confirmed_stopped = True
        stdout_thread.join()
        stderr_thread.join()

        if interrupted_during_stop:
            # Propagate Ctrl-C only after the scope is inactive and output
            # readers have drained; the outer finally then releases the lock.
            raise KeyboardInterrupt
        if host_memory_failure:
            raise IngestError("FFmpeg was stopped to preserve host memory: " + host_memory_failure)
        if adaptive_cpu_failure:
            raise IngestError("FFmpeg was stopped because its adaptive CPU budget could not be verified: " + adaptive_cpu_failure)
        if timed_out:
            raise IngestError(f"{Path(argv[0]).name} timed out after {timeout} seconds and was stopped.")
        if output_limit_hit.is_set():
            interrupted_during_stop = _stop_systemd_scope(unit) or interrupted_during_stop
            if interrupted_during_stop:
                raise KeyboardInterrupt
            raise IngestError(f"{Path(argv[0]).name} exceeded the bounded diagnostic output; the child was stopped.")
        if reader_errors:
            interrupted_during_stop = _stop_systemd_scope(unit) or interrupted_during_stop
            if interrupted_during_stop:
                raise KeyboardInterrupt
            raise IngestError(f"Could not safely read the bounded output from {Path(argv[0]).name}.")

        stdout_text = bytes(stdout_data).decode("utf-8", errors="replace")
        stderr_text = bytes(stderr_data).decode("utf-8", errors="replace")
        completed = subprocess.CompletedProcess(argv, process.returncode, stdout_text, stderr_text)
        if process.returncode != 0:
            if _systemd_scope_result(unit) == "oom-kill":
                raise IngestError(f"{Path(argv[0]).name} reached the cgroup memory ceiling ({memory_limit_bytes} bytes) and was stopped.")
            if "Media cgroup resource limits were unavailable" in stderr_text:
                raise IngestError("Le cgroup n’a pas appliqué les plafonds mémoire/CPU attendus; FFmpeg n’a pas démarré.")
            if re.search(r"cannot allocate memory|out of memory|failed to allocate", stderr_text, re.IGNORECASE):
                raise IngestError(f"{Path(argv[0]).name} could not allocate within the configured resource limits (cgroup MemoryMax {memory_limit_bytes} bytes, swap disabled).")
            if process.returncode < 0:
                raise IngestError(f"{Path(argv[0]).name} was terminated by signal {-process.returncode}; a process or system resource limit may have stopped it.")
            raise IngestError(f"{Path(argv[0]).name} exited with status {process.returncode}.")
        return completed
    finally:
        if unit is None:
            scope_confirmed_stopped = True
        if unit is not None and not scope_confirmed_stopped:
            try:
                interrupted_during_stop = _stop_systemd_scope(unit) or interrupted_during_stop
                scope_confirmed_stopped = True
            except IngestError:
                # Keep the global lock open in this process if the scope might
                # still contain a child; do not admit another FFmpeg job.
                _RETAINED_MEDIA_LOCK_FDS.append(lock_fd)
                raise
        if scope_confirmed_stopped and process is not None and not process_terminated:
            try:
                interrupted_during_stop = _reap_stopped_process(process) or interrupted_during_stop
                process_terminated = True
            except IngestError:
                _RETAINED_MEDIA_LOCK_FDS.append(lock_fd)
                raise
        if scope_confirmed_stopped:
            try:
                fcntl.flock(lock_fd, fcntl.LOCK_UN)
            finally:
                os.close(lock_fd)
        if interrupted_during_stop:
            raise KeyboardInterrupt


def probe_media(source: Path, ffprobe: str, *, timeout: int = PROCESS_TIMEOUT,
                memory_limit_bytes: int = DEFAULT_FFMPEG_MEMORY_LIMIT_BYTES,
                cpu_quota_percent: int = DEFAULT_FFMPEG_CPU_QUOTA_PERCENT,
                host_min_available_bytes: int = DEFAULT_FFMPEG_HOST_MIN_AVAILABLE_BYTES) -> dict[str, Any]:
    completed = run_program([ffprobe, "-v", "error", "-show_streams", "-of", "json", str(source)],
                            timeout=timeout, memory_limit_bytes=memory_limit_bytes,
                            cpu_quota_percent=cpu_quota_percent,
                            host_min_available_bytes=host_min_available_bytes)
    try:
        result = json.loads(completed.stdout)
    except json.JSONDecodeError:
        raise IngestError("ffprobe returned invalid JSON.") from None
    if not isinstance(result, dict) or not isinstance(result.get("streams"), list):
        raise IngestError("ffprobe returned an unexpected stream list.")
    return result


MAX_AUDIOBOOK_CHAPTERS = 100
MAX_AUDIOBOOK_CHAPTER_TITLE_CHARS = 200
MAX_MUSIC_TRACKS = 1000
MAX_SUBTITLE_TRACKS = 32
SUBTITLE_LANG_PATTERN = re.compile(r"^[a-z]{2,3}(?:[-_][A-Z]{2})?$")


def probe_m4b_chapters(source: Path, ffprobe: str, *, limits: dict[str, int]) -> tuple[list[dict[str, Any]], int]:
    """Read a bounded list of M4B chapter times/titles without retaining media bytes."""
    completed = run_program(
        [ffprobe, "-nostdin", "-v", "error", "-show_chapters", "-show_format", "-show_entries",
         "chapter=start_time:chapter_tags=title:format=duration", "-of", "json", str(source)],
        timeout=limits["MEDIA_FFMPEG_TIMEOUT_SECONDS"],
        memory_limit_bytes=limits["MEDIA_FFMPEG_MEMORY_LIMIT_BYTES"],
        cpu_quota_percent=limits["MEDIA_FFMPEG_CPU_QUOTA_PERCENT"],
        host_min_available_bytes=limits["MEDIA_FFMPEG_HOST_MIN_AVAILABLE_BYTES"],
    )
    try:
        result = json.loads(completed.stdout)
    except json.JSONDecodeError:
        raise IngestError("ffprobe returned invalid audiobook chapter JSON.") from None
    if not isinstance(result, dict) or not isinstance(result.get("chapters"), list):
        raise IngestError("ffprobe returned an unexpected audiobook chapter list.")
    raw_chapters = result["chapters"]
    if len(raw_chapters) > MAX_AUDIOBOOK_CHAPTERS:
        raise IngestError(f"M4B contains more than {MAX_AUDIOBOOK_CHAPTERS} chapters; no partial sidecar was written.")

    duration: float | None = None
    format_data = result.get("format")
    if isinstance(format_data, dict):
        raw_duration = format_data.get("duration")
        try:
            parsed_duration = float(raw_duration) if isinstance(raw_duration, (str, int, float)) and not isinstance(raw_duration, bool) else math.nan
        except (TypeError, ValueError, OverflowError):
            parsed_duration = math.nan
        if math.isfinite(parsed_duration) and parsed_duration > 0:
            duration = parsed_duration

    chapters: list[dict[str, Any]] = []
    seen_starts: set[float] = set()
    ignored = 0
    for index, raw in enumerate(raw_chapters, start=1):
        if not isinstance(raw, dict):
            ignored += 1
            continue
        raw_start = raw.get("start_time")
        try:
            start_seconds = float(raw_start) if isinstance(raw_start, (str, int, float)) and not isinstance(raw_start, bool) else math.nan
        except (TypeError, ValueError, OverflowError):
            ignored += 1
            continue
        if not math.isfinite(start_seconds) or start_seconds < 0 or (duration is not None and start_seconds >= duration):
            ignored += 1
            continue
        if start_seconds in seen_starts:
            ignored += 1
            continue
        seen_starts.add(start_seconds)

        tags = raw.get("tags")
        title = tags.get("title") if isinstance(tags, dict) else ""
        if not isinstance(title, str):
            title = ""
        title = "".join(" " if unicodedata.category(char) == "Cc" else char for char in title)
        title = re.sub(r"\s+", " ", title).strip()[:MAX_AUDIOBOOK_CHAPTER_TITLE_CHARS].strip()
        if not title:
            title = f"Chapitre {index}"
        chapters.append({"title": title, "startSeconds": 0 if start_seconds == 0 else start_seconds})

    chapters.sort(key=lambda chapter: chapter["startSeconds"])
    return chapters, ignored


def transcode_video(source: Path, destination: Path, *, ffmpeg: str, ffprobe: str,
                    limits: dict[str, int] | None = None,
                    streams: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    if limits is None:
        limits = load_media_limits()
    check_input_size(source, limits["MEDIA_MAX_INPUT_BYTES"])
    if streams is None:
        streams = probe_media(source, ffprobe, timeout=limits["MEDIA_FFMPEG_TIMEOUT_SECONDS"],
                              memory_limit_bytes=limits["MEDIA_FFMPEG_MEMORY_LIMIT_BYTES"],
                              cpu_quota_percent=limits["MEDIA_FFMPEG_CPU_QUOTA_PERCENT"],
                              host_min_available_bytes=limits["MEDIA_FFMPEG_HOST_MIN_AVAILABLE_BYTES"])["streams"]
    video = next((s for s in streams if isinstance(s, dict) and s.get("codec_type") == "video"), None)
    audios = [s for s in streams if isinstance(s, dict) and s.get("codec_type") == "audio"]
    if video is None:
        raise IngestError("Input has no video stream.")
    video_codec = str(video.get("codec_name", "")).lower()
    audio_codecs = [str(s.get("codec_name", "")).lower() for s in audios]
    if video_codec in {"h264", "avc1"} and all(codec in {"aac", ""} for codec in audio_codecs):
        video_args = ["-c:v", "copy", "-c:a", "copy"]
        strategy = "remux-copy"
    elif video_codec in {"h264", "avc1"} and audio_codecs and all(codec in {"aac", "ac3", "eac3", "dts"} for codec in audio_codecs):
        video_args = ["-c:v", "copy", "-c:a", "aac", "-b:a", "256k", "-ac", "2"]
        strategy = "copy-video-aac-audio"
    elif video_codec in {"hevc", "h265", "av1"}:
        video_args = ["-c:v", "libx264", "-crf", "20", "-preset", "medium", "-pix_fmt", "yuv420p",
                      "-c:a", "aac", "-b:a", "256k", "-ac", "2"]
        strategy = "transcode-h264-aac"
    else:
        raise IngestError(f"Unsupported video/audio codec combination: {video_codec or 'unknown'} / {','.join(audio_codecs) or 'none'}.")
    temporary = _temp_path(destination)
    try:
        thread_count = limits["MEDIA_FFMPEG_THREADS"]
        args = [ffmpeg, "-nostdin", "-hide_banner", "-v", "error", "-y"]
        if strategy != "remux-copy":
            args.extend(["-filter_threads", "1", "-threads:v", str(thread_count), "-threads:a", "1"])
        args.extend(["-i", str(source), "-map", "0:v:0", "-map", "0:a?", *video_args])
        if strategy != "remux-copy":
            if strategy == "transcode-h264-aac":
                args.extend(["-threads:v", str(thread_count)])
            args.extend(["-threads:a", "1"])
        args.extend(["-movflags", "+faststart", "-fs", str(limits["MEDIA_MAX_OUTPUT_BYTES"]), str(temporary)])
        run_program(args, timeout=limits["MEDIA_FFMPEG_TIMEOUT_SECONDS"],
                    memory_limit_bytes=limits["MEDIA_FFMPEG_MEMORY_LIMIT_BYTES"],
                    cpu_quota_percent=limits["MEDIA_FFMPEG_CPU_QUOTA_PERCENT"],
                    host_min_available_bytes=limits["MEDIA_FFMPEG_HOST_MIN_AVAILABLE_BYTES"])
        if not temporary.is_file() or temporary.stat().st_size == 0:
            raise IngestError("ffmpeg completed without producing an output file.")
        if temporary.stat().st_size >= limits["MEDIA_MAX_OUTPUT_BYTES"]:
            raise IngestError("ffmpeg reached MEDIA_MAX_OUTPUT_BYTES; the incomplete output was discarded.")
        finalize_no_clobber(temporary, destination)
    finally:
        temporary.unlink(missing_ok=True)
    return {"strategy": strategy, "videoCodec": video_codec, "audioCodecs": audio_codecs}


def clip_command(args: argparse.Namespace, *, limits: dict[str, int] | None = None,
                 ffmpeg: str | None = None) -> None:
    """Run one bounded local Clip operation without changing its source file."""
    operation_extensions = {
        "cut-mp4": ".mp4",
        "remux-mp4": ".mp4",
        "audio-mp3": ".mp3",
        "audio-aac": ".m4a",
    }
    operation = getattr(args, "operation", None)
    if operation not in operation_extensions:
        raise IngestError("Choose a supported Clip operation.")

    try:
        source = Path(args.input).expanduser().resolve(strict=True)
    except (OSError, RuntimeError, TypeError, ValueError):
        raise IngestError("Input must be an existing regular file.") from None
    if not source.is_file():
        raise IngestError("Input must be an existing regular file.")

    raw_destination = Path(args.output).expanduser()
    try:
        if raw_destination.is_symlink():
            raise IngestError("Refusing a symbolic-link output path.")
        destination = raw_destination.resolve(strict=False)
    except (OSError, RuntimeError, TypeError, ValueError):
        raise IngestError("Output path could not be resolved safely.") from None
    if source == destination:
        raise IngestError("Input and output paths must be different.")
    if destination.exists():
        raise IngestError(f"Refusing to overwrite existing file: {destination}")
    if destination.suffix.lower() != operation_extensions[operation]:
        raise IngestError(f"{operation} requires an output ending in {operation_extensions[operation]}.")

    raw_start = getattr(args, "start", None)
    raw_end = getattr(args, "end", None)
    if operation == "cut-mp4":
        start = 0.0 if raw_start is None else raw_start
        if isinstance(start, bool) or not isinstance(start, (int, float)) or not math.isfinite(start) or start < 0:
            raise IngestError("Clip start must be a finite non-negative number of seconds.")
        if raw_end is not None and (
            isinstance(raw_end, bool) or not isinstance(raw_end, (int, float))
            or not math.isfinite(raw_end) or raw_end <= start
        ):
            raise IngestError("Clip end must be finite and greater than start.")
    else:
        if raw_start is not None or raw_end is not None:
            raise IngestError("--start and --end are available only with cut-mp4.")
        start = 0.0

    selected_limits = load_media_limits() if limits is None else limits
    check_input_size(source, selected_limits["MEDIA_MAX_INPUT_BYTES"])
    ffmpeg_program = require_program("ffmpeg") if ffmpeg is None else ffmpeg

    ffmpeg_args = [ffmpeg_program, "-nostdin", "-hide_banner", "-v", "error", "-y", "-filter_threads", "1"]
    if operation == "cut-mp4" and start > 0:
        ffmpeg_args.extend(["-ss", str(start)])
    ffmpeg_args.extend(["-i", str(source)])
    if operation == "cut-mp4":
        if raw_end is not None:
            ffmpeg_args.extend(["-t", str(raw_end - start)])
        ffmpeg_args.extend(["-map", "0:v?", "-map", "0:a?", "-c", "copy", "-movflags", "+faststart"])
    elif operation == "remux-mp4":
        ffmpeg_args.extend(["-map", "0:v?", "-map", "0:a?", "-c", "copy", "-movflags", "+faststart"])
    elif operation == "audio-mp3":
        ffmpeg_args.extend(["-map", "0:a:0", "-vn", "-c:a", "libmp3lame", "-b:a", "192k"])
    else:
        ffmpeg_args.extend(["-map", "0:a:0", "-vn", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"])
    ffmpeg_args.extend(["-threads:v", "1", "-threads:a", "1", "-fs",
                        str(selected_limits["MEDIA_MAX_OUTPUT_BYTES"])])

    try:
        temporary = _temp_path(destination)
    except OSError:
        raise IngestError("Could not prepare the bounded Clip output file.") from None
    ffmpeg_args.append(str(temporary))
    try:
        run_program(
            ffmpeg_args,
            timeout=None,
            memory_limit_bytes=selected_limits["MEDIA_FFMPEG_MEMORY_LIMIT_BYTES"],
            cpu_quota_percent=selected_limits["MEDIA_FFMPEG_CPU_QUOTA_PERCENT"],
            host_min_available_bytes=selected_limits["MEDIA_FFMPEG_HOST_MIN_AVAILABLE_BYTES"],
        )
        try:
            output_size = temporary.stat().st_size
        except OSError:
            raise IngestError("FFmpeg completed without producing a Clip output file.") from None
        if output_size <= 0:
            raise IngestError("FFmpeg completed without producing a Clip output file.")
        if output_size >= selected_limits["MEDIA_MAX_OUTPUT_BYTES"]:
            raise IngestError("FFmpeg reached MEDIA_MAX_OUTPUT_BYTES; the incomplete Clip output was discarded.")
        finalize_no_clobber(temporary, destination)
    finally:
        temporary.unlink(missing_ok=True)
    print(f"Created {destination}")


def _subtitle_candidates(streams: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [s for s in streams if s.get("codec_type") == "subtitle"
            and str(s.get("codec_name", "")).lower() in {"subrip", "srt"}]


def _canonical_subtitle_language(value: Any) -> tuple[str, str]:
    label = safe_name(str(value or "und"), fallback="und", limit=100)
    if label.casefold() == "english":
        return "eng", "English"
    match = re.fullmatch(r"([A-Za-z]{2,3})(?:[-_]([A-Za-z]{2}))?", label)
    if match:
        language, region = match.groups()
        code = language.lower() + (f"-{region.upper()}" if region else "")
        return code, code
    return "und", label


def extract_subtitles(source: Path, output_dir: Path, streams: list[dict[str, Any]], ffmpeg: str,
                      language: str, *, filename_prefix: str = "",
                      limits: dict[str, int] | None = None) -> list[dict[str, str]]:
    candidates = _subtitle_candidates(streams)
    if len(candidates) > MAX_SUBTITLE_TRACKS:
        raise IngestError(f"At most {MAX_SUBTITLE_TRACKS} SRT subtitle tracks can be extracted.")
    if limits is None:
        limits = load_media_limits()
    outputs = []
    created: list[Path] = []
    try:
        for index, stream in enumerate(candidates):
            lang, label = _canonical_subtitle_language(stream.get("tags", {}).get("language") or language or "und")
            filename = f"{filename_prefix}sub_{lang}.vtt" if index == 0 else f"{filename_prefix}sub_{lang}_{index + 1}.vtt"
            destination = output_dir / filename
            temporary = _temp_path(destination)
            try:
                run_program([ffmpeg, "-nostdin", "-hide_banner", "-v", "error", "-y", "-i", str(source), "-map", f"0:{stream['index']}", "-c:s", "webvtt", "-fs", str(limits["MEDIA_MAX_OUTPUT_BYTES"]), str(temporary)],
                            timeout=limits["MEDIA_FFMPEG_TIMEOUT_SECONDS"],
                            memory_limit_bytes=limits["MEDIA_FFMPEG_MEMORY_LIMIT_BYTES"],
                            cpu_quota_percent=limits["MEDIA_FFMPEG_CPU_QUOTA_PERCENT"],
                            host_min_available_bytes=limits["MEDIA_FFMPEG_HOST_MIN_AVAILABLE_BYTES"])
                if not temporary.is_file() or temporary.stat().st_size == 0:
                    raise IngestError("ffmpeg did not produce the expected WebVTT subtitle.")
                if temporary.stat().st_size >= limits["MEDIA_MAX_OUTPUT_BYTES"]:
                    raise IngestError("ffmpeg reached MEDIA_MAX_OUTPUT_BYTES while extracting subtitles.")
                finalize_no_clobber(temporary, destination)
                created.append(destination)
                outputs.append({"lang": lang, "label": label, "file": filename})
            finally:
                temporary.unlink(missing_ok=True)
    except Exception:
        for path in created:
            path.unlink(missing_ok=True)
        raise
    return outputs


def _validated_metadata(value: dict[str, Any]) -> dict[str, Any]:
    def as_json_integer(number: Any) -> int | None:
        if isinstance(number, bool):
            return None
        if isinstance(number, int):
            return number
        if isinstance(number, float) and math.isfinite(number) and number.is_integer():
            return int(number)
        return None

    def safe_relative_file(path: Any) -> bool:
        if (
            not isinstance(path, str)
            or not path
            or len(path) > 255
            or "\\" in path
            or any(unicodedata.category(char) == "Cc" for char in path)
        ):
            return False
        parts = path.split("/")
        return not PurePosixPath(path).is_absolute() and all(part not in {"", ".."} for part in parts)

    def safe_https_url(url: Any) -> bool:
        if not isinstance(url, str) or len(url) > 2048 or not url.startswith("https://"):
            return False
        if "\\" in url or any(char.isspace() or unicodedata.category(char) == "Cc" for char in url):
            return False
        try:
            parsed_url = urllib.parse.urlsplit(url)
            _port = parsed_url.port
        except ValueError:
            return False
        return bool(parsed_url.netloc and parsed_url.hostname) and parsed_url.username is None and parsed_url.password is None

    allowed = {"schemaVersion", "type", "title", "originalTitle", "year", "releaseDate", "airDate", "overview", "genres", "rating", "durationMinutes", "cast",
               "videoFile", "audioFile", "comicFile", "coverFile", "posterFile", "backdropFile", "subtitles", "source",
               "seriesTitle", "seasonNumber", "episodeNumber", "artist", "album", "trackNumber", "discNumber",
               "author", "narrator", "isbn", "volumeNumber", "pageCount", "language", "credits", "chapters", "tracks"}
    if not isinstance(value, dict):
        raise IngestError("Metadata did not satisfy the phase 5 schema requirements.")
    schema_version = as_json_integer(value.get("schemaVersion"))
    media_type = value.get("type")
    if (
        schema_version != 1
        or not isinstance(media_type, str)
        or media_type not in {"movie", "series", "episode", "music", "audiobook", "comic"}
        or not isinstance(value.get("title"), str)
        or not value.get("title")
    ):
        raise IngestError("Metadata did not satisfy the phase 5 schema requirements.")
    unknown = set(value) - allowed
    if unknown:
        raise IngestError("Metadata contains fields outside the supported schema.")
    for field in ("trackNumber", "discNumber"):
        if field in value and value[field] is None:
            raise IngestError(f"Metadata {field} has an invalid value.")
    normalized = {key: item for key, item in value.items() if item is not None}
    normalized["schemaVersion"] = 1
    media_type = normalized["type"]
    required_file = {"movie": "videoFile", "episode": "videoFile", "music": "audioFile",
                     "audiobook": "audioFile", "comic": "comicFile"}.get(media_type)
    if required_file and required_file not in normalized:
        raise IngestError("Metadata is missing the media file field required by its type.")
    if media_type == "series" and any(field in normalized for field in ("videoFile", "audioFile")):
        raise IngestError("Series metadata must not contain a videoFile or audioFile.")
    if "tracks" in normalized:
        tracks = normalized["tracks"]
        if media_type != "music" or not isinstance(tracks, list) or not 1 <= len(tracks) <= MAX_MUSIC_TRACKS:
            raise IngestError(f"Music tracks must be a non-empty list of at most {MAX_MUSIC_TRACKS} entries.")
        seen_audio_files: set[str] = set()
        validated_tracks: list[dict[str, Any]] = []
        for track in tracks:
            if not isinstance(track, dict) or set(track) - {"audioFile", "title", "trackNumber", "discNumber"} or not {"audioFile", "title"}.issubset(track):
                raise IngestError("Each music track must provide only audioFile, title, and optional track/disc numbers.")
            validated_track = dict(track)
            filename = track["audioFile"]
            if not safe_relative_file(filename):
                raise IngestError("Music track audioFile must be a safe relative path of at most 255 characters.")
            identity = unicodedata.normalize("NFC", PurePosixPath(filename).as_posix()).casefold()
            if identity in seen_audio_files:
                raise IngestError("Music tracks must not repeat an audioFile entry.")
            seen_audio_files.add(identity)
            track_title = validated_track["title"]
            if not isinstance(track_title, str) or not track_title.strip() or len(track_title) > 300 or any(unicodedata.category(char) == "Cc" for char in track_title):
                raise IngestError("Music track titles must be clean text of at most 300 characters.")
            for number_field, maximum in (("trackNumber", 9999), ("discNumber", 999)):
                if number_field in validated_track:
                    normalized_number = as_json_integer(validated_track[number_field])
                    if normalized_number is None or not 1 <= normalized_number <= maximum:
                        raise IngestError(f"Music track {number_field} must be between 1 and {maximum}.")
                    validated_track[number_field] = normalized_number
            validated_tracks.append(validated_track)
        if normalized.get("audioFile") != tracks[0]["audioFile"]:
            raise IngestError("Music metadata audioFile must reference the first track for legacy readers.")
        normalized["tracks"] = validated_tracks
    if media_type == "episode" and not all(key in normalized for key in ("seriesTitle", "seasonNumber", "episodeNumber")):
        raise IngestError("Episode metadata is missing its series, season, or episode number.")
    if "year" in normalized:
        normalized_year = as_json_integer(normalized["year"])
        if normalized_year is None or not 1800 <= normalized_year <= 2200:
            raise IngestError("Metadata year must be an integer from 1800 through 2200.")
        normalized["year"] = normalized_year
    for field in ("releaseDate", "airDate"):
        if field in normalized and normalized_iso_date(normalized[field]) is None:
            raise IngestError(f"Metadata {field} must be a real ISO calendar date (YYYY-MM-DD).")
    if "releaseDate" in normalized and media_type != "movie":
        raise IngestError("Metadata releaseDate is only supported for movies.")
    if "airDate" in normalized and media_type not in {"series", "episode"}:
        raise IngestError("Metadata airDate is only supported for TV series or episodes.")
    if "rating" in normalized and (isinstance(normalized["rating"], bool) or not isinstance(normalized["rating"], (int, float)) or not 0 <= normalized["rating"] <= 10):
        raise IngestError("Metadata rating must be between 0 and 10.")
    integer_bounds = {
        "seasonNumber": (0, 999),
        "episodeNumber": (0, 9999),
        "trackNumber": (1, 9999),
        "discNumber": (1, 999),
        "volumeNumber": (1, 9999),
        "pageCount": (1, 100000),
    }
    for field, (minimum, maximum) in integer_bounds.items():
        if field not in normalized:
            continue
        number = as_json_integer(normalized[field])
        if number is None or number < minimum or (maximum is not None and number > maximum):
            raise IngestError(f"Metadata {field} has an invalid value.")
        normalized[field] = number
    if "durationMinutes" in normalized:
        duration = normalized["durationMinutes"]
        if (
            isinstance(duration, bool)
            or not isinstance(duration, (int, float))
            or (isinstance(duration, float) and not math.isfinite(duration))
            or duration < 0
        ):
            raise IngestError("Metadata durationMinutes must be a finite non-negative number.")
    string_max_lengths = {
        "title": 300,
        "originalTitle": 300,
        "overview": 20000,
        "seriesTitle": 300,
        "artist": 300,
        "album": 300,
        "author": 300,
        "narrator": 300,
        "isbn": 64,
        "language": 35,
    }
    for field in string_max_lengths:
        if field in normalized and not isinstance(normalized[field], str):
            raise IngestError(f"Metadata {field} must be a string.")
        if field in normalized and len(normalized[field]) > string_max_lengths[field]:
            raise IngestError(f"Metadata {field} must be at most {string_max_lengths[field]} characters.")
    if "seriesTitle" in normalized and not normalized["seriesTitle"]:
        raise IngestError("Metadata seriesTitle must not be empty.")
    if "isbn" in normalized:
        compact_isbn = re.sub(r"[\s-]", "", normalized["isbn"])
        if not re.fullmatch(r"(?:[0-9]{9}[0-9Xx]|[0-9]{13})", compact_isbn):
            raise IngestError("ISBN must contain 10 or 13 digits (the final ISBN-10 character may be X).")
        normalized["isbn"] = compact_isbn
    for field in ("genres", "cast"):
        if field in normalized and (not isinstance(normalized[field], list) or not all(isinstance(item, str) for item in normalized[field])):
            raise IngestError(f"Metadata {field} must be a list of strings.")
    genre_items = normalized.get("genres", [])
    if len(genre_items) > 30 or any(not item or len(item) > 100 for item in genre_items) or len(set(genre_items)) != len(genre_items):
        raise IngestError("Metadata genres must be unique non-empty strings of at most 100 characters, with at most 30 entries.")
    cast_items = normalized.get("cast", [])
    if len(cast_items) > 50 or any(not item or len(item) > 200 for item in cast_items):
        raise IngestError("Metadata cast must contain at most 50 non-empty names of at most 200 characters.")
    for field in ("videoFile", "audioFile", "comicFile", "coverFile", "posterFile", "backdropFile"):
        if field in normalized and not safe_relative_file(normalized[field]):
            raise IngestError(f"Metadata {field} must be a safe relative path of at most 255 characters.")
    if "subtitles" in normalized:
        subtitles = normalized["subtitles"]
        if not isinstance(subtitles, list):
            raise IngestError("Metadata subtitles must be a list.")
        if len(subtitles) > MAX_SUBTITLE_TRACKS:
            raise IngestError(f"Metadata subtitles must contain at most {MAX_SUBTITLE_TRACKS} entries.")
        for item in subtitles:
            if not isinstance(item, dict) or set(item) != {"file", "lang", "label"} or not all(isinstance(item[key], str) and item[key] for key in item):
                raise IngestError("Each subtitle must provide file, lang, and label strings.")
            if not SUBTITLE_LANG_PATTERN.fullmatch(item["lang"]):
                raise IngestError("Subtitle lang must be a lowercase two- or three-letter code with an optional uppercase region.")
            if len(item["label"]) > 100:
                raise IngestError("Subtitle label must be at most 100 characters.")
            if not safe_relative_file(item["file"]):
                raise IngestError("Subtitle file path must be a safe relative path of at most 255 characters.")
    if "chapters" in normalized:
        chapters = normalized["chapters"]
        if media_type != "audiobook" or not isinstance(chapters, list) or not 1 <= len(chapters) <= MAX_AUDIOBOOK_CHAPTERS:
            raise IngestError(f"Audiobook chapters must be a non-empty list of at most {MAX_AUDIOBOOK_CHAPTERS} entries.")
        previous_start = -1.0
        for chapter in chapters:
            if not isinstance(chapter, dict) or set(chapter) != {"title", "startSeconds"}:
                raise IngestError("Each audiobook chapter must provide only title and startSeconds.")
            title = chapter["title"]
            start = chapter["startSeconds"]
            if not isinstance(title, str) or not title or len(title) > MAX_AUDIOBOOK_CHAPTER_TITLE_CHARS or any(unicodedata.category(char) == "Cc" for char in title):
                raise IngestError("Audiobook chapter titles must be clean text of at most 200 characters.")
            if isinstance(start, bool) or not isinstance(start, (int, float)):
                raise IngestError("Audiobook chapter startSeconds values must be finite, non-negative and strictly increasing.")
            try:
                normalized_start = float(start)
            except (TypeError, ValueError, OverflowError):
                raise IngestError("Audiobook chapter startSeconds values must be finite, non-negative and strictly increasing.") from None
            if not math.isfinite(normalized_start) or normalized_start < 0 or normalized_start <= previous_start:
                raise IngestError("Audiobook chapter startSeconds values must be finite, non-negative and strictly increasing.")
            previous_start = normalized_start
    if "source" in normalized:
        source = normalized["source"]
        source_allowed = {"provider", "id", "mediaType", "url", "retrievedAt"}
        if (
            not isinstance(source, dict)
            or set(source) - source_allowed
            or not isinstance(source.get("provider"), str)
            or source.get("provider") not in {"TMDb", "manual", "other"}
        ):
            raise IngestError("Metadata source did not satisfy the provenance schema.")
        source = dict(source)
        normalized["source"] = source
        if "mediaType" in source and (
            not isinstance(source["mediaType"], str)
            or source["mediaType"] not in {"movie", "tv"}
        ):
            raise IngestError("Metadata source mediaType must be movie or tv.")
        if "id" in source:
            source_id = source["id"]
            if isinstance(source_id, str):
                if not source_id or len(source_id) > 255:
                    raise IngestError("Metadata source id must be a non-empty string of at most 255 characters or an integer.")
            else:
                normalized_source_id = as_json_integer(source_id)
                if normalized_source_id is None:
                    raise IngestError("Metadata source id must be a string or integer.")
                source["id"] = normalized_source_id
        if "url" in source and not safe_https_url(source["url"]):
            raise IngestError("Metadata source URL must use HTTPS.")
        if "retrievedAt" in source:
            if not is_supported_rfc3339_datetime(source["retrievedAt"]):
                raise IngestError(
                    "Metadata source retrievedAt must be a supported RFC 3339 date-time with an explicit UTC offset."
                )
    if "credits" in normalized and (
        not isinstance(normalized["credits"], dict)
        or set(normalized["credits"]) - {"text", "url"}
        or "text" not in normalized["credits"]
        or not isinstance(normalized["credits"].get("text"), str)
    ):
        raise IngestError("Metadata credits must be an object with text and optional URL.")
    if "credits" in normalized and len(normalized["credits"]["text"]) > 500:
        raise IngestError("Metadata credits text must be at most 500 characters.")
    if "credits" in normalized and "url" in normalized["credits"] and not safe_https_url(normalized["credits"]["url"]):
        raise IngestError("Metadata credits URL must use HTTPS.")
    return normalized


def write_json(destination: Path, value: dict[str, Any], *, replace_existing: bool = False) -> None:
    normalized = _validated_metadata(value)
    payload = (json.dumps(normalized, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    if replace_existing:
        if destination.is_symlink() or not destination.is_file():
            raise IngestError(f"Refusing to replace non-regular metadata sidecar: {destination}")
        atomic_replace(destination, payload)
    else:
        atomic_write(destination, payload)


def video_command(args: argparse.Namespace) -> None:
    kind = args.kind
    if kind == "tv":
        if args.season is None or args.episode is None:
            raise IngestError("TV conversion requires both --season and --episode.")
        if isinstance(args.season, bool) or not isinstance(args.season, int) or not 0 <= args.season <= 999:
            raise IngestError("Season must be an integer from 0 through 999.")
        if isinstance(args.episode, bool) or not isinstance(args.episode, int) or not 0 <= args.episode <= 9999:
            raise IngestError("Episode must be an integer from 0 through 9999.")
    source = Path(args.input).expanduser().resolve()
    if not source.is_file():
        raise IngestError("Input must be an existing regular file.")
    limits = load_media_limits()
    check_input_size(source, limits["MEDIA_MAX_INPUT_BYTES"])
    raw_air_date = getattr(args, "air_date", None)
    air_date = normalized_iso_date(raw_air_date) if raw_air_date else None
    if raw_air_date and (kind != "tv" or air_date is None):
        raise IngestError("--air-date requires a real YYYY-MM-DD date and is only valid for TV episodes.")
    title = args.title.strip()
    if not title:
        raise IngestError("Title must not be empty.")
    year = validate_year(args.year)
    media_folder = f"Films" if kind == "movie" else "Series"
    safe_title = safe_name(title)
    display_name = f"{safe_title} ({year})" if year else safe_title
    output_parts = [media_folder, display_name]
    library_root = ensure_destination(Path(args.output_dir), output_parts, ".marker").parent
    video_stem = display_name
    output_folder_parts = output_parts.copy()
    if kind == "tv":
        episode_title = safe_name(args.episode_title or f"Episode {args.episode}")
        video_stem = f"S{args.season:02d}E{args.episode:02d} - {episode_title}"
        output_folder_parts.extend([f"Saison {args.season:02d}", video_stem])
    destination = ensure_destination(Path(args.output_dir), output_folder_parts, video_stem + ".mp4")
    if source == destination.resolve():
        raise IngestError("Input and output paths must be different.")
    ffprobe = require_program("ffprobe")
    ffmpeg = require_program("ffmpeg")
    streams = probe_media(source, ffprobe, timeout=limits["MEDIA_FFMPEG_TIMEOUT_SECONDS"],
                          memory_limit_bytes=limits["MEDIA_FFMPEG_MEMORY_LIMIT_BYTES"],
                          cpu_quota_percent=limits["MEDIA_FFMPEG_CPU_QUOTA_PERCENT"],
                          host_min_available_bytes=limits["MEDIA_FFMPEG_HOST_MIN_AVAILABLE_BYTES"])["streams"]
    if len(_subtitle_candidates(streams)) > MAX_SUBTITLE_TRACKS:
        raise IngestError(f"At most {MAX_SUBTITLE_TRACKS} SRT subtitle tracks can be extracted.")
    metadata: dict[str, Any] = {"schemaVersion": 1, "type": "movie" if kind == "movie" else "series",
                                "title": title, "originalTitle": title, "year": year, "overview": "", "genres": [],
                                "rating": None, "durationMinutes": None, "cast": [], "source": {"provider": "manual"}}
    images: dict[str, bytes] = {}
    if not args.no_tmdb:
        key = os.environ.get("TMDB_API_KEY", "").strip()
        if not key:
            raise IngestError("TMDB_API_KEY is required for TMDb lookup; set it in the environment.")
        metadata, images = tmdb_metadata(kind, title, year, args.language, key)
    output_metadata_path = library_root / "metadata.json" if kind == "movie" else destination.parent / "metadata.json"
    # Fail before media work when any predictable output already exists.
    series_metadata_path = library_root / "metadata.json" if kind == "tv" else None
    subtitle_paths: list[Path] = []
    planned_subtitle_files: list[dict[str, str]] = []
    subtitle_streams = _subtitle_candidates(streams)
    for index, stream in enumerate(subtitle_streams):
        lang, label = _canonical_subtitle_language(stream.get("tags", {}).get("language") or args.subtitle_language or "und")
        prefix = f"{video_stem}." if kind == "tv" else ""
        filename = f"{prefix}sub_{lang}.vtt" if index == 0 else f"{prefix}sub_{lang}_{index + 1}.vtt"
        subtitle_paths.append(destination.parent / filename)
        planned_subtitle_files.append({"lang": lang, "label": label, "file": filename})
    episode_metadata: dict[str, Any] | None = None
    if kind == "movie":
        metadata["videoFile"] = destination.name
        metadata["subtitles"] = planned_subtitle_files
    else:
        episode_title = args.episode_title or f"Episode {args.episode}"
        episode_metadata = {
            "schemaVersion": 1,
            "type": "episode",
            "title": episode_title,
            "originalTitle": episode_title,
            "videoFile": destination.name,
            "seriesTitle": title,
            "seasonNumber": args.season,
            "episodeNumber": args.episode,
            "subtitles": planned_subtitle_files,
            "source": metadata.get("source", {"provider": "manual"}),
        }
        if air_date:
            episode_metadata["airDate"] = air_date

    # Validate every sidecar before starting the expensive transcode or writing images.
    metadata = _validated_metadata(metadata)
    if episode_metadata is not None:
        episode_metadata = _validated_metadata(episode_metadata)
    expected_outputs = [destination, output_metadata_path, *subtitle_paths]
    expected_outputs.extend(library_root / name for name in images if not (kind == "tv" and (library_root / name).exists()))
    if series_metadata_path is not None and not series_metadata_path.exists():
        expected_outputs.append(series_metadata_path)
    existing = next((path for path in expected_outputs if path.exists()), None)
    if existing is not None:
        raise IngestError(f"Refusing to overwrite existing file: {existing}")
    created: list[Path] = []
    try:
        transcode_video(source, destination, ffmpeg=ffmpeg, ffprobe=ffprobe, limits=limits, streams=streams)
        created.append(destination)
        subtitle_prefix = f"{video_stem}." if kind == "tv" else ""
        subtitle_files = extract_subtitles(source, destination.parent, streams, ffmpeg, args.subtitle_language,
                                           filename_prefix=subtitle_prefix, limits=limits)
        created.extend(destination.parent / item["file"] for item in subtitle_files)
        if subtitle_files != planned_subtitle_files:
            raise IngestError("Subtitle metadata changed after preflight validation; outputs were rolled back.")
        if episode_metadata is not None:
            episode_metadata["subtitles"] = subtitle_files
        for filename, image_data in images.items():
            image_destination = library_root / filename
            if kind == "tv" and image_destination.exists():
                metadata["posterFile" if filename.startswith("poster") else "backdropFile"] = filename
                continue
            atomic_write(image_destination, image_data)
            created.append(image_destination)
            metadata["posterFile" if filename.startswith("poster") else "backdropFile"] = filename
        if kind == "movie":
            write_json(output_metadata_path, metadata)
            created.append(output_metadata_path)
        else:
            write_json(output_metadata_path, episode_metadata)
            created.append(output_metadata_path)
            if not series_metadata_path.exists():
                write_json(series_metadata_path, metadata)
                created.append(series_metadata_path)
    except Exception:
        for path in reversed(created):
            try:
                path.unlink(missing_ok=True)
            except OSError:
                pass
        raise
    print(f"Prepared {destination}")
    print(f"Wrote {output_metadata_path}")


def load_music_sidecar(metadata_path: Path) -> tuple[dict[str, Any], bytes]:
    """Read and validate an existing album sidecar before any audio is copied."""
    if metadata_path.is_symlink() or not metadata_path.is_file():
        raise IngestError(f"Refusing to append to non-regular metadata sidecar: {metadata_path}")
    def unique_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
        value: dict[str, Any] = {}
        for key, item in pairs:
            if key in value:
                raise ValueError("duplicate object key")
            value[key] = item
        return value

    try:
        original_bytes = metadata_path.read_bytes()
        raw = json.loads(original_bytes.decode("utf-8"), object_pairs_hook=unique_object)
    except (OSError, UnicodeDecodeError, ValueError):
        raise IngestError(f"Existing metadata sidecar is unreadable or malformed: {metadata_path}") from None
    if not isinstance(raw, dict):
        raise IngestError(f"Existing metadata sidecar is not an object: {metadata_path}")
    try:
        normalized = _validated_metadata(raw)
    except IngestError as exc:
        raise IngestError(f"Existing metadata sidecar is invalid: {exc}") from None
    if normalized.get("type") != "music":
        raise IngestError("Existing sidecar is not a music album and cannot receive tracks.")
    if "tracks" not in normalized:
        legacy_track = {"audioFile": normalized["audioFile"], "title": PurePosixPath(normalized["audioFile"]).stem}
        for field in ("trackNumber", "discNumber"):
            if field in normalized:
                legacy_track[field] = normalized[field]
        normalized["tracks"] = [legacy_track]
    return normalized, original_bytes


def stage_command(args: argparse.Namespace) -> None:
    if args.category != "music":
        return _stage_command_unlocked(args)
    source = Path(args.input).expanduser().resolve()
    album = getattr(args, "album", None)
    album_title = safe_name(album if album else (getattr(args, "title", None) or source.stem))
    destination = ensure_destination(
        Path(args.output_dir),
        ["Musique", safe_name(getattr(args, "artist", None) or "Unknown Artist"), album_title],
        safe_name(source.name),
    )
    # This lock is keyed before the album directory exists, so concurrent first
    # tracks and later appends use the same inode and transaction boundary.
    with _music_stage_lock(destination.parent):
        return _stage_command_unlocked(args)


def _stage_command_unlocked(args: argparse.Namespace) -> None:
    source = Path(args.input).expanduser().resolve()
    if not source.is_file():
        raise IngestError("Input must be an existing regular file.")
    extract_chapters = bool(getattr(args, "extract_chapters", False))
    extracted_chapters: list[dict[str, Any]] = []
    ignored_chapters = 0
    if extract_chapters:
        if args.category != "audiobooks":
            raise IngestError("--extract-chapters is available only with --category audiobooks.")
        if source.suffix.lower() != ".m4b":
            raise IngestError("--extract-chapters requires an input file with the .m4b extension.")
        limits = load_media_limits()
        check_input_size(source, limits["MEDIA_MAX_INPUT_BYTES"])
        ffprobe = require_program("ffprobe")
        extracted_chapters, ignored_chapters = probe_m4b_chapters(source, ffprobe, limits=limits)
    if getattr(args, "track_title", None) and args.category != "music":
        raise IngestError("--track-title is available only with --category music.")
    category_map = {"music": "Musique", "audiobooks": "Podcasts", "comics": "BD"}
    year = validate_year(args.year)
    title = safe_name(args.album if args.category == "music" and args.album else (args.title or source.stem))
    parts = [category_map[args.category]]
    if args.category == "music":
        parts.extend([safe_name(args.artist or "Unknown Artist"), title])
    else:
        parts.append(title)
    filename = safe_name(source.name)
    destination = ensure_destination(Path(args.output_dir), parts, filename)
    if source == destination.resolve():
        raise IngestError("Input and output paths must be different.")
    metadata_path = destination.parent / "metadata.json"
    if destination.name.lower() == "metadata.json":
        raise IngestError("Source filename conflicts with the reserved metadata.json sidecar name.")
    if destination.exists() or destination.is_symlink():
        raise IngestError(f"Refusing to overwrite existing file: {destination}")
    metadata: dict[str, Any]
    previous_sidecar_bytes: bytes | None = None
    replacing_sidecar = False
    if args.category == "music":
        artist = safe_name(args.artist or "Unknown Artist")
        album_title = title
        track_title = safe_name(getattr(args, "track_title", None) or source.stem, fallback=source.stem)
        track = {"audioFile": filename, "title": track_title}
        track_number = getattr(args, "track_number", None)
        disc_number = getattr(args, "disc_number", None)
        if track_number is not None:
            track["trackNumber"] = track_number
        if disc_number is not None:
            track["discNumber"] = disc_number
        if metadata_path.exists() or metadata_path.is_symlink():
            current, previous_sidecar_bytes = load_music_sidecar(metadata_path)
            current_album = current.get("album") or current.get("title")
            if (not isinstance(current_album, str) or safe_name(current_album) != album_title
                    or not isinstance(current.get("title"), str) or safe_name(current["title"]) != album_title
                    or current.get("album") is not None and safe_name(current["album"]) != album_title):
                raise IngestError("Existing metadata sidecar belongs to a different album.")
            if args.artist and current.get("artist") != args.artist:
                raise IngestError("Existing metadata sidecar belongs to a different artist.")
            if year is not None and current.get("year") not in (None, year):
                raise IngestError("Existing metadata sidecar has a different album year.")
            if args.overview and current.get("overview") not in (None, "", args.overview):
                raise IngestError("Existing metadata sidecar has a different album description.")
            tracks = current["tracks"]
            if len(tracks) >= MAX_MUSIC_TRACKS:
                raise IngestError(f"Music album already has the maximum of {MAX_MUSIC_TRACKS} tracks.")
            identity = unicodedata.normalize("NFC", filename).casefold()
            if any(unicodedata.normalize("NFC", item["audioFile"]).casefold() == identity for item in tracks):
                raise IngestError("This filename is already listed in the album metadata.")
            metadata = dict(current)
            metadata["tracks"] = [dict(item) for item in tracks] + [track]
            metadata["audioFile"] = tracks[0]["audioFile"]
            metadata["album"] = album_title
            if not metadata.get("artist") and args.artist:
                metadata["artist"] = args.artist
            if year is not None and metadata.get("year") is None:
                metadata["year"] = year
            if args.overview and not metadata.get("overview"):
                metadata["overview"] = args.overview
            replacing_sidecar = True
        else:
            metadata = {"schemaVersion": 1, "type": "music", "title": album_title,
                        "originalTitle": album_title, "year": year, "overview": args.overview or "",
                        "audioFile": filename, "artist": args.artist, "album": album_title,
                        "source": {"provider": "manual"}, "tracks": [track]}
        if metadata.get("tracks"):
            first_track = metadata["tracks"][0]
            for field in ("trackNumber", "discNumber"):
                number = first_track.get(field)
                if number is not None:
                    metadata.setdefault(field, number)
        metadata = _validated_metadata(metadata)
    else:
        existing = next((path for path in (destination, metadata_path) if path.exists() or path.is_symlink()), None)
        if existing is not None:
            raise IngestError(f"Refusing to overwrite existing file: {existing}")
        media_type = {"audiobooks": "audiobook", "comics": "comic"}[args.category]
        file_field = "comicFile" if args.category == "comics" else "audioFile"
        metadata = {"schemaVersion": 1, "type": media_type, "title": title, "originalTitle": title, "year": year,
                    "overview": args.overview or "", file_field: filename, "source": {"provider": "manual"}}
        if args.artist:
            metadata["artist"] = args.artist
        for field in ("author", "narrator", "isbn", "volume_number", "page_count", "language", "credits"):
            value = getattr(args, field, None)
            if value is not None:
                output_field = {"volume_number": "volumeNumber", "page_count": "pageCount"}.get(field, field)
                metadata[output_field] = {"text": value} if field == "credits" else value
        if extracted_chapters:
            metadata["chapters"] = extracted_chapters
        metadata = _validated_metadata(metadata)
    temporary = _temp_path(destination)
    copied = False
    try:
        with source.open("rb") as incoming, temporary.open("xb") as outgoing:
            shutil.copyfileobj(incoming, outgoing, length=1024 * 1024)
            outgoing.flush()
            os.fsync(outgoing.fileno())
        finalize_no_clobber(temporary, destination)
        copied = True
        if replacing_sidecar:
            try:
                current_bytes = metadata_path.read_bytes()
            except OSError:
                raise IngestError("Existing metadata sidecar changed or disappeared while staging.") from None
            if current_bytes != previous_sidecar_bytes:
                raise IngestError("Existing metadata sidecar changed while staging; no metadata was replaced.")
        write_json(metadata_path, metadata, replace_existing=replacing_sidecar)
    except Exception:
        if copied:
            destination.unlink(missing_ok=True)
        raise
    finally:
        temporary.unlink(missing_ok=True)
    if extract_chapters and not extracted_chapters:
        print("No valid embedded chapters found; metadata.json omits chapters.")
    if extract_chapters and ignored_chapters:
        print(f"Warning: ignored {ignored_chapters} invalid or duplicate chapter entries.", file=sys.stderr)
    print(f"Staged {destination}")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Prepare local media for manual synchronization to Peergos.")
    parser.add_argument("--about", action="version", version=TMDB_ATTRIBUTION + "\nTMDb: https://www.themoviedb.org\nApproved logos and attribution: https://www.themoviedb.org/about/logos-attribution")
    commands = parser.add_subparsers(dest="command", required=True)
    video = commands.add_parser("video", help="Convert a movie or TV episode and optionally retrieve TMDb data.")
    video.add_argument("--input", required=True, help="Source video file; it is never modified.")
    video.add_argument("--output-dir", required=True, help="Explicit local library root (including a mounted folder if desired).")
    video.add_argument("--kind", choices=("movie", "tv"), required=True)
    video.add_argument("--title", required=True, help="Title to search on TMDb, or local title with --no-tmdb.")
    video.add_argument("--year", type=int)
    video.add_argument("--language", default="en-US", help="TMDb metadata/image language.")
    video.add_argument("--no-tmdb", action="store_true", help="Write basic local metadata without contacting TMDb.")
    video.add_argument("--season", type=int)
    video.add_argument("--episode", type=int)
    video.add_argument("--episode-title")
    video.add_argument("--air-date", help="Optional real episode air date in YYYY-MM-DD form.")
    video.add_argument("--subtitle-language", default="und")
    video.set_defaults(run=video_command)
    clip = commands.add_parser(
        "clip",
        help="Run a local Clip operation under verified adaptive CPU and memory limits.",
    )
    clip.add_argument("--input", required=True, help="Source media file; it is never modified.")
    clip.add_argument("--output", required=True, help="Explicit output file path; existing files are never replaced.")
    clip.add_argument("--operation", required=True,
                      choices=("cut-mp4", "remux-mp4", "audio-mp3", "audio-aac"))
    clip.add_argument("--start", type=float, help="Start time in seconds (cut-mp4 only; defaults to 0).")
    clip.add_argument("--end", type=float, help="Exclusive end time in seconds (cut-mp4 only).")
    clip.set_defaults(run=clip_command)
    stage = commands.add_parser("stage", help="Safely copy music, audiobook or comic into a library folder.")
    stage.add_argument("--input", required=True)
    stage.add_argument("--output-dir", required=True)
    stage.add_argument("--category", choices=("music", "audiobooks", "comics"), required=True)
    stage.add_argument("--title", help="Album, book or comic title; for music this remains the album-name fallback.")
    stage.add_argument("--artist", help="Artist or author (used for music folder or metadata).")
    stage.add_argument("--album", help="Album title for a music library entry.")
    stage.add_argument("--track-title", help="Track title for music; defaults to the source filename without its extension.")
    stage.add_argument("--track-number", type=int)
    stage.add_argument("--disc-number", type=int)
    stage.add_argument("--author", help="Book or comic author.")
    stage.add_argument("--narrator", help="Audiobook narrator.")
    stage.add_argument("--isbn")
    stage.add_argument("--volume-number", type=int)
    stage.add_argument("--page-count", type=int)
    stage.add_argument("--language", help="Media language tag, e.g. fr.")
    stage.add_argument("--credits", help="Additional credits.")
    stage.add_argument("--year", type=int)
    stage.add_argument("--overview", help="Optional user-supplied description.")
    stage.add_argument("--extract-chapters", action="store_true",
                       help="Read embedded M4B chapters through resource-limited ffprobe into metadata.json (audiobooks only).")
    stage.set_defaults(run=stage_command)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        args.run(args)
    except IngestError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        print("error: interrupted; temporary outputs are cleaned up", file=sys.stderr)
        return 130
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
