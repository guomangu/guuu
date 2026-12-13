"""Hermetic CLI tests for the Peergos resource-only preflight."""

from __future__ import annotations

import contextlib
import io
import socket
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


if __name__ == "__main__":
    unittest.main()
