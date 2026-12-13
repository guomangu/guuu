"""Synthetic regression coverage for media resource caps and safe packaging."""

from __future__ import annotations

import importlib.util
import json
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from test_ingest_media import ingest_media


PROJECT_ROOT = Path(__file__).resolve().parents[2]
BUILDER_PATH = PROJECT_ROOT / "tools" / "build_public_media_config.py"
BUILDER_SPEC = importlib.util.spec_from_file_location("build_public_media_config", BUILDER_PATH)
if BUILDER_SPEC is None or BUILDER_SPEC.loader is None:
    raise RuntimeError(f"Could not load media config builder at {BUILDER_PATH}")
media_config = importlib.util.module_from_spec(BUILDER_SPEC)
BUILDER_SPEC.loader.exec_module(media_config)

LIMITED_PROCESS_PATH = PROJECT_ROOT / "tools" / "run_limited_media_process.py"
LIMITED_PROCESS_SPEC = importlib.util.spec_from_file_location("run_limited_media_process", LIMITED_PROCESS_PATH)
if LIMITED_PROCESS_SPEC is None or LIMITED_PROCESS_SPEC.loader is None:
    raise RuntimeError(f"Could not load cgroup verifier at {LIMITED_PROCESS_PATH}")
limited_process = importlib.util.module_from_spec(LIMITED_PROCESS_SPEC)
LIMITED_PROCESS_SPEC.loader.exec_module(limited_process)


def has_systemd_user_manager() -> bool:
    if not sys.platform.startswith("linux") or not shutil.which("systemd-run") or not shutil.which("systemctl"):
        return False
    if not Path("/sys/fs/cgroup/cgroup.controllers").is_file():
        return False
    try:
        result = subprocess.run(
            [shutil.which("systemctl") or "systemctl", "--user", "show-environment"],
            check=False, capture_output=True, text=True, timeout=2, shell=False,
        )
    except (OSError, subprocess.SubprocessError):
        return False
    return result.returncode == 0


def default_ingest_limits() -> dict[str, int]:
    return {key: spec[0] for key, spec in ingest_media.MEDIA_LIMIT_SPECS.items()}


def require_systemd_user_manager(test_case: unittest.TestCase) -> None:
    """Skip only a real systemd integration test when its host prerequisites are absent."""
    if not has_systemd_user_manager():
        test_case.skipTest("requires Linux systemd user cgroups")


class ModuleImportIsolationTests(unittest.TestCase):
    def test_import_does_not_probe_systemd_or_start_process(self):
        script = r"""
import pathlib
import shutil
import subprocess
import sys

process_invocations = []
cgroup_probes = []
sys.platform = "linux"
original_which = shutil.which
def fake_which(command, *args, **kwargs):
    if command in {"systemd-run", "systemctl"}:
        return f"/mock/{command}"
    return original_which(command, *args, **kwargs)
shutil.which = fake_which
def reject_process(*args, **kwargs):
    process_invocations.append(args[0] if args else None)
    raise AssertionError("system process invocation during module import")
subprocess.run = reject_process
subprocess.Popen = reject_process

original_is_file = pathlib.Path.is_file
def reject_cgroup_probe(path):
    if str(path) == "/sys/fs/cgroup/cgroup.controllers":
        cgroup_probes.append(str(path))
        return True
    return original_is_file(path)
pathlib.Path.is_file = reject_cgroup_probe

import test_media_resource_caps
print(f"IMPORT_OK_WITHOUT_SYSTEM_PROBE process_invocations={len(process_invocations)} cgroup_probes={len(cgroup_probes)}")
"""
        completed = subprocess.run(
            [sys.executable, "-B", "-c", script],
            cwd=PROJECT_ROOT / "tests" / "phase5",
            check=False,
            capture_output=True,
            text=True,
            timeout=10,
        )
        self.assertEqual(0, completed.returncode, completed.stderr)
        self.assertEqual(
            "IMPORT_OK_WITHOUT_SYSTEM_PROBE process_invocations=0 cgroup_probes=0\n",
            completed.stdout,
        )


class CgroupLimitTests(unittest.TestCase):
    def test_child_verifier_accepts_only_exact_percentage_cpu_caps(self):
        cases = (
            (30, 1610612736, 0, "30000 100000", True),
            (25, 1610612736, 0, "25000 100000", True),
            (1, 1610612736, 0, "1000 100000", True),
            (31, 1610612736, 0, "31000 100000", False),
            (30, 1610612737, 0, "30000 100000", False),
            (30, 1610612736, 1, "30000 100000", False),
            (30, 1610612736, 0, "29999 100000", False),
            (30, 1610612736, 0, "100000 100000", False),
            (30, 1610612736, 0, "max 100000", False),
            (30, "max", 0, "30000 100000", False),
        )
        for cpu_quota_percent, memory_max, swap_max, cpu_max, expected in cases:
            with self.subTest(cpu_quota_percent=cpu_quota_percent, memory_max=memory_max, swap_max=swap_max, cpu_max=cpu_max), tempfile.TemporaryDirectory() as temporary:
                cgroup = Path(temporary)
                (cgroup / "memory.max").write_text(f"{memory_max}\n", encoding="ascii")
                (cgroup / "memory.swap.max").write_text(f"{swap_max}\n", encoding="ascii")
                (cgroup / "cpu.max").write_text(f"{cpu_max}\n", encoding="ascii")
                with mock.patch.object(limited_process, "_read_cgroup_dir", return_value=cgroup):
                    if expected:
                        limited_process.verify_limits(1610612736, cpu_quota_percent)
                    else:
                        with self.assertRaises(RuntimeError):
                            limited_process.verify_limits(1610612736, cpu_quota_percent)


