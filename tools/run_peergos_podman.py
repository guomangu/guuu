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
import math
import os
import re
import shlex
import socket
import stat
import subprocess
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Mapping, MutableSequence, Sequence


PROJECT_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_ENV_FILE = PROJECT_ROOT / ".env"
CONTAINER_NAME = "guuu-peergos-runtime-test"
CONTAINER_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$")
CONTAINER_ID_RE = re.compile(r"^[A-Fa-f0-9]{12,64}$")
CGROUP_FILES = ("memory.max", "memory.high", "memory.swap.max", "cpu.max")
SAFE_PROCESS_ENV = (
    "PATH", "HOME", "XDG_RUNTIME_DIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME",
    "XDG_CACHE_HOME", "DBUS_SESSION_BUS_ADDRESS", "TMPDIR", "LANG", "LC_ALL",
)
SIZE_RE = re.compile(r"^(\d+)([bBkKmMgGtT]?)$")
HOST_RE = re.compile(r"^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?|\d{1,3}(?:\.\d{1,3}){3})$")
IMAGE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/:@+-]*$")
SS_SCOPE_RE = re.compile(r"^[A-Za-z0-9_.-]{1,15}$")
MIN_AVAILABLE_MEMORY_BYTES = 2 * 1024**3
TRANSPORT_PROFILES = {"auto", "dual-stack", "ipv4-tcp"}
# These are exactly the IPv4/TCP entries in the pinned Peergos IpfsWrapper.java
# DEFAULT_BOOTSTRAP_LIST (9de7934d65a9cd6460468ce1cafae87808128667). Keep
# IPv6, UDP, dnsaddr and all non-source-derived peers out of ipv4-tcp mode.
IPV4_TCP_BOOTSTRAP_NODES = (
    "/ip4/172.104.157.121/tcp/4001/p2p/QmVdFZgHnEgcedCS2G2ZNiEN59LuVrnRm7z3yXtEBv2XiF",
    "/ip4/172.104.157.121/tcp/4002/p2p/12D3KooWECxU4RW4PbhczgwP6dduYBTjT5Bfg2HByR3kiSDEdnUa",
    "/ip4/172.104.143.23/tcp/4001/p2p/12D3KooWFv6ZcoUKyaDBB7nR5SQg6HpmEbDXad48WyFSyEk7xrSR",
    "/ip4/104.131.131.82/tcp/4001/p2p/QmaCpDMGvV2BGHeYERUEnRQAwe3N8SzbUtfsmvsqQLuvuJ",
    "/ip4/104.236.179.241/tcp/4001/p2p/QmSoLPppuBtQSGwKDZT2M73ULpjvfd3aZ6ha4oFGL1KrGM",
    "/ip4/128.199.219.111/tcp/4001/p2p/QmSoLSafTMBsPKadTEgaXctDQVcqN88CNLHXMkTNwMKPnu",
    "/ip4/104.236.76.40/tcp/4001/p2p/QmSoLV4Bbm51jM9C4gDYZQ9Cy3U6aXMJDAbzgu2fzaDs64",
    "/ip4/178.62.158.247/tcp/4001/p2p/QmSoLer265NRgSp2LA3dPaeykiS1J6DifTC88f5uVQKNAd",
)


class RunnerError(ValueError):
    """Safe-to-print operator error that never includes .env values."""


@dataclass(frozen=True)
class PreflightDiagnostics:
    ready: bool
    effective_ram_bytes: int
    required_ram_bytes: int
    shortfall_bytes: int
    candidate_memory_max_bytes: int
    candidate_memory_high_bytes: int
    cpu_budget: float
    cpu_floor_applied: bool
    swap_tier: str
    swap_share_percent: int


def _load_builder():
    path = PROJECT_ROOT / "tools" / "build_peergos_config.py"
    spec = importlib.util.spec_from_file_location("build_peergos_config", path)
    if spec is None or spec.loader is None:
        raise RunnerError("The secure Peergos config builder is unavailable.")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _load_local_module(module_name: str):
    """Load a sibling tool module in both script and importlib test contexts."""
    existing = sys.modules.get(module_name)
    if existing is not None:
        return existing
    path = PROJECT_ROOT / "tools" / f"{module_name}.py"
    spec = importlib.util.spec_from_file_location(module_name, path)
    if spec is None or spec.loader is None:
        raise RunnerError(f"The {module_name} helper is unavailable.")
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    try:
        spec.loader.exec_module(module)
    except Exception:
        sys.modules.pop(module_name, None)
        raise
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


def _translate_resource_error(error_type, operation, *args, **kwargs):
    """Convert only a known safe resource-module error into a runner error."""
    try:
        return operation(*args, **kwargs)
    except error_type as error:
        raise RunnerError(str(error)) from None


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


def _has_default_ipv4_route(proc_root: Path) -> bool:
    """Inspect only active default routes in Linux's standard proc route table."""
    path = proc_root / "net" / "route"
    try:
        lines = path.read_text(encoding="ascii").splitlines()
    except OSError:
        raise RunnerError("Could not read the host IPv4 default-route table safely.") from None
    if not lines:
        raise RunnerError("The host IPv4 default-route table is empty; refusing this transport profile.")
    for line in lines[1:]:
        fields = line.split()
        if len(fields) < 8:
            raise RunnerError("The host IPv4 default-route table is malformed.")
        try:
            destination = int(fields[1], 16)
            flags = int(fields[3], 16)
            mask = int(fields[7], 16)
        except ValueError:
            raise RunnerError("The host IPv4 default-route table is malformed.") from None
        if destination == 0 and mask == 0 and flags & 0x1:
            return True
    return False


