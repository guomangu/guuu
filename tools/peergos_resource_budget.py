"""Pure, deterministic resource-budget calculations for the Peergos runner.

This module intentionally has no environment, filesystem, Podman, or process
side effects. Runtime I/O and cgroup updates live in
``peergos_resource_controller.py``.
"""

from __future__ import annotations

from dataclasses import dataclass
import math


MIB = 1024**2
MAX_SHARE_PERCENT = 30
MIN_RUNTIME_MEMORY_BYTES = 256 * MIB
MIN_RUNTIME_CPU_CPUS = 0.01
MIN_JAVA_HEAP_BYTES = 64 * MIB
RUNTIME_MEMORY_HEADROOM_BYTES = 32 * MIB


class ResourceBudgetError(ValueError):
    """Invalid resource measurements or an unmet startup minimum."""


@dataclass(frozen=True)
class ResourceBudget:
    memory_limit_bytes: int
    memory_high_bytes: int
    cpu_limit_cpus: float
    cpu_floor_applied: bool
    java_heap_bytes: int
    java_active_processors: int


@dataclass(frozen=True)
class ResourceAssessment:
    """Candidate startup limits and whether measured resources can support them."""

    budget: ResourceBudget
    ready: bool
    ram_ready: bool
    cpu_ready: bool
    required_available_bytes: int
    shortfall_bytes: int


@dataclass(frozen=True)
class ResourceTargets:
    memory_high_bytes: int
    cpu_limit_cpus: float
    cpu_floor_applied: bool
    memory_high_below_startup_minimum: bool
    memory_high_below_current: bool


@dataclass(frozen=True)
class SwapPressure:
    severity: str
    max_rate_kib_per_second: float
    share_percent: int
    total_activity_bytes: int


def _validate_share(share_percent: int) -> None:
    if isinstance(share_percent, bool) or not isinstance(share_percent, int):
        raise ResourceBudgetError("Resource share must be an integer percentage.")
    if not 1 <= share_percent <= MAX_SHARE_PERCENT:
        raise ResourceBudgetError(f"Resource share must be between 1 and {MAX_SHARE_PERCENT} percent.")


def _validate_fraction(value: float, name: str) -> float:
    try:
        numeric = float(value)
    except (TypeError, ValueError):
        raise ResourceBudgetError(f"{name} must be a finite value between 0 and 1.") from None
    if not math.isfinite(numeric) or not 0 <= numeric <= 1:
        raise ResourceBudgetError(f"{name} must be a finite value between 0 and 1.")
    return numeric


def _positive_number(value: float, name: str) -> float:
    try:
        numeric = float(value)
    except (TypeError, ValueError):
        raise ResourceBudgetError(f"{name} must be positive.") from None
    if not math.isfinite(numeric) or numeric <= 0:
        raise ResourceBudgetError(f"{name} must be positive.")
    return numeric


def _positive_bytes(value: int, name: str, *, allow_zero: bool = False) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < (0 if allow_zero else 1):
        qualifier = "non-negative" if allow_zero else "positive"
        raise ResourceBudgetError(f"{name} must be a {qualifier} byte count.")
    return value


def _round_down_mib(value: int) -> int:
    return value // MIB * MIB


def _round_down_cpu(value: float) -> float:
    return math.floor(value * 1000) / 1000


def compute_swap_pressure_share(
    configured_share_percent: int,
    max_rate_kib_per_second: float,
    total_activity_bytes: int = 0,
) -> SwapPressure:
    """Turn observed host swap activity into an initial ``memory.high`` share.

    Swap activity is not a veto by itself. The returned tier is capped at the
    configured hard share and is used only for initial ``memory.high``. The
    hard ``memory.max`` and its startup minimum continue to use the configured
    share in ``compute_startup_budget``.
    """
    _validate_share(configured_share_percent)
    try:
        peak_rate = float(max_rate_kib_per_second)
    except (TypeError, ValueError):
        raise ResourceBudgetError("Swap pressure rate must be a finite non-negative value.") from None
    if not math.isfinite(peak_rate) or peak_rate < 0:
        raise ResourceBudgetError("Swap pressure rate must be a finite non-negative value.")
    activity = _positive_bytes(total_activity_bytes, "Swap activity", allow_zero=True)

    if peak_rate <= 64:
        severity, tier_share = "normal", 30
    elif peak_rate <= 512:
        severity, tier_share = "moderate", 28
    elif peak_rate <= 1024:
        severity, tier_share = "high", 20
    else:
        severity, tier_share = "severe", 15
    return SwapPressure(
        severity=severity,
        max_rate_kib_per_second=peak_rate,
        share_percent=min(configured_share_percent, tier_share),
        total_activity_bytes=activity,
    )


