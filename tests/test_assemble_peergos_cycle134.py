import unittest
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from assemble_peergos_cycle134 import CHANGED, validate_inventories


class Cycle134InventoryTests(unittest.TestCase):
    def test_only_reviewed_assets_may_change(self):
        old = {name: "old" for name in CHANGED} | {"index.html": "same"}
        new = {name: "new" for name in CHANGED} | {"index.html": "same"}
        validate_inventories(old, new)
        for invalid in [new | {"index.html": "other"}, {**new, "extra.js": "new"},
                        {"index.html": "same"}, old]:
            with self.assertRaises(ValueError):
                validate_inventories(old, invalid)
