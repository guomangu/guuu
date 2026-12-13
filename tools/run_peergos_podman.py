#!/usr/bin/env python3
"""Start the pinned Peergos image with explicit rootless Podman cgroup limits.

S3 credentials are read only by build_peergos_config.py and written to the
private mounted config file. This module never places them in argv, env, logs,
or Podman inspect metadata.
"""

from __future__ import annotations

import argparse
import ipaddress
import importlib.util
import os
import re
import shlex
import socket
import stat
import subprocess
import sys
import time
from pathlib import Path
from typing import Callable, Mapping, Sequence


PROJECT_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_ENV_FILE = PROJECT_ROOT / ".env"
CONTAINER_NAME = "guuu-peergos-runtime-test"
CONTAINER_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$")
CGROUP_FILES = ("memory.max", "memory.swap.max", "cpu.max")
SAFE_PROCESS_ENV = (
    "PATH", "HOME", "XDG_RUNTIME_DIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME",
    "XDG_CACHE_HOME", "DBUS_SESSION_BUS_ADDRESS", "TMPDIR", "LANG", "LC_ALL",
)
SIZE_RE = re.compile(r"^(\d+)([bBkKmMgGtT]?)$")
HOST_RE = re.compile(r"^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?|\d{1,3}(?:\.\d{1,3}){3})$")
IMAGE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/:@+-]*$")
SS_SCOPE_RE = re.compile(r"^[A-Za-z0-9_.-]{1,15}$")
MIN_AVAILABLE_MEMORY_BYTES = 2 * 1024**3
MAX_SWAP_RATE_KIB_PER_SECOND = 64
MAX_SWAP_WINDOW_BYTES = 1024 * 1024


class RunnerError(ValueError):
    """Safe-to-print operator error that never includes .env values."""


def _load_builder():
    path = PROJECT_ROOT / "tools" / "build_peergos_config.py"
    spec = importlib.util.spec_from_file_location("build_peergos_config", path)
    if spec is None or spec.loader is None:
        raise RunnerError("The secure Peergos config builder is unavailable.")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def parse_size(value: str) -> int:
    """Parse a Podman byte quantity using binary k/m/g/t suffixes."""
    match = SIZE_RE.fullmatch(value)
    if not match:
        raise RunnerError("A memory limit has an unsupported format.")
    number = int(match.group(1))
    suffix = match.group(2).lower()
    exponent = {"": 0, "b": 0, "k": 1, "m": 2, "g": 3, "t": 4}[suffix]
    result = number * (1024**exponent)
    if result <= 0:
        raise RunnerError("Memory limits must be positive.")
    return result


def _required(values: Mapping[str, str], key: str, default: str | None = None) -> str:
    value = values.get(key, default)
    if value is None or value == "":
        raise RunnerError(f"Missing required non-secret setting: {key}.")
    if value != value.strip() or any(ord(char) < 32 or ord(char) == 127 for char in value):
        raise RunnerError(f"Invalid non-secret setting: {key}.")
    return value


def _container_name(values: Mapping[str, str]) -> str:
    name = _required(values, "PEERGOS_CONTAINER_NAME", CONTAINER_NAME)
    if not CONTAINER_NAME_RE.fullmatch(name):
        raise RunnerError(
            "PEERGOS_CONTAINER_NAME must be 1-63 safe ASCII letters, digits, dots, underscores or hyphens, "
            "starting with a letter or digit."
        )
    return name


def _port(values: Mapping[str, str], key: str, default: str) -> int:
    raw = _required(values, key, default)
    if not raw.isdecimal() or not 1 <= int(raw) <= 65535:
        raise RunnerError(f"Invalid port setting: {key}.")
    return int(raw)


def _bool(values: Mapping[str, str], key: str, default: str) -> str:
    result = _required(values, key, default).lower()
    if result not in {"true", "false"}:
        raise RunnerError(f"Invalid boolean setting: {key}.")
    return result


def _safe_java_options(value: str) -> str:
    try:
        options = shlex.split(value, posix=True)
    except ValueError:
        raise RunnerError("JAVA_TOOL_OPTIONS has unsupported syntax.") from None
    allowed = re.compile(r"^(?:-Xms\d+[kKmMgG]?|-Xmx\d+[kKmMgG]?|-XX:ActiveProcessorCount=\d+)$")
    if not options or any(not allowed.fullmatch(option) for option in options):
        raise RunnerError("JAVA_TOOL_OPTIONS must contain only bounded heap and processor options.")
    return " ".join(options)


