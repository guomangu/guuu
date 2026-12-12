"""Regression tests for keeping Peergos S3 credentials out of argv."""

from __future__ import annotations

import importlib.util
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock


PROJECT_ROOT = Path(__file__).resolve().parents[2]
BUILDER_PATH = PROJECT_ROOT / "tools" / "build_peergos_config.py"


def load_builder():
    if not BUILDER_PATH.is_file():
        raise AssertionError(f"Secure Peergos config builder is missing: {BUILDER_PATH}")
    spec = importlib.util.spec_from_file_location("build_peergos_config", BUILDER_PATH)
    if spec is None or spec.loader is None:
        raise AssertionError(f"Could not load config builder at {BUILDER_PATH}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class PeergosSecureConfigBuilderTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.env_file = self.root / ".env.synthetic"
        self.data_dir = self.root / "peergos-data"
        self.access_sentinel = "ACCESS_SENTINEL_TEST_ONLY"
        self.secret_sentinel = "SECRET_SENTINEL_TEST_ONLY"

    def tearDown(self):
        self.temporary.cleanup()

    def env_text(self, extra="", data_dir=None):
        data_dir_line = f"PEERGOS_DATA_DIR={data_dir}\n" if data_dir is not None else ""
        return (
            "S3_BUCKET=bucket-sentinel-test-only\n"
            "S3_REGION=eu-west-4\n"
            "S3_ENDPOINT=https://s3.invalid.example\n"
            f"S3_ACCESS_KEY={self.access_sentinel}\n"
            f"S3_SECRET_KEY={self.secret_sentinel}\n"
            "PEERGOS_DOMAIN=example.invalid\n"
            "JAVA_TOOL_OPTIONS=-Xmx768m\n"
            + data_dir_line + extra
        )

    def write_env(self, extra="", data_dir=None):
        self.env_file.write_text(self.env_text(extra, data_dir), encoding="utf-8")

    def test_build_writes_only_the_s3_config_keys_to_peergos_data_dir(self):
        builder = load_builder()
        self.write_env(data_dir=self.data_dir)

        config_path = builder.build(env_file=self.env_file)
        self.assertEqual(self.data_dir / "config", config_path)
        content = config_path.read_text(encoding="utf-8")
        expected = {
            "s3.bucket": "bucket-sentinel-test-only",
            "s3.region": "eu-west-4",
            "s3.region.endpoint": "https://s3.invalid.example",
            "s3.accessKey": self.access_sentinel,
            "s3.secretKey": self.secret_sentinel,
        }
        parsed = {}
        for line in content.splitlines():
            if not line.strip():
                continue
            key, separator, value = line.partition("=")
            self.assertTrue(separator, "config lines use key=value")
            parsed[key.strip()] = value.strip()
        self.assertTrue(parsed == expected, "generated config must contain only the synthetic S3 allowlist")
        self.assertFalse("PEERGOS_DOMAIN" in content, "unrelated environment values must not be written")
        self.assertFalse("JAVA_TOOL_OPTIONS" in content, "runtime options must not be written")
        self.assertEqual(0o600, config_path.stat().st_mode & 0o777)

    def test_dotenv_splits_on_first_equals_without_evaluating_shell_syntax(self):
        builder = load_builder()
        self.write_env()
        self.env_file.write_text(
            self.env_text().replace(
                "S3_ACCESS_KEY=ACCESS_SENTINEL_TEST_ONLY",
                "S3_ACCESS_KEY=prefix=literal-value",
            ),
            encoding="utf-8",
        )

        parsed = builder.parse_env(self.env_file)
        self.assertEqual("prefix=literal-value", parsed["S3_ACCESS_KEY"])

    def test_render_is_stable_across_input_mapping_order(self):
        builder = load_builder()
        values = {
            "S3_BUCKET": "bucket-sentinel-test-only",
            "S3_REGION": "eu-west-4",
            "S3_ENDPOINT": "https://s3.invalid.example",
            "S3_ACCESS_KEY": self.access_sentinel,
            "S3_SECRET_KEY": self.secret_sentinel,
        }
        forward = builder.render_config(values)
        reverse = builder.render_config(dict(reversed(list(values.items()))))
        self.assertTrue(forward == reverse, "rendered config must be stable across mapping order")

    def test_cli_uses_peergos_data_dir_and_never_prints_secret_sentinels(self):
        self.write_env(data_dir=self.data_dir)
        result = subprocess.run(
            ["python3", "-B", str(BUILDER_PATH), "--env-file", str(self.env_file)],
            cwd=PROJECT_ROOT,
            check=False,
            capture_output=True,
            text=True,
            timeout=10,
        )
        self.assertEqual(0, result.returncode, "generator CLI should succeed")
        combined = result.stdout + result.stderr
        self.assertFalse(self.access_sentinel in combined, "stdout/stderr must not include the access sentinel")
        self.assertFalse(self.secret_sentinel in combined, "stdout/stderr must not include the secret sentinel")
        self.assertTrue((self.data_dir / "config").is_file())
        self.assertEqual(0o600, (self.data_dir / "config").stat().st_mode & 0o777)

    def test_missing_required_key_fails_without_partial_config(self):
        builder = load_builder()
        self.env_file.write_text(
            "S3_BUCKET=bucket-sentinel-test-only\nS3_REGION=eu-west-4\n",
            encoding="utf-8",
        )
        self.data_dir.mkdir()
        target = self.data_dir / "config"
        target.write_text("previous=stable\n", encoding="utf-8")

        with self.assertRaises(ValueError):
            builder.build(env_file=self.env_file, data_dir=self.data_dir)

        self.assertEqual("previous=stable\n", target.read_text(encoding="utf-8"))
        self.assertEqual([target], list(self.data_dir.iterdir()))

    def test_duplicate_keys_are_rejected_without_printing_values(self):
        builder = load_builder()
        self.write_env("S3_SECRET_KEY=duplicate-secret-sentinel\n")

        with self.assertRaises(ValueError):
            builder.build(env_file=self.env_file, data_dir=self.data_dir)

        self.assertFalse((self.data_dir / "config").exists())

    def test_control_characters_and_invalid_env_syntax_fail_closed(self):
        builder = load_builder()
        invalid_envs = (
            self.env_text().replace("S3_BUCKET=bucket-sentinel-test-only", "S3_BUCKET=bad\x01value"),
            self.env_text(extra="s3.secretKey=injected\n"),
            self.env_text().replace("S3_ACCESS_KEY=ACCESS_SENTINEL_TEST_ONLY", "S3_ACCESS_KEY='unterminated"),
        )
        for case, invalid in enumerate(invalid_envs):
            with self.subTest(case=case):
                self.env_file.write_text(invalid, encoding="utf-8")
                with self.assertRaises(ValueError):
                    builder.build(env_file=self.env_file, data_dir=self.data_dir)
                self.assertFalse((self.data_dir / "config").exists())

    def test_failed_atomic_replace_keeps_previous_file_and_cleans_temporary_output(self):
        builder = load_builder()
        self.write_env()
        self.data_dir.mkdir()
        target = self.data_dir / "config"
        target.write_text("previous=stable\n", encoding="utf-8")

        with mock.patch.object(builder.os, "replace", side_effect=OSError("synthetic replace failure")):
            with self.assertRaises(ValueError):
                builder.build(env_file=self.env_file, data_dir=self.data_dir)

        self.assertEqual("previous=stable\n", target.read_text(encoding="utf-8"))
        self.assertEqual([target], list(self.data_dir.iterdir()))


class PeergosComposeSecureConfigTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        try:
            import yaml
        except ImportError as error:
            raise unittest.SkipTest("PyYAML is required to inspect Compose safely") from error
        cls.compose = yaml.safe_load((PROJECT_ROOT / "docker-compose.yml").read_text(encoding="utf-8"))
        cls.service = cls.compose["services"]["peergos"]

    def test_compose_argv_and_environment_contain_no_s3_credentials(self):
        command = self.service.get("command", [])
        environment = self.service.get("environment", {})
        rendered = repr((command, environment))
        for forbidden in (
            "S3_ACCESS_KEY", "S3_SECRET_KEY", "-s3.accessKey", "-s3.secretKey",
            "${S3_ACCESS_KEY", "${S3_SECRET_KEY",
        ):
            with self.subTest(forbidden=forbidden):
                self.assertNotIn(forbidden, rendered)

    def test_compose_points_config_lookup_at_the_mounted_peergos_data_dir(self):
        environment = self.service.get("environment", {})
        peergos_path = environment.get("PEERGOS_PATH")
        self.assertEqual("/opt/peergos/data", peergos_path)

        volumes = self.service.get("volumes", [])
        normalized = []
        for volume in volumes:
            if isinstance(volume, str):
                source, separator, target = volume.partition(":")
                self.assertTrue(separator)
                normalized.append((source, target))
            else:
                normalized.append((volume.get("source"), volume.get("target")))
        self.assertIn(("${PEERGOS_DATA_DIR:-./peergos-data}", peergos_path), normalized)

    def test_infrastructure_docs_describe_secure_generation_and_quiet_compose_validation(self):
        docs = (PROJECT_ROOT / "INFRASTRUCTURE.md").read_text(encoding="utf-8").lower()
        self.assertIn("build_peergos_config.py", docs)
        self.assertIn("--env-file", docs)
        self.assertIn("--quiet", docs)
        self.assertRegex(docs, r"(argv|arguments|arguments de commande|ligne de commande)")
        self.assertRegex(docs, r"(0600|mode 600|permissions? 600)")


if __name__ == "__main__":
    unittest.main()