class AdaptiveCpuBudgetMathTests(unittest.TestCase):
    def test_proc_stat_parser_and_idle_fraction_use_only_the_affinity_mask(self):
        previous = ingest_media.parse_proc_stat_counters(
            "cpu 9000 0 0 1000 0 0 0 0\n"
            "cpu0 100 0 0 900 0 0 0 0\n"
            "cpu1 100 0 0 0 0 0 0 0\n"
            "cpu2 100 0 0 900 0 0 0 0\n",
            {0, 1},
        )
        current = ingest_media.parse_proc_stat_counters(
            "cpu 10000 0 0 2000 0 0 0 0\n"
            "cpu0 200 0 0 1000 0 0 0 0\n"
            "cpu1 200 0 0 0 0 0 0 0\n"
            "cpu2 200 0 0 1000 0 0 0 0\n",
            {0, 1},
        )

        self.assertEqual({0: (1000, 900), 1: (100, 0)}, previous)
        self.assertEqual({0: (1200, 1000), 1: (200, 0)}, current)
        self.assertAlmostEqual(100 / 300, ingest_media.cpu_idle_fraction(previous, current))
        self.assertEqual(20, ingest_media.compute_cpu_quota_percent(
            ingest_media.cpu_idle_fraction(previous, current), available_cpus=2,
        ))

        # Pinning to busy cpu1 must ignore the completely idle cpu2 and host aggregate.
        busy_previous = ingest_media.parse_proc_stat_counters(
            "cpu 1000 0 0 9000 0 0 0 0\n"
            "cpu1 100 0 0 0 0 0 0 0\n"
            "cpu2 100 0 0 900 0 0 0 0\n",
            {1},
        )
        busy_current = ingest_media.parse_proc_stat_counters(
            "cpu 1000 0 0 10000 0 0 0 0\n"
            "cpu1 200 0 0 0 0 0 0 0\n"
            "cpu2 200 0 0 1000 0 0 0 0\n",
            {1},
        )
        busy_idle = ingest_media.cpu_idle_fraction(busy_previous, busy_current)
        self.assertEqual(0.0, busy_idle)
        self.assertEqual(0, ingest_media.compute_cpu_quota_percent(busy_idle, available_cpus=1))

    def test_affinity_parser_fails_closed_for_missing_or_changed_cpu_counters(self):
        with self.assertRaisesRegex(ValueError, "missing one or more CPUs"):
            ingest_media.parse_proc_stat_counters("cpu0 10 0 0 5 0 0 0 0\n", {0, 2})
        with self.assertRaisesRegex(ValueError, "same affinity mask"):
            ingest_media.cpu_idle_fraction({0: (10, 5), 1: (10, 5)}, {1: (20, 10), 2: (20, 10)})

    def test_available_cpu_ids_are_required_and_match_the_sampled_affinity(self):
        with mock.patch.object(ingest_media.os, "sched_getaffinity", return_value={1, 3}):
            self.assertEqual(frozenset({1, 3}), ingest_media.available_cpu_ids())
            self.assertEqual(2, ingest_media.available_cpu_count())
        with (
            mock.patch.object(ingest_media.os, "sched_getaffinity", side_effect=OSError("synthetic")),
            mock.patch.object(ingest_media.os, "cpu_count", return_value=8),
        ):
            with self.assertRaisesRegex(ingest_media.IngestError, "affinity"):
                ingest_media.available_cpu_ids()
            with self.assertRaises(ingest_media.IngestError):
                ingest_media.available_cpu_count()

    def test_cpu_count_and_adaptive_quota_curve_are_bounded(self):
        cases = (
            (0.0, 4, 30, 0),
            (0.1, 4, 30, 12),
            (0.25, 4, 30, 30),
            (1.0, 8, 25, 25),
            (0.333, 3, 30, 29),
        )
        for idle_fraction, cpu_count, hard_cap, expected in cases:
            with self.subTest(idle_fraction=idle_fraction, cpu_count=cpu_count, hard_cap=hard_cap):
                self.assertEqual(
                    expected,
                    ingest_media.compute_cpu_quota_percent(idle_fraction, cpu_count, hard_cap_percent=hard_cap),
                )

    def test_quota_sample_cadence_enforces_five_second_minimum(self):
        self.assertFalse(ingest_media.cpu_quota_sample_due(14.999, 10.0, interval_seconds=5))
        self.assertTrue(ingest_media.cpu_quota_sample_due(15.0, 10.0, interval_seconds=5))
        self.assertFalse(ingest_media.cpu_quota_sample_due(20.0, 15.0, interval_seconds=5.1))

    def test_initial_zero_budget_waits_in_five_second_samples_until_positive_capacity(self):
        stats = iter((
            {0: (100, 90), 1: (100, 0)},
            {0: (110, 90), 1: (110, 0)},
            {0: (120, 100), 1: (120, 0)},
        ))
        sleeps = []
        monotonic = [0.0]

        def fake_sleep(seconds):
            sleeps.append(seconds)
            monotonic[0] += seconds

        with mock.patch.object(ingest_media.time, "monotonic", side_effect=lambda: monotonic[0]):
            quota, latest = ingest_media.wait_for_initial_cpu_budget(
                30,
                cpu_stat_reader=lambda: next(stats),
                available_cpu_count_provider=lambda: 2,
                sleeper=fake_sleep,
                sample_interval_seconds=5,
                timeout_seconds=30,
                headroom_check=lambda: None,
            )

        self.assertEqual(30, quota)
        self.assertEqual({0: (120, 100), 1: (120, 0)}, latest)
        self.assertEqual([5, 5], sleeps)

    def test_initial_zero_budget_timeout_fails_without_ever_authorizing_media(self):
        reads = []
        sleeps = []
        monotonic = [0.0]
        zero_samples = iter((
            {0: (100, 90), 1: (100, 0)},
            {0: (110, 90), 1: (110, 0)},
            {0: (120, 90), 1: (120, 0)},
        ))

        def fixed_zero_capacity():
            reads.append(None)
            return next(zero_samples)

        def fake_sleep(seconds):
            sleeps.append(seconds)
            monotonic[0] += seconds

        with mock.patch.object(ingest_media.time, "monotonic", side_effect=lambda: monotonic[0]):
            with self.assertRaises(ingest_media.IngestError):
                ingest_media.wait_for_initial_cpu_budget(
                    30,
                    cpu_stat_reader=fixed_zero_capacity,
                    available_cpu_count_provider=lambda: 2,
                    sleeper=fake_sleep,
                    sample_interval_seconds=5,
                    timeout_seconds=10,
                    headroom_check=lambda: None,
                )

        self.assertEqual([5, 5], sleeps)
        self.assertGreaterEqual(len(reads), 2)
        self.assertLessEqual(len(reads), 3)

    def test_run_program_does_not_create_scope_or_process_when_initial_budget_wait_fails(self):
        def refuse_initial_budget(*_args, **_kwargs):
            raise ingest_media.IngestError("synthetic zero CPU budget timeout")

        with (
            mock.patch.object(ingest_media, "_systemd_media_command") as make_scope,
            mock.patch.object(ingest_media, "_media_process_lock", return_value=987654) as acquire_lock,
            mock.patch.object(ingest_media.fcntl, "flock") as unlock_fake_fd,
            mock.patch.object(ingest_media.os, "close") as close_lock,
            mock.patch.object(ingest_media.subprocess, "Popen") as popen,
        ):
            with self.assertRaisesRegex(ingest_media.IngestError, "zero CPU budget"):
                ingest_media.run_program(
                    ["/mock/ffmpeg"],
                    timeout=30,
                    memory_limit_bytes=256 * 1024**2,
                    cpu_quota_percent=30,
                    host_min_available_bytes=512 * 1024**2,
                    _headroom_checker=lambda *_args, **_kwargs: None,
                    _initial_budget_waiter=refuse_initial_budget,
                    _process_factory=lambda *_args, **_kwargs: self.fail("media child must not start"),
                )

        make_scope.assert_not_called()
        acquire_lock.assert_called_once_with()
        unlock_fake_fd.assert_called_once_with(987654, ingest_media.fcntl.LOCK_UN)
        close_lock.assert_called_once_with(987654)
        popen.assert_not_called()

    def test_run_program_interrupt_during_unbounded_initial_budget_wait_releases_lock_without_starting_child(self):
        def interrupt_initial_wait(*_args, **kwargs):
            self.assertIsNone(kwargs.get("timeout_seconds"))
            raise KeyboardInterrupt

        with (
            mock.patch.object(ingest_media, "_systemd_media_command") as make_scope,
            mock.patch.object(ingest_media, "_media_process_lock", return_value=987654) as acquire_lock,
            mock.patch.object(ingest_media.fcntl, "flock") as unlock_fake_fd,
            mock.patch.object(ingest_media.os, "close") as close_lock,
            mock.patch.object(ingest_media.subprocess, "Popen") as popen,
        ):
            with self.assertRaises(KeyboardInterrupt):
                ingest_media.run_program(
                    ["/mock/ffmpeg"],
                    timeout=None,
                    memory_limit_bytes=256 * 1024**2,
                    cpu_quota_percent=30,
                    host_min_available_bytes=512 * 1024**2,
                    _headroom_checker=lambda *_args, **_kwargs: None,
                    _initial_budget_waiter=interrupt_initial_wait,
                )

        make_scope.assert_not_called()
        acquire_lock.assert_called_once_with()
        unlock_fake_fd.assert_called_once_with(987654, ingest_media.fcntl.LOCK_UN)
        close_lock.assert_called_once_with(987654)
        popen.assert_not_called()

    def test_run_program_interrupt_in_active_scope_confirms_stop_before_unlocking_lock(self):
        events = []

        class FakePipe:
            def read(self, _limit):
                return b""

            def close(self):
                return None

        class FakeProcess:
            def __init__(self):
                self.stdout = FakePipe()
                self.stderr = FakePipe()
                self.returncode = None
                self.terminated = False
                self.wait_count = 0
                self.waited = False

            def wait(self, timeout=None):
                self.wait_count += 1
                events.append(("wait", timeout))
                if self.wait_count == 1:
                    raise KeyboardInterrupt
                self.waited = True
                self.returncode = -9
                events.append(("reaped", self.returncode))
                return self.returncode

            def kill(self):
                events.append(("process_kill",))
                self.terminated = True
                self.returncode = -9

        process = FakeProcess()

        def confirm_scope_stopped(unit):
            events.append(("scope_kill", unit))
            process.terminated = True
            process.returncode = -9
            events.append(("scope_stop", unit))
            events.append(("scope_is_active", unit, "inactive"))

        def unlock(fd, operation):
            self.assertTrue(process.terminated, "the mock scope must be stopped before lock release")
            self.assertIn(("scope_is_active", "synthetic.scope", "inactive"), events)
            self.assertTrue(process.waited, "the launcher must be reaped before lock release")
            events.append(("unlock", fd, operation))

        with (
            mock.patch.object(ingest_media, "_systemd_media_command", return_value=(["/mock/systemd-run"], "synthetic.scope")),
            mock.patch.object(ingest_media, "_media_process_lock", return_value=987654),
            mock.patch.object(ingest_media.fcntl, "flock", side_effect=unlock),
            mock.patch.object(ingest_media.os, "close", side_effect=lambda fd: events.append(("close", fd))),
            mock.patch.object(ingest_media, "_stop_systemd_scope", side_effect=confirm_scope_stopped),
        ):
            with self.assertRaises(KeyboardInterrupt):
                ingest_media.run_program(
                    ["/mock/ffmpeg"],
                    timeout=None,
                    memory_limit_bytes=256 * 1024**2,
                    cpu_quota_percent=30,
                    host_min_available_bytes=512 * 1024**2,
                    _headroom_checker=lambda *_args, **_kwargs: None,
                    _initial_budget_waiter=lambda *_args, **_kwargs: (30, {0: (1, 1)}),
                    _process_factory=lambda *_args, **_kwargs: process,
                )

        self.assertIn(("scope_kill", "synthetic.scope"), events)
        self.assertIn(("scope_stop", "synthetic.scope"), events)
        self.assertLess(
            events.index(("scope_is_active", "synthetic.scope", "inactive")),
            events.index(("unlock", 987654, ingest_media.fcntl.LOCK_UN)),
        )
        self.assertEqual(-9, process.returncode)
        self.assertEqual(2, process.wait_count)
        self.assertLess(events.index(("reaped", -9)), events.index(("unlock", 987654, ingest_media.fcntl.LOCK_UN)))
        self.assertEqual(("close", 987654), events[-1])

    def test_run_program_finishes_scope_confirmation_if_second_interrupt_hits_is_active(self):
        events = []
        is_active_calls = 0

        class FakePipe:
            def read(self, _limit):
                return b""

            def close(self):
                return None

        class FakeProcess:
            def __init__(self):
                self.stdout = FakePipe()
                self.stderr = FakePipe()
                self.returncode = None
                self.terminated = False
                self.wait_count = 0
                self.waited = False

            def wait(self, timeout=None):
                self.wait_count += 1
                events.append(("wait", self.wait_count, timeout))
                if self.wait_count == 1:
                    raise KeyboardInterrupt
                self.waited = True
                self.returncode = -9
                events.append(("reaped", self.returncode))
                return self.returncode

            def kill(self):
                self.terminated = True
                self.returncode = -9

        process = FakeProcess()

        def fake_systemctl(argv, **_kwargs):
            nonlocal is_active_calls
            action = argv[2]
            events.append((action, "start"))
            if action == "kill":
                process.terminated = True
                process.returncode = -9
                return subprocess.CompletedProcess(argv, 0, stdout="", stderr="")
            if action == "stop":
                return subprocess.CompletedProcess(argv, 0, stdout="", stderr="")
            if action == "is-active":
                is_active_calls += 1
                if is_active_calls == 1:
                    # Models a second Ctrl-C while cancellation is confirming
                    # that systemd has stopped the scope.
                    raise KeyboardInterrupt
                events.append(("scope_confirmed_inactive", "synthetic.scope"))
                return subprocess.CompletedProcess(argv, 3, stdout="inactive\n", stderr="")
            raise AssertionError(f"unexpected synthetic systemctl operation: {action}")

        def unlock(fd, operation):
            self.assertTrue(process.terminated, "scope kill must complete before unlocking")
            self.assertIn(("scope_confirmed_inactive", "synthetic.scope"), events)
            self.assertTrue(process.waited, "the launcher must be reaped before unlocking")
            events.append(("unlock", fd, operation))

        with (
            mock.patch.object(ingest_media, "_systemd_media_command", return_value=(["/mock/systemd-run"], "synthetic.scope")),
            mock.patch.object(ingest_media, "_media_process_lock", return_value=987654),
            mock.patch.object(ingest_media.fcntl, "flock", side_effect=unlock),
            mock.patch.object(ingest_media.os, "close", side_effect=lambda fd: events.append(("close", fd))),
            mock.patch.object(ingest_media.shutil, "which", return_value="/mock/systemctl"),
            mock.patch.object(ingest_media.subprocess, "run", side_effect=fake_systemctl),
        ):
            with self.assertRaises(KeyboardInterrupt):
                ingest_media.run_program(
                    ["/mock/ffmpeg"],
                    timeout=None,
                    memory_limit_bytes=256 * 1024**2,
                    cpu_quota_percent=30,
                    host_min_available_bytes=512 * 1024**2,
                    _headroom_checker=lambda *_args, **_kwargs: None,
                    _initial_budget_waiter=lambda *_args, **_kwargs: (30, {0: (1, 1)}),
                    _process_factory=lambda *_args, **_kwargs: process,
                )

        self.assertEqual(2, is_active_calls, "cleanup should retry the interrupted status confirmation")
        self.assertLess(
            events.index(("scope_confirmed_inactive", "synthetic.scope")),
            events.index(("unlock", 987654, ingest_media.fcntl.LOCK_UN)),
        )
        self.assertLess(
            events.index(("reaped", -9)),
            events.index(("unlock", 987654, ingest_media.fcntl.LOCK_UN)),
        )
        self.assertEqual(2, process.wait_count)
        self.assertEqual(("close", 987654), events[-1])

    def test_run_program_applies_only_synthetic_cpu_samples_spaced_by_five_seconds(self):
        monotonic = [0.0]
        cpu_samples = iter((
            {0: (2000, 1000), 1: (2000, 1000)},
            {0: (3000, 1000), 1: (3000, 1000)},
            {0: (4000, 2000), 1: (4000, 2000)},
        ))
        transitions = []

        class FakePipe:
            def read(self, _limit):
                return b""

            def close(self):
                return None

        class FakeProcess:
            def __init__(self):
                self.stdout = FakePipe()
                self.stderr = FakePipe()
                self.returncode = None

            def wait(self, timeout=None):
                monotonic[0] += timeout or 0
                if monotonic[0] >= 16:
                    self.returncode = 0
                    return 0
                raise ingest_media.subprocess.TimeoutExpired("synthetic-media-child", timeout)

            def kill(self):
                self.returncode = -9

        def fake_budget_applier(unit, memory_bytes, desired, applied, frozen):
            transitions.append((monotonic[0], unit, memory_bytes, desired, applied, frozen))
            return (1, True) if desired == 0 else (desired, False)

        with (
            mock.patch.object(ingest_media, "_systemd_media_command", return_value=(["/mock/systemd-run"], "synthetic.scope")),
            mock.patch.object(ingest_media, "_media_process_lock", return_value=987654),
            mock.patch.object(ingest_media.fcntl, "flock"),
            mock.patch.object(ingest_media.os, "close"),
            mock.patch.object(ingest_media, "_confirm_systemd_scope_inactive"),
        ):
            completed = ingest_media.run_program(
                ["/mock/ffmpeg"],
                timeout=20,
                memory_limit_bytes=256 * 1024**2,
                cpu_quota_percent=30,
                host_min_available_bytes=512 * 1024**2,
                _cpu_stat_reader=lambda: next(cpu_samples),
                _available_cpu_count_provider=lambda: 2,
                _budget_applier=fake_budget_applier,
                _process_factory=lambda *_args, **_kwargs: FakeProcess(),
                _clock=lambda: monotonic[0],
                _sleeper=lambda _seconds: None,
                _headroom_checker=lambda: None,
                _initial_budget_waiter=lambda *_args, **_kwargs: (30, {0: (1000, 900), 1: (1000, 900)}),
            )

        self.assertEqual(0, completed.returncode)
        self.assertEqual([5, 10, 15], [transition[0] for transition in transitions])
        self.assertEqual([6, 0, 30], [transition[3] for transition in transitions])
        self.assertEqual([30, 6, 1], [transition[4] for transition in transitions])
        self.assertEqual([False, False, True], [transition[5] for transition in transitions])

    def test_fake_quota_transitions_reduce_freeze_recover_and_cap_at_thirty(self):
        events = []

        def quota_setter(unit, percent):
            events.append(("quota", unit, percent))

        def freezer(unit, frozen):
            events.append(("freeze" if frozen else "thaw", unit))

        def limits_verifier(unit, memory_limit_bytes, percent):
            events.append(("verify_limits", unit, memory_limit_bytes, percent))

        def state_verifier(unit, expected_frozen):
            events.append(("verify_state", unit, expected_frozen))

        applied, frozen = 30, False
        for idle_fraction, desired_quota, expected_applied, expected_frozen in (
            (0.1, 12, 12, False),
            (0.0, 0, 1, True),
            (0.8, 30, 30, False),
        ):
            desired = ingest_media.compute_cpu_quota_percent(idle_fraction, 4)
            self.assertEqual(desired_quota, desired)
            applied, frozen = ingest_media.apply_adaptive_cpu_budget(
                "synthetic.scope",
                256 * 1024**2,
                desired,
                applied,
                frozen,
                quota_setter=quota_setter,
                freezer=freezer,
                limits_verifier=limits_verifier,
                state_verifier=state_verifier,
            )
            self.assertEqual((expected_applied, expected_frozen), (applied, frozen))

        self.assertEqual([12, 1, 30], [event[2] for event in events if event[0] == "quota"])
        self.assertEqual([("freeze", "synthetic.scope"), ("thaw", "synthetic.scope")], [
            event for event in events if event[0] in {"freeze", "thaw"}
        ])
        self.assertTrue(all(event[0] != "quota" or event[2] <= 30 for event in events))
        self.assertTrue(any(event == ("verify_state", "synthetic.scope", True) for event in events))
        self.assertTrue(any(event == ("verify_state", "synthetic.scope", False) for event in events))
        self.assertIn(("verify_limits", "synthetic.scope", 256 * 1024**2, 1), events)

    def test_initial_clip_budget_wait_has_no_deadline_and_keeps_checking_headroom(self):
        samples = iter((
            {0: (100, 90)},
            {0: (110, 90)},
            {0: (120, 90)},
            {0: (130, 100)},
        ))
        sleeps = []
        headroom_checks = []

        budget, latest = ingest_media.wait_for_initial_cpu_budget(
            30,
            cpu_stat_reader=lambda: next(samples),
            available_cpu_count_provider=lambda: 1,
            sleeper=sleeps.append,
            sample_interval_seconds=5,
            timeout_seconds=None,
            headroom_check=lambda: headroom_checks.append("checked"),
        )

        self.assertEqual(30, budget)
        self.assertEqual({0: (130, 100)}, latest)
        self.assertEqual([5, 5, 5], sleeps)
        self.assertEqual(3, len(headroom_checks), "host memory reserve must be checked while waiting and at resume")

    def test_run_program_timeout_none_keeps_mocked_supervision_until_process_exits(self):
        monotonic = [0.0]
        cpu_samples = iter((
            {0: (110, 90)},
            {0: (120, 100)},
            {0: (130, 100)},
        ))
        requested_quotas = []
        headroom_checks = []
        initial_wait_options = {}

        class FakePipe:
            def read(self, _limit):
                return b""

            def close(self):
                return None

        class FakeProcess:
            def __init__(self):
                self.stdout = FakePipe()
                self.stderr = FakePipe()
                self.returncode = None
                self.wait_count = 0

            def wait(self, timeout=None):
                self.wait_count += 1
                monotonic[0] += timeout or 0
                if monotonic[0] < 3 * ingest_media.CPU_BUDGET_SAMPLE_INTERVAL_SECONDS + 1:
                    raise ingest_media.subprocess.TimeoutExpired("synthetic-clip-child", timeout)
                self.returncode = 0
                return 0

            def kill(self):
                self.returncode = -9

        process = FakeProcess()

        def fake_initial_budget(*_args, **kwargs):
            initial_wait_options.update(kwargs)
            return 30, {0: (100, 90)}

        def fake_budget_applier(_unit, _memory, desired, _applied, _frozen):
            requested_quotas.append(desired)
            return (1, True) if desired == 0 else (desired, False)

        with (
            mock.patch.object(ingest_media, "_systemd_media_command", return_value=(["/mock/systemd-run"], "clip.scope")),
            mock.patch.object(ingest_media, "_media_process_lock", return_value=987654),
            mock.patch.object(ingest_media.fcntl, "flock"),
            mock.patch.object(ingest_media.os, "close"),
            mock.patch.object(ingest_media, "_confirm_systemd_scope_inactive"),
        ):
            completed = ingest_media.run_program(
                ["/mock/ffmpeg"],
                timeout=None,
                memory_limit_bytes=256 * 1024**2,
                cpu_quota_percent=30,
                host_min_available_bytes=512 * 1024**2,
                _cpu_stat_reader=lambda: next(cpu_samples),
                _available_cpu_count_provider=lambda: 1,
                _budget_applier=fake_budget_applier,
                _process_factory=lambda *_args, **_kwargs: process,
                _clock=lambda: monotonic[0],
                _headroom_checker=lambda: headroom_checks.append("checked"),
                _initial_budget_waiter=fake_initial_budget,
            )

        self.assertEqual(0, completed.returncode)
        self.assertIsNone(initial_wait_options.get("timeout_seconds"), "zero initial budget must have no wall deadline")
        self.assertEqual([0, 30, 0], requested_quotas)
        self.assertEqual(16, process.wait_count)
        self.assertEqual(16, len(headroom_checks), "memory reserve is checked on every timeout poll plus startup")