def _has_default_ipv6_route(proc_root: Path) -> bool:
    """Inspect active IPv6 default routes; a missing IPv6 table means none."""
    path = proc_root / "net" / "ipv6_route"
    try:
        lines = path.read_text(encoding="ascii").splitlines()
    except FileNotFoundError:
        return False
    except OSError:
        raise RunnerError("Could not read the host IPv6 default-route table safely.") from None
    for line in lines:
        fields = line.split()
        if len(fields) < 10 or not re.fullmatch(r"[0-9a-fA-F]{32}", fields[0]):
            raise RunnerError("The host IPv6 default-route table is malformed.")
        try:
            prefix = int(fields[1], 16)
            flags = int(fields[8], 16)
        except ValueError:
            raise RunnerError("The host IPv6 default-route table is malformed.") from None
        if fields[0] == "0" * 32 and prefix == 0 and flags & 0x1:
            return True
    return False


def resolve_transport_profile(
    values: Mapping[str, str],
    proc_root: Path = Path("/proc"),
) -> str:
    """Resolve auto from host default routes; this is not a reachability test."""
    requested = _required(values, "PEERGOS_TRANSPORT_PROFILE", "auto")
    if requested not in TRANSPORT_PROFILES:
        raise RunnerError("PEERGOS_TRANSPORT_PROFILE must be auto, dual-stack or ipv4-tcp.")
    if requested == "dual-stack":
        return requested
    has_ipv4 = _has_default_ipv4_route(proc_root)
    if not has_ipv4:
        raise RunnerError("No active default IPv4 route is available; Peergos transport startup is refused.")
    if requested == "ipv4-tcp":
        return requested
    return "dual-stack" if _has_default_ipv6_route(proc_root) else "ipv4-tcp"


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


def _configured_port_bindings(
    values: Mapping[str, str],
    transport_profile: str,
) -> tuple[tuple[str, int, str], ...]:
    """Return the host-side listeners created by the Peergos container."""
    bindings = [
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
    ]
    if transport_profile == "dual-stack":
        bindings.append((
            _required(values, "PUBLIC_BIND_HOST", "0.0.0.0"),
            _port(values, "PEERGOS_P2P_PUBLISHED_PORT", "4001"),
            "udp",
        ))
    elif transport_profile != "ipv4-tcp":
        raise RunnerError("An unresolved Peergos transport profile reached port validation.")
    return tuple(bindings)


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


def _resource_settings(values: Mapping[str, str], memory_cap_bytes: int, cpu_cap_cpus: float) -> tuple[int, int, float, int, int]:
    raw_share = _required(values, "PEERGOS_RESOURCE_SHARE_PERCENT", "30")
    if not raw_share.isdecimal() or not 1 <= int(raw_share) <= 30:
        raise RunnerError("PEERGOS_RESOURCE_SHARE_PERCENT must be an integer from 1 to 30.")
    share = int(raw_share)
    minimum_memory = parse_size(_required(values, "PEERGOS_RESOURCE_MEMORY_MIN", "256m"))
    raw_cpu_min = _required(values, "PEERGOS_RESOURCE_CPU_MIN", "0.01")
    try:
        minimum_cpu = float(raw_cpu_min)
    except ValueError:
        raise RunnerError("PEERGOS_RESOURCE_CPU_MIN must be a positive number.") from None
    if not math.isfinite(minimum_cpu) or minimum_cpu < 0.01 or minimum_cpu > cpu_cap_cpus:
        raise RunnerError("PEERGOS_RESOURCE_CPU_MIN must be at least 0.01 and no greater than PEERGOS_CPU_LIMIT.")
    raw_sample = _required(values, "PEERGOS_RESOURCE_SAMPLE_SECONDS", "10")
    raw_update = _required(values, "PEERGOS_RESOURCE_UPDATE_SECONDS", "15")
    if not raw_sample.isdecimal() or not 5 <= int(raw_sample) <= 60:
        raise RunnerError("PEERGOS_RESOURCE_SAMPLE_SECONDS must be between 5 and 60.")
    if not raw_update.isdecimal() or not 5 <= int(raw_update) <= 300:
        raise RunnerError("PEERGOS_RESOURCE_UPDATE_SECONDS must be between 5 and 300.")
    minimum_hard_memory = max(minimum_memory, 128 * 1024**2)
    minimum_hard_memory = (minimum_hard_memory + 1024**2 - 1) // (1024**2) * (1024**2)
    if memory_cap_bytes < minimum_hard_memory:
        raise RunnerError("PEERGOS_MEMORY_LIMIT cannot provide the configured RAM minimum and safe JVM heap.")
    return share, minimum_memory, minimum_cpu, int(raw_sample), int(raw_update)


def _java_option_size(option: str, prefix: str) -> int | None:
    raw = option[len(prefix) :]
    if not raw:
        return None
    return parse_size(raw)


