"""Configuration security and precedence tests using synthetic dotenv files."""

from __future__ import annotations

import importlib.util
import re
import sys
import tempfile
import unittest
from pathlib import Path
from types import ModuleType


PROJECT_ROOT = Path(__file__).resolve().parents[2]
TOOLS_DIR = PROJECT_ROOT / "tools"
CONFIG_PATH = TOOLS_DIR / "preview_config.py"


def load_config_module() -> ModuleType:
    if str(TOOLS_DIR) not in sys.path:
        sys.path.insert(0, str(TOOLS_DIR))
    spec = importlib.util.spec_from_file_location("guuu_preview_config", CONFIG_PATH)
    if spec is None or spec.loader is None:
        raise AssertionError(f"cannot load preview config module: {CONFIG_PATH}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class PreviewConfigTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.config = load_config_module()

    def test_dotenv_only_returns_allowlisted_preview_keys(self):
        with tempfile.TemporaryDirectory(prefix="guuu-preview-config-") as temporary:
            path = Path(temporary) / ".env.synthetic"
            path.write_text(
                "# preview test settings\n"
                "PEERGOS_SECRET_KEY=secret-value-must-not-be-returned\n"
                "SWARM_BENCHMARK_REPOSITORIES=$(touch /tmp/should-not-be-created)\n"
                "PREVIEW_STATIC_HOST=10.8.0.4\n"
                "PREVIEW_STATIC_PORT=8888\n"
                "PREVIEW_API_HOST=10.8.0.4\n"
                "PREVIEW_API_PORT=3333\n"
                "PREVIEW_UI_ORIGIN=https://guuu.fr\n"
                "PREVIEW_API_ORIGIN=https://api.guuu.fr\n"
                "PREVIEW_API_BASE_PATH=/peergos-api/v0\n"
                "PREVIEW_API_BASE=https://stale.attacker.invalid/old\n"
                "PREVIEW_API_ALLOWED_ORIGIN=https://stale.attacker.invalid\n",
                encoding="utf-8",
            )

            values = self.config.read_preview_env_file(path)
            resolved = self.config.resolve_preview_values(env_file=path, environ={})

        self.assertEqual("10.8.0.4", values["PREVIEW_STATIC_HOST"])
        self.assertEqual("8888", values["PREVIEW_STATIC_PORT"])
        self.assertEqual("10.8.0.4", values["PREVIEW_API_HOST"])
        self.assertEqual("3333", values["PREVIEW_API_PORT"])
        self.assertEqual("https://guuu.fr", values["PREVIEW_UI_ORIGIN"])
        self.assertEqual("https://api.guuu.fr", values["PREVIEW_API_ORIGIN"])
        self.assertEqual("/peergos-api/v0", values["PREVIEW_API_BASE_PATH"])
        self.assertEqual("https://api.guuu.fr/peergos-api/v0", resolved["PREVIEW_API_BASE"])
        self.assertEqual("https://guuu.fr", resolved["PREVIEW_API_ALLOWED_ORIGIN"])
        self.assertNotIn("PEERGOS_SECRET_KEY", values)
        self.assertNotIn("SWARM_BENCHMARK_REPOSITORIES", values)
        self.assertNotIn("PREVIEW_API_BASE", values)
        self.assertNotIn("PREVIEW_API_ALLOWED_ORIGIN", values)

    def test_preview_values_reject_shell_syntax_without_executing_it(self):
        with tempfile.TemporaryDirectory(prefix="guuu-preview-config-") as temporary:
            root = Path(temporary)
            marker = root / "shell-ran"
            path = root / ".env.synthetic"
            path.write_text(
                f"PREVIEW_API_STATE_DIR=$(touch {marker})\n",
                encoding="utf-8",
            )
            with self.assertRaises(ValueError):
                self.config.read_preview_env_file(path)
            self.assertFalse(marker.exists())

            path.write_text("PREVIEW_API_HOST='10.8.0.4'\n", encoding="utf-8")
            with self.assertRaises(ValueError):
                self.config.read_preview_env_file(path)

    def test_process_environment_overrides_synthetic_dotenv_and_cli_overrides_both(self):
        with tempfile.TemporaryDirectory(prefix="guuu-preview-config-") as temporary:
            env_file = Path(temporary) / ".env.synthetic"
            env_file.write_text(
                "PREVIEW_STATIC_HOST=10.8.0.4\n"
                "PREVIEW_STATIC_PORT=8888\n"
                "PREVIEW_API_HOST=10.8.0.4\n"
                "PREVIEW_API_PORT=3333\n"
                "PREVIEW_UI_ORIGIN=https://ui.dotenv.example.test\n"
                "PREVIEW_API_ORIGIN=https://api.dotenv.example.test\n"
                "PREVIEW_API_BASE_PATH=/dotenv/v1\n",
                encoding="utf-8",
            )
            process = {
                "PREVIEW_STATIC_HOST": "192.0.2.10",
                "PREVIEW_STATIC_PORT": "4444",
                "PREVIEW_API_HOST": "192.0.2.11",
                "PREVIEW_API_PORT": "5555",
                "PREVIEW_UI_ORIGIN": "https://ui.process.example.test",
                "PREVIEW_API_ORIGIN": "https://api.process.example.test",
                "PREVIEW_API_BASE_PATH": "/process/v2",
                "UNRELATED_SETTING": "ignored",
            }
            values = self.config.resolve_preview_values(env_file=env_file, environ=process)
            self.assertEqual("192.0.2.10", values["PREVIEW_STATIC_HOST"])
            self.assertEqual("4444", values["PREVIEW_STATIC_PORT"])
            self.assertEqual("192.0.2.11", values["PREVIEW_API_HOST"])
            self.assertEqual("5555", values["PREVIEW_API_PORT"])
            self.assertEqual("https://ui.process.example.test", values["PREVIEW_UI_ORIGIN"])
            self.assertEqual("https://api.process.example.test", values["PREVIEW_API_ORIGIN"])
            self.assertEqual("/process/v2", values["PREVIEW_API_BASE_PATH"])
            self.assertEqual("https://ui.process.example.test", values["PREVIEW_API_ALLOWED_ORIGIN"])
            self.assertEqual("https://api.process.example.test/process/v2", values["PREVIEW_API_BASE"])

            from tools import preview_api, preview_server

            api = preview_api.config_from_env(
                [
                    "--host", "127.0.0.1", "--port", "0",
                    "--allowed-origin", "https://cli.ui.example.test",
                    "--base-path", "/cli/v9",
                ],
                env_file=env_file,
                environ=process,
            )
            static = preview_server.config_from_env(
                [
                    "--host", "127.0.0.1", "--port", "0",
                    "--api-base", "https://cli.api.example.test/mock/v9",
                ],
                env_file=env_file,
                environ=process,
            )
            self.assertEqual(("127.0.0.1", 0), (api.host, api.port))
            self.assertEqual(("127.0.0.1", 0), (static.host, static.port))
            self.assertEqual("https://cli.ui.example.test", api.allowed_origin)
            self.assertEqual("/cli/v9", api.api_base_path)
            self.assertEqual("https://cli.api.example.test/mock/v9", static.api_base)

    def test_checked_in_example_sets_the_vpn_preview_interfaces_and_ports(self):
        example = PROJECT_ROOT / ".env.example"
        values = self.config.read_preview_env_file(example)
        self.assertEqual("10.8.0.4", values["PREVIEW_STATIC_HOST"])
        self.assertEqual("8888", values["PREVIEW_STATIC_PORT"])
        self.assertEqual("10.8.0.4", values["PREVIEW_API_HOST"])
        self.assertEqual("3333", values["PREVIEW_API_PORT"])
        self.assertEqual("https://guuu.fr", values["PREVIEW_UI_ORIGIN"])
        self.assertEqual("https://api.guuu.fr", values["PREVIEW_API_ORIGIN"])
        self.assertEqual("/peergos-api/v0", values["PREVIEW_API_BASE_PATH"])
        self.assertNotIn("PREVIEW_API_BASE", values)
        self.assertNotIn("PREVIEW_API_ALLOWED_ORIGIN", values)
        self.assertNotIn("PREVIEW_API_BASE", self.config.ALLOWED_KEYS)
        self.assertNotIn("PREVIEW_API_ALLOWED_ORIGIN", self.config.ALLOWED_KEYS)

        example_text = example.read_text(encoding="utf-8")
        self.assertNotRegex(example_text, r"(?m)^PREVIEW_API_BASE\s*=")
        self.assertNotRegex(example_text, r"(?m)^PREVIEW_API_ALLOWED_ORIGIN\s*=")

        derived = self.config.resolve_preview_values(env_file=example, environ={})
        self.assertEqual("https://api.guuu.fr/peergos-api/v0", derived["PREVIEW_API_BASE"])
        self.assertEqual("https://guuu.fr", derived["PREVIEW_API_ALLOWED_ORIGIN"])

    def test_origins_and_api_path_derive_base_cors_and_support_custom_https_hosts(self):
        with tempfile.TemporaryDirectory(prefix="guuu-preview-config-custom-") as temporary:
            env_file = Path(temporary) / ".env.synthetic"
            env_file.write_text(
                "PREVIEW_UI_ORIGIN=https://ui.media.example.test:8443\n"
                "PREVIEW_API_ORIGIN=https://api.media.example.test:9443\n"
                "PREVIEW_API_BASE_PATH=/private/v7/peergos\n",
                encoding="utf-8",
            )
            values = self.config.resolve_preview_values(env_file=env_file, environ={})

        self.assertEqual("https://ui.media.example.test:8443", values["PREVIEW_UI_ORIGIN"])
        self.assertEqual("https://api.media.example.test:9443", values["PREVIEW_API_ORIGIN"])
        self.assertEqual("/private/v7/peergos", values["PREVIEW_API_BASE_PATH"])
        self.assertEqual(
            "https://api.media.example.test:9443/private/v7/peergos",
            values["PREVIEW_API_BASE"],
        )
        self.assertEqual(values["PREVIEW_UI_ORIGIN"], values["PREVIEW_API_ALLOWED_ORIGIN"])

    def test_http_loopback_origins_are_allowed_for_local_development(self):
        with tempfile.TemporaryDirectory(prefix="guuu-preview-config-loopback-") as temporary:
            env_file = Path(temporary) / ".env.synthetic"
            env_file.write_text(
                "PREVIEW_UI_ORIGIN=http://127.0.0.1:8080\n"
                "PREVIEW_API_ORIGIN=http://localhost:3333\n"
                "PREVIEW_API_BASE_PATH=/mock/v1\n",
                encoding="utf-8",
            )
            values = self.config.resolve_preview_values(env_file=env_file, environ={})

        self.assertEqual("http://127.0.0.1:8080", values["PREVIEW_API_ALLOWED_ORIGIN"])
        self.assertEqual("http://localhost:3333/mock/v1", values["PREVIEW_API_BASE"])

    def test_source_configuration_rejects_invalid_origins_and_unsafe_api_paths(self):
        invalid_sources = {
            "PREVIEW_UI_ORIGIN": (
                "http://ui.example.test",
                "https://ui.example.test/app",
                "https://user@ui.example.test",
                "https://ui.example.test?redirect=other",
            ),
            "PREVIEW_API_ORIGIN": (
                "http://api.example.test",
                "https://api.example.test/v1",
                "https://user@api.example.test",
                "https://api.example.test#fragment",
            ),
            "PREVIEW_API_BASE_PATH": (
                "api/v1",
                "/../escape",
                "/api?query=1",
                "/api#fragment",
                "//other-host/path",
                "/api/%2e%2e/escape",
                "/api//v1",
            ),
        }
        with tempfile.TemporaryDirectory(prefix="guuu-preview-config-invalid-") as temporary:
            root = Path(temporary)
            for name, candidates in invalid_sources.items():
                for candidate in candidates:
                    with self.subTest(name=name, candidate=candidate):
                        env_file = root / ".env.synthetic"
                        env_file.write_text(f"{name}={candidate}\n", encoding="utf-8")
                        with self.assertRaises(ValueError):
                            self.config.read_preview_env_file(env_file)

    def test_compose_interpolations_are_declared_in_example_without_reading_real_env(self):
        compose_text = (PROJECT_ROOT / "docker-compose.yml").read_text(encoding="utf-8")
        example_text = (PROJECT_ROOT / ".env.example").read_text(encoding="utf-8")
        compose_variables = re.findall(
            r"\$\{([A-Z][A-Z0-9_]*)(?:(:?[-?])([^}]*))?\}", compose_text
        )
        compose_keys = {name for name, _operator, _default in compose_variables}
        required_compose_keys = {
            name for name, operator, _default in compose_variables if operator in {"?", ":?"}
        }
        example_keys = set(re.findall(r"(?m)^([A-Z][A-Z0-9_]*)\s*=", example_text))
        self.assertTrue(compose_keys, "Compose should have explicit environment substitutions")
        self.assertEqual(set(), required_compose_keys - example_keys)
        self.assertNotIn("PREVIEW_", compose_text, "preview listeners stay outside the Peergos Compose stack")

        # Model required variables with disposable values, never process the
        # workspace .env or invoke Docker against credentials.
        synthetic = {key: f"synthetic-{key.lower()}" for key in required_compose_keys}
        self.assertEqual(required_compose_keys, set(synthetic))
        self.assertTrue(all(synthetic[key] for key in required_compose_keys))

    def test_peergos_direct_s3_flags_default_true_and_allow_proxy_mode(self):
        compose_text = (PROJECT_ROOT / "docker-compose.yml").read_text(encoding="utf-8")
        example_text = (PROJECT_ROOT / ".env.example").read_text(encoding="utf-8")
        example_values = {
            name: value.strip()
            for name, value in re.findall(r"(?m)^([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$", example_text)
        }
        flags = {
            "PEERGOS_AUTHED_S3_READS": "-authed-s3-reads",
            "PEERGOS_DIRECT_S3_WRITES": "-direct-s3-writes",
        }

        def resolve_compose_default(name, environment):
            placeholder = re.search(rf"\$\{{{re.escape(name)}:-([^}}]*)\}}", compose_text)
            self.assertIsNotNone(placeholder, f"Compose must allow overriding {name}")
            configured = environment.get(name, "")
            return configured if configured else placeholder.group(1)

        for name, flag in flags.items():
            with self.subTest(variable=name):
                self.assertEqual("true", example_values.get(name))
                self.assertRegex(
                    compose_text,
                    re.compile(
                        rf"(?m)^\s+-\s+{re.escape(flag)}\s*$\n"
                        rf"^\s+-\s+\$\{{{re.escape(name)}:-true\}}\s*$"
                    ),
                )
                # Compose's `:-` keeps the defaults enabled when unset/empty,
                # while a local `.env` value of false reaches Peergos unchanged.
                self.assertEqual("true", resolve_compose_default(name, {}))
                self.assertEqual("true", resolve_compose_default(name, {name: ""}))
                self.assertEqual("true", resolve_compose_default(name, {name: "true"}))
                self.assertEqual("false", resolve_compose_default(name, {name: "false"}))


if __name__ == "__main__":
    unittest.main()
