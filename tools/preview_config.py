"""Strict non-executing configuration reader for the preview entrypoints."""

from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Mapping


PROJECT_ROOT = Path(__file__).resolve().parents[1]
DEFAULTS: dict[str, str] = {
    "PREVIEW_STATIC_HOST": "127.0.0.1",
    "PREVIEW_STATIC_PORT": "8888",
    "PREVIEW_STATIC_ROOT": str(PROJECT_ROOT),
    "PREVIEW_API_HOST": "127.0.0.1",
    "PREVIEW_API_PORT": "3333",
    "PREVIEW_UI_ORIGIN": "https://guuu.fr",
    "PREVIEW_API_ORIGIN": "https://api.guuu.fr",
    "PREVIEW_API_BASE_PATH": "/peergos-api/v0",
    "PREVIEW_API_BASE": "",
    "PREVIEW_API_ALLOWED_ORIGIN": "https://guuu.fr",
    "PREVIEW_API_STATE_DIR": "",
}
ALLOWED_KEYS = frozenset(DEFAULTS)


def _validate(key: str, value: str) -> str:
    if not isinstance(value, str) or not value or any(ord(char) < 32 or ord(char) == 127 for char in value):
        raise ValueError(f"invalid value for {key}")
    if any(token in value for token in ("$", "`", "\"", "'", "\\", ";", "\x00")):
        raise ValueError(f"unsupported syntax in {key}")
    if key.endswith("_PORT"):
        if not re.fullmatch(r"\d{1,5}", value) or not 0 <= int(value) <= 65535:
            raise ValueError(f"invalid port in {key}")
        return str(int(value))
    if key.endswith("_HOST"):
        if not re.fullmatch(r"[A-Za-z0-9.:-]+", value):
            raise ValueError(f"invalid host in {key}")
        return value
    if key in {"PREVIEW_UI_ORIGIN", "PREVIEW_API_ALLOWED_ORIGIN"}:
        if value != "https://guuu.fr":
            raise ValueError(f"{key} is fixed to https://guuu.fr")
        return value
    if key == "PREVIEW_API_ORIGIN":
        if value != "https://api.guuu.fr":
            raise ValueError("PREVIEW_API_ORIGIN is fixed to https://api.guuu.fr")
        return value
    if key == "PREVIEW_API_BASE_PATH":
        if value != "/peergos-api/v0":
            raise ValueError("PREVIEW_API_BASE_PATH is fixed to /peergos-api/v0")
        return value
    if key == "PREVIEW_API_BASE":
        if value not in {"", "https://api.guuu.fr/peergos-api/v0"}:
            raise ValueError("PREVIEW_API_BASE must be https://api.guuu.fr/peergos-api/v0")
        return value
    if key in {"PREVIEW_STATIC_ROOT", "PREVIEW_API_STATE_DIR"}:
        if value and not Path(value).expanduser().is_absolute():
            raise ValueError(f"{key} must be an absolute path")
        return value
    raise ValueError(f"unknown preview configuration key: {key}")


def read_preview_env_file(path: str | os.PathLike[str] | None = None) -> dict[str, str]:
    """Read preview keys only; never evaluate shell syntax or expand variables."""
    env_path = Path(path).expanduser() if path is not None else PROJECT_ROOT / ".env"
    try:
        content = env_path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return {}
    except (OSError, UnicodeDecodeError) as error:
        raise ValueError("preview .env file cannot be read") from error

    values: dict[str, str] = {}
    for line_number, raw_line in enumerate(content.splitlines(), start=1):
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        match = re.fullmatch(r"([A-Z][A-Z0-9_]*)\s*=\s*([^\r\n]*)", line)
        if not match:
            # Ignore all non-preview keys, including secrets, without storing or
            # displaying them. Preview assignments must use plain KEY=value.
            if line.split("=", 1)[0].strip() in ALLOWED_KEYS:
                raise ValueError(f"invalid syntax for preview setting on line {line_number}")
            continue
        key, value = match.groups()
        if key not in ALLOWED_KEYS:
            continue
        values[key] = _validate(key, value.strip())
    return values


def resolve_preview_values(
    *,
    env_file: str | os.PathLike[str] | None = None,
    environ: Mapping[str, str] | None = None,
) -> dict[str, str]:
    """Resolve defaults < .env allowlist < process environment allowlist."""
    merged = dict(DEFAULTS)
    file_values = read_preview_env_file(env_file)
    merged.update(file_values)
    process_env = os.environ if environ is None else environ
    for key in ALLOWED_KEYS:
        if key in process_env:
            merged[key] = _validate(key, process_env[key])

    # Construct the configured API base only when PREVIEW_API_BASE is set in
    # the file or process environment. With no setting, clients keep same-origin
    # behavior and the static server injects no global.
    if not merged["PREVIEW_API_BASE"]:
        explicit_process_base = environ is not None and "PREVIEW_API_BASE" in environ
        explicit_os_base = environ is None and "PREVIEW_API_BASE" in os.environ
        if "PREVIEW_API_BASE" in file_values or explicit_process_base or explicit_os_base:
            merged["PREVIEW_API_BASE"] = merged["PREVIEW_API_ORIGIN"].rstrip("/") + merged["PREVIEW_API_BASE_PATH"]
    return merged
