"""Contract tests for the standalone, stock-Peergos distribution."""
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
import zipfile

from tools import package_standalone_mediacenter as package


class StandaloneMediaCenterPackageTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / "source"
        self.root.mkdir()
        # A minimal source tree isolates packaging tests from unrelated project files.
        for target, source in package.SOURCES.items():
            dest = self.root / source
            dest.parent.mkdir(parents=True, exist_ok=True)
            if target == "peergos-app.json":
                data = (package.ROOT / source).read_bytes()
            elif target == "assets/icon.png":
                data = (package.ROOT / source).read_bytes()
            elif target == "assets/index.html":
                data = b'<!doctype html><html><head><link href="css/app.css" rel="stylesheet"></head><body><script src="js/app.js"></script></body></html>'
            elif target.endswith(".css"):
                data = b'body { color: white; }'
            else:
                data = b"synthetic fixture"
            dest.write_bytes(data)
        guide = package.STANDALONE + "/INSTALL.md"
        (self.root / guide).write_bytes((package.ROOT / guide).read_bytes())

    def test_deterministic_folder_zip_and_checksum(self):
        first = package.build(self.root, Path(self.temp.name) / "first")
        second = package.build(self.root, Path(self.temp.name) / "second")
        self.assertEqual(first["archive"].read_bytes(), second["archive"].read_bytes())
        expected = hashlib.sha256(first["archive"].read_bytes()).hexdigest()
        self.assertEqual(first["checksum"].read_text(), f'{expected}  {first["archive"].name}\n')
        self.assertEqual(first["guide"].read_bytes(), second["guide"].read_bytes())
        with zipfile.ZipFile(first["archive"]) as archive:
            self.assertEqual(archive.namelist(), sorted(package.SOURCES))
            self.assertIsNone(archive.testzip())
            for info in archive.infolist():
                self.assertEqual(info.date_time, (1980, 1, 1, 0, 0, 0))
                self.assertEqual(archive.read(info), (first["folder"] / info.filename).read_bytes())
            manifest = json.loads(archive.read("peergos-app.json"))
        self.assertEqual(set(manifest["permissions"]), package.PERMISSIONS)
        self.assertTrue(all(manifest[k] for k in ("launchable", "folderAction", "libraryFolders")))
        self.assertEqual(manifest["appIcon"], "icon.png")

    def test_real_checkout_builds_without_legacy_extras(self):
        result = package.build(package.ROOT, Path(self.temp.name) / "real")
        with zipfile.ZipFile(result["archive"]) as archive:
            names = set(archive.namelist())
            self.assertEqual(names, set(package.SOURCES))
            self.assertIn("assets/THIRD_PARTY_NOTICES.md", names)
            self.assertNotIn("assets/js/global-nav.js", names)
            self.assertNotIn("assets/js/upload-queue.js", names)
            for name in ("assets/js/peergos-client.js", "assets/js/scanner.js"):
                self.assertEqual(archive.read(name), (package.ROOT / package.SOURCES[name]).read_bytes())

    def test_only_allowlisted_sources_are_copied(self):
        (self.root / "peergos-mediacenter/assets/js/private-secret.js").write_text("never include")
        (self.root / package.STANDALONE / "assets/private.json").write_text("never include")
        result = package.build(self.root, Path(self.temp.name) / "out")
        with zipfile.ZipFile(result["archive"]) as archive:
            self.assertEqual(set(archive.namelist()), set(package.SOURCES))
        self.assertEqual({name for name in package.SOURCES.values() if name.startswith("peergos-mediacenter/")}, {
            "peergos-mediacenter/assets/js/peergos-client.js", "peergos-mediacenter/assets/js/scanner.js",
        })

    def test_existing_output_is_never_overwritten(self):
        out = Path(self.temp.name) / "existing"
        out.mkdir()
        marker = out / "keep"
        marker.write_text("unchanged")
        with self.assertRaises(package.PackageError):
            package.build(self.root, out)
        self.assertEqual(marker.read_text(), "unchanged")

    def test_missing_and_symlinked_sources_are_rejected_before_output(self):
        path = self.root / package.SOURCES["assets/js/app.js"]
        path.unlink()
        out = Path(self.temp.name) / "out"
        with self.assertRaises(package.PackageError):
            package.build(self.root, out)
        self.assertFalse(out.exists())
        path.symlink_to(self.root / package.SOURCES["assets/js/catalog.js"])
        with self.assertRaises(package.PackageError):
            package.build(self.root, out)
        self.assertFalse(out.exists())

    def test_unsafe_manifest_is_rejected(self):
        path = self.root / package.SOURCES["peergos-app.json"]
        original = path.read_text()
        value = json.loads(original)
        value["permissions"].append("EDIT_CHOSEN_FILE")
        path.write_text(json.dumps(value))
        with self.assertRaises(package.PackageError):
            package.build(self.root, Path(self.temp.name) / "out")
        path.write_text(original.replace('"schemaVersion": 1,', '"schemaVersion": 1, "schemaVersion": 1,'))
        with self.assertRaises(package.PackageError):
            package.build(self.root, Path(self.temp.name) / "out")

    def test_untrusted_or_missing_html_references_are_rejected(self):
        path = self.root / package.SOURCES["assets/index.html"]
        for markup in (
            '<script src="https://example.test/a.js"></script>',
            '<script src="//example.test/a.js"></script>',
            '<script src="../private.js"></script>',
            '<script src="%2e%2e/private.js"></script>',
            '<script src="js/missing.js"></script>',
            '<script src="data:text/javascript,alert(1)"></script>',
            '<script src="https://example.test/a.js" src="js/app.js"></script>',
            '<script>alert(1)</script>',
            '<img srcset="https://example.test/image.png 1x">',
            '<button onclick="alert(1)">x</button>',
            '<meta http-equiv="refresh" content="0;url=https://example.test">',
        ):
            with self.subTest(markup=markup):
                path.write_text("<html><body>" + markup + "</body></html>")
                with self.assertRaises(package.PackageError):
                    package.build(self.root, Path(self.temp.name) / "out")
                self.assertFalse((Path(self.temp.name) / "out").exists())

    def test_output_symlink_and_invalid_icon_are_rejected(self):
        target = Path(self.temp.name) / "target"
        target.mkdir()
        link = Path(self.temp.name) / "link"
        link.symlink_to(target, target_is_directory=True)
        with self.assertRaises(package.PackageError):
            package.build(self.root, link / "out")
        (self.root / package.SOURCES["assets/icon.png"]).write_bytes(b"not a PNG")
        with self.assertRaises(package.PackageError):
            package.build(self.root, Path(self.temp.name) / "out")

    def test_css_import_and_external_url_are_rejected(self):
        path = self.root / package.SOURCES["assets/css/app.css"]
        for css in ('@import "https://example.test/a.css";', 'body { background: url(https://example.test/a.png); }'):
            with self.subTest(css=css):
                path.write_text(css)
                with self.assertRaises(package.PackageError):
                    package.build(self.root, Path(self.temp.name) / "out")


if __name__ == "__main__":
    unittest.main()
