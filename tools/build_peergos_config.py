#!/usr/bin/env python3
"""Build Peergos' private S3 config file from the project's root .env.

This parser deliberately does not evaluate shell syntax. Secret values are
written only to the ignored, mode-0600 Peergos data directory and are never
included in diagnostics or stdout.
"""

from __future__ import annotations

import argparse
import os
import re
import stat
import sys
import tempfile
from pathlib import Path
from typing import Mapping


PROJECT_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_ENV_FILE = PROJECT_ROOT / ".env"
DEFAULT_DATA_DIR = "./peergos-data"

# Keep this allowlist limited to the five S3 settings consumed by Peergos.
# Peergos v1.45.0 reads these as `key = value` entries from `$PEERGOS_PATH/config`.
ENV_TO_PEERGOS = {
    "S3_BUCKET": "s3.bucket",
    "S3_REGION": "s3.region",
    "S3_ENDPOINT": "s3.region.endpoint",
    "S3_ACCESS_KEY": "s3.accessKey",
    "S3_SECRET_KEY": "s3.secretKey",
}
DATA_DIR_ENV = "PEERGOS_DATA_DIR"
ENV_KEY_RE = re.compile(r"^[A-Z][A-Z0-9_]*$")
CONFIG_KEY_RE = re.compile(r"^[a-zA-Z][a-zA-Z0-9._-]*$")
S3_VALUE_RE = re.compile(r"^[A-Za-z0-9._:/+\-]+$")


class ConfigError(ValueError):
    """A configuration error safe to show without exposing file values."""


def parse_env(path: Path = DEFAULT_ENV_FILE) -> dict[str, str]:
    """Parse strict literal KEY=value lines without shell expansion."""
    try:
        raw = path.read_bytes()
    except OSError:
        raise ConfigError("Could not read the selected .env file.") from None
    if len(raw) > 1024 * 1024:
        raise ConfigError("The selected .env file is too large.")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        raise ConfigError("The selected .env file is not valid UTF-8.") from None
    if "\x00" in text:
        raise ConfigError("The selected .env file contains an invalid control character.")

    values: dict[str, str] = {}
    for line_number, raw_line in enumerate(text.splitlines(), start=1):
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        raw_key, separator, value = raw_line.partition("=")
        key = raw_key.strip()
        if not separator or raw_key != key or not ENV_KEY_RE.fullmatch(key):
            raise ConfigError(f"Invalid .env syntax on line {line_number}.")
        if key in values:
            raise ConfigError(f"Duplicate .env key on line {line_number}.")
        # Tabs and other controls are not meaningful in this config format.
        if any(ord(char) < 32 or ord(char) == 127 for char in value):
            raise ConfigError(f"Invalid control character in .env value on line {line_number}.")
        if value != value.strip():
            raise ConfigError(f"Whitespace around .env value on line {line_number} is not supported.")
        values[key] = value

    missing = sorted(key for key in ENV_TO_PEERGOS if not values.get(key))
    if missing:
        raise ConfigError("Missing required S3 setting(s): " + ", ".join(missing) + ".")
    return values


def _validate_config_value(name: str, value: str) -> None:
    if not value or value != value.strip():
        raise ConfigError(f"{name} must be a non-empty value without surrounding whitespace.")
    if any(ord(char) < 32 or ord(char) == 127 for char in value):
        raise ConfigError(f"{name} contains a control character.")
    # Peergos v1.45.0 splits config rows on every '=' and expects exactly two
    # fields. Restrict values to printable S3-compatible ASCII and refuse any
    # unsupported syntax rather than silently truncating or misparsing a key.
    if not value.isascii() or not S3_VALUE_RE.fullmatch(value) or "=" in value:
        raise ConfigError(f"{name} contains a character unsupported by the Peergos config format.")


def _data_dir(values: Mapping[str, str], override: Path | None) -> Path:
    configured = str(override) if override is not None else values.get(DATA_DIR_ENV, "").strip()
    if not configured:
        configured = DEFAULT_DATA_DIR
    if any(ord(char) < 32 or ord(char) == 127 for char in configured):
        raise ConfigError("PEERGOS_DATA_DIR contains a control character.")
    path = Path(configured)
    if not path.is_absolute():
        path = PROJECT_ROOT / path
    try:
        return path.resolve(strict=False)
    except OSError:
        raise ConfigError("Could not resolve PEERGOS_DATA_DIR.") from None


