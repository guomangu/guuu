#!/usr/bin/env python3
"""Check already-running Preview health endpoints on loopback/private IPs."""

from __future__ import annotations

import http.client
import ipaddress
import sys
from collections.abc import Mapping

try:  # Support both ``python tools/check_preview.py`` and package import.
    from .preview_config import resolve_preview_values
except ImportError:  # pragma: no cover - direct script execution path
    from preview_config import resolve_preview_values


EXPECTED_BODY = b"ok\n"
EXPECTED_CONTENT_TYPE = "text/plain; charset=utf-8"
REQUEST_TIMEOUT_SECONDS = 1.5
PRIVATE_NETWORKS = tuple(
    ipaddress.ip_network(value)
    for value in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7")
)


def _validated_destination(host: str, port: str | int) -> tuple[str, int]:
    """Reject names/public/reserved addresses before opening a socket."""
    if not isinstance(host, str):
        raise ValueError("preview host is not an IP address")
    if "%" in host:
        raise ValueError("scoped IPv6 hosts are not allowed")
    try:
        address = ipaddress.ip_address(host)
    except ValueError as error:
        raise ValueError("preview host is not an IP address") from error
    if not (address.is_loopback or any(address in network for network in PRIVATE_NETWORKS)):
        raise ValueError("preview host is not private")
    try:
        numeric_port = int(port)
    except (TypeError, ValueError) as error:
        raise ValueError("preview port is invalid") from error
    if not 1 <= numeric_port <= 65535:
        raise ValueError("preview port is invalid")
    return address.compressed, numeric_port


def _probe(host: str, port: int) -> bool:
    connection = http.client.HTTPConnection(host, port, timeout=REQUEST_TIMEOUT_SECONDS)
    try:
        connection.request("GET", "/__health", headers={"Connection": "close"})
        response = connection.getresponse()
        headers = {name.lower(): value for name, value in response.getheaders()}
        body = response.read(len(EXPECTED_BODY) + 1)
        return (
            response.status == 200
            and body == EXPECTED_BODY
            and headers.get("content-type") == EXPECTED_CONTENT_TYPE
            and headers.get("content-length") == str(len(EXPECTED_BODY))
            and headers.get("cache-control") == "no-store"
            and "server" not in headers
            and "date" not in headers
            and not any(name.startswith("access-control-") for name in headers)
        )
    except (OSError, http.client.HTTPException):
        return False
    finally:
        connection.close()


def check(values: Mapping[str, str]) -> tuple[int, tuple[bool, bool]]:
    """Return (exit code, static/API results); never resolve a domain or public IP."""
    try:
        static_host, static_port = _validated_destination(
            values["PREVIEW_STATIC_HOST"], values["PREVIEW_STATIC_PORT"]
        )
        api_host, api_port = _validated_destination(
            values["PREVIEW_API_HOST"], values["PREVIEW_API_PORT"]
        )
    except (KeyError, ValueError):
        return 2, (False, False)

    static_ok = _probe(static_host, static_port)
    api_ok = _probe(api_host, api_port)
    return (0 if static_ok and api_ok else 1), (static_ok, api_ok)


def main() -> int:
    try:
        values = resolve_preview_values()
    except (OSError, ValueError):
        print("Preview health check: invalid local Preview configuration (exit 2).", file=sys.stderr)
        return 2
    code, (static_ok, api_ok) = check(values)
    print(f"Static Preview: {'ok' if static_ok else 'unavailable or invalid'}")
    print(f"API Preview: {'ok' if api_ok else 'unavailable or invalid'}")
    if code == 2:
        print("Preview health check: configured destinations must be private IP literals (exit 2).", file=sys.stderr)
    elif code == 1:
        print("Preview health check: one or more local endpoints failed (exit 1).", file=sys.stderr)
    return code


if __name__ == "__main__":
    raise SystemExit(main())
