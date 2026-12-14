#!/usr/bin/env python3
"""Allowlisted static preview server for local Peergos apps and the GUUU suite.

This process serves only app ``assets`` directories. It has no Peergos API
routes, no directory listings, and no outbound network behavior. The API mock
is a separate entrypoint in :mod:`tools.preview_api`.
"""

from __future__ import annotations

import argparse
import json
import mimetypes
import os
import re
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlsplit

try:  # Support both ``python tools/preview_server.py`` and ``import tools.preview_server``.
    from .preview_config import DEFAULTS, parse_api_base, resolve_preview_values, validate_api_base as _validate_api_base
except ImportError:  # pragma: no cover - direct script execution path
    from preview_config import DEFAULTS, parse_api_base, resolve_preview_values, validate_api_base as _validate_api_base


DEFAULT_STATIC_HOST = DEFAULTS["PREVIEW_STATIC_HOST"]
DEFAULT_STATIC_PORT = int(DEFAULTS["PREVIEW_STATIC_PORT"])
DEFAULT_API_BASE = DEFAULTS["PREVIEW_API_ORIGIN"] + DEFAULTS["PREVIEW_API_BASE_PATH"]

APP_ASSETS = {
    "mediacenter": "peergos-mediacenter",
    "pdf-studio": "peergos-pdf-studio",
    "kanban": "peergos-kanban",
    "clip-studio": "peergos-clip-studio",
    "calendar-view": "peergos-calendar-view",
    "podcaster": "peergos-podcaster",
    "comic-reader": "peergos-comic-reader",
    "wiki": "peergos-wiki",
}

_BAD_PERCENT_ESCAPE = re.compile(r"%(?![0-9A-Fa-f]{2})")
_SCRIPT_TAG = re.compile(r"<script\b", re.IGNORECASE)


def _is_relative_to(path: Path, parent: Path) -> bool:
    try:
        path.relative_to(parent)
        return True
    except ValueError:
        return False


def validate_api_base(value: str | None) -> str | None:
    """Accept an exact safe API base URL, including custom test origins."""
    if value is None or value == "":
        return None
    return _validate_api_base(value)


def _project_root(value: str | os.PathLike[str] | None) -> Path:
    root = Path(value).expanduser().resolve() if value is not None else Path(__file__).resolve().parents[1]
    if not root.is_dir():
        raise ValueError("project_root must be an existing directory")
    return root


def _asset_roots(project_root: Path) -> dict[str, Path]:
    result: dict[str, Path] = {}
    for slug, app_name in APP_ASSETS.items():
        candidate = project_root / app_name / "assets"
        if candidate.is_symlink():
            raise ValueError(f"app assets directory cannot be a symlink for allowlisted slug {slug}")
        try:
            resolved = candidate.resolve(strict=True)
        except OSError as error:
            raise ValueError(f"missing app assets for allowlisted slug {slug}") from error
        if not resolved.is_dir() or not _is_relative_to(resolved, project_root):
            raise ValueError(f"app assets escape project root for allowlisted slug {slug}")
        result[slug] = resolved
    return result


def _suite_app_root(value: str | os.PathLike[str] | None) -> Path | None:
    """Resolve an optional built suite app directory for the isolated /suite route."""
    if value is None:
        return None
    candidate = Path(value).expanduser()
    if candidate.is_symlink():
        raise ValueError("suite app directory cannot be a symbolic link")
    try:
        root = candidate.resolve(strict=True)
    except OSError as error:
        raise ValueError("suite app directory must exist") from error
    if not root.is_dir():
        raise ValueError("suite app directory must be a directory")
    assets = root / "assets"
    manifest = root / "peergos-app.json"
    entry = assets / "index.html"
    for path in (assets, manifest, entry):
        if path.is_symlink():
            raise ValueError("suite app entry files cannot be symbolic links")
        try:
            path.resolve(strict=True).relative_to(root)
        except (OSError, ValueError) as error:
            raise ValueError("suite app entry files must stay inside the app directory") from error
    if not assets.is_dir() or not manifest.is_file() or not entry.is_file():
        raise ValueError("suite app directory must contain peergos-app.json and assets/index.html")
    return assets.resolve(strict=True)


def _resolve_asset(asset_root: Path, relative_parts: list[str]) -> Path | None:
    if any(not part or part in {".", ".."} or part.startswith(".") for part in relative_parts):
        return None
    candidate = asset_root.joinpath(*relative_parts)
    try:
        resolved = candidate.resolve(strict=True)
    except (OSError, RuntimeError):
        return None
    if not _is_relative_to(resolved, asset_root.resolve()) or not resolved.is_file():
        return None
    return resolved