def _configured_hosts_may_overlap(left: str, right: str) -> bool:
    """Conservatively determine whether two configured IPv4/hostname binds overlap."""
    if left == right or left == "0.0.0.0" or right == "0.0.0.0":
        return True
    try:
        left_ip = ipaddress.ip_address(left)
        right_ip = ipaddress.ip_address(right)
    except ValueError:
        # Hostnames may resolve to the same address. Do not perform DNS while
        # constructing a command; treat ambiguous same-port binds as conflict.
        return True
    return left_ip == right_ip


def _configured_port_bindings(values: Mapping[str, str]) -> tuple[tuple[str, int, str], ...]:
    """Return the host-side listeners created by the Peergos container."""
    return (
        (
            _required(values, "PEERGOS_WEB_PUBLISHED_HOST", "10.8.0.4"),
            _port(values, "PEERGOS_WEB_PUBLISHED_PORT", "8888"),
            "tcp",
        ),
        (
            _required(values, "PEERGOS_API_PUBLISHED_HOST", "10.8.0.4"),
            _port(values, "PEERGOS_API_PUBLISHED_PORT", "3333"),
            "tcp",
        ),
        (
            _required(values, "PUBLIC_BIND_HOST", "0.0.0.0"),
            _port(values, "PEERGOS_P2P_PUBLISHED_PORT", "4001"),
            "tcp",
        ),
        (
            _required(values, "PUBLIC_BIND_HOST", "0.0.0.0"),
            _port(values, "PEERGOS_P2P_PUBLISHED_PORT", "4001"),
            "udp",
        ),
    )


def _assert_configured_bindings_do_not_overlap(
    bindings: Sequence[tuple[str, int, str]],
) -> None:
    for index, (host, port, protocol) in enumerate(bindings):
        for other_host, other_port, other_protocol in bindings[index + 1 :]:
            # TCP and UDP have separate port spaces; all HTTP mappings and P2P
            # TCP still share the TCP space. Wildcards and unresolved hostnames
            # are treated conservatively when the port is the same.
            if (
                protocol == other_protocol
                and port == other_port
                and _configured_hosts_may_overlap(host, other_host)
            ):
                raise RunnerError("Configured Peergos host ports overlap; refusing to start.")


