"""Verify the pinned cycle 126 release and the current reproducible suite bundle."""

import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import tarfile
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
INVENTORY = ROOT / "integrations/peergos-web-ui/cycle126-assets.sha256"
PATCH = ROOT / "integrations/peergos-web-ui/cycle126.patch"
# The inventory describes this release, whose assets can legitimately differ
# from the current product. Keep the historical source pinned independently.
RELEASE_COMMIT = "2a066c9a479438864034093205d9ef7ac2de8991"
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
        cls.temp_root = Path(cls.temp.name)
        cls.inventory = read_inventory(INVENTORY)
        cls.bundle = cls.temp_root / "current-bundle"
        cls.build_bundle(ROOT, cls.bundle)
        cls.historical_assets = None
        cls.historical_bundle = None
        # Exported source archives and shallow clones may lack the release
        # object. The current bundle and pinned inventory/patch checks still run.
        if not shutil.which("git"):
            return
        top = subprocess.run(
            ["git", "-C", str(ROOT), "rev-parse", "--show-toplevel"],
            capture_output=True, text=True, timeout=15,
        )
        if top.returncode or Path(top.stdout.strip()).resolve() != ROOT:
            return
        commit = subprocess.run(
            ["git", "-C", str(ROOT), "cat-file", "-e", RELEASE_COMMIT + "^{commit}"],
            capture_output=True, timeout=15,
        )
        if commit.returncode:
            return

        archive = cls.temp_root / "release.tar"
        with archive.open("wb") as stream:
            subprocess.run(
                ["git", "-C", str(ROOT), "archive", "--format=tar", RELEASE_COMMIT],
                stdout=stream, stderr=subprocess.PIPE, check=True, timeout=120,
            )
        release = cls.temp_root / "release"
        release.mkdir()
        with tarfile.open(archive) as source:
            source.extractall(release, filter="data")
        cls.historical_bundle = cls.temp_root / "historical-bundle"
        cls.build_bundle(release, cls.historical_bundle)
        cls.historical_assets = cls.historical_bundle / "upload/peergos-guuu-suite/assets"

    @staticmethod
    def build_bundle(source, destination):
        subprocess.run(
            [sys.executable, "-B", str(source / "tools/package_peergos_suite.py"),
             "--output-dir", str(destination)],
            cwd=source, check=True, capture_output=True, text=True, timeout=120,
        )

    def test_inventory_matches_packaged_assets_byte_for_byte(self):
        if self.historical_assets is None:
            self.skipTest("Git release object unavailable; fetch full history to verify cycle 126 assets")
        actual = {}
        for path in self.historical_assets.rglob("*"):
            with self.subTest(path=path.relative_to(self.historical_assets).as_posix()):
                self.assertFalse(path.is_symlink())
            if path.is_file():
                actual[path.relative_to(self.historical_assets).as_posix()] = file_digest(path)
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

    def test_bundle_checksums_cover_all_current_installed_app_files(self):
        sums = read_inventory(self.bundle / "SHA256SUMS.txt")
        app_dir = self.bundle / "upload/peergos-guuu-suite"
        actual = {}
        for path in app_dir.rglob("*"):
            self.assertFalse(path.is_symlink())
            if path.is_file():
                actual[path.relative_to(self.bundle).as_posix()] = file_digest(path)
        self.assertEqual(sums, actual)
        self.assertTrue(any(name.startswith("upload/peergos-guuu-suite/assets/") for name in sums))

    def test_historical_bundle_checksums_match_pinned_inventory(self):
        if self.historical_bundle is None:
            self.skipTest("Git release object unavailable; fetch full history to verify cycle 126 bundle")
        sums = read_inventory(self.historical_bundle / "SHA256SUMS.txt")
        prefix = "upload/peergos-guuu-suite/assets/"
        asset_sums = {name.removeprefix(prefix): digest for name, digest in sums.items()
                      if name.startswith(prefix)}
        self.assertEqual(self.inventory, asset_sums)


if __name__ == "__main__":
    unittest.main()
