import unittest
from pathlib import Path
import sys
import tempfile
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import assemble_peergos_cycle134 as assembly
from assemble_peergos_cycle134 import CHANGED, validate_inventories


class Cycle134InventoryTests(unittest.TestCase):
    def test_only_reviewed_assets_may_change(self):
        old = {name: "old" for name in CHANGED} | {"unchanged.js": "same"}
        new = {name: "new" for name in CHANGED} | {"unchanged.js": "same"}
        validate_inventories(old, new)
        for invalid in [new | {"unchanged.js": "other"}, {**new, "extra.js": "new"},
                        {"unchanged.js": "same"}, old]:
            with self.assertRaises(ValueError):
                validate_inventories(old, invalid)

    def test_build_replaces_only_reviewed_assets_reproducibly(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            base, assets = root / "base.jar", root / "assets"
            assets.mkdir()
            old_data = {name: b"old" for name in CHANGED} | {"unchanged.js": b"same"}
            new_data = {name: b"new" for name in CHANGED} | {"unchanged.js": b"same"}
            prefix = assembly.previous.PREFIX
            with zipfile.ZipFile(base, "w", zipfile.ZIP_DEFLATED) as archive:
                archive.writestr("class.bin", b"unchanged")
                for name, data in old_data.items():
                    archive.writestr(prefix + name, data)
            for name, data in new_data.items():
                target = assets / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data)
            inventories = []
            for label, files in (("old", old_data), ("new", new_data)):
                inventory = root / label
                inventory.write_text("".join(
                    f"{assembly.previous.digest(data)}  {name}\n"
                    for name, data in sorted(files.items())))
                inventories.append(inventory)
            with patch.object(assembly, "BASE_SHA", assembly.jar.sha256_file(base)), \
                 patch.object(assembly.cycle132, "INVENTORY", inventories[0]), \
                 patch.object(assembly, "INVENTORY", inventories[1]):
                first, second = root / "first.jar", root / "second.jar"
                self.assertEqual(assembly.build(base, assets, first), assembly.build(base, assets, second))
                sources = {name: assets / name for name in CHANGED}
                with patch.object(assembly, "SOURCES", sources):
                    direct = root / "direct.jar"
                    self.assertEqual(assembly.build(base, None, direct), assembly.jar.sha256_file(first))
                with zipfile.ZipFile(first) as archive:
                    self.assertEqual(archive.read("class.bin"), b"unchanged")
                    for name, data in new_data.items():
                        self.assertEqual(archive.read(prefix + name), data)
                with self.assertRaises(ValueError):
                    assembly.build(base, assets, first)
                (assets / "unchanged.js").write_bytes(b"tampered")
                with self.assertRaises(ValueError):
                    assembly.build(base, assets, root / "invalid.jar")