def build_run_command(values: Mapping[str, str], config_path: Path) -> list[str]:
    """Construct an argv allowlist. S3 settings are intentionally not read here."""
    image = _required(values, "PEERGOS_IMAGE")
    container_name = _container_name(values)
    if not IMAGE_RE.fullmatch(image) or not ("@sha256:" in image or ":" in image.rsplit("/", 1)[-1]):
        raise RunnerError("PEERGOS_IMAGE must be an explicitly tagged or digest-pinned image.")
    domain = _required(values, "PEERGOS_DOMAIN")
    if not HOST_RE.fullmatch(domain):
        raise RunnerError("PEERGOS_DOMAIN must be a hostname without a scheme.")

    ram = parse_size(_required(values, "PEERGOS_MEMORY_LIMIT"))
    total = parse_size(_required(values, "PEERGOS_MEMORY_SWAP_LIMIT"))
    if total < ram:
        raise RunnerError("PEERGOS_MEMORY_SWAP_LIMIT must be at least PEERGOS_MEMORY_LIMIT.")
    cpu = _required(values, "PEERGOS_CPU_LIMIT")
    try:
        cpus = float(cpu)
    except ValueError:
        raise RunnerError("PEERGOS_CPU_LIMIT must be a positive number.") from None
    if not (0 < cpus <= 64):
        raise RunnerError("PEERGOS_CPU_LIMIT must be between 0 and 64.")

    data_path = Path(values.get("PEERGOS_DATA_DIR", "./peergos-data"))
    if not data_path.is_absolute():
        data_path = PROJECT_ROOT / data_path
    data_path = data_path.resolve(strict=False)
    if ":" in str(data_path):
        raise RunnerError("PEERGOS_DATA_DIR cannot contain a colon for a Podman volume.")
    if not config_path.is_file() or config_path.is_symlink():
        raise RunnerError("The generated Peergos config is missing or unsafe.")
    config_stat = config_path.stat()
    if stat.S_IMODE(config_stat.st_mode) != 0o600 or config_stat.st_uid != os.getuid():
        raise RunnerError("The generated Peergos config must be owned by this user with mode 0600.")
    if config_path.parent.resolve() != data_path:
        raise RunnerError("The generated config is outside PEERGOS_DATA_DIR.")

    web_host = _required(values, "PEERGOS_WEB_PUBLISHED_HOST", "10.8.0.4")
    if not HOST_RE.fullmatch(web_host):
        raise RunnerError("PEERGOS_WEB_PUBLISHED_HOST must be an IP address or hostname.")
    web_port = _port(values, "PEERGOS_WEB_PUBLISHED_PORT", "8888")
    api_host = _required(values, "PEERGOS_API_PUBLISHED_HOST", "10.8.0.4")
    if not HOST_RE.fullmatch(api_host):
        raise RunnerError("PEERGOS_API_PUBLISHED_HOST must be an IP address or hostname.")
    api_port = _port(values, "PEERGOS_API_PUBLISHED_PORT", "3333")
    p2p_host = _required(values, "PUBLIC_BIND_HOST", "0.0.0.0")
    if not HOST_RE.fullmatch(p2p_host):
        raise RunnerError("PUBLIC_BIND_HOST must be an IP address or hostname.")
    p2p_port = _port(values, "PEERGOS_P2P_PUBLISHED_PORT", "4001")
    _assert_configured_bindings_do_not_overlap(_configured_port_bindings(values))
    java_options = _safe_java_options(_required(values, "JAVA_TOOL_OPTIONS"))
    max_users = _required(values, "PEERGOS_MAX_USERS", "5")
    quota = _required(values, "PEERGOS_DEFAULT_QUOTA", "2199023255552")
    if not max_users.isdecimal() or int(max_users) < 1 or not quota.isdecimal() or int(quota) < 1:
        raise RunnerError("Peergos account defaults must be positive integers.")

    return [
        "podman", "run", "--detach", "--pull=never", "--name", container_name,
        "--memory", _required(values, "PEERGOS_MEMORY_LIMIT"),
        "--memory-swap", _required(values, "PEERGOS_MEMORY_SWAP_LIMIT"),
        "--cpus", cpu,
        "--env", "PEERGOS_PATH=/opt/peergos/data",
        "--env", f"JAVA_TOOL_OPTIONS={java_options}",
        # `:Z` assigns a private SELinux MCS label for this container's volume.
        "--volume", f"{data_path}:/opt/peergos/data:rw,Z",
        "--publish", f"{web_host}:{web_port}:8000/tcp",
        "--publish", f"{api_host}:{api_port}:8000/tcp",
        "--publish", f"{p2p_host}:{p2p_port}:4001/tcp",
        "--publish", f"{p2p_host}:{p2p_port}:4001/udp",
        image,
        "daemon", "-listen-host", "0.0.0.0", "-port", "8000",
        "-public-domain", domain, "-public-server", "true", "-use-s3", "true",
        "-authed-s3-reads", _bool(values, "PEERGOS_AUTHED_S3_READS", "true"),
        "-direct-s3-writes", _bool(values, "PEERGOS_DIRECT_S3_WRITES", "true"),
        "-max-users", max_users, "-default-quota", quota,
    ]


