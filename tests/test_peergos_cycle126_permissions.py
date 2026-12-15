"""Exercise the actual embedded sandbox guard from the cycle 126 patch."""
from pathlib import Path
import subprocess
import unittest


class Cycle126PermissionsTest(unittest.TestCase):
    def test_sandbox_permission_boundaries(self):
        fixture = Path(__file__).parent / "fixtures" / "guuu_cycle126_permissions.cjs"
        result = subprocess.run(
            ["node", "--test", str(fixture)],
            capture_output=True, text=True, timeout=30, check=False,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


if __name__ == "__main__":
    unittest.main()
