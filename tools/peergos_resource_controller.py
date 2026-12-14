#!/usr/bin/env python3
"""Low-overhead cgroup-v2 resource controller for a single Peergos container.

This process is intended to be supervised as a transient systemd user unit by
``run_peergos_podman.py``. It never reads ``.env`` or application secrets.
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import math
import os
from pathlib import Path
import re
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


def _run(
    args: Sequence[str],
    command_runner: Callable[..., subprocess.CompletedProcess[str]],
    *,
    timeout: int = 15,
) -> subprocess.CompletedProcess[str]:
    try:
        result = command_runner(
            list(args), capture_output=True, text=True, check=False,
            timeout=timeout, env=_process_environment(),
        )
    except (OSError, subprocess.SubprocessError):
        raise ResourceBudgetError("Could not safely query or update the Peergos resource controller.") from None
    if result.returncode != 0:
        raise ResourceBudgetError("The Peergos resource controller command failed safely.")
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


def read_cgroup_sample(
    container_id: str,
    memory_hard_limit_bytes: int,
    cpu_hard_limit_cpus: float,
    command_runner: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
) -> CgroupSample:
    if not CONTAINER_ID_RE.fullmatch(container_id):
        raise ResourceBudgetError("The resource controller received an invalid container ID.")
    result = _run(
        [
            "podman", "exec", container_id, "cat",
            "/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory.current",
            "/sys/fs/cgroup/memory.high", "/sys/fs/cgroup/memory.swap.max",
            "/sys/fs/cgroup/cpu.max",
        ],
        command_runner,
    )
    sample = _parse_cgroup_sample(result.stdout)
    if sample.memory_max_bytes != memory_hard_limit_bytes:
        raise ResourceBudgetError("Peergos memory.max changed unexpectedly; adaptive control failed closed.")
    if sample.memory_high_bytes <= 0 or sample.memory_high_bytes > memory_hard_limit_bytes:
        raise ResourceBudgetError("Peergos memory.high is outside its fixed memory.max; adaptive control failed closed.")
    if sample.memory_swap_max_bytes != 0:
        raise ResourceBudgetError("Peergos memory.swap.max is not zero; adaptive control failed closed.")
    if sample.cpu_limit_cpus > cpu_hard_limit_cpus + 0.001:
        raise ResourceBudgetError("Peergos CPU quota exceeds its hard cap; adaptive control failed closed.")
    return sample


def apply_runtime_targets(
    container_id: str,
    targets: ResourceTargets,
    memory_hard_limit_bytes: int,
    cpu_hard_limit_cpus: float,
    command_runner: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
    *,
    page_size_bytes: int | None = None,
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
    _run([
        "podman", "update",
        "--memory-reservation", f"{effective_memory_high_bytes}b",
        "--cpus", f"{targets.cpu_limit_cpus:.3f}",
        container_id,
    ], command_runner)
    actual = read_cgroup_sample(
        container_id, memory_hard_limit_bytes, cpu_hard_limit_cpus, command_runner,
    )
    mismatches = []
    if actual.memory_high_bytes != effective_memory_high_bytes:
        mismatches.append(
            f"memory.high requested={effective_memory_high_bytes} bytes, "
            f"observed={actual.memory_high_bytes} bytes"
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
    if targets.memory_high_bytes <= 0:
        raise ResourceBudgetError("MemAvailable produced a zero-byte memory.high target; controller failed closed.")
    page_size = _system_page_size_bytes() if page_size_bytes is None else page_size_bytes
    effective_memory_high_bytes = align_memory_high_to_page(targets.memory_high_bytes, page_size)
    if effective_memory_high_bytes <= 0:
        raise ResourceBudgetError("MemAvailable produced a zero-byte page-aligned memory.high target; controller failed closed.")
    if (
        sample.memory_high_bytes != effective_memory_high_bytes
        or abs(sample.cpu_limit_cpus - targets.cpu_limit_cpus) > 0.001
    ):
        apply_runtime_targets(
            container_id, targets, memory_hard_limit_bytes, cpu_hard_limit_cpus,
            command_runner=command_runner,
            page_size_bytes=page_size,
        )
    return targets


def _container_running(
    container_id: str,
    command_runner: Callable[..., subprocess.CompletedProcess[str]],
) -> bool:
    try:
        result = command_runner(
            ["podman", "inspect", "--format", "{{.State.Running}}", container_id],
            capture_output=True, text=True, check=False, timeout=10,
            env=_process_environment(),
        )
    except (OSError, subprocess.SubprocessError):
        raise ResourceBudgetError("Could not safely inspect the controlled Peergos container.") from None
    if result.returncode != 0:
        diagnostic = (getattr(result, "stderr", "") or "").lower()
        if any(marker in diagnostic for marker in ("no such object", "no such container", "no container with name", "container not found")):
            return False
        raise ResourceBudgetError("Could not safely inspect the controlled Peergos container.")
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
    try:
        if not _container_running(container_id, command_runner):
            return 0
        initial = read_cgroup_sample(
            container_id, memory_hard_limit_bytes, cpu_hard_limit_cpus,
            command_runner=command_runner,
        )
        if (
            initial.memory_high_bytes <= 0
            or initial.memory_high_bytes > memory_hard_limit_bytes
            or abs(initial.cpu_limit_cpus - cpu_hard_limit_cpus) > 0.001
        ):
            raise ResourceBudgetError("Initial Peergos cgroup controls exceed the verified startup budget.")
        _write_ready_file(ready_file)
    except ResourceBudgetError:
        _safe_stop_own_container(container_id, command_runner)
        raise
    iteration = 0
    previous_flags: tuple[bool, bool, bool] | None = None
    while max_iterations is None or iteration < max_iterations:
        try:
            if not _container_running(container_id, command_runner):
                return 0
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
                container_id, memory_hard_limit_bytes, cpu_hard_limit_cpus,
                command_runner=command_runner,
            )
            targets = control_iteration(
                container_id=container_id,
                mem_available_bytes=available,
                idle_fraction=idle_fraction,
                effective_cpus=effective_cpus,
                sample=sample,
                memory_hard_limit_bytes=memory_hard_limit_bytes,
                cpu_hard_limit_cpus=cpu_hard_limit_cpus,
                share_percent=share_percent,
                command_runner=command_runner,
            )
        except ResourceBudgetError:
            _safe_stop_own_container(container_id, command_runner)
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