def render_config(values: Mapping[str, str], existing: str | None = None) -> str:
    """Render managed Peergos S3 keys, preserving unrelated existing settings."""
    selected: dict[str, str] = {}
    for env_key, config_key in ENV_TO_PEERGOS.items():
        value = values.get(env_key)
        if not isinstance(value, str):
            raise ConfigError("The S3 configuration is incomplete.")
        _validate_config_value(env_key, value)
        selected[config_key] = value

    preserved: list[str] = []
    if existing is not None:
        # This parameter supports isolated tests and still rejects unsupported
        # rows before any output can replace an existing config file.
        preserved = _preserved_lines_from_text(existing)
    managed = [f"{config_key} = {value}" for config_key, value in selected.items()]
    lines = [*preserved]
    if lines and lines[-1] != "":
        lines.append("")
    lines.extend(managed)
    return "\n".join(lines) + "\n"


def _preserved_lines_from_text(content: str) -> list[str]:
    if "\x00" in content:
        raise ConfigError("The existing Peergos config contains an invalid control character.")
    managed_keys = set(ENV_TO_PEERGOS.values())
    seen_managed: set[str] = set()
    seen_keys: set[str] = set()
    preserved: list[str] = []
    for line_number, raw_line in enumerate(content.splitlines(), start=1):
        if any(ord(char) < 32 or ord(char) == 127 for char in raw_line):
            raise ConfigError(f"Invalid control character in existing Peergos config on line {line_number}.")
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("#"):
            preserved.append(raw_line)
            continue
        if raw_line.count("=") != 1:
            raise ConfigError(f"Unsupported existing Peergos config syntax on line {line_number}; refusing to replace it.")
        key, separator, _value = raw_line.partition("=")
        key = key.strip()
        if not separator or not CONFIG_KEY_RE.fullmatch(key):
            raise ConfigError(f"Unsupported existing Peergos config syntax on line {line_number}; refusing to replace it.")
        if key in seen_keys:
            raise ConfigError(f"Duplicate key in existing Peergos config on line {line_number}; refusing to replace it.")
        seen_keys.add(key)
        if key in managed_keys:
            if key in seen_managed:
                raise ConfigError(f"Duplicate managed key in existing Peergos config on line {line_number}.")
            seen_managed.add(key)
            continue
        preserved.append(raw_line)
    return preserved


def _write_atomic(path: Path, content: str) -> None:
    temporary: Path | None = None
    try:
        path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
        if path.is_symlink() or (path.exists() and not path.is_file()):
            raise ConfigError("The Peergos config destination is not a regular file; refusing to write it.")
        descriptor, temporary_name = tempfile.mkstemp(prefix=".config-", suffix=".tmp", dir=path.parent)
        temporary = Path(temporary_name)
        os.fchmod(descriptor, 0o600)
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
        temporary = None
        directory_fd = os.open(path.parent, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
        try:
            os.fsync(directory_fd)
        finally:
            os.close(directory_fd)
    except ConfigError:
        raise
    except OSError:
        raise ConfigError("Could not complete the atomic Peergos config write safely.") from None
    finally:
        if temporary is not None:
            try:
                temporary.unlink(missing_ok=True)
            except OSError:
                pass


def build(env_file: Path = DEFAULT_ENV_FILE, data_dir: Path | None = None) -> Path:
    """Create/update `<data_dir>/config` without exposing any setting values."""
    values = parse_env(Path(env_file))
    target_dir = _data_dir(values, data_dir)
    config_path = target_dir / "config"
    existing: str | None = None
    if config_path.exists():
        if config_path.is_symlink() or not config_path.is_file():
            raise ConfigError("The existing Peergos config is not a regular file; refusing to replace it.")
        try:
            if config_path.stat().st_size > 1024 * 1024:
                raise ConfigError("The existing Peergos config is too large; refusing to replace it.")
        except OSError:
            raise ConfigError("Could not inspect the existing Peergos config; refusing to replace it.") from None
        try:
            existing = config_path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            raise ConfigError("Could not read the existing Peergos config; refusing to replace it.") from None
    output = render_config(values, existing=existing)
    _write_atomic(config_path, output)
    return config_path


def _parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Generate the private Peergos S3 config from root .env.")
    parser.add_argument("--env-file", type=Path, default=DEFAULT_ENV_FILE, help="dotenv file (defaults to project root .env)")
    parser.add_argument("--data-dir", type=Path, help="override PEERGOS_DATA_DIR (intended for controlled deployments/tests)")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    try:
        path = build(**vars(_parse_args(argv)))
    except ConfigError as error:
        print(f"Peergos config generation failed: {error}", file=sys.stderr)
        return 2
    print("Peergos S3 config generated with mode 0600.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
