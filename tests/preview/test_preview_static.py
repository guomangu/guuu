"""Local security and routing checks for the allowlisted static preview."""

from __future__ import annotations

import http.client
import importlib.util
import inspect
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from types import ModuleType


PROJECT_ROOT = Path(__file__).resolve().parents[2]
STATIC_ENTRYPOINT = PROJECT_ROOT / "tools" / "preview_server.py"
TOOLS_DIR = PROJECT_ROOT / "tools"
API_BASE = "https://api.guuu.fr/peergos-api/v0"
SLUGS = {
    "mediacenter": "peergos-mediacenter",
    "pdf-studio": "peergos-pdf-studio",
    "kanban": "peergos-kanban",
    "clip-studio": "peergos-clip-studio",
    "calendar-view": "peergos-calendar-view",
    "podcaster": "peergos-podcaster",
    "comic-reader": "peergos-comic-reader",
    "wiki": "peergos-wiki",
}


def load_static_module() -> ModuleType:
    if not STATIC_ENTRYPOINT.is_file():
        raise AssertionError(f"static preview entrypoint is missing: {STATIC_ENTRYPOINT}")
    if str(TOOLS_DIR) not in sys.path:
        sys.path.insert(0, str(TOOLS_DIR))
    spec = importlib.util.spec_from_file_location("guuu_preview_static", STATIC_ENTRYPOINT)
    if spec is None or spec.loader is None:
        raise AssertionError(f"cannot load static preview module: {STATIC_ENTRYPOINT}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def request(server, method: str, target: str):
    host, port = server.server_address[:2]
    connection = http.client.HTTPConnection(host, port, timeout=3)
    try:
        connection.request(method, target)
        response = connection.getresponse()
        return response.status, {key.lower(): value for key, value in response.getheaders()}, response.read()
    finally:
        connection.close()


def fixture_project(root: Path) -> Path:
    for slug, directory in SLUGS.items():
        assets = root / directory / "assets"
        (assets / "js").mkdir(parents=True, exist_ok=True)
        (assets / "css").mkdir(parents=True, exist_ok=True)
        heading = "Media Center" if slug == "mediacenter" else slug
        (assets / "index.html").write_text(
            f'<!doctype html><html><head><title>{heading}</title></head><body>'
            '<script src="js/app.js"></script></body></html>',
            encoding="utf-8",
        )
        (assets / "js" / "app.js").write_text(f"// synthetic {slug}\n", encoding="utf-8")
        (assets / "css" / "app.css").write_text(f"/* synthetic {slug} */\n", encoding="utf-8")
    return root


def start_server(module: ModuleType, project_root: Path, *, api_base: str | None = None):
    server = module.make_preview_server(
        project_root=project_root,
        host="127.0.0.1",
        port=0,
        api_base=api_base,
    )
    thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
    thread.start()
    return server, thread


class PreviewStaticTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.static = load_static_module()

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="guuu-preview-static-")
        self.root = fixture_project(Path(self.temporary.name) / "project")
        self.server, self.thread = start_server(self.static, self.root, api_base=API_BASE)

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)
        self.temporary.cleanup()

    def test_factory_defaults_are_loopback_and_static_port_8888(self):
        parameters = inspect.signature(self.static.make_preview_server).parameters
        self.assertEqual("127.0.0.1", parameters["host"].default)
        self.assertEqual(8888, parameters["port"].default)
        self.assertIsNone(parameters["api_base"].default)
        self.assertEqual("127.0.0.1", self.server.server_address[0])
        self.assertGreater(self.server.server_address[1], 0)

    def test_root_and_all_eight_app_slugs_serve_allowlisted_html(self):
        status, _headers, body = request(self.server, "GET", "/")
        self.assertEqual(200, status)
        self.assertIn(b"<title>Media Center</title>", body)

        for slug in SLUGS:
            with self.subTest(slug=slug):
                status, _headers, body = request(self.server, "GET", f"/apps/{slug}/")
                self.assertEqual(200, status)
                expected = b"<title>Media Center</title>" if slug == "mediacenter" else f"<title>{slug}</title>".encode()
                self.assertIn(expected, body)

    def test_api_base_is_injected_before_app_scripts_and_csp_is_html_only(self):
        status, headers, body = request(self.server, "GET", "/apps/pdf-studio/")
        self.assertEqual(200, status)
        html = body.decode("utf-8")
        self.assertIn("window.PEERGOS_API_BASE", html)
        self.assertIn(API_BASE, html)
        self.assertLess(html.index("window.PEERGOS_API_BASE"), html.index('<script src="js/app.js">'))
        csp = headers.get("content-security-policy", "")
        self.assertIn("connect-src 'self' https://api.guuu.fr", csp)

        status, asset_headers, js = request(self.server, "GET", "/apps/pdf-studio/js/app.js")
        self.assertEqual(200, status)
        self.assertIn(b"synthetic pdf-studio", js)
        self.assertNotIn("content-security-policy", asset_headers)
        self.assertNotIn("window.PEERGOS_API_BASE", js.decode("utf-8"))

    def test_custom_source_origins_and_api_path_drive_all_html_injection_and_csp(self):
        with tempfile.TemporaryDirectory(prefix="guuu-preview-custom-source-") as temporary:
            env_file = Path(temporary) / ".env.synthetic"
            env_file.write_text(
                "PREVIEW_UI_ORIGIN=https://ui.media.example.test:8443\n"
                "PREVIEW_API_ORIGIN=https://api.media.example.test:9443\n"
                "PREVIEW_API_BASE_PATH=/private/v7/peergos\n",
                encoding="utf-8",
            )
            settings = self.static.config_from_env([], env_file=env_file, environ={})
            expected_base = "https://api.media.example.test:9443/private/v7/peergos"
            self.assertEqual(expected_base, settings.api_base)

            server = self.static.make_preview_server(
                project_root=self.root,
                host="127.0.0.1",
                port=0,
                api_base=settings.api_base,
            )
            thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
            thread.start()
            try:
                for target in ["/", *[f"/apps/{slug}/" for slug in SLUGS]]:
                    with self.subTest(target=target):
                        status, headers, body = request(server, "GET", target)
                        self.assertEqual(200, status)
                        html = body.decode("utf-8")
                        self.assertIn(expected_base, html)
                        csp = headers.get("content-security-policy", "")
                        self.assertIn("connect-src 'self' https://api.media.example.test:9443", csp)
                        self.assertNotIn("https://api.guuu.fr", csp)
            finally:
                server.shutdown()
                server.server_close()
                thread.join(timeout=3)

    def test_without_api_base_html_keeps_same_origin_csp_only(self):
        server, thread = start_server(self.static, self.root)
        try:
            status, headers, body = request(server, "GET", "/")
            self.assertEqual(200, status)
            html = body.decode("utf-8")
            self.assertNotIn("window.PEERGOS_API_BASE", html)
            csp = headers.get("content-security-policy", "")
            self.assertIn("connect-src 'self'", csp)
            self.assertNotIn("https://api.guuu.fr", csp)
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=3)

    def test_invalid_api_base_is_rejected(self):
        invalid_bases = (
            "ftp://api.guuu.fr/peergos-api/v0",
            "https://user@api.guuu.fr/peergos-api/v0",
            "https://api.guuu.fr/peergos-api/v0?redirect=other",
            "https://api.guuu.fr/peergos-api/v0#fragment",
            "https://*.example.test/peergos-api/v0",
            "http://api.example.test/peergos-api/v0",
        )
        for api_base in invalid_bases:
            with self.subTest(api_base=api_base), self.assertRaises(ValueError):
                self.static.make_preview_server(
                    project_root=self.root,
                    host="127.0.0.1",
                    port=0,
                    api_base=api_base,
                )

    def test_static_cli_and_env_file_config_are_isolated_and_precedenced(self):
        with tempfile.TemporaryDirectory(prefix="guuu-preview-config-") as temporary:
            env_file = Path(temporary) / ".env"
            env_file.write_text(
                "PREVIEW_STATIC_HOST=10.8.0.4\n"
                "PREVIEW_STATIC_PORT=8888\n"
                f"PREVIEW_STATIC_ROOT={self.root}\n"
                "PREVIEW_UI_ORIGIN=https://guuu.fr\n"
                "PREVIEW_API_ORIGIN=https://api.guuu.fr\n"
                "PREVIEW_API_BASE_PATH=/peergos-api/v0\n",
                encoding="utf-8",
            )
            settings = self.static.config_from_env([], env_file=env_file, environ={})
            self.assertEqual("10.8.0.4", settings.host)
            self.assertEqual(8888, settings.port)
            self.assertEqual(str(self.root), settings.project_root)
            self.assertEqual(API_BASE, settings.api_base)

            overridden = self.static.config_from_env(
                ["--host", "127.0.0.1", "--port", "0", "--project-root", str(self.root)],
                env_file=env_file,
                environ={"PREVIEW_STATIC_HOST": "192.0.2.9", "PREVIEW_STATIC_PORT": "4444"},
            )
            self.assertEqual("127.0.0.1", overridden.host)
            self.assertEqual(0, overridden.port)

    def test_all_eight_app_clients_use_configured_api_base_and_same_origin_fallback(self):
        app_files = {
            "mediacenter": PROJECT_ROOT / "peergos-mediacenter/assets/js/peergos-client.js",
            "pdf-studio": PROJECT_ROOT / "peergos-pdf-studio/assets/js/app.js",
            "kanban": PROJECT_ROOT / "peergos-kanban/assets/js/app.js",
            "clip-studio": PROJECT_ROOT / "peergos-clip-studio/assets/js/app.js",
            "calendar-view": PROJECT_ROOT / "peergos-calendar-view/assets/js/app.js",
            "podcaster": PROJECT_ROOT / "peergos-podcaster/assets/js/app.js",
            "comic-reader": PROJECT_ROOT / "peergos-comic-reader/assets/js/app.js",
            "wiki": PROJECT_ROOT / "peergos-wiki/assets/js/app.js",
        }
        for app, path in app_files.items():
            with self.subTest(app=app):
                source = path.read_text(encoding="utf-8")
                self.assertIn("PEERGOS_API_BASE", source)
                self.assertIn(".trim()", source)
                self.assertIn("replace(/\\/+$/, '')", source.replace('"', "'"))
                self.assertRegex(
                    source,
                    r"configuredApiBase\.replace\([^;]*\|\|\s*['\"]?/peergos-api/v0['\"]?",
                )
                self.assertIn("fetch(", source)

        # Execute the shared Media Center client with Node's built-in VM to
        # prove a configured cross-origin base is normalized and the fallback
        # remains same-origin. This uses no browser or network connection.
        if shutil.which("node") is None:
            self.skipTest("Node.js is unavailable for the JavaScript base-url smoke check")
        client = app_files["mediacenter"]
        runner = r'''
const fs = require('fs');
const vm = require('vm');
const source = fs.readFileSync(process.argv[1], 'utf8');
async function check(base, expected) {
  let called = '';
  const window = {PEERGOS_API_BASE: base, TextEncoder, TextDecoder, fetch: async (url) => {
    called = url;
    const bytes = new TextEncoder().encode('[]');
    let read = false;
    const reader = {
      async read() {
        if (read) return {done: true, value: undefined};
        read = true;
        return {done: false, value: bytes};
      },
      async cancel() {},
      releaseLock() {},
    };
    return {
      ok: true,
      status: 200,
      headers: {get: (name) => name.toLowerCase() === 'content-length' ? String(bytes.byteLength) : null},
      body: {getReader: () => reader, cancel: () => reader.cancel()},
    };
  }};
  vm.runInNewContext(source, {window, URL, TextEncoder, TextDecoder, encodeURIComponent, console});
  await window.PeergosClient.listGrants();
  if (called !== expected) throw new Error(`expected ${expected}, got ${called}`);
}
(async () => {
  await check('  https://api.guuu.fr/peergos-api/v0///  ', 'https://api.guuu.fr/peergos-api/v0/grants/');
  await check(' https://api.media.example.test:9443/private/v7/peergos/// ', 'https://api.media.example.test:9443/private/v7/peergos/grants/');
  await check('', '/peergos-api/v0/grants/');
})().catch((error) => { console.error(error.stack || error); process.exitCode = 1; });
'''
        result = subprocess.run(
            ["node", "-e", runner, str(client)],
            check=False,
            capture_output=True,
            text=True,
            timeout=10,
        )
        self.assertEqual(0, result.returncode, result.stderr)

    def test_head_matches_get_headers_and_sends_no_body(self):
        get_status, get_headers, get_body = request(self.server, "GET", "/apps/wiki/css/app.css")
        head_status, head_headers, head_body = request(self.server, "HEAD", "/apps/wiki/css/app.css")
        self.assertEqual(200, get_status)
        self.assertEqual(200, head_status)
        self.assertEqual(get_headers.get("content-length"), head_headers.get("content-length"))
        self.assertEqual(len(get_body), int(head_headers["content-length"]))
        self.assertEqual(b"", head_body)

    def test_directories_are_not_listed_and_unknown_paths_or_methods_are_rejected(self):
        for target in (
            "/apps/unknown-app/",
            "/apps/wiki/css/",
            "/peergos-api/v0/grants/",
            "/apps/wiki/not-found.js",
        ):
            with self.subTest(target=target):
                status, _headers, body = request(self.server, "GET", target)
                self.assertIn(status, (403, 404))
                self.assertNotIn(b"app.css", body)
                self.assertNotIn(b"app.js", body)

        for method in ("POST", "PUT", "DELETE", "PATCH"):
            with self.subTest(method=method):
                status, _headers, _body = request(self.server, method, "/apps/wiki/")
                self.assertEqual(405, status)

    def test_encoded_traversal_and_double_encoding_cannot_escape_assets_root(self):
        for target in (
            "/%2e%2e/README.md",
            "/%252e%252e%252fREADME.md",
            "/apps/wiki/%2e%2e/README.md",
            "/apps/%2e%2e/README.md",
            "/apps/wiki/assets/%252e%252e%252fREADME.md",
        ):
            with self.subTest(target=target):
                status, _headers, _body = request(self.server, "GET", target)
                self.assertIn(status, (400, 403, 404))

    def test_symlink_escape_is_not_served(self):
        outside = self.root.parent / "outside-secret.txt"
        outside.write_text("synthetic outside fixture", encoding="utf-8")
        symlink = self.root / "peergos-wiki" / "assets" / "outside.txt"
        try:
            symlink.symlink_to(outside)
        except (OSError, NotImplementedError) as error:
            self.skipTest(f"file symlinks are unavailable: {error}")
        status, _headers, body = request(self.server, "GET", "/apps/wiki/outside.txt")
        self.assertIn(status, (403, 404))
        self.assertNotIn(b"synthetic outside fixture", body)


if __name__ == "__main__":
    unittest.main()