class NativeClipCommandTests(unittest.TestCase):
    def _parse_clip(self, source: Path, destination: Path, operation: str, *extra: str):
        return ingest_media.build_parser().parse_args([
            "clip", "--input", str(source), "--output", str(destination),
            "--operation", operation, *extra,
        ])

    def test_clip_operations_use_capped_native_args_and_preserve_the_source(self):
        cases = (
            ("cut-mp4", "cut.mp4", ("--start", "1.25", "--end", "3.5")),
            ("remux-mp4", "remux.mp4", ()),
            ("audio-mp3", "audio.mp3", ()),
            ("audio-aac", "audio.m4a", ()),
        )
        source_bytes = b"synthetic media bytes"
        limits = default_ingest_limits()
        limits["MEDIA_MAX_OUTPUT_BYTES"] = 4096

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "input.mkv"
            source.write_bytes(source_bytes)
            for operation, name, extra in cases:
                destination = root / name
                args = self._parse_clip(source, destination, operation, *extra)
                calls = []

                def fake_run(argv, **kwargs):
                    calls.append((argv, kwargs))
                    Path(argv[-1]).write_bytes(b"bounded synthetic output")
                    return subprocess.CompletedProcess(argv, 0, stdout="", stderr="")

                with (
                    mock.patch.object(ingest_media, "run_program", side_effect=fake_run),
                    mock.patch.object(ingest_media, "load_media_limits", side_effect=AssertionError("test must not read .env")),
                    mock.patch("builtins.print"),
                ):
                    ingest_media.clip_command(args, limits=limits, ffmpeg="/mock/ffmpeg")

                self.assertEqual(1, len(calls))
                argv, kwargs = calls[0]
                self.assertEqual("/mock/ffmpeg", argv[0])
                self.assertIsNone(kwargs["timeout"], "native Clip intentionally has no wall-clock deadline")
                self.assertEqual(limits["MEDIA_FFMPEG_MEMORY_LIMIT_BYTES"], kwargs["memory_limit_bytes"])
                self.assertEqual(limits["MEDIA_FFMPEG_CPU_QUOTA_PERCENT"], kwargs["cpu_quota_percent"])
                self.assertEqual(limits["MEDIA_FFMPEG_HOST_MIN_AVAILABLE_BYTES"], kwargs["host_min_available_bytes"])
                self.assertEqual(["-fs", str(limits["MEDIA_MAX_OUTPUT_BYTES"]), argv[-1]], argv[-3:])
                self.assertEqual("1", argv[argv.index("-threads:v") + 1])
                self.assertEqual("1", argv[argv.index("-threads:a") + 1])
                if operation == "cut-mp4":
                    self.assertEqual("1.25", argv[argv.index("-ss") + 1])
                    self.assertEqual("2.25", argv[argv.index("-t") + 1])
                    self.assertIn("-c", argv)
                    self.assertEqual("copy", argv[argv.index("-c") + 1])
                elif operation == "remux-mp4":
                    self.assertIn("-c", argv)
                    self.assertEqual("copy", argv[argv.index("-c") + 1])
                    self.assertNotIn("-ss", argv)
                elif operation == "audio-mp3":
                    self.assertEqual("libmp3lame", argv[argv.index("-c:a") + 1])
                else:
                    self.assertEqual("aac", argv[argv.index("-c:a") + 1])
                self.assertEqual(source_bytes, source.read_bytes())
                self.assertEqual(b"bounded synthetic output", destination.read_bytes())

    def test_clip_rejects_bad_time_suffix_overwrite_and_oversized_input_before_ffmpeg(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "input.mkv"
            source.write_bytes(b"12345")
            limits = default_ingest_limits()
            invalid_cases = (
                ("out.mp4", "cut-mp4", ("--start", "-1"), "non-negative"),
                ("out.mp4", "cut-mp4", ("--start", "2", "--end", "2"), "greater than start"),
                ("out.mp3", "cut-mp4", (), "requires an output ending"),
                ("out.mkv", "remux-mp4", (), "requires an output ending"),
                ("out.mp4", "remux-mp4", ("--start", "1"), "only with cut-mp4"),
            )
            for output_name, operation, extra, message in invalid_cases:
                args = self._parse_clip(source, root / output_name, operation, *extra)
                with mock.patch.object(ingest_media, "run_program") as run, mock.patch("builtins.print"):
                    with self.assertRaisesRegex(ingest_media.IngestError, message):
                        ingest_media.clip_command(args, limits=limits, ffmpeg="/mock/ffmpeg")
                run.assert_not_called()

            existing = root / "existing.mp4"
            existing.write_bytes(b"do not replace")
            args = self._parse_clip(source, existing, "remux-mp4")
            with mock.patch.object(ingest_media, "run_program") as run, mock.patch("builtins.print"):
                with self.assertRaisesRegex(ingest_media.IngestError, "Refusing to overwrite"):
                    ingest_media.clip_command(args, limits=limits, ffmpeg="/mock/ffmpeg")
            run.assert_not_called()
            self.assertEqual(b"do not replace", existing.read_bytes())

            limits["MEDIA_MAX_INPUT_BYTES"] = 4
            args = self._parse_clip(source, root / "large.mp4", "remux-mp4")
            with mock.patch.object(ingest_media, "run_program") as run, mock.patch("builtins.print"):
                with self.assertRaisesRegex(ingest_media.IngestError, "MEDIA_MAX_INPUT_BYTES"):
                    ingest_media.clip_command(args, limits=limits, ffmpeg="/mock/ffmpeg")
            run.assert_not_called()
            self.assertEqual(b"12345", source.read_bytes())

    def test_clip_discards_output_at_the_configured_hard_cap(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "input.mkv"
            source.write_bytes(b"synthetic source")
            destination = root / "audio.mp3"
            limits = default_ingest_limits()
            limits["MEDIA_MAX_OUTPUT_BYTES"] = 8

            def write_at_cap(argv, **_kwargs):
                Path(argv[-1]).write_bytes(b"12345678")
                return subprocess.CompletedProcess(argv, 0, stdout="", stderr="")

            args = self._parse_clip(source, destination, "audio-mp3")
            with mock.patch.object(ingest_media, "run_program", side_effect=write_at_cap), mock.patch("builtins.print"):
                with self.assertRaisesRegex(ingest_media.IngestError, "MEDIA_MAX_OUTPUT_BYTES"):
                    ingest_media.clip_command(args, limits=limits, ffmpeg="/mock/ffmpeg")

            self.assertFalse(destination.exists())
            self.assertEqual([source], list(root.iterdir()))

    def test_clip_interruption_removes_temporary_output_and_preserves_source(self):
        source_bytes = b"synthetic source that must remain unchanged"
        limits = default_ingest_limits()
        limits["MEDIA_MAX_OUTPUT_BYTES"] = 4096

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "input.mkv"
            destination = root / "audio.mp3"
            source.write_bytes(source_bytes)
            args = self._parse_clip(source, destination, "audio-mp3")
            temporary_outputs = []

            def interrupt_after_partial_output(argv, **_kwargs):
                temporary_output = Path(argv[-1])
                temporary_output.write_bytes(b"partial output")
                temporary_outputs.append(temporary_output)
                raise KeyboardInterrupt

            with (
                mock.patch.object(ingest_media, "run_program", side_effect=interrupt_after_partial_output),
                mock.patch("builtins.print"),
            ):
                with self.assertRaises(KeyboardInterrupt):
                    ingest_media.clip_command(args, limits=limits, ffmpeg="/mock/ffmpeg")

            self.assertEqual(1, len(temporary_outputs))
            self.assertFalse(temporary_outputs[0].exists())
            self.assertFalse(destination.exists())
            self.assertEqual(source_bytes, source.read_bytes())
            self.assertEqual([source], list(root.iterdir()))

    def test_fake_quota_verification_failure_fails_closed(self):
        events = []

        def fail_quota_setter(unit, percent):
            events.append((unit, percent))
            raise OSError("synthetic quota setter failure")

        with self.assertRaises(ingest_media.IngestError):
            ingest_media.apply_adaptive_cpu_budget(
                "synthetic.scope",
                256 * 1024**2,
                20,
                30,
                False,
                quota_setter=fail_quota_setter,
                freezer=lambda *_args: self.fail("must not thaw or freeze after setter failure"),
                limits_verifier=lambda *_args: None,
                state_verifier=lambda *_args: None,
            )
        self.assertEqual([("synthetic.scope", 20)], events)


class CgroupIntegrationTests(unittest.TestCase):
    def test_actual_child_cgroup_limits_and_synthetic_ffmpeg_rss(self):
        require_systemd_user_manager(self)
        if not shutil.which("ffmpeg"):
            self.skipTest("requires local FFmpeg")
        time_binary = shutil.which("/usr/bin/time")
        if not time_binary:
            self.skipTest("/usr/bin/time is unavailable for peak RSS measurement")
        probe = (
            "from pathlib import Path; import json; "
            "cg=next(x.split('::',1)[1] for x in Path('/proc/self/cgroup').read_text().splitlines() if x.startswith('0::')); "
            "d=Path('/sys/fs/cgroup')/cg.lstrip('/'); "
            "print(json.dumps({'memory':(d/'memory.max').read_text().strip(),"
            "'swap':(d/'memory.swap.max').read_text().strip(),'cpu':(d/'cpu.max').read_text().strip()}))"
        )
        cap = 256 * 1024**2
        completed = ingest_media.run_program(
            [sys.executable, "-c", probe], timeout=10, memory_limit_bytes=cap, cpu_quota_percent=30,
            host_min_available_bytes=512 * 1024**2,
        )
        cgroup_limits = json.loads(completed.stdout)
        self.assertEqual(str(cap), cgroup_limits["memory"])
        self.assertEqual("0", cgroup_limits["swap"])
        quota, period = (int(value) for value in cgroup_limits["cpu"].split())
        self.assertEqual(30 * period, quota * 100)

        ffmpeg = shutil.which("ffmpeg")
        assert ffmpeg
        command = [
            time_binary, "-v", ffmpeg, "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=5", "-t", "1",
            "-c:v", "libx264", "-preset", "ultrafast", "-threads:v", "1", "-an", "-f", "null", "-",
        ]
        measurement = ingest_media.run_program(
            command, timeout=30, memory_limit_bytes=cap, cpu_quota_percent=30,
            host_min_available_bytes=512 * 1024**2,
        )
        rss_match = re.search(r"Maximum resident set size \(kbytes\):\s*(\d+)", measurement.stderr)
        cpu_match = re.search(r"Percent of CPU this job got:\s*(\d+)%", measurement.stderr)
        self.assertIsNotNone(rss_match, measurement.stderr)
        self.assertIsNotNone(cpu_match, measurement.stderr)
        peak_rss_kib = int(rss_match.group(1))
        cpu_percent = int(cpu_match.group(1))
        self.assertGreater(peak_rss_kib, 0)
        self.assertLess(peak_rss_kib, cap // 1024)
        # /usr/bin/time rounds a short sub-second cgroup sample and can report
        # slightly above 30 despite the exact cpu.max=30%-of-one-core assertion.
        self.assertLessEqual(cpu_percent, 40)
        print(f"Synthetic FFmpeg: peak RSS {peak_rss_kib} KiB; CPU {cpu_percent}%; cgroup memory.max {cgroup_limits['memory']}; cpu.max {cgroup_limits['cpu']}.")

    def test_actual_cgroup_memory_max_stops_an_oversized_synthetic_child(self):
        require_systemd_user_manager(self)
        script = "data=bytearray(512*1024*1024); [data.__setitem__(i,1) for i in range(0,len(data),4096)]"
        with self.assertRaisesRegex(ingest_media.IngestError, "cgroup memory ceiling"):
            ingest_media.run_program(
                [sys.executable, "-c", script], timeout=20, memory_limit_bytes=256 * 1024**2, cpu_quota_percent=30,
                host_min_available_bytes=512 * 1024**2,
            )


class MediaProcessLockTests(unittest.TestCase):
    LOCK_FD = 45678
    UID = 1234

    @classmethod
    def regular_file_stat(cls, *, owner=None):
        return mock.Mock(
            st_mode=ingest_media.stat.S_IFREG | 0o600,
            st_uid=cls.UID if owner is None else owner,
        )

    def test_post_open_fstat_fchmod_and_flock_errors_close_once_and_preserve_cause(self):
        for failing_step in ("fstat", "fchmod", "flock"):
            with self.subTest(failing_step=failing_step):
                primary = OSError(f"synthetic {failing_step} failure")
                options = {
                    "fstat_side_effect": primary if failing_step == "fstat" else None,
                    "fchmod_side_effect": primary if failing_step == "fchmod" else None,
                    "flock_side_effect": primary if failing_step == "flock" else None,
                }
                with mock.patch.object(ingest_media.tempfile, "gettempdir", return_value="/mock/tmp"), \
                     mock.patch.object(ingest_media.os, "getuid", return_value=self.UID), \
                     mock.patch.object(ingest_media.os, "open", return_value=self.LOCK_FD) as open_mock, \
                     mock.patch.object(ingest_media.os, "fstat", side_effect=options["fstat_side_effect"], return_value=self.regular_file_stat()) as fstat_mock, \
                     mock.patch.object(ingest_media.os, "fchmod", side_effect=options["fchmod_side_effect"]) as fchmod_mock, \
                     mock.patch.object(ingest_media.fcntl, "flock", side_effect=options["flock_side_effect"]) as flock_mock, \
                     mock.patch.object(ingest_media.os, "close") as close_mock:
                    with self.assertRaises(ingest_media.IngestError) as caught:
                        ingest_media._media_process_lock()

                self.assertEqual(1, open_mock.call_count)
                self.assertEqual(1, close_mock.call_count, "an opened descriptor must be closed exactly once on setup failure")
                close_mock.assert_called_once_with(self.LOCK_FD)
                self.assertIs(caught.exception.__cause__, primary)
                self.assertEqual(f"synthetic {failing_step} failure", str(caught.exception.__cause__))
                self.assertEqual(failing_step != "fstat", fchmod_mock.called)
                self.assertEqual(failing_step == "flock", flock_mock.called)
                if failing_step == "fstat":
                    fstat_mock.assert_called_once_with(self.LOCK_FD)

    def test_fstat_error_survives_close_error_without_a_second_close(self):
        primary = OSError("primary fstat failure")
        close_failure = OSError("secondary close failure")
        with (
            mock.patch.object(ingest_media.tempfile, "gettempdir", return_value="/mock/tmp"),
            mock.patch.object(ingest_media.os, "getuid", return_value=self.UID),
            mock.patch.object(ingest_media.os, "open", return_value=self.LOCK_FD),
            mock.patch.object(ingest_media.os, "fstat", side_effect=primary),
            mock.patch.object(ingest_media.os, "fchmod") as fchmod_mock,
            mock.patch.object(ingest_media.fcntl, "flock") as flock_mock,
            mock.patch.object(ingest_media.os, "close", side_effect=close_failure) as close_mock,
        ):
            with self.assertRaises(ingest_media.IngestError) as caught:
                ingest_media._media_process_lock()

        close_mock.assert_called_once_with(self.LOCK_FD)
        self.assertIs(caught.exception.__cause__, primary)
        self.assertEqual("primary fstat failure", str(caught.exception.__cause__))
        self.assertNotEqual("secondary close failure", str(caught.exception.__cause__))
        fchmod_mock.assert_not_called()
        flock_mock.assert_not_called()

    def test_busy_lock_closes_open_descriptor_once(self):
        busy = BlockingIOError("synthetic lock contention")
        with (
            mock.patch.object(ingest_media.tempfile, "gettempdir", return_value="/mock/tmp"),
            mock.patch.object(ingest_media.os, "getuid", return_value=self.UID),
            mock.patch.object(ingest_media.os, "open", return_value=self.LOCK_FD),
            mock.patch.object(ingest_media.os, "fstat", return_value=self.regular_file_stat()),
            mock.patch.object(ingest_media.os, "fchmod"),
            mock.patch.object(ingest_media.fcntl, "flock", side_effect=busy),
            mock.patch.object(ingest_media.os, "close") as close_mock,
        ):
            with self.assertRaisesRegex(ingest_media.IngestError, "Une autre tâche FFmpeg est déjà active"):
                ingest_media._media_process_lock()

        close_mock.assert_called_once_with(self.LOCK_FD)

    def test_unsafe_lock_metadata_closes_descriptor_once(self):
        unsafe_metadata = (
            ("non_regular", mock.Mock(st_mode=ingest_media.stat.S_IFDIR | 0o700, st_uid=self.UID)),
            ("wrong_owner", self.regular_file_stat(owner=self.UID + 1)),
        )
        for label, details in unsafe_metadata:
            with self.subTest(label=label), \
                 mock.patch.object(ingest_media.tempfile, "gettempdir", return_value="/mock/tmp"), \
                 mock.patch.object(ingest_media.os, "getuid", return_value=self.UID), \
                 mock.patch.object(ingest_media.os, "open", return_value=self.LOCK_FD), \
                 mock.patch.object(ingest_media.os, "fstat", return_value=details), \
                 mock.patch.object(ingest_media.os, "fchmod") as fchmod_mock, \
                 mock.patch.object(ingest_media.fcntl, "flock") as flock_mock, \
                 mock.patch.object(ingest_media.os, "close") as close_mock:
                with self.assertRaisesRegex(ingest_media.IngestError, "fichier de verrouillage FFmpeg est invalide"):
                    ingest_media._media_process_lock()

                close_mock.assert_called_once_with(self.LOCK_FD)
                fchmod_mock.assert_not_called()
                flock_mock.assert_not_called()

    def test_successful_acquisition_retains_descriptor_until_release(self):
        with (
            mock.patch.object(ingest_media.tempfile, "gettempdir", return_value="/mock/tmp"),
            mock.patch.object(ingest_media.os, "getuid", return_value=self.UID),
            mock.patch.object(ingest_media.os, "open", return_value=self.LOCK_FD) as open_mock,
            mock.patch.object(ingest_media.os, "fstat", return_value=self.regular_file_stat()),
            mock.patch.object(ingest_media.os, "fchmod") as fchmod_mock,
            mock.patch.object(ingest_media.fcntl, "flock") as flock_mock,
            mock.patch.object(ingest_media.os, "close") as close_mock,
        ):
            lock_fd = ingest_media._media_process_lock()
            self.assertEqual(self.LOCK_FD, lock_fd)
            close_mock.assert_not_called()
            fchmod_mock.assert_called_once_with(self.LOCK_FD, 0o600)
            flock_mock.assert_called_once_with(
                self.LOCK_FD,
                ingest_media.fcntl.LOCK_EX | ingest_media.fcntl.LOCK_NB,
            )

            # Model the normal run_program release sequence after acquisition.
            ingest_media.fcntl.flock(lock_fd, ingest_media.fcntl.LOCK_UN)
            ingest_media.os.close(lock_fd)

        flock_mock.assert_has_calls([
            mock.call(self.LOCK_FD, ingest_media.fcntl.LOCK_EX | ingest_media.fcntl.LOCK_NB),
            mock.call(self.LOCK_FD, ingest_media.fcntl.LOCK_UN),
        ])
        close_mock.assert_called_once_with(self.LOCK_FD)
        self.assertEqual(2, flock_mock.call_count)

    def test_open_error_before_fd_never_closes(self):
        open_failure = OSError("synthetic open failure")
        with (
            mock.patch.object(ingest_media.tempfile, "gettempdir", return_value="/mock/tmp"),
            mock.patch.object(ingest_media.os, "getuid", return_value=self.UID),
            mock.patch.object(ingest_media.os, "open", side_effect=open_failure),
            mock.patch.object(ingest_media.os, "fstat") as fstat_mock,
            mock.patch.object(ingest_media.os, "fchmod") as fchmod_mock,
            mock.patch.object(ingest_media.fcntl, "flock") as flock_mock,
            mock.patch.object(ingest_media.os, "close") as close_mock,
        ):
            with self.assertRaises(ingest_media.IngestError):
                ingest_media._media_process_lock()

        close_mock.assert_not_called()
        fstat_mock.assert_not_called()
        fchmod_mock.assert_not_called()
        flock_mock.assert_not_called()


class HostMemoryGateTests(unittest.TestCase):
    def test_memavailable_parser_reads_bytes_and_rejects_bad_telemetry(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "meminfo"
            path.write_text("MemTotal: 8 kB\nMemAvailable: 2048 kB\n", encoding="ascii")
            self.assertEqual(2 * 1024**2, ingest_media.read_host_mem_available_bytes(path))

            for content in (
                "MemTotal: 8 kB\n",
                "MemAvailable: -1 kB\n",
                "MemAvailable: 1 MB\n",
                "MemAvailable: invalid kB\n",
                "MemAvailable: 1 kB\nMemAvailable: 2 kB\n",
                "MemAvailable: 0 kB\n",
            ):
                with self.subTest(content=content), self.assertRaises(ingest_media.IngestError):
                    path.write_text(content, encoding="ascii")
                    ingest_media.read_host_mem_available_bytes(path)

            with self.assertRaisesRegex(ingest_media.IngestError, "Could not read host memory telemetry"):
                ingest_media.read_host_mem_available_bytes(Path(temporary) / "missing")

    def test_host_budget_accepts_exact_cap_plus_reserve_and_reports_one_byte_short(self):
        cap = 256 * 1024**2
        reserve = 512 * 1024**2
        required = cap + reserve
        with mock.patch.object(ingest_media, "read_host_mem_available_bytes", return_value=required):
            self.assertEqual(required, ingest_media.check_host_memory_headroom(cap, reserve))

        with mock.patch.object(ingest_media, "read_host_mem_available_bytes", return_value=required - 1):
            with self.assertRaisesRegex(
                ingest_media.IngestError,
                f"Host MemAvailable is {required - 1} bytes; the FFmpeg ceiling plus reserve requires {required} bytes",
            ):
                ingest_media.check_host_memory_headroom(cap, reserve)

    def test_low_or_invalid_host_telemetry_refuses_before_systemd_run(self):
        cap = 256 * 1024**2
        reserve = 512 * 1024**2
        required = cap + reserve
        for telemetry in (
            mock.patch.object(ingest_media, "read_host_mem_available_bytes", return_value=required - 1),
            mock.patch.object(
                ingest_media,
                "read_host_mem_available_bytes",
                side_effect=ingest_media.IngestError(
                    "Host MemAvailable telemetry is missing or malformed; the media process was not allowed to continue."
                ),
            ),
        ):
            with (
                telemetry,
                mock.patch.object(ingest_media, "_systemd_media_command") as systemd_run,
                mock.patch.object(ingest_media.subprocess, "Popen") as systemd_run_process,
            ):
                with self.assertRaises(ingest_media.IngestError) as caught:
                    ingest_media.run_program(
                        [sys.executable, "-c", "raise SystemExit(99)"],
                        memory_limit_bytes=cap,
                        cpu_quota_percent=30,
                        host_min_available_bytes=reserve,
                    )
                self.assertIn("MemAvailable", str(caught.exception))
                systemd_run.assert_not_called()
                systemd_run_process.assert_not_called()

    def test_runtime_headroom_drop_kills_and_confirms_scope_inactive(self):
        cap = 256 * 1024**2
        reserve = 512 * 1024**2
        headroom = cap + reserve
        events = []

        class FakePipe:
            def read(self, _limit):
                return b""

            def close(self):
                return None

        class FakeProcess:
            def __init__(self):
                self.stdout = FakePipe()
                self.stderr = FakePipe()
                self.returncode = None
                self.wait_count = 0
                self.terminated = False
                self.reaped = False

            def wait(self, timeout=None):
                self.wait_count += 1
                events.append(("process_wait", self.wait_count, timeout))
                if self.wait_count == 1:
                    raise ingest_media.subprocess.TimeoutExpired("/mock/ffmpeg", timeout)
                if not self.terminated:
                    raise AssertionError("the systemd scope must be stopped before reaping its launcher")
                self.reaped = True
                self.returncode = -9
                events.append(("process_reaped", self.returncode))
                return self.returncode

            def kill(self):
                events.append(("launcher_kill",))
                self.terminated = True
                self.returncode = -9

        process = FakeProcess()
        process_factory = mock.Mock(return_value=process)
        memory_samples = [headroom, headroom, reserve - 1]

        def read_memory_sample():
            value = memory_samples.pop(0)
            events.append(("memory_sample", value))
            return value

        def initial_budget_waiter(_quota, *, headroom_check, **_kwargs):
            events.append(("initial_wait_started",))
            headroom_check()
            events.append(("initial_wait_headroom_checked",))
            return 30, {0: (100, 50)}

        def stop_scope(unit):
            events.append(("scope_killed", unit))
            process.terminated = True
            process.returncode = -9
            events.append(("scope_confirmed_inactive", unit))
            return False

        def flock(lock_fd, operation):
            if operation == ingest_media.fcntl.LOCK_UN:
                self.assertIn(("scope_confirmed_inactive", "synthetic.scope"), events)
                self.assertTrue(process.reaped, "the process launcher must be reaped before unlocking")
            events.append(("flock", operation))

        def fake_media_lock():
            events.append(("lock_acquired", 987654))
            return 987654

        with (
            mock.patch.object(
                ingest_media, "read_host_mem_available_bytes",
                side_effect=read_memory_sample,
            ) as read_memory,
            mock.patch.object(ingest_media, "_media_process_lock", side_effect=fake_media_lock) as acquire_lock,
            mock.patch.object(ingest_media.fcntl, "flock", side_effect=flock),
            mock.patch.object(ingest_media.os, "close", side_effect=lambda fd: events.append(("close", fd))),
            mock.patch.object(ingest_media, "_systemd_media_command", return_value=(
                ["/mock/systemd-run"], "synthetic.scope",
            )) as make_scope,
            mock.patch.object(ingest_media, "_stop_systemd_scope", side_effect=stop_scope) as stop_scope_mock,
            mock.patch.object(ingest_media.subprocess, "Popen") as popen,
        ):
            with self.assertRaisesRegex(
                ingest_media.IngestError,
                f"stopped to preserve host memory: Host MemAvailable is {reserve - 1} bytes; "
                f"the FFmpeg ceiling plus reserve requires {headroom} bytes",
            ):
                ingest_media.run_program(
                    ["/mock/ffmpeg", "-version"],
                    timeout=10,
                    memory_limit_bytes=cap,
                    cpu_quota_percent=30,
                    host_min_available_bytes=reserve,
                    _headroom_checker=lambda: ingest_media.check_host_memory_headroom(cap, reserve),
                    _initial_budget_waiter=initial_budget_waiter,
                    _process_factory=process_factory,
                )

        self.assertEqual([], memory_samples, "preflight, initial wait, and runtime each consume one sample")
        self.assertEqual(
            [headroom, headroom, reserve - 1],
            [event[1] for event in events if event[0] == "memory_sample"],
        )
        self.assertEqual(3, read_memory.call_count)
        self.assertTrue(any(event == ("initial_wait_headroom_checked",) for event in events))
        acquire_lock.assert_called_once_with()
        self.assertIn(("lock_acquired", 987654), events)
        make_scope.assert_called_once_with(
            ["/mock/ffmpeg", "-version"], memory_limit_bytes=cap, cpu_quota_percent=30,
        )
        process_factory.assert_called_once()
        popen.assert_not_called()
        self.assertEqual(1, stop_scope_mock.call_count)
        self.assertEqual(2, process.wait_count)
        self.assertTrue(process.terminated)
        self.assertTrue(process.reaped)
        self.assertIn(("scope_killed", "synthetic.scope"), events)
        self.assertLess(
            events.index(("scope_killed", "synthetic.scope")),
            events.index(("scope_confirmed_inactive", "synthetic.scope")),
        )
        self.assertLess(
            events.index(("lock_acquired", 987654)),
            events.index(("flock", ingest_media.fcntl.LOCK_UN)),
        )
        self.assertLess(events.index(("scope_confirmed_inactive", "synthetic.scope")), events.index(("process_reaped", -9)))
        self.assertLess(events.index(("process_reaped", -9)), events.index(("flock", ingest_media.fcntl.LOCK_UN)))
        self.assertLess(events.index(("flock", ingest_media.fcntl.LOCK_UN)), events.index(("close", 987654)))

    def test_preflight_headroom_refusal_never_locks_or_starts_a_child(self):
        cap = 256 * 1024**2
        reserve = 512 * 1024**2
        required = cap + reserve
        factory = mock.Mock()
        initial_waiter = mock.Mock()

        with (
            mock.patch.object(ingest_media, "read_host_mem_available_bytes", return_value=required - 1),
            mock.patch.object(ingest_media, "_media_process_lock") as acquire_lock,
            mock.patch.object(ingest_media.fcntl, "flock") as flock,
            mock.patch.object(ingest_media.os, "close") as close_lock,
            mock.patch.object(ingest_media, "_systemd_media_command") as make_scope,
            mock.patch.object(ingest_media.subprocess, "Popen") as popen,
        ):
            with self.assertRaises(ingest_media.IngestError) as caught:
                ingest_media.run_program(
                    ["/mock/ffmpeg", "-version"],
                    memory_limit_bytes=cap,
                    cpu_quota_percent=30,
                    host_min_available_bytes=reserve,
                    _process_factory=factory,
                    _initial_budget_waiter=initial_waiter,
                )

        self.assertEqual(
            f"Host MemAvailable is {required - 1} bytes; the FFmpeg ceiling plus reserve requires {required} bytes. "
            "No media process was started.",
            str(caught.exception),
        )
        acquire_lock.assert_not_called()
        flock.assert_not_called()
        close_lock.assert_not_called()
        make_scope.assert_not_called()
        popen.assert_not_called()
        factory.assert_not_called()
        initial_waiter.assert_not_called()


class IngestLimitTests(unittest.TestCase):
    def test_dotenv_media_values_are_allowlisted_and_process_values_override(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / ".env.synthetic"
            path.write_text(
                "MEDIA_FFMPEG_THREADS=2\n"
                "MEDIA_FFMPEG_TIMEOUT_SECONDS=3600\n"
                "MEDIA_FFMPEG_MEMORY_LIMIT_BYTES=1073741824\n"
                "MEDIA_FFMPEG_HOST_MIN_AVAILABLE_BYTES=536870912\n"
                "MEDIA_MAX_INPUT_BYTES=1073741824\n"
                "MEDIA_MAX_OUTPUT_BYTES=2147483648\n"
                "S3_SECRET_KEY=private-sentinel-value\n",
                encoding="utf-8",
            )
            limits = ingest_media.load_media_limits(
                env_file=path,
                environ={"MEDIA_FFMPEG_THREADS": "2", "MEDIA_FFMPEG_HOST_MIN_AVAILABLE_BYTES": "1073741824"},
            )

        self.assertEqual(2, limits["MEDIA_FFMPEG_THREADS"])
        self.assertEqual(3600, limits["MEDIA_FFMPEG_TIMEOUT_SECONDS"])
        self.assertEqual(1024 * 1024**2, limits["MEDIA_FFMPEG_MEMORY_LIMIT_BYTES"])
        self.assertEqual(1024 * 1024**2, limits["MEDIA_FFMPEG_HOST_MIN_AVAILABLE_BYTES"])
        self.assertEqual(1073741824, limits["MEDIA_MAX_INPUT_BYTES"])
        self.assertEqual(2147483648, limits["MEDIA_MAX_OUTPUT_BYTES"])
        self.assertNotIn("S3_SECRET_KEY", limits)
        self.assertNotIn("private-sentinel-value", repr(limits))

    def test_media_limit_defaults_and_hard_bounds(self):
        defaults = ingest_media.load_media_limits(env_file=None, environ={})
        self.assertEqual(1, defaults["MEDIA_FFMPEG_THREADS"])
        self.assertEqual(30, defaults["MEDIA_FFMPEG_CPU_QUOTA_PERCENT"])
        self.assertEqual(7200, defaults["MEDIA_FFMPEG_TIMEOUT_SECONDS"])
        self.assertEqual(1024 * 1024**2, defaults["MEDIA_FFMPEG_MEMORY_LIMIT_BYTES"])
        self.assertEqual(1024 * 1024**2, defaults["MEDIA_FFMPEG_HOST_MIN_AVAILABLE_BYTES"])
        self.assertEqual(20 * 1024**3, defaults["MEDIA_MAX_INPUT_BYTES"])
        self.assertEqual(30 * 1024**3, defaults["MEDIA_MAX_OUTPUT_BYTES"])

        for key, value in (
            ("MEDIA_FFMPEG_THREADS", "3"),
            ("MEDIA_FFMPEG_CPU_QUOTA_PERCENT", "0"),
            ("MEDIA_FFMPEG_CPU_QUOTA_PERCENT", "31"),
            ("MEDIA_FFMPEG_CPU_QUOTA_PERCENT", "75"),
            ("MEDIA_FFMPEG_CPU_QUOTA_PERCENT", "50; touch /tmp/should-not-run"),
            ("MEDIA_FFMPEG_TIMEOUT_SECONDS", "14401"),
            ("MEDIA_FFMPEG_MEMORY_LIMIT_BYTES", str(2 * 1024**3 + 1)),
            ("MEDIA_FFMPEG_MEMORY_LIMIT_BYTES", str(256 * 1024**2 - 1)),
            ("MEDIA_FFMPEG_HOST_MIN_AVAILABLE_BYTES", str(512 * 1024**2 - 1)),
            ("MEDIA_FFMPEG_HOST_MIN_AVAILABLE_BYTES", str(4 * 1024**3 + 1)),
            ("MEDIA_MAX_INPUT_BYTES", str(100 * 1024**3 + 1)),
            ("MEDIA_MAX_OUTPUT_BYTES", str(120 * 1024**3 + 1)),
            ("MEDIA_FFMPEG_THREADS", "2; touch /tmp/should-not-run"),
        ):
            with self.subTest(key=key, value=value), self.assertRaises(ingest_media.IngestError):
                ingest_media.load_media_limits(env_file=None, environ={key: value})

        for value in (512 * 1024**2, 4 * 1024**3):
            with self.subTest(reserve=value):
                limits = ingest_media.load_media_limits(
                    env_file=None,
                    environ={"MEDIA_FFMPEG_HOST_MIN_AVAILABLE_BYTES": str(value)},
                )
                self.assertEqual(value, limits["MEDIA_FFMPEG_HOST_MIN_AVAILABLE_BYTES"])

        for value in (1, 25, 30):
            with self.subTest(cpu_quota_percent=value):
                limits = ingest_media.load_media_limits(
                    env_file=None,
                    environ={"MEDIA_FFMPEG_CPU_QUOTA_PERCENT": str(value)},
                )
                self.assertEqual(value, limits["MEDIA_FFMPEG_CPU_QUOTA_PERCENT"])

    def test_systemd_media_command_uses_the_bounded_percentage_without_host_probes(self):
        with (
            mock.patch.object(ingest_media.Path, "is_file", return_value=True),
            mock.patch.object(ingest_media.shutil, "which", side_effect=["/mock/systemd-run", "/mock/systemctl"]),
            mock.patch.object(ingest_media.os, "getuid", return_value=1234),
        ):
            command, unit = ingest_media._systemd_media_command(
                ["/mock/ffmpeg", "-version"],
                memory_limit_bytes=256 * 1024**2,
                cpu_quota_percent=30,
            )

        self.assertRegex(unit, r"^guuu-media-1234-[0-9a-f]{32}\.scope$")
        self.assertIn("--property=CPUQuota=30%", command)
        runner_separator = command.index("--")
        self.assertEqual(str(256 * 1024**2), command[runner_separator + 3])
        self.assertEqual("30", command[runner_separator + 4])
        self.assertEqual("--", command[runner_separator + 5])
        self.assertEqual(["/mock/ffmpeg", "-version"], command[runner_separator + 6 :])

        for invalid in (0, 31, 75, True, 30.0):
            with self.subTest(cpu_quota_percent=invalid), self.assertRaises(ingest_media.IngestError):
                ingest_media._systemd_media_command(
                    ["/mock/ffmpeg"],
                    memory_limit_bytes=256 * 1024**2,
                    cpu_quota_percent=invalid,
                )

    def test_input_size_is_checked_before_probe_or_ffmpeg(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "synthetic.mkv"
            source.write_bytes(b"0123456789")
            limits = default_ingest_limits()
            limits["MEDIA_MAX_INPUT_BYTES"] = 9
            with mock.patch.object(ingest_media, "probe_media") as probe, mock.patch.object(
                ingest_media, "run_program"
            ) as run:
                with self.assertRaisesRegex(ingest_media.IngestError, "MEDIA_MAX_INPUT_BYTES"):
                    ingest_media.transcode_video(
                        source,
                        root / "out.mp4",
                        ffmpeg="ffmpeg",
                        ffprobe="ffprobe",
                        limits=limits,
                    )
            probe.assert_not_called()
            run.assert_not_called()

    def test_encoding_uses_bounded_threads_timeout_and_output_size(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "synthetic.mkv"
            source.write_bytes(b"synthetic video fixture")
            destination = root / "out.mp4"
            limits = default_ingest_limits()
            limits["MEDIA_FFMPEG_TIMEOUT_SECONDS"] = 90
            limits["MEDIA_MAX_OUTPUT_BYTES"] = 1024
            limits["MEDIA_FFMPEG_THREADS"] = 2
            calls = []

            def fake_run(argv, **kwargs):
                calls.append((argv, kwargs))
                Path(argv[-1]).write_bytes(b"synthetic-output")
                return subprocess.CompletedProcess(argv, 0, stdout="", stderr="")

            streams = [
                {"codec_type": "video", "codec_name": "hevc"},
                {"codec_type": "audio", "codec_name": "dts"},
            ]
            with mock.patch.object(ingest_media, "run_program", side_effect=fake_run):
                ingest_media.transcode_video(
                    source,
                    destination,
                    ffmpeg="ffmpeg",
                    ffprobe="ffprobe",
                    limits=limits,
                    streams=streams,
                )

            argv, kwargs = calls[0]
            self.assertEqual(90, kwargs["timeout"])
            self.assertEqual(1024 * 1024**2, kwargs["memory_limit_bytes"])
            self.assertEqual(30, kwargs["cpu_quota_percent"])
            self.assertEqual(1024 * 1024**2, kwargs["host_min_available_bytes"])
            self.assertEqual("1", argv[argv.index("-filter_threads") + 1])
            self.assertEqual("2", argv[argv.index("-threads:v") + 1])
            self.assertIn("-threads:a", argv)
            self.assertEqual("1024", argv[argv.index("-fs") + 1])
            self.assertTrue(destination.is_file())
            self.assertEqual(b"synthetic-output", destination.read_bytes())

    def test_remux_copy_avoids_encoder_thread_overhead(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "synthetic.mkv"
            source.write_bytes(b"synthetic video fixture")
            calls = []

            def fake_run(argv, **kwargs):
                calls.append((argv, kwargs))
                Path(argv[-1]).write_bytes(b"remuxed")
                return subprocess.CompletedProcess(argv, 0, stdout="", stderr="")

            streams = [
                {"codec_type": "video", "codec_name": "h264"},
                {"codec_type": "audio", "codec_name": "aac"},
            ]
            with mock.patch.object(ingest_media, "run_program", side_effect=fake_run):
                ingest_media.transcode_video(
                    source,
                    root / "out.mp4",
                    ffmpeg="ffmpeg",
                    ffprobe="ffprobe",
                    limits=default_ingest_limits(),
                    streams=streams,
                )

            argv, kwargs = calls[0]
            self.assertEqual(7200, kwargs["timeout"])
            self.assertEqual(1024 * 1024**2, kwargs["memory_limit_bytes"])
            self.assertEqual(30, kwargs["cpu_quota_percent"])
            self.assertEqual(1024 * 1024**2, kwargs["host_min_available_bytes"])
            self.assertNotIn("-threads:v", argv)
            self.assertNotIn("-filter_threads", argv)
            self.assertEqual("32212254720", argv[argv.index("-fs") + 1])

    def test_output_at_the_hard_cap_is_discarded_and_temp_file_removed(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "synthetic.mkv"
            source.write_bytes(b"synthetic video fixture")
            destination = root / "out.mp4"
            limits = default_ingest_limits()
            limits["MEDIA_MAX_OUTPUT_BYTES"] = 16

            def fake_run(argv, **kwargs):
                Path(argv[-1]).write_bytes(b"x" * 16)
                return subprocess.CompletedProcess(argv, 0, stdout="", stderr="")

            with mock.patch.object(ingest_media, "run_program", side_effect=fake_run):
                with self.assertRaisesRegex(ingest_media.IngestError, "MEDIA_MAX_OUTPUT_BYTES"):
                    ingest_media.transcode_video(
                        source,
                        destination,
                        ffmpeg="ffmpeg",
                        ffprobe="ffprobe",
                        limits=limits,
                        streams=[{"codec_type": "video", "codec_name": "h264"}],
                    )

            self.assertFalse(destination.exists())
            self.assertEqual([source], list(root.iterdir()))


class PublicMediaConfigTests(unittest.TestCase):
    def _dotenv(self, extra: str = "") -> str:
        return (
            "MEDIA_CLIP_INPUT_MAX_BYTES=33554432\n"
            "MEDIA_CLIP_OUTPUT_MAX_BYTES=67108864\n"
            "MEDIA_CLIP_TIMEOUT_SECONDS=300\n"
            "MEDIA_UPLOAD_CHUNK_BYTES=5242880\n"
            "MEDIA_UPLOAD_MAX_FILES=1000\n"
            "MEDIA_UPLOAD_MAX_BYTES=2199023255552\n"
            + extra
        )

    def test_public_allowlist_packages_only_integer_media_caps(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            env_path = root / ".env.synthetic"
            env_path.write_text(self._dotenv("S3_SECRET_KEY=private-sentinel-value\nS3_BUCKET=private-bucket\n"), encoding="utf-8")
            clip_out = root / "clip" / "media-limits.generated.js"
            center_out = root / "center" / "media-limits.generated.js"

            public = media_config.load_public_limits(env_path)
            outputs = media_config.build(env_path, (clip_out, center_out))

            self.assertEqual(2, len(outputs))
            self.assertEqual(33554432, public["MEDIA_CLIP_INPUT_MAX_BYTES"])
            expected_props = (
                "clipInputMaxBytes: 33554432",
                "clipOutputMaxBytes: 67108864",
                "clipTimeoutSeconds: 300",
                "uploadChunkBytes: 1048576",
                "uploadDutyCyclePercent: 30",
                "uploadMaxFiles: 1000",
                "uploadMaxBytes: 2199023255552",
            )
            for output in outputs:
                source = output.read_text(encoding="utf-8")
                self.assertIn("Object.freeze", source)
                for prop in expected_props:
                    self.assertIn(prop, source)
                self.assertNotIn("private-sentinel-value", source)
                self.assertNotIn("private-bucket", source)
                self.assertNotIn("S3_SECRET_KEY", source)
                self.assertNotIn("MEDIA_FFMPEG_MEMORY_LIMIT_BYTES", source, "private native memory settings never enter app JavaScript")

    def test_public_builder_rejects_shell_syntax_duplicates_and_oversized_chunks(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / ".env.synthetic"
            invalid_contents = (
                self._dotenv("MEDIA_UPLOAD_CHUNK_BYTES=5242880\n"),
                self._dotenv().replace("MEDIA_CLIP_INPUT_MAX_BYTES=33554432", "MEDIA_CLIP_INPUT_MAX_BYTES=$(touch /tmp/nope)"),
                self._dotenv().replace("MEDIA_UPLOAD_CHUNK_BYTES=5242880", "MEDIA_UPLOAD_CHUNK_BYTES=5242881"),
                self._dotenv().replace("MEDIA_CLIP_INPUT_MAX_BYTES=33554432", "MEDIA_CLIP_INPUT_MAX_BYTES=33554433"),
                self._dotenv().replace("MEDIA_CLIP_OUTPUT_MAX_BYTES=67108864", "MEDIA_CLIP_OUTPUT_MAX_BYTES=67108865"),
                self._dotenv().replace("MEDIA_CLIP_TIMEOUT_SECONDS=300", "MEDIA_CLIP_TIMEOUT_SECONDS=29"),
                self._dotenv().replace("MEDIA_CLIP_TIMEOUT_SECONDS=300", "MEDIA_CLIP_TIMEOUT_SECONDS=901"),
                self._dotenv().replace("MEDIA_UPLOAD_MAX_FILES=1000", "MEDIA_UPLOAD_MAX_FILES=1001"),
                self._dotenv().replace("MEDIA_UPLOAD_MAX_BYTES=2199023255552", "MEDIA_UPLOAD_MAX_BYTES=2199023255553"),
            )
            for contents in invalid_contents:
                with self.subTest(contents=contents[:60]):
                    path.write_text(contents, encoding="utf-8")
                    with self.assertRaises(media_config.ConfigError):
                        media_config.load_public_limits(path)

    def test_checked_in_example_uses_conservative_documented_caps(self):
        example = PROJECT_ROOT / ".env.example"
        values = media_config.load_public_limits(example)
        native_values = ingest_media.load_media_limits(env_file=example, environ={})
        self.assertEqual(32 * 1024**2, values["MEDIA_CLIP_INPUT_MAX_BYTES"])
        self.assertEqual(64 * 1024**2, values["MEDIA_CLIP_OUTPUT_MAX_BYTES"])
        self.assertEqual(300, values["MEDIA_CLIP_TIMEOUT_SECONDS"])
        self.assertEqual(1024 * 1024, values["MEDIA_UPLOAD_CHUNK_BYTES"])
        self.assertEqual(30, values["MEDIA_UPLOAD_DUTY_CYCLE_PERCENT"])
        self.assertEqual(1000, values["MEDIA_UPLOAD_MAX_FILES"])
        self.assertEqual(2 * 1024**4, values["MEDIA_UPLOAD_MAX_BYTES"])
        self.assertEqual(1024 * 1024**2, native_values["MEDIA_FFMPEG_MEMORY_LIMIT_BYTES"])
        self.assertEqual(1024 * 1024**2, native_values["MEDIA_FFMPEG_HOST_MIN_AVAILABLE_BYTES"])
        self.assertEqual(30, native_values["MEDIA_FFMPEG_CPU_QUOTA_PERCENT"])


class ComposeResourceConfigTests(unittest.TestCase):
    def test_peergos_uses_effective_jvm_and_container_caps(self):
        try:
            import yaml
        except ImportError:
            self.skipTest("PyYAML is not installed")

        compose_path = PROJECT_ROOT / "docker-compose.yml"
        compose = yaml.safe_load(compose_path.read_text(encoding="utf-8"))
        service = compose["services"]["peergos"]
        environment = service["environment"]
        sample = (PROJECT_ROOT / ".env.example").read_text(encoding="utf-8")
        sample_values = {
            key.strip(): value.strip()
            for line in sample.splitlines()
            if line.strip() and not line.lstrip().startswith("#") and "=" in line
            for key, value in [line.split("=", 1)]
        }

        self.assertEqual('${JAVA_TOOL_OPTIONS:?Set JAVA_TOOL_OPTIONS in .env}', environment["JAVA_TOOL_OPTIONS"])
        self.assertNotIn("JAVA_OPTS", environment)
        self.assertEqual('${PEERGOS_MEMORY_LIMIT:?Set PEERGOS_MEMORY_LIMIT in .env}', service["mem_limit"])
        self.assertEqual('${PEERGOS_CPU_LIMIT:?Set PEERGOS_CPU_LIMIT in .env}', service["cpus"])
        memory_limit_mib = int(sample_values["PEERGOS_MEMORY_LIMIT"].removesuffix("m"))
        heap_limit_mib = int(sample_values["JAVA_TOOL_OPTIONS"].split("-Xmx", 1)[1].split("m", 1)[0])
        cpu_limit = float(sample_values["PEERGOS_CPU_LIMIT"])
        active_processors = int(sample_values["JAVA_TOOL_OPTIONS"].split("-XX:ActiveProcessorCount=", 1)[1])
        self.assertLess(heap_limit_mib, memory_limit_mib, "JVM heap leaves headroom for native allocations")
        self.assertEqual(cpu_limit, active_processors, "JVM sees no more CPUs than the cgroup permits")
        self.assertEqual(1, int(sample_values["MEDIA_FFMPEG_THREADS"]))
        self.assertEqual(7200, int(sample_values["MEDIA_FFMPEG_TIMEOUT_SECONDS"]))
        self.assertEqual(20 * 1024**3, int(sample_values["MEDIA_MAX_INPUT_BYTES"]))
        self.assertEqual(30 * 1024**3, int(sample_values["MEDIA_MAX_OUTPUT_BYTES"]))
        self.assertNotIn("JAVA_OPTS=", sample)

