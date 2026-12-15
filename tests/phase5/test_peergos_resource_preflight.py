"""Hermetic CLI tests for the Peergos resource-only preflight."""

from __future__ import annotations

import contextlib
import io
import os
import socket
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tests.phase5.test_run_peergos_podman import (
    HermeticRunnerTestCase,
    load_resource_budget,
    load_resource_controller,
    load_runner,
)


MIB = 1024**2
GIB = 1024**3


class PeergosResourcePreflightTests(HermeticRunnerTestCase):
    """Use only temporary env/proc/cgroup fixtures; never probe the host."""

    SYNTHETIC_CONTAINER_ID = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
    SYNTHETIC_MEMORY_HARD_LIMIT = 2 * GIB
    HISTORIC_MEMORY_HIGH = 551_550_976
    REQUESTED_MEMORY_HIGH = 590_348_288

    def setUp(self):
        super().setUp()
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.env_file = self.root / ".env.synthetic"
        self.data_dir = self.root / "peergos-data"
        self.config_path = self.data_dir / "config"
        self.proc_root = self.root / "proc"
        self.cgroup_root = self.root / "sys" / "fs" / "cgroup"
        self.access_sentinel = "ACCESS_SENTINEL_PREFLIGHT_TEST_ONLY"
        self.secret_sentinel = "SECRET_SENTINEL_PREFLIGHT_TEST_ONLY"
        self.values = {
            "S3_BUCKET": "bucket-preflight-test-only",
            "S3_REGION": "region-test-1",
            "S3_ENDPOINT": "https://s3.invalid.example",
            "S3_ACCESS_KEY": self.access_sentinel,
            "S3_SECRET_KEY": self.secret_sentinel,
            "PEERGOS_DOMAIN": "domain-sentinel.invalid",
            "PEERGOS_IMAGE": "registry.invalid/peergos:preflight-test-only",
            "PEERGOS_MEMORY_LIMIT": "1536m",
            "PEERGOS_MEMORY_SWAP_LIMIT": "2g",
            "PEERGOS_CPU_LIMIT": "2",
            "PEERGOS_DATA_DIR": str(self.data_dir),
            "JAVA_TOOL_OPTIONS": "-Xms128m -Xmx768m -XX:ActiveProcessorCount=2",
            "PEERGOS_WEB_PUBLISHED_HOST": "192.0.2.10",
            "PEERGOS_WEB_PUBLISHED_PORT": "18888",
            "PUBLIC_BIND_HOST": "127.0.0.1",
            "PEERGOS_P2P_PUBLISHED_PORT": "14001",
            "PEERGOS_RESOURCE_SHARE_PERCENT": "25",
            "PEERGOS_RESOURCE_MEMORY_MIN": "256m",
            "PEERGOS_RESOURCE_CPU_MIN": "0.01",
            "PEERGOS_RESOURCE_SAMPLE_SECONDS": "5",
            "PEERGOS_RESOURCE_UPDATE_SECONDS": "15",
        }
        self.write_env()
        self.write_config_sentinel()
        self.write_proc_and_cgroup(1024)

    def tearDown(self):
        self.temporary.cleanup()
        super().tearDown()

    def write_env(self, overrides=None):
        values = self.values | (overrides or {})
        self.env_file.write_text(
            "".join(f"{key}={value}\n" for key, value in values.items()),
            encoding="utf-8",
        )

    def write_config_sentinel(self):
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.config_path.write_bytes(b"CONFIG_SENTINEL_PREFLIGHT_TEST_ONLY\x00\n")
        self.config_path.chmod(0o600)

    def write_proc_and_cgroup(self, available_mib):
        self.proc_root.mkdir(parents=True, exist_ok=True)
        (self.proc_root / "meminfo").write_text(
            f"MemTotal: 8388608 kB\nMemAvailable: {available_mib * 1024} kB\n",
            encoding="ascii",
        )
        (self.proc_root / "vmstat").write_text(
            "pswpin 0\npswpout 0\n",
            encoding="ascii",
        )
        # Two synthetic CPUs start with 100 idle ticks. The injected sleeper
        # advances only the user counters, so the measured idle fraction is 0
        # and the explicit 0.01-core floor is shown by the CLI.
        (self.proc_root / "stat").write_text(
            "cpu0 100 0 0 100 0 0 0 0\n"
            "cpu1 100 0 0 100 0 0 0 0\n",
            encoding="ascii",
        )
        self_cgroup = self.proc_root / "self" / "cgroup"
        self_cgroup.parent.mkdir(parents=True, exist_ok=True)
        self_cgroup.write_text("0::/user.slice/test.slice\n", encoding="ascii")

        for path in (self.cgroup_root / "user.slice", self.cgroup_root / "user.slice" / "test.slice"):
            path.mkdir(parents=True, exist_ok=True)
            (path / "memory.max").write_text(f"{8 * GIB}\n", encoding="ascii")
            (path / "memory.current").write_text("0\n", encoding="ascii")
            (path / "cpu.max").write_text("200000 100000\n", encoding="ascii")

    def make_sleeper(self):
        """Advance only fixture files to model five intervals of severe swap."""
        cpu_user = [100, 100]
        swap_pages = 0

        def sleeper(_duration):
            nonlocal swap_pages
            cpu_user[0] += 1000
            cpu_user[1] += 1000
            self.proc_root.joinpath("stat").write_text(
                f"cpu0 {cpu_user[0]} 0 0 100 0 0 0 0\n"
                f"cpu1 {cpu_user[1]} 0 0 100 0 0 0 0\n",
                encoding="ascii",
            )
            swap_pages += 1000
            self.proc_root.joinpath("vmstat").write_text(
                f"pswpin {swap_pages}\npswpout 0\n",
                encoding="ascii",
            )

        return sleeper

    @contextlib.contextmanager
    def forbid_non_preflight_probes(self, runner):
        """Fail immediately if the CLI enters a host/runtime/config probe."""
        forbidden = AssertionError("the resource-only preflight must not probe host services or config")
        with contextlib.ExitStack() as stack:
            command_runner = mock.Mock(side_effect=forbidden)
            for name in (
                "socket", "socketpair", "create_connection", "create_server",
                "getaddrinfo", "getnameinfo", "gethostbyname", "gethostbyaddr",
            ):
                if hasattr(socket, name):
                    stack.enter_context(mock.patch.object(socket, name, side_effect=forbidden))
            stack.enter_context(mock.patch.object(runner, "resolve_transport_profile", side_effect=forbidden))
            stack.enter_context(mock.patch.object(runner, "_check_host", side_effect=forbidden))
            stack.enter_context(mock.patch.object(runner, "_assert_container_name_free", side_effect=forbidden))
            stack.enter_context(mock.patch.object(runner, "_assert_ports_free", side_effect=forbidden))
            stack.enter_context(mock.patch.object(runner, "verify_image_cgroup_limits", side_effect=forbidden))
            stack.enter_context(mock.patch.object(runner, "ensure_config", side_effect=forbidden))
            stack.enter_context(mock.patch.object(runner, "validate_existing_config", side_effect=forbidden))
            stack.enter_context(mock.patch.object(runner, "start_resource_controller", side_effect=forbidden))
            yield command_runner
            command_runner.assert_not_called()

    def assert_safe_output(self, stdout, stderr):
        output = stdout + stderr
        self.assertNotIn(self.access_sentinel, output)
        self.assertNotIn(self.secret_sentinel, output)
        self.assertNotIn("domain-sentinel.invalid", output)
        self.assertNotIn("CONFIG_SENTINEL_PREFLIGHT_TEST_ONLY", output)
        self.assertNotIn("Traceback", output)

    def run_cli(self, available_mib):
        runner = load_runner()
        self.write_proc_and_cgroup(available_mib)
        self.env_file_before = self.env_file.read_bytes()
        self.env_file_stat_before = self.env_file.stat()
        self.config_before = self.config_path.read_bytes()
        self.config_stat_before = self.config_path.stat()
        stdout, stderr = io.StringIO(), io.StringIO()
        controller = load_resource_controller()
        with (
            self.forbid_non_preflight_probes(runner) as command_runner,
            mock.patch.object(controller, "allowed_cpu_ids", return_value=frozenset({0, 1})),
            mock.patch.object(runner.os, "sysconf", return_value=4096),
            contextlib.redirect_stdout(stdout),
            contextlib.redirect_stderr(stderr),
        ):
            result = runner.main(
                ["--preflight", "--env-file", str(self.env_file)],
                command_runner=command_runner,
                sleeper=self.make_sleeper(),
                proc_root=self.proc_root,
                cgroup_root=self.cgroup_root,
            )

        self.assert_safe_output(stdout.getvalue(), stderr.getvalue())
        self.assertEqual(self.env_file_before, self.env_file.read_bytes())
        env_stat_after = self.env_file.stat()
        self.assertEqual(self.env_file_stat_before.st_ino, env_stat_after.st_ino)
        self.assertEqual(self.env_file_stat_before.st_mtime_ns, env_stat_after.st_mtime_ns)
        self.assertEqual(self.config_before, self.config_path.read_bytes())
        config_stat_after = self.config_path.stat()
        self.assertEqual(self.config_stat_before.st_ino, config_stat_after.st_ino)
        self.assertEqual(self.config_stat_before.st_mtime_ns, config_stat_after.st_mtime_ns)
        self.assertEqual([], list(self.data_dir.glob("*.tmp")), "preflight must not create temporary config files")
        return result, stdout.getvalue(), stderr.getvalue()

    def assert_line_value(self, output, label, expected):
        import re

        match = re.search(rf"^{re.escape(label)}:\s*(.*?)\s*$", output, re.MULTILINE)
        self.assertIsNotNone(match, f"missing {label!r} in output:\n{output}")
        self.assertEqual(expected, match.group(1))
        return match.group(1)

    def test_cli_ready_at_exact_required_ram_uses_shared_hard_and_cpu_budget(self):
        budget_module = load_resource_budget()
        result, stdout, stderr = self.run_cli(1024)

        expected_assessment = budget_module.compute_startup_assessment(
            mem_available_bytes=1024 * MIB,
            idle_fraction=0.0,
            available_cpus=2.0,
            configured_memory_cap_bytes=1536 * MIB,
            configured_cpu_cap_cpus=2.0,
            minimum_memory_bytes=256 * MIB,
            minimum_cpu_cap_cpus=0.01,
            share_percent=25,
            cpu_share_percent=25,
            memory_high_share_percent=15,
        )
        expected = expected_assessment.budget

        self.assertEqual(0, result)
        self.assertTrue(expected_assessment.ready)
        self.assertEqual("", stderr)
        self.assert_line_value(stdout, "Preflight", "READY")
        self.assertEqual(
            "\n".join((
                "Preflight: READY",
                "Effective RAM: 1024.0 MiB",
                "Required RAM: 1024.0 MiB",
                "RAM shortfall: 0.0 MiB",
                f"Candidate memory.max: {expected.memory_limit_bytes // MIB} MiB",
                f"Candidate memory.high: {expected.memory_high_bytes // MIB} MiB",
                f"CPU budget: {expected.cpu_limit_cpus:.3f} cores (floor applied: yes)",
                "Swap pressure: severe (share: 15%)",
                "",
            )),
            stdout,
        )
        self.assertNotIn("podman", stdout.lower())
        self.assertNotIn("--env-file", stdout)

    def test_cli_blocks_one_mib_below_required_ram_with_exact_measurements(self):
        result, stdout, stderr = self.run_cli(1023)

        self.assertEqual(1, result, "resource BLOCKED must use a distinct exit code from config/measurement errors")
        self.assertEqual("", stderr)
        self.assert_line_value(stdout, "Preflight", "BLOCKED")
        self.assertEqual(
            "\n".join((
                "Preflight: BLOCKED",
                "Effective RAM: 1023.0 MiB",
                "Required RAM: 1024.0 MiB",
                "RAM shortfall: 1.0 MiB",
                "Candidate memory.max: 255 MiB",
                "Candidate memory.high: 153 MiB",
                "CPU budget: 0.010 cores (floor applied: yes)",
                "Swap pressure: severe (share: 15%)",
                "",
            )),
            stdout,
        )
        self.assertNotIn("podman", stdout.lower())
        self.assertNotIn("--env-file", stdout)

    def test_preflight_config_failure_is_safe_exit_two_without_probes_or_secret_output(self):
        self.write_env({"PEERGOS_RESOURCE_SHARE_PERCENT": "999"})
        result, stdout, stderr = self.run_cli(1024)

        self.assertEqual(2, result)
        self.assertEqual("", stdout)
        self.assertEqual("Preflight: ERROR\n", stderr)
        self.assertNotIn("999", stderr)

    def test_preflight_measurement_failure_is_safe_exit_two_without_raw_error_or_secrets(self):
        runner = load_runner()
        self.write_proc_and_cgroup(1024)
        (self.proc_root / "meminfo").write_text("MemTotal: 8388608 kB\n", encoding="ascii")
        env_before, env_stat_before = self.env_file.read_bytes(), self.env_file.stat()
        config_before, config_stat_before = self.config_path.read_bytes(), self.config_path.stat()
        stdout, stderr = io.StringIO(), io.StringIO()
        with (
            self.forbid_non_preflight_probes(runner) as command_runner,
            mock.patch.object(load_resource_controller(), "allowed_cpu_ids", return_value=frozenset({0, 1})),
            mock.patch.object(runner.os, "sysconf", return_value=4096),
            contextlib.redirect_stdout(stdout),
            contextlib.redirect_stderr(stderr),
        ):
            result = runner.main(
                ["--preflight", "--env-file", str(self.env_file)],
                command_runner=command_runner,
                sleeper=self.make_sleeper(),
                proc_root=self.proc_root,
                cgroup_root=self.cgroup_root,
            )

        self.assertEqual(2, result)
        self.assertEqual("", stdout.getvalue())
        self.assertEqual("Preflight: ERROR\n", stderr.getvalue())
        self.assertNotIn("MemAvailable", stderr.getvalue())
        self.assert_safe_output(stdout.getvalue(), stderr.getvalue())
        self.assertEqual(env_before, self.env_file.read_bytes())
        self.assertEqual(env_stat_before.st_ino, self.env_file.stat().st_ino)
        self.assertEqual(env_stat_before.st_mtime_ns, self.env_file.stat().st_mtime_ns)
        self.assertEqual(config_before, self.config_path.read_bytes())
        self.assertEqual(config_stat_before.st_ino, self.config_path.stat().st_ino)
        self.assertEqual(config_stat_before.st_mtime_ns, self.config_path.stat().st_mtime_ns)

    def _runtime_cgroup_fixture(
        self,
        *,
        memory_high=None,
        memory_hard_limit=None,
        cpu_limit=0.5,
        process_cgroup_path=None,
    ):
        pid = 4242
        scope_path = f"/user.slice/libpod-{self.SYNTHETIC_CONTAINER_ID}.scope"
        relative_cgroup = process_cgroup_path or f"{scope_path}/peergos"
        proc_cgroup = self.proc_root / str(pid) / "cgroup"
        proc_cgroup.parent.mkdir(parents=True, exist_ok=True)
        proc_cgroup.write_text(f"0::{relative_cgroup}\n", encoding="ascii")
        (proc_cgroup.parent / "stat").write_text(
            f"{pid} (java process) S " + "0 " * 18 + "987\n", encoding="ascii",
        )

        scope_dir = self.cgroup_root / scope_path.lstrip("/")
        scope_dir.mkdir(parents=True, exist_ok=True)
        cgroup_dir = self.cgroup_root / relative_cgroup.lstrip("/")
        cgroup_dir.mkdir(parents=True, exist_ok=True)
        hard_limit = (
            self.SYNTHETIC_MEMORY_HARD_LIMIT
            if memory_hard_limit is None else memory_hard_limit
        )
        (cgroup_dir / "memory.max").write_text(
            f"{hard_limit}\n", encoding="ascii",
        )
        (cgroup_dir / "memory.current").write_text(f"{512 * MIB}\n", encoding="ascii")
        high_path = cgroup_dir / "memory.high"
        initial_high = self.HISTORIC_MEMORY_HIGH if memory_high is None else memory_high
        high_path.write_text(f"{initial_high}\n", encoding="ascii")
        (cgroup_dir / "memory.swap.max").write_text("0\n", encoding="ascii")
        (cgroup_dir / "cpu.max").write_text(
            f"{int(cpu_limit * 100000)} 100000\n", encoding="ascii",
        )
        (scope_dir / "memory.max").write_text(f"{hard_limit}\n", encoding="ascii")
        (scope_dir / "memory.current").write_text(f"{512 * MIB}\n", encoding="ascii")
        (scope_dir / "memory.high").write_text(f"{initial_high}\n", encoding="ascii")
        (scope_dir / "memory.swap.max").write_text("0\n", encoding="ascii")
        (scope_dir / "cpu.max").write_text(
            f"{int(cpu_limit * 100000)} 100000\n", encoding="ascii",
        )
        return pid, scope_dir, cgroup_dir, high_path

    def _apply_synthetic_memory_high(
        self,
        *,
        memory_high=None,
        memory_hard_limit=None,
        fail_memory_high_open=False,
        ignore_memory_high_write=False,
        container_running=True,
        initial_cpu_limit=0.5,
        podman_cpu_update_resets_memory_high=False,
        process_cgroup_path=None,
    ):
        controller = load_resource_controller()
        budget = load_resource_budget()
        pid, scope_dir, cgroup_dir, high_path = self._runtime_cgroup_fixture(
            memory_high=memory_high,
            memory_hard_limit=memory_hard_limit,
            cpu_limit=initial_cpu_limit,
            process_cgroup_path=process_cgroup_path,
        )
        hard_limit = (
            self.SYNTHETIC_MEMORY_HARD_LIMIT
            if memory_hard_limit is None else memory_hard_limit
        )
        targets = budget.ResourceTargets(
            memory_high_bytes=self.REQUESTED_MEMORY_HIGH,
            cpu_limit_cpus=0.5,
            cpu_floor_applied=False,
            memory_high_below_startup_minimum=False,
            memory_high_below_current=False,
        )
        calls = []

        def fake_command(args, **kwargs):
            command = list(args)
            calls.append((command, kwargs))
            if command[:3] == ["podman", "inspect", "--format"]:
                return subprocess.CompletedProcess(
                    command,
                    0,
                    stdout=f"{self.SYNTHETIC_CONTAINER_ID}|{str(container_running).lower()}|{pid}\n",
                    stderr="",
                )
            if command[:3] == ["systemctl", "--user", "show"]:
                return subprocess.CompletedProcess(
                    command,
                    0,
                    stdout=f"/user.slice/libpod-{self.SYNTHETIC_CONTAINER_ID}.scope\n",
                    stderr="",
                )
            if command[:2] == ["podman", "update"]:
                if podman_cpu_update_resets_memory_high:
                    high_path.write_text(
                        f"{self.HISTORIC_MEMORY_HIGH}\n", encoding="ascii",
                    )
                    (scope_dir / "memory.high").write_text(
                        f"{self.HISTORIC_MEMORY_HIGH}\n", encoding="ascii",
                    )
                    (cgroup_dir / "cpu.max").write_text("50000 100000\n", encoding="ascii")
                    (scope_dir / "cpu.max").write_text("50000 100000\n", encoding="ascii")
                return subprocess.CompletedProcess(
                    command,
                    0,
                    stdout="",
                    stderr="",
                )
            self.fail(f"unexpected mocked resource command: {command!r}")

        def apply_targets():
            return controller.apply_runtime_targets(
                self.SYNTHETIC_CONTAINER_ID,
                targets,
                hard_limit,
                1.0,
                command_runner=fake_command,
                page_size_bytes=4096,
                proc_root=self.proc_root,
                cgroup_root=self.cgroup_root,
            )

        try:
            if fail_memory_high_open:
                with mock.patch.object(
                    controller.os,
                    "open",
                    side_effect=PermissionError("synthetic cgroup write refusal"),
                ):
                    sample = apply_targets()
            elif ignore_memory_high_write:
                with mock.patch.object(
                    controller.os,
                    "write",
                    side_effect=lambda _descriptor, payload: len(payload),
                ):
                    sample = apply_targets()
            else:
                sample = apply_targets()
        except controller.ResourceBudgetError as error:
            return error, calls, None, high_path, cgroup_dir
        return None, calls, sample, high_path, cgroup_dir

    def test_runtime_controller_sets_cgroup_memory_high_and_verifies_exact_readback(self):
        error, calls, sample, high_path, cgroup_dir = self._apply_synthetic_memory_high()

        self.assertIsNone(error)
        self.assertIsNotNone(sample)
        self.assertEqual(self.REQUESTED_MEMORY_HIGH, sample.memory_high_bytes)
        self.assertEqual(self.REQUESTED_MEMORY_HIGH, sample.scope_memory_high_bytes)
        self.assertEqual(f"{self.REQUESTED_MEMORY_HIGH}\n", high_path.read_text(encoding="ascii"))
        scope_dir = cgroup_dir.parent
        self.assertEqual(
            f"{self.SYNTHETIC_MEMORY_HARD_LIMIT}\n",
            (cgroup_dir / "memory.max").read_text(encoding="ascii"),
            "the hard memory cap must remain unchanged",
        )
        self.assertEqual(
            "0\n",
            (cgroup_dir / "memory.swap.max").read_text(encoding="ascii"),
            "the zero swap cap must remain unchanged",
        )
        inspect_calls = [call for call in calls if call[0][:3] == ["podman", "inspect", "--format"]]
        scope_calls = [call for call in calls if call[0][:3] == ["systemctl", "--user", "show"]]
        self.assertTrue(inspect_calls, "the immutable container ID and init PID must be inspected")
        self.assertTrue(scope_calls, "the corresponding systemd scope must be validated")
        self.assertEqual(len(inspect_calls), len(scope_calls))
        self.assertTrue(all(
            call[0] == [
                "podman", "inspect", "--format", "{{.Id}}|{{.State.Running}}|{{.State.Pid}}",
                self.SYNTHETIC_CONTAINER_ID,
            ]
            for call in inspect_calls
        ))
        self.assertTrue(all(
            call[0] == [
                "systemctl", "--user", "show", "--property=ControlGroup", "--value",
                f"libpod-{self.SYNTHETIC_CONTAINER_ID}.scope",
            ]
            for call in scope_calls
        ))
        self.assertFalse(
            any(call[0][:2] == ["podman", "update"] for call in calls),
            "a high-only change must not invoke Podman update",
        )
        self.assertEqual(self.REQUESTED_MEMORY_HIGH, int((cgroup_dir / "memory.high").read_text(encoding="ascii")))
        self.assertEqual(self.REQUESTED_MEMORY_HIGH, int((scope_dir / "memory.high").read_text(encoding="ascii")))
        self.assertFalse(any(call[0][:3] == ["systemctl", "--user", "set-property"] for call in calls))
        self.assertFalse(any(
            argument in {"--memory", "--memory-reservation", "--memory-swap"}
            for call in calls for argument in call[0]
        ))
        self.assertNotIn(self.access_sentinel, repr(calls))
        self.assertNotIn(self.secret_sentinel, repr(calls))

    def test_runtime_controller_fails_closed_when_memory_high_cannot_be_written(self):
        error, calls, sample, high_path, _cgroup_dir = self._apply_synthetic_memory_high(
            fail_memory_high_open=True,
        )

        self.assertIsNone(sample)
        self.assertIsNotNone(error)
        self.assertEqual(
            f"{self.HISTORIC_MEMORY_HIGH}\n",
            high_path.read_text(encoding="ascii"),
            "failed write must preserve the prior cgroup value",
        )
        self.assertFalse(any(call[0][:2] == ["podman", "update"] for call in calls))
        self.assertNotIn("/sys/fs/cgroup", str(error))
        self.assertNotIn(self.SYNTHETIC_CONTAINER_ID, str(error))
        self.assertTrue(all("--memory-reservation" not in call[0] for call in calls))

    def test_runtime_controller_fails_closed_when_memory_high_readback_is_stale(self):
        error, calls, sample, high_path, _cgroup_dir = self._apply_synthetic_memory_high(
            ignore_memory_high_write=True,
        )

        self.assertIsNone(sample)
        self.assertIsNotNone(error)
        self.assertIn(str(self.REQUESTED_MEMORY_HIGH), str(error))
        self.assertIn(str(self.HISTORIC_MEMORY_HIGH), str(error))
        self.assertEqual(
            f"{self.HISTORIC_MEMORY_HIGH}\n",
            high_path.read_text(encoding="ascii"),
        )
        self.assertFalse(any(call[0][:2] == ["podman", "update"] for call in calls))

    def test_runtime_controller_fails_closed_when_process_cgroup_escapes_its_scope(self):
        escaped_path = (
            f"/user.slice/other.scope/libpod-{self.SYNTHETIC_CONTAINER_ID}.scope/peergos"
        )
        error, calls, sample, high_path, _cgroup_dir = self._apply_synthetic_memory_high(
            process_cgroup_path=escaped_path,
        )

        self.assertIsNone(sample)
        self.assertIsNotNone(error)
        self.assertEqual(
            f"{self.HISTORIC_MEMORY_HIGH}\n",
            high_path.read_text(encoding="ascii"),
            "a cgroup outside the inspected Podman scope must not be modified",
        )
        self.assertFalse(any(call[0][:2] == ["podman", "update"] for call in calls))
        self.assertNotIn(self.SYNTHETIC_CONTAINER_ID, str(error))

    def test_runtime_controller_fails_closed_when_inspection_reports_stopped_container(self):
        error, calls, sample, high_path, _cgroup_dir = self._apply_synthetic_memory_high(
            container_running=False,
        )

        self.assertIsNone(sample)
        self.assertIsNotNone(error)
        self.assertEqual(
            f"{self.HISTORIC_MEMORY_HIGH}\n",
            high_path.read_text(encoding="ascii"),
        )
        self.assertFalse(any(call[0][:2] == ["podman", "update"] for call in calls))
        self.assertNotIn(self.SYNTHETIC_CONTAINER_ID, str(error))

    def test_runtime_controller_accepts_a_target_increased_to_the_hard_cap(self):
        error, calls, sample, high_path, cgroup_dir = self._apply_synthetic_memory_high(
            memory_hard_limit=self.REQUESTED_MEMORY_HIGH,
        )

        self.assertIsNone(error)
        self.assertIsNotNone(sample)
        self.assertEqual(self.REQUESTED_MEMORY_HIGH, sample.memory_high_bytes)
        self.assertEqual(
            self.REQUESTED_MEMORY_HIGH,
            int((cgroup_dir / "memory.max").read_text(encoding="ascii")),
        )
        self.assertLessEqual(sample.memory_high_bytes, sample.memory_max_bytes)
        self.assertEqual("0\n", (cgroup_dir / "memory.swap.max").read_text(encoding="ascii"))
        self.assertEqual(f"{self.REQUESTED_MEMORY_HIGH}\n", high_path.read_text(encoding="ascii"))
        self.assertFalse(any(call[0][:2] == ["podman", "update"] for call in calls))

    def test_cpu_update_precedes_memory_high_write_when_podman_can_reset_the_leaf(self):
        error, calls, sample, high_path, cgroup_dir = self._apply_synthetic_memory_high(
            initial_cpu_limit=0.4,
            podman_cpu_update_resets_memory_high=True,
        )

        self.assertIsNone(error)
        self.assertIsNotNone(sample)
        self.assertEqual(self.REQUESTED_MEMORY_HIGH, sample.memory_high_bytes)
        self.assertEqual("50000 100000\n", (cgroup_dir / "cpu.max").read_text(encoding="ascii"))
        self.assertEqual(f"{self.REQUESTED_MEMORY_HIGH}\n", high_path.read_text(encoding="ascii"))
        self.assertEqual(
            f"{self.SYNTHETIC_MEMORY_HARD_LIMIT}\n",
            (cgroup_dir / "memory.max").read_text(encoding="ascii"),
        )
        self.assertEqual("0\n", (cgroup_dir / "memory.swap.max").read_text(encoding="ascii"))
        updates = [call for call in calls if call[0][:2] == ["podman", "update"]]
        self.assertEqual(1, len(updates))
        self.assertEqual(
            ["podman", "update", "--cpus", "0.500", self.SYNTHETIC_CONTAINER_ID],
            updates[0][0],
        )
        self.assertFalse(any(
            argument in {"--memory", "--memory-reservation", "--memory-swap"}
            for call in calls for argument in call[0]
        ))


