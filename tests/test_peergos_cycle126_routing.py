"""Execute the shipped asset resolver from the cycle 126 patch without a build cache."""
from pathlib import Path
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[1]
PATCH = ROOT / "integrations/peergos-web-ui/cycle126.patch"
FIXTURE = ROOT / "tests/fixtures/guuu_cycle126_routing.cjs"


class Cycle126RoutingTests(unittest.TestCase):
    def test_asset_resolver(self):
        result = subprocess.run(
            ["node", str(FIXTURE), str(PATCH)],
            cwd=ROOT, capture_output=True, text=True, timeout=30, check=False,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("# fail 0", result.stdout)
        self.assertIn("# pass 4", result.stdout)


if __name__ == "__main__":
    unittest.main()
