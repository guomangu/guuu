"""Hermetic contract tests for the local Preview process probes."""

from __future__ import annotations

import http.client
import importlib.util
import io
import sys
import tempfile
import threading
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from types import ModuleType
from unittest import mock


PROJECT_ROOT = Path(__file__).resolve().parents[2]
TOOLS_DIR = PROJECT_ROOT / "tools"
API_ENTRYPOINT = TOOLS_DIR / "preview_api.py"
STATIC_ENTRYPOINT = TOOLS_DIR / "preview_server.py"
CHECK_ENTRYPOINT = TOOLS_DIR / "check_preview.py"
API_PREFIX = "/peergos-api/v0"
BODY = b"ok\n"
CONTENT_TYPE = "text/plain; charset=utf-8"


def load_module(name: str, path: Path) -> ModuleType:
    if str(TOOLS_DIR) not in sys.path:
        sys.path.insert(0, str(TOOLS_DIR))
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise AssertionError(f"cannot load preview module: {path.name}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def fixture_project(root: Path) -> Path:
    """Build the static server's allowlisted asset tree using synthetic files."""
    for app_name in (
        "peergos-mediacenter",
        "peergos-pdf-studio",
        "peergos-kanban",
        "peergos-clip-studio",
        "peergos-calendar-view",
        "peergos-podcaster",
        "peergos-comic-reader",
        "peergos-wiki",
    ):
        assets = root / app_name / "assets"
        assets.mkdir(parents=True, exist_ok=True)
        (assets / "index.html").write_text("<!doctype html><title>synthetic</title>", encoding="utf-8")
    return root


def start_server(server):
    thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
    thread.start()
    return thread


def request(
    server,
    method: str,
    target: str,
    *,
    headers: dict[str, str] | None = None,
    body: bytes | None = None,
):
    host, port = server.server_address[:2]
    connection = http.client.HTTPConnection(host, port, timeout=3)
    try:
        connection.request(method, target, body=body, headers=headers or {})
        response = connection.getresponse()
        return response.status, {key.lower(): value for key, value in response.getheaders()}, response.read()
    finally:
        connection.close()


class PreviewHealthProbeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.api = load_module("guuu_preview_health_api", API_ENTRYPOINT)
        cls.static = load_module("guuu_preview_health_static", STATIC_ENTRYPOINT)
        cls.check_preview = load_module("guuu_preview_health_check", CHECK_ENTRYPOINT)

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="guuu-preview-health-")
        root = Path(self.temporary.name)
        self.static_server = self.static.make_preview_server(
            project_root=fixture_project(root / "static"), host="127.0.0.1", port=0
        )
        self.static_thread = start_server(self.static_server)
        self.api_server = self.api.make_api_server(
            host="127.0.0.1",
            port=0,
            state_dir=root / "api-state",
            allowed_origin="https://preview.example.test",
        )
        self.api_thread = start_server(self.api_server)

    def tearDown(self):
        for server, thread in (
            (self.static_server, self.static_thread),
            (self.api_server, self.api_thread),
        ):
            server.shutdown()
            server.server_close()
            thread.join(timeout=3)
        self.temporary.cleanup()

    def assert_probe_response(self, server, method: str, *, origin: str | None = None):
        headers = {"Origin": origin} if origin else None
        status, response_headers, payload = request(server, method, "/__health", headers=headers)
        self.assertEqual(200, status)
        self.assertEqual(CONTENT_TYPE, response_headers.get("content-type"))
        self.assertEqual(str(len(BODY)), response_headers.get("content-length"))
        self.assertEqual("no-store", response_headers.get("cache-control"))
        self.assertNotIn("server", response_headers)
        self.assertNotIn("date", response_headers)
        self.assertFalse(any(name.startswith("access-control-") for name in response_headers))
        self.assertEqual(BODY if method == "GET" else b"", payload)

    def test_static_get_and_head_are_constant_and_do_not_disclose_server_version(self):
        for method in ("GET", "HEAD"):
            with self.subTest(method=method):
                self.assert_probe_response(self.static_server, method)

    def test_api_get_and_head_are_constant_and_ignore_origin_without_cors(self):
        for method in ("GET", "HEAD"):
            for origin in (None, "https://attacker.example.test", "https://preview.example.test"):
                with self.subTest(method=method, origin=origin):
                    self.assert_probe_response(self.api_server, method, origin=origin)

    def test_api_health_route_does_not_read_state_or_resolve_environment(self):
        with (
            mock.patch.object(self.api.PreviewState, "read_data", side_effect=AssertionError("state read")),
            mock.patch.object(self.api.PreviewState, "write_data", side_effect=AssertionError("state write")),
            mock.patch.object(self.api, "resolve_preview_values", side_effect=AssertionError("environment read")),
        ):
            self.assert_probe_response(self.api_server, "GET", origin="https://attacker.example.test")

    def test_health_route_is_exact_and_other_paths_remain_not_found(self):
        for server, expected_status in (
            (self.static_server, 404),
            # The API simulator treats paths outside its configured prefix as malformed requests.
            (self.api_server, 400),
        ):
            for target in ("/__health/", "/__health?check=1", "/__health-extra"):
                with self.subTest(server=type(server).__name__, target=target):
                    status, _headers, _payload = request(server, "GET", target)
                    self.assertEqual(expected_status, status)

    def test_health_route_rejects_mutating_and_preflight_methods(self):
        for server in (self.static_server, self.api_server):
            for method in ("POST", "PUT", "PATCH", "DELETE", "OPTIONS", "FROB"):
                with self.subTest(server=type(server).__name__, method=method):
                    status, headers, payload = request(
                        server,
                        method,
                        "/__health",
                        headers={
                            "Origin": "https://attacker.example.test",
                            "Content-Length": "0",
                        },
                    )
                    self.assertEqual(405, status)
                    self.assertEqual("GET, HEAD", headers.get("allow"))
                    self.assertEqual("no-store", headers.get("cache-control"))
                    self.assertNotIn("server", headers)
                    self.assertNotIn("date", headers)
                    self.assertFalse(any(name.startswith("access-control-") for name in headers))
                    self.assertEqual(b"method not allowed\n", payload)

    def test_api_post_probe_does_not_read_bounded_request_body_or_preview_state(self):
        synthetic_body = b"x" * (64 * 1024)
        with (
            mock.patch.object(
                self.api.PreviewAPIHandler,
                "_body",
                side_effect=AssertionError("health route must not read the request body"),
            ),
            mock.patch.object(
                self.api.PreviewState,
                "read_data",
                side_effect=AssertionError("health route must not read state"),
            ),
            mock.patch.object(
                self.api.PreviewState,
                "write_data",
                side_effect=AssertionError("health route must not write state"),
            ),
        ):
            status, headers, payload = request(
                self.api_server,
                "POST",
                "/__health",
                headers={"Origin": "https://attacker.example.test"},
                body=synthetic_body,
            )
        self.assertEqual(405, status)
        self.assertEqual("GET, HEAD", headers.get("allow"))
        self.assertEqual("no-store", headers.get("cache-control"))
        self.assertNotIn("server", headers)
        self.assertNotIn("date", headers)
        self.assertFalse(any(name.startswith("access-control-") for name in headers))
        self.assertEqual(b"method not allowed\n", payload)

    def test_local_smoke_checker_checks_both_handlers_and_rejects_non_private_hosts(self):
        values = {
            "PREVIEW_STATIC_HOST": "127.0.0.1",
            "PREVIEW_STATIC_PORT": str(self.static_server.server_port),
            "PREVIEW_API_HOST": "127.0.0.1",
            "PREVIEW_API_PORT": str(self.api_server.server_port),
        }
        self.assertEqual((0, (True, True)), self.check_preview.check(values))

        self.assertEqual(("10.8.0.4", 8888), self.check_preview._validated_destination("10.8.0.4", 8888))
        self.assertEqual(("fc00::1", 8888), self.check_preview._validated_destination("fc00::1", 8888))

        with mock.patch.object(self.check_preview, "_probe", side_effect=AssertionError("must reject before connecting")):
            for unsafe_host in (
                "example.test",
                "8.8.8.8",
                "0.0.0.0",
                "169.254.1.1",
                "fe80::1",
                "ff02::1",
                "::",
                "10.8.0.4%eth0",
                "224.0.0.1",
            ):
                unsafe_values = dict(values, PREVIEW_STATIC_HOST=unsafe_host)
                with self.subTest(host_class="non-private"):
                    self.assertEqual((2, (False, False)), self.check_preview.check(unsafe_values))

    def test_local_smoke_checker_reports_unavailable_endpoints(self):
        values = {
            "PREVIEW_STATIC_HOST": "127.0.0.1",
            "PREVIEW_STATIC_PORT": "1",
            "PREVIEW_API_HOST": "127.0.0.1",
            "PREVIEW_API_PORT": "1",
        }
        with mock.patch.object(self.check_preview, "_probe", return_value=False) as probe:
            self.assertEqual((1, (False, False)), self.check_preview.check(values))
        self.assertEqual(2, probe.call_count)

    def test_local_smoke_checker_reads_only_the_resolved_preview_config(self):
        values = {
            "PREVIEW_STATIC_HOST": "127.0.0.1",
            "PREVIEW_STATIC_PORT": str(self.static_server.server_port),
            "PREVIEW_API_HOST": "127.0.0.1",
            "PREVIEW_API_PORT": str(self.api_server.server_port),
        }
        output = io.StringIO()
        with (
            mock.patch.object(self.check_preview, "resolve_preview_values", return_value=values) as resolve,
            redirect_stdout(output),
            redirect_stderr(io.StringIO()),
        ):
            self.assertEqual(0, self.check_preview.main())
        resolve.assert_called_once_with()
        self.assertEqual(
            "Static Preview: ok\nAPI Preview: ok\n",
            output.getvalue(),
        )


if __name__ == "__main__":
    unittest.main()
