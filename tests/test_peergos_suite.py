"""Hermetic checks for the single, native Peergos GUUU app bundle."""

from __future__ import annotations

import hashlib
import importlib.util
import http.client
from html.parser import HTMLParser
import json
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from types import ModuleType


PROJECT_ROOT = Path(__file__).resolve().parents[1]
TOOLS_DIR = PROJECT_ROOT / "tools"
PACKAGER_PATH = TOOLS_DIR / "package_peergos_suite.py"
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))


def load_module(name: str, path: Path) -> ModuleType:
    if not path.is_file():
        raise AssertionError(f"required local module is missing: {path}")
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise AssertionError(f"cannot load local module: {path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


suite_bundle = load_module("guuu_peergos_suite_bundle", PACKAGER_PATH)
preview_static = load_module("guuu_peergos_suite_preview_static", TOOLS_DIR / "preview_server.py")
permission_audit = load_module(
    "guuu_peergos_permission_audit", TOOLS_DIR / "audit_peergos_permissions.py"
)

MODULES = ("peergos-mediacenter", "peergos-comic-reader")
EXPECTED_PERMISSIONS = {"READ_CHOSEN_FOLDER", "STORE_APP_DATA"}
EXPECTED_EXTENSIONS = {
    "aac", "avi", "cbz", "flac", "m4a", "m4b", "m4v", "mkv",
    "mov", "mp3", "mp4", "ogg", "opus", "wav", "webm", "zip",
}
API_BASE = "https://api.example.test/peergos-api/v0"
GENERATED_MEDIA_ASSETS = {
    "peergos-mediacenter": "assets/js/media-limits.generated.js",
}


def tree_digest(root: Path) -> dict[str, str]:
    """Return a deterministic relative-path -> SHA-256 map for regular files."""
    return {
        path.relative_to(root).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
        for path in sorted(root.rglob("*"))
        if path.is_file() and not path.is_symlink()
    }


def inventory_entries(path: Path) -> dict[str, str]:
    entries: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        match = re.fullmatch(r"([0-9a-f]{64})  (upload/peergos-guuu-suite/.+)", line)
        if not match:
            raise AssertionError(f"invalid suite SHA256SUMS entry: {line!r}")
        digest, relative = match.groups()
        if relative in entries:
            raise AssertionError(f"duplicate suite SHA256SUMS entry: {relative}")
        entries[relative] = digest
    return entries


def copy_synthetic_source(source_root: Path, destination: Path) -> None:
    """Copy only the public suite inputs; never copy .env or Peergos state."""
    destination.mkdir()
    shutil.copytree(source_root / "peergos-guuu-suite", destination / "peergos-guuu-suite")
    for app in permission_audit.EXPECTED_PERMISSIONS:
        if app in MODULES:
            shutil.copytree(source_root / app, destination / app)
        else:
            (destination / app).mkdir()
            shutil.copy2(source_root / app / "peergos-app.json", destination / app / "peergos-app.json")
            shutil.copytree(source_root / app / "assets/js", destination / app / "assets/js")
    shutil.copy2(source_root / ".env.example", destination / ".env.example")
    shutil.copy2(source_root / "PEERGOS_SUITE_INSTALL.md", destination / "PEERGOS_SUITE_INSTALL.md")
    if (destination / ".env").exists() or (destination / "peergos-data").exists():
        raise AssertionError("the synthetic source unexpectedly copied private local state")


class PeergosSuiteAssociationContractTests(unittest.TestCase):
    def test_active_associations_cover_scanner_and_comic_archives(self):
        manifest = suite_bundle._load_suite_manifest(PROJECT_ROOT / "peergos-guuu-suite/peergos-app.json")
        scanner = (PROJECT_ROOT / "peergos-mediacenter/assets/js/scanner.js").read_text(encoding="utf-8")
        groups = re.findall(r'const (?:VIDEO|AUDIO) = new Set\(\[([^\]]+)\]\)', scanner)
        self.assertEqual(len(groups), 2)
        media = {extension for group in groups for extension in re.findall(r'"([^"]+)"', group)}
        comics = json.loads((PROJECT_ROOT / "peergos-comic-reader/peergos-app.json").read_text(encoding="utf-8"))
        self.assertEqual(set(manifest["fileExtensions"]), media | set(comics["fileExtensions"]))


class PeergosUnifiedSuiteBundleTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temporary = tempfile.TemporaryDirectory(prefix="guuu-peergos-suite-test-")
        cls.temp_root = Path(cls.temporary.name)
        cls.first = cls.temp_root / "release-one"
        cls.second = cls.temp_root / "release-two"
        cls.generated_source_before = {
            f"{module}/{relative}": (
                (PROJECT_ROOT / module / relative).read_bytes()
                if (PROJECT_ROOT / module / relative).exists()
                else None
            )
            for module, relative in GENERATED_MEDIA_ASSETS.items()
        }
        cls.first_result = suite_bundle.build_bundle(PROJECT_ROOT, cls.first)

    @classmethod
    def tearDownClass(cls):
        cls.temporary.cleanup()

    @property
    def app_dir(self) -> Path:
        return Path(self.first_result["app_dir"])

    def test_module_frame_loads_eagerly_in_source_and_bundle(self):
        class FrameParser(HTMLParser):
            def __init__(self):
                super().__init__()
                self.matches = []

            def handle_starttag(self, tag, attrs):
                if ("id", "module-frame") in attrs:
                    self.matches.append((tag, attrs))

        for path in (PROJECT_ROOT / "peergos-guuu-suite/assets/index.html",
                     self.app_dir / "assets/index.html"):
            with self.subTest(path=path):
                parser = FrameParser()
                parser.feed(path.read_text(encoding="utf-8"))
                self.assertEqual(len(parser.matches), 1)
                tag, attrs = parser.matches[0]
                self.assertEqual(tag, "iframe")
                loading = [value for name, value in attrs if name == "loading"]
                self.assertIn(loading, ([], ["eager"]),
                              "the initially hidden module frame must load without viewport activation")

    def test_bundle_contains_one_native_launcher_app_with_exact_permissions(self):
        self.assertEqual(self.first_result["module_count"], 2)
        self.assertEqual(self.first_result["modules"], list(MODULES))
        self.assertEqual(self.app_dir, self.first / "upload" / "peergos-guuu-suite")
        self.assertEqual(
            {path.name for path in self.app_dir.parent.iterdir()},
            {"peergos-guuu-suite"},
            "the upload folder must contain one installable Custom App",
        )

        manifest_path = self.app_dir / "peergos-app.json"
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        self.assertEqual(manifest["displayName"], "Peergos_GUUU")
        self.assertLessEqual(len(manifest["displayName"]), 25)
        self.assertEqual(manifest["schemaVersion"], 1)
        self.assertTrue(manifest["launchable"])
        self.assertTrue(manifest["folderAction"])
        self.assertTrue(manifest["libraryFolders"])
        self.assertEqual(set(manifest["permissions"]), EXPECTED_PERMISSIONS)
        self.assertEqual(len(manifest["permissions"]), len(EXPECTED_PERMISSIONS))
        self.assertEqual(set(manifest["fileExtensions"]), EXPECTED_EXTENSIONS)
        self.assertEqual(len(manifest["fileExtensions"]), len(EXPECTED_EXTENSIONS))
        self.assertEqual(set(manifest.get("mimeTypes", [])), set())
        self.assertNotIn("newFileExtensions", manifest)
        self.assertEqual(set(manifest.get("fileTypes", [])), {"audio", "video"})
        self.assertEqual(len(manifest["fileTypes"]), 2)
        self.assertTrue((self.app_dir / "assets/index.html").is_file())
        self.assertEqual(
            (self.first / "INSTALLATION.md").read_bytes(),
            (PROJECT_ROOT / "PEERGOS_SUITE_INSTALL.md").read_bytes(),
        )
        self.assertIn(b"Launcher", (self.first / "INSTALLATION.md").read_bytes())
        self.assertIn(b"grants", (self.first / "INSTALLATION.md").read_bytes().lower())

    def test_all_modules_vendors_and_license_files_match_allowlists(self):
        expected = set(suite_bundle.SUITE_FILES)
        for module in MODULES:
            with self.subTest(module=module):
                app_files = suite_bundle.app_bundle.APP_FILES[module]
                self.assertIn("assets/index.html", app_files)
                for relative in app_files:
                    if relative == "peergos-app.json":
                        continue
                    expected.add(f"assets/modules/{module}/{relative}")
                for shared in ("assets/js/native-navigation.js", "assets/css/native-navigation.css"):
                    expected.add(f"assets/modules/{module}/{shared}")
                if module in GENERATED_MEDIA_ASSETS:
                    expected.add(f"assets/modules/{module}/{GENERATED_MEDIA_ASSETS[module]}")

        actual = {path.relative_to(self.app_dir).as_posix() for path in self.app_dir.rglob("*") if path.is_file()}
        self.assertEqual(actual, expected)
        self.assertEqual(self.first_result["file_count"], len(actual))

        required_vendors = ("peergos-comic-reader/assets/vendor/jszip.min.js",)
        module_dir = self.app_dir / "assets/modules"
        self.assertEqual({path.name for path in module_dir.iterdir()}, set(MODULES))
        for relative in required_vendors:
            packaged = self.app_dir / "assets/modules" / relative
            self.assertTrue(packaged.is_file(), relative)
            self.assertEqual(packaged.read_bytes(), (PROJECT_ROOT / relative).read_bytes())

        forbidden = {".git", "tests", "peergos-data", "node_modules", "__pycache__", ".pytest_cache"}
        for path in self.app_dir.rglob("*"):
            relative = path.relative_to(self.app_dir)
            self.assertFalse(any(part in forbidden for part in relative.parts), relative.as_posix())
            self.assertFalse(path.name == ".env" or path.name.startswith(".env."), relative.as_posix())

    def test_sha256_inventory_covers_every_app_file_and_rebuild_is_identical(self):
        inventory_path = self.first / "SHA256SUMS.txt"
        entries = inventory_entries(inventory_path)
        actual = tree_digest(self.app_dir)
        expected_entries = {
            f"upload/peergos-guuu-suite/{relative}": digest
            for relative, digest in actual.items()
        }
        self.assertEqual(entries, expected_entries)

        result = suite_bundle.build_bundle(PROJECT_ROOT, self.second)
        self.assertEqual(result["file_count"], self.first_result["file_count"])
        self.assertEqual(tree_digest(self.first), tree_digest(self.second))

        cli_output = self.temp_root / "release-cli"
        cli = subprocess.run(
            [sys.executable, str(PACKAGER_PATH), "--output-dir", str(cli_output)],
            cwd=PROJECT_ROOT,
            text=True,
            capture_output=True,
            check=False,
            timeout=30,
        )
        self.assertEqual(cli.returncode, 0, msg=cli.stderr)
        self.assertIn("Prepared one app with 2 modules", cli.stdout)
        self.assertEqual(tree_digest(self.first), tree_digest(cli_output))
        self.assertEqual(self.generated_source_before, {
            f"{module}/{relative}": (
                (PROJECT_ROOT / module / relative).read_bytes()
                if (PROJECT_ROOT / module / relative).exists()
                else None
            )
            for module, relative in GENERATED_MEDIA_ASSETS.items()
        })

    def test_existing_destination_is_rejected_without_overwrite(self):
        destination = self.temp_root / "already-exists"
        destination.mkdir()
        sentinel = destination / "preserve.txt"
        sentinel.write_text("never overwrite existing content\n", encoding="utf-8")
        with self.assertRaises(suite_bundle.BundleError):
            suite_bundle.build_bundle(PROJECT_ROOT, destination)
        self.assertEqual(sentinel.read_text(encoding="utf-8"), "never overwrite existing content\n")
        self.assertEqual({path.name for path in destination.iterdir()}, {"preserve.txt"})

    def test_bundle_rejects_external_assets_permissions_and_symlinks(self):
        source = self.temp_root / "synthetic-source"
        copy_synthetic_source(PROJECT_ROOT, source)
        suite = source / "peergos-guuu-suite"
        manifest_path = suite / "peergos-app.json"
        original_manifest = manifest_path.read_bytes()
        manifest = json.loads(original_manifest)
        manifest["permissions"].append("CSP_UNSAFE_EVAL")
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
        rejected_permissions = self.temp_root / "reject-permission"
        with self.assertRaises(suite_bundle.BundleError):
            suite_bundle.build_bundle(source, rejected_permissions)
        self.assertFalse(rejected_permissions.exists())
        manifest_path.write_bytes(original_manifest)

        for label, file_types in (
            ("missing", None),
            ("duplicate", ["audio", "audio", "text", "video"]),
            ("invalid", ["audio", "text", "video", "shell"]),
            ("extra", ["audio", "image", "text", "video"]),
            ("incomplete", ["audio", "text"]),
        ):
            changed = json.loads(original_manifest)
            if file_types is None:
                changed.pop("fileTypes", None)
            else:
                changed["fileTypes"] = file_types
            manifest_path.write_text(json.dumps(changed), encoding="utf-8")
            rejected_types = self.temp_root / f"reject-file-types-{label}"
            with self.subTest(file_types=label), self.assertRaises(suite_bundle.BundleError):
                suite_bundle.build_bundle(source, rejected_types)
            self.assertFalse(rejected_types.exists())
        manifest_path.write_bytes(original_manifest)

        index_path = suite / "assets/index.html"
        original_index = index_path.read_bytes()
        index_path.write_bytes(original_index + b'\n<script src="https://cdn.invalid/app.js"></script>\n')
        rejected_external = self.temp_root / "reject-external"
        with self.assertRaises(suite_bundle.BundleError):
            suite_bundle.build_bundle(source, rejected_external)
        self.assertFalse(rejected_external.exists())
        index_path.write_bytes(original_index)

        map_path = suite / "assets/js/modules.js"
        saved_map = map_path.read_bytes()
        map_path.write_bytes(saved_map + b"\n// 'peergos-kanban'\n")
        rejected_module = self.temp_root / "reject-removed-module"
        with self.assertRaises(suite_bundle.BundleError):
            suite_bundle.build_bundle(source, rejected_module)
        self.assertFalse(rejected_module.exists())
        map_path.write_bytes(saved_map)
        outside = self.temp_root / "outside-modules.js"
        outside.write_bytes(saved_map)
        map_path.unlink()
        map_path.symlink_to(outside)
        rejected_link = self.temp_root / "reject-symlink"
        with self.assertRaises(suite_bundle.BundleError):
            suite_bundle.build_bundle(source, rejected_link)
        self.assertFalse(rejected_link.exists())

    def test_cli_and_preview_server_map_the_suite_and_nested_modules_without_escape(self):
        server = preview_static.make_preview_server(
            project_root=PROJECT_ROOT,
            host="127.0.0.1",
            port=0,
            api_base=API_BASE,
            suite_root=self.app_dir,
        )
        self.assertEqual(server.suite_root, (self.app_dir / "assets").resolve())
        self.assertTrue((self.app_dir / "assets/modules/peergos-mediacenter/assets/index.html").is_file())

        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
        thread.start()
        try:
            def request(target: str):
                host, port = server.server_address[:2]
                connection = http.client.HTTPConnection(host, port, timeout=4)
                try:
                    connection.request("GET", target)
                    response = connection.getresponse()
                    return response.status, {key.lower(): value for key, value in response.getheaders()}, response.read()
                finally:
                    connection.close()

            status, headers, body = request("/suite/")
            self.assertEqual(status, 200)
            html = body.decode("utf-8")
            self.assertIn("window.PEERGOS_API_BASE", html)
            self.assertIn(API_BASE, html)
            self.assertIn("connect-src 'self' https://api.example.test", headers.get("content-security-policy", ""))

            status, _headers, module_html = request("/suite/modules/peergos-mediacenter/assets/index.html")
            self.assertEqual(status, 200)
            self.assertIn(b"Media Center", module_html)

            status, _headers, _body = request("/suite/%2e%2e/INSTALLATION.md")
            self.assertNotEqual(status, 200, "the /suite mount cannot escape to bundle sibling files")

            status, _headers, _body = request("/suite/.hidden")
            self.assertNotEqual(status, 200, "hidden files stay inaccessible in the app mount")
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=3)

        import subprocess

        cli = subprocess.run(
            [sys.executable, str(TOOLS_DIR / "preview_server.py"), "--help"],
            cwd=PROJECT_ROOT,
            text=True,
            capture_output=True,
            check=False,
            timeout=10,
        )
        self.assertEqual(cli.returncode, 0, msg=cli.stderr)
        self.assertIn("--suite-root", cli.stdout)


class PeergosUnifiedSuitePermissionAuditTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="guuu-peergos-audit-test-")
        self.root = Path(self.temporary.name) / "source"
        copy_synthetic_source(PROJECT_ROOT, self.root)

    def tearDown(self):
        self.temporary.cleanup()

    def test_audit_accepts_active_suite_permission_union_and_all_sources(self):
        diagnostics = permission_audit.audit_permissions(self.root)
        self.assertEqual(diagnostics, [])

    def test_audit_rejects_suite_permission_union_mismatch(self):
        manifest_path = self.root / "peergos-guuu-suite" / "peergos-app.json"
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest["permissions"].remove("STORE_APP_DATA")
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

        diagnostics = permission_audit.audit_permissions(self.root)
        self.assertTrue(
            any("peergos-guuu-suite" in item and "STORE_APP_DATA" in item for item in diagnostics),
            diagnostics,
        )

    def test_legacy_suite_audit_is_explicit_and_active_rejects_extra_permission(self):
        manifest_path = self.root / "peergos-guuu-suite" / "peergos-app.json"
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest["permissions"].append("EDIT_CHOSEN_FILE")
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
        active = permission_audit.audit_permissions(self.root)
        self.assertTrue(any("peergos-guuu-suite: EDIT_CHOSEN_FILE" in item for item in active), active)
        self.assertEqual(permission_audit.audit_permissions(self.root, "legacy"), [])

    def test_audit_rejects_missing_direct_file_source_marker(self):
        kanban_source = self.root / "peergos-kanban" / "assets/js/app.js"
        source = kanban_source.read_text(encoding="utf-8")
        self.assertIn("state.boardPath", source)
        kanban_source.write_text(source.replace("state.boardPath", "state.missingBoardPath"), encoding="utf-8")

        diagnostics = permission_audit.audit_permissions(self.root)
        self.assertTrue(
            any("peergos-kanban" in item and "direct chosen-file" in item for item in diagnostics),
            diagnostics,
        )


# Keep the offline Cycle 116 checks in the existing validation suite.
from tests.test_peergos_cycle116 import Cycle116Tests


if __name__ == "__main__":
    unittest.main()
