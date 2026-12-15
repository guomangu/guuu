"""Local contract tests for the isolated, synthetic Peergos preview API."""

from __future__ import annotations

import http.client
import importlib.util
import inspect
import json
import re
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from types import ModuleType


PROJECT_ROOT = Path(__file__).resolve().parents[2]
API_ENTRYPOINT = PROJECT_ROOT / "tools" / "preview_api.py"
TOOLS_DIR = PROJECT_ROOT / "tools"
ALLOWED_ORIGIN = "https://guuu.fr"
API_PREFIX = "/peergos-api/v0"


def load_api_module() -> ModuleType:
    if not API_ENTRYPOINT.is_file():
        raise AssertionError(f"preview API entrypoint is missing: {API_ENTRYPOINT}")
    if str(TOOLS_DIR) not in sys.path:
        sys.path.insert(0, str(TOOLS_DIR))
    spec = importlib.util.spec_from_file_location("guuu_preview_api", API_ENTRYPOINT)
    if spec is None or spec.loader is None:
        raise AssertionError(f"cannot load preview API module: {API_ENTRYPOINT}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def start_server(
    module: ModuleType,
    state_dir: Path,
    *,
    allowed_origin: str | None = ALLOWED_ORIGIN,
    api_base_path: str | None = None,
):
    server = module.make_api_server(
        host="127.0.0.1",
        port=0,
        state_dir=state_dir,
        allowed_origin=allowed_origin,
        api_base_path=api_base_path,
    )
    thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
    thread.start()
    return server, thread


def request(server, method: str, target: str, *, body: bytes | None = None, headers: dict[str, str] | None = None):
    host, port = server.server_address[:2]
    connection = http.client.HTTPConnection(host, port, timeout=3)
    try:
        connection.request(method, target, body=body, headers=headers or {})
        response = connection.getresponse()
        return response.status, {key.lower(): value for key, value in response.getheaders()}, response.read()
    finally:
        connection.close()


class PreviewApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.api = load_api_module()

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="guuu-preview-api-")
        self.root = Path(self.temporary.name)
        self.state_dir = self.root / "state-a"
        self.server, self.thread = start_server(self.api, self.state_dir)

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)
        self.temporary.cleanup()

    def json_request(self, method: str, target: str, value=None, *, headers=None):
        request_headers = {"Accept": "application/json"}
        if method in {"PUT", "POST"}:
            request_headers["Origin"] = ALLOWED_ORIGIN
        if value is not None:
            request_headers["Content-Type"] = "application/json"
        if headers:
            request_headers.update(headers)
        body = json.dumps(value, separators=(",", ":")).encode("utf-8") if value is not None else None
        status, response_headers, payload = request(self.server, method, target, body=body, headers=request_headers)
        parsed = json.loads(payload) if payload else None
        return status, response_headers, parsed

    def test_api_factory_defaults_are_loopback_and_keep_deployment_port_3333(self):
        parameters = inspect.signature(self.api.make_api_server).parameters
        self.assertEqual("127.0.0.1", parameters["host"].default)
        self.assertEqual(3333, parameters["port"].default)
        self.assertIsNone(parameters["allowed_origin"].default)

        # Deployment defaults bind the VPN interface; tests request loopback/port 0.
        self.assertEqual("127.0.0.1", self.server.server_address[0])
        self.assertGreater(self.server.server_address[1], 0)

    def test_api_cli_overrides_are_resolved_without_reading_the_real_env_file(self):
        with tempfile.TemporaryDirectory(prefix="guuu-preview-config-") as temporary:
            env_file = Path(temporary) / ".env"
            env_file.write_text(
                "PREVIEW_API_HOST=10.8.0.4\n"
                "PREVIEW_API_PORT=3333\n"
                f"PREVIEW_API_STATE_DIR={self.state_dir}\n"
                f"PREVIEW_API_ALLOWED_ORIGIN={ALLOWED_ORIGIN}\n",
                encoding="utf-8",
            )
            settings = self.api.config_from_env([], env_file=env_file, environ={})
            self.assertEqual("10.8.0.4", settings.host)
            self.assertEqual(3333, settings.port)
            self.assertEqual(str(self.state_dir), settings.state_dir)
            self.assertEqual(ALLOWED_ORIGIN, settings.allowed_origin)

            overridden = self.api.config_from_env(
                ["--host", "127.0.0.1", "--port", "0", "--state-dir", str(self.root / "cli-state")],
                env_file=env_file,
                environ={"PREVIEW_API_HOST": "192.0.2.9", "PREVIEW_API_PORT": "4444"},
            )
            self.assertEqual("127.0.0.1", overridden.host)
            self.assertEqual(0, overridden.port)
            self.assertEqual(str(self.root / "cli-state"), overridden.state_dir)

    def test_custom_source_origins_drive_api_prefix_and_cors(self):
        custom_origin = "https://ui.media.example.test:8443"
        custom_path = "/private/v7/peergos"
        with tempfile.TemporaryDirectory(prefix="guuu-preview-api-custom-") as temporary:
            env_file = Path(temporary) / ".env.synthetic"
            env_file.write_text(
                f"PREVIEW_UI_ORIGIN={custom_origin}\n"
                "PREVIEW_API_ORIGIN=https://api.media.example.test:9443\n"
                f"PREVIEW_API_BASE_PATH={custom_path}\n",
                encoding="utf-8",
            )
            settings = self.api.config_from_env([], env_file=env_file, environ={})
            self.assertEqual(custom_origin, settings.allowed_origin)
            self.assertEqual(custom_path, settings.api_base_path)

            custom_server, custom_thread = start_server(
                self.api,
                self.root / "custom-state",
                allowed_origin=settings.allowed_origin,
                api_base_path=settings.api_base_path,
            )
            try:
                status, headers, payload = request(
                    custom_server,
                    "GET",
                    f"{custom_path}/grants/",
                    headers={"Origin": custom_origin, "Accept": "application/json"},
                )
                self.assertEqual(200, status)
                self.assertEqual(custom_origin, headers.get("access-control-allow-origin"))
                self.assertEqual("preview-readonly", json.loads(payload)[0]["grantId"])

                status, _headers, _payload = request(
                    custom_server,
                    "GET",
                    f"{custom_path}/grants/",
                    headers={"Origin": ALLOWED_ORIGIN, "Accept": "application/json"},
                )
                self.assertEqual(403, status)

                status, _headers, _payload = request(
                    custom_server,
                    "GET",
                    f"{API_PREFIX}/grants/",
                    headers={"Origin": custom_origin, "Accept": "application/json"},
                )
                self.assertIn(status, (400, 404))

                status, headers, _payload = request(
                    custom_server,
                    "OPTIONS",
                    f"{custom_path}/data/calendar.json",
                    headers={
                        "Origin": custom_origin,
                        "Access-Control-Request-Method": "PUT",
                        "Access-Control-Request-Headers": "content-type",
                    },
                )
                self.assertEqual(204, status)
                self.assertEqual(custom_origin, headers.get("access-control-allow-origin"))
                self.assertIn("PUT", headers.get("access-control-allow-methods", ""))
            finally:
                custom_server.shutdown()
                custom_server.server_close()
                custom_thread.join(timeout=3)

    def test_grants_and_folder_picker_have_deterministic_read_only_shapes(self):
        status, headers, grants = self.json_request("GET", f"{API_PREFIX}/grants/")
        self.assertEqual(200, status)
        self.assertEqual("application/json", headers.get("content-type", "").split(";")[0])
        self.assertIsInstance(grants, list)
        self.assertEqual(1, len(grants))
        grant = grants[0]
        self.assertEqual("preview-readonly", grant["grantId"])
        self.assertEqual("/Preview", grant["path"])
        self.assertFalse(grant["write"])
        self.assertTrue(grant["persist"])
        self.assertFalse(grant["stale"])
        self.assertIsInstance(grant["granted"], (int, float))

        for query in ("persist=true", "persist=true&write=true"):
            with self.subTest(query=query):
                status, _headers, selected = self.json_request("GET", f"{API_PREFIX}/folders/?{query}")
                self.assertEqual(200, status)
                self.assertEqual([], selected, "the mock never opens a native picker or grants new access")

    def test_selectors_require_peergos_slash_terminated_prefixes(self):
        for route in ("folders?persist=true", "file-picker?extension=pdf"):
            with self.subTest(route=route):
                status, _headers, _body = self.json_request("GET", f"{API_PREFIX}/{route}")
                self.assertEqual(404, status)

    def test_folder_listing_and_file_picker_are_synthetic_and_allowlisted(self):
        status, _headers, listing = self.json_request("GET", f"{API_PREFIX}/folder/preview-readonly/")
        self.assertEqual(200, status)
        self.assertEqual(
            {
                "files": [
                    "README.md",
                    "preview-sample.pdf",
                    "synthetic-unsupported-codec.mkv",
                ],
                "subFolders": [],
            },
            listing,
        )
        status, _headers, content = request(
            self.server, "GET", f"{API_PREFIX}/folder/preview-readonly/README.md"
        )
        self.assertEqual(200, status)
        self.assertIn(b"Synthetic read-only fixture", content)

        status, response_headers, error_fixture = request(
            self.server,
            "GET",
            f"{API_PREFIX}/folder/preview-readonly/{self.api.UNSUPPORTED_MEDIA_FIXTURE_NAME}",
        )
        self.assertEqual(200, status)
        self.assertEqual("application/octet-stream", response_headers.get("content-type", "").split(";")[0])
        self.assertEqual(self.api.UNSUPPORTED_MEDIA_FIXTURE, error_fixture)
        self.assertIn(b"synthetic codec-error fixture", error_fixture)
        self.assertNotIn(b"%PDF", error_fixture)
        self.assertLessEqual(len(error_fixture), 128)

        status, _headers, selected_pdf = self.json_request(
            "GET", f"{API_PREFIX}/file-picker/?extension=pdf"
        )
        self.assertEqual(200, status)
        self.assertEqual(["/folder/preview-readonly/preview-sample.pdf"], selected_pdf)

        for extension in ("ics", "cbz%2Czip", "mp4,mkv,avi,mov,webm"):
            with self.subTest(extension=extension):
                status, _headers, selected = self.json_request(
                    "GET", f"{API_PREFIX}/file-picker/?extension={extension}"
                )
                self.assertEqual(200, status)
                self.assertEqual([], selected, "fixtures do not select a real user file")

        status, _headers, _listing = self.json_request("GET", f"{API_PREFIX}/folder/other-grant/")
        self.assertIn(status, (400, 403, 404))

    def test_pdf_fixture_can_be_read_and_saved_only_inside_preview_scope(self):
        selected = f"{API_PREFIX}/folder/preview-readonly/preview-sample.pdf"
        status, response_headers, pdf_bytes = request(self.server, "GET", selected)
        self.assertEqual(200, status)
        self.assertEqual("application/pdf", response_headers.get("content-type", "").split(";")[0])
        self.assertTrue(pdf_bytes.startswith(b"%PDF-1.4"))
        self.assertTrue(pdf_bytes.rstrip().endswith(b"%%EOF"))
        self.assertEqual(2, len(re.findall(rb"/Type /Page\b", pdf_bytes)))

        for out_of_scope in (
            f"{API_PREFIX}/folder/other-grant/preview-sample.pdf",
            f"{API_PREFIX}/folder/preview-readonly/private.pdf",
            f"{API_PREFIX}/folder/preview-readonly/%2e%2e/catalog.json",
        ):
            with self.subTest(path=out_of_scope):
                status, _headers, _body = request(self.server, "GET", out_of_scope)
                self.assertIn(status, (400, 404))

        filename = "edited-preview-sample.pdf"
        status, response_headers, body = request(
            self.server,
            "PUT",
            f"{API_PREFIX}/save/{filename}",
            body=pdf_bytes,
            headers={
                "Origin": ALLOWED_ORIGIN,
                "Content-Type": "application/pdf",
            },
        )
        self.assertEqual(200, status)
        self.assertEqual("application/json", response_headers.get("content-type", "").split(";")[0])
        self.assertEqual({"saved": True, "name": filename}, json.loads(body))
        saved_path = self.state_dir / "saves" / filename
        self.assertEqual(pdf_bytes, saved_path.read_bytes())
        self.assertTrue(saved_path.resolve().is_relative_to(self.state_dir.resolve()))

    def test_all_six_private_data_routes_return_isolated_deterministic_json(self):
        fixtures = {
            "catalog.json": {"items": [], "grantIds": ["preview-readonly"], "scannedAt": 0},
            "watch-progress.json": {"items": {}},
            "comics-progress.json": {"items": {}},
            "audiobooks-state.json": {"items": {}},
            "boards.json": {
                "board": {
                    "schemaVersion": 1,
                    "title": "Preview",
                    "columns": [
                        {"id": "preview-todo", "name": "À faire", "cards": []},
                        {"id": "preview-doing", "name": "En cours", "cards": []},
                        {"id": "preview-done", "name": "Terminé", "cards": []},
                    ],
                },
                "updatedAt": 0,
            },
            "calendar.json": {"events": [], "timezones": []},
        }
        for filename, fixture in fixtures.items():
            with self.subTest(filename=filename):
                status, _headers, payload = self.json_request("GET", f"{API_PREFIX}/data/{filename}")
                self.assertEqual(200, status)
                self.assertEqual(fixture, payload)

    def test_data_put_roundtrips_within_test_state_only(self):
        value = {"items": [{"title": "Synthetic item", "path": "Films/demo.mp4"}]}
        status, _headers, _payload = self.json_request("PUT", f"{API_PREFIX}/data/catalog.json", value)
        self.assertEqual(200, status)
        status, _headers, payload = self.json_request("GET", f"{API_PREFIX}/data/catalog.json")
        self.assertEqual(200, status)
        self.assertEqual(value, payload)
        self.assertTrue(self.state_dir.is_relative_to(self.root))

        other_state = self.root / "state-b"
        other_server, other_thread = start_server(self.api, other_state)
        try:
            status, _headers, isolated = self.json_request_on(
                other_server, "GET", f"{API_PREFIX}/data/catalog.json"
            )
            self.assertEqual(200, status)
            self.assertEqual({"items": [], "grantIds": ["preview-readonly"], "scannedAt": 0}, isolated)
        finally:
            other_server.shutdown()
            other_server.server_close()
            other_thread.join(timeout=3)

    def test_reads_allow_absent_origin_but_mutations_require_the_exact_ui_origin(self):
        status, _headers, _body = request(
            self.server,
            "GET",
            f"{API_PREFIX}/grants/",
            headers={"Accept": "application/json"},
        )
        self.assertEqual(200, status)

        for method, target, headers, body in (
            (
                "PUT",
                f"{API_PREFIX}/data/watch-progress.json",
                {"Content-Type": "application/json"},
                b'{"items":{}}',
            ),
            (
                "POST",
                f"{API_PREFIX}/save/no-origin.txt",
                {"Content-Type": "text/plain"},
                b"synthetic",
            ),
        ):
            with self.subTest(method=method):
                status, _headers, _body = request(self.server, method, target, body=body, headers=headers)
                self.assertEqual(403, status)

        for origin in ("https://attacker.invalid", "null", "http://guuu.fr"):
            with self.subTest(origin=origin):
                status, _headers, _body = request(
                    self.server,
                    "PUT",
                    f"{API_PREFIX}/data/watch-progress.json",
                    body=b'{"items":{}}',
                    headers={"Origin": origin, "Content-Type": "application/json"},
                )
                self.assertEqual(403, status)

    def json_request_on(self, server, method: str, target: str, value=None, *, headers=None):
        request_headers = {"Accept": "application/json"}
        if method in {"PUT", "POST"}:
            request_headers["Origin"] = ALLOWED_ORIGIN
        if value is not None:
            request_headers["Content-Type"] = "application/json"
        if headers:
            request_headers.update(headers)
        body = json.dumps(value, separators=(",", ":")).encode("utf-8") if value is not None else None
        status, response_headers, payload = request(server, method, target, body=body, headers=request_headers)
        parsed = json.loads(payload) if payload else None
        return status, response_headers, parsed

    def test_private_data_validation_and_body_limit_reject_bad_requests(self):
        for target in (
            f"{API_PREFIX}/data/unlisted.json",
            f"{API_PREFIX}/data/%2e%2e/secret.json",
            f"{API_PREFIX}/data/%252e%252e%252fsecret.json",
        ):
            with self.subTest(target=target):
                status, _headers, _body = request(self.server, "GET", target, headers={"Accept": "application/json"})
                self.assertGreaterEqual(status, 400)
                self.assertLess(status, 500)

        status, _headers, _body = request(
            self.server,
            "PUT",
            f"{API_PREFIX}/data/watch-progress.json",
            body=b"{invalid json",
            headers={"Origin": ALLOWED_ORIGIN, "Content-Type": "application/json"},
        )
        self.assertGreaterEqual(status, 400)
        self.assertLess(status, 500)

        status, _headers, _body = request(
            self.server,
            "PUT",
            f"{API_PREFIX}/data/watch-progress.json",
            headers={"Origin": ALLOWED_ORIGIN, "Content-Type": "application/json", "Content-Length": str(1024 * 1024 + 1)},
        )
        self.assertGreaterEqual(status, 400)
        self.assertLess(status, 500)

    def test_save_routes_accept_post_and_put_and_keep_files_inside_state(self):
        for method, filename, content in (
            ("POST", "preview-note.md", b"# Synthetic note\n"),
            ("PUT", "preview.pdf", b"synthetic-pdf-bytes"),
        ):
            with self.subTest(method=method, filename=filename):
                status, response_headers, body = request(
                    self.server,
                    method,
                    f"{API_PREFIX}/save/{filename}",
                    body=content,
                    headers={"Origin": ALLOWED_ORIGIN, "Content-Type": "application/octet-stream"},
                )
                self.assertEqual(200, status)
                self.assertEqual("application/json", response_headers.get("content-type", "").split(";")[0])
                self.assertEqual({"saved": True, "name": filename}, json.loads(body))
                self.assertEqual(content, (self.state_dir / "saves" / filename).read_bytes())

        status, _headers, _body = request(
            self.server,
            "POST",
            f"{API_PREFIX}/save/feature-film.mkv",
            body=b"synthetic only",
            headers={"Origin": ALLOWED_ORIGIN, "Content-Type": "video/x-matroska"},
        )
        self.assertEqual(400, status)
        self.assertFalse((self.state_dir / "saves" / "feature-film.mkv").exists())

        status, _headers, _body = request(
            self.server,
            "POST",
            f"{API_PREFIX}/save/too-large.bin",
            headers={
                "Origin": ALLOWED_ORIGIN,
                "Content-Type": "application/octet-stream",
                "Content-Length": str(64 * 1024 * 1024 + 1),
            },
        )
        self.assertEqual(413, status)
        self.assertFalse((self.state_dir / "saves" / "too-large.bin").exists())

    def test_save_rejects_encoded_path_traversal_and_symlink_escape(self):
        for filename in ("%2e%2e%2fescape.txt", "%252e%252e%252fescape.txt", "nested%2fescape.txt"):
            with self.subTest(filename=filename):
                status, _headers, _body = request(
                    self.server,
                    "POST",
                    f"{API_PREFIX}/save/{filename}",
                    body=b"synthetic",
                    headers={"Origin": ALLOWED_ORIGIN, "Content-Type": "text/plain"},
                )
                self.assertGreaterEqual(status, 400)
                self.assertLess(status, 500)

        outside = self.root / "outside"
        outside.mkdir()
        state_with_link = self.root / "state-with-symlink"
        state_with_link.mkdir()
        try:
            (state_with_link / "saves").symlink_to(outside, target_is_directory=True)
        except (OSError, NotImplementedError) as error:
            self.skipTest(f"directory symlinks are unavailable: {error}")
        try:
            linked_server, linked_thread = start_server(self.api, state_with_link)
        except (OSError, RuntimeError, ValueError):
            self.assertEqual([], list(outside.iterdir()))
            return
        try:
            status, _headers, _body = request(
                linked_server,
                "POST",
                f"{API_PREFIX}/save/escape.txt",
                body=b"should not escape",
                headers={"Origin": ALLOWED_ORIGIN, "Content-Type": "text/plain"},
            )
            self.assertGreaterEqual(status, 400)
            self.assertLess(status, 500)
            self.assertEqual([], list(outside.iterdir()))
        finally:
            linked_server.shutdown()
            linked_server.server_close()
            linked_thread.join(timeout=3)

    def test_cors_is_restricted_to_guuu_and_preflight_is_limited(self):
        status, headers, _body = request(
            self.server,
            "GET",
            f"{API_PREFIX}/grants/",
            headers={"Origin": ALLOWED_ORIGIN, "Accept": "application/json"},
        )
        self.assertEqual(200, status)
        self.assertEqual(ALLOWED_ORIGIN, headers.get("access-control-allow-origin"))
        self.assertNotIn("access-control-allow-credentials", headers)

        status, headers, _body = request(
            self.server,
            "GET",
            f"{API_PREFIX}/grants/",
            headers={"Origin": "https://attacker.invalid", "Accept": "application/json"},
        )
        self.assertEqual(403, status)
        self.assertNotIn("access-control-allow-origin", headers)

        status, headers, _body = request(
            self.server,
            "OPTIONS",
            f"{API_PREFIX}/data/calendar.json",
            headers={
                "Origin": ALLOWED_ORIGIN,
                "Access-Control-Request-Method": "PUT",
                "Access-Control-Request-Headers": "content-type,accept",
            },
        )
        self.assertLess(status, 300)
        allowed_methods = headers.get("access-control-allow-methods", "")
        self.assertIn("GET", allowed_methods)
        self.assertIn("PUT", allowed_methods)
        self.assertNotIn("POST", allowed_methods)
        self.assertNotIn("access-control-allow-credentials", headers)

        status, _headers, _body = request(
            self.server,
            "OPTIONS",
            f"{API_PREFIX}/data/calendar.json",
            headers={"Origin": "https://attacker.invalid", "Access-Control-Request-Method": "PUT"},
        )
        self.assertEqual(403, status)

        status, save_headers, _body = request(
            self.server,
            "OPTIONS",
            f"{API_PREFIX}/save/synthetic.txt",
            headers={
                "Origin": ALLOWED_ORIGIN,
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type",
            },
        )
        self.assertEqual(204, status)
        save_methods = save_headers.get("access-control-allow-methods", "")
        self.assertIn("POST", save_methods)
        self.assertNotIn("GET", save_methods)

        status, _headers, _body = request(
            self.server,
            "OPTIONS",
            f"{API_PREFIX}/data/calendar.json",
            headers={
                "Origin": ALLOWED_ORIGIN,
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type",
            },
        )
        self.assertEqual(403, status)

        status, _headers, _body = request(
            self.server,
            "OPTIONS",
            f"{API_PREFIX}/data/calendar.json",
            headers={
                "Origin": ALLOWED_ORIGIN,
                "Access-Control-Request-Method": "PUT",
                "Access-Control-Request-Headers": "authorization",
            },
        )
        self.assertEqual(403, status)

    def test_api_rejects_unknown_routes_methods_and_non_api_static_paths(self):
        for target in (
            "/",
            "/apps/mediacenter/",
            f"{API_PREFIX}/unknown/",
            f"{API_PREFIX}/save/../escape.txt",
        ):
            with self.subTest(target=target):
                status, _headers, _body = request(self.server, "GET", target)
                self.assertGreaterEqual(status, 400)
                self.assertLess(status, 500)

        for method, target, allowed in (
            ("POST", f"{API_PREFIX}/grants/", "GET"),
            ("PUT", f"{API_PREFIX}/folders/?persist=true", "GET"),
            ("DELETE", f"{API_PREFIX}/data/boards.json", "GET, PUT"),
            ("PATCH", f"{API_PREFIX}/save/preview.txt", "POST, PUT"),
        ):
            with self.subTest(method=method, target=target):
                status, headers, _body = request(
                    self.server, method, target, headers={"Origin": ALLOWED_ORIGIN}
                )
                self.assertEqual(405, status)
                self.assertEqual(allowed, headers.get("allow"))


if __name__ == "__main__":
    unittest.main()
