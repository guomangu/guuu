"""Hermetic tests for the Peergos Custom Apps release bundle builder."""

from __future__ import annotations

import hashlib
import importlib.util
import json
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parents[1]
PACKAGER_PATH = PROJECT_ROOT / "tools" / "package_peergos_apps.py"
SPEC = importlib.util.spec_from_file_location("peergos_app_bundle", PACKAGER_PATH)
if SPEC is None or SPEC.loader is None:
    raise RuntimeError(f"Peergos app bundle tool is missing: {PACKAGER_PATH}")
bundle = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = bundle
SPEC.loader.exec_module(bundle)

APP_NAMES = (
    "peergos-mediacenter",
    "peergos-pdf-studio",
    "peergos-kanban",
    "peergos-clip-studio",
    "peergos-calendar-view",
    "peergos-podcaster",
    "peergos-comic-reader",
    "peergos-wiki",
)

APP_CONTRACTS = {
    "peergos-mediacenter": ("Peergos_MediaCenter", ["STORE_APP_DATA", "READ_CHOSEN_FOLDER"]),
    "peergos-pdf-studio": ("Peergos_PDF_Studio", ["READ_CHOSEN_FOLDER"]),
    "peergos-kanban": ("Peergos_Kanban", ["EDIT_CHOSEN_FILE", "STORE_APP_DATA"]),
    "peergos-clip-studio": ("Peergos_Clip_Studio", ["READ_CHOSEN_FOLDER"]),
    "peergos-calendar-view": ("Peergos_Agenda", ["STORE_APP_DATA", "READ_CHOSEN_FOLDER"]),
    "peergos-podcaster": ("Peergos_Podcaster", ["READ_CHOSEN_FOLDER", "STORE_APP_DATA"]),
    "peergos-comic-reader": ("Peergos_Comics", ["READ_CHOSEN_FOLDER", "STORE_APP_DATA"]),
    "peergos-wiki": ("Peergos_Wiki", ["READ_CHOSEN_FOLDER", "EDIT_CHOSEN_FILE"]),
}

FORBIDDEN_PARTS = {".git", "node_modules", "tests", "peergos-data", "__pycache__", ".pytest_cache"}
FORBIDDEN_SUFFIXES = {".mkv", ".mp4", ".mov", ".avi", ".webm", ".mp3", ".m4a", ".m4b", ".flac"}


def tree_digest(root: Path) -> dict[str, str]:
    """Return a stable relative-path to SHA-256 mapping for regular files."""
    return {
        path.relative_to(root).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
        for path in sorted(root.rglob("*"))
        if path.is_file()
    }


def generated_asset_snapshot() -> dict[str, bytes | None]:
    paths = (
        PROJECT_ROOT / "peergos-clip-studio/assets/js/media-limits.generated.js",
        PROJECT_ROOT / "peergos-mediacenter/assets/js/media-limits.generated.js",
    )
    return {path.relative_to(PROJECT_ROOT).as_posix(): path.read_bytes() if path.is_file() else None for path in paths}


class PeergosAppBundleTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tempdir = tempfile.TemporaryDirectory(prefix="guuu-peergos-bundle-test-")
        cls.temp_root = Path(cls.tempdir.name)
        cls.first_bundle = cls.temp_root / "release-one"
        cls.second_bundle = cls.temp_root / "release-two"
        cls.source_generated_before = generated_asset_snapshot()
        cls.cli_result = subprocess.run(
            [sys.executable, str(PACKAGER_PATH), "--output-dir", str(cls.first_bundle)],
            cwd=PROJECT_ROOT,
            text=True,
            capture_output=True,
            check=False,
            timeout=120,
        )

    @classmethod
    def tearDownClass(cls):
        cls.tempdir.cleanup()

    def require_successful_cli(self):
        self.assertEqual(
            self.cli_result.returncode,
            0,
            msg=f"stdout:\n{self.cli_result.stdout}\nstderr:\n{self.cli_result.stderr}",
        )

    def test_cli_builds_upload_ready_tree_with_exactly_eight_apps(self):
        self.require_successful_cli()
        upload = self.first_bundle / "upload"
        self.assertTrue(upload.is_dir())
        self.assertEqual(
            {path.name for path in self.first_bundle.iterdir()},
            {"upload", "SHA256SUMS.txt", "INSTALLATION.md"},
        )
        self.assertEqual({path.name for path in upload.iterdir()}, set(APP_NAMES))
        self.assertTrue((self.first_bundle / "SHA256SUMS.txt").is_file())
        self.assertTrue((self.first_bundle / "INSTALLATION.md").is_file())
        self.assertEqual(
            (self.first_bundle / "INSTALLATION.md").read_bytes(),
            (PROJECT_ROOT / "PEERGOS_APP_INSTALL.md").read_bytes(),
        )

        for app_name in APP_NAMES:
            with self.subTest(app=app_name):
                app_dir = upload / app_name
                manifest_path = app_dir / "peergos-app.json"
                self.assertTrue(manifest_path.is_file())
                self.assertTrue((app_dir / "assets/index.html").is_file())
                manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
                expected_name, expected_permissions = APP_CONTRACTS[app_name]
                self.assertEqual(manifest["displayName"], expected_name)
                self.assertEqual(manifest["permissions"], expected_permissions)

                allowed_source_files = {
                    path.as_posix() for path in bundle.validate_app(app_name, PROJECT_ROOT / app_name)
                }
                if app_name in {"peergos-mediacenter", "peergos-clip-studio"}:
                    allowed_source_files.add("assets/js/media-limits.generated.js")
                staged_files = {path.relative_to(app_dir).as_posix() for path in app_dir.rglob("*") if path.is_file()}
                self.assertEqual(staged_files, allowed_source_files)
                for relative in allowed_source_files - {"assets/js/media-limits.generated.js"}:
                    self.assertEqual(
                        (app_dir / relative).read_bytes(),
                        (PROJECT_ROOT / app_name / relative).read_bytes(),
                        f"runtime/manifest/license bytes changed: {app_name}/{relative}",
                    )

                for path in app_dir.rglob("*"):
                    relative = path.relative_to(upload).as_posix()
                    self.assertFalse(any(part in FORBIDDEN_PARTS for part in path.relative_to(upload).parts), relative)
                    self.assertNotIn(path.name, {"README.md", ".gitignore"}, relative)
                    self.assertFalse(path.name == ".env" or path.name.startswith(".env."), relative)
                    self.assertNotIn(path.suffix.lower(), FORBIDDEN_SUFFIXES, relative)

    def test_runtime_assets_vendor_files_and_license_notices_are_preserved(self):
        self.require_successful_cli()
        upload = self.first_bundle / "upload"
        required_files = (
            "peergos-pdf-studio/assets/vendor/pdf-lib.min.js",
            "peergos-clip-studio/assets/vendor/ffmpeg/ffmpeg-core.wasm",
            "peergos-clip-studio/assets/vendor/ffmpeg/FFMPEG-CORE-LICENSE.md",
            "peergos-calendar-view/assets/vendor/ical.min.js",
            "peergos-calendar-view/assets/vendor/fullcalendar.global.min.js",
            "peergos-comic-reader/assets/vendor/jszip.min.js",
            "peergos-pdf-studio/THIRD_PARTY_NOTICES.md",
            "peergos-clip-studio/THIRD_PARTY_NOTICES.md",
            "peergos-calendar-view/THIRD_PARTY_NOTICES.md",
            "peergos-comic-reader/THIRD_PARTY_NOTICES.md",
        )
        for relative in required_files:
            with self.subTest(path=relative):
                self.assertTrue((upload / relative).is_file(), relative)
                self.assertEqual((upload / relative).read_bytes(), (PROJECT_ROOT / relative).read_bytes())

    def test_public_generated_media_limits_are_staged_without_mutating_sources(self):
        self.require_successful_cli()
        # The staging build must derive these ignored outputs from the public
        # .env.example allowlist and write only into the explicit output path.
        from tools import build_public_media_config

        expected = build_public_media_config.render_javascript(
            build_public_media_config.load_public_limits(PROJECT_ROOT / ".env.example")
        ).encode("utf-8")
        for app_name in ("peergos-clip-studio", "peergos-mediacenter"):
            staged = self.first_bundle / "upload" / app_name / "assets/js/media-limits.generated.js"
            self.assertTrue(staged.is_file(), f"missing generated runtime asset for {app_name}")
            self.assertEqual(staged.read_bytes(), expected)
        self.assertEqual(generated_asset_snapshot(), self.source_generated_before)

    def test_sha256_inventory_covers_every_staged_file(self):
        self.require_successful_cli()
        inventory = (self.first_bundle / "SHA256SUMS.txt").read_text(encoding="utf-8")
        entries: dict[str, str] = {}
        for line in inventory.splitlines():
            match = re.fullmatch(r"([0-9a-f]{64})  (upload/.+)", line)
            self.assertIsNotNone(match, f"invalid sha256sum line: {line!r}")
            digest, relative = match.groups()
            self.assertNotIn(relative, entries, f"duplicate inventory path: {relative}")
            entries[relative] = digest

        actual = tree_digest(self.first_bundle / "upload")
        expected = {f"upload/{path}": digest for path, digest in actual.items()}
        self.assertEqual(entries, expected)

    def test_second_build_is_byte_for_byte_reproducible(self):
        self.require_successful_cli()
        result = bundle.build_bundle(PROJECT_ROOT, self.second_bundle)
        self.assertIsInstance(result, dict)
        self.assertEqual(tree_digest(self.first_bundle), tree_digest(self.second_bundle))
        self.assertEqual(generated_asset_snapshot(), self.source_generated_before)

    def test_existing_destination_is_rejected_without_overwriting(self):
        self.require_successful_cli()
        destination = self.temp_root / "already-exists"
        destination.mkdir()
        sentinel = destination / "keep-me.txt"
        sentinel.write_text("user data must stay untouched\n", encoding="utf-8")

        result = subprocess.run(
            [sys.executable, str(PACKAGER_PATH), "--output-dir", str(destination)],
            cwd=PROJECT_ROOT,
            text=True,
            capture_output=True,
            check=False,
            timeout=30,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(sentinel.read_text(encoding="utf-8"), "user data must stay untouched\n")
        self.assertEqual({path.name for path in destination.iterdir()}, {"keep-me.txt"})

    def test_cli_help_documents_the_explicit_new_destination(self):
        result = subprocess.run(
            [sys.executable, str(PACKAGER_PATH), "--help"],
            cwd=PROJECT_ROOT,
            text=True,
            capture_output=True,
            check=False,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, msg=result.stderr)
        self.assertIn("--output-dir NEW_DIRECTORY", result.stdout)
        self.assertIn("must not exist", result.stdout)

    def assert_invalid_wiki_fixture(self, mutate, label: str):
        fixture_root = self.temp_root / f"invalid-{label}"
        fixture_root.mkdir()
        app_path = fixture_root / "peergos-wiki"
        shutil.copytree(PROJECT_ROOT / "peergos-wiki", app_path)
        mutate(app_path)
        with self.assertRaises(bundle.BundleError):
            bundle.validate_app("peergos-wiki", app_path)

    def test_manifest_and_required_entrypoint_fail_closed(self):
        self.assert_invalid_wiki_fixture(
            lambda app: (app / "peergos-app.json").write_text("{invalid", encoding="utf-8"),
            "invalid-json",
        )

        def wrong_permission(app: Path):
            path = app / "peergos-app.json"
            manifest = json.loads(path.read_text(encoding="utf-8"))
            manifest["permissions"] = ["READ_CHOSEN_FOLDER"]
            path.write_text(json.dumps(manifest), encoding="utf-8")

        self.assert_invalid_wiki_fixture(wrong_permission, "permission")
        self.assert_invalid_wiki_fixture(lambda app: (app / "assets/index.html").unlink(), "missing-entrypoint")

    def test_external_runtime_dependency_and_missing_local_reference_fail_closed(self):
        self.assert_invalid_wiki_fixture(
            lambda app: (app / "assets/index.html").write_text(
                (app / "assets/index.html").read_text(encoding="utf-8")
                + '\n<script src="https://cdn.example.invalid/library.js"></script>\n',
                encoding="utf-8",
            ),
            "cdn",
        )

        def missing_reference(app: Path):
            path = app / "assets/index.html"
            html = path.read_text(encoding="utf-8")
            self.assertIn('src="js/app.js"', html)
            path.write_text(html.replace('src="js/app.js"', 'src="js/missing.js"'), encoding="utf-8")

        self.assert_invalid_wiki_fixture(missing_reference, "missing-local-file")

    def test_missing_manifest_icon_is_rejected(self):
        fixture_root = self.temp_root / "invalid-missing-icon"
        fixture_root.mkdir()
        app_path = fixture_root / "peergos-wiki"
        shutil.copytree(PROJECT_ROOT / "peergos-wiki", app_path)
        manifest_path = app_path / "peergos-app.json"
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest["icon"] = "assets/missing-icon.svg"
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

        old_spec = bundle.APP_SPECS["peergos-wiki"]
        bundle.APP_SPECS["peergos-wiki"] = (
            old_spec[0],
            old_spec[1],
            (*old_spec[2], "assets/missing-icon.svg"),
        )
        try:
            with self.assertRaises(bundle.BundleError):
                bundle.validate_app("peergos-wiki", app_path)
        finally:
            bundle.APP_SPECS["peergos-wiki"] = old_spec

    def test_existing_relative_manifest_icon_is_accepted(self):
        fixture_root = self.temp_root / "valid-icon"
        fixture_root.mkdir()
        app_path = fixture_root / "peergos-wiki"
        shutil.copytree(PROJECT_ROOT / "peergos-wiki", app_path)
        (app_path / "assets/icon.svg").write_text(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"></svg>\n',
            encoding="utf-8",
        )
        manifest_path = app_path / "peergos-app.json"
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest["icon"] = "assets/icon.svg"
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

        old_spec = bundle.APP_SPECS["peergos-wiki"]
        bundle.APP_SPECS["peergos-wiki"] = (
            old_spec[0],
            old_spec[1],
            (*old_spec[2], "assets/icon.svg"),
        )
        try:
            allowed_files = bundle.validate_app("peergos-wiki", app_path)
        finally:
            bundle.APP_SPECS["peergos-wiki"] = old_spec
        self.assertIn(Path("assets/icon.svg"), allowed_files)


if __name__ == "__main__":
    unittest.main()
