"""Offline regression checks for the direct Peergos integration."""
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "tests/fixtures"
PATCH = ROOT / "integrations/peergos-web-ui/cycle125.patch"


def unpack_snapshot(root, stem):
    provenance = json.loads((FIXTURES / (stem + ".json")).read_text(encoding="utf-8"))
    if provenance["commit"] != "5fe0c23267e7d8cc919ff17f31fa4439f1ecd59f":
        raise AssertionError("Unexpected upstream revision")
    with zipfile.ZipFile(FIXTURES / (stem + ".zip")) as archive:
        if set(archive.namelist()) != set(provenance["files"]):
            raise AssertionError("Unexpected archive members")
        for name, metadata in provenance["files"].items():
            data = archive.read(name)
            if hashlib.sha256(data).hexdigest() != metadata["sha256"]:
                raise AssertionError("SHA256 mismatch: " + name)
            blob = b"blob " + str(len(data)).encode("ascii") + b"\0" + data
            if hashlib.sha1(blob).hexdigest() != metadata["git_blob"]:
                raise AssertionError("Git blob mismatch: " + name)
            target = root / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)


class NativeCycle125Tests(unittest.TestCase):
    def run_checked(self, command, cwd=ROOT):
        result = subprocess.run(command, cwd=cwd, capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result.stdout

    def test_upstream_patch_registration_routing_and_guards(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            unpack_snapshot(root, "peergos_web_ui_5fe0c23")
            unpack_snapshot(root, "peergos_web_ui_5fe0c23_cycle125")
            self.run_checked(["git", "apply", "--check", str(PATCH)], root)
            self.run_checked(["git", "apply", str(PATCH)], root)
            output = self.run_checked(["node", str(FIXTURES / "peergos_native_cycle125.cjs"), str(root)])
            self.assertIn("# fail 0", output)
            routes = self.run_checked(["node", str(FIXTURES / "peergos_api_routes_cycle125.cjs"), str(ROOT), str(root)])
            self.assertIn("# fail 0", routes)

    def test_direct_module_navigation_and_guard_behavior(self):
        output = self.run_checked(["node", str(FIXTURES / "guuu_native_cycle125.cjs"), str(ROOT)])
        self.assertIn("# fail 0", output)

    def test_private_data_versioning(self):
        output = self.run_checked(["node", str(FIXTURES / "guuu_private_versions_cycle125.cjs"), str(ROOT)])
        self.assertIn("# fail 0", output)

    def test_bundle_injects_native_assets_once_per_module(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location("suite_packager_125", ROOT / "tools/package_peergos_suite.py")
        packager = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(packager)
        with tempfile.TemporaryDirectory() as temporary:
            output = Path(temporary) / "bundle"
            result = packager.build_bundle(ROOT, output)
            self.assertEqual(result["modules"], ["peergos-mediacenter", "peergos-comic-reader"])
            self.assertEqual(result["module_count"], 2)
            app = output / "upload/peergos-guuu-suite/assets/modules"
            for module in result["modules"]:
                with self.subTest(module=module):
                    html = (app / module / "assets/index.html").read_text(encoding="utf-8")
                    self.assertEqual(html.count('href="css/native-navigation.css"'), 1)
                    self.assertEqual(html.count('src="js/native-navigation.js"'), 1)
                    for asset in ("js/native-navigation.js", "css/native-navigation.css"):
                        self.assertEqual(
                            (app / module / "assets" / asset).read_bytes(),
                            (ROOT / "peergos-guuu-suite/assets" / asset).read_bytes(),
                        )


if __name__ == "__main__":
    unittest.main()
