"""Small, synthetic archives exercise the cycle 132 rewrite without starting Java."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import assemble_peergos_cycle132 as assembly


def inventory_text(inventory):
    return "".join(f"{sha}  {name}\n" for name, sha in sorted(inventory.items()))


class Cycle132Tests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.base = self.root / "base.jar"
        self.assets = self.root / "assets"
        self.assets.mkdir()
        self.old = {"index.html": b"old shell", "js/modules.js": b"old modules"}
        for module in assembly.KEPT + assembly.RETIRED:
            self.old[f"modules/{module}/assets/index.html"] = module.encode()
        for module in ("peergos-calendar-view", "peergos-comic-reader"):
            self.old[f"modules/{module}/THIRD_PARTY_NOTICES.md"] = b"license"
        for source in assembly.cast.PUBLIC.values():
            self.old[source] = b"old asset"
        receiver = assembly.cast.PUBLIC["guuu-cast/index.html"]
        self.old[receiver] = (b'<link href="css/app.css"><script src="js/cast-session.js">'
                              b'</script><script src="js/cast-receiver.js"></script>')
        self.new = {name: data for name, data in self.old.items()
                    if not any(name.startswith(f"modules/{module}/") for module in assembly.RETIRED)}
        self.new["js/modules.js"] = b"new modules"
        self.new["js/new.js"] = b"new asset"
        self.new["modules/peergos-mediacenter/assets/js/cast-session.js"] = b"new session"
        self.old_hashes = {name: assembly.previous.digest(data) for name, data in self.old.items()}
        self.new_hashes = {name: assembly.previous.digest(data) for name, data in self.new.items()}
        for name, data in self.new.items():
            dest = self.assets / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(data)
        self.old_inventory = self.root / "old.sha256"
        self.new_inventory = self.root / "new.sha256"
        self.old_inventory.write_text(inventory_text(self.old_hashes))
        self.new_inventory.write_text(inventory_text(self.new_hashes))
        paths = "\n" + ",\n".join("  " + json.dumps("/" + n) for n in sorted(self.old)) + "\n"
        self.loader = (assembly.module_block(assembly.MODULE_ROWS) + "\n" + assembly.PATHS_START +
                       paths + assembly.PATHS_END + "html: 'text/html'});\n").encode()
        with zipfile.ZipFile(self.base, "w", zipfile.ZIP_DEFLATED) as archive:
            archive.writestr(assembly.LOADER, self.loader)
            for name, prefix in (("webroot/index.html", "js/peergos.js"),
                                 ("webroot/secret.html", "/js/peergos.js")):
                archive.writestr(name, assembly.previous.sri_tag(prefix, self.loader))
            for name, data in self.old.items():
                archive.writestr(assembly.previous.PREFIX + name, data)
            for name in assembly.RETIRED_NOTICES | {assembly.NOTICE_PREFIX + "comic-reader.md"}:
                archive.writestr(name, b"notice")
            for name in assembly.cast.PUBLIC:
                archive.writestr("webroot/" + name, b"old public")
            archive.writestr("webroot/apps/sandbox/guuu-sw-sandbox.js", b"unchanged policy")
            archive.writestr("peergos/server/net/StaticHandler.class", b"unchanged class")
        self.patches = [
            patch.object(assembly.cast, "INVENTORY", self.old_inventory),
            patch.object(assembly, "INVENTORY", self.new_inventory),
            patch.object(assembly, "BASE_SHA", assembly.jar.sha256_file(self.base)),
            patch.object(assembly, "LOADER_SHA", assembly.previous.digest(self.loader)),
        ]
        for item in self.patches:
            item.start()
            self.addCleanup(item.stop)

    def test_build_retires_only_public_resources_and_updates_sri(self):
        out = self.root / "candidate.jar"
        sha = assembly.build(self.base, self.assets, out)
        self.assertEqual(sha, assembly.jar.sha256_file(out))
        second = self.root / "second.jar"
        assembly.build(self.base, self.assets, second)
        self.assertEqual(out.read_bytes(), second.read_bytes())
        with zipfile.ZipFile(out) as archive:
            self.assertIsNone(archive.testzip())
            loader = archive.read(assembly.LOADER)
            for module in assembly.RETIRED:
                self.assertNotIn(f"id: '{module}'".encode(), loader)
                self.assertFalse(any(n.startswith(assembly.previous.PREFIX + f"modules/{module}/")
                                     for n in archive.namelist()))
            for module in assembly.KEPT:
                self.assertIn(f"id: '{module}'".encode(), loader)
            self.assertEqual(assembly.previous.sri_tag("js/peergos.js", loader).encode(),
                             archive.read("webroot/index.html"))
            self.assertEqual(b"unchanged policy", archive.read("webroot/apps/sandbox/guuu-sw-sandbox.js"))
            self.assertEqual(b"unchanged class", archive.read("peergos/server/net/StaticHandler.class"))
            self.assertEqual(b"new session", archive.read("webroot/guuu-cast/js/cast-session.js"))
            self.assertIn(b'integrity="sha256-', archive.read("webroot/guuu-cast/index.html"))
            self.assertEqual(b"notice", archive.read(assembly.NOTICE_PREFIX + "comic-reader.md"))
            self.assertNotIn(assembly.previous.PREFIX + "modules/peergos-calendar-view/THIRD_PARTY_NOTICES.md",
                             archive.namelist())
            self.assertEqual(b"license", archive.read(
                assembly.previous.PREFIX + "modules/peergos-comic-reader/THIRD_PARTY_NOTICES.md"))

    def test_existing_output_and_invalid_base_are_rejected(self):
        out = self.root / "existing.jar"
        out.write_bytes(b"keep")
        with self.assertRaises(ValueError):
            assembly.build(self.base, self.assets, out)
        self.assertEqual(b"keep", out.read_bytes())
        with patch.object(assembly, "BASE_SHA", "0" * 64), self.assertRaises(ValueError):
            assembly.build(self.base, self.assets, self.root / "other.jar")

    def test_unreviewed_assets_and_unexpected_removals_are_rejected(self):
        (self.assets / "extra.js").write_bytes(b"unreviewed")
        with self.assertRaises(ValueError):
            assembly.build(self.base, self.assets, self.root / "candidate.jar")
        del self.new_hashes["js/modules.js"]
        with self.assertRaises(ValueError):
            assembly.validate_inventory(self.old_hashes, self.new_hashes)

    def test_rejects_modified_loader_or_duplicate_markers(self):
        with self.assertRaises(ValueError):
            assembly.update_loader(self.loader + self.loader, self.old_hashes, self.new_hashes)
        with patch.object(assembly, "LOADER_SHA", "0" * 64):
            with self.assertRaises(ValueError):
                assembly.build(self.base, self.assets, self.root / "candidate.jar")

    def test_rejects_unexpected_module_and_symlink(self):
        self.new_hashes["modules/unknown/assets/index.html"] = "0" * 64
        with self.assertRaises(ValueError):
            assembly.validate_inventory(self.old_hashes, self.new_hashes)
        (self.assets / "link").symlink_to(self.old_inventory)
        with self.assertRaises(ValueError):
            assembly.previous.verified_assets(self.assets, self.new_hashes)


if __name__ == "__main__":
    unittest.main()
