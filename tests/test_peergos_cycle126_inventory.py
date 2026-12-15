"""Verify the reviewed native asset inventory against the reproducible suite bundle."""

import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
INVENTORY = ROOT / "integrations/peergos-web-ui/cycle126-assets.sha256"
PATCH = ROOT / "integrations/peergos-web-ui/cycle126.patch"
MODULES = {
    "peergos-calendar-view",
    "peergos-clip-studio",
    "peergos-comic-reader",
    "peergos-kanban",
    "peergos-mediacenter",
    "peergos-pdf-studio",
    "peergos-podcaster",
    "peergos-wiki",
}
ROW = re.compile(r"([0-9a-f]{64})  ([A-Za-z0-9][A-Za-z0-9._/-]*)")


def read_inventory(path):
    """Read strict, unique, relative POSIX names and their SHA-256 digests."""
    result = {}
    for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        match = ROW.fullmatch(line)
        if not match:
            raise ValueError(f"Invalid inventory row {number}")
        digest, name = match.groups()
        parts = name.split("/")
        if (PurePosixPath(name).is_absolute() or any(
                part in ("", ".", "..") or part.startswith(".") for part in parts)
                or name in result):
            raise ValueError(f"Unsafe or duplicate inventory name: {name}")
        result[name] = digest
    if not result:
        raise ValueError("Empty inventory")
    return result


def file_digest(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


class Cycle126InventoryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix="guuu-inventory-126-")
        cls.addClassCleanup(cls.temp.cleanup)
        cls.bundle = Path(cls.temp.name) / "bundle"
        subprocess.run(
            [sys.executable, "-B", str(ROOT / "tools/package_peergos_suite.py"),
             "--output-dir", str(cls.bundle)],
            cwd=ROOT, check=True, capture_output=True, text=True, timeout=120,
        )
        cls.assets = cls.bundle / "upload/peergos-guuu-suite/assets"
        cls.inventory = read_inventory(INVENTORY)

    def test_inventory_matches_packaged_assets_byte_for_byte(self):
        actual = {}
        for path in self.assets.rglob("*"):
            with self.subTest(path=path.relative_to(self.assets).as_posix()):
                self.assertFalse(path.is_symlink())
            if path.is_file():
                actual[path.relative_to(self.assets).as_posix()] = file_digest(path)
        self.assertEqual(self.inventory, actual)

    def test_every_module_and_suite_entry_is_present(self):
        names = set(self.inventory)
        self.assertTrue({"index.html", "css/app.css", "css/native-navigation.css",
                         "js/app.js", "js/modules.js", "js/native-navigation.js"} <= names)
        modules = {name.split("/")[1] for name in names if name.startswith("modules/")}
        self.assertEqual(MODULES, modules)
        for module in MODULES:
            with self.subTest(module=module):
                prefix = f"modules/{module}/assets/"
                self.assertTrue({prefix + suffix for suffix in (
                    "index.html", "css/app.css", "css/native-navigation.css",
                    "js/app.js", "js/native-navigation.js",
                )} <= names)

    def test_patch_allowlist_matches_inventory_exactly(self):
        patch = PATCH.read_text(encoding="utf-8")
        marker = "--- /dev/null\n+++ b/src/guuu-suite-assets.js"
        self.assertEqual(patch.count(marker), 1)
        section = patch.split(marker, 1)[1].split("\n--- ", 1)[0]
        self.assertEqual(section.count("const paths = new Set(["), 1)
        entries = section.split("const paths = new Set([", 1)[1].split("]);", 1)[0]
        names = []
        for line in entries.splitlines():
            if not line.strip() or line.strip() == "+":
                continue
            self.assertTrue(line.startswith("+"), line)
            value = json.loads(line[1:].strip().removesuffix(","))
            self.assertIsInstance(value, str)
            self.assertTrue(value.startswith("/"), value)
            names.append(value[1:])
        self.assertEqual(len(names), len(set(names)), "Duplicate JS allowlist entries")
        self.assertEqual(set(names), set(self.inventory))

    def test_bundle_checksums_cover_all_installed_app_files(self):
        sums = read_inventory(self.bundle / "SHA256SUMS.txt")
        app_dir = self.bundle / "upload/peergos-guuu-suite"
        actual = {
            path.relative_to(self.bundle).as_posix(): file_digest(path)
            for path in app_dir.rglob("*") if path.is_file()
        }
        self.assertEqual(sums, actual)
        prefix = "upload/peergos-guuu-suite/assets/"
        asset_sums = {name.removeprefix(prefix): digest for name, digest in sums.items()
                      if name.startswith(prefix)}
        self.assertEqual(self.inventory, asset_sums)


if __name__ == "__main__":
    unittest.main()
