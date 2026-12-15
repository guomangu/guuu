"""Mocked regression checks for the guarded Peergos Podman runner."""

from __future__ import annotations

import contextlib
import importlib.util
import io
import os
import socket
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


PROJECT_ROOT = Path(__file__).resolve().parents[2]
RUNNER_PATH = PROJECT_ROOT / "tools" / "run_peergos_podman.py"
SYNTHETIC_CONTAINER_ID = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"


def load_runner():
    if not RUNNER_PATH.is_file():
        raise AssertionError(f"Peergos Podman runner is missing: {RUNNER_PATH}")
    spec = importlib.util.spec_from_file_location("run_peergos_podman", RUNNER_PATH)
    if spec is None or spec.loader is None:
        raise AssertionError(f"Could not load Podman runner at {RUNNER_PATH}")
    module = importlib.util.module_from_spec(spec)
    previous_module = sys.modules.get(spec.name)
    sys.modules[spec.name] = module
    try:
        spec.loader.exec_module(module)
    finally:
        if previous_module is None:
            sys.modules.pop(spec.name, None)
        else:
            sys.modules[spec.name] = previous_module
    return module


def load_resource_budget():
    budget_path = PROJECT_ROOT / "tools" / "peergos_resource_budget.py"
    if not budget_path.is_file():
        raise AssertionError(f"Peergos adaptive resource budget module is missing: {budget_path}")
    spec = importlib.util.spec_from_file_location("peergos_resource_budget", budget_path)
    if spec is None or spec.loader is None:
        raise AssertionError(f"Could not load adaptive resource budget module at {budget_path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def load_resource_controller():
    tools_path = PROJECT_ROOT / "tools"
    if str(tools_path) not in sys.path:
        sys.path.insert(0, str(tools_path))
    controller_path = tools_path / "peergos_resource_controller.py"
    if not controller_path.is_file():
        raise AssertionError(f"Peergos adaptive resource controller is missing: {controller_path}")
    spec = importlib.util.spec_from_file_location("peergos_resource_controller", controller_path)
    if spec is None or spec.loader is None:
        raise AssertionError(f"Could not load adaptive resource controller at {controller_path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


@contextlib.contextmanager
def mock_adaptive_host_metrics(runner, mem_available_bytes=8 * 1024**3, idle_fraction=0.5):
    """Keep runner tests hermetic while supplying synthetic host resource samples."""
    budget_module = load_resource_budget()
    controller_module = load_resource_controller()
    cpu_ids = frozenset({0, 1})
    sample = {0: (100, 50), 1: (100, 50)}
    module_map = {
        "peergos_resource_budget": budget_module,
        "peergos_resource_controller": controller_module,
    }
    with contextlib.ExitStack() as stack:
        stack.enter_context(mock.patch.object(
            runner, "_load_local_module", side_effect=lambda name: module_map[name],
        ))
        stack.enter_context(mock.patch.object(
            runner, "resolve_transport_profile", return_value="dual-stack",
        ))
        stack.enter_context(mock.patch.object(
            controller_module, "allowed_cpu_ids", return_value=cpu_ids,
        ))
        stack.enter_context(mock.patch.object(
            controller_module, "read_cpu_snapshot", return_value=sample,
        ))
        stack.enter_context(mock.patch.object(
            controller_module, "idle_fraction_between", return_value=idle_fraction,
        ))
        stack.enter_context(mock.patch.object(
            runner, "_read_meminfo", return_value=mem_available_bytes,
        ))
        yield budget_module, controller_module


def mocked_resource_gate(result, observed_ram_bytes=8 * 1024**3):
    """Return a synthetic pressure result and fill the runner's RAM sample list."""
    def gate(*_args, **kwargs):
        observations = kwargs.get("observed_available_bytes")
        if observations is not None:
            observations.append(observed_ram_bytes)
        return result

    return gate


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

    def run_runner_stop(self, stop_result, inspect_result):
        runner = load_runner()
        calls = []

        def fake_command(args, **kwargs):
            calls.append((list(args), kwargs))
            if args[:2] == ["podman", "stop"]:
                if isinstance(stop_result, BaseException):
                    raise stop_result
                return stop_result
            if args[:2] == ["podman", "inspect"]:
                if isinstance(inspect_result, BaseException):
                    raise inspect_result
                return inspect_result
            raise AssertionError(f"unexpected mocked command: {args!r}")

        return runner, calls, lambda: runner._stop_safely(fake_command, SYNTHETIC_CONTAINER_ID)

    def test_runner_stop_safely_verifies_successful_stop_with_inspect(self):
        runner, calls, stop = self.run_runner_stop(
            self.completed(), self.completed(stdout="false\n"),
        )

        stop()

        self.assertEqual(
            [
                ["podman", "stop", "--time", "10", SYNTHETIC_CONTAINER_ID],
                ["podman", "inspect", "--format", "{{.State.Running}}", SYNTHETIC_CONTAINER_ID],
            ],
            [args for args, _kwargs in calls],
        )
        self.assertEqual(20, calls[0][1]["timeout"])
        self.assertEqual(10, calls[1][1]["timeout"])
        self.assertTrue(all(kwargs["check"] is False for _args, kwargs in calls))
        self.assertTrue(all(set(kwargs["env"]).issubset(runner.SAFE_PROCESS_ENV) for _args, kwargs in calls))

    def test_runner_stop_failure_is_accepted_only_when_inspect_confirms_stopped_or_absent(self):
        runner = load_runner()
        cases = (
            (self.completed(returncode=1, stderr="synthetic stop failure"), self.completed(stdout="false\n")),
            (OSError("synthetic stop error"), self.completed(stdout="false\n")),
            (self.completed(returncode=1), self.completed(returncode=1, stderr="no such container")),
        )
        for stop_result, inspect_result in cases:
            with self.subTest(stop_result=type(stop_result).__name__, inspect=inspect_result.stdout or inspect_result.stderr):
                runner, calls, stop = self.run_runner_stop(stop_result, inspect_result)
                stop()
                self.assertEqual(2, len(calls))

    def test_runner_stop_safely_fails_closed_when_inspection_cannot_confirm_stopped(self):
        cases = (
            self.completed(stdout="true\n"),
            self.completed(stdout="unknown\n"),
            self.completed(returncode=1, stderr="synthetic permission denied"),
            OSError("synthetic inspect error"),
        )
        for inspect_result in cases:
            with self.subTest(inspect=type(inspect_result).__name__ if isinstance(inspect_result, BaseException) else inspect_result.stdout or inspect_result.stderr):
                runner, calls, stop = self.run_runner_stop(self.completed(), inspect_result)
                with self.assertRaises(runner.RunnerError):
                    stop()
                self.assertEqual(2, len(calls))

    def test_runner_stop_safely_rejects_invalid_container_id_without_podman(self):
        runner = load_runner()
        calls = []
        with self.assertRaises(runner.RunnerError):
            runner._stop_safely(lambda args, **_kwargs: calls.append(args), "not-a-container-id")
        self.assertEqual([], calls)

    def port_values(self, replacements=None):
        values = {
            "PEERGOS_WEB_PUBLISHED_HOST": "192.0.2.10",
            "PEERGOS_WEB_PUBLISHED_PORT": "18888",
            "PUBLIC_BIND_HOST": "127.0.0.1",
            "PEERGOS_P2P_PUBLISHED_PORT": "14001",
        }
        values.update(replacements or {})
        return values

    def synthetic_proc_routes(self, *, ipv4_default=True, ipv6_default=False):
        proc_root = self.root / f"proc-routes-{len(list(self.root.glob('proc-routes-*')))}"
        net = proc_root / "net"
        net.mkdir(parents=True, exist_ok=True)
        ipv4_rows = ["Iface Destination Gateway Flags RefCnt Use Metric Mask MTU Window IRTT"]
        if ipv4_default:
            ipv4_rows.append("eth-test 00000000 0108A8C0 0003 0 0 100 00000000 0 0 0")
        (net / "route").write_text("\n".join(ipv4_rows) + "\n", encoding="ascii")
        if ipv6_default:
            (net / "ipv6_route").write_text(
                "00000000000000000000000000000000 00 "
                "00000000000000000000000000000000 00 "
                "00000000000000000000000000000000 00000000 00000000 00000000 00000001 eth-test\n",
                encoding="ascii",
            )
        return proc_root

    def run_mocked_port_check(
        self,
        tcp_output="",
        udp_output="",
        values=None,
        command_runner=None,
        runner=None,
        transport_profile="dual-stack",
    ):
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
            runner._assert_ports_free(
                values or self.port_values(), transport_profile, command_runner=command_runner,
            )
        return calls

    def test_auto_transport_profile_uses_synthetic_default_routes(self):
        runner = load_runner()
        both_routes = self.synthetic_proc_routes(ipv4_default=True, ipv6_default=True)
        ipv4_only = self.synthetic_proc_routes(ipv4_default=True, ipv6_default=False)

        self.assertEqual(
            "dual-stack",
            runner.resolve_transport_profile({"PEERGOS_TRANSPORT_PROFILE": "auto"}, both_routes),
        )
        self.assertEqual(
            "ipv4-tcp",
            runner.resolve_transport_profile({"PEERGOS_TRANSPORT_PROFILE": "auto"}, ipv4_only),
        )
        self.assertEqual("ipv4-tcp", runner.resolve_transport_profile({}, ipv4_only))

    def test_transport_profile_overrides_and_missing_ipv4_default_route(self):
        runner = load_runner()
        ipv4_only = self.synthetic_proc_routes(ipv4_default=True, ipv6_default=False)
        no_ipv4_route = self.synthetic_proc_routes(ipv4_default=False, ipv6_default=False)

        self.assertEqual(
            "dual-stack",
            runner.resolve_transport_profile(
                {"PEERGOS_TRANSPORT_PROFILE": "dual-stack"},
                ipv4_only,
            ),
        )
        self.assertEqual(
            "ipv4-tcp",
            runner.resolve_transport_profile(
                {"PEERGOS_TRANSPORT_PROFILE": "ipv4-tcp"},
                self.synthetic_proc_routes(ipv4_default=True, ipv6_default=True),
            ),
        )
        with self.assertRaisesRegex(runner.RunnerError, "No active default IPv4 route"):
            runner.resolve_transport_profile({"PEERGOS_TRANSPORT_PROFILE": "auto"}, no_ipv4_route)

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

        command = runner.build_run_command(values, config_path, transport_profile="dual-stack")
        self.assertEqual("1536m", command[command.index("--memory") + 1])
        self.assertEqual("2", command[command.index("--cpus") + 1])
        self.assertTrue(any(command[index:index + 2] == ["--cgroup-conf", "memory.high=1610612736"]
                            for index in range(len(command) - 1)))
        self.assertTrue(any(command[index:index + 2] == ["--cgroup-conf", "memory.swap.max=0"]
                            for index in range(len(command) - 1)))
        self.assertFalse(any(value == "--memory-swap" or value.startswith("--memory-swap=") for value in command))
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
        self.assertIn("127.0.0.1:14001:4001/udp", published)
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

    def test_ipv4_tcp_profile_uses_exact_ipv4_tcp_bootstrap_list_without_udp_publish(self):
        runner = load_runner()
        builder = runner._load_builder()
        values = builder.parse_env(self.env_file)
        config_path = builder.build(env_file=self.env_file)

        ipv4_tcp = runner.build_run_command(
            values, config_path, transport_profile="ipv4-tcp",
        )
        dual_stack = runner.build_run_command(
            values, config_path, transport_profile="dual-stack",
        )
        ipv4_published = [
            ipv4_tcp[index + 1]
            for index, value in enumerate(ipv4_tcp[:-1])
            if value == "--publish"
        ]
        dual_published = [
            dual_stack[index + 1]
            for index, value in enumerate(dual_stack[:-1])
            if value == "--publish"
        ]
        self.assertIn("127.0.0.1:14001:4001/tcp", ipv4_published)
        self.assertFalse(any(value.endswith("/udp") for value in ipv4_published))
        self.assertIn("127.0.0.1:14001:4001/tcp", dual_published)
        self.assertIn("127.0.0.1:14001:4001/udp", dual_published)

        swarm_index = ipv4_tcp.index("-ipfs-swarm-addrs")
        self.assertEqual("/ip4/0.0.0.0/tcp/4001", ipv4_tcp[swarm_index + 1])
        bootstrap_index = ipv4_tcp.index("-ipfs-config-bootstrap-node-list")
        emitted_bootstrap = ipv4_tcp[bootstrap_index + 1]
        self.assertEqual(",".join(runner.IPV4_TCP_BOOTSTRAP_NODES), emitted_bootstrap)
        self.assertEqual(8, len(runner.IPV4_TCP_BOOTSTRAP_NODES))
        self.assertTrue(all(node.startswith("/ip4/") and "/tcp/" in node
                            for node in runner.IPV4_TCP_BOOTSTRAP_NODES))
        self.assertNotIn("-ipfs-bootstrap-nodes", ipv4_tcp)
        self.assertNotIn("-ipfs-config-bootstrap-node-list", dual_stack)

        for command in (ipv4_tcp, dual_stack):
            self.assertEqual("1536m", command[command.index("--memory") + 1])
            self.assertEqual("2", command[command.index("--cpus") + 1])
            command_pairs = [command[index:index + 2] for index in range(len(command) - 1)]
            self.assertIn(["--cgroup-conf", "memory.high=1610612736"], command_pairs)
            self.assertIn(["--cgroup-conf", "memory.swap.max=0"], command_pairs)
            rendered = repr(command)
            self.assertNotIn(self.access_sentinel, rendered)
            self.assertNotIn(self.secret_sentinel, rendered)
            self.assertNotIn("S3_ACCESS_KEY", rendered)
            self.assertNotIn("S3_SECRET_KEY", rendered)

    def test_ipv4_tcp_collision_checks_keep_tcp_4001_and_skip_udp_4001(self):
        runner = load_runner()
        values = self.port_values({
            "PUBLIC_BIND_HOST": "127.0.0.1",
            "PEERGOS_P2P_PUBLISHED_PORT": "4001",
        })
        tcp_only = runner._configured_port_bindings(values, "ipv4-tcp")
        dual_stack = runner._configured_port_bindings(values, "dual-stack")
        self.assertIn(("127.0.0.1", 4001, "tcp"), tcp_only)
        self.assertNotIn(("127.0.0.1", 4001, "udp"), tcp_only)
        self.assertIn(("127.0.0.1", 4001, "tcp"), dual_stack)
        self.assertIn(("127.0.0.1", 4001, "udp"), dual_stack)

        tcp_listener = "LISTEN 0 128 127.0.0.1:4001 0.0.0.0:*\n"
        with self.assertRaises(runner.RunnerError):
            self.run_mocked_port_check(
                tcp_output=tcp_listener,
                values=values,
                runner=runner,
                transport_profile="ipv4-tcp",
            )

        udp_listener = "UNCONN 0 0 127.0.0.1:4001 0.0.0.0:*\n"
        calls = self.run_mocked_port_check(
            udp_output=udp_listener,
            values=values,
            runner=runner,
            transport_profile="ipv4-tcp",
        )
        self.assertEqual({("ss", "-H", "-ltn")}, {tuple(args) for args, _kwargs in calls})

    def test_container_name_override_is_used_for_run_command(self):
        runner = load_runner()
        builder = runner._load_builder()
        selected_name = "guuu-cycle74-isolated"
        self.write_env({"PEERGOS_CONTAINER_NAME": selected_name})
        values = builder.parse_env(self.env_file)
        config_path = builder.build(env_file=self.env_file)

        command = runner.build_run_command(values, config_path, transport_profile="dual-stack")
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
                with (
                    mock.patch.object(runner, "resolve_transport_profile", return_value="dual-stack"),
                    contextlib.redirect_stdout(stdout),
                    contextlib.redirect_stderr(stderr),
                ):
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

        command = runner.build_run_command(values, config_path, transport_profile="dual-stack")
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
                    runner.build_run_command(values, config_path, transport_profile="dual-stack")

    def test_distinct_ip_bindings_on_same_port_do_not_conflict(self):
        runner = load_runner()
        builder = runner._load_builder()
        values = builder.parse_env(self.env_file)
        values.update({
            "PEERGOS_API_PUBLISHED_HOST": "192.0.2.44",
            "PEERGOS_API_PUBLISHED_PORT": "14001",
        })
        config_path = self.make_config()

        command = runner.build_run_command(values, config_path, transport_profile="dual-stack")
        self.assertIn("192.0.2.44:14001:8000/tcp", command)
        self.assertIn("127.0.0.1:14001:4001/tcp", command)

    def test_api_preview_is_never_started_by_peergos_runner(self):
        runner = load_runner()
        calls = []
        process_envs = []
        container_id = SYNTHETIC_CONTAINER_ID
        cgroup_output = "1610612736\n1610612736\n0\n30000 100000\n"

        def fake_command(args, **kwargs):
            calls.append(list(args))
            process_envs.append(dict(kwargs.get("env", {})))
            if args[:3] == ["podman", "info", "--format"]:
                return self.completed(stdout="true v2\n")
            if args[:3] == ["podman", "run", "--rm"]:
                return self.completed(stdout=cgroup_output)
            if args[:3] == ["podman", "container", "exists"]:
                return self.completed(returncode=1)
            if args[:3] == ["podman", "run", "--detach"]:
                return self.completed(stdout=container_id + "\n")
            if args[:3] == ["podman", "exec", container_id]:
                return self.completed(stdout=cgroup_output)
            self.fail("unexpected mocked command")

        stdout = io.StringIO()
        stderr = io.StringIO()
        with (
            mock_adaptive_host_metrics(runner),
            mock.patch.object(runner, "_assert_ports_free"),
            mock.patch.object(
                runner,
                "check_resource_gate",
                side_effect=mocked_resource_gate(load_resource_budget().compute_swap_pressure_share(30, 0)),
            ) as resource_gate,
            mock.patch.object(runner, "start_resource_controller", return_value="synthetic-unit") as start_controller,
            contextlib.redirect_stdout(stdout),
            contextlib.redirect_stderr(stderr),
        ):
            result = runner.main(
                ["--env-file", str(self.env_file)],
                command_runner=fake_command,
                sleeper=lambda _seconds: None,
            )

        self.assertEqual(0, result, stderr.getvalue())
        resource_gate.assert_called_once()
        expected_minimum_available = (256 * 1024**2 * 100 + 30 - 1) // 30
        self.assertEqual(expected_minimum_available, resource_gate.call_args.kwargs["minimum_available_bytes"])
        rendered_calls = repr(calls)
        self.assertNotIn("preview_api.py", rendered_calls)
        self.assertNotIn("preview_api", rendered_calls)
        self.assertEqual(1, sum(call[:3] == ["podman", "run", "--detach"] for call in calls))
        start = next(call for call in calls if call[:3] == ["podman", "run", "--detach"])
        self.assertIn("10.8.0.4:8888:8000/tcp", start)
        self.assertIn("10.8.0.4:3333:8000/tcp", start)
        start_controller.assert_called_once()
        self.assertEqual(container_id, start_controller.call_args.args[0])
        self.assertEqual(1536 * 1024**2, start_controller.call_args.args[1])
        self.assertAlmostEqual(0.3, start_controller.call_args.args[2])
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
            mock.patch.object(runner, "resolve_transport_profile", return_value="dual-stack"),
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
        self.assertIn("--cgroup-conf memory.swap.max=0", stdout.getvalue())
        self.assertNotIn("--memory-swap", stdout.getvalue())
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
        with (
            mock.patch.object(runner, "resolve_transport_profile", return_value="dual-stack"),
            contextlib.redirect_stdout(stdout),
            contextlib.redirect_stderr(stderr),
        ):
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
        with (
            mock.patch.object(runner, "resolve_transport_profile", return_value="dual-stack"),
            contextlib.redirect_stdout(stdout),
            contextlib.redirect_stderr(stderr),
        ):
            result = runner.main(["--env-file", str(self.env_file), "--dry-run"], command_runner=command)
        self.assertEqual(2, result)
        self.assertEqual(stale, config_path.read_bytes(), "dry-run must report stale config without repairing it")
        command.assert_not_called()

    def test_runner_does_not_require_a_swap_total_and_requests_no_container_swap(self):
        runner = load_runner()
        builder = runner._load_builder()
        values = builder.parse_env(self.env_file)
        values.pop("PEERGOS_MEMORY_SWAP_LIMIT", None)
        config_path = self.make_config()
        command = runner.build_run_command(values, config_path, transport_profile="dual-stack")
        self.assertNotIn("--memory-swap", command)
        self.assertTrue(any(command[index:index + 2] == ["--cgroup-conf", "memory.swap.max=0"]
                            for index in range(len(command) - 1)))

    def test_runner_rejects_missing_or_insecure_config(self):
        runner = load_runner()
        builder = runner._load_builder()
        values = builder.parse_env(self.env_file)
        missing = self.data_dir / "missing-config"
        with self.assertRaisesRegex(runner.RunnerError, "missing or unsafe"):
            runner.build_run_command(values, missing, transport_profile="dual-stack")

        insecure = self.make_config(mode=0o644)
        with self.assertRaisesRegex(runner.RunnerError, "mode 0600"):
            runner.build_run_command(values, insecure, transport_profile="dual-stack")

    def test_runner_rejects_invalid_memory_cpu_image_and_java_options(self):
        runner = load_runner()
        builder = runner._load_builder()
        base = builder.parse_env(self.env_file)
        config_path = self.make_config()
        invalid_settings = (
            ("PEERGOS_MEMORY_LIMIT", "1.5g"),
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
                    runner.build_run_command(values, config_path, transport_profile="dual-stack")

    def test_cgroup_verification_requires_fixed_memory_high_zero_swap_and_cpu_files(self):
        runner = load_runner()
        command = mock.Mock(return_value=self.completed(stdout="1610612736\n1610612736\n0\n200000 100000\n"))

        result = runner.verify_cgroup_limits(
            SYNTHETIC_CONTAINER_ID,
            1536 * 1024**2,
            1536 * 1024**2,
            2.0,
            command_runner=command,
        )

        self.assertTrue(result)
        args = command.call_args.args[0]
        self.assertIn("/sys/fs/cgroup/memory.max", args)
        self.assertIn("/sys/fs/cgroup/memory.high", args)
        self.assertIn("/sys/fs/cgroup/memory.swap.max", args)
        self.assertIn("/sys/fs/cgroup/cpu.max", args)
        self.assertEqual("cat", args[3])

    def test_cgroup_mismatch_or_unreadable_values_fail_closed(self):
        runner = load_runner()
        responses = (
            "1073741824\n1073741824\n0\n200000 100000\n",
            "1610612736\n1073741824\n0\n200000 100000\n",
            "1610612736\n1610612736\n1\n200000 100000\n",
            "1610612736\n1610612736\n0\n300000 100000\n",
            "max\nmax\n0\n200000 100000\n",
        )
        for response in responses:
            with self.subTest(response=response), self.assertRaises(runner.RunnerError):
                runner.verify_cgroup_limits(
                    SYNTHETIC_CONTAINER_ID,
                    1536 * 1024**2,
                    1536 * 1024**2,
                    2.0,
                    command_runner=mock.Mock(return_value=self.completed(stdout=response)),
                )

        with self.assertRaises(runner.RunnerError):
            runner.verify_cgroup_limits(
                SYNTHETIC_CONTAINER_ID,
                1536 * 1024**2,
                1536 * 1024**2,
                2.0,
                command_runner=mock.Mock(return_value=self.completed(returncode=1)),
            )

    def test_image_cgroup_preflight_runs_before_config_and_server_without_secrets_or_mounts(self):
        runner = load_runner()
        calls = []
        process_envs = []
        container_id = SYNTHETIC_CONTAINER_ID
        cgroup_output = "1610612736\n1610612736\n0\n30000 100000\n"

        def fake_command(args, **kwargs):
            calls.append(list(args))
            process_envs.append(dict(kwargs.get("env", {})))
            if args[:3] == ["podman", "info", "--format"]:
                return self.completed(stdout="true v2\n")
            if args[:3] == ["podman", "run", "--rm"]:
                self.assertFalse((self.data_dir / "config").exists(), "S3 config must not exist during isolated probe")
                return self.completed(stdout=cgroup_output)
            if args[:3] == ["podman", "container", "exists"]:
                return self.completed(returncode=1)
            if args[:3] == ["podman", "run", "--detach"]:
                self.assertTrue((self.data_dir / "config").is_file(), "config is generated after successful probe")
                return self.completed(stdout=container_id + "\n")
            if args[:3] == ["podman", "exec", container_id]:
                return self.completed(stdout=cgroup_output)
            self.fail("unexpected mocked command")

        stdout = io.StringIO()
        stderr = io.StringIO()
        with (
            mock_adaptive_host_metrics(runner),
            mock.patch.object(runner, "_assert_ports_free"),
            mock.patch.object(
                runner,
                "check_resource_gate",
                side_effect=mocked_resource_gate(load_resource_budget().compute_swap_pressure_share(30, 0)),
            ),
            mock.patch.object(runner, "start_resource_controller", return_value="synthetic-unit") as start_controller,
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
        self.assertEqual("1610612736b", probe[probe.index("--memory") + 1])
        self.assertTrue(any(probe[index:index + 2] == ["--cgroup-conf", "memory.high=1610612736"]
                            for index in range(len(probe) - 1)))
        self.assertTrue(any(probe[index:index + 2] == ["--cgroup-conf", "memory.swap.max=0"]
                            for index in range(len(probe) - 1)))
        self.assertFalse(any(value == "--memory-swap" or value.startswith("--memory-swap=") for value in probe))
        self.assertEqual("0.300", probe[probe.index("--cpus") + 1])
        self.assertEqual("cat", probe[probe.index("--entrypoint") + 1])
        self.assertIn("registry.invalid/peergos:synthetic-tag", probe)
        self.assertFalse(any(value in {"--volume", "--env"} for value in probe))
        self.assertNotIn(str(self.data_dir / "config"), repr(probe))
        self.assertIn("registry.invalid/peergos:synthetic-tag", calls[server_index])
        self.assertIn("--pull=never", calls[server_index])
        start_controller.assert_called_once()
        self.assertEqual(container_id, start_controller.call_args.args[0])
        self.assertNotIn(self.access_sentinel, repr(calls))
        self.assertNotIn(self.secret_sentinel, repr(calls))
        for process_env in process_envs:
            self.assertTrue(set(process_env).issubset(runner.SAFE_PROCESS_ENV))
            self.assertFalse(any(key.startswith("S3_") for key in process_env))
            self.assertNotIn(self.access_sentinel, repr(process_env))
            self.assertNotIn(self.secret_sentinel, repr(process_env))

    def test_517_mib_budget_fits_jvm_and_verifies_image_and_runtime_cgroups(self):
        runner = load_runner()
        memory_limit = 517 * 1024**2
        self.write_env({
            "PEERGOS_MEMORY_LIMIT": "517m",
            "PEERGOS_RESOURCE_MEMORY_MIN": "512m",
        })
        config_path = self.make_config()
        container_id = SYNTHETIC_CONTAINER_ID
        cgroup_output = f"{memory_limit}\n{memory_limit}\n0\n30000 100000\n"
        calls = []

        def fake_command(args, **kwargs):
            calls.append(list(args))
            if args[:3] == ["podman", "info", "--format"]:
                return self.completed(stdout="true v2\n")
            if args[:3] == ["podman", "container", "exists"]:
                return self.completed(returncode=1)
            if args[:3] == ["podman", "run", "--rm"]:
                return self.completed(stdout=cgroup_output)
            if args[:3] == ["podman", "run", "--detach"]:
                return self.completed(stdout=container_id + "\n")
            if args[:3] == ["podman", "exec", container_id]:
                return self.completed(stdout=cgroup_output)
            self.fail(f"unexpected mocked command in 517 MiB path: {args!r}")

        stdout = io.StringIO()
        stderr = io.StringIO()
        with (
            mock_adaptive_host_metrics(runner) as (_budget, controller),
            mock.patch.object(controller, "effective_resource_envelope", return_value=(8 * 1024**3, 2.0)),
            mock.patch.object(
                runner, "check_resource_gate",
                side_effect=mocked_resource_gate(load_resource_budget().compute_swap_pressure_share(30, 0)),
            ),
            mock.patch.object(runner, "_assert_ports_free"),
            mock.patch.object(runner, "ensure_config", return_value=config_path),
            mock.patch.object(runner, "start_resource_controller", return_value="synthetic-unit"),
            contextlib.redirect_stdout(stdout),
            contextlib.redirect_stderr(stderr),
        ):
            result = runner.main(
                ["--env-file", str(self.env_file)],
                command_runner=fake_command,
                sleeper=lambda _seconds: None,
            )

        self.assertEqual(0, result, stderr.getvalue())
        self.assertIn("Peergos started with verified hard limits", stdout.getvalue())
        image_probe = next(call for call in calls if call[:3] == ["podman", "run", "--rm"])
        runtime = next(call for call in calls if call[:3] == ["podman", "run", "--detach"])
        cgroup_readback = next(call for call in calls if call[:3] == ["podman", "exec", container_id])
        for command in (image_probe, runtime):
            self.assertEqual(f"{memory_limit}b", command[command.index("--memory") + 1])
            self.assertEqual("0.300", command[command.index("--cpus") + 1])
            self.assertIn(
                ["--cgroup-conf", f"memory.high={memory_limit}"],
                [command[index:index + 2] for index in range(len(command) - 1)],
            )
            self.assertIn(
                ["--cgroup-conf", "memory.swap.max=0"],
                [command[index:index + 2] for index in range(len(command) - 1)],
            )
        self.assertIn("/sys/fs/cgroup/memory.max", cgroup_readback)
        self.assertIn("/sys/fs/cgroup/memory.high", cgroup_readback)
        self.assertIn("/sys/fs/cgroup/memory.swap.max", cgroup_readback)
        self.assertIn("/sys/fs/cgroup/cpu.max", cgroup_readback)

        java_setting = next(value for value in runtime if value.startswith("JAVA_TOOL_OPTIONS="))
        java_options = java_setting.split("=", 1)[1].split()
        xms = runner.parse_size(next(option[4:] for option in java_options if option.startswith("-Xms")))
        xmx = runner.parse_size(next(option[4:] for option in java_options if option.startswith("-Xmx")))
        self.assertEqual(64 * 1024**2, xms)
        self.assertEqual(258 * 1024**2, xmx)
        self.assertLessEqual(xms, xmx)
        self.assertLessEqual(xmx, memory_limit // 2)
        self.assertNotIn(self.access_sentinel, repr(calls) + stdout.getvalue() + stderr.getvalue())
        self.assertNotIn(self.secret_sentinel, repr(calls) + stdout.getvalue() + stderr.getvalue())

    def test_severe_swap_budget_fits_256_mib_minimum_and_verifies_limited_runtime(self):
        runner = load_runner()
        budget_module = load_resource_budget()
        available_memory = 1845 * 1024**2
        memory_limit = 553 * 1024**2
        memory_high = 276 * 1024**2
        self.write_env({
            "PEERGOS_MEMORY_LIMIT": "1536m",
            "PEERGOS_RESOURCE_MEMORY_MIN": "256m",
        })
        config_path = self.make_config()
        container_id = SYNTHETIC_CONTAINER_ID
        cgroup_output = f"{memory_limit}\n{memory_high}\n0\n30000 100000\n"
        calls = []

        def fake_command(args, **kwargs):
            calls.append(list(args))
            if args[:3] == ["podman", "info", "--format"]:
                return self.completed(stdout="true v2\n")
            if args[:3] == ["podman", "container", "exists"]:
                return self.completed(returncode=1)
            if args[:3] == ["podman", "run", "--rm"]:
                return self.completed(stdout=cgroup_output)
            if args[:3] == ["podman", "run", "--detach"]:
                return self.completed(stdout=container_id + "\n")
            if args[:3] == ["podman", "exec", container_id]:
                return self.completed(stdout=cgroup_output)
            self.fail(f"unexpected mocked command in severe-pressure path: {args!r}")

        pressure = budget_module.compute_swap_pressure_share(30, 1025)
        self.assertEqual("severe", pressure.severity)
        self.assertEqual(15, pressure.share_percent)
        expected_hard = (available_memory * 30 // 100 // (1024**2)) * (1024**2)
        expected_high = (available_memory * pressure.share_percent // 100 // (1024**2)) * (1024**2)
        self.assertEqual(expected_hard, memory_limit)
        self.assertEqual(expected_high, memory_high)
        stdout = io.StringIO()
        stderr = io.StringIO()
        with (
            mock_adaptive_host_metrics(runner, mem_available_bytes=available_memory) as (_budget, controller),
            mock.patch.object(
                controller, "effective_resource_envelope", return_value=(available_memory, 2.0),
            ),
            mock.patch.object(runner, "check_resource_gate", side_effect=mocked_resource_gate(pressure, available_memory)),
            mock.patch.object(runner, "_assert_ports_free"),
            mock.patch.object(runner, "ensure_config", return_value=config_path),
            mock.patch.object(runner, "start_resource_controller", return_value="synthetic-unit"),
            contextlib.redirect_stdout(stdout),
            contextlib.redirect_stderr(stderr),
        ):
            result = runner.main(
                ["--env-file", str(self.env_file)],
                command_runner=fake_command,
                sleeper=lambda _seconds: None,
            )

        self.assertEqual(0, result, stderr.getvalue())
        self.assertIn("Host swap pressure is severe", stderr.getvalue())
        image_probe = next(call for call in calls if call[:3] == ["podman", "run", "--rm"])
        runtime = next(call for call in calls if call[:3] == ["podman", "run", "--detach"])
        cgroup_readback = next(call for call in calls if call[:3] == ["podman", "exec", container_id])
        for command in (image_probe, runtime):
            self.assertEqual(f"{memory_limit}b", command[command.index("--memory") + 1])
            self.assertEqual(memory_limit, runner.parse_size(command[command.index("--memory") + 1]))
            self.assertLessEqual(memory_limit, 553 * 1024**2)
            self.assertEqual("0.300", command[command.index("--cpus") + 1])
            command_pairs = [command[index:index + 2] for index in range(len(command) - 1)]
            self.assertIn(["--cgroup-conf", f"memory.high={memory_high}"], command_pairs)
            self.assertIn(["--cgroup-conf", "memory.swap.max=0"], command_pairs)
        self.assertIn("/sys/fs/cgroup/memory.max", cgroup_readback)
        self.assertIn("/sys/fs/cgroup/memory.high", cgroup_readback)
        self.assertIn("/sys/fs/cgroup/memory.swap.max", cgroup_readback)
        self.assertIn("/sys/fs/cgroup/cpu.max", cgroup_readback)
        self.assertEqual(
            [str(memory_limit), str(memory_high), "0", "30000 100000"],
            cgroup_output.strip().splitlines(),
        )

        java_setting = next(value for value in runtime if value.startswith("JAVA_TOOL_OPTIONS="))
        java_options = java_setting.split("=", 1)[1].split()
        xms = runner.parse_size(next(option[4:] for option in java_options if option.startswith("-Xms")))
        xmx = runner.parse_size(next(option[4:] for option in java_options if option.startswith("-Xmx")))
        self.assertEqual(51 * 1024**2, xms)
        self.assertLessEqual(xms, xmx)
        self.assertEqual(207 * 1024**2, xmx)
        self.assertLessEqual(xmx, memory_high * 3 // 4)
        self.assertLessEqual(xmx, memory_limit // 2)
        self.assertIn("-XX:ActiveProcessorCount=1", java_options)
        self.assertNotIn(self.access_sentinel, repr(calls) + stdout.getvalue() + stderr.getvalue())
        self.assertNotIn(self.secret_sentinel, repr(calls) + stdout.getvalue() + stderr.getvalue())

    def test_initial_and_runtime_memory_high_below_256_are_allowed_and_reported(self):
        runner = load_runner()
        budget_module = load_resource_budget()
        controller = load_resource_controller()
        available_memory = 1000 * 1024**2
        hard_limit = 300 * 1024**2
        soft_limit = 150 * 1024**2
        budget = budget_module.compute_startup_budget(
            mem_available_bytes=available_memory,
            idle_fraction=0.5,
            available_cpus=2,
            configured_memory_cap_bytes=1536 * 1024**2,
            configured_cpu_cap_cpus=2,
            minimum_memory_bytes=256 * 1024**2,
            minimum_cpu_cap_cpus=0.01,
            share_percent=30,
            cpu_share_percent=30,
            memory_high_share_percent=15,
        )
        self.assertEqual(hard_limit, budget.memory_limit_bytes)
        self.assertGreaterEqual(budget.memory_limit_bytes, 256 * 1024**2)
        self.assertEqual(soft_limit, budget.memory_high_bytes)
        self.assertLess(budget.memory_high_bytes, 256 * 1024**2)

        cgroup_output = f"{hard_limit}\n{soft_limit}\n0\n30000 100000\n"
        calls = []

        def fake_readback(args, **kwargs):
            calls.append(list(args))
            return self.completed(stdout=cgroup_output)

        image = "registry.invalid/peergos:synthetic-tag"
        self.assertTrue(runner.verify_image_cgroup_limits(
            image,
            f"{hard_limit}b",
            "0.300",
            hard_limit,
            soft_limit,
            0.3,
            command_runner=fake_readback,
        ))
        self.assertTrue(runner.verify_cgroup_limits(
            SYNTHETIC_CONTAINER_ID,
            hard_limit,
            soft_limit,
            0.3,
            command_runner=fake_readback,
        ))
        image_probe, runtime_readback = calls
        image_pairs = [image_probe[index:index + 2] for index in range(len(image_probe) - 1)]
        self.assertIn(["--memory", f"{hard_limit}b"], image_pairs)
        self.assertIn(["--cgroup-conf", f"memory.high={soft_limit}"], image_pairs)
        self.assertIn(["--cgroup-conf", "memory.swap.max=0"], image_pairs)
        self.assertEqual(
            ["podman", "exec", SYNTHETIC_CONTAINER_ID, "cat"],
            runtime_readback[:4],
        )
        self.assertIn("/sys/fs/cgroup/memory.max", runtime_readback)
        self.assertIn("/sys/fs/cgroup/memory.high", runtime_readback)
        self.assertIn("/sys/fs/cgroup/memory.swap.max", runtime_readback)
        self.assertIn("/sys/fs/cgroup/cpu.max", runtime_readback)

        sample = controller.CgroupSample(
            memory_max_bytes=hard_limit,
            memory_current_bytes=100 * 1024**2,
            memory_high_bytes=soft_limit,
            memory_swap_max_bytes=0,
            cpu_limit_cpus=0.3,
            scope_memory_high_bytes=soft_limit,
        )

        def no_controller_command(*_args, **_kwargs):
            self.fail("matching synthetic limits must not trigger a Podman update")

        runtime_targets = controller.control_iteration(
            SYNTHETIC_CONTAINER_ID,
            mem_available_bytes=500 * 1024**2,
            idle_fraction=0.5,
            effective_cpus=2,
            sample=sample,
            memory_hard_limit_bytes=hard_limit,
            cpu_hard_limit_cpus=0.3,
            share_percent=30,
            command_runner=no_controller_command,
        )
        self.assertEqual(150 * 1024**2, runtime_targets.memory_high_bytes)
        self.assertTrue(runtime_targets.memory_high_below_startup_minimum)
        self.assertFalse(runtime_targets.memory_high_below_current)

    def test_hard_memory_budget_below_256_mib_minimum_fails_before_image_probe(self):
        runner = load_runner()
        budget_module = load_resource_budget()
        initial_memory = 900 * 1024**2
        available_memory = 850 * 1024**2
        pressure = budget_module.compute_swap_pressure_share(30, 1025)
        self.assertEqual(15, pressure.share_percent)
        self.write_env({
            "PEERGOS_MEMORY_LIMIT": "1536m",
            "PEERGOS_RESOURCE_MEMORY_MIN": "256m",
        })
        calls = []

        def fake_command(args, **kwargs):
            calls.append(list(args))
            if args[:3] == ["podman", "info", "--format"]:
                return self.completed(stdout="true v2\n")
            if args[:3] == ["podman", "container", "exists"]:
                return self.completed(returncode=1)
            self.fail(f"sub-minimum adaptive RAM must fail before image/runtime start: {args!r}")

        stdout = io.StringIO()
        stderr = io.StringIO()
        with (
            mock_adaptive_host_metrics(runner, mem_available_bytes=initial_memory) as (_budget, controller),
            mock.patch.object(
                controller,
                "effective_resource_envelope",
                side_effect=((initial_memory, 2.0), (available_memory, 2.0)),
            ),
            mock.patch.object(runner, "check_resource_gate", side_effect=mocked_resource_gate(pressure, initial_memory)),
            mock.patch.object(runner, "_assert_ports_free"),
            contextlib.redirect_stdout(stdout),
            contextlib.redirect_stderr(stderr),
        ):
            result = runner.main(["--env-file", str(self.env_file)], command_runner=fake_command)

        output = stdout.getvalue() + stderr.getvalue()
        self.assertEqual(2, result)
        self.assertIn(
            "Peergos startup blocked by RAM: effective host/cgroup RAM is 850.0 MiB, "
            "required 853.3 MiB, shortfall 3.3 MiB",
            stderr.getvalue(),
        )
        self.assertNotIn("Traceback", output)
        self.assertNotIn(self.access_sentinel, output)
        self.assertNotIn(self.secret_sentinel, output)
        self.assertFalse(any(call[:3] == ["podman", "run", "--rm"] for call in calls))
        self.assertFalse(any(call[:3] == ["podman", "run", "--detach"] for call in calls))

    def _assert_resource_error_returns_concise_failure(self, error_source):
        runner = load_runner()
        calls = []

        def fake_command(args, **kwargs):
            calls.append(list(args))
            if args[:3] == ["podman", "info", "--format"]:
                return self.completed(stdout="true v2\n")
            if args[:3] == ["podman", "container", "exists"]:
                return self.completed(returncode=1)
            self.fail(f"resource failure must happen before image/runtime start: {args!r}")

        stdout = io.StringIO()
        stderr = io.StringIO()
        with mock_adaptive_host_metrics(runner) as (budget_module, controller):
            if error_source == "budget":
                message = "synthetic adaptive budget failure"
                failure = budget_module.ResourceBudgetError(message)
                error_patch = mock.patch.object(budget_module, "compute_startup_assessment", side_effect=failure)
                pressure_patch = mock.patch.object(
                    runner,
                    "check_resource_gate",
                    side_effect=mocked_resource_gate(budget_module.compute_swap_pressure_share(30, 0)),
                )
                effective_memory = mock.patch.object(
                    controller, "effective_resource_envelope", return_value=(8 * 1024**3, 2.0),
                )
            elif error_source == "controller":
                message = "synthetic controller resource failure"
                failure = controller.ResourceBudgetError(message)
                error_patch = contextlib.nullcontext()
                pressure_patch = mock.patch.object(
                    runner,
                    "check_resource_gate",
                    side_effect=mocked_resource_gate(budget_module.compute_swap_pressure_share(30, 0)),
                )
                effective_memory = mock.patch.object(
                    controller, "effective_resource_envelope", side_effect=failure,
                )
            else:
                message = "synthetic swap pressure resource failure"
                failure = budget_module.ResourceBudgetError(message)
                error_patch = contextlib.nullcontext()
                pressure_patch = mock.patch.object(runner, "check_resource_gate", side_effect=failure)
                effective_memory = mock.patch.object(
                    controller, "effective_resource_envelope", return_value=(8 * 1024**3, 2.0),
                )
            with (
                error_patch,
                effective_memory,
                pressure_patch,
                mock.patch.object(runner, "_assert_ports_free"),
                contextlib.redirect_stdout(stdout),
                contextlib.redirect_stderr(stderr),
            ):
                result = runner.main(["--env-file", str(self.env_file)], command_runner=fake_command)

        output = stdout.getvalue() + stderr.getvalue()
        self.assertEqual(2, result)
        self.assertIn(message, stderr.getvalue())
        self.assertNotIn("Traceback", output)
        self.assertNotIn(self.access_sentinel, output)
        self.assertNotIn(self.secret_sentinel, output)
        self.assertFalse(any(call[:3] == ["podman", "run", "--rm"] for call in calls))
        self.assertFalse(any(call[:3] == ["podman", "run", "--detach"] for call in calls))

    def test_budget_resource_error_returns_exit_two_without_traceback_or_secret(self):
        self._assert_resource_error_returns_concise_failure("budget")

    def test_controller_resource_error_returns_exit_two_without_traceback_or_secret(self):
        self._assert_resource_error_returns_concise_failure("controller")

    def test_swap_pressure_resource_error_returns_exit_two_without_traceback_or_secret(self):
        self._assert_resource_error_returns_concise_failure("pressure")

    def test_malformed_initial_meminfo_returns_safe_error_before_image_probe(self):
        runner = load_runner()
        controller = load_resource_controller()
        proc_root = self.root / "proc-malformed"
        proc_root.mkdir()
        (proc_root / "meminfo").write_text(
            "MemTotal: 8388608 kB\nMemAvailable: not-a-number kB\n",
            encoding="ascii",
        )
        (proc_root / "stat").write_text(
            "cpu0 100 0 0 100 0 0 0 0\n"
            "cpu1 100 0 0 100 0 0 0 0\n",
            encoding="ascii",
        )
        calls = []

        def fake_command(args, **kwargs):
            calls.append(list(args))
            if args[:3] == ["podman", "info", "--format"]:
                return self.completed(stdout="true v2\n")
            if args[:3] == ["podman", "container", "exists"]:
                return self.completed(returncode=1)
            self.fail(f"malformed initial RAM must fail before image/runtime probes: {args!r}")

        stdout, stderr = io.StringIO(), io.StringIO()
        with (
            mock.patch.object(runner, "resolve_transport_profile", return_value="dual-stack"),
            mock.patch.object(runner, "_assert_ports_free"),
            mock.patch.object(controller, "allowed_cpu_ids", return_value=frozenset({0, 1})),
            contextlib.redirect_stdout(stdout),
            contextlib.redirect_stderr(stderr),
        ):
            result = runner.main(
                ["--env-file", str(self.env_file)],
                command_runner=fake_command,
                proc_root=proc_root,
                cgroup_root=self.root / "cgroup",
            )

        output = stdout.getvalue() + stderr.getvalue()
        self.assertEqual(2, result)
        self.assertEqual("", stdout.getvalue())
        self.assertEqual("Could not read the initial host RAM measurement safely.\n", stderr.getvalue())
        self.assertNotIn("not-a-number", output)
        self.assertNotIn("Traceback", output)
        self.assertNotIn(self.access_sentinel, output)
        self.assertNotIn(self.secret_sentinel, output)
        self.assertFalse(any(call[:3] == ["podman", "run", "--rm"] for call in calls))
        self.assertFalse(any(call[:3] == ["podman", "run", "--detach"] for call in calls))
        self.assertFalse((self.data_dir / "config").exists())

    def test_budget_below_512_mib_minimum_fails_before_image_probe(self):
        runner = load_runner()
        self.write_env({
            "PEERGOS_MEMORY_LIMIT": "511m",
            "PEERGOS_RESOURCE_MEMORY_MIN": "512m",
        })
        calls = []

        def unexpected_command(args, **kwargs):
            calls.append(list(args))
            self.fail(f"a sub-minimum budget must fail before local service checks: {args!r}")

        stdout = io.StringIO()
        stderr = io.StringIO()
        with (
            mock.patch.object(runner, "resolve_transport_profile", return_value="dual-stack"),
            contextlib.redirect_stdout(stdout),
            contextlib.redirect_stderr(stderr),
        ):
            result = runner.main(["--env-file", str(self.env_file)], command_runner=unexpected_command)

        output = stdout.getvalue() + stderr.getvalue()
        self.assertEqual(2, result)
        self.assertIn(
            "PEERGOS_MEMORY_LIMIT cannot provide the configured RAM minimum and safe JVM heap",
            stderr.getvalue(),
        )
        self.assertNotIn("Traceback", output)
        self.assertNotIn(self.access_sentinel, output)
        self.assertNotIn(self.secret_sentinel, output)
        self.assertEqual([], calls)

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
                return self.completed(stdout="1073741824\n1073741824\n0\n200000 100000\n")
            self.fail("server or later Podman commands must not run after a cgroup mismatch")

        stdout = io.StringIO()
        stderr = io.StringIO()
        with (
            mock_adaptive_host_metrics(runner),
            mock.patch.object(runner, "_assert_ports_free"),
            mock.patch.object(
                runner,
                "check_resource_gate",
                side_effect=mocked_resource_gate(load_resource_budget().compute_swap_pressure_share(30, 0)),
            ),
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

    def test_parent_cgroup_headroom_below_startup_minimum_refuses_before_image_probe(self):
        runner = load_runner()
        budget_module = load_resource_budget()
        calls = []

        def fake_command(args, **kwargs):
            calls.append(list(args))
            if args[:3] == ["podman", "info", "--format"]:
                return self.completed(stdout="true v2\n")
            if args[:3] == ["podman", "container", "exists"]:
                return self.completed(returncode=1)
            self.fail(f"no image probe or service should be started: {args!r}")

        stdout = io.StringIO()
        stderr = io.StringIO()
        with (
            mock_adaptive_host_metrics(runner) as (_budget, controller),
            mock.patch.object(controller, "effective_resource_envelope", return_value=(800 * 1024**2, 2.0)),
            mock.patch.object(runner, "_assert_ports_free"),
            mock.patch.object(
                runner,
                "check_resource_gate",
                side_effect=mocked_resource_gate(
                    budget_module.compute_swap_pressure_share(30, 0), 800 * 1024**2,
                ),
            ) as resource_gate,
            contextlib.redirect_stdout(stdout),
            contextlib.redirect_stderr(stderr),
        ):
            result = runner.main(["--env-file", str(self.env_file)], command_runner=fake_command)

        self.assertEqual(2, result)
        self.assertIn(
            "Peergos startup blocked by RAM: effective host/cgroup RAM is 800.0 MiB, "
            "required 853.3 MiB, shortfall 53.3 MiB",
            stderr.getvalue(),
        )
        self.assertFalse(any(call[:3] == ["podman", "run", "--rm"] for call in calls))
        self.assertFalse(any(call[:3] == ["podman", "run", "--detach"] for call in calls))
        self.assertFalse((self.data_dir / "config").exists())
        resource_gate.assert_called_once()

    def test_preview_port_collision_refuses_runtime_before_config_or_server(self):
        runner = load_runner()
        calls = []

        def fake_command(args, **kwargs):
            calls.append(list(args))
            if args[:3] == ["podman", "info", "--format"]:
                return self.completed(stdout="true v2\n")
            if args[:3] == ["podman", "run", "--rm"]:
                return self.completed(stdout="1610612736\n1610612736\n0\n200000 100000\n")
            if args[:3] == ["podman", "container", "exists"]:
                return self.completed(returncode=1)
            self.fail("runtime must stop at the occupied preview port")

        stdout = io.StringIO()
        stderr = io.StringIO()
        with (
            mock.patch.object(runner, "resolve_transport_profile", return_value="dual-stack"),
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
        container_id = SYNTHETIC_CONTAINER_ID
        self.write_env({"PEERGOS_CONTAINER_NAME": selected_name})

        def fake_command(args, **kwargs):
            calls.append(list(args))
            if args[:3] == ["podman", "info", "--format"]:
                return self.completed(stdout="true v2\n")
            if args[:3] == ["podman", "container", "exists"]:
                self.assertEqual(["podman", "container", "exists", selected_name], args)
                return self.completed(returncode=1)
            if args[:3] == ["podman", "run", "--rm"]:
                return self.completed(stdout="1610612736\n1610612736\n0\n30000 100000\n")
            if args[:3] == ["podman", "run", "--detach"]:
                self.assertEqual(selected_name, args[args.index("--name") + 1])
                return self.completed(stdout=container_id + "\n")
            if args[:3] == ["podman", "exec", container_id]:
                return self.completed(stdout="1073741824\n1073741824\n0\n30000 100000\n")
            if args[:3] == ["podman", "stop", "--time"]:
                return self.completed()
            if args[:3] == ["podman", "inspect", "--format"]:
                self.assertEqual(container_id, args[-1])
                return self.completed(stdout="false\n")
            self.fail("unexpected mocked command")

        stdout = io.StringIO()
        stderr = io.StringIO()
        with (
            mock_adaptive_host_metrics(runner),
            mock.patch.object(
                runner,
                "check_resource_gate",
                side_effect=mocked_resource_gate(load_resource_budget().compute_swap_pressure_share(30, 0)),
            ),
            mock.patch.object(runner, "_assert_ports_free"),
            contextlib.redirect_stdout(stdout),
            contextlib.redirect_stderr(stderr),
        ):
            result = runner.main(["--env-file", str(self.env_file)], command_runner=fake_command)

        self.assertEqual(2, result)
        self.assertIn(["podman", "stop", "--time", "10", container_id], calls)
        name_free_call = next(call for call in calls if call[:3] == ["podman", "container", "exists"])
        run_call = next(call for call in calls if call[:3] == ["podman", "run", "--detach"])
        cgroup_call = next(call for call in calls if call[:3] == ["podman", "exec", container_id])
        stop_call = next(call for call in calls if call[:3] == ["podman", "stop", "--time"])
        self.assertEqual(selected_name, name_free_call[3])
        self.assertEqual(selected_name, run_call[run_call.index("--name") + 1])
        self.assertEqual(container_id, cgroup_call[2])
        self.assertEqual(container_id, stop_call[-1])
        self.assertNotIn(self.access_sentinel, stdout.getvalue() + stderr.getvalue())
        self.assertNotIn(self.secret_sentinel, stdout.getvalue() + stderr.getvalue())


class PeergosAdaptiveResourceBudgetTests(unittest.TestCase):
    GIB = 1024**3
    MIB = 1024**2

    def test_startup_budget_is_capped_by_free_ram_and_idle_cpu(self):
        budget = load_resource_budget().compute_startup_budget(
            mem_available_bytes=8 * self.GIB,
            idle_fraction=0.5,
            available_cpus=8,
            configured_memory_cap_bytes=3 * self.GIB,
            configured_cpu_cap_cpus=4,
            minimum_memory_bytes=768 * self.MIB,
            minimum_cpu_cap_cpus=0.1,
            share_percent=30,
        )

        self.assertEqual((8 * self.GIB * 30 // 100 // self.MIB) * self.MIB, budget.memory_limit_bytes)
        self.assertLessEqual(budget.memory_limit_bytes, 8 * self.GIB * 0.30)
        self.assertAlmostEqual(1.2, budget.cpu_limit_cpus)
        self.assertLessEqual(budget.cpu_limit_cpus, 8 * 0.5 * 0.30)
        self.assertGreaterEqual(budget.memory_high_bytes, self.MIB)
        self.assertLessEqual(budget.memory_high_bytes, budget.memory_limit_bytes)
        self.assertGreaterEqual(budget.java_heap_bytes, 64 * self.MIB)
        self.assertLessEqual(budget.java_heap_bytes, budget.memory_limit_bytes // 2)
        self.assertEqual(1, budget.java_active_processors)

    def test_startup_budget_respects_configured_hard_caps(self):
        budget = load_resource_budget().compute_startup_budget(
            mem_available_bytes=64 * self.GIB,
            idle_fraction=1.0,
            available_cpus=32,
            configured_memory_cap_bytes=2 * self.GIB,
            configured_cpu_cap_cpus=1.0,
            minimum_memory_bytes=768 * self.MIB,
            minimum_cpu_cap_cpus=0.1,
            share_percent=30,
        )

        self.assertEqual(2 * self.GIB, budget.memory_limit_bytes)
        self.assertEqual(1.0, budget.cpu_limit_cpus)
        self.assertLessEqual(budget.java_heap_bytes, budget.memory_limit_bytes // 2)

    def test_startup_fails_closed_when_available_budget_is_below_minimum(self):
        budget_module = load_resource_budget()
        case = {
            "mem_available_bytes": self.GIB,
            "idle_fraction": 1.0,
            "available_cpus": 8,
            "configured_memory_cap_bytes": 2 * self.GIB,
            "configured_cpu_cap_cpus": 2,
            "minimum_memory_bytes": 768 * self.MIB,
            "minimum_cpu_cap_cpus": 0.01,
        }
        with self.assertRaisesRegex(
            budget_module.ResourceBudgetError,
            r"Peergos RAM startup blocked: effective available RAM is 1024\.0 MiB, "
            r"required 2560\.0 MiB, shortfall 1536\.0 MiB",
        ):
            budget_module.compute_startup_budget(**case)

    def test_startup_cpu_floor_is_flagged_but_does_not_claim_useful_service(self):
        budget = load_resource_budget().compute_startup_budget(
            mem_available_bytes=8 * self.GIB,
            idle_fraction=0,
            available_cpus=8,
            configured_memory_cap_bytes=2 * self.GIB,
            configured_cpu_cap_cpus=2,
            minimum_memory_bytes=768 * self.MIB,
            minimum_cpu_cap_cpus=0.01,
            share_percent=30,
        )

        self.assertEqual(0.01, budget.cpu_limit_cpus)
        self.assertTrue(budget.cpu_floor_applied)
        self.assertEqual(1, budget.java_active_processors)

    def test_budget_rejects_malformed_resource_measurements_and_shares(self):
        budget_module = load_resource_budget()
        valid = {
            "mem_available_bytes": 8 * self.GIB,
            "idle_fraction": 0.5,
            "available_cpus": 8,
            "configured_memory_cap_bytes": 2 * self.GIB,
            "configured_cpu_cap_cpus": 2,
            "minimum_memory_bytes": 768 * self.MIB,
            "minimum_cpu_cap_cpus": 0.01,
        }
        invalid_cases = (
            {"share_percent": 31},
            {"share_percent": 0},
            {"idle_fraction": float("nan")},
            {"idle_fraction": 1.01},
            {"available_cpus": 0},
            {"configured_cpu_cap_cpus": 0.005},
        )
        for override in invalid_cases:
            with self.subTest(override=override), self.assertRaises(budget_module.ResourceBudgetError):
                budget_module.compute_startup_budget(**(valid | override))

    def test_runtime_budget_uses_soft_memory_headroom_and_cpu_share(self):
        targets = load_resource_budget().compute_runtime_targets(
            mem_available_bytes=4 * self.GIB,
            memory_current_bytes=512 * self.MIB,
            idle_fraction=0.5,
            effective_cpus=4,
            memory_hard_limit_bytes=2 * self.GIB,
            cpu_hard_limit_cpus=2,
            share_percent=30,
            minimum_runtime_cpu_cpus=0.01,
        )

        expected_high = 4 * self.GIB * 30 // 100
        self.assertEqual(expected_high, targets.memory_high_bytes)
        self.assertGreater(targets.memory_high_bytes, 512 * self.MIB)
        self.assertAlmostEqual(0.6, targets.cpu_limit_cpus)
        self.assertLessEqual(targets.cpu_limit_cpus, 4 * 0.5 * 0.30)
        self.assertFalse(targets.memory_high_below_startup_minimum)
        self.assertFalse(targets.cpu_floor_applied)
        self.assertFalse(targets.memory_high_below_current)

    def test_runtime_zero_free_resources_preserves_working_set_and_flags_cpu_floor(self):
        targets = load_resource_budget().compute_runtime_targets(
            mem_available_bytes=0,
            memory_current_bytes=2 * self.GIB,
            idle_fraction=0,
            effective_cpus=4,
            memory_hard_limit_bytes=2 * self.GIB,
            cpu_hard_limit_cpus=2,
            share_percent=30,
            minimum_runtime_cpu_cpus=0.01,
        )

        self.assertEqual(2 * self.GIB, targets.memory_high_bytes, "existing memory stays within the hard cap")
        self.assertEqual(0.01, targets.cpu_limit_cpus)
        self.assertFalse(targets.memory_high_below_startup_minimum)
        self.assertTrue(targets.cpu_floor_applied, "the floor is an explicit exception to the free-CPU share")
        self.assertFalse(targets.memory_high_below_current)

    def test_runtime_low_available_memory_keeps_bounded_working_set_headroom(self):
        targets = load_resource_budget().compute_runtime_targets(
            mem_available_bytes=1024 * self.MIB,
            memory_current_bytes=400 * self.MIB,
            idle_fraction=0.5,
            effective_cpus=4,
            memory_hard_limit_bytes=550 * self.MIB,
            cpu_hard_limit_cpus=2,
            share_percent=30,
        )
        self.assertEqual(432 * self.MIB, targets.memory_high_bytes)
        self.assertFalse(targets.memory_high_below_current)

    def test_runtime_working_set_headroom_never_exceeds_hard_limit(self):
        targets = load_resource_budget().compute_runtime_targets(
            mem_available_bytes=1024 * self.MIB,
            memory_current_bytes=540 * self.MIB,
            idle_fraction=0.5,
            effective_cpus=4,
            memory_hard_limit_bytes=550 * self.MIB,
            cpu_hard_limit_cpus=2,
            share_percent=30,
        )
        self.assertEqual(550 * self.MIB, targets.memory_high_bytes)


class PeergosAdaptiveControllerTests(unittest.TestCase):
    GIB = 1024**3
    MIB = 1024**2
    CONTAINER_ID = SYNTHETIC_CONTAINER_ID
    HARD_MEMORY = 2 * GIB
    HARD_CPU = 1.0

    @staticmethod
    def completed(returncode=0, stdout="", stderr=""):
        return subprocess.CompletedProcess(args=[], returncode=returncode, stdout=stdout, stderr=stderr)

    def run_controller_stop(self, stop_result, inspect_result):
        controller = load_resource_controller()
        calls = []

        def fake_command(args, **kwargs):
            calls.append((list(args), kwargs))
            if args[:2] == ["podman", "stop"]:
                if isinstance(stop_result, BaseException):
                    raise stop_result
                return stop_result
            if args[:2] == ["podman", "inspect"]:
                if isinstance(inspect_result, BaseException):
                    raise inspect_result
                return inspect_result
            raise AssertionError(f"unexpected mocked command: {args!r}")

        return controller, calls, lambda: controller._safe_stop_own_container(self.CONTAINER_ID, fake_command)

    def cgroup_output(
        self,
        memory_high,
        cpu_quota,
        memory_current=512 * 1024**2,
        swap_max=0,
        memory_max=None,
    ):
        hard_memory = self.HARD_MEMORY if memory_max is None else memory_max
        return (
            f"{hard_memory}\n{memory_current}\n{memory_high}\n{swap_max}\n"
            f"{int(cpu_quota * 100000)} 100000\n"
        )

    def write_runtime_cgroup_fixture(
        self,
        root: Path,
        *,
        memory_high,
        cpu_quota,
        memory_current=512 * 1024**2,
        swap_max=0,
        memory_max=None,
        scope_memory_high=None,
        scope_memory_current=None,
        scope_swap_max=None,
        scope_memory_max=None,
        scope_cpu_quota=None,
        process_relative="peergos",
    ):
        """Create a synthetic leaf below this container's systemd scope."""
        pid = 4242
        hard_memory = self.HARD_MEMORY if memory_max is None else memory_max
        proc_root = root / "proc"
        cgroup_root = root / "sys" / "fs" / "cgroup"
        scope_relative = f"user.slice/libpod-{self.CONTAINER_ID}.scope"
        leaf_relative = f"{scope_relative}/{process_relative}"
        scope = cgroup_root / scope_relative
        leaf = cgroup_root / leaf_relative
        scope.mkdir(parents=True, exist_ok=True)
        leaf.mkdir(parents=True, exist_ok=True)
        pid_cgroup = proc_root / str(pid) / "cgroup"
        pid_cgroup.parent.mkdir(parents=True, exist_ok=True)
        pid_cgroup.write_text(f"0::/{leaf_relative}\n", encoding="ascii")
        (pid_cgroup.parent / "stat").write_text(
            f"{pid} (java process) S " + "0 " * 18 + "987\n", encoding="ascii",
        )
        (leaf / "memory.max").write_text(f"{hard_memory}\n", encoding="ascii")
        (leaf / "memory.current").write_text(f"{memory_current}\n", encoding="ascii")
        (leaf / "memory.high").write_text(f"{memory_high}\n", encoding="ascii")
        (leaf / "memory.swap.max").write_text(f"{swap_max}\n", encoding="ascii")
        (leaf / "cpu.max").write_text(f"{int(cpu_quota * 100000)} 100000\n", encoding="ascii")
        parent_high = memory_high if scope_memory_high is None else scope_memory_high
        parent_current = memory_current if scope_memory_current is None else scope_memory_current
        parent_swap = swap_max if scope_swap_max is None else scope_swap_max
        parent_memory = hard_memory if scope_memory_max is None else scope_memory_max
        parent_cpu = cpu_quota if scope_cpu_quota is None else scope_cpu_quota
        (scope / "memory.max").write_text(f"{parent_memory}\n", encoding="ascii")
        (scope / "memory.current").write_text(f"{parent_current}\n", encoding="ascii")
        (scope / "memory.high").write_text(f"{parent_high}\n", encoding="ascii")
        (scope / "memory.swap.max").write_text(f"{parent_swap}\n", encoding="ascii")
        (scope / "cpu.max").write_text(f"{int(parent_cpu * 100000)} 100000\n", encoding="ascii")
        return proc_root, cgroup_root, scope, leaf, pid

    def runtime_controller_command(
        self,
        args,
        *,
        pid,
        running=True,
        canonical_id=None,
        controlgroup_path=None,
    ):
        """Return the mocked inspect/scope response for controller tests."""
        canonical_id = self.CONTAINER_ID if canonical_id is None else canonical_id
        controlgroup_path = (
            f"/user.slice/libpod-{canonical_id}.scope"
            if controlgroup_path is None else controlgroup_path
        )
        if args[:3] == ["podman", "inspect", "--format"]:
            if args[3] == "{{.State.Running}}":
                return self.completed(stdout=f"{str(running).lower()}\n")
            if args[3] == "{{.Id}}|{{.State.Running}}|{{.State.Pid}}":
                pid_value = pid if running else 0
                return self.completed(
                    stdout=f"{canonical_id}|{str(running).lower()}|{pid_value}\n",
                )
        if args[:3] == ["systemctl", "--user", "show"]:
            return self.completed(stdout=f"{controlgroup_path}\n")
        return None

    def update_runtime_cpu_file(self, leaf: Path, cpu_quota: float):
        (leaf / "cpu.max").write_text(
            f"{int(cpu_quota * 100000)} 100000\n", encoding="ascii",
        )

    def write_parent_cgroup_fixture(self, root: Path):
        proc_root = root / "proc"
        cgroup_root = root / "sys" / "fs" / "cgroup"
        self_cgroup = proc_root / "self" / "cgroup"
        self_cgroup.parent.mkdir(parents=True, exist_ok=True)
        self_cgroup.write_text("0::/user.slice/test.slice\n", encoding="ascii")
        leaf = cgroup_root / "user.slice" / "test.slice"
        parent = cgroup_root / "user.slice"
        leaf.mkdir(parents=True, exist_ok=True)
        parent.mkdir(parents=True, exist_ok=True)
        (leaf / "memory.max").write_text(f"{4 * self.GIB}\n", encoding="ascii")
        (leaf / "memory.current").write_text(f"{2 * self.GIB}\n", encoding="ascii")
        (leaf / "cpu.max").write_text("200000 100000\n", encoding="ascii")
        (parent / "memory.max").write_text(f"{3 * self.GIB}\n", encoding="ascii")
        (parent / "memory.current").write_text(f"{1 * self.GIB}\n", encoding="ascii")
        (parent / "cpu.max").write_text("150000 100000\n", encoding="ascii")
        return proc_root, cgroup_root

    def test_parent_cgroup_envelope_caps_host_memory_and_affinity_by_nearest_constraints(self):
        controller = load_resource_controller()
        with tempfile.TemporaryDirectory() as temporary:
            proc_root, cgroup_root = self.write_parent_cgroup_fixture(Path(temporary))

            parent_memory, parent_cpu = controller.read_parent_cgroup_envelope(proc_root, cgroup_root)
            available, cpus = controller.effective_resource_envelope(
                8 * self.GIB,
                frozenset({0, 1, 2, 3}),
                proc_root=proc_root,
                cgroup_root=cgroup_root,
            )

        self.assertEqual(2 * self.GIB, parent_memory)
        self.assertEqual(1.5, parent_cpu)
        self.assertEqual(2 * self.GIB, available, "effective memory is min(host MemAvailable, parent headroom)")
        self.assertEqual(1.5, cpus, "effective CPU is min(affinity count, parent cpu.max quota)")

    def test_unreadable_parent_cgroup_falls_back_to_host_memavailable_and_affinity(self):
        controller = load_resource_controller()
        with tempfile.TemporaryDirectory() as temporary:
            proc_root = Path(temporary) / "proc"
            cgroup_root = Path(temporary) / "sys" / "fs" / "cgroup"
            parent_memory, parent_cpu = controller.read_parent_cgroup_envelope(proc_root, cgroup_root)
            available, cpus = controller.effective_resource_envelope(
                2 * self.GIB,
                frozenset({2, 4}),
                proc_root=proc_root,
                cgroup_root=cgroup_root,
            )

        self.assertIsNone(parent_memory)
        self.assertIsNone(parent_cpu)
        self.assertEqual(2 * self.GIB, available)
        self.assertEqual(2.0, cpus)

    def test_controller_cgroup_read_requires_zero_swap_and_exact_hard_limits(self):
        controller = load_resource_controller()
        calls = []

        with tempfile.TemporaryDirectory() as temporary:
            proc_root, cgroup_root, _scope, _leaf, pid = self.write_runtime_cgroup_fixture(
                Path(temporary), memory_high=1024 * self.MIB, cpu_quota=0.5,
            )

            def fake_command(args, **kwargs):
                calls.append((list(args), kwargs))
                result = self.runtime_controller_command(args, pid=pid)
                if result is not None:
                    return result
                self.fail(f"unexpected mocked command: {args!r}")

            with mock.patch.dict(os.environ, {"S3_SECRET_KEY": "SYNTHETIC_SECRET_SENTINEL"}):
                sample = controller.read_cgroup_sample(
                    self.CONTAINER_ID, self.HARD_MEMORY, self.HARD_CPU,
                    command_runner=fake_command,
                    proc_root=proc_root,
                    cgroup_root=cgroup_root,
                )

        self.assertEqual(self.HARD_MEMORY, sample.memory_max_bytes)
        self.assertEqual(0, sample.memory_swap_max_bytes)
        self.assertEqual(0.5, sample.cpu_limit_cpus)
        self.assertEqual(1024 * self.MIB, sample.scope_memory_high_bytes)
        self.assertTrue(all("S3_SECRET_KEY" not in call[1]["env"] for call in calls))
        self.assertNotIn("SYNTHETIC_SECRET_SENTINEL", repr(calls))

    def test_controller_cgroup_read_fails_closed_for_swap_or_limit_mismatch(self):
        controller = load_resource_controller()
        cases = (
            {"memory_high": 1024 * self.MIB, "cpu_quota": 0.5, "swap_max": 1},
            {"memory_high": 1024 * self.MIB, "cpu_quota": 0.5, "memory_max": self.HARD_MEMORY + 1},
            {"memory_high": 1024 * self.MIB, "cpu_quota": 2.0},
        )
        for case in cases:
            with self.subTest(case=case), tempfile.TemporaryDirectory() as temporary:
                proc_root, cgroup_root, _scope, _leaf, pid = self.write_runtime_cgroup_fixture(
                    Path(temporary), **case,
                )

                def fake_command(args, **kwargs):
                    result = self.runtime_controller_command(args, pid=pid)
                    if result is not None:
                        return result
                    self.fail(f"unexpected mocked command: {args!r}")

                with self.assertRaises(controller.ResourceBudgetError):
                    controller.read_cgroup_sample(
                        self.CONTAINER_ID, self.HARD_MEMORY, self.HARD_CPU,
                        command_runner=fake_command,
                        proc_root=proc_root,
                        cgroup_root=cgroup_root,
                    )

    def test_controller_resolves_only_the_canonical_container_scope_and_leaf(self):
        controller = load_resource_controller()
        cases = (
            {
                "name": "inspect canonical ID mismatch",
                "canonical_id": "f" * 64,
                "controlgroup_path": None,
                "alternate_scope": None,
            },
            {
                "name": "scope unit mismatch",
                "canonical_id": None,
                "controlgroup_path": "/user.slice/not-the-container.scope",
                "alternate_scope": None,
            },
            {
                "name": "PID leaf outside reported scope",
                "canonical_id": None,
                "controlgroup_path": None,
                "alternate_scope": f"/user.slice/other/libpod-{self.CONTAINER_ID}.scope",
            },
        )
        for case in cases:
            with self.subTest(case=case["name"]), tempfile.TemporaryDirectory() as temporary:
                proc_root, cgroup_root, scope, leaf, pid = self.write_runtime_cgroup_fixture(
                    Path(temporary), memory_high=512 * self.MIB, cpu_quota=0.5,
                )
                alternate_scope = case["alternate_scope"]
                if alternate_scope is not None:
                    (cgroup_root / alternate_scope.lstrip("/")).mkdir(parents=True)
                calls = []

                def fake_command(args, **kwargs):
                    calls.append(list(args))
                    response = self.runtime_controller_command(
                        args,
                        pid=pid,
                        canonical_id=case["canonical_id"],
                        controlgroup_path=(
                            case["controlgroup_path"]
                            if case["controlgroup_path"] is not None
                            else alternate_scope
                        ),
                    )
                    if response is not None:
                        return response
                    self.fail(f"unexpected mocked command: {args!r}")

                with mock.patch.object(controller, "_write_memory_high") as write_high:
                    with self.assertRaises(controller.ResourceBudgetError):
                        controller._container_cgroup_paths(
                            self.CONTAINER_ID,
                            fake_command,
                            proc_root=proc_root,
                            cgroup_root=cgroup_root,
                        )
                    write_high.assert_not_called()
                self.assertFalse(any(args[:2] == ["podman", "update"] for args in calls))
                self.assertEqual(f"{512 * self.MIB}\n", (leaf / "memory.high").read_text(encoding="ascii"))
                self.assertTrue(scope.is_dir())

    def test_controller_applies_and_verifies_only_requested_container_limits(self):
        controller = load_resource_controller()
        budget = load_resource_budget()
        targets = budget.compute_runtime_targets(
            mem_available_bytes=4 * self.GIB,
            memory_current_bytes=512 * self.MIB,
            idle_fraction=0.555,
            effective_cpus=2,
            memory_hard_limit_bytes=self.HARD_MEMORY,
            cpu_hard_limit_cpus=self.HARD_CPU,
            share_percent=30,
        )
        calls = []
        events = []

        with tempfile.TemporaryDirectory() as temporary:
            proc_root, cgroup_root, scope, leaf, pid = self.write_runtime_cgroup_fixture(
                Path(temporary),
                memory_high=512 * self.MIB,
                cpu_quota=0.5,
                # The scope can retain broader hard controls than the leaf.
                scope_swap_max=1,
                scope_cpu_quota=0.75,
            )

            def fake_command(args, **kwargs):
                calls.append((list(args), kwargs))
                events.append(("command", list(args)))
                result = self.runtime_controller_command(args, pid=pid)
                if result is not None:
                    return result
                if args[:2] == ["podman", "update"]:
                    self.assertEqual(
                        ["podman", "update", "--cpus", f"{targets.cpu_limit_cpus:.3f}", self.CONTAINER_ID],
                        list(args),
                    )
                    # Mimic Podman's stale reservation re-applying the previous high value.
                    (leaf / "memory.high").write_text(f"{512 * self.MIB}\n", encoding="ascii")
                    (scope / "memory.high").write_text(f"{512 * self.MIB}\n", encoding="ascii")
                    (leaf / "cpu.max").write_text(
                        f"{int(targets.cpu_limit_cpus * 100000)} 100000\n", encoding="ascii",
                    )
                    return self.completed()
                self.fail(f"unexpected mocked command: {args!r}")

            write_memory_high = controller._write_memory_high

            def tracked_write(path, target):
                events.append(("write", Path(path)))
                return write_memory_high(path, target)

            with mock.patch.object(controller, "_write_memory_high", side_effect=tracked_write):
                sample = controller.apply_runtime_targets(
                    self.CONTAINER_ID, targets, self.HARD_MEMORY, self.HARD_CPU,
                    command_runner=fake_command,
                    page_size_bytes=4096,
                    proc_root=proc_root,
                    cgroup_root=cgroup_root,
                )
            final_high = int((leaf / "memory.high").read_text(encoding="ascii"))
            final_scope_high = int((scope / "memory.high").read_text(encoding="ascii"))
            final_leaf_controls = tuple(
                (leaf / name).read_text(encoding="ascii").strip()
                for name in ("memory.max", "memory.swap.max")
            )
            final_scope_controls = tuple(
                (scope / name).read_text(encoding="ascii").strip()
                for name in ("memory.max", "memory.swap.max")
            )
            final_scope_cpu = float((scope / "cpu.max").read_text(encoding="ascii").split()[0]) / 100000

        expected_high = targets.memory_high_bytes // 4096 * 4096
        update_calls = [call[0] for call in calls if call[0][:2] == ["podman", "update"]]
        self.assertEqual([["podman", "update", "--cpus", f"{targets.cpu_limit_cpus:.3f}", self.CONTAINER_ID]], update_calls)
        self.assertEqual(expected_high, final_high)
        self.assertEqual(expected_high, final_scope_high)
        self.assertEqual(expected_high, sample.memory_high_bytes)
        self.assertEqual(expected_high, sample.scope_memory_high_bytes)
        self.assertLessEqual(sample.memory_max_bytes, self.HARD_MEMORY)
        self.assertEqual(0, sample.memory_swap_max_bytes)
        self.assertAlmostEqual(targets.cpu_limit_cpus, sample.cpu_limit_cpus, places=3)
        self.assertEqual((str(self.HARD_MEMORY), "0"), final_leaf_controls)
        self.assertEqual((str(self.HARD_MEMORY), "1"), final_scope_controls)
        self.assertLessEqual(final_scope_cpu, self.HARD_CPU)
        update_index = next(i for i, (kind, args) in enumerate(events) if kind == "command" and args[:2] == ["podman", "update"])
        scope_write_index = next(i for i, (kind, path) in enumerate(events) if kind == "write" and path == scope)
        leaf_write_index = next(i for i, (kind, path) in enumerate(events) if kind == "write" and path == leaf)
        self.assertLess(update_index, scope_write_index)
        self.assertLess(scope_write_index, leaf_write_index)
        self.assertNotIn("--memory-reservation", repr(calls))
        self.assertNotIn("guuu-peergos-test", repr(calls), "legacy container must never be touched")

    def test_control_iteration_repairs_stale_scope_parent_even_when_leaf_is_current(self):
        controller = load_resource_controller()
        budget = load_resource_budget()
        targets = budget.compute_runtime_targets(
            mem_available_bytes=4 * self.GIB,
            memory_current_bytes=512 * self.MIB,
            idle_fraction=0.5,
            effective_cpus=2,
            memory_hard_limit_bytes=self.HARD_MEMORY,
            cpu_hard_limit_cpus=self.HARD_CPU,
            share_percent=30,
        )
        target_high = targets.memory_high_bytes // 4096 * 4096
        calls = []

        with tempfile.TemporaryDirectory() as temporary:
            proc_root, cgroup_root, scope, leaf, pid = self.write_runtime_cgroup_fixture(
                Path(temporary),
                memory_high=target_high,
                cpu_quota=targets.cpu_limit_cpus,
                scope_memory_high=target_high - 4096,
            )
            sample = controller.CgroupSample(
                memory_max_bytes=self.HARD_MEMORY,
                memory_current_bytes=512 * self.MIB,
                memory_high_bytes=target_high,
                memory_swap_max_bytes=0,
                cpu_limit_cpus=targets.cpu_limit_cpus,
                scope_memory_high_bytes=target_high - 4096,
            )

            def fake_command(args, **kwargs):
                calls.append(list(args))
                response = self.runtime_controller_command(args, pid=pid)
                if response is not None:
                    return response
                self.fail(f"unexpected mocked command: {args!r}")

            result = controller.control_iteration(
                self.CONTAINER_ID,
                mem_available_bytes=4 * self.GIB,
                idle_fraction=0.5,
                effective_cpus=2,
                sample=sample,
                memory_hard_limit_bytes=self.HARD_MEMORY,
                cpu_hard_limit_cpus=self.HARD_CPU,
                share_percent=30,
                command_runner=fake_command,
                page_size_bytes=4096,
                proc_root=proc_root,
                cgroup_root=cgroup_root,
            )
            final_scope_high = (scope / "memory.high").read_text(encoding="ascii").strip()
            final_leaf_high = (leaf / "memory.high").read_text(encoding="ascii").strip()

        self.assertEqual(targets.memory_high_bytes, result.memory_high_bytes)
        self.assertEqual(targets.cpu_limit_cpus, result.cpu_limit_cpus)
        self.assertEqual(str(target_high), final_scope_high)
        self.assertEqual(str(target_high), final_leaf_high)
        self.assertFalse(any(args[:2] == ["podman", "update"] for args in calls))

    def test_scope_and_leaf_memory_high_write_failures_fail_closed_independently(self):
        controller = load_resource_controller()
        budget = load_resource_budget()
        targets = budget.ResourceTargets(
            memory_high_bytes=1024 * self.MIB,
            cpu_limit_cpus=0.5,
            cpu_floor_applied=False,
            memory_high_below_startup_minimum=False,
            memory_high_below_current=False,
        )

        for failed_path in ("scope", "leaf"):
            with self.subTest(path=failed_path), tempfile.TemporaryDirectory() as temporary:
                proc_root, cgroup_root, scope, leaf, pid = self.write_runtime_cgroup_fixture(
                    Path(temporary), memory_high=512 * self.MIB, cpu_quota=0.5,
                )
                blocked_path = scope if failed_path == "scope" else leaf
                calls = []
                real_open = controller.os.open

                def fake_open(path, flags, *args, **kwargs):
                    if Path(path) == blocked_path / "memory.high":
                        raise PermissionError("synthetic write denial")
                    return real_open(path, flags, *args, **kwargs)

                def fake_command(args, **kwargs):
                    calls.append(list(args))
                    response = self.runtime_controller_command(args, pid=pid)
                    if response is not None:
                        return response
                    self.fail(f"unexpected mocked command: {args!r}")

                with mock.patch.object(controller.os, "open", side_effect=fake_open):
                    with self.assertRaises(controller.ResourceBudgetError):
                        controller.apply_runtime_targets(
                            self.CONTAINER_ID, targets, self.HARD_MEMORY, self.HARD_CPU,
                            command_runner=fake_command,
                            page_size_bytes=4096,
                            proc_root=proc_root,
                            cgroup_root=cgroup_root,
                        )
                self.assertEqual(512 * self.MIB, int((leaf / "memory.high").read_text(encoding="ascii")))
                if failed_path == "scope":
                    self.assertEqual(512 * self.MIB, int((scope / "memory.high").read_text(encoding="ascii")))
                else:
                    self.assertEqual(1024 * self.MIB, int((scope / "memory.high").read_text(encoding="ascii")))
                self.assertFalse(any(args[:2] == ["podman", "update"] for args in calls))

    def test_scope_and_leaf_memory_high_readback_mismatches_fail_closed_independently(self):
        controller = load_resource_controller()
        targets = load_resource_budget().ResourceTargets(
            memory_high_bytes=1024 * self.MIB,
            cpu_limit_cpus=0.5,
            cpu_floor_applied=False,
            memory_high_below_startup_minimum=False,
            memory_high_below_current=False,
        )

        for failed_path in ("scope", "leaf"):
            with self.subTest(path=failed_path), tempfile.TemporaryDirectory() as temporary:
                proc_root, cgroup_root, scope, leaf, pid = self.write_runtime_cgroup_fixture(
                    Path(temporary), memory_high=512 * self.MIB, cpu_quota=0.5,
                )
                skipped_path = scope if failed_path == "scope" else leaf
                calls = []
                write_memory_high = controller._write_memory_high

                def mismatched_write(path, target):
                    if Path(path) == skipped_path:
                        # Simulate a successful write call followed by stale kernel readback.
                        return target
                    return write_memory_high(path, target)

                def fake_command(args, **kwargs):
                    calls.append(list(args))
                    response = self.runtime_controller_command(args, pid=pid)
                    if response is not None:
                        return response
                    self.fail(f"unexpected mocked command: {args!r}")

                with mock.patch.object(controller, "_write_memory_high", side_effect=mismatched_write):
                    with self.assertRaises(controller.ResourceBudgetError) as caught:
                        controller.apply_runtime_targets(
                            self.CONTAINER_ID, targets, self.HARD_MEMORY, self.HARD_CPU,
                            command_runner=fake_command,
                            page_size_bytes=4096,
                            proc_root=proc_root,
                            cgroup_root=cgroup_root,
                        )
                label = "scope memory.high" if failed_path == "scope" else "leaf memory.high"
                self.assertIn(label, str(caught.exception))
                self.assertFalse(any(args[:2] == ["podman", "update"] for args in calls))

    def test_memory_hard_cap_and_swap_violations_fail_closed_at_leaf(self):
        controller = load_resource_controller()
        targets = load_resource_budget().ResourceTargets(
            memory_high_bytes=1024 * self.MIB,
            cpu_limit_cpus=0.5,
            cpu_floor_applied=False,
            memory_high_below_startup_minimum=False,
            memory_high_below_current=False,
        )
        cases = (
            {"memory_high": 512 * self.MIB, "cpu_quota": 0.5, "memory_max": self.HARD_MEMORY + 4096},
            {"memory_high": 512 * self.MIB, "cpu_quota": 0.5, "swap_max": 1},
            {"memory_high": 512 * self.MIB, "cpu_quota": self.HARD_CPU + 0.1},
            {
                "memory_high": 512 * self.MIB,
                "cpu_quota": 0.5,
                "scope_memory_max": targets.memory_high_bytes - 4096,
            },
        )
        for case in cases:
            with self.subTest(case=case), tempfile.TemporaryDirectory() as temporary:
                proc_root, cgroup_root, scope, leaf, pid = self.write_runtime_cgroup_fixture(
                    Path(temporary), **case,
                )
                calls = []

                def fake_command(args, **kwargs):
                    calls.append(list(args))
                    response = self.runtime_controller_command(args, pid=pid)
                    if response is not None:
                        return response
                    self.fail(f"unexpected mocked command: {args!r}")

                with mock.patch.object(controller, "_write_memory_high") as write_high:
                    with self.assertRaises(controller.ResourceBudgetError):
                        controller.apply_runtime_targets(
                            self.CONTAINER_ID, targets, self.HARD_MEMORY, self.HARD_CPU,
                            command_runner=fake_command,
                            page_size_bytes=4096,
                            proc_root=proc_root,
                            cgroup_root=cgroup_root,
                        )
                    write_high.assert_not_called()
                self.assertEqual(512 * self.MIB, int((scope / "memory.high").read_text(encoding="ascii")))
                self.assertEqual(512 * self.MIB, int((leaf / "memory.high").read_text(encoding="ascii")))
                self.assertFalse(any(args[:2] == ["podman", "update"] for args in calls))

    def test_cpu_update_cannot_change_memory_or_swap_hard_controls_or_exceed_cpu_caps(self):
        controller = load_resource_controller()
        targets = load_resource_budget().ResourceTargets(
            memory_high_bytes=1024 * self.MIB,
            cpu_limit_cpus=0.75,
            cpu_floor_applied=False,
            memory_high_below_startup_minimum=False,
            memory_high_below_current=False,
        )
        cases = (
            ("scope", "memory.max", str(self.HARD_MEMORY + 4096)),
            ("scope", "memory.swap.max", "2"),
            ("scope", "cpu.max", f"{int((self.HARD_CPU + 0.1) * 100000)} 100000"),
            ("leaf", "memory.max", str(self.HARD_MEMORY + 4096)),
            ("leaf", "memory.swap.max", "1"),
            ("leaf", "cpu.max", f"{int((self.HARD_CPU + 0.1) * 100000)} 100000"),
        )
        for level, filename, changed_value in cases:
            with self.subTest(level=level, filename=filename), tempfile.TemporaryDirectory() as temporary:
                proc_root, cgroup_root, scope, leaf, pid = self.write_runtime_cgroup_fixture(
                    Path(temporary),
                    memory_high=512 * self.MIB,
                    cpu_quota=0.5,
                    scope_swap_max=1,
                    scope_cpu_quota=0.75,
                )
                calls = []

                def fake_command(args, **kwargs):
                    calls.append(list(args))
                    response = self.runtime_controller_command(args, pid=pid)
                    if response is not None:
                        return response
                    if args[:2] == ["podman", "update"]:
                        self.update_runtime_cpu_file(leaf, targets.cpu_limit_cpus)
                        target = scope if level == "scope" else leaf
                        (target / filename).write_text(f"{changed_value}\n", encoding="ascii")
                        return self.completed()
                    self.fail(f"unexpected mocked command: {args!r}")

                with mock.patch.object(controller, "_write_memory_high") as write_high:
                    with self.assertRaises(controller.ResourceBudgetError):
                        controller.apply_runtime_targets(
                            self.CONTAINER_ID, targets, self.HARD_MEMORY, self.HARD_CPU,
                            command_runner=fake_command,
                            page_size_bytes=4096,
                            proc_root=proc_root,
                            cgroup_root=cgroup_root,
                        )
                    write_high.assert_not_called()
                self.assertEqual(512 * self.MIB, int((scope / "memory.high").read_text(encoding="ascii")))
                self.assertEqual(512 * self.MIB, int((leaf / "memory.high").read_text(encoding="ascii")))
                self.assertTrue(any(args[:2] == ["podman", "update"] for args in calls))

    def test_page_alignment_floors_byte_targets_and_never_exceeds_the_request(self):
        controller = load_resource_controller()
        page_size = 4096
        for remainder in (0, 1, page_size - 1):
            with self.subTest(remainder=remainder):
                requested = 2 * page_size + remainder
                aligned = controller.align_memory_high_to_page(requested, page_size)
                self.assertEqual(2 * page_size, aligned)
                self.assertLessEqual(aligned, requested)

    def test_retained_inspect_reservation_value_has_predicted_kernel_page_floor(self):
        controller = load_resource_controller()
        # This is the preserved Podman config reservation value; it is not a
        # retained readback of memory.high from the failed historical run.
        reservation_bytes = 572672409

        aligned = controller.align_memory_high_to_page(reservation_bytes, 4096)

        self.assertEqual(2457, reservation_bytes % 4096)
        self.assertEqual(572669952, aligned)
        self.assertEqual(2457, reservation_bytes - aligned)

    def test_page_alignment_near_hard_cap_stays_at_or_below_both_limits(self):
        controller = load_resource_controller()
        page_size = 4096
        hard_memory = 3 * page_size
        requested = hard_memory - 1
        aligned = controller.align_memory_high_to_page(requested, page_size)

        self.assertEqual(2 * page_size, aligned)
        self.assertLessEqual(aligned, requested)
        self.assertLessEqual(aligned, hard_memory)

    def test_page_alignment_that_rounds_to_zero_fails_before_podman(self):
        controller = load_resource_controller()
        budget = load_resource_budget()
        targets = budget.ResourceTargets(
            memory_high_bytes=4095,
            cpu_limit_cpus=0.333,
            cpu_floor_applied=False,
            memory_high_below_startup_minimum=False,
            memory_high_below_current=False,
        )
        calls = []

        def fake_command(args, **kwargs):
            calls.append(list(args))
            self.fail("a zero page-aligned memory.high must fail before invoking Podman")

        with self.assertRaises(controller.ResourceBudgetError):
            controller.apply_runtime_targets(
                self.CONTAINER_ID, targets, self.HARD_MEMORY, self.HARD_CPU,
                command_runner=fake_command, page_size_bytes=4096,
            )
        self.assertEqual([], calls)

    def _apply_synthetic_targets(self, *, memory_target, cpu_target, observed_high, observed_cpu, hard_memory=None):
        controller = load_resource_controller()
        budget = load_resource_budget()
        hard_memory = self.HARD_MEMORY if hard_memory is None else hard_memory
        targets = budget.ResourceTargets(
            memory_high_bytes=memory_target,
            cpu_limit_cpus=cpu_target,
            cpu_floor_applied=False,
            memory_high_below_startup_minimum=False,
            memory_high_below_current=False,
        )
        calls = []

        with tempfile.TemporaryDirectory() as temporary:
            proc_root, cgroup_root, scope, leaf, pid = self.write_runtime_cgroup_fixture(
                Path(temporary),
                memory_high=observed_high,
                cpu_quota=observed_cpu,
                memory_current=1,
                memory_max=hard_memory,
            )

            def fake_command(args, **kwargs):
                calls.append((list(args), kwargs))
                identity = self.runtime_controller_command(args, pid=pid)
                if identity is not None:
                    return identity
                if args[:2] == ["podman", "update"]:
                    # A successful CPU update changes both the leaf and its
                    # scope quota; preserve a deliberate mismatch only in the
                    # CPU-only readback failure case.
                    if observed_high != aligned_target or observed_cpu == cpu_target:
                        self.update_runtime_cpu_file(leaf, cpu_target)
                        self.update_runtime_cpu_file(scope, cpu_target)
                    return self.completed(
                        stderr="RAW_CGROUP_OUTPUT_SENTINEL",
                    )
                self.fail(f"unexpected mocked command: {args!r}")

            aligned_target = memory_target // 4096 * 4096
            try:
                with mock.patch.dict(os.environ, {"S3_SECRET_KEY": "SYNTHETIC_SECRET_SENTINEL"}):
                    if observed_high != aligned_target:
                        with mock.patch.object(
                            controller.os,
                            "write",
                            side_effect=lambda _descriptor, payload: len(payload),
                        ):
                            sample = controller.apply_runtime_targets(
                                self.CONTAINER_ID, targets, hard_memory, self.HARD_CPU,
                                command_runner=fake_command,
                                page_size_bytes=4096,
                                proc_root=proc_root,
                                cgroup_root=cgroup_root,
                            )
                    else:
                        sample = controller.apply_runtime_targets(
                            self.CONTAINER_ID, targets, hard_memory, self.HARD_CPU,
                            command_runner=fake_command,
                            page_size_bytes=4096,
                            proc_root=proc_root,
                            cgroup_root=cgroup_root,
                        )
            except controller.ResourceBudgetError as error:
                return error, calls, None
        return None, calls, sample

    def test_effective_limit_mismatch_diagnostic_identifies_memory_high_only(self):
        error, calls, sample = self._apply_synthetic_targets(
            memory_target=8193, cpu_target=0.333, observed_high=4096, observed_cpu=0.333,
        )
        self.assertIsNone(sample)
        self.assertFalse(any(args[:2] == ["podman", "update"] for args, _kwargs in calls))
        message = str(error)
        self.assertIn("memory.high", message)
        self.assertIn("requested=8192 bytes", message)
        self.assertIn("observed=4096 bytes", message)
        self.assertNotIn("cpu.max", message)
        self.assertNotIn(self.CONTAINER_ID, message)
        self.assertNotIn("RAW_CGROUP_OUTPUT_SENTINEL", message)
        self.assertNotIn("SYNTHETIC_SECRET_SENTINEL", message)

    def test_effective_limit_mismatch_diagnostic_identifies_cpu_max_only(self):
        error, calls, sample = self._apply_synthetic_targets(
            memory_target=8193, cpu_target=0.333, observed_high=8192, observed_cpu=0.343,
        )
        self.assertIsNone(sample)
        self.assertTrue(any(args[:2] == ["podman", "update"] for args, _kwargs in calls))
        message = str(error)
        self.assertIn("hard controls changed or exceeded their caps", message)
        self.assertNotIn("memory.high", message)
        self.assertNotIn("cpu.max", message, "CPU mismatch is rejected before memory.high writes")
        self.assertNotIn(self.CONTAINER_ID, message)
        self.assertNotIn("RAW_CGROUP_OUTPUT_SENTINEL", message)
        self.assertNotIn("SYNTHETIC_SECRET_SENTINEL", message)

    def test_effective_limit_mismatch_stops_after_memory_high_readback_failure(self):
        error, calls, sample = self._apply_synthetic_targets(
            memory_target=8193, cpu_target=0.333, observed_high=4096, observed_cpu=0.343,
        )
        self.assertIsNone(sample)
        self.assertTrue(any(args[:2] == ["podman", "update"] for args, _kwargs in calls))
        message = str(error)
        self.assertIn("memory.high", message)
        self.assertIn("requested=8192 bytes", message)
        self.assertIn("observed=4096 bytes", message)
        self.assertNotIn("cpu.max", message, "memory.high readback fails before the final CPU readback")
        self.assertNotIn(self.CONTAINER_ID, message)
        self.assertNotIn("SYNTHETIC_SECRET_SENTINEL", message)
        self.assertNotIn("RAW_CGROUP_OUTPUT_SENTINEL", message)

    def test_failed_cpu_update_does_not_write_memory_high_or_expose_raw_output(self):
        controller = load_resource_controller()
        budget = load_resource_budget()
        targets = budget.ResourceTargets(
            memory_high_bytes=8193,
            cpu_limit_cpus=0.333,
            cpu_floor_applied=False,
            memory_high_below_startup_minimum=False,
            memory_high_below_current=False,
        )
        calls = []

        with tempfile.TemporaryDirectory() as temporary:
            proc_root, cgroup_root, _scope, leaf, pid = self.write_runtime_cgroup_fixture(
                Path(temporary), memory_high=512 * self.MIB, cpu_quota=0.5,
            )

            def fake_command(args, **kwargs):
                calls.append(list(args))
                identity = self.runtime_controller_command(args, pid=pid)
                if identity is not None:
                    return identity
                if args[:2] == ["podman", "update"]:
                    return self.completed(
                        returncode=125,
                        stdout="RAW_UPDATE_OUTPUT_SENTINEL",
                        stderr="SYNTHETIC_SECRET_SENTINEL",
                    )
                self.fail(f"unexpected mocked command: {args!r}")

            with (
                mock.patch.dict(os.environ, {"S3_SECRET_KEY": "SYNTHETIC_SECRET_SENTINEL"}),
                mock.patch.object(controller.os, "write") as cgroup_write,
            ):
                with self.assertRaises(controller.ResourceBudgetError) as caught:
                    controller.apply_runtime_targets(
                        self.CONTAINER_ID, targets, self.HARD_MEMORY, self.HARD_CPU,
                        command_runner=fake_command,
                        page_size_bytes=4096,
                        proc_root=proc_root,
                        cgroup_root=cgroup_root,
                    )
                cgroup_write.assert_not_called()
            preserved_high = (leaf / "memory.high").read_text(encoding="ascii")

        self.assertEqual(f"{512 * self.MIB}\n", preserved_high)
        self.assertTrue(any(args[:2] == ["podman", "update"] for args in calls))
        message = str(caught.exception)
        self.assertIn("CPU update failed with exit code 125", message)
        self.assertIn("outcome is unknown", message)
        self.assertNotIn("RAW_UPDATE_OUTPUT_SENTINEL", message)
        self.assertNotIn("SYNTHETIC_SECRET_SENTINEL", message)
        self.assertNotIn(self.CONTAINER_ID, message)

    def test_control_iteration_does_not_repeat_update_for_page_aligned_readback(self):
        controller = load_resource_controller()
        budget = load_resource_budget()
        requested_targets = budget.compute_runtime_targets(
            mem_available_bytes=4 * self.GIB,
            memory_current_bytes=512 * self.MIB,
            idle_fraction=0.5,
            effective_cpus=2,
            memory_hard_limit_bytes=self.HARD_MEMORY,
            cpu_hard_limit_cpus=self.HARD_CPU,
            share_percent=30,
        )
        effective_high = requested_targets.memory_high_bytes // 4096 * 4096
        sample = controller.CgroupSample(
            memory_max_bytes=self.HARD_MEMORY,
            memory_current_bytes=512 * self.MIB,
            memory_high_bytes=effective_high,
            memory_swap_max_bytes=0,
            cpu_limit_cpus=requested_targets.cpu_limit_cpus,
            scope_memory_high_bytes=effective_high,
        )

        def no_controller_command(*_args, **_kwargs):
            self.fail("a page-aligned effective value should not trigger another update")

        controller.control_iteration(
            self.CONTAINER_ID,
            mem_available_bytes=4 * self.GIB,
            idle_fraction=0.5,
            effective_cpus=2,
            sample=sample,
            memory_hard_limit_bytes=self.HARD_MEMORY,
            cpu_hard_limit_cpus=self.HARD_CPU,
            share_percent=30,
            command_runner=no_controller_command,
            page_size_bytes=4096,
        )

    def test_zero_memory_target_is_not_applied_as_an_ambiguous_podman_update(self):
        controller = load_resource_controller()
        targets = load_resource_budget().compute_runtime_targets(
            mem_available_bytes=0,
            memory_current_bytes=512 * self.MIB,
            idle_fraction=0.5,
            effective_cpus=2,
            memory_hard_limit_bytes=self.HARD_MEMORY,
            cpu_hard_limit_cpus=self.HARD_CPU,
            share_percent=30,
        )
        calls = []

        def fake_command(args, **kwargs):
            calls.append(list(args))
            self.fail("ambiguous zero memory.high must fail before invoking Podman")

        with self.assertRaises(controller.ResourceBudgetError):
            controller.apply_runtime_targets(
                self.CONTAINER_ID, targets, self.HARD_MEMORY, self.HARD_CPU,
                command_runner=fake_command,
            )
        self.assertEqual([], calls)

    def test_controller_metric_failure_stops_only_its_immutable_container_id(self):
        controller = load_resource_controller()
        calls = []
        container_running = True

        with tempfile.TemporaryDirectory() as temporary:
            proc_root, cgroup_root, _scope, leaf, pid = self.write_runtime_cgroup_fixture(
                Path(temporary), memory_high=self.HARD_MEMORY // 2, cpu_quota=self.HARD_CPU,
            )
            (leaf / "memory.current").write_text("malformed\n", encoding="ascii")

            def fake_command(args, **kwargs):
                nonlocal container_running
                calls.append((list(args), kwargs))
                identity = self.runtime_controller_command(args, pid=pid, running=container_running)
                if identity is not None:
                    return identity
                if args[:3] == ["podman", "stop", "--time"]:
                    container_running = False
                    return self.completed()
                self.fail(f"unexpected mocked command: {args!r}")

            with (
                mock.patch.object(controller, "allowed_cpu_ids", return_value=frozenset({0})),
                mock.patch.object(controller, "read_cpu_snapshot", side_effect=[{0: (100, 50)}, {0: (200, 100)}]),
                mock.patch.object(controller, "read_mem_available_bytes", return_value=4 * self.GIB),
            ):
                with self.assertRaises(controller.ResourceBudgetError):
                    controller.run_controller(
                        self.CONTAINER_ID,
                        self.HARD_MEMORY,
                        self.HARD_CPU,
                        30,
                        5,
                        Path(temporary) / "ready",
                        command_runner=fake_command,
                        sleeper=lambda _seconds: None,
                        proc_root=proc_root,
                        cgroup_root=cgroup_root,
                        max_iterations=1,
                    )

        stop_calls = [args for args, _kwargs in calls if args[:3] == ["podman", "stop", "--time"]]
        self.assertEqual([["podman", "stop", "--time", "10", self.CONTAINER_ID]], stop_calls)
        self.assertNotIn("guuu-peergos-test", repr(calls), "legacy runtime name must never be stopped or removed")
        self.assertFalse(any(args[:3] == ["podman", "rm"] for args, _kwargs in calls))

    def test_controller_stop_safely_verifies_successful_stop_with_inspect(self):
        controller, calls, stop = self.run_controller_stop(
            self.completed(), self.completed(stdout="false\n"),
        )

        stop()

        self.assertEqual(
            [
                ["podman", "stop", "--time", "10", self.CONTAINER_ID],
                ["podman", "inspect", "--format", "{{.State.Running}}", self.CONTAINER_ID],
            ],
            [args for args, _kwargs in calls],
        )
        self.assertEqual(20, calls[0][1]["timeout"])
        self.assertEqual(10, calls[1][1]["timeout"])

    def test_controller_stop_failure_is_accepted_only_when_inspect_confirms_stopped_or_absent(self):
        cases = (
            (self.completed(returncode=1, stderr="synthetic stop failure"), self.completed(stdout="false\n")),
            (OSError("synthetic stop error"), self.completed(stdout="false\n")),
            (self.completed(returncode=1), self.completed(returncode=1, stderr="no such object")),
        )
        for stop_result, inspect_result in cases:
            with self.subTest(stop_result=type(stop_result).__name__, inspect=inspect_result.stdout or inspect_result.stderr):
                _controller, calls, stop = self.run_controller_stop(stop_result, inspect_result)
                stop()
                self.assertEqual(2, len(calls))

    def test_controller_stop_safely_fails_closed_when_inspection_cannot_confirm_stopped(self):
        cases = (
            self.completed(stdout="true\n"),
            self.completed(stdout="unknown\n"),
            self.completed(returncode=1, stderr="synthetic permission denied"),
            OSError("synthetic inspect error"),
        )
        for inspect_result in cases:
            with self.subTest(inspect=type(inspect_result).__name__ if isinstance(inspect_result, BaseException) else inspect_result.stdout or inspect_result.stderr):
                controller, calls, stop = self.run_controller_stop(self.completed(), inspect_result)
                with self.assertRaises(controller.ResourceBudgetError):
                    stop()
                self.assertEqual(3 if isinstance(inspect_result, OSError) else 2, len(calls))

    def test_effective_limit_mismatch_in_control_loop_fails_closed_on_only_its_container(self):
        controller = load_resource_controller()
        calls = []
        container_running = True
        memory_target = (4 * self.GIB * 30 // 100) // 4096 * 4096

        with tempfile.TemporaryDirectory() as temporary:
            initial_high = memory_target + 4096
            proc_root, cgroup_root, _scope, leaf, pid = self.write_runtime_cgroup_fixture(
                Path(temporary),
                memory_high=initial_high,
                cpu_quota=self.HARD_CPU,
            )

            def fake_command(args, **kwargs):
                nonlocal container_running
                calls.append((list(args), kwargs))
                identity = self.runtime_controller_command(
                    args, pid=pid, running=container_running,
                )
                if identity is not None:
                    return identity
                if args[:2] == ["podman", "update"]:
                    # Preserve the deliberately stale high value; the write is separately suppressed below.
                    self.update_runtime_cpu_file(leaf, float(args[3]))
                    return self.completed(stderr="RAW_UPDATE_OUTPUT_SENTINEL")
                if args[:3] == ["podman", "stop", "--time"]:
                    container_running = False
                    return self.completed()
                self.fail(f"unexpected mocked command: {args!r}")

            with (
                mock.patch.object(controller, "allowed_cpu_ids", return_value=frozenset({0, 1})),
                mock.patch.object(controller, "read_parent_cgroup_envelope", return_value=(None, 2.0)),
                mock.patch.object(controller, "read_cpu_snapshot", side_effect=[
                    {0: (100, 50), 1: (100, 50)},
                    {0: (200, 125), 1: (200, 125)},
                ]),
                mock.patch.object(controller, "idle_fraction_between", return_value=0.5),
                mock.patch.object(controller, "read_mem_available_bytes", return_value=4 * self.GIB),
                mock.patch.object(controller, "effective_resource_envelope", return_value=(4 * self.GIB, 2.0)),
                mock.patch.object(controller, "_system_page_size_bytes", return_value=4096),
                mock.patch.object(
                    controller.os,
                    "write",
                    side_effect=lambda _descriptor, payload: len(payload),
                ),
                mock.patch.dict(os.environ, {"S3_SECRET_KEY": "SYNTHETIC_SECRET_SENTINEL"}),
            ):
                with self.assertRaises(controller.ResourceBudgetError) as caught:
                    controller.run_controller(
                        self.CONTAINER_ID,
                        self.HARD_MEMORY,
                        self.HARD_CPU,
                        30,
                        5,
                        Path(temporary) / "controller.ready",
                        command_runner=fake_command,
                        sleeper=lambda _seconds: None,
                        proc_root=proc_root,
                        cgroup_root=cgroup_root,
                        max_iterations=1,
                    )

        message = str(caught.exception)
        self.assertIn("memory.high", message)
        self.assertIn("requested=1288486912 bytes", message)
        self.assertIn("observed=1288491008 bytes", message)
        self.assertNotIn("SYNTHETIC_SECRET_SENTINEL", message)
        self.assertNotIn("RAW_UPDATE_OUTPUT_SENTINEL", message)
        self.assertNotIn(self.CONTAINER_ID, message)
        stop_calls = [args for args, _kwargs in calls if args[:3] == ["podman", "stop", "--time"]]
        self.assertEqual([["podman", "stop", "--time", "10", self.CONTAINER_ID]], stop_calls)
        self.assertFalse(any(args[:3] == ["podman", "rm"] for args, _kwargs in calls))
        self.assertNotIn("guuu-peergos-test", repr(calls))

    def test_controller_inspect_error_is_not_mistaken_for_normal_stop(self):
        controller = load_resource_controller()
        calls = []

        def fake_command(args, **kwargs):
            calls.append(list(args))
            if args[:3] == ["podman", "inspect", "--format"]:
                return self.completed(returncode=1, stderr="synthetic permission denied")
            if args[:3] == ["podman", "stop", "--time"]:
                return self.completed()
            self.fail(f"unexpected mocked command: {args!r}")

        with tempfile.TemporaryDirectory() as temporary:
            with self.assertRaises(controller.ResourceBudgetError):
                controller.run_controller(
                    self.CONTAINER_ID,
                    self.HARD_MEMORY,
                    self.HARD_CPU,
                    30,
                    5,
                    Path(temporary) / "ready",
                    command_runner=fake_command,
                    sleeper=lambda _seconds: None,
                    proc_root=Path(temporary),
                    max_iterations=1,
                )

        self.assertEqual(
            ["podman", "stop", "--time", "10", self.CONTAINER_ID],
            next(args for args in calls if args[:3] == ["podman", "stop", "--time"]),
        )
        self.assertNotIn("guuu-peergos-test", repr(calls))

    def test_controller_marks_ready_after_hard_no_swap_readback_before_long_first_sleep(self):
        controller = load_resource_controller()
        budget_module = load_resource_budget()
        events = []
        targets = budget_module.ResourceTargets(
            memory_high_bytes=self.HARD_MEMORY // 2,
            cpu_limit_cpus=0.5,
            cpu_floor_applied=False,
            memory_high_below_startup_minimum=False,
            memory_high_below_current=False,
        )

        with tempfile.TemporaryDirectory() as temporary:
            proc_root, cgroup_root, _scope, _leaf, pid = self.write_runtime_cgroup_fixture(
                Path(temporary),
                memory_high=self.HARD_MEMORY,
                cpu_quota=self.HARD_CPU,
            )

            def fake_command(args, **kwargs):
                events.append(("command", list(args)))
                response = self.runtime_controller_command(args, pid=pid)
                if response is not None:
                    return response
                self.fail(f"unexpected mocked command: {args!r}")

            ready_file = Path(temporary) / "controller.ready"
            with (
                mock.patch.object(controller, "allowed_cpu_ids", return_value=frozenset({0})),
                mock.patch.object(controller, "read_cpu_snapshot", return_value={0: (100, 50)}),
                mock.patch.object(controller, "read_mem_available_bytes", return_value=4 * self.GIB),
                mock.patch.object(controller, "effective_resource_envelope", return_value=(4 * self.GIB, 1.0)),
                mock.patch.object(controller, "idle_fraction_between", return_value=0.5),
                mock.patch.object(controller, "control_iteration", return_value=targets),
            ):
                def sleeper(seconds):
                    events.append(("sleep", seconds))
                    self.assertTrue(ready_file.is_file(), "readiness must be observable before the first wait")
                    self.assertEqual("ready\n", ready_file.read_text(encoding="ascii"))

                result = controller.run_controller(
                    self.CONTAINER_ID,
                    self.HARD_MEMORY,
                    self.HARD_CPU,
                    30,
                    300,
                    ready_file,
                    command_runner=fake_command,
                    sleeper=sleeper,
                    proc_root=proc_root,
                    cgroup_root=cgroup_root,
                    max_iterations=1,
                )

        self.assertEqual(0, result)
        cgroup_read_index = next(
            index for index, (kind, args) in enumerate(events)
            if kind == "command" and args[:3] == ["systemctl", "--user", "show"]
        )
        sleep_index = next(index for index, (kind, _value) in enumerate(events) if kind == "sleep")
        self.assertLess(cgroup_read_index, sleep_index, "hard/no-swap readback must precede readiness and sleep")
        self.assertEqual(300, events[sleep_index][1], "the test passes the maximum interval without real waiting")

    def test_runner_controller_readiness_timeout_is_bounded_and_stops_its_unit(self):
        runner = load_runner()
        calls = []
        sleeps = []

        def fake_command(args, **kwargs):
            calls.append(list(args))
            if args[0] == "systemd-run":
                return self.completed()
            if args[:3] == ["systemctl", "--user", "stop"]:
                return self.completed()
            self.fail(f"unexpected mocked command: {args!r}")

        with tempfile.TemporaryDirectory() as temporary:
            runtime_dir = Path(temporary)
            runtime_dir.chmod(0o700)
            with mock.patch.dict(os.environ, {"XDG_RUNTIME_DIR": str(runtime_dir)}):
                with self.assertRaisesRegex(runner.RunnerError, "did not verify initial effective hard limits"):
                    runner.start_resource_controller(
                        self.CONTAINER_ID,
                        self.HARD_MEMORY,
                        self.HARD_CPU,
                        30,
                        300,
                        command_runner=fake_command,
                        sleeper=sleeps.append,
                        readiness_timeout_seconds=3,
                    )

        unit = f"guuu-peergos-resource-controller-{self.CONTAINER_ID[:12]}"
        start_call = next(call for call in calls if call[0] == "systemd-run")
        stop_call = next(call for call in calls if call[:3] == ["systemctl", "--user", "stop"])
        self.assertIn(f"--unit={unit}", start_call)
        self.assertIn("--container-id", start_call)
        self.assertEqual(["systemctl", "--user", "stop", unit], stop_call)
        self.assertEqual([1, 1, 1], sleeps, "readiness timeout uses a finite mock wait count")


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
        minimum_available_bytes=None,
        share_percent=30,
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
            gate_options = {
                "proc_root": self.proc_root,
                "sleeper": sleeper,
                "samples": samples,
                "interval": interval,
                "share_percent": share_percent,
            }
            if minimum_available_bytes is not None:
                gate_options["minimum_available_bytes"] = minimum_available_bytes
            return runner.check_resource_gate(
                **gate_options,
            )

    def test_swap_peak_rate_selects_bounded_adaptive_share_tiers(self):
        budget_module = load_resource_budget()
        expected = (
            (64, "normal", 30),
            (65, "moderate", 28),
            (512, "moderate", 28),
            (513, "high", 20),
            (1024, "high", 20),
            (1025, "severe", 15),
        )
        for rate, severity, share in expected:
            with self.subTest(rate=rate):
                pressure = budget_module.compute_swap_pressure_share(30, rate)
                self.assertEqual(severity, pressure.severity)
                self.assertEqual(rate, pressure.max_rate_kib_per_second)
                self.assertEqual(share, pressure.share_percent)
        self.assertEqual(
            10,
            budget_module.compute_swap_pressure_share(10, 0).share_percent,
            "pressure tiers must never raise the configured share",
        )

    def test_moderate_swap_in_pressure_is_accepted_with_a_viable_adaptive_ram_budget(self):
        runner = load_runner()
        budget_module = load_resource_budget()
        mem_available_bytes = int(2.86 * 1024**3)
        mem_available_kib = mem_available_bytes // 1024
        minimum_available_bytes = (768 * 1024**2 * 100 + 30 - 1) // 30

        # 166 pages × 4 KiB per 2 s = 332 KiB/s for the full 10 s window.
        pressure = self.run_gate(
            runner,
            [(166, 0)] * 5,
            available_kib=[mem_available_kib] * 5,
            initial_available_kib=mem_available_kib,
            minimum_available_bytes=minimum_available_bytes,
        )

        self.assertEqual([2.0] * 5, self.sleep_durations)
        self.assertEqual("moderate", pressure.severity)
        self.assertEqual(332, pressure.max_rate_kib_per_second)
        self.assertEqual(28, pressure.share_percent)
        self.assertEqual(166 * self.PAGE_SIZE * 5, pressure.total_activity_bytes)

        budget = budget_module.compute_startup_budget(
            mem_available_bytes=mem_available_bytes,
            idle_fraction=1.0,
            available_cpus=4,
            configured_memory_cap_bytes=1536 * 1024**2,
            configured_cpu_cap_cpus=2,
            minimum_memory_bytes=768 * 1024**2,
            minimum_cpu_cap_cpus=0.01,
            share_percent=pressure.share_percent,
        )
        self.assertGreaterEqual(budget.memory_limit_bytes, 768 * 1024**2)
        self.assertLessEqual(budget.memory_limit_bytes, mem_available_bytes * 28 // 100)
        self.assertEqual(10.0, sum(self.sleep_durations))

    def test_high_swap_pressure_only_reduces_soft_limit_and_does_not_veto_hard_budget(self):
        runner = load_runner()
        budget_module = load_resource_budget()
        mem_available_bytes = int(2.86 * 1024**3)
        mem_available_kib = mem_available_bytes // 1024
        minimum_available_bytes = (768 * 1024**2 * 100 + 30 - 1) // 30

        # 300 pages × 4 KiB per 2 s = 600 KiB/s, selecting the 20% tier.
        pressure = self.run_gate(
            runner,
            [(300, 0)] * 5,
            available_kib=[mem_available_kib] * 5,
            initial_available_kib=mem_available_kib,
            minimum_available_bytes=minimum_available_bytes,
        )
        self.assertEqual("high", pressure.severity)
        self.assertEqual(600, pressure.max_rate_kib_per_second)
        self.assertEqual(20, pressure.share_percent)
        assessment = budget_module.compute_startup_assessment(
            mem_available_bytes=mem_available_bytes,
            idle_fraction=1.0,
            available_cpus=4,
            configured_memory_cap_bytes=1536 * 1024**2,
            configured_cpu_cap_cpus=2,
            minimum_memory_bytes=768 * 1024**2,
            minimum_cpu_cap_cpus=0.01,
            share_percent=30,
            memory_high_share_percent=pressure.share_percent,
        )
        self.assertTrue(assessment.ready)
        self.assertGreaterEqual(assessment.budget.memory_limit_bytes, 768 * 1024**2)
        self.assertLessEqual(
            assessment.budget.memory_high_bytes,
            mem_available_bytes * pressure.share_percent // 100,
        )
        self.assertLess(assessment.budget.memory_high_bytes, assessment.budget.memory_limit_bytes)

    def test_swap_out_pressure_uses_same_adaptive_rate_tiers(self):
        runner = load_runner()
        pressure = self.run_gate(runner, [(0, 166)] * 5)
        self.assertEqual("moderate", pressure.severity)
        self.assertEqual(332, pressure.max_rate_kib_per_second)
        self.assertEqual(28, pressure.share_percent)

    def test_low_swap_activity_remains_at_configured_share(self):
        runner = load_runner()
        pressure = self.run_gate(runner, [(1, 0)] * 5)
        self.assertEqual("normal", pressure.severity)
        self.assertEqual(30, pressure.share_percent)
        self.assertEqual([2.0] * 5, self.sleep_durations)

    def test_memavailable_below_calculated_minimum_is_rejected_at_each_sample(self):
        runner = load_runner()
        below_threshold = self.MIN_MEM_AVAILABLE_KIB - 1
        for failing_sample in (0, 2, 4):
            with self.subTest(failing_sample=failing_sample):
                self.sleep_durations.clear()
                available = [self.MEM_AVAILABLE_KIB] * 5
                available[failing_sample] = below_threshold
                with self.assertRaisesRegex(runner.RunnerError, "below the calculated minimum"):
                    self.run_gate(runner, [(0, 0)] * 5, available_kib=available)
                self.assertEqual((failing_sample + 1) * 2.0, sum(self.sleep_durations))

        self.sleep_durations.clear()
        with self.assertRaisesRegex(runner.RunnerError, "below the calculated minimum"):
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