def _java_options_for_budget(configured: str, budget) -> str:
    options = shlex.split(_safe_java_options(configured), posix=True)
    xms_values = [value for option in options if option.startswith("-Xms")
                  if (value := _java_option_size(option, "-Xms")) is not None]
    xmx_values = [value for option in options if option.startswith("-Xmx")
                  if (value := _java_option_size(option, "-Xmx")) is not None]
    processors = [int(option.split("=", 1)[1]) for option in options
                  if option.startswith("-XX:ActiveProcessorCount=")]
    if any(value <= 0 for value in processors):
        raise RunnerError("JAVA_TOOL_OPTIONS contains an invalid processor count.")
    configured_xmx = min(xmx_values) if xmx_values else budget.java_heap_bytes
    heap_bytes = min(configured_xmx, budget.java_heap_bytes)
    heap_mib = heap_bytes // (1024**2)
    if heap_mib < 64:
        raise RunnerError("Adaptive RAM budget cannot provide at least 64 MiB of JVM heap.")
    configured_xms = min(xms_values) if xms_values else 128 * 1024**2
    # Keep the initial heap within the configured maximum and avoid committing
    # a large fraction of a compact heap during startup.
    xms_mib = min(configured_xms // (1024**2), max(1, heap_mib // 4))
    if xms_mib < 1:
        raise RunnerError("JAVA_TOOL_OPTIONS must request at least 1 MiB for the initial heap.")
    active_processors = min(processors) if processors else budget.java_active_processors
    active_processors = max(1, min(active_processors, budget.java_active_processors))
    return f"-Xms{xms_mib}m -Xmx{heap_mib}m -XX:ActiveProcessorCount={active_processors}"


def build_run_command(
    values: Mapping[str, str],
    config_path: Path,
    budget=None,
    transport_profile: str | None = None,
    proc_root: Path = Path("/proc"),
) -> list[str]:
    """Construct an argv allowlist. S3 settings are intentionally not read here."""
    if transport_profile is None:
        transport_profile = resolve_transport_profile(values, proc_root)
    if transport_profile not in {"dual-stack", "ipv4-tcp"}:
        raise RunnerError("An unresolved Peergos transport profile reached command construction.")
    image = _required(values, "PEERGOS_IMAGE")
    container_name = _container_name(values)
    if not IMAGE_RE.fullmatch(image) or not ("@sha256:" in image or ":" in image.rsplit("/", 1)[-1]):
        raise RunnerError("PEERGOS_IMAGE must be an explicitly tagged or digest-pinned image.")
    domain = _required(values, "PEERGOS_DOMAIN")
    if not HOST_RE.fullmatch(domain):
        raise RunnerError("PEERGOS_DOMAIN must be a hostname without a scheme.")

    ram = parse_size(_required(values, "PEERGOS_MEMORY_LIMIT"))
    cpu = _required(values, "PEERGOS_CPU_LIMIT")
    try:
        cpus = float(cpu)
    except ValueError:
        raise RunnerError("PEERGOS_CPU_LIMIT must be a positive number.") from None
    if not (0 < cpus <= 64):
        raise RunnerError("PEERGOS_CPU_LIMIT must be between 0 and 64.")
    if budget is not None:
        ram = budget.memory_limit_bytes
        cpus = budget.cpu_limit_cpus
        cpu = f"{cpus:.3f}"
        memory_arg = f"{ram}b"
        memory_high = budget.memory_high_bytes
        java_options = _java_options_for_budget(_required(values, "JAVA_TOOL_OPTIONS"), budget)
    else:
        memory_arg = _required(values, "PEERGOS_MEMORY_LIMIT")
        memory_high = ram
        java_options = _safe_java_options(_required(values, "JAVA_TOOL_OPTIONS"))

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
    _assert_configured_bindings_do_not_overlap(_configured_port_bindings(values, transport_profile))
    max_users = _required(values, "PEERGOS_MAX_USERS", "5")
    quota = _required(values, "PEERGOS_DEFAULT_QUOTA", "2199023255552")
    if not max_users.isdecimal() or int(max_users) < 1 or not quota.isdecimal() or int(quota) < 1:
        raise RunnerError("Peergos account defaults must be positive integers.")

    p2p_publications = ["--publish", f"{p2p_host}:{p2p_port}:4001/tcp"]
    if transport_profile == "dual-stack":
        p2p_publications.extend(["--publish", f"{p2p_host}:{p2p_port}:4001/udp"])
    argv = [
        "podman", "run", "--detach", "--pull=never", "--name", container_name,
        "--memory", memory_arg,
        "--cpus", cpu,
        "--cgroup-conf", f"memory.high={memory_high}",
        "--cgroup-conf", "memory.swap.max=0",
        "--env", "PEERGOS_PATH=/opt/peergos/data",
        "--env", f"JAVA_TOOL_OPTIONS={java_options}",
        # `:Z` assigns a private SELinux MCS label for this container's volume.
        "--volume", f"{data_path}:/opt/peergos/data:rw,Z",
        "--publish", f"{web_host}:{web_port}:8000/tcp",
        "--publish", f"{api_host}:{api_port}:8000/tcp",
        *p2p_publications,
        image,
        "daemon", "-listen-host", "0.0.0.0", "-port", "8000",
        "-public-domain", domain, "-public-server", "true", "-use-s3", "true",
        "-authed-s3-reads", _bool(values, "PEERGOS_AUTHED_S3_READS", "true"),
        "-direct-s3-writes", _bool(values, "PEERGOS_DIRECT_S3_WRITES", "true"),
        "-max-users", max_users, "-default-quota", quota,
    ]
    if transport_profile == "ipv4-tcp":
        # IpfsWrapper.java at the pinned Peergos commit reads these exact args:
        # `ipfs-swarm-addrs` and IPFS_BOOTSTRAP_NODES=`ipfs-config-bootstrap-node-list`.
        argv.extend([
            "-ipfs-swarm-addrs", "/ip4/0.0.0.0/tcp/4001",
            "-ipfs-config-bootstrap-node-list", ",".join(IPV4_TCP_BOOTSTRAP_NODES),
        ])
    return argv


def verify_cgroup_limits(
    container_id: str,
    memory_limit: int,
    memory_high_limit: int,
    cpu_limit: float,
    command_runner: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
    process_env: Mapping[str, str] | None = None,
) -> bool:
    """Read and compare the effective v2 cgroup controls from inside the container."""
    result = command_runner(
        ["podman", "exec", container_id, "cat", *(f"/sys/fs/cgroup/{name}" for name in CGROUP_FILES)],
        capture_output=True,
        text=True,
        check=False,
        timeout=15,
        env=dict(process_env) if process_env is not None else _safe_process_environment(),
    )
    if result.returncode != 0:
        raise RunnerError("Could not read the Peergos cgroup limits; the container will be stopped.")
    lines = result.stdout.splitlines()
    if len(lines) != 4:
        raise RunnerError("The Peergos cgroup response is incomplete; the container will be stopped.")
    try:
        actual_memory = int(lines[0])
        actual_high = int(lines[1])
        actual_swap = int(lines[2])
        quota_text, period_text = lines[3].split()
        actual_cpus = int(quota_text) / int(period_text) if quota_text != "max" else float("inf")
    except (ValueError, ZeroDivisionError):
        raise RunnerError("The Peergos cgroup values are invalid; the container will be stopped.") from None
    if (
        actual_memory != memory_limit
        or actual_high != memory_high_limit
        or actual_swap != 0
        or abs(actual_cpus - cpu_limit) > 0.001
    ):
        raise RunnerError("Effective Peergos cgroup limits do not match configuration; the container will be stopped.")
    return True


def verify_image_cgroup_limits(
    image: str,
    memory: str,
    cpus: str,
    memory_limit: int,
    memory_high_limit: int,
    cpu_limit: float,
    command_runner: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
    process_env: Mapping[str, str] | None = None,
) -> bool:
    """Probe the pinned image with no network/config before starting Peergos."""
    result = command_runner(
        [
            "podman", "run", "--rm", "--pull=never", "--network", "none",
            "--memory", memory, "--cpus", cpus,
            "--cgroup-conf", f"memory.high={memory_high_limit}",
            "--cgroup-conf", "memory.swap.max=0",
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
    if len(lines) != 4:
        raise RunnerError("The isolated image cgroup probe returned incomplete values; Peergos will not be started.")
    try:
        actual_memory = int(lines[0])
        actual_high = int(lines[1])
        actual_swap = int(lines[2])
        quota_text, period_text = lines[3].split()
        actual_cpus = int(quota_text) / int(period_text) if quota_text != "max" else float("inf")
    except (ValueError, ZeroDivisionError):
        raise RunnerError("The isolated image cgroup probe returned invalid values; Peergos will not be started.") from None
    if (
        actual_memory != memory_limit
        or actual_high != memory_high_limit
        or actual_swap != 0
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
    minimum_available_bytes: int = MIN_AVAILABLE_MEMORY_BYTES,
    share_percent: int = 30,
    allow_below_minimum: bool = False,
    observed_available_bytes: MutableSequence[int] | None = None,
):
    """Gate launch on RAM and swap over ``samples`` intervals (default 10 s).

    ``minimum_available_bytes`` is the RAM threshold at every sample unless
    ``allow_below_minimum`` is set so the caller can finish CPU/swap sampling
    and report a complete BLOCKED assessment. Its
    2 GiB default preserves the legacy direct-call behavior; the runner
    supplies a threshold derived from its configured startup minimum. Callers
    collecting full diagnostics may set ``allow_below_minimum`` and inspect
    all returned RAM observations before deciding readiness.
    Host swap activity is returned as an adaptive pressure tier; it does not
    veto startup by itself. Missing, malformed, or decreasing counters still
    fail closed. The tier applies only to initial ``memory.high``; the caller
    computes hard ``memory.max`` and enforces its configured minimum using the
    configured hard share.
    ``pswpin``/``pswpout`` are page counts, converted using the host page size.
    Swap-in and swap-out rates are both considered when selecting the tier.
    """
    if samples < 1 or interval <= 0 or minimum_available_bytes <= 0:
        raise RunnerError("The resource preflight window must have positive intervals.")
    if not isinstance(share_percent, int) or isinstance(share_percent, bool) or not 1 <= share_percent <= 30:
        raise RunnerError("Resource share must be an integer percentage from 1 to 30.")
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
    total_activity_bytes = 0
    max_rate_kib_per_second = 0.0
    if observed_available_bytes is not None:
        observed_available_bytes.append(previous_mem)

    # `samples` counts intervals, not readings: five 2 s intervals means six
    # observations spanning a real 10 s window, including both endpoints.
    for _ in range(samples):
        if previous_mem < minimum_available_bytes and not allow_below_minimum:
            raise RunnerError("MemAvailable fell below the calculated minimum for the Peergos RAM budget; refusing to start.")
        sleeper(interval)
        try:
            current_mem = _read_meminfo(meminfo)
            current_swap = _read_swap_pages(vmstat)
        except RunnerError:
            raise
        except (OSError, ValueError):
            raise RunnerError("Could not sample host RAM or swap; refusing to start Peergos.") from None
        if observed_available_bytes is not None:
            observed_available_bytes.append(current_mem)
        if current_mem < minimum_available_bytes and not allow_below_minimum:
            raise RunnerError("MemAvailable fell below the calculated minimum for the Peergos RAM budget; refusing to start.")

        swap_in_pages = current_swap[0] - previous_swap[0]
        swap_out_pages = current_swap[1] - previous_swap[1]
        if swap_in_pages < 0 or swap_out_pages < 0:
            raise RunnerError("Host swap counters decreased; refusing to start Peergos.")

        swap_in_bytes = swap_in_pages * page_size
        swap_out_bytes = swap_out_pages * page_size
        total_activity_bytes += swap_in_bytes + swap_out_bytes
        interval_rate = max(swap_in_bytes, swap_out_bytes) / interval / 1024
        max_rate_kib_per_second = max(max_rate_kib_per_second, interval_rate)

        previous_mem = current_mem
        previous_swap = current_swap

    budget_module = _load_local_module("peergos_resource_budget")
    return budget_module.compute_swap_pressure_share(
        configured_share_percent=share_percent,
        max_rate_kib_per_second=max_rate_kib_per_second,
        total_activity_bytes=total_activity_bytes,
    )


def preflight_resources(
    values: Mapping[str, str],
    proc_root: Path = Path("/proc"),
    cgroup_root: Path = Path("/sys/fs/cgroup"),
    sleeper: Callable[[float], None] = time.sleep,
) -> PreflightDiagnostics:
    """Measure host/cgroup resources and return a safe, side-effect-free assessment."""
    try:
        return _preflight_resources(values, proc_root, cgroup_root, sleeper)
    except RunnerError:
        raise
    except Exception:
        raise RunnerError("Preflight resource measurement failed safely.") from None


def _preflight_resources(
    values: Mapping[str, str],
    proc_root: Path,
    cgroup_root: Path,
    sleeper: Callable[[float], None],
) -> PreflightDiagnostics:
    configured_memory = parse_size(_required(values, "PEERGOS_MEMORY_LIMIT"))
    try:
        configured_cpu = float(_required(values, "PEERGOS_CPU_LIMIT"))
    except ValueError:
        raise RunnerError("PEERGOS_CPU_LIMIT must be a positive number.") from None
    if not math.isfinite(configured_cpu) or not (0 < configured_cpu <= 64):
        raise RunnerError("PEERGOS_CPU_LIMIT must be between 0 and 64.")
    share, minimum_memory, minimum_cpu, sample_seconds, _update_seconds = _resource_settings(
        values, configured_memory, configured_cpu,
    )

    budget_module = _load_local_module("peergos_resource_budget")
    controller = _load_local_module("peergos_resource_controller")
    translate = budget_module.ResourceBudgetError
    allowed_cpus = _translate_resource_error(translate, controller.allowed_cpu_ids)
    cpu_before = _translate_resource_error(
        translate, controller.read_cpu_snapshot, proc_root, allowed_cpus,
    )
    try:
        try:
            initial_host_memory = _read_meminfo(proc_root / "meminfo")
        except (OSError, ValueError, RunnerError):
            raise RunnerError("Could not read the initial host RAM measurement safely.") from None
    except (OSError, ValueError, RunnerError):
        raise RunnerError("Could not read the initial host RAM measurement safely.") from None
    initial_memory, initial_cpus = _translate_resource_error(
        translate,
        controller.effective_resource_envelope,
        initial_host_memory,
        allowed_cpus,
        proc_root=proc_root,
        cgroup_root=cgroup_root,
    )

    observed_host_memory: list[int] = []
    pressure = _translate_resource_error(
        translate,
        check_resource_gate,
        proc_root=proc_root,
        sleeper=sleeper,
        samples=5,
        interval=sample_seconds / 5,
        minimum_available_bytes=1,
        share_percent=share,
        allow_below_minimum=True,
        observed_available_bytes=observed_host_memory,
    )
    cpu_after = _translate_resource_error(
        translate, controller.read_cpu_snapshot, proc_root, allowed_cpus,
    )
    idle_fraction = _translate_resource_error(
        translate, controller.idle_fraction_between, cpu_before, cpu_after,
    )
    try:
        final_host_memory = _read_meminfo(proc_root / "meminfo")
    except (OSError, ValueError, RunnerError):
        raise RunnerError("Could not read the final host RAM measurement safely.") from None
    final_memory, final_cpus = _translate_resource_error(
        translate,
        controller.effective_resource_envelope,
        final_host_memory,
        allowed_cpus,
        proc_root=proc_root,
        cgroup_root=cgroup_root,
    )
    if not observed_host_memory:
        raise RunnerError("Host RAM sampling returned no observations.")
    effective_ram = min(initial_memory, final_memory, min(observed_host_memory))
    effective_cpus = min(initial_cpus, final_cpus)
    assessment = _translate_resource_error(
        translate,
        budget_module.compute_startup_assessment,
        mem_available_bytes=effective_ram,
        idle_fraction=idle_fraction,
        available_cpus=effective_cpus,
        configured_memory_cap_bytes=configured_memory,
        configured_cpu_cap_cpus=configured_cpu,
        minimum_memory_bytes=minimum_memory,
        minimum_cpu_cap_cpus=minimum_cpu,
        share_percent=share,
        cpu_share_percent=share,
        memory_high_share_percent=pressure.share_percent,
    )
    return PreflightDiagnostics(
        ready=assessment.ready,
        effective_ram_bytes=effective_ram,
        required_ram_bytes=assessment.required_available_bytes,
        shortfall_bytes=assessment.shortfall_bytes,
        candidate_memory_max_bytes=assessment.budget.memory_limit_bytes,
        candidate_memory_high_bytes=assessment.budget.memory_high_bytes,
        cpu_budget=assessment.budget.cpu_limit_cpus,
        cpu_floor_applied=assessment.budget.cpu_floor_applied,
        swap_tier=pressure.severity,
        swap_share_percent=pressure.share_percent,
    )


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
    transport_profile: str,
    command_runner: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
) -> None:
    bindings = _configured_port_bindings(values, transport_profile)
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
    container_id: str,
) -> None:
    if not CONTAINER_ID_RE.fullmatch(container_id):
        raise RunnerError("Refusing to stop Peergos without a valid immutable container ID.")
    try:
        command_runner(
            ["podman", "stop", "--time", "10", container_id],
            capture_output=True,
            text=True,
            check=False,
            timeout=20,
            env=_safe_process_environment(),
        )
    except (OSError, subprocess.SubprocessError):
        # A failed stop command is not evidence that the container remains
        # running, so inspect its immutable ID below before deciding whether
        # startup can safely report cleanup.
        pass

    try:
        inspected = command_runner(
            ["podman", "inspect", "--format", "{{.State.Running}}", container_id],
            capture_output=True,
            text=True,
            check=False,
            timeout=10,
            env=_safe_process_environment(),
        )
    except (OSError, subprocess.SubprocessError):
        raise RunnerError("Could not verify that the Peergos container stopped; inspect its state before proceeding.") from None

    if inspected.returncode != 0:
        diagnostic = (getattr(inspected, "stderr", "") or "").lower()
        if any(marker in diagnostic for marker in ("no such object", "no such container", "container not found")):
            return
        raise RunnerError("Could not verify that the Peergos container stopped; inspect its state before proceeding.")

    state = getattr(inspected, "stdout", "").strip()
    if state == "false":
        return
    if state == "true":
        raise RunnerError("The Peergos container is still running after stop; inspect its state before proceeding.")
    raise RunnerError("Could not verify that the Peergos container stopped; inspect its state before proceeding.")


def _controller_runtime_paths(container_id: str) -> tuple[str, Path, str]:
    if not CONTAINER_ID_RE.fullmatch(container_id):
        raise RunnerError("Podman did not return a valid immutable container ID.")
    runtime_raw = os.environ.get("XDG_RUNTIME_DIR", "")
    if not runtime_raw:
        raise RunnerError("XDG_RUNTIME_DIR is required to supervise the adaptive resource controller.")
    runtime_dir = Path(runtime_raw)
    if not runtime_dir.is_absolute():
        raise RunnerError("XDG_RUNTIME_DIR must be an absolute private directory.")
    try:
        info = runtime_dir.lstat()
    except OSError:
        raise RunnerError("The user runtime directory is unavailable; Peergos will not be left uncontrolled.") from None
    if runtime_dir.is_symlink() or not runtime_dir.is_dir() or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) & 0o077:
        raise RunnerError("The user runtime directory is not private and owned by this user.")
    ready_file = runtime_dir / f"guuu-peergos-resource-{container_id}.ready"
    unit = f"guuu-peergos-resource-controller-{container_id[:12]}"
    return unit, ready_file, runtime_raw


