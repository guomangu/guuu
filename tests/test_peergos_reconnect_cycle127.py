"""Run the reconnect regressions against the pinned, patched upstream sources."""

import hashlib
import os
from pathlib import Path
import subprocess
import unittest


ROOT = Path(__file__).resolve().parents[1]
PATCH = ROOT / "integrations/peergos-web-ui/cycle127.patch"
PATCH_SHA256 = "e8f386fdb17111e4285e11c2a6d5de93b1803436adc284199eb2f759ffab08c4"
FIXTURES = tuple(
    ROOT / f"tests/fixtures/guuu_cycle127_{name}.cjs"
    for name in ("coalescence", "timeout", "isolation")
)


class Cycle127ReconnectTests(unittest.TestCase):
    def test_patch_is_pinned(self):
        self.assertEqual(hashlib.sha256(PATCH.read_bytes()).hexdigest(), PATCH_SHA256)

    def test_reconnect_regressions(self):
        # Node may silently skip a missing file when other test files exist.
        for fixture in FIXTURES:
            self.assertTrue(fixture.is_file(), f"Missing test fixture: {fixture}")
        env = os.environ.copy()
        env["GUUU_CYCLE127_PATCH"] = str(PATCH)
        result = subprocess.run(
            ["node", "--test", "--test-reporter=tap", *(str(path) for path in FIXTURES)],
            cwd=ROOT, env=env, capture_output=True, text=True, timeout=60, check=False,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("# fail 0", result.stdout)
        self.assertRegex(result.stdout, r"(?m)^# tests [1-9][0-9]*$")


if __name__ == "__main__":
    unittest.main()
