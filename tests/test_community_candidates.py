import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

SPEC = importlib.util.spec_from_file_location(
    "audit_community_candidates", Path(__file__).resolve().parents[1] / "tools/audit_community_candidates.py")
audit = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(audit)


class InventoryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.git("init", "-q")
        (self.root / "sample").mkdir()
        (self.root / "sample/peergos-app.json").write_text(json.dumps({
            "displayName": "Sample", "version": "1.0.0", "permissions": []}))
        (self.root / "sample/index.html").write_text('<a href="https://example.org/a">test</a>')
        self.git("add", ".")
        self.git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture")
        self.rev = self.git("rev-parse", "HEAD").strip()

    def tearDown(self):
        self.temp.cleanup()

    def git(self, *args):
        return subprocess.check_output(["git", "-C", str(self.root), *args], text=True)

    def test_inventory_tracks_git_blobs_and_literal_hosts(self):
        result = audit.inventory(self.root, self.rev, {"M00": "sample"})["candidates"]["M00"]
        self.assertEqual(result["literalHttpHosts"], ["example.org"])
        self.assertEqual(len(result["files"]), 2)
        self.assertEqual(result["manifest"]["displayName"], "Sample")
        self.assertEqual(len(result["files"][0]["sha256"]), 64)

    def test_modified_checkout_is_rejected(self):
        (self.root / "sample/index.html").write_text("changed")
        with self.assertRaisesRegex(ValueError, "differs"):
            audit.inventory(self.root, self.rev, {"M00": "sample"})

    def test_symlink_is_rejected(self):
        path = self.root / "sample/index.html"
        path.unlink()
        path.symlink_to("peergos-app.json")
        with self.assertRaisesRegex(ValueError, "unsafe"):
            audit.inventory(self.root, self.rev, {"M00": "sample"})

    def test_short_revision_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "full pinned"):
            audit.inventory(self.root, self.rev[:8], {"M00": "sample"})

    def test_candidate_list_is_complete_and_unique(self):
        self.assertEqual(len(audit.CANDIDATES), 26)
        self.assertEqual(len(set(audit.CANDIDATES.values())), 26)


if __name__ == "__main__":
    unittest.main()