def _remove_own_ready_file(path: Path) -> None:
    try:
        info = path.lstat()
    except FileNotFoundError:
        return
    except OSError:
        raise RunnerError("Could not inspect the adaptive controller readiness file safely.") from None
    if path.is_symlink() or not path.is_file() or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o600:
        raise RunnerError("The adaptive controller readiness path is occupied by an unsafe file.")
    try:
        path.unlink()
    except OSError:
        raise RunnerError("Could not clear the adaptive controller readiness file safely.") from None


def stop_resource_controller_unit(
    unit: str,
    command_runner: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
) -> None:
    if not re.fullmatch(r"guuu-peergos-resource-controller-[A-Fa-f0-9]{12}", unit):
        return
    try:
        command_runner(
            ["systemctl", "--user", "stop", unit],
            capture_output=True, text=True, check=False, timeout=15,
            env=_safe_process_environment(),
        )
    except (OSError, subprocess.SubprocessError):
        pass


def start_resource_controller(
    container_id: str,
    memory_hard_limit_bytes: int,
    cpu_hard_limit_cpus: float,
    share_percent: int,
    update_interval_seconds: int,
    command_runner: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
    sleeper: Callable[[float], None] = time.sleep,
    readiness_timeout_seconds: int = 45,
) -> str:
    """Start an ID-bound controller and wait for initial hard-limit readiness."""
    unit, ready_file, _runtime = _controller_runtime_paths(container_id)
    _remove_own_ready_file(ready_file)
    controller_path = PROJECT_ROOT / "tools" / "peergos_resource_controller.py"
    command = [
        "systemd-run", "--user", f"--unit={unit}", "--collect",
        "--property=Restart=on-failure", "--property=RestartSec=10s",
        sys.executable, str(controller_path),
        "--container-id", container_id,
        "--memory-hard-bytes", str(memory_hard_limit_bytes),
        "--cpu-hard-cpus", f"{cpu_hard_limit_cpus:.3f}",
        "--share-percent", str(share_percent),
        "--interval-seconds", str(update_interval_seconds),
        "--ready-file", str(ready_file),
    ]
    try:
        started = command_runner(
            command, capture_output=True, text=True, check=False, timeout=20,
            env=_safe_process_environment(),
        )
    except (OSError, subprocess.SubprocessError):
        stop_resource_controller_unit(unit, command_runner)
        raise RunnerError("Could not supervise the adaptive resource controller; Peergos will be stopped.") from None
    if started.returncode != 0:
        stop_resource_controller_unit(unit, command_runner)
        raise RunnerError("systemd could not start the adaptive resource controller; Peergos will be stopped.")

    for _ in range(max(1, readiness_timeout_seconds)):
        try:
            info = ready_file.lstat()
            ready = (
                ready_file.is_file()
                and not ready_file.is_symlink()
                and info.st_uid == os.getuid()
                and stat.S_IMODE(info.st_mode) == 0o600
                and ready_file.read_text(encoding="ascii") == "ready\n"
            )
        except FileNotFoundError:
            ready = False
        except (OSError, UnicodeDecodeError):
            stop_resource_controller_unit(unit, command_runner)
            _remove_own_ready_file(ready_file)
            raise RunnerError("The adaptive resource controller readiness check failed; Peergos will be stopped.") from None
        if ready:
            return unit
        sleeper(1)
    stop_resource_controller_unit(unit, command_runner)
    _remove_own_ready_file(ready_file)
    raise RunnerError("The adaptive controller did not verify initial effective hard limits; Peergos will be stopped.")


