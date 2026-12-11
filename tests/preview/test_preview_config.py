"""Configuration security and precedence tests using synthetic dotenv files."""

from __future__ import annotations

import importlib.util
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
                "PREVIEW_API_BASE=https://api.guuu.fr/peergos-api/v0\n",
                encoding="utf-8",
            )

            values = self.config.read_preview_env_file(path)

        self.assertEqual("10.8.0.4", values["PREVIEW_STATIC_HOST"])
        self.assertEqual("8888", values["PREVIEW_STATIC_PORT"])
        self.assertEqual("10.8.0.4", values["PREVIEW_API_HOST"])
        self.assertEqual("3333", values["PREVIEW_API_PORT"])
        self.assertEqual("https://api.guuu.fr/peergos-api/v0", values["PREVIEW_API_BASE"])
        self.assertNotIn("PEERGOS_SECRET_KEY", values)
        self.assertNotIn("SWARM_BENCHMARK_REPOSITORIES", values)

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
                "PREVIEW_API_PORT=3333\n",
                encoding="utf-8",
            )
            process = {
                "PREVIEW_STATIC_HOST": "192.0.2.10",
                "PREVIEW_STATIC_PORT": "4444",
                "PREVIEW_API_HOST": "192.0.2.11",
                "PREVIEW_API_PORT": "5555",
                "UNRELATED_SETTING": "ignored",
            }
            values = self.config.resolve_preview_values(env_file=env_file, environ=process)
            self.assertEqual("192.0.2.10", values["PREVIEW_STATIC_HOST"])
            self.assertEqual("4444", values["PREVIEW_STATIC_PORT"])
            self.assertEqual("192.0.2.11", values["PREVIEW_API_HOST"])
            self.assertEqual("5555", values["PREVIEW_API_PORT"])

            from tools import preview_api, preview_server

            api = preview_api.config_from_env(
                ["--host", "127.0.0.1", "--port", "0"], env_file=env_file, environ=process
            )
            static = preview_server.config_from_env(
                ["--host", "127.0.0.1", "--port", "0"], env_file=env_file, environ=process
            )
            self.assertEqual(("127.0.0.1", 0), (api.host, api.port))
            self.assertEqual(("127.0.0.1", 0), (static.host, static.port))

    def test_checked_in_example_sets_the_vpn_preview_interfaces_and_ports(self):
        example = PROJECT_ROOT / ".env.example"
        values = self.config.read_preview_env_file(example)
        self.assertEqual("10.8.0.4", values["PREVIEW_STATIC_HOST"])
        self.assertEqual("8888", values["PREVIEW_STATIC_PORT"])
        self.assertEqual("10.8.0.4", values["PREVIEW_API_HOST"])
        self.assertEqual("3333", values["PREVIEW_API_PORT"])
        self.assertEqual("https://api.guuu.fr/peergos-api/v0", values["PREVIEW_API_BASE"])


if __name__ == "__main__":
    unittest.main()
