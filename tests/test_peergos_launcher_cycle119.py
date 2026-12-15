"""Exercise the patched upstream Launcher without network or a Peergos service."""

import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / 'tests/fixtures'
SNAPSHOT = FIXTURES / 'peergos_web_ui_d240ea4.zip'
PROVENANCE = FIXTURES / 'peergos_web_ui_d240ea4.json'
PATCH = ROOT / 'integrations/peergos-web-ui/cycle119.patch'


class LauncherCycle119Tests(unittest.TestCase):
    def test_pinned_launcher_and_other_actions(self):
        provenance = json.loads(PROVENANCE.read_text(encoding='utf-8'))
        self.assertEqual('d240ea420338713aa8ac6c4c1b2bba08aaf79dd5', provenance['commit'])
        with tempfile.TemporaryDirectory() as temporary, zipfile.ZipFile(SNAPSHOT) as archive:
            root = Path(temporary)
            self.assertEqual(set(provenance['files']), set(archive.namelist()))
            for name, metadata in provenance['files'].items():
                data = archive.read(name)
                self.assertEqual(metadata['sha256'], hashlib.sha256(data).hexdigest(), name)
                blob = b'blob ' + str(len(data)).encode('ascii') + b'\0' + data
                self.assertEqual(metadata['git_blob'], hashlib.sha1(blob).hexdigest(), name)
                target = root / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data)
            (root / '.original-launcher.vue').write_bytes((root / 'src/views/Launcher.vue').read_bytes())
            (root / '.original-router.cjs').write_bytes((root / 'src/mixins/router/index.js').read_bytes())
            for flags in (('--check',), ()):
                result = subprocess.run(['git', 'apply', *flags, str(PATCH)], cwd=root,
                                        capture_output=True, text=True, timeout=30)
                self.assertEqual(0, result.returncode, result.stdout + result.stderr)
            for fixture in ('peergos_launcher_cycle119.cjs', 'peergos_sandbox_permissions_cycle119.cjs',
                            'peergos_file_associations_cycle119.cjs'):
                result = subprocess.run(['node', str(FIXTURES / fixture), str(root)],
                                        capture_output=True, text=True, timeout=30)
                self.assertEqual(0, result.returncode, result.stdout + result.stderr)
                self.assertIn('# fail 0', result.stdout)


if __name__ == '__main__':
    unittest.main()
