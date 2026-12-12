#!/usr/bin/env python3
"""Prepare local media for a Peergos library without changing source files.

Only the standard library is required. ffprobe and ffmpeg are optional system
programs needed for video conversion and subtitle extraction.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import uuid
from datetime import datetime, timezone
from pathlib import Path
from pathlib import PurePosixPath
from typing import Any, Callable


TMDB_API = "https://api.themoviedb.org/3"
TMDB_IMAGES = "https://image.tmdb.org"
TMDB_ATTRIBUTION = "This product uses the TMDB API but is not endorsed or certified by TMDB."
USER_AGENT = "guuu-media-ingest/1.0"
HTTP_TIMEOUT = 20
PROCESS_TIMEOUT = 60 * 60 * 2
_ENV_FILE_UNSET = object()

# These are safe defaults for modest workstations. Hard bounds prevent an
# accidental .env value from removing the resource limits altogether.
MEDIA_LIMIT_SPECS = {
    "MEDIA_FFMPEG_THREADS": (2, 1, 4),
    "MEDIA_FFMPEG_TIMEOUT_SECONDS": (PROCESS_TIMEOUT, 60, 60 * 60 * 4),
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
    match = re.match(r"^(\d{4})", str(value or ""))
    year = int(match.group(1)) if match else None
    return year if year is not None and 1800 <= year <= 2200 else None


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
    metadata: dict[str, Any] = {
        "schemaVersion": 1,
        "type": "movie" if kind == "movie" else "series",
        "title": str(shown_title),
        "originalTitle": str(detail.get("original_title") or detail.get("original_name") or shown_title),
        "year": year_from_date(release),
        "overview": str(detail.get("overview") or ""),
        "genres": [str(item.get("name")) for item in genres if isinstance(item, dict) and item.get("name")],
        "rating": detail.get("vote_average"),
        "durationMinutes": detail.get("runtime") if kind == "movie" else None,
        "cast": [str(item.get("name")) for item in cast if isinstance(item, dict) and item.get("name")][:20],
        "source": {"provider": "TMDb", "id": media_id, "mediaType": kind,
                   "url": f"https://www.themoviedb.org/{media_kind}/{media_id}",
                   "retrievedAt": datetime.now(timezone.utc).isoformat()},
    }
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


def run_program(argv: list[str], *, timeout: int = PROCESS_TIMEOUT) -> subprocess.CompletedProcess[str]:
    try:
        return subprocess.run(argv, check=True, capture_output=True, text=True, timeout=timeout, shell=False)
    except subprocess.TimeoutExpired:
        raise IngestError(f"{Path(argv[0]).name} timed out.") from None
    except subprocess.CalledProcessError as exc:
        # Diagnostics can contain paths and other caller-supplied values.
        raise IngestError(f"{Path(argv[0]).name} exited with status {exc.returncode}.") from None
    except OSError:
        raise IngestError(f"Could not start {Path(argv[0]).name}.") from None


def probe_media(source: Path, ffprobe: str, *, timeout: int = PROCESS_TIMEOUT) -> dict[str, Any]:
    completed = run_program([ffprobe, "-v", "error", "-show_streams", "-of", "json", str(source)], timeout=timeout)
    try:
        result = json.loads(completed.stdout)
    except json.JSONDecodeError:
        raise IngestError("ffprobe returned invalid JSON.") from None
    if not isinstance(result, dict) or not isinstance(result.get("streams"), list):
        raise IngestError("ffprobe returned an unexpected stream list.")
    return result


def transcode_video(source: Path, destination: Path, *, ffmpeg: str, ffprobe: str,
                    limits: dict[str, int] | None = None,
                    streams: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    if limits is None:
        limits = load_media_limits()
    check_input_size(source, limits["MEDIA_MAX_INPUT_BYTES"])
    if streams is None:
        streams = probe_media(source, ffprobe, timeout=limits["MEDIA_FFMPEG_TIMEOUT_SECONDS"])["streams"]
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
        run_program(args, timeout=limits["MEDIA_FFMPEG_TIMEOUT_SECONDS"])
        if not temporary.is_file() or temporary.stat().st_size == 0:
            raise IngestError("ffmpeg completed without producing an output file.")
        if temporary.stat().st_size >= limits["MEDIA_MAX_OUTPUT_BYTES"]:
            raise IngestError("ffmpeg reached MEDIA_MAX_OUTPUT_BYTES; the incomplete output was discarded.")
        finalize_no_clobber(temporary, destination)
    finally:
        temporary.unlink(missing_ok=True)
    return {"strategy": strategy, "videoCodec": video_codec, "audioCodecs": audio_codecs}


def extract_subtitles(source: Path, output_dir: Path, streams: list[dict[str, Any]], ffmpeg: str,
                      language: str, *, filename_prefix: str = "",
                      limits: dict[str, int] | None = None) -> list[dict[str, str]]:
    if limits is None:
        limits = load_media_limits()
    outputs = []
    candidates = [s for s in streams if s.get("codec_type") == "subtitle" and str(s.get("codec_name", "")).lower() in {"subrip", "srt"}]
    created: list[Path] = []
    try:
        for index, stream in enumerate(candidates):
            lang = safe_name(str(stream.get("tags", {}).get("language") or language or "und"), fallback="und", limit=12).lower()
            filename = f"{filename_prefix}sub_{lang}.vtt" if index == 0 else f"{filename_prefix}sub_{lang}_{index + 1}.vtt"
            destination = output_dir / filename
            temporary = _temp_path(destination)
            try:
                run_program([ffmpeg, "-nostdin", "-hide_banner", "-v", "error", "-y", "-i", str(source), "-map", f"0:{stream['index']}", "-c:s", "webvtt", "-fs", str(limits["MEDIA_MAX_OUTPUT_BYTES"]), str(temporary)], timeout=limits["MEDIA_FFMPEG_TIMEOUT_SECONDS"])
                if not temporary.is_file() or temporary.stat().st_size == 0:
                    raise IngestError("ffmpeg did not produce the expected WebVTT subtitle.")
                if temporary.stat().st_size >= limits["MEDIA_MAX_OUTPUT_BYTES"]:
                    raise IngestError("ffmpeg reached MEDIA_MAX_OUTPUT_BYTES while extracting subtitles.")
                finalize_no_clobber(temporary, destination)
                created.append(destination)
                outputs.append({"lang": lang, "label": lang, "file": filename})
            finally:
                temporary.unlink(missing_ok=True)
    except Exception:
        for path in created:
            path.unlink(missing_ok=True)
        raise
    return outputs


def write_json(destination: Path, value: dict[str, Any]) -> None:
    allowed = {"schemaVersion", "type", "title", "originalTitle", "year", "overview", "genres", "rating", "durationMinutes", "cast",
               "videoFile", "audioFile", "comicFile", "coverFile", "posterFile", "backdropFile", "subtitles", "source",
               "seriesTitle", "seasonNumber", "episodeNumber", "artist", "album", "trackNumber", "discNumber",
               "author", "narrator", "isbn", "volumeNumber", "pageCount", "language", "credits"}
    if not isinstance(value, dict) or type(value.get("schemaVersion")) is not int or value.get("schemaVersion") != 1 or value.get("type") not in {"movie", "series", "episode", "music", "audiobook", "comic"} or not isinstance(value.get("title"), str) or not value.get("title"):
        raise IngestError("Metadata did not satisfy the phase 5 schema requirements.")
    unknown = set(value) - allowed
    if unknown:
        raise IngestError("Metadata contains fields outside the supported schema.")
    normalized = {key: item for key, item in value.items() if item is not None}
    media_type = normalized["type"]
    required_file = {"movie": "videoFile", "episode": "videoFile", "music": "audioFile",
                     "audiobook": "audioFile", "comic": "comicFile"}.get(media_type)
    if required_file and required_file not in normalized:
        raise IngestError("Metadata is missing the media file field required by its type.")
    if media_type == "episode" and not all(key in normalized for key in ("seriesTitle", "seasonNumber", "episodeNumber")):
        raise IngestError("Episode metadata is missing its series, season, or episode number.")
    if "year" in normalized and (isinstance(normalized["year"], bool) or not isinstance(normalized["year"], int) or not 1800 <= normalized["year"] <= 2200):
        raise IngestError("Metadata year must be an integer from 1800 through 2200.")
    if "rating" in normalized and (isinstance(normalized["rating"], bool) or not isinstance(normalized["rating"], (int, float)) or not 0 <= normalized["rating"] <= 10):
        raise IngestError("Metadata rating must be between 0 and 10.")
    for field in ("durationMinutes", "trackNumber", "discNumber", "volumeNumber", "pageCount"):
        if field in normalized and (isinstance(normalized[field], bool) or not isinstance(normalized[field], int) or normalized[field] < (0 if field == "durationMinutes" else 1)):
            raise IngestError(f"Metadata {field} has an invalid value.")
    for field in ("title", "originalTitle", "overview", "seriesTitle", "artist", "album", "author", "narrator", "language", "isbn"):
        if field in normalized and not isinstance(normalized[field], str):
            raise IngestError(f"Metadata {field} must be a string.")
    for field in ("genres", "cast"):
        if field in normalized and (not isinstance(normalized[field], list) or not all(isinstance(item, str) for item in normalized[field])):
            raise IngestError(f"Metadata {field} must be a list of strings.")
    if "isbn" in normalized:
        compact_isbn = re.sub(r"[\s-]", "", normalized["isbn"])
        if not re.fullmatch(r"(?:\d{9}[\dXx]|\d{13})", compact_isbn):
            raise IngestError("ISBN must contain 10 or 13 digits (the final ISBN-10 character may be X).")
    for field in ("videoFile", "audioFile", "comicFile", "coverFile", "posterFile", "backdropFile"):
        if field in normalized:
            path = normalized[field]
            relative = PurePosixPath(path) if isinstance(path, str) else None
            if relative is None or not path or "\\" in path or relative.is_absolute() or ".." in relative.parts:
                raise IngestError(f"Metadata {field} must be a safe relative path.")
    if "subtitles" in normalized:
        subtitles = normalized["subtitles"]
        if not isinstance(subtitles, list):
            raise IngestError("Metadata subtitles must be a list.")
        for item in subtitles:
            if not isinstance(item, dict) or set(item) != {"file", "lang", "label"} or not all(isinstance(item[key], str) and item[key] for key in item):
                raise IngestError("Each subtitle must provide file, lang, and label strings.")
            path = PurePosixPath(item["file"])
            if "\\" in item["file"] or path.is_absolute() or ".." in path.parts:
                raise IngestError("Subtitle file path must be relative and safe.")
    if "source" in normalized:
        source = normalized["source"]
        source_allowed = {"provider", "id", "mediaType", "url", "retrievedAt"}
        if not isinstance(source, dict) or set(source) - source_allowed or source.get("provider") not in {"TMDb", "manual", "other"}:
            raise IngestError("Metadata source did not satisfy the provenance schema.")
        if "mediaType" in source and source["mediaType"] not in {"movie", "tv"}:
            raise IngestError("Metadata source mediaType must be movie or tv.")
        if "id" in source and (isinstance(source["id"], bool) or not isinstance(source["id"], (int, str))):
            raise IngestError("Metadata source id must be a string or integer.")
        if "url" in source and (not isinstance(source["url"], str) or not source["url"].startswith("https://")):
            raise IngestError("Metadata source URL must use HTTPS.")
        if "retrievedAt" in source:
            try:
                datetime.fromisoformat(str(source["retrievedAt"]).replace("Z", "+00:00"))
            except ValueError:
                raise IngestError("Metadata source retrievedAt must be an ISO 8601 timestamp.") from None
    if "credits" in normalized and (not isinstance(normalized["credits"], dict) or set(normalized["credits"]) - {"text", "url"} or not isinstance(normalized["credits"].get("text"), str)):
        raise IngestError("Metadata credits must be an object with text and optional URL.")
    if "credits" in normalized and "url" in normalized["credits"] and (not isinstance(normalized["credits"]["url"], str) or not normalized["credits"]["url"].startswith("https://")):
        raise IngestError("Metadata credits URL must use HTTPS.")
    atomic_write(destination, (json.dumps(normalized, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))


def video_command(args: argparse.Namespace) -> None:
    source = Path(args.input).expanduser().resolve()
    if not source.is_file():
        raise IngestError("Input must be an existing regular file.")
    limits = load_media_limits()
    check_input_size(source, limits["MEDIA_MAX_INPUT_BYTES"])
    kind = args.kind
    title = args.title.strip()
    if not title:
        raise IngestError("Title must not be empty.")
    year = validate_year(args.year)
    media_folder = f"Films" if kind == "movie" else "Series"
    safe_title = safe_name(title)
    display_name = f"{safe_title} ({year})" if year else safe_title
    if kind == "tv" and (args.season is None or args.episode is None):
        raise IngestError("TV conversion requires both --season and --episode.")
    output_parts = [media_folder, display_name]
    library_root = ensure_destination(Path(args.output_dir), output_parts, ".marker").parent
    video_stem = display_name
    output_folder_parts = output_parts.copy()
    if kind == "tv":
        if args.season < 0 or args.episode < 1:
            raise IngestError("Season must be zero or greater and episode must be one or greater.")
        episode_title = safe_name(args.episode_title or f"Episode {args.episode}")
        video_stem = f"S{args.season:02d}E{args.episode:02d} - {episode_title}"
        output_folder_parts.extend([f"Saison {args.season:02d}", video_stem])
    destination = ensure_destination(Path(args.output_dir), output_folder_parts, video_stem + ".mp4")
    if source == destination.resolve():
        raise IngestError("Input and output paths must be different.")
    ffprobe = require_program("ffprobe")
    ffmpeg = require_program("ffmpeg")
    streams = probe_media(source, ffprobe, timeout=limits["MEDIA_FFMPEG_TIMEOUT_SECONDS"])["streams"]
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
    subtitle_paths = []
    subtitle_streams = [s for s in streams if s.get("codec_type") == "subtitle" and str(s.get("codec_name", "")).lower() in {"subrip", "srt"}]
    for index, stream in enumerate(subtitle_streams):
        lang = safe_name(str(stream.get("tags", {}).get("language") or args.subtitle_language or "und"), fallback="und", limit=12).lower()
        prefix = f"{video_stem}." if kind == "tv" else ""
        subtitle_paths.append(destination.parent / (f"{prefix}sub_{lang}.vtt" if index == 0 else f"{prefix}sub_{lang}_{index + 1}.vtt"))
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
        if kind == "movie":
            metadata["videoFile"] = destination.name
            metadata["subtitles"] = subtitle_files
        else:
            episode_title = args.episode_title or f"Episode {args.episode}"
            episode_metadata = {"schemaVersion": 1, "type": "episode", "title": episode_title,
                                "originalTitle": episode_title,
                                "videoFile": destination.name, "seriesTitle": title,
                                "seasonNumber": args.season, "episodeNumber": args.episode,
                                "subtitles": subtitle_files, "source": metadata.get("source", {"provider": "manual"})}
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


def stage_command(args: argparse.Namespace) -> None:
    source = Path(args.input).expanduser().resolve()
    if not source.is_file():
        raise IngestError("Input must be an existing regular file.")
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
    existing = next((path for path in (destination, metadata_path) if path.exists()), None)
    if existing is not None:
        raise IngestError(f"Refusing to overwrite existing file: {existing}")
    temporary = _temp_path(destination)
    copied = False
    try:
        with source.open("rb") as incoming, temporary.open("xb") as outgoing:
            shutil.copyfileobj(incoming, outgoing, length=1024 * 1024)
            outgoing.flush()
            os.fsync(outgoing.fileno())
        finalize_no_clobber(temporary, destination)
        copied = True
        media_type = {"music": "music", "audiobooks": "audiobook", "comics": "comic"}[args.category]
        file_field = "comicFile" if args.category == "comics" else "audioFile"
        metadata = {"schemaVersion": 1, "type": media_type, "title": title, "originalTitle": title, "year": year,
                    "overview": args.overview or "", file_field: filename, "source": {"provider": "manual"}}
        if args.artist:
            metadata["artist"] = args.artist
        for field in ("album", "track_number", "disc_number", "author", "narrator", "isbn", "volume_number", "page_count", "language", "credits"):
            value = getattr(args, field, None)
            if value is not None:
                output_field = {"track_number": "trackNumber", "disc_number": "discNumber", "volume_number": "volumeNumber", "page_count": "pageCount"}.get(field, field)
                metadata[output_field] = {"text": value} if field == "credits" else value
        write_json(metadata_path, metadata)
    except Exception:
        if copied:
            destination.unlink(missing_ok=True)
        raise
    finally:
        temporary.unlink(missing_ok=True)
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
    video.add_argument("--subtitle-language", default="und")
    video.set_defaults(run=video_command)
    stage = commands.add_parser("stage", help="Safely copy music, audiobook or comic into a library folder.")
    stage.add_argument("--input", required=True)
    stage.add_argument("--output-dir", required=True)
    stage.add_argument("--category", choices=("music", "audiobooks", "comics"), required=True)
    stage.add_argument("--title", help="Album, book or comic title; defaults to source filename.")
    stage.add_argument("--artist", help="Artist or author (used for music folder or metadata).")
    stage.add_argument("--album", help="Album title for a music library entry.")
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
