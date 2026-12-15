"""Contract tests for the isolated, synthetic large-upload preview route.

These tests never contact Peergos and use only a temporary API state directory.
"""

from __future__ import annotations

import http.client
import importlib.util
import json
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from types import ModuleType
from urllib.parse import quote


PROJECT_ROOT = Path(__file__).resolve().parents[2]
API_ENTRYPOINT = PROJECT_ROOT / "tools" / "preview_api.py"
STATIC_ENTRYPOINT = PROJECT_ROOT / "tools" / "preview_server.py"
TOOLS_DIR = PROJECT_ROOT / "tools"
ALLOWED_ORIGIN = "https://guuu.fr"
API_PREFIX = "/peergos-api/v0"
UPLOAD_ROOT = f"{API_PREFIX}/__preview_upload"
GRANT_ID = "preview-upload"
MAX_CHUNK = 5 * 1024 * 1024


def load_api_module() -> ModuleType:
    if str(TOOLS_DIR) not in sys.path:
        sys.path.insert(0, str(TOOLS_DIR))
    spec = importlib.util.spec_from_file_location("guuu_preview_upload_api", API_ENTRYPOINT)
    if spec is None or spec.loader is None:
        raise AssertionError(f"cannot load preview API module: {API_ENTRYPOINT}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def start_server(module: ModuleType, state_dir: Path, *, upload_test_enabled: bool = True):
    server = module.make_api_server(
        host="127.0.0.1",
        port=0,
        state_dir=state_dir,
        allowed_origin=ALLOWED_ORIGIN,
        api_base_path=API_PREFIX,
        upload_test_enabled=upload_test_enabled,
    )
    thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
    thread.start()
    return server, thread


def request(
    server,
    method: str,
    target: str,
    *,
    body: bytes | None = None,
    headers: dict[str, str] | None = None,
):
    host, port = server.server_address[:2]
    connection = http.client.HTTPConnection(host, port, timeout=5)
    try:
        connection.request(method, target, body=body, headers=headers or {})
        response = connection.getresponse()
        return response.status, {key.lower(): value for key, value in response.getheaders()}, response.read()
    finally:
        connection.close()


class PreviewUploadApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.api = load_api_module()
        spec = importlib.util.spec_from_file_location("guuu_preview_upload_static", STATIC_ENTRYPOINT)
        if spec is None or spec.loader is None:
            raise AssertionError(f"cannot load preview static server: {STATIC_ENTRYPOINT}")
        cls.static = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.static)

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="guuu-preview-upload-")
        self.root = Path(self.temporary.name)
        self.state_dir = self.root / "state"
        self.server, self.thread = start_server(self.api, self.state_dir)

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)
        self.temporary.cleanup()

    def upload_request(
        self,
        method: str,
        target: str,
        *,
        body: bytes | None = None,
        headers: dict[str, str] | None = None,
    ):
        request_headers = {"Origin": ALLOWED_ORIGIN}
        if headers:
            request_headers.update(headers)
        return request(self.server, method, target, body=body, headers=request_headers)

    def get_test_grant(self):
        status, _headers, payload = self.upload_request(
            "GET", f"{UPLOAD_ROOT}/folders/?write=true"
        )
        self.assertEqual(200, status)
        grants = json.loads(payload)
        self.assertEqual(1, len(grants))
        grant = grants[0]
        self.assertEqual(GRANT_ID, grant["grantId"])
        self.assertTrue(grant["write"])
        self.assertFalse(grant["persist"], "the preview grant is temporary and uses the least privilege needed")
        self.assertFalse(grant["stale"])
        return grant

    @staticmethod
    def file_target(relative_path: str) -> str:
        return f"{UPLOAD_ROOT}/folder/{GRANT_ID}/{quote(relative_path, safe='/')}"

    def test_isolated_picker_requires_explicit_temporary_write_and_returns_test_only_grant(self):
        self.get_test_grant()

        for query in ("", "?persist=true", "?write=false", "?persist=false&write=true", "?persist=true&write=true"):
            with self.subTest(query=query):
                status, _headers, _payload = self.upload_request("GET", f"{UPLOAD_ROOT}/folders/{query}")
                self.assertEqual(400, status)

        # The existing general Peergos preview remains read-only and never grants write access.
        status, _headers, payload = request(self.server, "GET", f"{API_PREFIX}/grants/")
        self.assertEqual(200, status)
        self.assertFalse(json.loads(payload)[0]["write"])
        status, _headers, payload = request(
            self.server, "GET", f"{API_PREFIX}/folders/?persist=true&write=true"
        )
        self.assertEqual(200, status)
        self.assertEqual([], json.loads(payload))

    def test_upload_mock_is_disabled_by_default(self):
        self.assertFalse(
            __import__("inspect").signature(self.api.make_api_server).parameters["upload_test_enabled"].default,
            "the upload test route must be opt-in",
        )
        disabled_server = self.api.make_api_server(
            host="127.0.0.1",
            port=0,
            state_dir=self.root / "disabled-state",
            allowed_origin=ALLOWED_ORIGIN,
            api_base_path=API_PREFIX,
        )
        disabled_thread = threading.Thread(target=disabled_server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
        disabled_thread.start()
        try:
            status, _headers, _payload = request(
                disabled_server,
                "GET",
                f"{UPLOAD_ROOT}/folders/?write=true",
                headers={"Origin": ALLOWED_ORIGIN},
            )
            self.assertIn(status, (404, 405))
            status, _headers, _payload = request(
                disabled_server,
                "PUT",
                f"{UPLOAD_ROOT}/folder/{GRANT_ID}/disabled.mkv",
                body=b"must not write",
                headers={"Origin": ALLOWED_ORIGIN, "Content-Type": "video/x-matroska"},
            )
            self.assertIn(status, (404, 405))
            self.assertEqual([], list(disabled_server.preview_state.upload_tests_dir.iterdir()))
        finally:
            disabled_server.shutdown()
            disabled_server.server_close()
            disabled_thread.join(timeout=3)

    def test_static_preview_injects_the_upload_mock_base_only_when_explicitly_enabled(self):
        api_base = "https://api.guuu.test/peergos-api/v0"
        for enabled in (False, True):
            with self.subTest(enabled=enabled):
                static_server = self.static.make_preview_server(
                    project_root=PROJECT_ROOT,
                    host="127.0.0.1",
                    port=0,
                    api_base=api_base,
                    upload_test_enabled=enabled,
                )
                static_thread = threading.Thread(target=static_server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
                static_thread.start()
                try:
                    status, headers, body = request(static_server, "GET", "/")
                    self.assertEqual(200, status)
                    self.assertIn("text/html", headers.get("content-type", ""))
                    html = body.decode("utf-8")
                    self.assertIn(f"window.PEERGOS_API_BASE=\"{api_base}\"", html)
                    has_test_base = "window.PEERGOS_UPLOAD_TEST_BASE" in html
                    self.assertEqual(enabled, has_test_base)
                    if enabled:
                        self.assertIn(f"window.PEERGOS_UPLOAD_TEST_BASE=\"{api_base}/__preview_upload\"", html)
                finally:
                    static_server.shutdown()
                    static_server.server_close()
                    static_thread.join(timeout=3)

    def test_upload_requires_allowed_ui_origin_and_does_not_change_read_only_folder_routes(self):
        target = f"{UPLOAD_ROOT}/folder/{GRANT_ID}/Film.mkv"
        status, _headers, _payload = request(
            self.server,
            "PUT",
            target,
            body=b"video fixture",
            headers={"Content-Type": "video/x-matroska", "Origin": "https://attacker.example"},
        )
        self.assertEqual(403, status)

        status, _headers, _payload = self.upload_request(
            "PUT", target, body=b"x", headers={"Content-Type": "video/x-matroska"}
        )
        self.assertEqual(201, status)

        read_only_target = f"{API_PREFIX}/folder/preview-readonly/README.md"
        status, headers, _payload = self.upload_request("PUT", read_only_target, body=b"overwrite")
        self.assertEqual(405, status)
        self.assertIn("GET", headers.get("allow", ""))
        self.assertNotIn("PUT", headers.get("allow", ""))

    def test_hundred_synthetic_mkv_mp4_files_keep_stable_order_and_preserve_relative_paths(self):
        self.get_test_grant()
        paths = [f"Season {index // 10 + 1:02d}/Episode {index:03d}.{['mkv', 'mp4'][index % 2]}" for index in range(100)]
        # Upload in deliberately shuffled order and prove the directory listing is deterministic.
        for path in reversed(paths):
            status, _headers, _payload = self.upload_request(
                "PUT",
                self.file_target(path),
                body=path.encode("utf-8"),
                headers={"Content-Type": "video/x-matroska" if path.endswith(".mkv") else "video/mp4"},
            )
            self.assertEqual(201, status, path)

        for season in range(1, 11):
            status, _headers, payload = self.upload_request(
                "GET", f"{UPLOAD_ROOT}/folder/{GRANT_ID}/Season%20{season:02d}/"
            )
            self.assertEqual(200, status)
            listing = json.loads(payload)
            expected = sorted(path.split("/", 1)[1] for path in paths if path.startswith(f"Season {season:02d}/"))
            self.assertEqual(expected, listing["files"])
            self.assertEqual([], listing["subFolders"])

        status, _headers, payload = self.upload_request("GET", f"{UPLOAD_ROOT}/folder/{GRANT_ID}/")
        self.assertEqual(200, status)
        self.assertEqual([f"Season {index:02d}" for index in range(1, 11)], json.loads(payload)["subFolders"])

    def test_put_creates_once_patch_appends_only_with_header_and_range_reports_acknowledged_length(self):
        self.get_test_grant()
        target = self.file_target("Movies/film.mp4")
        first = b"first video block"
        second = b"second video block"

        status, headers, _payload = self.upload_request(
            "PUT",
            target,
            body=first,
            headers={"Content-Type": "video/mp4"},
        )
        self.assertEqual(201, status)
        self.assertTrue(headers.get("location"))

        status, _headers, _payload = self.upload_request("PUT", target, body=b"silent replacement")
        self.assertEqual(409, status, "duplicate files must never be overwritten by the preview route")

        status, _headers, _payload = self.upload_request(
            "PATCH", target, body=second, headers={"Content-Type": "video/mp4"}
        )
        self.assertEqual(400, status, "PATCH append must require the official append header")
        status, _headers, _payload = self.upload_request(
            "PATCH", target, body=second,
            headers={"X-Update-Range": "append", "Content-Type": "video/mp4"}
        )
        self.assertEqual(204, status)

        status, headers, payload = self.upload_request(
            "GET", target, headers={"Range": "bytes=0-0"}
        )
        self.assertEqual(206, status)
        self.assertEqual(f"bytes 0-0/{len(first) + len(second)}", headers.get("content-range"))
        self.assertEqual(first[:1], payload)

        status, _headers, payload = self.upload_request("GET", target)
        self.assertEqual(200, status)
        self.assertEqual(first + second, payload)

    def test_each_body_is_bounded_to_five_mib_before_storage(self):
        self.get_test_grant()
        target = self.file_target("large.mkv")
        acceptable = b"x" * MAX_CHUNK
        status, _headers, _payload = self.upload_request(
            "PUT", target, body=acceptable, headers={"Content-Type": "video/x-matroska"}
        )
        self.assertEqual(201, status)

        status, _headers, _payload = self.upload_request(
            "PATCH",
            target,
            headers={
                "Content-Length": str(MAX_CHUNK + 1),
                "X-Update-Range": "append",
                "Content-Type": "video/x-matroska",
            },
        )
        self.assertEqual(413, status)

        status, _headers, payload = self.upload_request("GET", target)
        self.assertEqual(200, status)
        self.assertEqual(acceptable, payload, "an oversized append is rejected before changing the stored file")

    def test_invalid_grants_and_paths_are_rejected_without_writing_outside_the_test_root(self):
        self.get_test_grant()
        invalid_targets = [
            f"{UPLOAD_ROOT}/folder/not-a-grant/file.mkv",
            f"{UPLOAD_ROOT}/folder/{GRANT_ID}/../escape.mp4",
            f"{UPLOAD_ROOT}/folder/{GRANT_ID}/%2e%2e/escape.mp4",
            f"{UPLOAD_ROOT}/folder/{GRANT_ID}/%2fetc/passwd.mkv",
            f"{UPLOAD_ROOT}/folder/{GRANT_ID}/bad%5cname.mp4",
            f"{UPLOAD_ROOT}/folder/{GRANT_ID}/.hidden.mkv",
        ]
        for target in invalid_targets:
            with self.subTest(target=target):
                status, _headers, _payload = self.upload_request(
                    "PUT", target, body=b"fixture", headers={"Content-Type": "video/mp4"}
                )
                self.assertIn(status, (400, 404))

        status, _headers, _payload = self.upload_request(
            "PATCH",
            f"{UPLOAD_ROOT}/folder/{GRANT_ID}/missing.mkv",
            body=b"orphan",
            headers={"X-Update-Range": "append", "Content-Type": "video/x-matroska"},
        )
        self.assertEqual(404, status, "PATCH cannot create a missing file")

    def test_upload_state_is_separate_and_cleanup_only_removes_test_files(self):
        self.get_test_grant()
        status, _headers, _payload = self.upload_request(
            "PUT",
            self.file_target("cleanup.mkv"),
            body=b"temporary fixture",
            headers={"Content-Type": "video/x-matroska"},
        )
        self.assertEqual(201, status)

        state = self.server.preview_state
        self.assertTrue(state.upload_tests_dir.is_dir())
        self.assertTrue(state.data_dir.is_dir())
        self.assertTrue(state.saves_dir.is_dir())
        keep_data = state.data_dir / "watch-progress.json"
        keep_save = state.saves_dir / "keep.txt"
        keep_data.write_text('{"items":{}}', encoding="utf-8")
        keep_save.write_bytes(b"not upload test data")

        state.clear_upload_test_storage()
        self.assertEqual([], list(state.upload_tests_dir.iterdir()))
        self.assertTrue(keep_data.is_file())
        self.assertEqual(b"not upload test data", keep_save.read_bytes())


if __name__ == "__main__":
    unittest.main()
