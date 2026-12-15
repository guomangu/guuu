#!/usr/bin/env python3
"""Low-overhead cgroup-v2 resource controller for a single Peergos container.

This process is intended to be supervised as a transient systemd user unit by
``run_peergos_podman.py``. It never reads ``.env`` or application secrets.
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass, replace
import math
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import time
from typing import Callable, Mapping, Sequence

from peergos_resource_budget import ResourceBudgetError, ResourceTargets, compute_runtime_targets


CONTAINER_ID_RE = re.compile(r"^[A-Fa-f0-9]{12,64}$")
SAFE_PROCESS_ENV = (
    "PATH", "HOME", "XDG_RUNTIME_DIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME",
    "XDG_CACHE_HOME", "DBUS_SESSION_BUS_ADDRESS", "TMPDIR", "LANG", "LC_ALL",
)


@dataclass(frozen=True)
class CgroupSample:
    memory_max_bytes: int
    memory_current_bytes: int
    memory_high_bytes: int
    memory_swap_max_bytes: int
    cpu_limit_cpus: float
    scope_memory_high_bytes: int | None = None


@dataclass(frozen=True)
class ContainerCgroupPaths:
    """Validated host paths for a container's systemd scope and process leaf."""

    leaf: Path
    scope: Path
    scope_unit: str


@dataclass(frozen=True)
class VerifiedCgroupIdentity:
    """Identity bound to a live init process and its original cgroup directories."""

    container_id: str
    pid: int
    start_time: int
    paths: ContainerCgroupPaths
    leaf_inode: tuple[int, int]
    scope_inode: tuple[int, int]


def _process_environment() -> dict[str, str]:
    env = {key: os.environ[key] for key in SAFE_PROCESS_ENV if key in os.environ}
    env.setdefault("PATH", os.defpath)
    return env


def _system_page_size_bytes() -> int:
    try:
        value = os.sysconf("SC_PAGE_SIZE")
    except (AttributeError, OSError, ValueError):
        raise ResourceBudgetError("Host page size is unavailable; adaptive Peergos control failed closed.") from None
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise ResourceBudgetError("Host page size is invalid; adaptive Peergos control failed closed.")
    return value


def align_memory_high_to_page(memory_high_bytes: int, page_size_bytes: int) -> int:
    """Floor a positive byte target to cgroup v2 page granularity.

    ``memory.high`` is stored as a page counter by the kernel. Rounding down
    ensures the effective value remains within the requested resource budget.
    """
    if isinstance(memory_high_bytes, bool) or not isinstance(memory_high_bytes, int) or memory_high_bytes < 0:
        raise ResourceBudgetError("Adaptive memory.high target is invalid; controller failed closed.")
    if isinstance(page_size_bytes, bool) or not isinstance(page_size_bytes, int) or page_size_bytes <= 0:
        raise ResourceBudgetError("Host page size is invalid; adaptive Peergos control failed closed.")
    return memory_high_bytes // page_size_bytes * page_size_bytes


def _command_operation(args: Sequence[str]) -> tuple[str, bool]:
    """Return a fixed diagnostic label and whether the operation is read-only."""
    if list(args[:2]) == ["podman", "inspect"]:
        return "Podman inspect", True
    if list(args[:3]) == ["systemctl", "--user", "show"]:
        return "systemctl scope query", True
    if list(args[:2]) == ["podman", "update"]:
        return "Podman CPU update", False
    return "Resource controller command", False


