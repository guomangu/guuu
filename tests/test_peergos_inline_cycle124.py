"""Offline regression tests for the pinned Peergos 1.46 inline integration."""
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / 'tests/fixtures'
SNAPSHOT = FIXTURES / 'peergos_web_ui_5fe0c23.zip'
PROVENANCE = FIXTURES / 'peergos_web_ui_5fe0c23.json'
PATCH = ROOT / 'integrations/peergos-web-ui/cycle124.patch'


class InlineCycle124Tests(unittest.TestCase):
    def test_upstream_patch_and_inline_navigation(self):
        provenance = json.loads(PROVENANCE.read_text(encoding='utf-8'))
        self.assertEqual('5fe0c23267e7d8cc919ff17f31fa4439f1ecd59f', provenance['commit'])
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
            for source, target in (('src/components/sandbox/AppSandbox.vue', '.original-sandbox.vue'),
                                   ('src/views/Launcher.vue', '.original-launcher.vue'),
                                   ('src/mixins/router/index.js', '.original-router.cjs')):
                (root / target).write_bytes((root / source).read_bytes())
            for flags in (('--check',), ()):
                result = subprocess.run(['git', 'apply', *flags, str(PATCH)], cwd=root,
                                        capture_output=True, text=True, timeout=30)
                self.assertEqual(0, result.returncode, result.stdout + result.stderr)
            for fixture in ('peergos_inline_cycle124.cjs', 'peergos_launcher_cycle119.cjs',
                            'peergos_sandbox_permissions_cycle119.cjs', 'peergos_file_associations_cycle119.cjs'):
                result = subprocess.run(['node', str(FIXTURES / fixture), str(root)],
                                        capture_output=True, text=True, timeout=30)
                self.assertEqual(0, result.returncode, result.stdout + result.stderr)
                self.assertIn('# fail 0', result.stdout)

    def test_shell_guard_and_message_boundaries(self):
        result = subprocess.run(['node', str(FIXTURES / 'guuu_inline_shell_cycle124.cjs'), str(ROOT)],
                                capture_output=True, text=True, timeout=30)
        self.assertEqual(0, result.returncode, result.stdout + result.stderr)
        self.assertIn('# fail 0', result.stdout)


if __name__ == '__main__':
    unittest.main()
