"""Hermetic checks for the synthetic stock Peergos recipe media."""
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import wave

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location(
    "stock_fixtures", ROOT / "standalone/peergos-mediacenter/tests/stock-fixtures.py"
)
fixtures = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(fixtures)


class StockMediaFixturesTests(unittest.TestCase):
    def test_audio_and_legacy_are_deterministic_and_checksummed(self):
        with tempfile.TemporaryDirectory() as root:
            first, second = Path(root) / "first", Path(root) / "second"
            sums_a, encoder_a = fixtures.generate(first, video=False)
            sums_b, encoder_b = fixtures.generate(second, video=False)
            self.assertIsNone(encoder_a)
            self.assertIsNone(encoder_b)
            self.assertEqual(sums_a, sums_b)
            for line in sums_a.splitlines():
                digest, relative = line.split("  ", 1)
                self.assertEqual(hashlib.sha256((first / relative).read_bytes()).hexdigest(), digest)
                self.assertEqual((first / relative).read_bytes(), (second / relative).read_bytes())
            waves = sorted(first.rglob("*.wav"))
            self.assertEqual(len(waves), 2)
            for path in waves:
                with wave.open(str(path), "rb") as audio:
                    self.assertEqual(audio.getnchannels(), 1)
                    self.assertEqual(audio.getframerate(), 22050)
                    self.assertEqual(audio.getnframes(), 44100)
                self.assertIn(b"LIST", path.read_bytes())
            legacy = json.loads((first / "legacy-catalog.json").read_text())
            self.assertNotIn("schemaVersion", legacy)
            self.assertEqual(len(legacy["items"]), 2)
            self.assertIn(legacy["favorites"][0], legacy["lastOpened"])
            self.assertTrue(all(item["grantId"] in legacy["grantIds"] for item in legacy["items"]))

    def test_existing_directory_and_its_contents_are_preserved(self):
        with tempfile.TemporaryDirectory() as root:
            target = Path(root) / "existing"
            target.mkdir()
            sentinel = target / "keep.txt"
            sentinel.write_text("keep", encoding="utf-8")
            with self.assertRaises(FileExistsError):
                fixtures.generate(target, video=False)
            self.assertEqual(sentinel.read_text(encoding="utf-8"), "keep")

    def test_failed_generation_removes_only_new_directory(self):
        with tempfile.TemporaryDirectory() as root:
            target = Path(root) / "new"
            sentinel = Path(root) / "keep.txt"
            sentinel.write_text("keep", encoding="utf-8")
            with patch.object(fixtures, "write_wav", side_effect=OSError("synthetic failure")):
                with self.assertRaises(OSError):
                    fixtures.generate(target, video=False)
            self.assertFalse(target.exists())
            self.assertEqual(sentinel.read_text(encoding="utf-8"), "keep")


if __name__ == "__main__":
    unittest.main()