def _execute(
    args: Sequence[str],
    command_runner: Callable[..., subprocess.CompletedProcess[str]],
    *,
    timeout: int = 15,
) -> subprocess.CompletedProcess[str]:
    """Retry one transient read failure without retrying an uncertain update.

    Never include command arguments, output, or exception messages in logs.
    A timed-out update may already have taken effect, so it must fail closed.
    """
    operation, read_only = _command_operation(args)
    attempts = 2 if read_only else 1
    for attempt in range(1, attempts + 1):
        try:
            return command_runner(
                list(args), capture_output=True, text=True, check=False,
                timeout=timeout, env=_process_environment(),
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            if attempt < attempts:
                time.sleep(0.25)
                continue
            reason = (
                f"timed out after {timeout}s" if isinstance(exc, subprocess.TimeoutExpired)
                else f"failed with OS error {exc.errno if isinstance(exc.errno, int) else 'unknown'}"
            )
            uncertainty = "; update outcome is unknown" if not read_only else ""
            raise ResourceBudgetError(
                f"{operation} {reason} after {attempt} attempt(s){uncertainty}; controller failed closed."
            ) from None
        except subprocess.SubprocessError:
            raise ResourceBudgetError(
                f"{operation} could not complete; controller failed closed."
            ) from None
    raise AssertionError("unreachable")


def _run(
    args: Sequence[str],
    command_runner: Callable[..., subprocess.CompletedProcess[str]],
    *,
    timeout: int = 15,
) -> subprocess.CompletedProcess[str]:
    result = _execute(args, command_runner, timeout=timeout)
    if result.returncode != 0:
        operation, read_only = _command_operation(args)
        uncertainty = "; update outcome is unknown" if not read_only else ""
        raise ResourceBudgetError(
            f"{operation} failed with exit code {result.returncode}{uncertainty}; controller failed closed."
        )
    return result


def read_mem_available_bytes(proc_root: Path = Path("/proc")) -> int:
    try:
        for line in (proc_root / "meminfo").read_text(encoding="ascii").splitlines():
            if line.startswith("MemAvailable:"):
                fields = line.split()
                if len(fields) != 3 or fields[2] != "kB" or not fields[1].isdecimal():
                    break
                return int(fields[1]) * 1024
    except (OSError, UnicodeDecodeError, ValueError):
        pass
    raise ResourceBudgetError("Host MemAvailable is unavailable; adaptive Peergos control failed closed.")


def allowed_cpu_ids() -> frozenset[int]:
    try:
        if hasattr(os, "sched_getaffinity"):
            cpus = frozenset(os.sched_getaffinity(0))
        else:
            count = os.cpu_count() or 0
            cpus = frozenset(range(count))
    except OSError:
        cpus = frozenset()
    if not cpus:
        raise ResourceBudgetError("The process CPU affinity is unavailable; adaptive Peergos control failed closed.")
    return cpus


def read_parent_cgroup_envelope(
    proc_root: Path = Path("/proc"),
    cgroup_root: Path = Path("/sys/fs/cgroup"),
) -> tuple[int | None, float | None]:
    """Return finite parent memory headroom and CPU quota, when readable.

    Missing/unavailable parent-controller files return ``None`` for that
    dimension; callers then fall back to host MemAvailable and process affinity
    while retaining Peergos's own verified hard caps.
    """
    try:
        rows = (proc_root / "self" / "cgroup").read_text(encoding="ascii").splitlines()
    except (OSError, UnicodeDecodeError):
        return None, None
    cgroup_path: str | None = None
    for row in rows:
        if row.startswith("0::"):
            cgroup_path = row[3:]
            break
    if not cgroup_path or not cgroup_path.startswith("/") or ".." in Path(cgroup_path).parts:
        return None, None
    group = cgroup_root.joinpath(*Path(cgroup_path.lstrip("/")).parts)
    try:
        group.relative_to(cgroup_root)
    except ValueError:
        return None, None
    directories = [group, *group.parents]
    memory_headrooms: list[int] = []
    cpu_quotas: list[float] = []
    for directory in directories:
        if directory == cgroup_root.parent:
            break
        try:
            memory_max_text = (directory / "memory.max").read_text(encoding="ascii").strip()
            memory_current_text = (directory / "memory.current").read_text(encoding="ascii").strip()
            quota_text, period_text = (directory / "cpu.max").read_text(encoding="ascii").split()
        except (OSError, UnicodeDecodeError, ValueError):
            continue
        if memory_max_text != "max" and memory_current_text.isdecimal():
            try:
                memory_headrooms.append(max(0, int(memory_max_text) - int(memory_current_text)))
            except ValueError:
                pass
        if quota_text != "max" and period_text.isdecimal():
            try:
                period = int(period_text)
                quota = int(quota_text)
                if period > 0 and quota > 0:
                    cpu_quotas.append(quota / period)
            except ValueError:
                pass
        if directory == cgroup_root:
            break
    return (
        min(memory_headrooms) if memory_headrooms else None,
        min(cpu_quotas) if cpu_quotas else None,
    )


def effective_resource_envelope(
    host_mem_available_bytes: int,
    allowed_cpus: frozenset[int] | set[int],
    proc_root: Path = Path("/proc"),
    cgroup_root: Path = Path("/sys/fs/cgroup"),
) -> tuple[int, float]:
    """Cap host free resources by readable cgroup-parent limits if present."""
    if host_mem_available_bytes < 0 or not allowed_cpus:
        raise ResourceBudgetError("Host resource envelope is invalid; adaptive control failed closed.")
    parent_memory, parent_cpu = read_parent_cgroup_envelope(proc_root, cgroup_root)
    memory_available = min(host_mem_available_bytes, parent_memory) if parent_memory is not None else host_mem_available_bytes
    cpu_capacity = min(float(len(allowed_cpus)), parent_cpu) if parent_cpu is not None else float(len(allowed_cpus))
    if cpu_capacity <= 0:
        raise ResourceBudgetError("Parent cgroup CPU capacity is unavailable; adaptive control failed closed.")
    return memory_available, cpu_capacity


def read_cpu_snapshot(
    proc_root: Path = Path("/proc"),
    cpu_ids: frozenset[int] | set[int] | None = None,
) -> dict[int, tuple[int, int]]:
    """Return per-CPU (total ticks, idle+iowait ticks) for allowed CPUs."""
    selected = cpu_ids if cpu_ids is not None else allowed_cpu_ids()
    snapshot: dict[int, tuple[int, int]] = {}
    try:
        rows = (proc_root / "stat").read_text(encoding="ascii").splitlines()
    except (OSError, UnicodeDecodeError):
        raise ResourceBudgetError("Host CPU counters are unavailable; adaptive Peergos control failed closed.") from None
    for row in rows:
        fields = row.split()
        if not fields or not re.fullmatch(r"cpu[0-9]+", fields[0]):
            continue
        cpu_id = int(fields[0][3:])
        if cpu_id not in selected:
            continue
        if len(fields) < 5 or any(not item.isdecimal() for item in fields[1:]):
            raise ResourceBudgetError("Host CPU counters are malformed; adaptive Peergos control failed closed.")
        counters = [int(item) for item in fields[1:]]
        # guest/guest_nice are already included in user/nice and must not be
        # counted a second time in the total.
        total = sum(counters[:8])
        idle = counters[3] + (counters[4] if len(counters) > 4 else 0)
        snapshot[cpu_id] = (total, idle)
    if not snapshot or snapshot.keys() != selected:
        raise ResourceBudgetError("Host CPU affinity counters are incomplete; adaptive Peergos control failed closed.")
    return snapshot


def idle_fraction_between(
    before: Mapping[int, tuple[int, int]],
    after: Mapping[int, tuple[int, int]],
) -> float:
    if not before or before.keys() != after.keys():
        raise ResourceBudgetError("Host CPU samples do not cover the same CPUs; adaptive control failed closed.")
    total_delta = 0
    idle_delta = 0
    for cpu_id, old in before.items():
        new = after[cpu_id]
        dt = new[0] - old[0]
        di = new[1] - old[1]
        if dt <= 0 or di < 0 or di > dt:
            raise ResourceBudgetError("Host CPU counters changed unexpectedly; adaptive control failed closed.")
        total_delta += dt
        idle_delta += di
    if total_delta <= 0:
        raise ResourceBudgetError("Host CPU samples contain no elapsed ticks; adaptive control failed closed.")
    return min(1.0, idle_delta / total_delta)


def _parse_cgroup_sample(stdout: str) -> CgroupSample:
    lines = stdout.splitlines()
    if len(lines) != 5:
        raise ResourceBudgetError("Peergos cgroup-v2 metrics are incomplete; adaptive control failed closed.")
    try:
        memory_max = int(lines[0])
        memory_current = int(lines[1])
        memory_high = int(lines[2])
        swap_max = int(lines[3])
        quota_text, period_text = lines[4].split()
        period = int(period_text)
        cpu_limit = int(quota_text) / period if quota_text != "max" else float("inf")
    except (ValueError, ZeroDivisionError):
        raise ResourceBudgetError("Peergos cgroup-v2 metrics are malformed; adaptive control failed closed.") from None
    if min(memory_max, memory_current, memory_high, swap_max) < 0 or period <= 0 or not math.isfinite(cpu_limit):
        raise ResourceBudgetError("Peergos cgroup-v2 metrics are invalid; adaptive control failed closed.")
    return CgroupSample(memory_max, memory_current, memory_high, swap_max, cpu_limit)


def _resolve_container_cgroup(
    container_id: str,
    command_runner: Callable[..., subprocess.CompletedProcess[str]],
    *,
    proc_root: Path = Path("/proc"),
    cgroup_root: Path = Path("/sys/fs/cgroup"),
) -> tuple[ContainerCgroupPaths, int, str]:
    """Resolve the running container process to its delegated cgroup-v2 leaf.

    Podman has no runtime ``--cgroup-conf`` update operation, and its
    ``--memory-reservation`` update did not change the live cgroup-v2 leaf in
    the isolated Podman 5.8.11 probe. Resolve the immutable container ID and
    init PID through Podman, then use the kernel's unified
    ``/proc/<pid>/cgroup`` entry to find the exact leaf whose controller files
    are visible inside the container. The matching systemd scope is checked as
    an ownership boundary before any cgroup write.
    """
    if not CONTAINER_ID_RE.fullmatch(container_id):
        raise ResourceBudgetError("The resource controller received an invalid container ID.")
    inspected = _run(
        ["podman", "inspect", "--format", "{{.Id}}|{{.State.Running}}|{{.State.Pid}}", container_id],
        command_runner,
    )
    fields = inspected.stdout.strip().split("|")
    if (
        len(fields) != 3
        or not re.fullmatch(r"[A-Fa-f0-9]{64}", fields[0])
        or not fields[0].lower().startswith(container_id.lower())
        or fields[1] != "true"
        or not fields[2].isdecimal()
        or int(fields[2]) <= 0
    ):
        raise ResourceBudgetError("Podman did not identify a live Peergos process safely.")
    canonical_id = fields[0].lower()
    process_pid = int(fields[2])

    try:
        rows = (proc_root / str(process_pid) / "cgroup").read_text(encoding="ascii").splitlines()
    except (OSError, UnicodeDecodeError):
        raise ResourceBudgetError("The Peergos process cgroup-v2 path is unavailable.") from None
    unified = [row[3:] for row in rows if row.startswith("0::")]
    if len(unified) != 1:
        raise ResourceBudgetError("The Peergos process is not in one readable cgroup-v2 hierarchy.")
    process_path = unified[0]
    relative = Path(process_path.lstrip("/"))
    if (
        not process_path.startswith("/")
        or not relative.parts
        or any(part in {"", ".", ".."} for part in relative.parts)
        or f"libpod-{canonical_id}.scope" not in relative.parts
    ):
        raise ResourceBudgetError("The Peergos process cgroup is outside its expected Podman scope.")

    try:
        root = cgroup_root.resolve(strict=True)
        process_group = (root / relative).resolve(strict=True)
        process_group.relative_to(root)
    except (OSError, ValueError):
        raise ResourceBudgetError("The Peergos cgroup-v2 path is outside the delegated controller root.") from None
    if not process_group.is_dir():
        raise ResourceBudgetError("The Peergos cgroup-v2 leaf is unavailable.")

    scope_unit = f"libpod-{canonical_id}.scope"
    scope_result = _run(
        ["systemctl", "--user", "show", "--property=ControlGroup", "--value", scope_unit],
        command_runner,
    )
    scope_path = scope_result.stdout.strip()
    scope_relative = Path(scope_path.lstrip("/"))
    if (
        not scope_path.startswith("/")
        or not scope_relative.parts
        or any(part in {"", ".", ".."} for part in scope_relative.parts)
        or scope_relative.name != scope_unit
    ):
        raise ResourceBudgetError("The Podman systemd scope path is unavailable or malformed.")
    try:
        scope_group = (root / scope_relative).resolve(strict=True)
        scope_group.relative_to(root)
        process_group.relative_to(scope_group)
    except (OSError, ValueError):
        raise ResourceBudgetError("The Peergos cgroup is not contained by its Podman systemd scope.") from None
    return ContainerCgroupPaths(process_group, scope_group, scope_unit), process_pid, canonical_id


def _container_cgroup_paths(
    container_id: str,
    command_runner: Callable[..., subprocess.CompletedProcess[str]],
    *,
    proc_root: Path = Path("/proc"),
    cgroup_root: Path = Path("/sys/fs/cgroup"),
) -> ContainerCgroupPaths:
    return _resolve_container_cgroup(
        container_id, command_runner, proc_root=proc_root, cgroup_root=cgroup_root,
    )[0]


def _process_start_time(pid: int, proc_root: Path) -> int:
    try:
        raw = (proc_root / str(pid) / "stat").read_bytes()
        prefix, separator, tail = raw.rpartition(b") ")
        fields = tail.split()
        # Field 3 is the process state and field 22 is its start time.
        if (not separator or not prefix.startswith(f"{pid} (".encode("ascii"))
                or len(fields) < 20 or fields[0] in (b"Z", b"X", b"x")
                or not fields[19].isdigit()):
            raise ValueError
        return int(fields[19])
    except (OSError, ValueError):
        raise ResourceBudgetError("Peergos init process identity is unavailable or no longer live.") from None


def _directory_inode(path: Path) -> tuple[int, int]:
    try:
        info = os.stat(path, follow_symlinks=False)
        if not stat.S_ISDIR(info.st_mode):
            raise ValueError
        return info.st_dev, info.st_ino
    except (OSError, ValueError):
        raise ResourceBudgetError("Peergos cgroup directory identity is unavailable.") from None


def _validate_cgroup_identity(identity: VerifiedCgroupIdentity, proc_root: Path, cgroup_root: Path) -> None:
    """Revalidate locally without waiting for Podman or systemd under pressure."""
    if _process_start_time(identity.pid, proc_root) != identity.start_time:
        raise ResourceBudgetError("Peergos init process identity changed; controller failed closed.")
    try:
        rows = (proc_root / str(identity.pid) / "cgroup").read_text(encoding="ascii").splitlines()
        unified = [row[3:] for row in rows if row.startswith("0::")]
        if len(unified) != 1 or not unified[0].startswith("/"):
            raise ValueError
        relative = Path(unified[0].lstrip("/"))
        if not relative.parts or any(part in ("", ".", "..") for part in relative.parts):
            raise ValueError
        root = cgroup_root.resolve(strict=True)
        process_group = (root / relative).resolve(strict=True)
        process_group.relative_to(root)
        if process_group != identity.paths.leaf:
            raise ValueError
    except (OSError, UnicodeDecodeError, ValueError):
        raise ResourceBudgetError("Peergos init process cgroup changed or is unavailable; controller failed closed.") from None
    if (_directory_inode(identity.paths.leaf) != identity.leaf_inode
            or _directory_inode(identity.paths.scope) != identity.scope_inode
            or _process_start_time(identity.pid, proc_root) != identity.start_time):
        raise ResourceBudgetError("Peergos cgroup or process identity changed; controller failed closed.")


def _capture_cgroup_identity(
    container_id: str,
    command_runner: Callable[..., subprocess.CompletedProcess[str]],
    proc_root: Path,
    cgroup_root: Path,
) -> VerifiedCgroupIdentity:
    paths, pid, canonical_id = _resolve_container_cgroup(
        container_id, command_runner, proc_root=proc_root, cgroup_root=cgroup_root,
    )
    identity = VerifiedCgroupIdentity(
        canonical_id, pid, _process_start_time(pid, proc_root), paths,
        _directory_inode(paths.leaf), _directory_inode(paths.scope),
    )
    _validate_cgroup_identity(identity, proc_root, cgroup_root)
    return identity


def _container_cgroup_directory(
    container_id: str,
    command_runner: Callable[..., subprocess.CompletedProcess[str]],
    *,
    proc_root: Path = Path("/proc"),
    cgroup_root: Path = Path("/sys/fs/cgroup"),
) -> Path:
    """Return the validated process leaf for existing internal callers."""
    return _container_cgroup_paths(
        container_id, command_runner, proc_root=proc_root, cgroup_root=cgroup_root,
    ).leaf


def _read_cgroup_hard_controls(cgroup_group: Path) -> tuple[str, str, str]:
    """Read immutable hard-control files without assuming finite ancestors."""
    try:
        memory_max_text = (cgroup_group / "memory.max").read_text(encoding="ascii").strip()
        swap_max_text = (cgroup_group / "memory.swap.max").read_text(encoding="ascii").strip()
        cpu_text = (cgroup_group / "cpu.max").read_text(encoding="ascii").strip()
    except (OSError, UnicodeDecodeError):
        raise ResourceBudgetError("Peergos cgroup-v2 hard controls are unavailable; adaptive control failed closed.") from None
    cpu_fields = cpu_text.split()
    if (
        (memory_max_text != "max" and not memory_max_text.isdecimal())
        or (swap_max_text != "max" and not swap_max_text.isdecimal())
        or len(cpu_fields) != 2
        or (cpu_fields[0] != "max" and not cpu_fields[0].isdecimal())
        or not cpu_fields[1].isdecimal()
        or int(cpu_fields[1]) <= 0
    ):
        raise ResourceBudgetError("Peergos cgroup-v2 hard controls are malformed; adaptive control failed closed.")
    return memory_max_text, swap_max_text, cpu_text


def _finite_cpu_quota(cpu_text: str) -> float | None:
    """Return a finite cgroup CPU quota, or ``None`` for an unlimited scope."""
    fields = cpu_text.split()
    if len(fields) != 2 or not fields[1].isdecimal() or int(fields[1]) <= 0:
        raise ResourceBudgetError("Peergos cgroup-v2 CPU quota is malformed; adaptive control failed closed.")
    if fields[0] == "max":
        return None
    if not fields[0].isdecimal():
        raise ResourceBudgetError("Peergos cgroup-v2 CPU quota is malformed; adaptive control failed closed.")
    return int(fields[0]) / int(fields[1])


def _read_cgroup_sample_from_paths(paths: ContainerCgroupPaths) -> CgroupSample:
    """Read cgroup-v2 metrics from the process leaf and its systemd scope."""
    cgroup_group = paths.leaf
    try:
        memory_max_text = (cgroup_group / "memory.max").read_text(encoding="ascii").strip()
        memory_current_text = (cgroup_group / "memory.current").read_text(encoding="ascii").strip()
        memory_high_text = (cgroup_group / "memory.high").read_text(encoding="ascii").strip()
        swap_max_text = (cgroup_group / "memory.swap.max").read_text(encoding="ascii").strip()
        cpu_text = (cgroup_group / "cpu.max").read_text(encoding="ascii").strip()
        scope_high_text = (paths.scope / "memory.high").read_text(encoding="ascii").strip()
    except (OSError, UnicodeDecodeError):
        raise ResourceBudgetError("Peergos cgroup-v2 metrics are unavailable; adaptive control failed closed.") from None
    if memory_max_text == "max" or memory_high_text == "max" or swap_max_text == "max":
        raise ResourceBudgetError("Peergos cgroup-v2 hard and soft limits must be finite; adaptive control failed closed.")
    if scope_high_text == "max":
        scope_high = None
    elif scope_high_text.isdecimal():
        scope_high = int(scope_high_text)
    else:
        raise ResourceBudgetError("Peergos scope memory.high is malformed; adaptive control failed closed.")
    sample = _parse_cgroup_sample(
        "\n".join((memory_max_text, memory_current_text, memory_high_text, swap_max_text, cpu_text))
    )
    return CgroupSample(
        sample.memory_max_bytes, sample.memory_current_bytes, sample.memory_high_bytes,
        sample.memory_swap_max_bytes, sample.cpu_limit_cpus, scope_high,
    )


def _read_cgroup_sample_from_directory(cgroup_group: Path) -> CgroupSample:
    """Compatibility helper for callers with a leaf path only."""
    return _read_cgroup_sample_from_paths(
        ContainerCgroupPaths(cgroup_group, cgroup_group, ""),
    )


def _write_memory_high(cgroup_group: Path, value: int) -> int:
    """Write only ``memory.high`` and require the kernel's exact readback."""
    target = cgroup_group / "memory.high"
    payload = f"{value}\n".encode("ascii")
    # Kernels supporting nonblocking memory.high writes bypass synchronous
    # reclaim in the controller. Older kernels may ignore this flag. In both
    # cases the exact limit is verified below, and the workload remains subject
    # to reclaim and throttling when it next charges memory.
    flags = (
        os.O_WRONLY | getattr(os, "O_CLOEXEC", 0) | getattr(os, "O_NOFOLLOW", 0)
        | getattr(os, "O_NONBLOCK", 0)
    )
    try:
        descriptor = os.open(target, flags)
        try:
            written = os.write(descriptor, payload)
            if written != len(payload):
                raise OSError("partial cgroup write")
        finally:
            os.close(descriptor)
    except OSError:
        raise ResourceBudgetError("Could not update only Peergos memory.high; adaptive control failed closed.") from None
    try:
        actual_text = target.read_text(encoding="ascii").strip()
        if not actual_text.isdecimal():
            raise ValueError
        actual = int(actual_text)
    except (OSError, UnicodeDecodeError, ValueError):
        raise ResourceBudgetError("Peergos memory.high readback is unavailable; adaptive control failed closed.") from None
    if actual != value:
        raise ResourceBudgetError(
            f"Effective Peergos memory.high did not match; controller failed closed: "
            f"requested={value} bytes, observed={actual} bytes."
        )
    return actual


def read_cgroup_sample(
    container_id: str,
    memory_hard_limit_bytes: int,
    cpu_hard_limit_cpus: float,
    command_runner: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
    *,
    proc_root: Path = Path("/proc"),
    cgroup_root: Path = Path("/sys/fs/cgroup"),
    identity: VerifiedCgroupIdentity | None = None,
) -> CgroupSample:
    if identity is None:
        paths = _container_cgroup_paths(
            container_id, command_runner, proc_root=proc_root, cgroup_root=cgroup_root,
        )
    else:
        if not identity.container_id.lower().startswith(container_id.lower()) or not CONTAINER_ID_RE.fullmatch(container_id):
            raise ResourceBudgetError("Cached Peergos identity does not match the controlled container.")
        _validate_cgroup_identity(identity, proc_root, cgroup_root)
        paths = identity.paths
    sample = _read_cgroup_sample_from_paths(paths)
    if sample.memory_max_bytes != memory_hard_limit_bytes:
        raise ResourceBudgetError("Peergos memory.max changed unexpectedly; adaptive control failed closed.")
    if sample.memory_high_bytes <= 0 or sample.memory_high_bytes > memory_hard_limit_bytes:
        raise ResourceBudgetError("Peergos memory.high is outside its fixed memory.max; adaptive control failed closed.")
    if sample.memory_swap_max_bytes != 0:
        raise ResourceBudgetError("Peergos memory.swap.max is not zero; adaptive control failed closed.")
    if sample.cpu_limit_cpus > cpu_hard_limit_cpus + 0.001:
        raise ResourceBudgetError("Peergos CPU quota exceeds its hard cap; adaptive control failed closed.")
    scope_cpu_limit = _finite_cpu_quota(_read_cgroup_hard_controls(paths.scope)[2])
    if scope_cpu_limit is not None and scope_cpu_limit > cpu_hard_limit_cpus + 0.001:
        raise ResourceBudgetError("Peergos scope CPU quota exceeds its hard cap; adaptive control failed closed.")
    if identity is not None:
        _validate_cgroup_identity(identity, proc_root, cgroup_root)
    return sample


def apply_runtime_targets(
    container_id: str,
    targets: ResourceTargets,
    memory_hard_limit_bytes: int,
    cpu_hard_limit_cpus: float,
    command_runner: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
    *,
    page_size_bytes: int | None = None,
    proc_root: Path = Path("/proc"),
    cgroup_root: Path = Path("/sys/fs/cgroup"),
    identity: VerifiedCgroupIdentity | None = None,
) -> CgroupSample:
    if not CONTAINER_ID_RE.fullmatch(container_id):
        raise ResourceBudgetError("The resource controller received an invalid container ID.")
    if targets.memory_high_bytes > memory_hard_limit_bytes or targets.cpu_limit_cpus > cpu_hard_limit_cpus:
        raise ResourceBudgetError("Adaptive target exceeds the fixed Peergos hard cap.")
    if targets.memory_high_bytes <= 0:
        raise ResourceBudgetError("No safe positive memory.high target is available; controller failed closed.")
    page_size = _system_page_size_bytes() if page_size_bytes is None else page_size_bytes
    effective_memory_high_bytes = align_memory_high_to_page(targets.memory_high_bytes, page_size)
    if effective_memory_high_bytes <= 0:
        raise ResourceBudgetError("No safe positive page-aligned memory.high target is available; controller failed closed.")
    if effective_memory_high_bytes > memory_hard_limit_bytes:
        raise ResourceBudgetError("Page-aligned memory.high exceeds the fixed Peergos hard cap; controller failed closed.")
    if identity is None:
        paths = _container_cgroup_paths(
            container_id, command_runner, proc_root=proc_root, cgroup_root=cgroup_root,
        )
    else:
        if not identity.container_id.lower().startswith(container_id.lower()):
            raise ResourceBudgetError("Cached Peergos identity does not match the controlled container.")
        _validate_cgroup_identity(identity, proc_root, cgroup_root)
        paths = identity.paths
    before = _read_cgroup_sample_from_paths(paths)
    if before.memory_max_bytes != memory_hard_limit_bytes:
        raise ResourceBudgetError("Peergos memory.max changed unexpectedly; adaptive control failed closed.")
    if before.memory_high_bytes <= 0 or before.memory_high_bytes > memory_hard_limit_bytes:
        raise ResourceBudgetError("Peergos memory.high is outside its fixed memory.max; adaptive control failed closed.")
    if before.memory_swap_max_bytes != 0:
        raise ResourceBudgetError("Peergos memory.swap.max is not zero; adaptive control failed closed.")
    if before.cpu_limit_cpus > cpu_hard_limit_cpus + 0.001:
        raise ResourceBudgetError("Peergos CPU quota exceeds its hard cap; adaptive control failed closed.")
    leaf_controls_before = _read_cgroup_hard_controls(paths.leaf)
    scope_controls_before = _read_cgroup_hard_controls(paths.scope)
    scope_memory_max = scope_controls_before[0]
    if scope_memory_max != "max" and effective_memory_high_bytes > int(scope_memory_max):
        raise ResourceBudgetError("Adaptive memory.high target exceeds the systemd scope memory.max.")
    scope_cpu_before = _finite_cpu_quota(scope_controls_before[2])
    if scope_cpu_before is not None and scope_cpu_before > cpu_hard_limit_cpus + 0.001:
        raise ResourceBudgetError("Peergos scope CPU quota exceeds its hard cap; adaptive control failed closed.")
    leaf_controls_for_high = leaf_controls_before
    scope_controls_for_high = scope_controls_before
    if abs(before.cpu_limit_cpus - targets.cpu_limit_cpus) > 0.001:
        # Podman re-applies its stored memory reservation during update, even
        # when only --cpus is requested. Apply both kernel memory.high values
        # after this command so the stale leaf/scope settings cannot overwrite them.
        if identity is not None:
            _validate_cgroup_identity(identity, proc_root, cgroup_root)
        _run([
            "podman", "update", "--cpus", f"{targets.cpu_limit_cpus:.3f}",
            identity.container_id if identity is not None else container_id,
        ], command_runner)
        if identity is not None:
            _validate_cgroup_identity(identity, proc_root, cgroup_root)
        after_cpu = _read_cgroup_sample_from_paths(paths)
        leaf_controls_after_cpu = _read_cgroup_hard_controls(paths.leaf)
        scope_controls_after_cpu = _read_cgroup_hard_controls(paths.scope)
        scope_cpu_after_cpu = _finite_cpu_quota(scope_controls_after_cpu[2])
        if (
            leaf_controls_after_cpu[:2] != leaf_controls_before[:2]
            or scope_controls_after_cpu[:2] != scope_controls_before[:2]
            or after_cpu.memory_max_bytes != memory_hard_limit_bytes
            or after_cpu.memory_swap_max_bytes != 0
            or after_cpu.cpu_limit_cpus > cpu_hard_limit_cpus + 0.001
            or abs(after_cpu.cpu_limit_cpus - targets.cpu_limit_cpus) > 0.001
            or (scope_cpu_after_cpu is not None and scope_cpu_after_cpu > cpu_hard_limit_cpus + 0.001)
        ):
            raise ResourceBudgetError("Peergos hard controls changed or exceeded their caps during CPU update.")
        leaf_controls_for_high = leaf_controls_after_cpu
        scope_controls_for_high = scope_controls_after_cpu
    # Avoid unnecessary cgroup writes on a memory-only or scope-only repair.
    # Podman may have reset either value, so use the fresh post-update sample.
    before_high_write = after_cpu if abs(before.cpu_limit_cpus - targets.cpu_limit_cpus) > 0.001 else before
    if identity is not None:
        _validate_cgroup_identity(identity, proc_root, cgroup_root)
    if before_high_write.scope_memory_high_bytes != effective_memory_high_bytes:
        _write_memory_high(paths.scope, effective_memory_high_bytes)
    if paths.leaf != paths.scope and before_high_write.memory_high_bytes != effective_memory_high_bytes:
        _write_memory_high(paths.leaf, effective_memory_high_bytes)
    if identity is None:
        actual_paths = _container_cgroup_paths(
            container_id, command_runner, proc_root=proc_root, cgroup_root=cgroup_root,
        )
    else:
        _validate_cgroup_identity(identity, proc_root, cgroup_root)
        actual_paths = identity.paths
    if actual_paths != paths:
        raise ResourceBudgetError("The controlled Peergos cgroup paths changed during adaptive update.")
    actual = _read_cgroup_sample_from_paths(actual_paths)
    leaf_controls_after = _read_cgroup_hard_controls(actual_paths.leaf)
    scope_controls_after = _read_cgroup_hard_controls(actual_paths.scope)
    scope_cpu_after = _finite_cpu_quota(scope_controls_after[2])
    if (
        leaf_controls_after[:2] != leaf_controls_before[:2]
        or scope_controls_after[:2] != scope_controls_before[:2]
        or leaf_controls_after[2] != leaf_controls_for_high[2]
        or scope_controls_after[2] != scope_controls_for_high[2]
        or actual.memory_max_bytes != memory_hard_limit_bytes
        or actual.memory_swap_max_bytes != 0
        or actual.cpu_limit_cpus > cpu_hard_limit_cpus + 0.001
        or (scope_cpu_after is not None and scope_cpu_after > cpu_hard_limit_cpus + 0.001)
    ):
        raise ResourceBudgetError("Peergos hard controls changed or exceeded their caps during memory.high update.")
    mismatches = []
    if actual.memory_high_bytes != effective_memory_high_bytes:
        mismatches.append(
            f"leaf memory.high requested={effective_memory_high_bytes} bytes, "
            f"observed={actual.memory_high_bytes} bytes"
        )
    if actual.scope_memory_high_bytes != effective_memory_high_bytes:
        observed_scope_high = "max" if actual.scope_memory_high_bytes is None else f"{actual.scope_memory_high_bytes} bytes"
        mismatches.append(
            f"scope memory.high requested={effective_memory_high_bytes} bytes, "
            f"observed={observed_scope_high}"
        )
    if abs(actual.cpu_limit_cpus - targets.cpu_limit_cpus) > 0.001:
        mismatches.append(
            f"cpu.max requested={targets.cpu_limit_cpus:.3f} CPUs, "
            f"observed={actual.cpu_limit_cpus:.6f} CPUs"
        )
    if mismatches:
        raise ResourceBudgetError(
            "Effective Peergos adaptive limits did not match; controller failed closed: "
            + "; ".join(mismatches)
            + "."
        )
    return actual


def control_iteration(
    container_id: str,
    mem_available_bytes: int,
    idle_fraction: float,
    effective_cpus: float,
    sample: CgroupSample,
    memory_hard_limit_bytes: int,
    cpu_hard_limit_cpus: float,
    share_percent: int = 30,
    command_runner: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
    *,
    page_size_bytes: int | None = None,
    proc_root: Path = Path("/proc"),
    cgroup_root: Path = Path("/sys/fs/cgroup"),
    identity: VerifiedCgroupIdentity | None = None,
) -> ResourceTargets:
    targets = compute_runtime_targets(
        mem_available_bytes=mem_available_bytes,
        memory_current_bytes=sample.memory_current_bytes,
        idle_fraction=idle_fraction,
        effective_cpus=effective_cpus,
        memory_hard_limit_bytes=memory_hard_limit_bytes,
        cpu_hard_limit_cpus=cpu_hard_limit_cpus,
        share_percent=share_percent,
    )
    # CPU quota updates invoke Podman and can block under memory pressure.
    # Round down to a stable bucket and defer small increases. A decrease is
    # always applied immediately, so the current quota never exceeds the new
    # budget. The finer buckets preserve the 0.01 CPU survival floor.
    cpu_step_millicpus = 10 if targets.cpu_limit_cpus < 0.05 else 50
    cpu_millicpus = math.floor(targets.cpu_limit_cpus * 1000)
    cpu_target = (cpu_millicpus // cpu_step_millicpus) * cpu_step_millicpus / 1000
    if sample.cpu_limit_cpus <= cpu_target and cpu_target - sample.cpu_limit_cpus < 0.10 - 1e-9:
        cpu_target = sample.cpu_limit_cpus
    targets = replace(targets, cpu_limit_cpus=cpu_target)
    if targets.memory_high_bytes <= 0:
        raise ResourceBudgetError("MemAvailable produced a zero-byte memory.high target; controller failed closed.")
    page_size = _system_page_size_bytes() if page_size_bytes is None else page_size_bytes
    effective_memory_high_bytes = align_memory_high_to_page(targets.memory_high_bytes, page_size)
    if effective_memory_high_bytes <= 0:
        raise ResourceBudgetError("MemAvailable produced a zero-byte page-aligned memory.high target; controller failed closed.")
    if (
        sample.memory_high_bytes != effective_memory_high_bytes
        or sample.scope_memory_high_bytes != effective_memory_high_bytes
        or abs(sample.cpu_limit_cpus - targets.cpu_limit_cpus) > 0.001
    ):
        apply_runtime_targets(
            container_id, targets, memory_hard_limit_bytes, cpu_hard_limit_cpus,
            command_runner=command_runner,
            page_size_bytes=page_size,
            proc_root=proc_root,
            cgroup_root=cgroup_root,
            identity=identity,
        )
    return targets


def _container_running(
    container_id: str,
    command_runner: Callable[..., subprocess.CompletedProcess[str]],
) -> bool:
    result = _execute(
        ["podman", "inspect", "--format", "{{.State.Running}}", container_id],
        command_runner, timeout=10,
    )
    if result.returncode != 0:
        diagnostic = (getattr(result, "stderr", "") or "").lower()
        if any(marker in diagnostic for marker in ("no such object", "no such container", "no container with name", "container not found")):
            return False
        raise ResourceBudgetError(
            f"Podman inspect failed with exit code {result.returncode}; controller failed closed."
        )
    state = result.stdout.strip()
    if state not in {"true", "false"}:
        raise ResourceBudgetError("The Peergos container state is malformed; controller failed closed.")
    return state == "true"


def _safe_stop_own_container(
    container_id: str,
    command_runner: Callable[..., subprocess.CompletedProcess[str]],
) -> None:
    if not CONTAINER_ID_RE.fullmatch(container_id):
        raise ResourceBudgetError("Refusing to stop Peergos without a valid immutable container ID.")
    try:
        command_runner(
            ["podman", "stop", "--time", "10", container_id],
            capture_output=True, text=True, check=False, timeout=20,
            env=_process_environment(),
        )
    except (OSError, subprocess.SubprocessError):
        # A failed stop command is not proof that the target remains running;
        # the immutable ID is inspected below before reporting cleanup.
        pass
    try:
        running = _container_running(container_id, command_runner)
    except ResourceBudgetError:
        raise ResourceBudgetError(
            "Could not verify that the controlled Peergos container stopped; inspect its state before proceeding."
        ) from None
    if running:
        raise ResourceBudgetError(
            "The controlled Peergos container is still running after stop; inspect its state before proceeding."
        )


def _write_ready_file(path: Path) -> None:
    try:
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
        flags |= getattr(os, "O_NOFOLLOW", 0)
        fd = os.open(path, flags, 0o600)
        with os.fdopen(fd, "w", encoding="ascii") as stream:
            stream.write("ready\n")
            stream.flush()
            os.fsync(stream.fileno())
    except (OSError, UnicodeError):
        raise ResourceBudgetError("Could not mark the resource controller ready; startup will fail closed.") from None


def run_controller(
    container_id: str,
    memory_hard_limit_bytes: int,
    cpu_hard_limit_cpus: float,
    share_percent: int,
    interval_seconds: int,
    ready_file: Path,
    command_runner: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
    sleeper: Callable[[float], None] = time.sleep,
    proc_root: Path = Path("/proc"),
    max_iterations: int | None = None,
    cgroup_root: Path = Path("/sys/fs/cgroup"),
) -> int:
    """Run the foreground control loop; systemd supervises this process."""
    if not CONTAINER_ID_RE.fullmatch(container_id):
        raise ResourceBudgetError("The resource controller received an invalid container ID.")
    if interval_seconds < 5:
        raise ResourceBudgetError("Resource update interval must be at least five seconds.")
    if not 1 <= share_percent <= 30:
        raise ResourceBudgetError("Resource share must be between 1 and 30 percent.")
    try:
        cpus = allowed_cpu_ids()
        # Measure idle capacity across every CPU allowed by affinity and parent
        # cgroup quota; compute_runtime_targets applies the Peergos hard cap later.
        _parent_memory, parent_cpu = read_parent_cgroup_envelope(proc_root)
        effective_cpus = min(float(len(cpus)), parent_cpu) if parent_cpu is not None else float(len(cpus))
        if effective_cpus < 0.01:
            raise ResourceBudgetError("Parent cgroup CPU capacity is below the 0.01 CPU survival floor.")
    except ResourceBudgetError:
        _safe_stop_own_container(container_id, command_runner)
        raise
    # Readiness means the controller process is supervised, the container is
    # running, and its initial hard/soft cgroup controls match the runner's
    # startup budget. Adaptive sampling begins only after this marker, so a
    # long configured update interval does not delay safe startup.
    controlled_id = container_id
    try:
        if not _container_running(container_id, command_runner):
            return 0
        # Podman and systemd establish the initial ownership boundary. Once
        # captured, the kernel's process and cgroup identities can be checked
        # locally on each iteration, even if those services are under pressure.
        identity = _capture_cgroup_identity(container_id, command_runner, proc_root, cgroup_root)
        controlled_id = identity.container_id
        initial = read_cgroup_sample(
            controlled_id, memory_hard_limit_bytes, cpu_hard_limit_cpus,
            command_runner=command_runner, proc_root=proc_root, cgroup_root=cgroup_root, identity=identity,
        )
        if initial.scope_memory_high_bytes != initial.memory_high_bytes:
            initial = apply_runtime_targets(
                controlled_id,
                ResourceTargets(
                    initial.memory_high_bytes,
                    initial.cpu_limit_cpus,
                    False,
                    False,
                    False,
                ),
                memory_hard_limit_bytes,
                cpu_hard_limit_cpus,
                command_runner=command_runner,
                proc_root=proc_root,
                cgroup_root=cgroup_root,
                identity=identity,
            )
        if (
            initial.memory_high_bytes <= 0
            or initial.memory_high_bytes > memory_hard_limit_bytes
            or initial.scope_memory_high_bytes != initial.memory_high_bytes
            or abs(initial.cpu_limit_cpus - cpu_hard_limit_cpus) > 0.001
        ):
            raise ResourceBudgetError("Initial Peergos cgroup controls exceed the verified startup budget.")
        _write_ready_file(ready_file)
    except ResourceBudgetError:
        _safe_stop_own_container(controlled_id, command_runner)
        raise
    iteration = 0
    previous_flags: tuple[bool, bool, bool] | None = None
    while max_iterations is None or iteration < max_iterations:
        try:
            _validate_cgroup_identity(identity, proc_root, cgroup_root)
            before = read_cpu_snapshot(proc_root, cpus)
            sleeper(interval_seconds)
            after = read_cpu_snapshot(proc_root, cpus)
            idle_fraction = idle_fraction_between(before, after)
            host_available = read_mem_available_bytes(proc_root)
            available, effective_cpus = effective_resource_envelope(
                host_available, cpus, proc_root=proc_root,
            )
            if effective_cpus < 0.01:
                raise ResourceBudgetError("Parent cgroup CPU capacity is below the 0.01 CPU survival floor.")
            sample = read_cgroup_sample(
                controlled_id, memory_hard_limit_bytes, cpu_hard_limit_cpus,
                command_runner=command_runner, proc_root=proc_root, cgroup_root=cgroup_root, identity=identity,
            )
            targets = control_iteration(
                container_id=controlled_id,
                mem_available_bytes=available,
                idle_fraction=idle_fraction,
                effective_cpus=effective_cpus,
                sample=sample,
                memory_hard_limit_bytes=memory_hard_limit_bytes,
                cpu_hard_limit_cpus=cpu_hard_limit_cpus,
                share_percent=share_percent,
                command_runner=command_runner,
                proc_root=proc_root,
                cgroup_root=cgroup_root,
                identity=identity,
            )
        except ResourceBudgetError:
            _safe_stop_own_container(controlled_id, command_runner)
            raise
        flags = (
            targets.cpu_floor_applied,
            targets.memory_high_below_startup_minimum,
            targets.memory_high_below_current,
        )
        if flags != previous_flags:
            if flags[0]:
                print("Peergos CPU survival floor active; the 30% target is exceeded and useful throughput is not promised.", file=sys.stderr)
            if flags[1]:
                print("Peergos memory.high is below the startup minimum; hard memory.max remains fixed, but useful throughput is not promised.", file=sys.stderr)
            if flags[2]:
                print("Peergos memory.high is below current usage; cgroup reclaim may slow requests.", file=sys.stderr)
            previous_flags = flags
        iteration += 1
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Adapt Peergos cgroup-v2 soft memory and CPU limits.")
    parser.add_argument("--container-id", required=True)
    parser.add_argument("--memory-hard-bytes", required=True, type=int)
    parser.add_argument("--cpu-hard-cpus", required=True, type=float)
    parser.add_argument("--share-percent", required=True, type=int)
    parser.add_argument("--interval-seconds", required=True, type=int)
    parser.add_argument("--ready-file", required=True, type=Path)
    args = parser.parse_args(argv)
    try:
        return run_controller(
            args.container_id, args.memory_hard_bytes, args.cpu_hard_cpus,
            args.share_percent, args.interval_seconds, args.ready_file,
        )
    except (ResourceBudgetError, OSError, subprocess.SubprocessError) as exc:
        message = str(exc) if isinstance(exc, ResourceBudgetError) else "Resource controller failed safely."
        print(message, file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