def verify_cgroup_limits(
    container_name: str,
    memory_limit: int,
    swap_total: int,
    cpu_limit: float,
    command_runner: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
    process_env: Mapping[str, str] | None = None,
) -> bool:
    """Read and compare the effective v2 cgroup controls from inside the container."""
    result = command_runner(
        ["podman", "exec", container_name, "cat", *(f"/sys/fs/cgroup/{name}" for name in CGROUP_FILES)],
        capture_output=True,
        text=True,
        check=False,
        timeout=15,
        env=dict(process_env) if process_env is not None else _safe_process_environment(),
    )
    if result.returncode != 0:
        raise RunnerError("Could not read the Peergos cgroup limits; the container will be stopped.")
    lines = result.stdout.splitlines()
    if len(lines) != 3:
        raise RunnerError("The Peergos cgroup response is incomplete; the container will be stopped.")
    try:
        actual_memory = int(lines[0])
        actual_swap = int(lines[1])
        quota_text, period_text = lines[2].split()
        actual_cpus = int(quota_text) / int(period_text) if quota_text != "max" else float("inf")
    except (ValueError, ZeroDivisionError):
        raise RunnerError("The Peergos cgroup values are invalid; the container will be stopped.") from None
    expected_swap = swap_total - memory_limit
    if actual_memory != memory_limit or actual_swap != expected_swap or abs(actual_cpus - cpu_limit) > 0.001:
        raise RunnerError("Effective Peergos cgroup limits do not match configuration; the container will be stopped.")
    return True


def verify_image_cgroup_limits(
    image: str,
    memory: str,
    memory_swap: str,
    cpus: str,
    memory_limit: int,
    swap_total: int,
    cpu_limit: float,
    command_runner: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
    process_env: Mapping[str, str] | None = None,
) -> bool:
    """Probe the pinned image with no network/config before starting Peergos."""
    result = command_runner(
        [
            "podman", "run", "--rm", "--pull=never", "--network", "none",
            "--memory", memory, "--memory-swap", memory_swap, "--cpus", cpus,
            "--entrypoint", "cat", image,
            *(f"/sys/fs/cgroup/{name}" for name in CGROUP_FILES),
        ],
        capture_output=True,
        text=True,
        check=False,
        timeout=30,
        env=dict(process_env) if process_env is not None else _safe_process_environment(),
    )
    if result.returncode != 0:
        raise RunnerError("The isolated image cgroup probe failed; Peergos will not be started.")
    lines = result.stdout.splitlines()
    if len(lines) != 3:
        raise RunnerError("The isolated image cgroup probe returned incomplete values; Peergos will not be started.")
    try:
        actual_memory = int(lines[0])
        actual_swap = int(lines[1])
        quota_text, period_text = lines[2].split()
        actual_cpus = int(quota_text) / int(period_text) if quota_text != "max" else float("inf")
    except (ValueError, ZeroDivisionError):
        raise RunnerError("The isolated image cgroup probe returned invalid values; Peergos will not be started.") from None
    if (
        actual_memory != memory_limit
        or actual_swap != swap_total - memory_limit
        or abs(actual_cpus - cpu_limit) > 0.001
    ):
        raise RunnerError("The isolated image does not enforce the requested cgroup limits; Peergos will not be started.")
    return True


def config_path_for(values: Mapping[str, str]) -> Path:
    data_dir = Path(values.get("PEERGOS_DATA_DIR", "./peergos-data"))
    if not data_dir.is_absolute():
        data_dir = PROJECT_ROOT / data_dir
    return data_dir.resolve(strict=False) / "config"


def validate_existing_config(values: Mapping[str, str], config_path: Path, builder) -> bool:
    """Check existing private config is current without writing or printing it."""
    if config_path.is_symlink() or not config_path.is_file():
        raise RunnerError("A private Peergos config must already exist for dry-run.")
    info = config_path.stat()
    if stat.S_IMODE(info.st_mode) != 0o600 or info.st_uid != os.getuid():
        raise RunnerError("The existing Peergos config must be owned by this user with mode 0600.")
    try:
        current = config_path.read_text(encoding="utf-8")
        expected = builder.render_config(values, existing=current)
    except (OSError, UnicodeDecodeError, ValueError):
        raise RunnerError("The existing Peergos config cannot be safely validated.") from None
    if expected != current:
        raise RunnerError("The existing Peergos config does not match the selected .env.")
    return True


def ensure_config(values: Mapping[str, str], builder, env_file: Path) -> Path:
    """Refuse insecure existing files, then atomically create/update mode 0600."""
    config_path = config_path_for(values)
    if config_path.exists() or config_path.is_symlink():
        if config_path.is_symlink() or not config_path.is_file():
            raise RunnerError("The existing Peergos config is not a regular file.")
        info = config_path.stat()
        if stat.S_IMODE(info.st_mode) != 0o600 or info.st_uid != os.getuid():
            raise RunnerError("The existing Peergos config must be owned by this user with mode 0600.")
    try:
        generated = builder.build(env_file=env_file)
    except ValueError:
        raise RunnerError("Peergos config generation failed safely.") from None
    if generated != config_path:
        raise RunnerError("The generated Peergos config path is inconsistent.")
    return config_path


