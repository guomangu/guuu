"""Offline regression tests for the pinned native integration and compact bundle."""

import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
FIXTURES = Path(__file__).resolve().parent / "fixtures"
SNAPSHOT = FIXTURES / "peergos_web_ui_d240ea4.zip"
PROVENANCE = FIXTURES / "peergos_web_ui_d240ea4.json"
PATCH = ROOT / "integrations/peergos-web-ui/cycle116.patch"
COMMIT = "d240ea420338713aa8ac6c4c1b2bba08aaf79dd5"
if str(ROOT / "tools") not in sys.path:
    sys.path.insert(0, str(ROOT / "tools"))
import package_peergos_cycle116 as release


class Cycle116Tests(unittest.TestCase):
    def test_release_version_preserves_identity_and_permissions(self):
        with tempfile.TemporaryDirectory() as temporary:
            app = Path(temporary)
            manifest = app / "peergos-app.json"
            original = json.loads((ROOT / "peergos-guuu-suite/peergos-app.json").read_text(encoding="utf-8"))
            # Exercise the historical release against its own source version.
            # The live suite manifest advances independently of Cycle 116.
            original["version"] = "1.0.0-cycle113"
            manifest.write_text(json.dumps(original), encoding="utf-8")
            release.update_manifest_version(app)
            updated = json.loads(manifest.read_text(encoding="utf-8"))
            self.assertEqual("1.0.1", updated.pop("version"))
            original.pop("version")
            self.assertEqual(original, updated)
            before = manifest.read_bytes()
            with self.assertRaises(ValueError):
                release.update_manifest_version(app)
            self.assertEqual(before, manifest.read_bytes())

    def test_pinned_upstream_patch_applies_and_native_bridge_runs(self):
        provenance = json.loads(PROVENANCE.read_text(encoding="utf-8"))
        self.assertEqual(COMMIT, provenance["commit"])
        self.assertEqual(release.WEB_UI_REV, COMMIT)
        self.assertEqual("https://github.com/Peergos/web-ui", provenance["repository"])
        with tempfile.TemporaryDirectory() as temporary, zipfile.ZipFile(SNAPSHOT) as archive:
            root = Path(temporary)
            self.assertEqual(set(provenance["files"]), set(archive.namelist()))
            for name, metadata in provenance["files"].items():
                data = archive.read(name)
                self.assertEqual(metadata["sha256"], hashlib.sha256(data).hexdigest(), name)
                blob = b"blob " + str(len(data)).encode("ascii") + b"\0" + data
                self.assertEqual(metadata["git_blob"], hashlib.sha1(blob).hexdigest(), name)
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(data)
            for args in (("--check",), ()):
                result = subprocess.run(["git", "apply", *args, str(PATCH)], cwd=root,
                                        capture_output=True, text=True, timeout=30)
                self.assertEqual(0, result.returncode, result.stderr)
            result = subprocess.run(
                ["node", str(FIXTURES / "peergos_sandbox_cycle116.cjs"), str(root), str(ROOT)],
                capture_output=True, text=True, timeout=30,
            )
            self.assertEqual(0, result.returncode, result.stdout + result.stderr)

    def make_clip(self, root):
        source = ROOT / "peergos-clip-studio"
        clip = root / "assets/modules/peergos-clip-studio"
        for relative in ("assets/index.html", "assets/js/app.js", "THIRD_PARTY_NOTICES.md"):
            target = clip / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes((source / relative).read_bytes())
        vendor = clip / "assets/vendor/ffmpeg"
        vendor.mkdir(parents=True)
        for name in release.REMOVED:
            (vendor / name).write_bytes(b"synthetic vendor")
        return clip, vendor

    def test_compact_clip_keeps_notices_and_removes_only_suspended_dependencies(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            clip, vendor = self.make_clip(root)
            notice = (clip / "THIRD_PARTY_NOTICES.md").read_text(encoding="utf-8")
            release.compact_clip(root)
            self.assertNotIn(release.SCRIPT, (clip / "assets/index.html").read_text(encoding="utf-8"))
            self.assertTrue(all(not (vendor / name).exists() for name in release.REMOVED))
            self.assertTrue((clip / "THIRD_PARTY_NOTICES.md").read_text(encoding="utf-8").endswith(notice))

    def test_compact_clip_refuses_processing_reactivation_before_any_write(self):
        for change in ("button", "handler", "function", "script", "missing_vendor"):
            with self.subTest(change=change), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                clip, vendor = self.make_clip(root)
                html = clip / "assets/index.html"
                js = clip / "assets/js/app.js"
                if change == "button":
                    html.write_text(html.read_text().replace('type="button" disabled', 'type="button"'), encoding="utf-8")
                elif change == "handler":
                    js.write_text(js.read_text().replace("addEventListener('click', processMedia)", ""), encoding="utf-8")
                elif change == "function":
                    js.write_text(js.read_text().replace(release.SUSPENDED, "async function processMedia() { return true; }"), encoding="utf-8")
                elif change == "script":
                    html.write_text(html.read_text() + release.SCRIPT, encoding="utf-8")
                else:
                    (vendor / release.REMOVED[-1]).unlink()
                before = {p.relative_to(root): p.read_bytes() for p in root.rglob("*") if p.is_file()}
                with self.assertRaises(ValueError):
                    release.compact_clip(root)
                after = {p.relative_to(root): p.read_bytes() for p in root.rglob("*") if p.is_file()}
                self.assertEqual(before, after)
