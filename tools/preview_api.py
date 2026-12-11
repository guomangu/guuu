#!/usr/bin/env python3
"""Isolated Peergos API simulator for local preview and automated tests.

This process never contacts Peergos or any external service. API state is kept
outside the repository in a temporary directory unless ``--state-dir`` is
provided explicitly.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, unquote, urlsplit

try:  # Support both ``python tools/preview_api.py`` and ``import tools.preview_api``.
    from .preview_config import DEFAULTS, resolve_preview_values, validate_api_base_path, validate_origin
except ImportError:  # pragma: no cover - direct script execution path
    from preview_config import DEFAULTS, resolve_preview_values, validate_api_base_path, validate_origin


API_PREFIX = DEFAULTS["PREVIEW_API_BASE_PATH"]
DEFAULT_ALLOWED_ORIGIN = DEFAULTS["PREVIEW_UI_ORIGIN"]
DEFAULT_API_HOST = DEFAULTS["PREVIEW_API_HOST"]
DEFAULT_API_PORT = int(DEFAULTS["PREVIEW_API_PORT"])
MAX_JSON_BYTES = 1 * 1024 * 1024
MAX_SAVE_BYTES = 64 * 1024 * 1024

DATA_DEFAULTS: dict[str, dict[str, Any]] = {
    "catalog.json": {"items": [], "grantIds": ["preview-readonly"], "scannedAt": 0},
    "watch-progress.json": {"items": {}},
    "boards.json": {
        "board": {
            "schemaVersion": 1,
            "title": "Preview",
            "columns": [
                {"id": "preview-todo", "name": "À faire", "cards": []},
                {"id": "preview-doing", "name": "En cours", "cards": []},
                {"id": "preview-done", "name": "Terminé", "cards": []},
            ],
        },
        "updatedAt": 0,
    },
    "calendar.json": {"events": [], "timezones": []},
    "audiobooks-state.json": {"items": {}},
    "comics-progress.json": {"items": {}},
}

PICKER_EXTENSIONS = {"pdf", "mp4", "mkv", "avi", "mov", "webm", "ics", "cbz", "zip"}
PDF_FIXTURE_NAME = "preview-sample.pdf"
PDF_FIXTURE_PATH = f"/folder/preview-readonly/{PDF_FIXTURE_NAME}"
UNSUPPORTED_MEDIA_FIXTURE_NAME = "synthetic-unsupported-codec.mkv"
UNSUPPORTED_MEDIA_FIXTURE = (
    b"Guuu synthetic codec-error fixture. This is deliberately not media data.\n"
)
PREVIEW_GRANT = {
    "grantId": "preview-readonly",
    "path": "/Preview",
    "write": False,
    "persist": True,
    "granted": 1,
    "stale": False,
}


def _build_pdf_fixture() -> bytes:
    """Build a small deterministic two-page PDF without external files."""
    page_one = b"BT /F1 18 Tf 72 740 Td (Guuu synthetic PDF preview - page 1) Tj ET"
    page_two = b"BT /F1 18 Tf 72 740 Td (Guuu synthetic PDF preview - page 2) Tj ET"
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 6 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 7 0 R >>",
        b"<< /Length " + str(len(page_one)).encode("ascii") + b" >>\nstream\n" + page_one + b"\nendstream",
        b"<< /Length " + str(len(page_two)).encode("ascii") + b" >>\nstream\n" + page_two + b"\nendstream",
    ]
    chunks = [b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n"]
    offsets = [0]
    for object_number, body in enumerate(objects, start=1):
        offsets.append(sum(map(len, chunks)))
        chunks.extend((f"{object_number} 0 obj\n".encode("ascii"), body, b"\nendobj\n"))
    xref_offset = sum(map(len, chunks))
    xref = [f"xref\n0 {len(objects) + 1}\n".encode("ascii"), b"0000000000 65535 f \n"]
    xref.extend(f"{offset:010d} 00000 n \n".encode("ascii") for offset in offsets[1:])
    trailer = f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n".encode("ascii")
    return b"".join((*chunks, *xref, trailer))


PDF_FIXTURE = _build_pdf_fixture()


def _is_relative_to(path: Path, parent: Path) -> bool:
    try:
        path.relative_to(parent)
        return True
    except ValueError:
        return False


def _validate_state_path(value: str | os.PathLike[str] | None) -> tuple[Path, tempfile.TemporaryDirectory[str] | None]:
    """Return an isolated state directory and its optional cleanup owner."""
    project_root = Path(__file__).resolve().parents[1]
    temporary: tempfile.TemporaryDirectory[str] | None = None
    if value is None:
        temporary = tempfile.TemporaryDirectory(prefix="guuu-preview-api-")
        directory = Path(temporary.name).resolve()
    else:
        directory = Path(value).expanduser().resolve()
        if _is_relative_to(directory, project_root):
            raise ValueError("API preview state must be outside the repository")
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    if not directory.is_dir():
        if temporary is not None:
            temporary.cleanup()
        raise ValueError("API preview state path must be a directory")
    return directory, temporary


class PreviewState:
    """Allowlisted fixture and disposable storage used by the API handler."""

    def __init__(self, state_dir: str | os.PathLike[str] | None = None) -> None:
        self.root, self._temporary = _validate_state_path(state_dir)
        self.data_dir = self.root / "data"
        self.saves_dir = self.root / "saves"
        self._ensure_directory(self.data_dir)
        self._ensure_directory(self.saves_dir)

    def _ensure_directory(self, directory: Path) -> None:
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        resolved = directory.resolve()
        if not _is_relative_to(resolved, self.root):
            raise ValueError("API preview storage escaped its isolated state directory")

    @staticmethod
    def _safe_filename(name: str) -> bool:
        return bool(
            name
            and name not in {".", ".."}
            and not name.startswith(".")
            and len(name.encode("utf-8")) <= 180
            and "/" not in name
            and "\\" not in name
            and not any(ord(char) < 32 or ord(char) == 127 for char in name)
            and "\x00" not in name
            and "%" not in name
        )

    def read_data(self, name: str) -> dict[str, Any] | None:
        if name not in DATA_DEFAULTS:
            return None
        path = self.data_dir / name
        try:
            resolved = path.resolve(strict=True)
        except FileNotFoundError:
            return json.loads(json.dumps(DATA_DEFAULTS[name], ensure_ascii=False))
        if not _is_relative_to(resolved, self.data_dir.resolve()) or not resolved.is_file():
            return None
        try:
            raw = resolved.read_bytes()
            if len(raw) > MAX_JSON_BYTES:
                return None
            value = json.loads(raw.decode("utf-8"))
        except (OSError, UnicodeDecodeError, json.JSONDecodeError):
            return None
        return value if isinstance(value, dict) else None

    def write_data(self, name: str, value: dict[str, Any]) -> bool:
        if name not in DATA_DEFAULTS or not isinstance(value, dict):
            return False
        if name == "catalog.json" and not isinstance(value.get("items"), list):
            return False
        if name in {"watch-progress.json", "audiobooks-state.json", "comics-progress.json"}:
            if not isinstance(value.get("items"), dict):
                return False
        return self._atomic_write(self.data_dir / name, json.dumps(value, ensure_ascii=False).encode("utf-8"), MAX_JSON_BYTES)

    def save_file(self, name: str, content: bytes) -> bool:
        if not self._safe_filename(name) or name.lower().endswith(".mkv"):
            return False
        return self._atomic_write(self.saves_dir / name, content, MAX_SAVE_BYTES)

    def read_preview_file(self, grant_id: str, relative_path: str) -> tuple[str, bytes] | None:
        if grant_id != PREVIEW_GRANT["grantId"]:
            return None
        if relative_path in {"", "/"}:
            return "application/json; charset=utf-8", json.dumps(
                {
                    "files": ["README.md", PDF_FIXTURE_NAME, UNSUPPORTED_MEDIA_FIXTURE_NAME],
                    "subFolders": [],
                },
                ensure_ascii=False,
            ).encode("utf-8")
        if relative_path == "README.md":
            return "text/markdown; charset=utf-8", b"# Preview\n\nSynthetic read-only fixture.\n"
        if relative_path == PDF_FIXTURE_NAME:
            return "application/pdf", PDF_FIXTURE
        if relative_path == UNSUPPORTED_MEDIA_FIXTURE_NAME:
            return "application/octet-stream", UNSUPPORTED_MEDIA_FIXTURE
        return None

    def cleanup(self) -> None:
        if self._temporary is not None:
            self._temporary.cleanup()

    @staticmethod
    def _atomic_write(path: Path, content: bytes, limit: int) -> bool:
        if len(content) > limit:
            return False
        parent = path.parent.resolve()
        if not _is_relative_to(path.resolve(strict=False), parent):
            return False
        fd, temporary_name = tempfile.mkstemp(prefix=".preview-", dir=parent)
        try:
            with os.fdopen(fd, "wb") as handle:
                handle.write(content)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary_name, path)
            return True
        except OSError:
            try:
                os.unlink(temporary_name)
            except OSError:
                pass
            return False


class PreviewAPIHandler(BaseHTTPRequestHandler):
    server_version = "GuuuPreviewAPI/1"
    sys_version = ""

    @property
    def preview_state(self) -> PreviewState:
        return self.server.preview_state  # type: ignore[attr-defined]

    @property
    def allowed_origin(self) -> str:
        return self.server.allowed_origin  # type: ignore[attr-defined]

    @property
    def api_base_path(self) -> str:
        return self.server.api_base_path  # type: ignore[attr-defined]

    def log_message(self, _format: str, *_args: Any) -> None:
        # Do not log request bodies, names, or other preview data.
        return

    def _origin_allowed(self, method: str = "GET") -> bool:
        origin = self.headers.get("Origin")
        if method in {"GET", "HEAD"}:
            return not origin or origin == self.allowed_origin
        return origin == self.allowed_origin

    def _send(self, status: int, body: bytes = b"", content_type: str = "application/json; charset=utf-8", *, head: bool = False, extra: dict[str, str] | None = None) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        origin = self.headers.get("Origin")
        if origin == self.allowed_origin:
            self.send_header("Access-Control-Allow-Origin", self.allowed_origin)
            self.send_header("Vary", "Origin")
        if extra:
            for name, value in extra.items():
                self.send_header(name, value)
        self.end_headers()
        if not head and body:
            self.wfile.write(body)

    def _json(self, status: int, value: Any, *, head: bool = False, extra: dict[str, str] | None = None) -> None:
        payload = json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self._send(status, payload, head=head, extra=extra)

    def _error(self, status: int, message: str, *, extra: dict[str, str] | None = None) -> None:
        self._json(status, {"error": message}, extra=extra)

    def _parse_request(self) -> tuple[str, list[str], dict[str, list[str]]] | None:
        raw_path = urlsplit(self.path).path
        if len(raw_path) > 8192:
            return None
        if re.search(r"%(?![0-9A-Fa-f]{2})", raw_path):
            return None
        try:
            path = unquote(raw_path, errors="strict")
        except (UnicodeDecodeError, ValueError):
            return None
        if "\\" in path or "\x00" in path or any(ord(char) < 32 or ord(char) == 127 for char in path):
            return None
        prefix = self.api_base_path
        if path != prefix and not path.startswith(prefix + "/"):
            return None
        tail = "" if path == prefix else path[len(prefix) + 1:]
        segments = [] if not tail else tail.split("/")
        if len(segments) > 32 or any(len(segment.encode("utf-8")) > 255 for segment in segments):
            return None
        if segments and segments[-1] == "" and path.endswith("/"):
            segments = segments[:-1]
        if any(segment in {".", ".."} or not segment for segment in segments):
            return None
        try:
            query = parse_qs(
                urlsplit(self.path).query,
                keep_blank_values=True,
                strict_parsing=True,
                max_num_fields=16,
            )
        except ValueError:
            return None
        return path, segments, query

    def _body(self, limit: int) -> bytes | None:
        if self.headers.get("Transfer-Encoding"):
            self._error(400, "chunked request bodies are unsupported")
            return None
        raw_length = self.headers.get("Content-Length")
        if raw_length is None or not raw_length.isdigit():
            self._error(411, "Content-Length is required")
            return None
        length = int(raw_length)
        if length > limit:
            self._error(413, "request body exceeds preview limit")
            return None
        try:
            body = self.rfile.read(length)
        except OSError:
            self._error(400, "request body could not be read")
            return None
        if len(body) != length:
            self._error(400, "request body is incomplete")
            return None
        return body

    def _route(self, method: str) -> None:
        if not self._origin_allowed(method):
            self._error(403, "origin is not allowed")
            return
        parsed = self._parse_request()
        if parsed is None:
            self._error(400, "invalid API path or query")
            return
        _path, segments, query = parsed

        if method == "GET" and segments in (["grants"],):
            if query:
                self._error(400, "query parameters are not allowed")
                return
            self._json(200, [PREVIEW_GRANT])
            return

        if method == "GET" and segments == ["folders"]:
            if set(query) - {"persist", "write"} or query.get("persist") != ["true"] or query.get("write", ["false"]) not in (["true"], ["false"]):
                self._error(400, "folders accepts persist=true and optional write=true")
                return
            # A folder-picker cancel is deterministic and never grants real access.
            self._json(200, [])
            return

        if method == "GET" and segments == ["file-picker"]:
            values = query.get("extension")
            if set(query) != {"extension"} or values is None or len(values) != 1:
                self._error(400, "file-picker requires one extension parameter")
                return
            extensions = [item.strip().lower().lstrip(".") for item in values[0].split(",")]
            if not extensions or any(item not in PICKER_EXTENSIONS for item in extensions):
                self._error(400, "file-picker extension is not supported by this preview")
                return
            # No real files are surfaced in this API simulator.
            self._json(200, [PDF_FIXTURE_PATH] if extensions == ["pdf"] else [])
            return

        if method == "GET" and len(segments) >= 2 and segments[0] == "folder":
            if query:
                self._error(400, "folder does not accept query parameters")
                return
            relative = "/".join(segments[2:])
            fixture = self.preview_state.read_preview_file(segments[1], relative)
            if fixture is None:
                self._error(404, "preview folder or file not found")
                return
            content_type, payload = fixture
            self._send(200, payload, content_type)
            return

        if len(segments) == 2 and segments[0] == "data" and method in {"GET", "PUT"}:
            if query:
                self._error(400, "data does not accept query parameters")
                return
            name = segments[1]
            if name not in DATA_DEFAULTS or not PreviewState._safe_filename(name):
                self._error(404, "preview data file is not allowlisted")
                return
            if method == "GET":
                value = self.preview_state.read_data(name)
                if value is None:
                    self._error(500, "preview data could not be read")
                else:
                    self._json(200, value)
                return
            if self.headers.get_content_type() != "application/json":
                self._error(415, "data updates require application/json")
                return
            raw = self._body(MAX_JSON_BYTES)
            if raw is None:
                return
            try:
                value = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                self._error(400, "data body must be valid UTF-8 JSON")
                return
            if not isinstance(value, dict):
                self._error(400, "data body must be a JSON object")
                return
            if not self.preview_state.write_data(name, value):
                self._error(400, "data body does not match the preview store contract")
                return
            self._json(200, {"saved": True, "name": name})
            return

        if len(segments) == 2 and segments[0] == "save" and method in {"POST", "PUT"}:
            if query:
                self._error(400, "save does not accept query parameters")
                return
            name = segments[1]
            if not PreviewState._safe_filename(name):
                self._error(400, "save requires a safe single filename")
                return
            raw = self._body(MAX_SAVE_BYTES)
            if raw is None:
                return
            if not self.preview_state.save_file(name, raw):
                self._error(400, "save was rejected by the isolated preview store")
                return
            self._json(200, {"saved": True, "name": name})
            return

        route_methods = self._preflight_methods(segments)
        if route_methods is not None:
            allowed = ", ".join(sorted(route_methods))
            self._error(405, "method is not allowed for this preview route", extra={"Allow": allowed})
            return
        self._error(404, "API route not found")

    def do_GET(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler API
        self._route("GET")

    def do_PUT(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler API
        self._route("PUT")

    def do_POST(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler API
        self._route("POST")

    def do_OPTIONS(self) -> None:  # noqa: N802 - required for strict CORS preflight
        if not self._origin_allowed() or self.headers.get("Origin") != self.allowed_origin:
            self._error(403, "origin is not allowed")
            return
        parsed = self._parse_request()
        if parsed is None:
            self._error(400, "invalid API path or query")
            return
        _path, segments, _query = parsed
        route_methods = self._preflight_methods(segments)
        if route_methods is None:
            self._error(404, "API route not found")
            return
        requested_method = self.headers.get("Access-Control-Request-Method", "").upper()
        requested_headers = {value.strip().lower() for value in self.headers.get("Access-Control-Request-Headers", "").split(",") if value.strip()}
        if requested_method not in route_methods or not requested_headers.issubset({"accept", "content-type"}):
            self._error(403, "CORS preflight request is not allowed")
            return
        allow_methods = ", ".join([*sorted(route_methods), "OPTIONS"])
        headers = {
            "Access-Control-Allow-Methods": allow_methods,
            "Access-Control-Allow-Headers": "Accept, Content-Type",
            "Access-Control-Max-Age": "300",
        }
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", self.allowed_origin)
        self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", headers["Access-Control-Allow-Methods"])
        self.send_header("Access-Control-Allow-Headers", headers["Access-Control-Allow-Headers"])
        self.send_header("Access-Control-Max-Age", headers["Access-Control-Max-Age"])
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", "0")
        self.end_headers()

    @staticmethod
    def _preflight_methods(segments: list[str]) -> set[str] | None:
        """Return methods only for complete, supported route shapes."""
        if segments in (["grants"], ["folders"], ["file-picker"]):
            return {"GET"}
        if len(segments) >= 2 and segments[0] == "folder":
            return {"GET"}
        if len(segments) == 2 and segments[0] == "data" and segments[1] in DATA_DEFAULTS:
            return {"GET", "PUT"}
        if (
            len(segments) == 2
            and segments[0] == "save"
            and PreviewState._safe_filename(segments[1])
            and not segments[1].lower().endswith(".mkv")
        ):
            return {"POST", "PUT"}
        return None

    def _unsupported_method(self) -> None:
        if not self._origin_allowed(self.command):
            self._error(403, "origin is not allowed")
            return
        parsed = self._parse_request()
        if parsed is None:
            self._error(400, "invalid API path or query")
            return
        _path, segments, _query = parsed
        route_methods = self._preflight_methods(segments)
        if route_methods is None:
            self._error(404, "API route not found")
            return
        allowed = ", ".join(sorted(route_methods))
        self._error(405, "method is not allowed for this preview route", extra={"Allow": allowed})

    def do_DELETE(self) -> None:  # noqa: N802
        self._unsupported_method()

    def do_PATCH(self) -> None:  # noqa: N802
        self._unsupported_method()

    def do_HEAD(self) -> None:  # noqa: N802
        self._unsupported_method()


class PreviewAPIServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(
        self,
        address: tuple[str, int],
        state: PreviewState,
        allowed_origin: str,
        api_base_path: str,
    ) -> None:
        super().__init__(address, PreviewAPIHandler)
        self.preview_state = state
        self.allowed_origin = allowed_origin
        self.api_base_path = api_base_path

    def server_close(self) -> None:
        try:
            super().server_close()
        finally:
            self.preview_state.cleanup()


def make_api_server(
    host: str = DEFAULT_API_HOST,
    port: int = DEFAULT_API_PORT,
    state_dir: str | os.PathLike[str] | None = None,
    allowed_origin: str | None = None,
    api_base_path: str | None = None,
) -> PreviewAPIServer:
    """Build an API-only server; tests should pass an explicit temporary state dir."""
    if not isinstance(host, str) or not host.strip():
        raise ValueError("host must be a non-empty interface address")
    if not isinstance(port, int) or not 0 <= port <= 65535:
        raise ValueError("port must be between 0 and 65535")
    configured_origin = validate_origin(
        DEFAULT_ALLOWED_ORIGIN if allowed_origin is None else allowed_origin,
        "API UI origin",
    )
    configured_path = validate_api_base_path(
        API_PREFIX if api_base_path is None else api_base_path
    )
    state = PreviewState(state_dir)
    try:
        return PreviewAPIServer((host, port), state, configured_origin, configured_path)
    except Exception:
        state.cleanup()
        raise


def config_from_env(
    argv: list[str] | None = None,
    *,
    env_file: str | os.PathLike[str] | None = None,
    environ: Any = None,
) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Isolated Peergos API simulator for guuu.fr preview")
    parser.add_argument("--host")
    parser.add_argument("--port", type=int)
    parser.add_argument("--state-dir")
    parser.add_argument("--allowed-origin")
    parser.add_argument("--base-path", dest="api_base_path")
    arguments = list(sys.argv[1:] if argv is None else argv)
    if "-h" in arguments or "--help" in arguments:
        return parser.parse_args(arguments)
    values = resolve_preview_values(env_file=env_file, environ=environ)
    parser.set_defaults(
        host=values["PREVIEW_API_HOST"],
        port=int(values["PREVIEW_API_PORT"]),
        state_dir=values["PREVIEW_API_STATE_DIR"] or None,
        allowed_origin=values["PREVIEW_UI_ORIGIN"],
        api_base_path=values["PREVIEW_API_BASE_PATH"],
    )
    return parser.parse_args(arguments)


def main(argv: list[str] | None = None) -> int:
    args = config_from_env(argv)
    server = make_api_server(args.host, args.port, args.state_dir, args.allowed_origin, args.api_base_path)
    state_dir = server.preview_state.root
    print(f"Preview API listening on http://{args.host}:{server.server_port}{server.api_base_path} (isolated state: {state_dir})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
