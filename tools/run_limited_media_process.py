#!/usr/bin/env python3
"""Verify a systemd cgroup resource ceiling, then exec one media child."""

from __future__ import annotations

import os
import re
import sys
from pathlib import Path, PurePosixPath

try:
    import resource
except ImportError:  # pragma: no cover - cgroup MemoryMax remains authoritative
    resource = None

SECONDARY_ADDRESS_SPACE_LIMIT_BYTES = 4 * 1024**3
MAX_CPU_QUOTA_PERCENT = 50


def _unescape_mount_path(value: str) -> str:
    return re.sub(r"\\([0-7]{3})", lambda match: chr(int(match.group(1), 8)), value)


def _read_cgroup_dir() -> Path:
    try:
        cgroup_path = next(
            line.split(":", 2)[2].strip()
            for line in Path("/proc/self/cgroup").read_text(encoding="utf-8").splitlines()
            if line.startswith("0::")
        )
        relative_cgroup = PurePosixPath(cgroup_path)
        for line in Path("/proc/self/mountinfo").read_text(encoding="utf-8").splitlines():
            before, separator, after = line.partition(" - ")
            if not separator or after.split(" ", 1)[0] != "cgroup2":
                continue
            fields = before.split()
            mount_root = PurePosixPath(_unescape_mount_path(fields[3]))
            mount_point = Path(_unescape_mount_path(fields[4]))
            try:
                relative = relative_cgroup.relative_to(mount_root)
            except ValueError:
                continue
            path = mount_point.joinpath(*relative.parts)
            if path.is_dir():
                return path
    except (OSError, StopIteration, IndexError, ValueError):
        pass
    raise RuntimeError("could not find this process's cgroup v2 directory")


def _read_integer(path: Path) -> int:
    value = path.read_text(encoding="ascii").strip()
    if not value.isdecimal():
        raise RuntimeError(f"{path.name} is not a finite resource limit")
    return int(value)


def verify_limits(memory_limit_bytes: int, cpu_quota_percent: int) -> None:
    if (isinstance(cpu_quota_percent, bool) or not isinstance(cpu_quota_percent, int)
            or not 1 <= cpu_quota_percent <= MAX_CPU_QUOTA_PERCENT):
        raise RuntimeError("the requested CPU quota is outside the supported safe range")
    directory = _read_cgroup_dir()
    memory_max = _read_integer(directory / "memory.max")
    swap_max = _read_integer(directory / "memory.swap.max")
    cpu_values = (directory / "cpu.max").read_text(encoding="ascii").split()
    if len(cpu_values) != 2 or not cpu_values[0].isdecimal() or not cpu_values[1].isdecimal():
        raise RuntimeError("cpu.max is not a finite CPU quota")
    quota, period = map(int, cpu_values)
    if period <= 0 or quota <= 0 or quota * 100 != cpu_quota_percent * period:
        raise RuntimeError("the cgroup CPU quota does not match the requested ceiling")
    if memory_max <= 0 or memory_max > memory_limit_bytes:
        raise RuntimeError("the cgroup memory.max exceeds or does not match the requested ceiling")
    if swap_max != 0:
        raise RuntimeError("the cgroup swap limit is not zero")


def apply_virtual_memory_ceiling(memory_limit_bytes: int) -> None:
    """Apply RLIMIT_AS as optional defense in depth; it is not an RSS cap."""
    if resource is None or not hasattr(resource, "RLIMIT_AS"):
        return
    try:
        _soft_limit, hard_limit = resource.getrlimit(resource.RLIMIT_AS)
        ceiling = max(memory_limit_bytes, SECONDARY_ADDRESS_SPACE_LIMIT_BYTES)
        if hard_limit != resource.RLIM_INFINITY:
            ceiling = min(ceiling, hard_limit)
        resource.setrlimit(resource.RLIMIT_AS, (ceiling, ceiling))
    except (OSError, ValueError):
        # The verified cgroup MemoryMax is the effective resident-memory cap.
        pass


def main(argv: list[str]) -> int:
    try:
        separator = argv.index("--")
        memory_limit_bytes = int(argv[1])
        cpu_quota_percent = int(argv[2])
        command = argv[separator + 1 :]
        if memory_limit_bytes <= 0 or not command:
            raise ValueError
        verify_limits(memory_limit_bytes, cpu_quota_percent)
        apply_virtual_memory_ceiling(memory_limit_bytes)
    except (ValueError, RuntimeError, OSError):
        print("Media cgroup resource limits were unavailable or did not match; the child was not started.", file=sys.stderr)
        return 78

    try:
        os.execvpe(command[0], command, os.environ)
    except OSError:
        print("Could not execute the media child inside its verified resource cgroup.", file=sys.stderr)
        return 127
    return 127


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