def compute_startup_assessment(
    mem_available_bytes: int,
    idle_fraction: float,
    available_cpus: float,
    configured_memory_cap_bytes: int,
    configured_cpu_cap_cpus: float,
    minimum_memory_bytes: int,
    minimum_cpu_cap_cpus: float,
    share_percent: int = 30,
    cpu_share_percent: int | None = None,
    memory_high_share_percent: int | None = None,
) -> ResourceAssessment:
    """Calculate candidate launch limits and assess the measured host envelope.

    ``memory_limit_bytes`` is the hard max from the configured share, while
    ``memory_high_bytes`` uses the optional lower swap-pressure share and is
    clamped to that hard max. Both RAM limits are rounded down to MiB. CPU uses
    ``cpu_share_percent`` (or the configured memory share) and is rounded down
    to 0.001 core. The returned candidate exists even when resources are below
    the startup minimum, so preflight can report the same limits that startup
    would attempt. CPU uses an explicit minimum survival quota and marks when
    it exceeds measured idle capacity; that floor does not imply useful service.
    """
    _validate_share(share_percent)
    cpu_share = share_percent if cpu_share_percent is None else cpu_share_percent
    _validate_share(cpu_share)
    high_share = share_percent if memory_high_share_percent is None else memory_high_share_percent
    _validate_share(high_share)
    if high_share > share_percent:
        raise ResourceBudgetError("Initial memory.high share must not exceed the hard memory.max share.")
    mem_available = _positive_bytes(mem_available_bytes, "MemAvailable")
    memory_cap = _positive_bytes(configured_memory_cap_bytes, "Configured memory cap")
    memory_min = _positive_bytes(minimum_memory_bytes, "Minimum memory")
    idle = _validate_fraction(idle_fraction, "CPU idle fraction")
    cpus_available = _positive_number(available_cpus, "Available CPUs")
    cpu_cap = _positive_number(configured_cpu_cap_cpus, "Configured CPU cap")
    cpu_min = _positive_number(minimum_cpu_cap_cpus, "Minimum CPU cap")
    if cpu_min > cpu_cap:
        raise ResourceBudgetError("Minimum CPU cap exceeds the configured hard CPU cap.")

    memory_limit = _round_down_mib(min(memory_cap, mem_available * share_percent // 100))
    memory_high = _round_down_mib(min(memory_limit, mem_available * high_share // 100))
    raw_cpu_limit = min(cpu_cap, idle * cpus_available * cpu_share / 100)
    cpu_floor_applied = raw_cpu_limit < cpu_min
    cpu_limit = max(cpu_min, _round_down_cpu(raw_cpu_limit))
    # Leave room for native allocations and page cache under both the hard
    # cap and the initial pressure threshold. This is a conservative budget,
    # not a measurement of the application's native memory requirements.
    java_heap = _round_down_mib(min(memory_limit // 2, memory_high * 3 // 4))
    active_processors = max(1, math.floor(cpu_limit))
    budget = ResourceBudget(
        memory_limit_bytes=memory_limit,
        memory_high_bytes=memory_high,
        cpu_limit_cpus=cpu_limit,
        cpu_floor_applied=cpu_floor_applied,
        java_heap_bytes=java_heap,
        java_active_processors=active_processors,
    )
    # The heap needs both hard-cap and initial-high headroom. Report the
    # effective host RAM needed for both constraints, including MiB rounding.
    required_hard_memory = max(memory_min, 128 * MIB)
    required_hard_memory = (required_hard_memory + MIB - 1) // MIB * MIB
    required_high_memory = (MIN_JAVA_HEAP_BYTES * 4 + 2) // 3
    required_high_memory = (required_high_memory + MIB - 1) // MIB * MIB
    required_available = max(
        (required_hard_memory * 100 + share_percent - 1) // share_percent,
        (required_high_memory * 100 + high_share - 1) // high_share,
    )
    shortfall = max(0, required_available - mem_available)
    ram_ready = memory_limit >= memory_min and java_heap >= MIN_JAVA_HEAP_BYTES
    cpu_ready = cpus_available >= cpu_min
    return ResourceAssessment(
        budget=budget,
        ready=ram_ready and cpu_ready,
        ram_ready=ram_ready,
        cpu_ready=cpu_ready,
        required_available_bytes=required_available,
        shortfall_bytes=shortfall,
    )


def compute_startup_budget(
    mem_available_bytes: int,
    idle_fraction: float,
    available_cpus: float,
    configured_memory_cap_bytes: int,
    configured_cpu_cap_cpus: float,
    minimum_memory_bytes: int,
    minimum_cpu_cap_cpus: float,
    share_percent: int = 30,
    cpu_share_percent: int | None = None,
    memory_high_share_percent: int | None = None,
) -> ResourceBudget:
    """Calculate startup limits, raising when the measured envelope is insufficient."""
    assessment = compute_startup_assessment(
        mem_available_bytes=mem_available_bytes,
        idle_fraction=idle_fraction,
        available_cpus=available_cpus,
        configured_memory_cap_bytes=configured_memory_cap_bytes,
        configured_cpu_cap_cpus=configured_cpu_cap_cpus,
        minimum_memory_bytes=minimum_memory_bytes,
        minimum_cpu_cap_cpus=minimum_cpu_cap_cpus,
        share_percent=share_percent,
        cpu_share_percent=cpu_share_percent,
        memory_high_share_percent=memory_high_share_percent,
    )
    if not assessment.ram_ready:
        budget = assessment.budget
        required_hard = max(minimum_memory_bytes, 128 * MIB)
        required_available_mib = assessment.required_available_bytes / MIB
        observed_mib = mem_available_bytes / MIB
        shortfall_mib = max(0.0, required_available_mib - observed_mib)
        raise ResourceBudgetError(
            f"Peergos RAM startup blocked: effective available RAM is {observed_mib:.1f} MiB, "
            f"required {required_available_mib:.1f} MiB, shortfall {shortfall_mib:.1f} MiB "
            f"(candidate hard memory.max {budget.memory_limit_bytes // MIB} MiB; "
            f"minimum hard memory {required_hard // MIB} MiB). Wait for more host/cgroup RAM headroom."
        )
    if not assessment.cpu_ready:
        raise ResourceBudgetError(
            f"Parent cgroup CPU capacity is {available_cpus:.3f} cores, below the required "
            f"PEERGOS_RESOURCE_CPU_MIN of {minimum_cpu_cap_cpus:.3f} cores."
        )
    return assessment.budget


def compute_runtime_targets(
    mem_available_bytes: int,
    memory_current_bytes: int,
    idle_fraction: float,
    effective_cpus: float,
    memory_hard_limit_bytes: int,
    cpu_hard_limit_cpus: float,
    share_percent: int = 30,
    minimum_runtime_cpu_cpus: float = MIN_RUNTIME_CPU_CPUS,
    minimum_runtime_memory_bytes: int = MIN_RUNTIME_MEMORY_BYTES,
) -> ResourceTargets:
    """Return runtime ``memory.high`` and CPU targets from current pressure.

    The available-memory share sets the usual pressure threshold. When it
    falls below the container's existing usage, preserve that usage and allow
    up to 32 MiB of additional headroom from the same share. This avoids
    repeatedly reclaiming the running JVM's working set. The fixed
    ``memory.max`` remains an absolute cap. CPU uses an explicit 0.01-core survival
    floor; when that exceeds the 30% idle target, the caller must report that
    the target could not be met and useful service is not guaranteed.
    """
    _validate_share(share_percent)
    available = _positive_bytes(mem_available_bytes, "MemAvailable", allow_zero=True)
    current = _positive_bytes(memory_current_bytes, "Current cgroup memory", allow_zero=True)
    memory_hard = _positive_bytes(memory_hard_limit_bytes, "Hard memory cap")
    idle = _validate_fraction(idle_fraction, "CPU idle fraction")
    cpus = _positive_number(effective_cpus, "Effective CPUs")
    cpu_hard = _positive_number(cpu_hard_limit_cpus, "Hard CPU cap")
    memory_minimum = _positive_bytes(minimum_runtime_memory_bytes, "Runtime startup minimum")
    cpu_floor = _positive_number(minimum_runtime_cpu_cpus, "Runtime CPU floor")
    if memory_minimum > memory_hard:
        raise ResourceBudgetError("Runtime startup minimum exceeds the hard memory cap.")
    if cpu_floor > cpu_hard:
        raise ResourceBudgetError("Runtime CPU floor exceeds the hard CPU cap.")
    if current > memory_hard:
        raise ResourceBudgetError("Current Peergos memory exceeds its verified hard cap.")

    available_share = available * share_percent // 100
    working_set_headroom = min(RUNTIME_MEMORY_HEADROOM_BYTES, available_share)
    memory_high = min(memory_hard, max(available_share, current + working_set_headroom))
    memory_high_below_startup_minimum = memory_high < memory_minimum
    memory_high = min(memory_high, memory_hard)
    memory_high_below_current = memory_high < current

    raw_cpu = min(cpu_hard, idle * cpus * share_percent / 100)
    cpu_floor_applied = raw_cpu < cpu_floor
    cpu_limit = max(cpu_floor, _round_down_cpu(raw_cpu))
    cpu_limit = min(cpu_limit, cpu_hard)
    return ResourceTargets(
        memory_high_bytes=memory_high,
        cpu_limit_cpus=cpu_limit,
        cpu_floor_applied=cpu_floor_applied,
        memory_high_below_startup_minimum=memory_high_below_startup_minimum,
        memory_high_below_current=memory_high_below_current,
    )
