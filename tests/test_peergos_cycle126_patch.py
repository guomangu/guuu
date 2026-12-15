"""Apply both reviewed UI patches to the pinned, offline Peergos fixtures."""

import hashlib
from pathlib import Path
import subprocess
import tempfile
import unittest

from tests.test_peergos_native_cycle125 import ROOT, unpack_snapshot


PATCH_DIR = ROOT / "integrations/peergos-web-ui"
PATCH_125 = PATCH_DIR / "cycle125.patch"
PATCH_126 = PATCH_DIR / "cycle126.patch"
PATCH_126_SHA256 = "7c0702b4bf3f9fd714921406af4e81b18933bd0c38d42ecf9e8d77713add7a23"


def files_in(root):
    return {path.relative_to(root).as_posix(): path.read_bytes()
            for path in root.rglob("*") if path.is_file()}


class Cycle126PatchTests(unittest.TestCase):
    def apply(self, root, *args, succeeds=True):
        result = subprocess.run(["git", "apply", *args], cwd=root,
                                capture_output=True, text=True, timeout=30)
        if succeeds:
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        else:
            self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        return result

    def test_patch_is_pinned_and_applies_only_after_cycle125(self):
        self.assertEqual(hashlib.sha256(PATCH_126.read_bytes()).hexdigest(), PATCH_126_SHA256)
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            unpack_snapshot(root, "peergos_web_ui_5fe0c23")
            unpack_snapshot(root, "peergos_web_ui_5fe0c23_cycle125")
            upstream = files_in(root)
            self.apply(root, "--check", str(PATCH_126), succeeds=False)
            self.assertEqual(files_in(root), upstream)
            self.apply(root, "--check", str(PATCH_125))
            self.apply(root, str(PATCH_125))
            cycle125 = files_in(root)
            self.apply(root, "--check", str(PATCH_126))
            self.assertEqual(files_in(root), cycle125)
            self.apply(root, str(PATCH_126))
            cycle126 = files_in(root)
            changed = {name for name in cycle125.keys() | cycle126.keys()
                       if cycle125.get(name) != cycle126.get(name)}
            self.assertEqual(changed, {"src/components/sandbox/AppSandbox.vue",
                                       "src/guuu-suite-assets.js"})
            self.apply(root, "--reverse", "--check", str(PATCH_126))

    def test_patch_rejects_drift_without_mutating_fixture(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            unpack_snapshot(root, "peergos_web_ui_5fe0c23")
            unpack_snapshot(root, "peergos_web_ui_5fe0c23_cycle125")
            self.apply(root, str(PATCH_125))
            sandbox = root / "src/components/sandbox/AppSandbox.vue"
            content = sandbox.read_bytes()
            self.assertIn(b'const guuuSuite = require("../../guuu-suite.js");', content)
            sandbox.write_bytes(content.replace(b'const guuuSuite = require("../../guuu-suite.js");',
                                               b'const guuuSuite = require("../../different.js");'))
            before = files_in(root)
            self.apply(root, "--check", str(PATCH_126), succeeds=False)
            self.assertEqual(files_in(root), before)


if __name__ == "__main__":
    unittest.main()