def _read_meminfo(path: Path) -> int:
    for row in path.read_text(encoding="ascii").splitlines():
        if row.startswith("MemAvailable:"):
            return int(row.split()[1]) * 1024
    raise RunnerError("MemAvailable is unavailable; refusing to start Peergos.")


def _read_swap_pages(path: Path) -> tuple[int, int]:
    values = {}
    for row in path.read_text(encoding="ascii").splitlines():
        parts = row.split()
        if not parts or parts[0] not in {"pswpin", "pswpout"}:
            continue
        if len(parts) != 2 or not re.fullmatch(r"[0-9]+", parts[1]) or parts[0] in values:
            raise RunnerError("Swap activity counters are invalid; refusing to start Peergos.")
        values[parts[0]] = int(parts[1])
    if set(values) != {"pswpin", "pswpout"}:
        raise RunnerError("Swap activity counters are unavailable; refusing to start Peergos.")
    return values["pswpin"], values["pswpout"]


def check_resource_gate(
    proc_root: Path = Path("/proc"),
    sleeper: Callable[[float], None] = time.sleep,
    samples: int = 5,
    interval: float = 2.0,
) -> None:
    """Gate launch on RAM and swap over ``samples`` intervals (default 10 s).

    Each direction allows at most 64 KiB/s per interval and at most 1 MiB
    cumulatively over the window. MemAvailable must stay at or above 2 GiB.
    ``pswpin``/``pswpout`` are page counts, converted using the host page size.
    Small background swap-out is tolerated within those same strict bounds;
    sustained pressure or counter anomalies still block startup.
    """
    if samples < 1 or interval <= 0:
        raise RunnerError("The resource preflight window must have positive intervals.")
    try:
        page_size = int(os.sysconf("SC_PAGE_SIZE"))
    except (OSError, ValueError):
        raise RunnerError("Could not determine the host page size; refusing to start Peergos.") from None
    if page_size <= 0:
        raise RunnerError("Could not determine the host page size; refusing to start Peergos.")

    meminfo = proc_root / "meminfo"
    vmstat = proc_root / "vmstat"
    try:
        previous_swap = _read_swap_pages(vmstat)
        previous_mem = _read_meminfo(meminfo)
    except RunnerError:
        raise
    except (OSError, ValueError):
        raise RunnerError("Could not sample host RAM or swap; refusing to start Peergos.") from None
    total_swap_in_bytes = 0
    total_swap_out_bytes = 0
    per_interval_limit_bytes = MAX_SWAP_RATE_KIB_PER_SECOND * 1024 * interval

    # `samples` counts intervals, not readings: five 2 s intervals means six
    # observations spanning a real 10 s window, including both endpoints.
    for _ in range(samples):
        if previous_mem < MIN_AVAILABLE_MEMORY_BYTES:
            raise RunnerError("MemAvailable fell below 2 GiB; refusing to start Peergos.")
        sleeper(interval)
        try:
            current_mem = _read_meminfo(meminfo)
            current_swap = _read_swap_pages(vmstat)
        except RunnerError:
            raise
        except (OSError, ValueError):
            raise RunnerError("Could not sample host RAM or swap; refusing to start Peergos.") from None
        if current_mem < MIN_AVAILABLE_MEMORY_BYTES:
            raise RunnerError("MemAvailable fell below 2 GiB; refusing to start Peergos.")

        swap_in_pages = current_swap[0] - previous_swap[0]
        swap_out_pages = current_swap[1] - previous_swap[1]
        if swap_in_pages < 0 or swap_out_pages < 0:
            raise RunnerError("Host swap counters decreased; refusing to start Peergos.")

        swap_in_bytes = swap_in_pages * page_size
        swap_out_bytes = swap_out_pages * page_size
        total_swap_in_bytes += swap_in_bytes
        total_swap_out_bytes += swap_out_bytes
        if swap_in_bytes > per_interval_limit_bytes:
            rate_kib_per_second = swap_in_bytes / interval / 1024
            raise RunnerError(
                f"Swap-in reached {rate_kib_per_second:.1f} KiB/s, exceeding the "
                f"{MAX_SWAP_RATE_KIB_PER_SECOND} KiB/s interval limit; refusing to start Peergos."
            )
        if swap_out_bytes > per_interval_limit_bytes:
            rate_kib_per_second = swap_out_bytes / interval / 1024
            raise RunnerError(
                f"Swap-out reached {rate_kib_per_second:.1f} KiB/s, exceeding the "
                f"{MAX_SWAP_RATE_KIB_PER_SECOND} KiB/s interval limit; refusing to start Peergos."
            )
        if total_swap_in_bytes > MAX_SWAP_WINDOW_BYTES:
            raise RunnerError(
                f"Swap-in reached {total_swap_in_bytes} bytes, exceeding the "
                f"{MAX_SWAP_WINDOW_BYTES}-byte (1 MiB) window limit; refusing to start Peergos."
            )
        if total_swap_out_bytes > MAX_SWAP_WINDOW_BYTES:
            raise RunnerError(
                f"Swap-out reached {total_swap_out_bytes} bytes, exceeding the "
                f"{MAX_SWAP_WINDOW_BYTES}-byte (1 MiB) window limit; refusing to start Peergos."
            )

        previous_mem = current_mem
        previous_swap = current_swap


