"""Exercise the release supervisor without touching Podman or production."""

import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


RUNNER = Path(__file__).resolve().parents[1] / "tools" / "run_peergos_release.py"
FAKE = '''#!{python}
import os, sys
from pathlib import Path
a = sys.argv[1:]
with open(os.environ['FAKE_LOG'], 'a') as f: f.write(' '.join(a) + '\\n')
if a[0] == 'inspect':
    print(os.environ.get('OTHER_RUNNING', 'false') if a[-1] == 'other' else 'false')
elif a[0] == 'start': print('candidate')
elif a[0] == 'exec':
    print(os.environ.get('MEMORY', '575668224'))
    print('0')
    print(os.environ.get('CPU', '200000 100000'))
elif a[0] == 'wait': print('0')
else: sys.exit(1)
'''


class ReleaseRunnerTests(unittest.TestCase):
    def run_candidate(self, **overrides):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            podman = root / "podman"
            podman.write_text(FAKE.format(python=sys.executable))
            podman.chmod(0o700)
            log = root / "calls"
            env = dict(os.environ, PATH=directory, FAKE_LOG=str(log), **overrides)
            result = subprocess.run(
                [sys.executable, "-B", str(RUNNER), "candidate", "other"],
                env=env, capture_output=True, text=True, timeout=10,
            )
            return result, log.read_text()

    def test_refuses_concurrent_server(self):
        result, calls = self.run_candidate(OTHER_RUNNING="true")
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("start ", calls)

    def test_checks_memory_before_wait(self):
        result, calls = self.run_candidate(MEMORY="999999999")
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("wait ", calls)

    def test_checks_cpu_before_wait(self):
        result, calls = self.run_candidate(CPU="300000 100000")
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("wait ", calls)

    def test_waits_after_valid_limits(self):
        result, calls = self.run_candidate()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("start candidate", calls)
        self.assertIn("wait candidate", calls)


if __name__ == "__main__":
    unittest.main()
