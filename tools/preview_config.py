"""Strict non-executing configuration reader for the preview entrypoints."""

from __future__ import annotations

import ipaddress
import os
import re
from pathlib import Path
from typing import Mapping
from urllib.parse import urlsplit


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
    "PREVIEW_API_STATE_DIR": "",
    # The disposable upload endpoint is disabled unless explicitly enabled for
    # a synthetic UI/API test. It is never required by a real Peergos app.
    "PREVIEW_UPLOAD_TEST_ENABLED": "false",
}
ALLOWED_KEYS = frozenset(DEFAULTS)


def _validate(key: str, value: str) -> str:
    if not isinstance(value, str) or any(ord(char) < 32 or ord(char) == 127 for char in value):
        raise ValueError(f"invalid value for {key}")
    if not value:
        if key == "PREVIEW_API_STATE_DIR":
            return ""
        raise ValueError(f"invalid value for {key}")
    if any(token in value for token in ("$", "`", "\"", "'", "\\", ";", "\x00")):
        raise ValueError(f"unsupported syntax in {key}")
    if key.endswith("_PORT"):
        if not re.fullmatch(r"\d{1,5}", value) or not 0 <= int(value) <= 65535:
            raise ValueError(f"invalid port in {key}")
        return str(int(value))
    if key == "PREVIEW_UPLOAD_TEST_ENABLED":
        lowered = value.lower()
        if lowered not in {"true", "false"}:
            raise ValueError("PREVIEW_UPLOAD_TEST_ENABLED must be true or false")
        return lowered
    if key.endswith("_HOST"):
        if not re.fullmatch(r"[A-Za-z0-9.:-]+", value):
            raise ValueError(f"invalid host in {key}")
        return value
    if key in {"PREVIEW_UI_ORIGIN", "PREVIEW_API_ORIGIN"}:
        return validate_origin(value, key)
    if key == "PREVIEW_API_BASE_PATH":
        return validate_api_base_path(value)
    if key in {"PREVIEW_STATIC_ROOT", "PREVIEW_API_STATE_DIR"}:
        if value and not Path(value).expanduser().is_absolute():
            raise ValueError(f"{key} must be an absolute path")
        return value
    raise ValueError(f"unknown preview configuration key: {key}")


def validate_origin(value: str, key: str = "origin") -> str:
    """Validate and canonicalize one exact HTTP(S) origin (never a wildcard)."""
    if not isinstance(value, str) or not value or any(char in value for char in ("\\", "%", "*", "?", "#", "\x00")):
        raise ValueError(f"invalid {key}")
    try:
        parsed = urlsplit(value)
        hostname = parsed.hostname
        port = parsed.port
    except ValueError as error:
        raise ValueError(f"invalid {key}") from error
    if (
        parsed.scheme not in {"https", "http"}
        or not parsed.netloc
        or hostname is None
        or parsed.username is not None
        or parsed.password is not None
        or parsed.path
        or parsed.query
        or parsed.fragment
    ):
        raise ValueError(f"{key} must be an exact HTTP(S) origin")

    host = hostname.lower().rstrip(".")
    if not host or len(host) > 253:
        raise ValueError(f"invalid host in {key}")
    try:
        address = ipaddress.ip_address(host)
        canonical_host = f"[{address.compressed}]" if address.version == 6 else str(address)
        is_loopback = address.is_loopback
    except ValueError:
        if ":" in host or not all(
            label and len(label) <= 63 and re.fullmatch(r"[a-z0-9](?:[a-z0-9-]*[a-z0-9])?", label)
            for label in host.split(".")
        ):
            raise ValueError(f"invalid host in {key}")
        canonical_host = host
        is_loopback = host == "localhost"

    if parsed.scheme == "http" and not is_loopback:
        raise ValueError(f"insecure HTTP origin is allowed only for loopback in {key}")
    if port is not None and not 1 <= port <= 65535:
        raise ValueError(f"invalid port in {key}")
    if port is not None and port != (443 if parsed.scheme == "https" else 80):
        canonical_host += f":{port}"
    return f"{parsed.scheme}://{canonical_host}"


def validate_api_base_path(value: str) -> str:
    """Validate a URL path prefix without traversal or URL delimiter syntax."""
    if (
        not isinstance(value, str)
        or not value.startswith("/")
        or value == "/"
        or value.endswith("/")
        or len(value) > 160
        or any(char in value for char in ("%", "\\", "?", "#", ";", "\x00"))
    ):
        raise ValueError("PREVIEW_API_BASE_PATH must be a safe absolute path prefix")
    segments = value[1:].split("/")
    if any(
        segment in {"", ".", ".."}
        or len(segment) > 48
        or not re.fullmatch(r"[A-Za-z0-9._~-]+", segment)
        for segment in segments
    ):
        raise ValueError("PREVIEW_API_BASE_PATH contains an unsafe path segment")
    return "/" + "/".join(segments)


def parse_api_base(value: str) -> tuple[str, str]:
    """Return canonical origin and path from a complete, safe API base URL."""
    if not isinstance(value, str) or not value:
        raise ValueError("PREVIEW_API_BASE must be an absolute URL")
    try:
        parsed = urlsplit(value)
    except ValueError as error:
        raise ValueError("PREVIEW_API_BASE must be an absolute URL") from error
    if (
        "?" in value
        or "#" in value
        or parsed.query
        or parsed.fragment
        or not parsed.netloc
        or parsed.username is not None
        or parsed.password is not None
    ):
        raise ValueError("PREVIEW_API_BASE must not contain credentials, query, or fragment")
    origin = validate_origin(f"{parsed.scheme}://{parsed.netloc}", "PREVIEW_API_BASE origin")
    path = validate_api_base_path(parsed.path)
    return origin, path


def validate_api_base(value: str) -> str:
    origin, path = parse_api_base(value)
    return origin + path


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
    process_env = os.environ if environ is None else environ
    process_values = {
        key: _validate(key, process_env[key])
        for key in ALLOWED_KEYS
        if key in process_env
    }

    merged.update(file_values)
    merged.update(process_values)

    api_keys = {"PREVIEW_API_ORIGIN", "PREVIEW_API_BASE_PATH"}
    if api_keys.intersection(process_values):
        api_settings = process_values
    elif api_keys.intersection(file_values):
        api_settings = file_values
    else:
        api_settings = {}
    merged["PREVIEW_API_BASE"] = (
        merged["PREVIEW_API_ORIGIN"] + merged["PREVIEW_API_BASE_PATH"] if api_settings else ""
    )

    # Keep output aliases for callers, but neither can configure the parser.
    # CORS is always tied to the UI origin and cannot be widened independently.
    merged["PREVIEW_API_ALLOWED_ORIGIN"] = merged["PREVIEW_UI_ORIGIN"]
    return merged