def _check_host(command_runner: Callable[..., subprocess.CompletedProcess[str]]) -> None:
    result = command_runner(
        ["podman", "info", "--format", "{{.Host.Security.Rootless}} {{.Host.CgroupsVersion}}"],
        capture_output=True,
        text=True,
        check=False,
        timeout=15,
        env=_safe_process_environment(),
    )
    if result.returncode != 0 or result.stdout.strip() != "true v2":
        raise RunnerError("A rootless Podman host with cgroups v2 is required.")


def _assert_container_name_free(
    command_runner: Callable[..., subprocess.CompletedProcess[str]],
    container_name: str,
) -> None:
    result = command_runner(
        ["podman", "container", "exists", container_name],
        capture_output=True,
        text=True,
        check=False,
        timeout=15,
        env=_safe_process_environment(),
    )
    if result.returncode == 0:
        raise RunnerError(f"A container named {container_name} already exists; choose an unused name before proceeding.")
    if result.returncode != 1:
        raise RunnerError("Could not safely check the Peergos container name.")


def _parse_ss_local_endpoint(token: str) -> tuple[str, int]:
    """Parse the local endpoint column printed by ``ss``."""
    scope: str | None = None
    if token.startswith("["):
        closing = token.find("]")
        if closing < 0:
            raise RunnerError("Could not safely parse the host listening-socket table.")
        address = token[1:closing]
        suffix = token[closing + 1 :]
        if suffix.startswith(":"):
            raw_port = suffix[1:]
        elif suffix.startswith("%") and ":" in suffix:
            scope, raw_port = suffix[1:].rsplit(":", 1)
            if not SS_SCOPE_RE.fullmatch(scope):
                raise RunnerError("Could not safely parse the host listening-socket table.")
        else:
            raise RunnerError("Could not safely parse the host listening-socket table.")
    else:
        if ":" not in token:
            raise RunnerError("Could not safely parse the host listening-socket table.")
        address, raw_port = token.rsplit(":", 1)

    if not raw_port.isdecimal() or not 1 <= int(raw_port) <= 65535 or not address:
        raise RunnerError("Could not safely parse the host listening-socket table.")
    if address == "*" and scope is not None:
        raise RunnerError("Could not safely parse the host listening-socket table.")
    if address != "*":
        if address.count("%") > 1:
            raise RunnerError("Could not safely parse the host listening-socket table.")
        if "%" in address:
            address, embedded_scope = address.rsplit("%", 1)
            if not SS_SCOPE_RE.fullmatch(embedded_scope) or scope is not None:
                raise RunnerError("Could not safely parse the host listening-socket table.")
            scope = embedded_scope
        try:
            address = str(ipaddress.ip_address(address))
        except ValueError:
            raise RunnerError("Could not safely parse the host listening-socket table.") from None
        if scope is not None:
            address = f"{address}%{scope}"
    return address, int(raw_port)