def _parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Safely run pinned Peergos with rootless Podman cgroup caps.")
    parser.add_argument("--env-file", type=Path, default=DEFAULT_ENV_FILE)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="validate config and print only the non-secret argv")
    mode.add_argument("--preflight", action="store_true", help="measure host resources without probing or changing runtime state")
    return parser.parse_args(argv)


def _safe_process_environment() -> dict[str, str]:
    """Keep inherited secrets and remote Podman selectors out of engine env."""
    result = {key: os.environ[key] for key in SAFE_PROCESS_ENV if key in os.environ}
    result.setdefault("PATH", os.defpath)
    return result


def _print_preflight(diagnostics: PreflightDiagnostics) -> None:
    mib = 1024**2
    print(f"Preflight: {'READY' if diagnostics.ready else 'BLOCKED'}")
    print(f"Effective RAM: {diagnostics.effective_ram_bytes / mib:.1f} MiB")
    print(f"Required RAM: {diagnostics.required_ram_bytes / mib:.1f} MiB")
    print(f"RAM shortfall: {diagnostics.shortfall_bytes / mib:.1f} MiB")
    print(f"Candidate memory.max: {diagnostics.candidate_memory_max_bytes // mib} MiB")
    print(f"Candidate memory.high: {diagnostics.candidate_memory_high_bytes // mib} MiB")
    floor = "yes" if diagnostics.cpu_floor_applied else "no"
    print(f"CPU budget: {diagnostics.cpu_budget:.3f} cores (floor applied: {floor})")
    print(f"Swap pressure: {diagnostics.swap_tier} (share: {diagnostics.swap_share_percent}%)")