class ControllerPressureRegressionTests(unittest.TestCase):
    """Exercise pressure handling without Podman, host metrics or cgroup access."""

    def setUp(self):
        self.controller = load_resource_controller()
        self.budget = load_resource_budget()
        self.container_id = "a" * 64

    def test_read_command_recovers_once_after_timeout(self):
        runner = mock.Mock(side_effect=[
            subprocess.TimeoutExpired("RAW_SECRET_SENTINEL", 15),
            subprocess.CompletedProcess([], 0, stdout="safe result", stderr=""),
        ])
        result = self.controller._run(["podman", "inspect", self.container_id], runner)
        self.assertEqual("safe result", result.stdout)
        self.assertEqual(2, runner.call_count)

    def test_repeated_read_failure_is_sanitized_and_fails_closed(self):
        runner = mock.Mock(side_effect=OSError("RAW_SECRET_SENTINEL"))
        with self.assertRaises(self.controller.ResourceBudgetError) as caught:
            self.controller._run(["podman", "inspect", self.container_id], runner)
        self.assertEqual(2, runner.call_count)
        message = str(caught.exception)
        self.assertIn("inspect", message.lower())
        self.assertNotIn("RAW_SECRET_SENTINEL", message)
        self.assertNotIn(self.container_id, message)

    def test_update_timeout_is_never_retried_because_outcome_is_unknown(self):
        runner = mock.Mock(side_effect=subprocess.TimeoutExpired("RAW_SECRET_SENTINEL", 15))
        with self.assertRaises(self.controller.ResourceBudgetError) as caught:
            self.controller._run(["podman", "update", "--cpus", "0.500", self.container_id], runner)
        self.assertEqual(1, runner.call_count)
        message = str(caught.exception)
        self.assertIn("update", message.lower())
        self.assertNotIn("RAW_SECRET_SENTINEL", message)
        self.assertNotIn(self.container_id, message)

    def test_memory_high_write_uses_nonblocking_and_no_follow_flags(self):
        with tempfile.TemporaryDirectory() as temporary:
            group = Path(temporary)
            (group / "memory.high").write_text("1000\n", encoding="ascii")
            with mock.patch.object(self.controller.os, "open", wraps=os.open) as open_file:
                self.assertEqual(2000, self.controller._write_memory_high(group, 2000))
            flags = open_file.call_args.args[1]
            self.assertEqual(os.O_WRONLY, flags & os.O_ACCMODE)
            for name in ("O_NONBLOCK", "O_NOFOLLOW", "O_CLOEXEC"):
                flag = getattr(os, name, 0)
                self.assertEqual(flag, flags & flag, name)

    def test_blocked_memory_high_write_fails_closed(self):
        with tempfile.TemporaryDirectory() as temporary:
            group = Path(temporary)
            (group / "memory.high").write_text("1000\n", encoding="ascii")
            with mock.patch.object(self.controller.os, "write", side_effect=BlockingIOError()), \
                    self.assertRaises(self.controller.ResourceBudgetError):
                self.controller._write_memory_high(group, 2000)
            self.assertEqual("1000\n", (group / "memory.high").read_text(encoding="ascii"))

    def test_small_cpu_increase_does_not_trigger_expensive_update(self):
        high = self.controller.align_memory_high_to_page(4 * GIB * 30 // 100, 4096)
        sample = self.controller.CgroupSample(
            2 * GIB, 512 * MIB, high, 0, 0.45, high,
        )
        # 0.85 * 2 * 30% = 0.51 CPUs. A small upward adjustment
        # should wait, while all hard controls remain checked by the sampler.
        with mock.patch.object(self.controller, "apply_runtime_targets") as apply:
            targets = self.controller.control_iteration(
                self.container_id, 4 * GIB, 0.85, 2.0, sample, 2 * GIB, 1.0,
                page_size_bytes=4096,
            )
        self.assertEqual(0.45, targets.cpu_limit_cpus)
        apply.assert_not_called()

    def test_cpu_decrease_is_applied_immediately_under_pressure(self):
        high = self.controller.align_memory_high_to_page(4 * GIB * 30 // 100, 4096)
        sample = self.controller.CgroupSample(
            2 * GIB, 512 * MIB, high, 0, 0.6, high,
        )
        with mock.patch.object(self.controller, "apply_runtime_targets") as apply:
            targets = self.controller.control_iteration(
                self.container_id, 4 * GIB, 0.8, 2.0, sample, 2 * GIB, 1.0,
                page_size_bytes=4096,
            )
        self.assertLessEqual(targets.cpu_limit_cpus, 0.48)
        self.assertLess(targets.cpu_limit_cpus, sample.cpu_limit_cpus)
        apply.assert_called_once()

    def test_deferred_cpu_increase_does_not_skip_memory_reconciliation(self):
        high = self.controller.align_memory_high_to_page(4 * GIB * 30 // 100, 4096)
        sample = self.controller.CgroupSample(
            2 * GIB, 512 * MIB, high - 4096, 0, 0.45, high - 4096,
        )
        with mock.patch.object(self.controller, "apply_runtime_targets") as apply:
            targets = self.controller.control_iteration(
                self.container_id, 4 * GIB, 0.85, 2.0, sample, 2 * GIB, 1.0,
                page_size_bytes=4096,
            )
        self.assertEqual(0.45, targets.cpu_limit_cpus)
        apply.assert_called_once()
        self.assertEqual(0.45, apply.call_args.args[1].cpu_limit_cpus)

    def test_compact_heap_respects_initial_high_and_hard_cap(self):
        settings = dict(
            idle_fraction=0.5, available_cpus=2.0,
            configured_memory_cap_bytes=1536 * MIB, configured_cpu_cap_cpus=2.0,
            minimum_memory_bytes=128 * MIB, minimum_cpu_cap_cpus=0.01,
            share_percent=30, memory_high_share_percent=15,
        )
        available = 1845 * MIB
        first = self.budget.compute_startup_budget(mem_available_bytes=available, **settings)
        second = self.budget.compute_startup_budget(mem_available_bytes=available, **settings)
        self.assertEqual(first, second)
        self.assertEqual(553 * MIB, first.memory_limit_bytes)
        self.assertEqual(276 * MIB, first.memory_high_bytes)
        self.assertEqual(207 * MIB, first.java_heap_bytes)
        self.assertLessEqual(first.java_heap_bytes, first.memory_limit_bytes // 2)
        self.assertLessEqual(first.java_heap_bytes, first.memory_high_bytes * 3 // 4)

    def test_reproducible_192_mib_profile_uses_bounded_initial_heap(self):
        budget = self.budget.compute_startup_budget(
            mem_available_bytes=1710 * MIB, idle_fraction=0.5, available_cpus=2.0,
            configured_memory_cap_bytes=1536 * MIB, configured_cpu_cap_cpus=2.0,
            minimum_memory_bytes=256 * MIB, minimum_cpu_cap_cpus=0.01,
            share_percent=30, memory_high_share_percent=15,
        )
        runner = load_runner()
        configured = "-Xms128m -Xmx768m -XX:ActiveProcessorCount=2"
        self.assertEqual(513 * MIB, budget.memory_limit_bytes)
        self.assertEqual(256 * MIB, budget.memory_high_bytes)
        self.assertEqual(192 * MIB, budget.java_heap_bytes)
        expected = "-Xms48m -Xmx192m -XX:ActiveProcessorCount=1"
        self.assertEqual(expected, runner._java_options_for_budget(configured, budget))
        self.assertEqual(expected, runner._java_options_for_budget(configured, budget))

    def test_compact_heap_minimum_is_reported_in_required_available(self):
        settings = dict(
            idle_fraction=0.5, available_cpus=2.0,
            configured_memory_cap_bytes=1536 * MIB, configured_cpu_cap_cpus=2.0,
            minimum_memory_bytes=128 * MIB, minimum_cpu_cap_cpus=0.01,
            share_percent=30, memory_high_share_percent=15,
        )
        assessment = self.budget.compute_startup_assessment(mem_available_bytes=500 * MIB, **settings)
        required = assessment.required_available_bytes
        self.assertFalse(assessment.ready)
        self.assertGreater(required, 500 * MIB)
        self.assertFalse(self.budget.compute_startup_assessment(
            mem_available_bytes=required - 1, **settings,
        ).ready)
        ready = self.budget.compute_startup_assessment(mem_available_bytes=required, **settings)
        self.assertTrue(ready.ready)
        self.assertGreaterEqual(ready.budget.java_heap_bytes, 64 * MIB)


class ControllerIdentityRegressionTests(unittest.TestCase):
    """Use synthetic proc and cgroup files to verify recovery boundaries."""

    SYNTHETIC_CONTAINER_ID = PeergosResourcePreflightTests.SYNTHETIC_CONTAINER_ID
    SYNTHETIC_MEMORY_HARD_LIMIT = PeergosResourcePreflightTests.SYNTHETIC_MEMORY_HARD_LIMIT
    HISTORIC_MEMORY_HIGH = PeergosResourcePreflightTests.HISTORIC_MEMORY_HIGH
    _runtime_cgroup_fixture = PeergosResourcePreflightTests._runtime_cgroup_fixture

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.proc_root = self.root / "proc"
        self.cgroup_root = self.root / "sys" / "fs" / "cgroup"

    def tearDown(self):
        self.temporary.cleanup()

    def run_pressure_loop(self, change=None, fail_update=False):
        controller = load_resource_controller()
        high = controller.align_memory_high_to_page(4 * GIB * 30 // 100, 4096)
        pid, scope, leaf, _ = self._runtime_cgroup_fixture(memory_high=high, cpu_limit=1.0)
        events = []
        phase = {"running": True, "sampled": False}

        def command(args, **kwargs):
            args = list(args)
            events.append((args, phase["sampled"]))
            if args[:2] == ["podman", "inspect"]:
                if not phase["running"]:
                    return subprocess.CompletedProcess(args, 0, stdout="false\n", stderr="")
                if phase["sampled"]:
                    raise subprocess.TimeoutExpired("synthetic inspect", 15)
                state = (f"{self.SYNTHETIC_CONTAINER_ID}|true|{pid}\n"
                         if "{{.Id}}|{{.State.Running}}|{{.State.Pid}}" in args else "true\n")
                return subprocess.CompletedProcess(args, 0, stdout=state, stderr="")
            if args[:3] == ["systemctl", "--user", "show"]:
                return subprocess.CompletedProcess(args, 0, stdout=f"/user.slice/libpod-{self.SYNTHETIC_CONTAINER_ID}.scope\n", stderr="")
            if args[:2] == ["podman", "update"] and fail_update:
                raise subprocess.TimeoutExpired("synthetic update", 15)
            if args[:3] == ["podman", "stop", "--time"]:
                phase["running"] = False
                return subprocess.CompletedProcess(args, 0, stdout="", stderr="")
            self.fail(f"unexpected synthetic command: {args!r}")

        def sleep(_seconds):
            phase["sampled"] = True
            if change:
                change(self.proc_root / str(pid), scope, leaf)

        with (
            mock.patch.object(controller, "allowed_cpu_ids", return_value=frozenset({0, 1, 2, 3})),
            mock.patch.object(controller, "read_cpu_snapshot", return_value={0: (100, 50)}),
            mock.patch.object(controller, "idle_fraction_between", return_value=1.0),
            mock.patch.object(controller, "read_mem_available_bytes", return_value=4 * GIB),
            mock.patch.object(controller, "effective_resource_envelope", return_value=(4 * GIB, 2.0 if fail_update else 4.0)),
            mock.patch.object(controller, "read_parent_cgroup_envelope", return_value=(None, 4.0)),
            mock.patch.object(controller, "_system_page_size_bytes", return_value=4096),
            mock.patch.object(controller.time, "sleep"),
        ):
            try:
                result = controller.run_controller(
                    self.SYNTHETIC_CONTAINER_ID, self.SYNTHETIC_MEMORY_HARD_LIMIT, 1.0, 30, 5,
                    self.root / "ready", command_runner=command, sleeper=sleep,
                    proc_root=self.proc_root, cgroup_root=self.cgroup_root, max_iterations=1,
                )
                error = None
            except controller.ResourceBudgetError as caught:
                result, error = None, caught
        return result, error, events, scope, leaf

    def test_verified_local_loop_survives_unavailable_inspect_without_blind_grace(self):
        result, error, events, _, _ = self.run_pressure_loop()
        self.assertIsNone(error)
        self.assertEqual(0, result)
        self.assertTrue(any(args[:2] == ["podman", "inspect"] for args, _ in events))
        self.assertFalse(any(args[:2] == ["podman", "inspect"] and sampled for args, sampled in events))
        self.assertFalse(any(args[:2] == ["podman", "stop"] for args, _ in events))

    def test_changed_identity_or_hard_limits_stop_only_owned_container(self):
        def change_start(pid, _scope, _leaf):
            (pid / "stat").write_text(f"{pid.name} (java process) S " + "0 " * 18 + "988\n", encoding="ascii")

        def change_cgroup(pid, _scope, _leaf):
            (pid / "cgroup").write_text("0::/another.scope/leaf\n", encoding="ascii")

        def change_memory(_pid, _scope, leaf):
            (leaf / "memory.max").write_text(f"{self.SYNTHETIC_MEMORY_HARD_LIMIT + 4096}\n", encoding="ascii")

        def change_swap(_pid, _scope, leaf):
            (leaf / "memory.swap.max").write_text("4096\n", encoding="ascii")

        def change_cpu(_pid, _scope, leaf):
            (leaf / "cpu.max").write_text("200000 100000\n", encoding="ascii")

        def missing_stat(pid, _scope, _leaf):
            (pid / "stat").unlink()

        def replaced_leaf(_pid, _scope, leaf):
            previous = leaf.with_name("old-leaf")
            leaf.rename(previous)
            leaf.mkdir()
            for entry in previous.iterdir():
                (leaf / entry.name).write_bytes(entry.read_bytes())

        for change in (change_start, change_cgroup, change_memory, change_swap, change_cpu, missing_stat, replaced_leaf):
            with self.subTest(change=change.__name__):
                ready = self.root / "ready"
                if ready.exists():
                    ready.unlink()
                result, error, events, _, _ = self.run_pressure_loop(change)
                self.assertIsNone(result)
                self.assertIsNotNone(error)
                stops = [args for args, _ in events if args[:2] == ["podman", "stop"]]
                self.assertEqual([["podman", "stop", "--time", "10", self.SYNTHETIC_CONTAINER_ID]], stops)

    def test_uncertain_cpu_update_is_not_retried_and_stops(self):
        result, error, events, _, _ = self.run_pressure_loop(fail_update=True)
        self.assertIsNone(result)
        self.assertIsNotNone(error)
        self.assertIn("outcome is unknown", str(error))
        updates = [args for args, _ in events if args[:2] == ["podman", "update"]]
        stops = [args for args, _ in events if args[:2] == ["podman", "stop"]]
        self.assertEqual(1, len(updates))
        self.assertEqual([["podman", "stop", "--time", "10", self.SYNTHETIC_CONTAINER_ID]], stops)

    def test_two_startup_inspect_timeouts_do_not_authorize_unverified_identity(self):
        controller = load_resource_controller()
        calls = []
        stopped = False

        def command(args, **kwargs):
            nonlocal stopped
            calls.append(list(args))
            if args[:2] == ["podman", "inspect"]:
                if stopped:
                    return subprocess.CompletedProcess(args, 0, stdout="false\n", stderr="")
                raise subprocess.TimeoutExpired("synthetic inspect", 15)
            if args[:2] == ["podman", "stop"]:
                stopped = True
                return subprocess.CompletedProcess(args, 0, stdout="", stderr="")
            self.fail(f"unexpected synthetic command: {args!r}")

        ready = self.root / "ready"
        with mock.patch.object(controller.time, "sleep"), mock.patch.object(
            controller, "allowed_cpu_ids", return_value=frozenset({0}),
        ), self.assertRaises(controller.ResourceBudgetError):
            controller.run_controller(self.SYNTHETIC_CONTAINER_ID, self.SYNTHETIC_MEMORY_HARD_LIMIT,
                                      1.0, 30, 5, ready, command_runner=command,
                                      proc_root=self.proc_root, cgroup_root=self.cgroup_root)
        self.assertFalse(ready.exists())
        self.assertTrue(stopped)
        self.assertEqual(2, sum(args[:2] == ["podman", "inspect"] for args in calls[:calls.index(
            ["podman", "stop", "--time", "10", self.SYNTHETIC_CONTAINER_ID]
        )]))


if __name__ == "__main__":
    unittest.main()