def _read_ss_listeners(
    command_runner: Callable[..., subprocess.CompletedProcess[str]],
    protocol: str,
) -> list[tuple[str, int]]:
    """Read listening endpoints via ss, refusing unavailable or malformed data."""
    if protocol == "tcp":
        args = ["ss", "-H", "-ltn"]
    elif protocol == "udp":
        args = ["ss", "-H", "-lun"]
    else:
        raise RunnerError("Unsupported host socket protocol in port preflight.")
    try:
        result = command_runner(
            args,
            capture_output=True,
            text=True,
            check=False,
            timeout=5,
            env=_safe_process_environment(),
        )
    except (OSError, subprocess.SubprocessError):
        raise RunnerError("Could not safely inspect host listening sockets; refusing to start Peergos.") from None
    returncode = getattr(result, "returncode", None)
    stdout = getattr(result, "stdout", None)
    if returncode != 0 or not isinstance(stdout, str):
        raise RunnerError("Could not safely inspect host listening sockets; refusing to start Peergos.")

    listeners: list[tuple[str, int]] = []
    for line in stdout.splitlines():
        columns = line.split()
        if not columns:
            continue
        # ss -H -ltn/-lun emits the state, queues, local endpoint and peer
        # endpoint. TIME_WAIT and other non-listening TCP rows are ignored.
        if len(columns) < 5:
            raise RunnerError("Could not safely parse the host listening-socket table.")
        state = columns[0]
        if protocol == "tcp" and state != "LISTEN":
            continue
        local_address, local_port = _parse_ss_local_endpoint(columns[3])
        listeners.append((local_address, local_port))
    return listeners


def _resolved_host_addresses(host: str) -> set[str]:
    if host == "0.0.0.0":
        return {host}
    try:
        results = socket.getaddrinfo(host, None, family=socket.AF_UNSPEC, type=socket.SOCK_STREAM)
    except OSError:
        raise RunnerError("Could not resolve a required Peergos host binding safely.") from None
    addresses: set[str] = set()
    for result in results:
        raw_address = result[4][0].split("%", 1)[0]
        try:
            addresses.add(str(ipaddress.ip_address(raw_address)))
        except ValueError:
            raise RunnerError("Could not resolve a required Peergos host binding safely.") from None
    if not addresses:
        raise RunnerError("Could not resolve a required Peergos host binding safely.")
    return addresses


def _listener_matches_host(listener_address: str, host: str, host_addresses: set[str]) -> bool:
    if listener_address == "*":
        return True

    try:
        listener_ip = ipaddress.ip_address(listener_address.split("%", 1)[0])
    except ValueError:
        raise RunnerError("Could not safely parse a host listening-socket address.") from None

    if listener_ip.is_unspecified:
        # A v6 wildcard may accept IPv4-mapped connections depending on the
        # host's IPV6_V6ONLY setting, so treat it as conflicting as well.
        return True

    if host == "0.0.0.0":
        # An IPv4 wildcard conflicts with any IPv4-specific bind, but not a
        # listener bound only to an IPv6-specific address (for example ::1).
        return isinstance(listener_ip, ipaddress.IPv4Address)
    # Keep validating and retaining the zone while parsing, but ignore it for
    # collision matching. This can conservatively block the same link-local
    # address bound on a different interface.
    return str(listener_ip) in host_addresses


def _assert_ports_free(
    values: Mapping[str, str],
    command_runner: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
) -> None:
    bindings = _configured_port_bindings(values)
    _assert_configured_bindings_do_not_overlap(bindings)
    listeners = {protocol: _read_ss_listeners(command_runner, protocol) for protocol in {entry[2] for entry in bindings}}
    resolved: dict[str, set[str]] = {}
    for host, port, protocol in bindings:
        if host not in resolved:
            resolved[host] = _resolved_host_addresses(host)
        host_addresses = resolved[host]
        for listener_address, listener_port in listeners[protocol]:
            if listener_port == port and _listener_matches_host(listener_address, host, host_addresses):
                raise RunnerError("A required Peergos host port is unavailable; refusing to start.")


