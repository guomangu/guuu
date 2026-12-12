"""Isolated tests for publishing the explicit browser media limit allowlist."""

from __future__ import annotations

import importlib.util
import tempfile
import unittest
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parents[2]
BUILDER_PATH = PROJECT_ROOT / "tools" / "build_public_media_config.py"
ENV_EXAMPLE = PROJECT_ROOT / ".env.example"


def load_builder():
    spec = importlib.util.spec_from_file_location("build_public_media_config", BUILDER_PATH)
    if spec is None or spec.loader is None:
        raise AssertionError(f"Could not load media config builder at {BUILDER_PATH}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class PublicMediaConfigBuilderTests(unittest.TestCase):
    def test_env_example_generates_deterministic_numeric_allowlist_in_temporary_outputs(self):
        builder = load_builder()
        self.assertTrue(ENV_EXAMPLE.is_file())
        values = builder.load_public_limits(env_path=ENV_EXAMPLE)
        self.assertEqual(set(builder.PUBLIC_LIMITS), set(values))
        self.assertTrue(all(type(value) is int for value in values.values()))
        self.assertLessEqual(values["MEDIA_UPLOAD_CHUNK_BYTES"], 1024 * 1024)
        self.assertEqual(30, values["MEDIA_UPLOAD_DUTY_CYCLE_PERCENT"])

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            first = root / "first" / "media-limits.generated.js"
            second = root / "second" / "media-limits.generated.js"
            outputs = (first, second)

            self.assertEqual(outputs, builder.build(env_path=ENV_EXAMPLE, outputs=outputs))
            generated = first.read_text(encoding="utf-8")
            self.assertEqual(generated, second.read_text(encoding="utf-8"))
            self.assertEqual(builder.render_javascript(values), generated)

            builder.build(env_path=ENV_EXAMPLE, outputs=outputs)
            self.assertEqual(generated, first.read_text(encoding="utf-8"))
            self.assertEqual(generated, second.read_text(encoding="utf-8"))
            self.assertTrue(all(root in output.parents for output in outputs))

    def test_browser_upload_limits_reject_invalid_duty_and_oversized_source_chunks(self):
        builder = load_builder()
        example = ENV_EXAMPLE.read_text(encoding="utf-8")
        cases = (
            ("MEDIA_UPLOAD_CHUNK_BYTES", str(5 * 1024 * 1024 + 1)),
            ("MEDIA_UPLOAD_DUTY_CYCLE_PERCENT", "51"),
            ("MEDIA_UPLOAD_DUTY_CYCLE_PERCENT", "75"),
            ("MEDIA_UPLOAD_DUTY_CYCLE_PERCENT", "0"),
        )
        for key, invalid_value in cases:
            with self.subTest(key=key, invalid_value=invalid_value), tempfile.TemporaryDirectory() as temporary:
                lines = example.splitlines()
                replaced = 0
                for index, line in enumerate(lines):
                    if line.startswith(key + "="):
                        lines[index] = key + "=" + invalid_value
                        replaced += 1
                self.assertEqual(1, replaced, f".env.example must contain exactly one {key}")
                synthetic_env = Path(temporary) / ".env.synthetic"
                synthetic_env.write_text("\n".join(lines) + "\n", encoding="utf-8")
                with self.assertRaises(builder.ConfigError):
                    builder.load_public_limits(env_path=synthetic_env)

    def test_legacy_duty_above_public_target_is_clamped_in_generated_config(self):
        builder = load_builder()
        lines = ENV_EXAMPLE.read_text(encoding="utf-8").splitlines()
        replaced = 0
        for index, line in enumerate(lines):
            if line.startswith("MEDIA_UPLOAD_DUTY_CYCLE_PERCENT="):
                lines[index] = "MEDIA_UPLOAD_DUTY_CYCLE_PERCENT=31"
                replaced += 1
        self.assertEqual(1, replaced, ".env.example must contain exactly one duty cycle setting")

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            synthetic_env = root / ".env.synthetic"
            synthetic_env.write_text("\n".join(lines) + "\n", encoding="utf-8")
            output = root / "media-limits.generated.js"
            builder.build(env_path=synthetic_env, outputs=(output,))
            values = builder.load_public_limits(env_path=synthetic_env)
            generated = output.read_text(encoding="utf-8")

        self.assertEqual(30, values["MEDIA_UPLOAD_DUTY_CYCLE_PERCENT"])
        self.assertIn("uploadDutyCyclePercent: 30", generated)

    def test_legacy_config_defaults_duty_and_clamps_published_chunk(self):
        builder = load_builder()
        lines = [
            line for line in ENV_EXAMPLE.read_text(encoding="utf-8").splitlines()
            if not line.startswith("MEDIA_UPLOAD_DUTY_CYCLE_PERCENT=")
        ]
        replaced = 0
        for index, line in enumerate(lines):
            if line.startswith("MEDIA_UPLOAD_CHUNK_BYTES="):
                lines[index] = "MEDIA_UPLOAD_CHUNK_BYTES=" + str(5 * 1024 * 1024)
                replaced += 1
        self.assertEqual(1, replaced, ".env.example must contain exactly one upload chunk setting")

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            env_file = root / ".env.legacy"
            env_file.write_text("\n".join(lines) + "\n", encoding="utf-8")
            output = root / "media-limits.generated.js"
            builder.build(env_path=env_file, outputs=(output,))
            values = builder.load_public_limits(env_path=env_file)
            generated = output.read_text(encoding="utf-8")

        self.assertEqual(30, values["MEDIA_UPLOAD_DUTY_CYCLE_PERCENT"])
        self.assertEqual(1024 * 1024, values["MEDIA_UPLOAD_CHUNK_BYTES"])
        self.assertIn("uploadDutyCyclePercent: 30", generated)
        self.assertIn("uploadChunkBytes: 1048576", generated)

    def test_unallowlisted_secret_sentinel_is_never_interpolated(self):
        builder = load_builder()
        sentinel = "PRIVATE_SENTINEL_DO_NOT_PACKAGE"

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            env_file = root / ".env.synthetic"
            env_file.write_text(
                ENV_EXAMPLE.read_text(encoding="utf-8")
                + f"\nUNRELATED_API_KEY={sentinel}\n",
                encoding="utf-8",
            )
            outputs = (
                root / "one" / "media-limits.generated.js",
                root / "two" / "media-limits.generated.js",
            )

            builder.build(env_path=env_file, outputs=outputs)
            for output in outputs:
                content = output.read_text(encoding="utf-8")
                self.assertNotIn(sentinel, content)
                self.assertNotIn("UNRELATED_API_KEY", content)
                self.assertEqual(builder.render_javascript(builder.load_public_limits(env_path=ENV_EXAMPLE)), content)


if __name__ == "__main__":
    unittest.main()