def _raise_if_resource_blocked(
    assessment,
    effective_ram_bytes: int,
    required_ram_bytes: int,
    effective_cpus: float,
    minimum_cpu: float,
) -> None:
    mib = 1024**2
    if not assessment.ram_ready:
        shortfall = max(0, required_ram_bytes - effective_ram_bytes)
        raise RunnerError(
            f"Peergos startup blocked by RAM: effective host/cgroup RAM is {effective_ram_bytes / mib:.1f} MiB, "
            f"required {required_ram_bytes / mib:.1f} MiB, shortfall {shortfall / mib:.1f} MiB; "
            "wait for more available host or cgroup RAM before starting."
        )
    if not assessment.cpu_ready:
        raise RunnerError(
            f"Peergos startup blocked by parent cgroup CPU capacity: effective capacity is {effective_cpus:.3f} cores, "
            f"required at least {minimum_cpu:.3f} cores; candidate CPU budget is "
            f"{assessment.budget.cpu_limit_cpus:.3f} cores."
        )


def main(
    argv: Sequence[str] | None = None,
    command_runner: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
    sleeper: Callable[[float], None] = time.sleep,
    proc_root: Path = Path("/proc"),
    cgroup_root: Path = Path("/sys/fs/cgroup"),
) -> int:
    try:
        args = _parse_args(argv)
        builder = _load_builder()
        try:
            values = builder.parse_env(args.env_file)
        except (OSError, ValueError):
            if args.preflight:
                print("Preflight: ERROR", file=sys.stderr)
                return 2
            raise RunnerError("The selected environment config is invalid or unreadable.") from None
        if args.preflight:
            try:
                diagnostics = preflight_resources(
                    values, proc_root=proc_root, cgroup_root=cgroup_root, sleeper=sleeper,
                )
            except (RunnerError, OSError, ValueError, TypeError, subprocess.SubprocessError):
                print("Preflight: ERROR", file=sys.stderr)
                return 2
            _print_preflight(diagnostics)
            return 0 if diagnostics.ready else 1
        transport_profile = resolve_transport_profile(values, proc_root)
        container_name = _container_name(values)
        config_path = config_path_for(values)
        if args.dry_run:
            validate_existing_config(values, config_path, builder)
            _check_host(command_runner)
            command = build_run_command(values, config_path, transport_profile=transport_profile)
            print(shlex.join(command))
            return 0
        # Validate all configured hard bounds and adaptive defaults without
        # requiring new .env keys during upgrade.
        configured_memory = parse_size(_required(values, "PEERGOS_MEMORY_LIMIT"))
        try:
            configured_cpu = float(_required(values, "PEERGOS_CPU_LIMIT"))
        except ValueError:
            raise RunnerError("PEERGOS_CPU_LIMIT must be a positive number.") from None
        if not math.isfinite(configured_cpu) or not (0 < configured_cpu <= 64):
            raise RunnerError("PEERGOS_CPU_LIMIT must be between 0 and 64.")
        share, minimum_memory, minimum_cpu, sample_seconds, update_seconds = _resource_settings(
            values, configured_memory, configured_cpu,
        )
        _check_host(command_runner)
        _assert_container_name_free(command_runner, container_name)
        _assert_ports_free(values, transport_profile, command_runner)
        budget_module = _load_local_module("peergos_resource_budget")
        controller = _load_local_module("peergos_resource_controller")
        translate = budget_module.ResourceBudgetError
        allowed_cpus = _translate_resource_error(translate, controller.allowed_cpu_ids)
        cpu_before = _translate_resource_error(
            translate, controller.read_cpu_snapshot, proc_root, allowed_cpus,
        )
        try:
            initial_host_memory = _read_meminfo(proc_root / "meminfo")
        except (OSError, ValueError, IndexError, RunnerError):
            raise RunnerError("Could not read the initial host RAM measurement safely.") from None
        initial_memory, initial_cpus = _translate_resource_error(
            translate,
            controller.effective_resource_envelope,
            initial_host_memory,
            allowed_cpus,
            proc_root=proc_root,
            cgroup_root=cgroup_root,
        )
        required_hard_memory = max(minimum_memory, 128 * 1024**2)
        minimum_available = (required_hard_memory * 100 + share - 1) // share
        observed_host_memory: list[int] = []
        pressure = _translate_resource_error(
            translate,
            check_resource_gate,
            proc_root=proc_root,
            sleeper=sleeper,
            samples=5,
            interval=sample_seconds / 5,
            minimum_available_bytes=minimum_available,
            share_percent=share,
            allow_below_minimum=True,
            observed_available_bytes=observed_host_memory,
        )
        if pressure.severity != "normal" or pressure.share_percent < share:
            print(
                f"Host swap pressure is {pressure.severity}; initial memory.high share is "
                f"{pressure.share_percent}%; hard memory.max remains based on configured {share}% share.",
                file=sys.stderr,
            )
        cpu_after = _translate_resource_error(
            translate, controller.read_cpu_snapshot, proc_root, allowed_cpus,
        )
        idle_fraction = _translate_resource_error(
            translate, controller.idle_fraction_between, cpu_before, cpu_after,
        )
        try:
            host_memory_available = _read_meminfo(proc_root / "meminfo")
        except (OSError, ValueError, RunnerError):
            raise RunnerError("Could not read the final host RAM measurement safely.") from None
        final_memory, final_cpus = _translate_resource_error(
            translate,
            controller.effective_resource_envelope,
            host_memory_available,
            allowed_cpus,
            proc_root=proc_root,
            cgroup_root=cgroup_root,
        )
        if not observed_host_memory:
            raise RunnerError("Host RAM sampling returned no observations.")
        effective_ram = min(initial_memory, final_memory, min(observed_host_memory))
        effective_cpus = min(initial_cpus, final_cpus)
        assessment = _translate_resource_error(
            translate,
            budget_module.compute_startup_assessment,
            mem_available_bytes=effective_ram,
            idle_fraction=idle_fraction,
            available_cpus=effective_cpus,
            configured_memory_cap_bytes=configured_memory,
            configured_cpu_cap_cpus=configured_cpu,
            minimum_memory_bytes=minimum_memory,
            minimum_cpu_cap_cpus=minimum_cpu,
            share_percent=share,
            cpu_share_percent=share,
            memory_high_share_percent=pressure.share_percent,
        )
        _raise_if_resource_blocked(
            assessment,
            effective_ram,
            assessment.required_available_bytes,
            effective_cpus,
            minimum_cpu,
        )
        budget = assessment.budget
        if budget.cpu_floor_applied:
            print("Host idle CPU is below the 0.01 CPU survival floor; the 30% target is exceeded and useful throughput is not promised.", file=sys.stderr)

        memory_arg = f"{budget.memory_limit_bytes}b"
        cpu_arg = f"{budget.cpu_limit_cpus:.3f}"
        # Verify the image enforces v2 memory/CPU and no-swap limits before
        # creating config or starting the service; probe has no network/data.
        verify_image_cgroup_limits(
            _required(values, "PEERGOS_IMAGE"),
            memory_arg,
            cpu_arg,
            budget.memory_limit_bytes,
            budget.memory_high_bytes,
            budget.cpu_limit_cpus,
            command_runner=command_runner,
            process_env=_safe_process_environment(),
        )
        config_path = ensure_config(values, builder, args.env_file)
        command = build_run_command(
            values, config_path, budget=budget, transport_profile=transport_profile,
        )

        started = command_runner(
            command, capture_output=True, text=True, check=False, timeout=60,
            env=_safe_process_environment(),
        )
        if started.returncode != 0:
            print("Podman failed to start Peergos; command diagnostics suppressed for config safety.", file=sys.stderr)
            return 3
        container_id = (started.stdout or "").strip()
        if not CONTAINER_ID_RE.fullmatch(container_id):
            raise RunnerError("Podman did not return a valid immutable container ID; no name-based cleanup was attempted.")
        try:
            verify_cgroup_limits(
                container_id,
                budget.memory_limit_bytes,
                budget.memory_high_bytes,
                budget.cpu_limit_cpus,
                command_runner=command_runner,
                process_env=_safe_process_environment(),
            )
            unit = start_resource_controller(
                container_id,
                budget.memory_limit_bytes,
                budget.cpu_limit_cpus,
                share,
                update_seconds,
                command_runner=command_runner,
                sleeper=sleeper,
            )
        except (RunnerError, OSError, subprocess.SubprocessError):
            _stop_safely(command_runner, container_id)
            raise
        print("Peergos started with verified hard limits, zero swap, and an active adaptive resource controller.")
        print("The direct HTTP endpoint is available at the configured VPN host and web port; Caddy/TLS is not started by this runner.")
        return 0
    except (RunnerError, OSError, subprocess.SubprocessError) as error:
        if "args" in locals() and args.preflight:
            print("Preflight: ERROR", file=sys.stderr)
            return 2
        message = str(error) if isinstance(error, RunnerError) else "A local file or Podman operation failed safely."
        print(message, file=sys.stderr)
        return 2
    except Exception:
        if "args" in locals() and args.preflight:
            print("Preflight: ERROR", file=sys.stderr)
            return 2
        raise


if __name__ == "__main__":
    raise SystemExit(main())