def _stop_safely(
    command_runner: Callable[..., subprocess.CompletedProcess[str]],
    container_name: str,
) -> None:
    command_runner(
        ["podman", "stop", "--time", "10", container_name],
        capture_output=True,
        text=True,
        check=False,
        timeout=20,
        env=_safe_process_environment(),
    )


def _parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Safely run pinned Peergos with rootless Podman cgroup caps.")
    parser.add_argument("--env-file", type=Path, default=DEFAULT_ENV_FILE)
    parser.add_argument("--dry-run", action="store_true", help="validate config and print only the non-secret argv")
    return parser.parse_args(argv)


def _safe_process_environment() -> dict[str, str]:
    """Keep inherited secrets and remote Podman selectors out of engine env."""
    result = {key: os.environ[key] for key in SAFE_PROCESS_ENV if key in os.environ}
    result.setdefault("PATH", os.defpath)
    return result


def main(
    argv: Sequence[str] | None = None,
    command_runner: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
    sleeper: Callable[[float], None] = time.sleep,
    proc_root: Path = Path("/proc"),
) -> int:
    try:
        args = _parse_args(argv)
        builder = _load_builder()
        values = builder.parse_env(args.env_file)
        container_name = _container_name(values)
        config_path = config_path_for(values)
        if args.dry_run:
            validate_existing_config(values, config_path, builder)
            _check_host(command_runner)
            command = build_run_command(values, config_path)
            print(shlex.join(command))
            return 0
        else:
            # Validate the cgroup quantities before any container is created.
            ram_bytes = parse_size(_required(values, "PEERGOS_MEMORY_LIMIT"))
            swap_total_bytes = parse_size(_required(values, "PEERGOS_MEMORY_SWAP_LIMIT"))
            try:
                cpu_limit = float(_required(values, "PEERGOS_CPU_LIMIT"))
            except ValueError:
                raise RunnerError("PEERGOS_CPU_LIMIT must be a positive number.") from None
            if swap_total_bytes < ram_bytes:
                raise RunnerError("PEERGOS_MEMORY_SWAP_LIMIT must be at least PEERGOS_MEMORY_LIMIT.")
            if not (0 < cpu_limit <= 64):
                raise RunnerError("PEERGOS_CPU_LIMIT must be between 0 and 64.")
            _check_host(command_runner)
            _assert_container_name_free(command_runner, container_name)
            _assert_ports_free(values)
            check_resource_gate(proc_root=proc_root, sleeper=sleeper)
            # Test effective cgroups before creating/mounting the S3 config or
            # starting the Peergos server; this ephemeral container has no
            # network, env, config, or data volume.
            verify_image_cgroup_limits(
                _required(values, "PEERGOS_IMAGE"),
                _required(values, "PEERGOS_MEMORY_LIMIT"),
                _required(values, "PEERGOS_MEMORY_SWAP_LIMIT"),
                _required(values, "PEERGOS_CPU_LIMIT"),
                ram_bytes,
                swap_total_bytes,
                cpu_limit,
                command_runner=command_runner,
                process_env=_safe_process_environment(),
            )
            config_path = ensure_config(values, builder, args.env_file)
        command = build_run_command(values, config_path)

        started = command_runner(command, capture_output=True, text=True, check=False, timeout=60,
                                 env=_safe_process_environment())
        if started.returncode != 0:
            print("Podman failed to start Peergos; command diagnostics suppressed for config safety.", file=sys.stderr)
            return 3
        try:
            verify_cgroup_limits(
                container_name,
                parse_size(values["PEERGOS_MEMORY_LIMIT"]),
                parse_size(values["PEERGOS_MEMORY_SWAP_LIMIT"]),
                float(values["PEERGOS_CPU_LIMIT"]),
                command_runner=command_runner,
                process_env=_safe_process_environment(),
            )
        except (RunnerError, OSError, subprocess.SubprocessError):
            _stop_safely(command_runner, container_name)
            raise
        print("Peergos started with verified memory, swap, and CPU cgroup limits.")
        print("The direct HTTP endpoint is available at the configured VPN host and web port; Caddy/TLS is not started by this runner.")
        return 0
    except (RunnerError, OSError, subprocess.SubprocessError) as error:
        message = str(error) if isinstance(error, RunnerError) else "A local file or Podman operation failed safely."
        print(message, file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