class PreviewStaticHandler(BaseHTTPRequestHandler):
    server_version = "GuuuStaticPreview/1"
    sys_version = ""

    @property
    def project_root(self) -> Path:
        return self.server.project_root  # type: ignore[attr-defined]

    @property
    def app_roots(self) -> dict[str, Path]:
        return self.server.app_roots  # type: ignore[attr-defined]

    @property
    def suite_root(self) -> Path | None:
        return self.server.suite_root  # type: ignore[attr-defined]

    @property
    def api_base(self) -> str | None:
        return self.server.api_base  # type: ignore[attr-defined]

    @property
    def api_origin(self) -> str | None:
        return self.server.api_origin  # type: ignore[attr-defined]

    @property
    def upload_test_enabled(self) -> bool:
        return self.server.upload_test_enabled  # type: ignore[attr-defined]

    def log_message(self, _format: str, *_args: Any) -> None:
        # Avoid logging query strings or user-provided request values.
        return

    def _send_text(self, status: int, message: str, *, extra: dict[str, str] | None = None) -> None:
        body = (message + "\n").encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if extra:
            for name, value in extra.items():
                self.send_header(name, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _send_health(self, status: int = 200, *, method_not_allowed: bool = False) -> None:
        """Return a constant probe response without BaseHTTPRequestHandler's version headers."""
        body = b"method not allowed\n" if method_not_allowed else b"ok\n"
        self.send_response_only(status)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if method_not_allowed:
            self.send_header("Allow", "GET, HEAD")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_error(self, code: int, message: str | None = None, explain: str | None = None) -> None:
        # BaseHTTPRequestHandler returns 501 for unimplemented methods. The
        # health route deliberately exposes only its constant 405 contract.
        if code == 501 and getattr(self, "path", None) == "/__health":
            self._send_health(405, method_not_allowed=True)
            return
        super().send_error(code, message, explain)

    def _static_target(self) -> tuple[Path | None, int]:
        raw_path = urlsplit(self.path).path
        if len(raw_path) > 8192:
            return None, 400
        if _BAD_PERCENT_ESCAPE.search(raw_path):
            return None, 400
        try:
            path = unquote(raw_path, errors="strict")
        except (UnicodeDecodeError, ValueError):
            return None, 400
        if not path.startswith("/") or "\\" in path or "\x00" in path:
            return None, 400
        if any(ord(char) < 32 or ord(char) == 127 for char in path):
            return None, 400
        path_parts = path.split("/")
        if len(path_parts) > 66 or any(len(part.encode("utf-8")) > 255 for part in path_parts):
            return None, 400
        if path.startswith("/peergos-api"):
            return None, 404

        if self.suite_root is not None and path == "/suite":
            return None, 308
        if self.suite_root is not None and path == "/suite/":
            target = _resolve_asset(self.suite_root, ["index.html"])
            return target, 200 if target else 404
        if self.suite_root is not None and path.startswith("/suite/"):
            remaining = path[len("/suite/"):].split("/")
            if not remaining or any(not part for part in remaining):
                return None, 404
            target = _resolve_asset(self.suite_root, remaining)
            return target, 200 if target else 404

        if path == "/":
            target = _resolve_asset(self.app_roots["mediacenter"], ["index.html"])
            return target, 200 if target else 404

        if path == "/apps":
            return None, 404
        if path.startswith("/apps/"):
            pieces = path.split("/")
            if len(pieces) < 3 or pieces[2] not in self.app_roots:
                return None, 404
            slug = pieces[2]
            remaining = pieces[3:]
            if not remaining or remaining == [""]:
                if not path.endswith("/"):
                    return None, 308
                remaining = ["index.html"]
            elif remaining[-1] == "":
                return None, 404
            target = _resolve_asset(self.app_roots[slug], remaining)
            return target, 200 if target else 404

        pieces = path[1:].split("/")
        if pieces[-1] == "" or not pieces:
            return None, 404
        root = self.app_roots["mediacenter"]
        target = _resolve_asset(root, pieces)
        return target, 200 if target else 404

    @staticmethod
    def _inject_api_base(content: bytes, api_base: str, upload_test_enabled: bool = False) -> bytes:
        try:
            html = content.decode("utf-8")
        except UnicodeDecodeError as error:
            raise ValueError("preview HTML must be UTF-8") from error
        values = [f"window.PEERGOS_API_BASE={json.dumps(api_base)};"]
        if upload_test_enabled:
            # This variable is injected only by the static preview server. A
            # packaged Peergos app therefore uses the official API endpoints.
            values.append(
                f"window.PEERGOS_UPLOAD_TEST_BASE={json.dumps(api_base.rstrip('/') + '/__preview_upload')};"
            )
        config_script = f"<script>{''.join(values)}</script>\n"
        match = _SCRIPT_TAG.search(html)
        if match:
            html = html[: match.start()] + config_script + html[match.start() :]
        elif "</head>" in html:
            html = html.replace("</head>", config_script + "</head>", 1)
        else:
            html = config_script + html
        return html.encode("utf-8")

    def _serve(self) -> None:
        if self.path == "/__health":
            self._send_health()
            return
        target, status = self._static_target()
        if status == 308:
            path = urlsplit(self.path).path + "/"
            query = urlsplit(self.path).query
            if query:
                path += "?" + query
            self.send_response(308)
            self.send_header("Location", path)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if target is None or status != 200:
            self._send_text(status, "not found" if status == 404 else "invalid path")
            return
        try:
            content = target.read_bytes()
        except OSError:
            self._send_text(404, "not found")
            return
        content_type, _encoding = mimetypes.guess_type(target.name)
        content_type = content_type or "application/octet-stream"
        extra_headers: dict[str, str] = {}
        if target.name.lower().endswith(".html"):
            content_type = "text/html; charset=utf-8"
            if self.api_base is not None:
                connect_sources = ["'self'"]
                if self.api_origin is not None:
                    connect_sources.append(self.api_origin)
                extra_headers["Content-Security-Policy"] = "connect-src " + " ".join(connect_sources)
                try:
                    content = self._inject_api_base(content, self.api_base, self.upload_test_enabled)
                except ValueError:
                    self._send_text(500, "preview HTML could not be configured")
                    return
            else:
                extra_headers["Content-Security-Policy"] = "connect-src 'self'"
        elif content_type.startswith("text/") or content_type in {"application/javascript", "application/json"}:
            content_type += "; charset=utf-8"
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store" if target.name.lower().endswith(".html") else "public, max-age=60")
        for name, value in extra_headers.items():
            self.send_header(name, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(content)

    def do_GET(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler API
        self._serve()

    def do_HEAD(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler API
        self._serve()

    def _method_not_allowed(self) -> None:
        if self.path == "/__health":
            self._send_health(405, method_not_allowed=True)
            return
        self._send_text(405, "method not allowed", extra={"Allow": "GET, HEAD"})

    def do_POST(self) -> None:  # noqa: N802
        self._method_not_allowed()

    def do_PUT(self) -> None:  # noqa: N802
        self._method_not_allowed()

    def do_DELETE(self) -> None:  # noqa: N802
        self._method_not_allowed()

    def do_OPTIONS(self) -> None:  # noqa: N802
        self._method_not_allowed()

    def do_PATCH(self) -> None:  # noqa: N802
        self._method_not_allowed()


class PreviewStaticServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(
        self,
        address: tuple[str, int],
        root: Path,
        apps: dict[str, Path],
        api_base: str | None,
        upload_test_enabled: bool,
        suite_root: Path | None,
    ) -> None:
        super().__init__(address, PreviewStaticHandler)
        self.project_root = root
        self.app_roots = apps
        self.api_base = api_base
        self.api_origin = parse_api_base(api_base)[0] if api_base is not None else None
        self.upload_test_enabled = upload_test_enabled
        self.suite_root = suite_root


def make_preview_server(
    project_root: str | os.PathLike[str] | None = None,
    host: str = DEFAULT_STATIC_HOST,
    port: int = DEFAULT_STATIC_PORT,
    api_base: str | None = None,
    upload_test_enabled: bool = False,
    suite_root: str | os.PathLike[str] | None = None,
) -> PreviewStaticServer:
    """Build the static-only server for allowlisted apps and optional /suite assets."""
    if not isinstance(host, str) or not host.strip():
        raise ValueError("host must be a non-empty interface address")
    if not isinstance(port, int) or not 0 <= port <= 65535:
        raise ValueError("port must be between 0 and 65535")
    if not isinstance(upload_test_enabled, bool):
        raise ValueError("upload_test_enabled must be a bool")
    root = _project_root(project_root)
    apps = _asset_roots(root)
    validated_api_base = validate_api_base(api_base)
    validated_suite_root = _suite_app_root(suite_root)
    return PreviewStaticServer((host, port), root, apps, validated_api_base, upload_test_enabled, validated_suite_root)


def config_from_env(
    argv: list[str] | None = None,
    *,
    env_file: str | os.PathLike[str] | None = None,
    environ: Any = None,
) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Allowlisted static preview server for guuu apps")
    parser.add_argument("--host")
    parser.add_argument("--port", type=int)
    parser.add_argument("--project-root")
    parser.add_argument("--api-base")
    parser.add_argument("--enable-upload-test", action="store_true")
    parser.add_argument("--suite-root", help="optional built suite app directory served only at /suite/")
    arguments = list(sys.argv[1:] if argv is None else argv)
    if "-h" in arguments or "--help" in arguments:
        return parser.parse_args(arguments)
    values = resolve_preview_values(env_file=env_file, environ=environ)
    parser.set_defaults(
        host=values["PREVIEW_STATIC_HOST"],
        port=int(values["PREVIEW_STATIC_PORT"]),
        project_root=values["PREVIEW_STATIC_ROOT"],
        api_base=values["PREVIEW_API_BASE"] or None,
        upload_test_enabled=values["PREVIEW_UPLOAD_TEST_ENABLED"] == "true",
    )
    return parser.parse_args(arguments)


def main(argv: list[str] | None = None) -> int:
    args = config_from_env(argv)
    server = make_preview_server(
        args.project_root,
        args.host,
        args.port,
        args.api_base,
        args.upload_test_enabled or args.enable_upload_test,
        args.suite_root,
    )
    print(f"Static preview listening on http://{args.host}:{server.server_port}/ (no API routes)", flush=True)
    if server.suite_root is not None:
        print("Unified suite preview available at /suite/.", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
