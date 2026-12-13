"""Mocked regression checks for the guarded Peergos Podman runner."""

from __future__ import annotations

import contextlib
import importlib.util
import io
import os
import socket
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock


PROJECT_ROOT = Path(__file__).resolve().parents[2]
RUNNER_PATH = PROJECT_ROOT / "tools" / "run_peergos_podman.py"


def load_runner():
    if not RUNNER_PATH.is_file():
        raise AssertionError(f"Peergos Podman runner is missing: {RUNNER_PATH}")
    spec = importlib.util.spec_from_file_location("run_peergos_podman", RUNNER_PATH)
    if spec is None or spec.loader is None:
        raise AssertionError(f"Could not load Podman runner at {RUNNER_PATH}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class HermeticRunnerTestCase(unittest.TestCase):
    """Prevent synthetic tests from reaching real processes or sockets."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls._forbidden_calls = []

        def forbidden(kind):
            def reject(*args, **kwargs):
                cls._forbidden_calls.append((kind, args, kwargs))
                raise AssertionError(f"real {kind} is forbidden in runner unit tests")

            return reject

        cls._guards = []
        for module, names, kind in (
            (subprocess, ("Popen", "run", "call", "check_call", "check_output"), "process"),
            (socket, ("socket", "socketpair", "create_connection", "create_server",
                      "getaddrinfo", "getnameinfo", "gethostbyname", "gethostbyaddr"), "socket"),
            (os, ("system", "popen", "fork", "forkpty", "posix_spawn"), "process"),
        ):
            for name in names:
                if hasattr(module, name):
                    patcher = mock.patch.object(module, name, new=forbidden(kind))
                    patcher.start()
                    cls._guards.append(patcher)

    @classmethod
    def tearDownClass(cls):
        try:
            for patcher in reversed(cls._guards):
                patcher.stop()
            if cls._forbidden_calls:
                raise AssertionError(f"forbidden host calls were attempted: {cls._forbidden_calls!r}")
        finally:
            super().tearDownClass()


class PeergosPodmanRunnerTests(HermeticRunnerTestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.data_dir = self.root / "peergos-data"
        self.env_file = self.root / ".env.synthetic"
        self.access_sentinel = "ACCESS_SENTINEL_RUNNER_TEST_ONLY"
        self.secret_sentinel = "SECRET_SENTINEL_RUNNER_TEST_ONLY"
        self.write_env()

    def tearDown(self):
        self.temporary.cleanup()

    def env_text(self, replacements=None):
        values = {
            "S3_BUCKET": "bucket-runner-test-only",
            "S3_REGION": "region-test-1",
            "S3_ENDPOINT": "https://s3.invalid.example",
            "S3_ACCESS_KEY": self.access_sentinel,
            "S3_SECRET_KEY": self.secret_sentinel,
            "PEERGOS_DOMAIN": "example.invalid",
            "PEERGOS_IMAGE": "registry.invalid/peergos:synthetic-tag",
            "PEERGOS_MEMORY_LIMIT": "1536m",
            "PEERGOS_MEMORY_SWAP_LIMIT": "2g",
            "PEERGOS_CPU_LIMIT": "2",
            "PEERGOS_DATA_DIR": str(self.data_dir),
            "JAVA_TOOL_OPTIONS": "-Xms128m -Xmx768m -XX:ActiveProcessorCount=2",
            "PEERGOS_WEB_PUBLISHED_HOST": "10.8.0.4",
            "PEERGOS_WEB_PUBLISHED_PORT": "8888",
            "PUBLIC_BIND_HOST": "127.0.0.1",
            "PEERGOS_P2P_PUBLISHED_PORT": "14001",
        }
        values.update(replacements or {})
        return "".join(f"{key}={value}\n" for key, value in values.items())

    def write_env(self, replacements=None):
        self.env_file.write_text(self.env_text(replacements), encoding="utf-8")

    def make_config(self, mode=0o600):
        self.data_dir.mkdir(parents=True, exist_ok=True)
        config_path = self.data_dir / "config"
        config_path.write_text("synthetic config only\n", encoding="utf-8")
        config_path.chmod(mode)
        return config_path

    @staticmethod
    def completed(returncode=0, stdout="", stderr=""):
        return subprocess.CompletedProcess(args=[], returncode=returncode, stdout=stdout, stderr=stderr)

    def port_values(self, replacements=None):
        values = {
            "PEERGOS_WEB_PUBLISHED_HOST": "192.0.2.10",
            "PEERGOS_WEB_PUBLISHED_PORT": "18888",
            "PUBLIC_BIND_HOST": "127.0.0.1",
            "PEERGOS_P2P_PUBLISHED_PORT": "14001",
        }
        values.update(replacements or {})
        return values

    def run_mocked_port_check(self, tcp_output="", udp_output="", values=None, command_runner=None, runner=None):
        runner = runner or load_runner()
        calls = []

        if command_runner is None:
            def fake_command_runner(args, **kwargs):
                calls.append((list(args), kwargs))
                if args == ["ss", "-H", "-ltn"]:
                    return self.completed(stdout=tcp_output)
                if args == ["ss", "-H", "-lun"]:
                    return self.completed(stdout=udp_output)
                self.fail(f"Unexpected command in mocked port check: {args!r}")

            command_runner = fake_command_runner

        def fake_getaddrinfo(host, *_args, **_kwargs):
            family = runner.socket.AF_INET6 if ":" in host else runner.socket.AF_INET
            return [(family, runner.socket.SOCK_STREAM, runner.socket.IPPROTO_TCP, "", (host, 0))]

        with mock.patch.object(runner.socket, "getaddrinfo", side_effect=fake_getaddrinfo):
            runner._assert_ports_free(values or self.port_values(), command_runner=command_runner)
        return calls

    def test_parse_size_accepts_binary_units_and_rejects_ambiguous_values(self):
        runner = load_runner()
        self.assertEqual(1536 * 1024**2, runner.parse_size("1536m"))
        self.assertEqual(2 * 1024**3, runner.parse_size("2G"))
        self.assertEqual(512, runner.parse_size("512b"))
        for value in ("", "0", "-1g", "+1g", "1.5g", "1 gb", "1g extra", "1p"):
            with self.subTest(value=value), self.assertRaises(runner.RunnerError):
                runner.parse_size(value)

    def test_port_check_rejects_an_active_tcp_listener_on_requested_host_and_port(self):
        runner = load_runner()
        tcp_output = "LISTEN 0 128 192.0.2.10:18888 0.0.0.0:*\n"
        with self.assertRaises(runner.RunnerError):
            self.run_mocked_port_check(tcp_output=tcp_output, runner=runner)

    def test_port_check_rejects_an_active_listener_on_the_private_api_mapping(self):
        runner = load_runner()
        values = self.port_values({
            "PEERGOS_API_PUBLISHED_HOST": "10.8.0.4",
            "PEERGOS_API_PUBLISHED_PORT": "3333",
        })
        tcp_output = "LISTEN 0 128 10.8.0.4:3333 0.0.0.0:*\n"
        with self.assertRaises(runner.RunnerError):
            self.run_mocked_port_check(tcp_output=tcp_output, values=values, runner=runner)

    def test_port_check_ignores_time_wait_and_accepts_a_closed_port(self):
        # TIME_WAIT is not a listener. The `ss -l` query normally omits it;
        # this synthetic row ensures the parser does not treat it as occupied.
        tcp_output = "TIME-WAIT 0 0 192.0.2.10:18888 192.0.2.20:40000\n"
        calls = self.run_mocked_port_check(tcp_output=tcp_output)
        self.assertEqual(
            {("ss", "-H", "-ltn"), ("ss", "-H", "-lun")},
            {tuple(args) for args, _kwargs in calls},
        )

    def test_port_check_rejects_wildcard_listener_for_specific_host_binding(self):
        runner = load_runner()
        tcp_output = "LISTEN 0 128 0.0.0.0:18888 0.0.0.0:*\n"
        with self.assertRaises(runner.RunnerError):
            self.run_mocked_port_check(tcp_output=tcp_output, runner=runner)

    def test_port_check_rejects_specific_listener_when_requested_binding_is_wildcard(self):
        runner = load_runner()
        values = self.port_values({"PUBLIC_BIND_HOST": "0.0.0.0"})
        tcp_output = "LISTEN 0 128 198.51.100.20:14001 0.0.0.0:*\n"
        with self.assertRaises(runner.RunnerError):
            self.run_mocked_port_check(tcp_output=tcp_output, values=values, runner=runner)

    def test_port_check_ignores_listener_on_different_specific_address(self):
        tcp_output = "LISTEN 0 128 198.51.100.20:18888 0.0.0.0:*\n"
        self.run_mocked_port_check(tcp_output=tcp_output)

    def test_port_check_rejects_udp_listener_from_ss_udp_table(self):
        runner = load_runner()
        udp_output = "UNCONN 0 0 0.0.0.0:14001 0.0.0.0:*\n"
        with self.assertRaises(runner.RunnerError):
            self.run_mocked_port_check(udp_output=udp_output, runner=runner)

    def test_port_check_fails_closed_if_ss_is_missing_or_returns_error(self):
        runner = load_runner()
        for failure in (FileNotFoundError("ss missing"), self.completed(returncode=1)):
            with self.subTest(failure=type(failure).__name__), self.assertRaises(runner.RunnerError):
                def command_runner(_args, **_kwargs):
                    if isinstance(failure, BaseException):
                        raise failure
                    return failure

                self.run_mocked_port_check(command_runner=command_runner, runner=runner)

    def test_port_check_fails_closed_on_malformed_ss_output(self):
        runner = load_runner()
        with self.assertRaises(runner.RunnerError):
            self.run_mocked_port_check(tcp_output="LISTEN malformed output\n", runner=runner)

    def test_ss_parser_preserves_interface_scopes_in_observed_endpoint_forms(self):
        runner = load_runner()
        cases = (
            ("[fe80::1234]%wlo1:14001", ("fe80::1234%wlo1", 14001)),
            ("[fe80::1234%wlo1]:14001", ("fe80::1234%wlo1", 14001)),
            ("192.0.2.10%wlo1:14001", ("192.0.2.10%wlo1", 14001)),
        )
        for endpoint, expected in cases:
            with self.subTest(endpoint=endpoint):
                self.assertEqual(expected, runner._parse_ss_local_endpoint(endpoint))

    def test_interface_scoped_udp_listener_collides_only_on_its_configured_port(self):
        runner = load_runner()
        values = self.port_values(
            {
                "PUBLIC_BIND_HOST": "0.0.0.0",
                "PEERGOS_P2P_PUBLISHED_PORT": "14001",
            }
        )
        listener = "UNCONN 0 0 192.0.2.10%wlo1:{port} 0.0.0.0:*\n"

        with self.assertRaises(runner.RunnerError):
            self.run_mocked_port_check(udp_output=listener.format(port=14001), values=values, runner=runner)

        self.run_mocked_port_check(udp_output=listener.format(port=14002), values=values)

    def test_scoped_ipv6_udp_listener_matches_configured_host_and_port(self):
        runner = load_runner()
        values = self.port_values(
            {
                "PUBLIC_BIND_HOST": "fe80::1234%wlo1",
                "PEERGOS_P2P_PUBLISHED_PORT": "4001",
            }
        )
        listener = "UNCONN 0 0 [fe80::1234]%wlo1:{port} [::]:*\n"

        with self.assertRaises(runner.RunnerError):
            self.run_mocked_port_check(udp_output=listener.format(port=4001), values=values, runner=runner)

        self.run_mocked_port_check(udp_output=listener.format(port=4002), values=values)

    def test_ss_parser_rejects_malformed_or_invalid_interface_scopes(self):
        runner = load_runner()
        malformed = (
            "[fe80::1234%]:14001",
            "[fe80::1234]%wlo!1:14001",
            "[fe80::1234%wlo1%wlo2]:14001",
            "192.0.2.10%wlo!1:14001",
            "192.0.2.10%wlo1:not-a-port",
        )
        for endpoint in malformed:
            with self.subTest(endpoint=endpoint), self.assertRaises(runner.RunnerError):
                runner._parse_ss_local_endpoint(endpoint)

    def test_run_argv_contains_only_allowlisted_runtime_values_and_resource_caps(self):
        runner = load_runner()
        builder = runner._load_builder()
        values = builder.parse_env(self.env_file)
        config_path = builder.build(env_file=self.env_file)

        command = runner.build_run_command(values, config_path)
        self.assertEqual("1536m", command[command.index("--memory") + 1])
        self.assertEqual("2g", command[command.index("--memory-swap") + 1])
        self.assertEqual("2", command[command.index("--cpus") + 1])
        self.assertEqual("guuu-peergos-runtime-test", command[command.index("--name") + 1])
        env_pairs = [command[index + 1] for index, value in enumerate(command[:-1]) if value == "--env"]
        self.assertEqual(
            ["PEERGOS_PATH=/opt/peergos/data", "JAVA_TOOL_OPTIONS=-Xms128m -Xmx768m -XX:ActiveProcessorCount=2"],
            env_pairs,
        )
        volume_arguments = [
            command[index + 1]
            for index, value in enumerate(command[:-1])
            if value == "--volume"
        ]
        self.assertEqual(
            [f"{self.data_dir.resolve()}:/opt/peergos/data:rw,Z"],
            volume_arguments,
        )
        published = [
            command[index + 1]
            for index, value in enumerate(command[:-1])
            if value == "--publish"
        ]
        self.assertIn("10.8.0.4:8888:8000/tcp", published)
        self.assertIn("10.8.0.4:3333:8000/tcp", published)
        self.assertEqual(
            2,
            sum(value.endswith(":8000/tcp") for value in published),
            "web and API publications must both target the same Peergos listener",
        )
        rendered = repr(command)
        self.assertNotIn(self.access_sentinel, rendered)
        self.assertNotIn(self.secret_sentinel, rendered)
        self.assertNotIn("S3_ACCESS_KEY", rendered)
        self.assertNotIn("S3_SECRET_KEY", rendered)

    def test_container_name_override_is_used_for_run_command(self):
        runner = load_runner()
        builder = runner._load_builder()
        selected_name = "guuu-cycle74-isolated"
        self.write_env({"PEERGOS_CONTAINER_NAME": selected_name})
        values = builder.parse_env(self.env_file)
        config_path = builder.build(env_file=self.env_file)

        command = runner.build_run_command(values, config_path)
        self.assertEqual(selected_name, command[command.index("--name") + 1])

    def test_invalid_container_name_is_rejected_before_any_podman_command(self):
        runner = load_runner()
        invalid_names = (
            "",
            "bad/name",
            "bad name",
            "-leading-punctuation",
            "x" * 64,
        )
        for invalid_name in invalid_names:
            with self.subTest(invalid_name=invalid_name):
                self.write_env({"PEERGOS_CONTAINER_NAME": invalid_name})
                command = mock.Mock(side_effect=AssertionError("invalid name must fail before Podman"))
                stdout = io.StringIO()
                stderr = io.StringIO()
                with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                    result = runner.main(["--env-file", str(self.env_file)], command_runner=command)

                self.assertEqual(2, result)
                command.assert_not_called()
                self.assertIn("PEERGOS_CONTAINER_NAME", stderr.getvalue())
                self.assertNotIn(self.access_sentinel, stdout.getvalue() + stderr.getvalue())
                self.assertNotIn(self.secret_sentinel, stdout.getvalue() + stderr.getvalue())
                self.assertFalse((self.data_dir / "config").exists())

    def test_api_publication_can_be_overridden_without_changing_internal_peergos_route(self):
        runner = load_runner()
        builder = runner._load_builder()
        self.write_env({
            "PEERGOS_API_PUBLISHED_HOST": "192.0.2.44",
            "PEERGOS_API_PUBLISHED_PORT": "13333",
        })
        values = builder.parse_env(self.env_file)
        config_path = builder.build(env_file=self.env_file)

        command = runner.build_run_command(values, config_path)
        publications = [
            command[index + 1]
            for index, value in enumerate(command[:-1])
            if value == "--publish"
        ]
        self.assertIn("10.8.0.4:8888:8000/tcp", publications)
        self.assertIn("192.0.2.44:13333:8000/tcp", publications)
        self.assertEqual(2, sum(value.endswith(":8000/tcp") for value in publications))
        self.assertNotIn("api.guuu.fr", repr(command))
        self.assertNotIn("preview_api.py", repr(command))

    def test_api_web_and_p2p_tcp_binding_collisions_are_rejected(self):
        runner = load_runner()
        builder = runner._load_builder()
        base = builder.parse_env(self.env_file)
        config_path = self.make_config()
        collisions = (
            # Two HTTP aliases cannot claim the same host socket.
            {
                "PEERGOS_API_PUBLISHED_HOST": "10.8.0.4",
                "PEERGOS_API_PUBLISHED_PORT": "8888",
            },
            # API TCP cannot reuse the P2P TCP binding.
            {
                "PEERGOS_API_PUBLISHED_HOST": "127.0.0.1",
                "PEERGOS_API_PUBLISHED_PORT": "14001",
            },
            # IPv4 wildcard overlaps a specific IPv4 address on that port.
            {
                "PEERGOS_API_PUBLISHED_HOST": "0.0.0.0",
                "PEERGOS_API_PUBLISHED_PORT": "14001",
            },
            # Hostname pairs are conservatively considered overlapping.
            {
                "PEERGOS_API_PUBLISHED_HOST": "api.invalid.example",
                "PEERGOS_API_PUBLISHED_PORT": "14001",
                "PUBLIC_BIND_HOST": "p2p.invalid.example",
            },
        )
        for overrides in collisions:
            with self.subTest(overrides=overrides):
                values = dict(base)
                values.update(overrides)
                with self.assertRaises(runner.RunnerError):
                    runner.build_run_command(values, config_path)

    def test_distinct_ip_bindings_on_same_port_do_not_conflict(self):
        runner = load_runner()
        builder = runner._load_builder()
        values = builder.parse_env(self.env_file)
        values.update({
            "PEERGOS_API_PUBLISHED_HOST": "192.0.2.44",
            "PEERGOS_API_PUBLISHED_PORT": "14001",
        })
        config_path = self.make_config()

        command = runner.build_run_command(values, config_path)
        self.assertIn("192.0.2.44:14001:8000/tcp", command)
        self.assertIn("127.0.0.1:14001:4001/tcp", command)

    def test_api_preview_is_never_started_by_peergos_runner(self):
        runner = load_runner()
        calls = []
        process_envs = []

        def fake_command(args, **kwargs):
            calls.append(list(args))
            process_envs.append(dict(kwargs.get("env", {})))
            if args[:3] == ["podman", "info", "--format"]:
                return self.completed(stdout="true v2\n")
            if args[:3] == ["podman", "run", "--rm"]:
                return self.completed(stdout="1610612736\n536870912\n200000 100000\n")
            if args[:3] == ["podman", "container", "exists"]:
                return self.completed(returncode=1)
            if args[:3] == ["podman", "run", "--detach"]:
                return self.completed(stdout="synthetic-container-id\n")
            if args[:3] == ["podman", "exec", runner.CONTAINER_NAME]:
                return self.completed(stdout="1610612736\n536870912\n200000 100000\n")
            self.fail("unexpected mocked command")

        stdout = io.StringIO()
        stderr = io.StringIO()
        with (
            mock.patch.object(runner, "_assert_ports_free"),
            mock.patch.object(runner, "check_resource_gate"),
            contextlib.redirect_stdout(stdout),
            contextlib.redirect_stderr(stderr),
        ):
            result = runner.main(
                ["--env-file", str(self.env_file)],
                command_runner=fake_command,
                sleeper=lambda _seconds: None,
            )

        self.assertEqual(0, result, stderr.getvalue())
        rendered_calls = repr(calls)
        self.assertNotIn("preview_api.py", rendered_calls)
        self.assertNotIn("preview_api", rendered_calls)
        self.assertEqual(1, sum(call[:3] == ["podman", "run", "--detach"] for call in calls))
        start = next(call for call in calls if call[:3] == ["podman", "run", "--detach"])
        self.assertIn("10.8.0.4:8888:8000/tcp", start)
        self.assertIn("10.8.0.4:3333:8000/tcp", start)
        self.assertNotIn(self.access_sentinel, rendered_calls)
        self.assertNotIn(self.secret_sentinel, rendered_calls)
        self.assertNotIn(self.access_sentinel, stdout.getvalue() + stderr.getvalue())
        self.assertNotIn(self.secret_sentinel, stdout.getvalue() + stderr.getvalue())
        for process_env in process_envs:
            self.assertTrue(set(process_env).issubset(runner.SAFE_PROCESS_ENV))
            self.assertFalse(any(key.startswith("S3_") for key in process_env))
            self.assertNotIn(self.access_sentinel, repr(process_env))
            self.assertNotIn(self.secret_sentinel, repr(process_env))

    def test_dry_run_uses_synthetic_env_and_never_exposes_s3_values(self):
        runner = load_runner()
        builder = runner._load_builder()
        config_path = builder.build(env_file=self.env_file)
        before = (config_path.read_bytes(), config_path.stat().st_mode, config_path.stat().st_ino)
        calls = []
        process_envs = []

        def fake_command(args, **kwargs):
            calls.append(list(args))
            process_envs.append(dict(kwargs.get("env", {})))
            if args[:3] == ["podman", "info", "--format"]:
                return self.completed(stdout="true v2\n")
            self.fail("dry-run may inspect Podman but must never start a container")

        stdout = io.StringIO()
        stderr = io.StringIO()
        with (
            mock.patch.object(runner, "_assert_ports_free", side_effect=runner.RunnerError("synthetic port collision")) as port_check,
            contextlib.redirect_stdout(stdout),
            contextlib.redirect_stderr(stderr),
        ):
            result = runner.main(
                ["--env-file", str(self.env_file), "--dry-run"],
                command_runner=fake_command,
            )

        self.assertEqual(0, result)
        self.assertFalse(port_check.called, "dry-run must tolerate the preview port collision")
        self.assertTrue(calls)
        self.assertFalse(any(call[:2] == ["podman", "run"] for call in calls))
        after = (config_path.read_bytes(), config_path.stat().st_mode, config_path.stat().st_ino)
        self.assertEqual(before, after, "dry-run must leave existing config bytes and inode unchanged")
        self.assertEqual(0o600, config_path.stat().st_mode & 0o777)
        combined = stdout.getvalue() + stderr.getvalue()
        self.assertNotIn(self.access_sentinel, combined)
        self.assertNotIn(self.secret_sentinel, combined)
        self.assertNotIn("S3_ACCESS_KEY", combined)
        self.assertNotIn("S3_SECRET_KEY", combined)
        self.assertIn("--memory-swap 2g", stdout.getvalue())
        self.assertIn("10.8.0.4:8888:8000/tcp", stdout.getvalue())
        for process_env in process_envs:
            self.assertTrue(set(process_env).issubset(runner.SAFE_PROCESS_ENV))
            self.assertFalse(any(key.startswith("S3_") for key in process_env))
            self.assertNotIn(self.access_sentinel, repr(process_env))
            self.assertNotIn(self.secret_sentinel, repr(process_env))

    def test_dry_run_rejects_missing_or_unsynchronized_config_without_creating_or_rewriting(self):
        runner = load_runner()
        command = mock.Mock(side_effect=AssertionError("dry-run must not contact Podman"))
        stdout = io.StringIO()
        stderr = io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            result = runner.main(["--env-file", str(self.env_file), "--dry-run"], command_runner=command)
        self.assertEqual(2, result)
        self.assertFalse((self.data_dir / "config").exists(), "dry-run must never create config")
        command.assert_not_called()

        builder = runner._load_builder()
        config_path = builder.build(env_file=self.env_file)
        original = config_path.read_text(encoding="utf-8")
        config_path.write_text(original.replace("bucket-runner-test-only", "stale-bucket"), encoding="utf-8")
        config_path.chmod(0o600)
        stale = config_path.read_bytes()
        stdout = io.StringIO()
        stderr = io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            result = runner.main(["--env-file", str(self.env_file), "--dry-run"], command_runner=command)
        self.assertEqual(2, result)
        self.assertEqual(stale, config_path.read_bytes(), "dry-run must report stale config without repairing it")
        command.assert_not_called()

    def test_memory_swap_must_be_at_least_memory(self):
        runner = load_runner()
        builder = runner._load_builder()
        values = builder.parse_env(self.env_file)
        values["PEERGOS_MEMORY_SWAP_LIMIT"] = "1g"
        config_path = self.make_config()
        with self.assertRaisesRegex(runner.RunnerError, "at least"):
            runner.build_run_command(values, config_path)

    def test_runner_rejects_missing_or_insecure_config(self):
        runner = load_runner()
        builder = runner._load_builder()
        values = builder.parse_env(self.env_file)
        missing = self.data_dir / "missing-config"
        with self.assertRaisesRegex(runner.RunnerError, "missing or unsafe"):
            runner.build_run_command(values, missing)

        insecure = self.make_config(mode=0o644)
        with self.assertRaisesRegex(runner.RunnerError, "mode 0600"):
            runner.build_run_command(values, insecure)

    def test_runner_rejects_invalid_memory_cpu_image_and_java_options(self):
        runner = load_runner()
        builder = runner._load_builder()
        base = builder.parse_env(self.env_file)
        config_path = self.make_config()
        invalid_settings = (
            ("PEERGOS_MEMORY_LIMIT", "1.5g"),
            ("PEERGOS_MEMORY_SWAP_LIMIT", "not-a-size"),
            ("PEERGOS_CPU_LIMIT", "0"),
            ("PEERGOS_CPU_LIMIT", "2; touch /tmp/unexpected"),
            ("PEERGOS_IMAGE", "registry.invalid/peergos:latest extra"),
            ("JAVA_TOOL_OPTIONS", "-Xmx768m -Dunsafe=value"),
        )
        for key, value in invalid_settings:
            with self.subTest(key=key, value=value):
                values = dict(base)
                values[key] = value
                with self.assertRaises(runner.RunnerError):
                    runner.build_run_command(values, config_path)

    def test_cgroup_verification_reads_memory_swap_and_cpu_files(self):
        runner = load_runner()
        command = mock.Mock(return_value=self.completed(stdout="1610612736\n536870912\n200000 100000\n"))

        result = runner.verify_cgroup_limits(
            "synthetic-peergos",
            1536 * 1024**2,
            2 * 1024**3,
            2.0,
            command_runner=command,
        )

        self.assertTrue(result)
        args = command.call_args.args[0]
        self.assertIn("/sys/fs/cgroup/memory.max", args)
        self.assertIn("/sys/fs/cgroup/memory.swap.max", args)
        self.assertIn("/sys/fs/cgroup/cpu.max", args)
        self.assertEqual("cat", args[3])

    def test_cgroup_mismatch_or_unreadable_values_fail_closed(self):
        runner = load_runner()
        responses = (
            "1073741824\n536870912\n200000 100000\n",
            "1610612736\n1073741824\n200000 100000\n",
            "1610612736\n536870912\n300000 100000\n",
            "max\n536870912\n200000 100000\n",
        )
        for response in responses:
            with self.subTest(response=response), self.assertRaises(runner.RunnerError):
                runner.verify_cgroup_limits(
                    "synthetic-peergos",
                    1536 * 1024**2,
                    2 * 1024**3,
                    2.0,
                    command_runner=mock.Mock(return_value=self.completed(stdout=response)),
                )

        with self.assertRaises(runner.RunnerError):
            runner.verify_cgroup_limits(
                "synthetic-peergos",
                1536 * 1024**2,
                2 * 1024**3,
                2.0,
                command_runner=mock.Mock(return_value=self.completed(returncode=1)),
            )

    def test_image_cgroup_preflight_runs_before_config_and_server_without_secrets_or_mounts(self):
        runner = load_runner()
        calls = []
        process_envs = []

        def fake_command(args, **kwargs):
            calls.append(list(args))
            process_envs.append(dict(kwargs.get("env", {})))
            if args[:3] == ["podman", "info", "--format"]:
                return self.completed(stdout="true v2\n")
            if args[:3] == ["podman", "run", "--rm"]:
                self.assertFalse((self.data_dir / "config").exists(), "S3 config must not exist during isolated probe")
                return self.completed(stdout="1610612736\n536870912\n200000 100000\n")
            if args[:3] == ["podman", "container", "exists"]:
                return self.completed(returncode=1)
            if args[:3] == ["podman", "run", "--detach"]:
                self.assertTrue((self.data_dir / "config").is_file(), "config is generated after successful probe")
                return self.completed(stdout="synthetic-container-id\n")
            if args[:3] == ["podman", "exec", runner.CONTAINER_NAME]:
                return self.completed(stdout="1610612736\n536870912\n200000 100000\n")
            self.fail("unexpected mocked command")

        stdout = io.StringIO()
        stderr = io.StringIO()
        with (
            mock.patch.object(runner, "_assert_ports_free"),
            mock.patch.object(runner, "check_resource_gate"),
            contextlib.redirect_stdout(stdout),
            contextlib.redirect_stderr(stderr),
        ):
            result = runner.main(
                ["--env-file", str(self.env_file)],
                command_runner=fake_command,
                sleeper=lambda _seconds: None,
            )

        self.assertEqual(0, result, stderr.getvalue())
        probe_index = next(index for index, call in enumerate(calls) if call[:3] == ["podman", "run", "--rm"])
        server_index = next(index for index, call in enumerate(calls) if call[:3] == ["podman", "run", "--detach"])
        self.assertLess(probe_index, server_index)
        probe = calls[probe_index]
        self.assertIn("--pull=never", probe)
        self.assertEqual("none", probe[probe.index("--network") + 1])
        self.assertEqual("1536m", probe[probe.index("--memory") + 1])
        self.assertEqual("2g", probe[probe.index("--memory-swap") + 1])
        self.assertEqual("2", probe[probe.index("--cpus") + 1])
        self.assertEqual("cat", probe[probe.index("--entrypoint") + 1])
        self.assertIn("registry.invalid/peergos:synthetic-tag", probe)
        self.assertFalse(any(value in {"--volume", "--env"} for value in probe))
        self.assertNotIn(str(self.data_dir / "config"), repr(probe))
        self.assertIn("registry.invalid/peergos:synthetic-tag", calls[server_index])
        self.assertIn("--pull=never", calls[server_index])
        self.assertNotIn(self.access_sentinel, repr(calls))
        self.assertNotIn(self.secret_sentinel, repr(calls))
        for process_env in process_envs:
            self.assertTrue(set(process_env).issubset(runner.SAFE_PROCESS_ENV))
            self.assertFalse(any(key.startswith("S3_") for key in process_env))
            self.assertNotIn(self.access_sentinel, repr(process_env))
            self.assertNotIn(self.secret_sentinel, repr(process_env))

    def test_image_cgroup_mismatch_never_starts_peergos_or_generates_config(self):
        runner = load_runner()
        calls = []

        def fake_command(args, **kwargs):
            calls.append(list(args))
            if args[:3] == ["podman", "info", "--format"]:
                return self.completed(stdout="true v2\n")
            if args[:3] == ["podman", "container", "exists"]:
                return self.completed(returncode=1)
            if args[:3] == ["podman", "run", "--rm"]:
                return self.completed(stdout="1073741824\n536870912\n200000 100000\n")
            self.fail("server or later Podman commands must not run after a cgroup mismatch")

        stdout = io.StringIO()
        stderr = io.StringIO()
        with (
            mock.patch.object(runner, "_assert_ports_free"),
            mock.patch.object(runner, "check_resource_gate"),
            contextlib.redirect_stdout(stdout),
            contextlib.redirect_stderr(stderr),
        ):
            result = runner.main(["--env-file", str(self.env_file)], command_runner=fake_command)

        self.assertEqual(2, result)
        self.assertEqual(3, len(calls), "host/name checks and isolated image probe are expected")
        self.assertFalse(any(call[:3] == ["podman", "run", "--detach"] for call in calls))
        self.assertFalse((self.data_dir / "config").exists(), "config must not be generated after failed probe")
        self.assertIn("cgroup", stderr.getvalue())
        self.assertNotIn(self.access_sentinel, stdout.getvalue() + stderr.getvalue())
        self.assertNotIn(self.secret_sentinel, stdout.getvalue() + stderr.getvalue())

    def test_preview_port_collision_refuses_runtime_before_config_or_server(self):
        runner = load_runner()
        calls = []

        def fake_command(args, **kwargs):
            calls.append(list(args))
            if args[:3] == ["podman", "info", "--format"]:
                return self.completed(stdout="true v2\n")
            if args[:3] == ["podman", "run", "--rm"]:
                return self.completed(stdout="1610612736\n536870912\n200000 100000\n")
            if args[:3] == ["podman", "container", "exists"]:
                return self.completed(returncode=1)
            self.fail("runtime must stop at the occupied preview port")

        stdout = io.StringIO()
        stderr = io.StringIO()
        with (
            mock.patch.object(runner, "check_resource_gate"),
            mock.patch.object(
                runner,
                "_assert_ports_free",
                side_effect=runner.RunnerError("synthetic preview port collision"),
            ),
            contextlib.redirect_stdout(stdout),
            contextlib.redirect_stderr(stderr),
        ):
            result = runner.main(["--env-file", str(self.env_file)], command_runner=fake_command)

        self.assertEqual(2, result)
        self.assertFalse(any(call[:3] == ["podman", "run", "--detach"] for call in calls))
        self.assertFalse((self.data_dir / "config").exists())
        self.assertIn("synthetic preview port collision", stderr.getvalue())

    def test_post_start_cgroup_mismatch_gracefully_stops_container(self):
        runner = load_runner()
        calls = []
        selected_name = "guuu-cycle74-isolated"
        self.write_env({"PEERGOS_CONTAINER_NAME": selected_name})

        def fake_command(args, **kwargs):
            calls.append(list(args))
            if args[:3] == ["podman", "info", "--format"]:
                return self.completed(stdout="true v2\n")
            if args[:3] == ["podman", "container", "exists"]:
                self.assertEqual(["podman", "container", "exists", selected_name], args)
                return self.completed(returncode=1)
            if args[:3] == ["podman", "run", "--rm"]:
                return self.completed(stdout="1610612736\n536870912\n200000 100000\n")
            if args[:3] == ["podman", "run", "--detach"]:
                self.assertEqual(selected_name, args[args.index("--name") + 1])
                return self.completed(stdout="synthetic-container-id\n")
            if args[:3] == ["podman", "exec", selected_name]:
                return self.completed(stdout="1073741824\n536870912\n200000 100000\n")
            if args[:3] == ["podman", "stop", "--time"]:
                return self.completed()
            self.fail("unexpected mocked command")

        stdout = io.StringIO()
        stderr = io.StringIO()
        with (
            mock.patch.object(runner, "check_resource_gate"),
            mock.patch.object(runner, "_assert_ports_free"),
            contextlib.redirect_stdout(stdout),
            contextlib.redirect_stderr(stderr),
        ):
            result = runner.main(["--env-file", str(self.env_file)], command_runner=fake_command)

        self.assertEqual(2, result)
        self.assertIn(["podman", "stop", "--time", "10", selected_name], calls)
        name_free_call = next(call for call in calls if call[:3] == ["podman", "container", "exists"])
        run_call = next(call for call in calls if call[:3] == ["podman", "run", "--detach"])
        cgroup_call = next(call for call in calls if call[:3] == ["podman", "exec", selected_name])
        stop_call = next(call for call in calls if call[:3] == ["podman", "stop", "--time"])
        self.assertEqual(selected_name, name_free_call[3])
        self.assertEqual(selected_name, run_call[run_call.index("--name") + 1])
        self.assertEqual(selected_name, cgroup_call[2])
        self.assertEqual(selected_name, stop_call[-1])
        self.assertNotIn(self.access_sentinel, stdout.getvalue() + stderr.getvalue())
        self.assertNotIn(self.secret_sentinel, stdout.getvalue() + stderr.getvalue())


class PeergosResourceGateTests(HermeticRunnerTestCase):
    PAGE_SIZE = 4096
    MEM_AVAILABLE_KIB = (2 * 1024**3) // 1024 + 128 * 1024
    MIN_MEM_AVAILABLE_KIB = (2 * 1024**3) // 1024

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.proc_root = Path(self.temporary.name) / "proc"
        self.proc_root.mkdir()
        self.meminfo = self.proc_root / "meminfo"
        self.vmstat = self.proc_root / "vmstat"
        self.sleep_durations = []
        self.write_sample(self.MEM_AVAILABLE_KIB, 0, 0)

    def tearDown(self):
        self.temporary.cleanup()

    def write_sample(self, available_kib, swap_in_pages, swap_out_pages):
        self.meminfo.write_text(
            f"MemTotal: 8388608 kB\nMemAvailable: {available_kib} kB\n",
            encoding="ascii",
        )
        self.vmstat.write_text(
            f"pswpin {swap_in_pages}\npswpout {swap_out_pages}\n",
            encoding="ascii",
        )

    def make_sleeper(self, deltas, available_kib=None, initial_swap_in=0, initial_swap_out=0):
        available_samples = list(available_kib or [self.MEM_AVAILABLE_KIB] * len(deltas))
        counters = {"in": initial_swap_in, "out": initial_swap_out, "index": 0}

        def sleeper(duration):
            self.sleep_durations.append(duration)
            index = counters["index"]
            in_delta, out_delta = deltas[index]
            counters["in"] += in_delta
            counters["out"] += out_delta
            self.write_sample(available_samples[index], counters["in"], counters["out"])
            counters["index"] += 1

        return sleeper

    def run_gate(
        self,
        runner,
        deltas,
        *,
        samples=5,
        interval=2.0,
        available_kib=None,
        initial_available_kib=None,
        initial_swap_in=0,
        initial_swap_out=0,
    ):
        self.write_sample(
            initial_available_kib or self.MEM_AVAILABLE_KIB,
            initial_swap_in,
            initial_swap_out,
        )
        sleeper = self.make_sleeper(
            deltas,
            available_kib,
            initial_swap_in=initial_swap_in,
            initial_swap_out=initial_swap_out,
        )
        with mock.patch.object(runner.os, "sysconf", return_value=self.PAGE_SIZE):
            runner.check_resource_gate(
                proc_root=self.proc_root,
                sleeper=sleeper,
                samples=samples,
                interval=interval,
            )

    def test_isolated_swap_in_under_rate_and_cumulative_caps_is_accepted_over_ten_seconds(self):
        runner = load_runner()
        # 30 pages = 120 KiB over 2 seconds = 60 KiB/s; later activity is
        # separated by zero-delta intervals and remains far below 1 MiB total.
        self.run_gate(runner, [(30, 0), (0, 0), (20, 0), (0, 0), (0, 0)])
        self.assertEqual([2.0] * 5, self.sleep_durations)
        self.assertEqual(10.0, sum(self.sleep_durations))

    def test_rate_boundary_is_allowed_but_more_than_64_kib_per_second_is_rejected(self):
        runner = load_runner()
        # 32 pages = 128 KiB per two-second interval, exactly 64 KiB/s.
        self.run_gate(runner, [(32, 0), (0, 0), (0, 0), (0, 0), (0, 0)])
        self.assertEqual(10.0, sum(self.sleep_durations))

        self.sleep_durations.clear()
        with self.assertRaisesRegex(runner.RunnerError, "64 KiB/s"):
            self.run_gate(runner, [(33, 0), (0, 0), (0, 0), (0, 0), (0, 0)])
        self.assertEqual([2.0], self.sleep_durations)

    def test_cumulative_swap_in_above_one_mibibyte_is_rejected(self):
        runner = load_runner()
        # Custom extended window exercises the independent cumulative guard:
        # nine exact-rate intervals total 1.125 MiB, with zeros preventing the
        # sustained-input guard from firing first.
        deltas = [(32, 0), (32, 0), (0, 0)] * 4 + [(32, 0)]
        with self.assertRaisesRegex(runner.RunnerError, "Swap-in.*exceeding.*1 MiB"):
            self.run_gate(runner, deltas, samples=len(deltas), interval=2.0)
        self.assertEqual(26.0, sum(self.sleep_durations))

    def test_low_swap_in_every_interval_is_accepted_over_ten_seconds(self):
        runner = load_runner()
        # One 4 KiB page per 2-second interval stays below both rate and
        # cumulative caps, even with non-zero swap-in across all five intervals.
        self.run_gate(runner, [(1, 0)] * 5)
        self.assertEqual([2.0] * 5, self.sleep_durations)
        self.assertEqual(10.0, sum(self.sleep_durations))

    def test_swap_out_at_per_interval_and_cumulative_limits_is_accepted(self):
        runner = load_runner()
        # 32 pages = 128 KiB over two seconds (exactly 64 KiB/s); eight
        # intervals total exactly 1 MiB and are allowed at both boundaries.
        self.run_gate(runner, [(0, 32)] * 8, samples=8)
        self.assertEqual([2.0] * 8, self.sleep_durations)
        self.assertEqual(16.0, sum(self.sleep_durations))

    def test_swap_out_rate_above_64_kib_per_second_is_rejected_with_observed_rate(self):
        runner = load_runner()
        # 33 pages = 132 KiB in two seconds, or 66 KiB/s.
        with self.assertRaisesRegex(runner.RunnerError, "66(?:\\.0)? KiB/s") as raised:
            self.run_gate(runner, [(0, 33), (0, 0), (0, 0), (0, 0), (0, 0)])
        self.assertIn("swap-out", str(raised.exception).lower())
        self.assertIn("64 KiB/s", str(raised.exception))
        self.assertEqual([2.0], self.sleep_durations)

    def test_swap_out_cumulative_total_above_one_mibibyte_is_rejected(self):
        runner = load_runner()
        # Each active interval is exactly 64 KiB/s; the ninth interval pushes
        # the cumulative total above 1 MiB without exceeding the rate cap.
        deltas = [(0, 32), (0, 32), (0, 0)] * 4 + [(0, 32)]
        with self.assertRaisesRegex(runner.RunnerError, "(?i)swap-out.*1 MiB"):
            self.run_gate(runner, deltas, samples=len(deltas), interval=2.0)
        self.assertEqual(26.0, sum(self.sleep_durations))

    def test_large_swap_out_is_rejected_even_when_swap_in_is_zero(self):
        runner = load_runner()
        with self.assertRaisesRegex(runner.RunnerError, "(?i)swap-out"):
            self.run_gate(runner, [(0, 256), (0, 0), (0, 0), (0, 0), (0, 0)])
        self.assertEqual([2.0], self.sleep_durations)

    def test_memavailable_below_two_gib_is_rejected_at_each_sample(self):
        runner = load_runner()
        below_threshold = self.MIN_MEM_AVAILABLE_KIB - 1
        for failing_sample in (0, 2, 4):
            with self.subTest(failing_sample=failing_sample):
                self.sleep_durations.clear()
                available = [self.MEM_AVAILABLE_KIB] * 5
                available[failing_sample] = below_threshold
                with self.assertRaisesRegex(runner.RunnerError, "below 2 GiB"):
                    self.run_gate(runner, [(0, 0)] * 5, available_kib=available)
                self.assertEqual((failing_sample + 1) * 2.0, sum(self.sleep_durations))

        self.sleep_durations.clear()
        with self.assertRaisesRegex(runner.RunnerError, "below 2 GiB"):
            self.run_gate(runner, [(0, 0)] * 5, initial_available_kib=below_threshold)
        self.assertEqual([], self.sleep_durations, "low baseline memory must fail before waiting")

    def test_decreasing_swap_counters_are_rejected(self):
        runner = load_runner()
        for deltas, initial_swap_in, initial_swap_out in (
            ([(-1, 0), (0, 0), (0, 0), (0, 0), (0, 0)], 3, 0),
            ([(0, -1), (0, 0), (0, 0), (0, 0), (0, 0)], 0, 3),
        ):
            with self.subTest(initial_swap_in=initial_swap_in, initial_swap_out=initial_swap_out):
                self.sleep_durations.clear()
                with self.assertRaisesRegex(runner.RunnerError, "Host swap counters decreased"):
                    self.run_gate(
                        runner,
                        deltas,
                        initial_swap_in=initial_swap_in,
                        initial_swap_out=initial_swap_out,
                    )
                self.assertEqual([2.0], self.sleep_durations)

    def test_missing_swap_counter_is_rejected(self):
        runner = load_runner()
        self.vmstat.write_text("pswpin 0\n", encoding="ascii")
        with mock.patch.object(runner.os, "sysconf", return_value=self.PAGE_SIZE):
            with self.assertRaisesRegex(runner.RunnerError, "Swap activity counters are unavailable"):
                runner.check_resource_gate(proc_root=self.proc_root, sleeper=lambda _duration: None, samples=1)

    def test_malformed_swap_counter_is_rejected(self):
        runner = load_runner()
        self.vmstat.write_text("pswpin not-a-number\npswpout 0\n", encoding="ascii")
        with mock.patch.object(runner.os, "sysconf", return_value=self.PAGE_SIZE):
            with self.assertRaisesRegex(runner.RunnerError, "Swap activity counters are invalid"):
                runner.check_resource_gate(proc_root=self.proc_root, sleeper=lambda _duration: None, samples=1)


if __name__ == "__main__":
    unittest.main()
