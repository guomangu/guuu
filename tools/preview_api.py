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
import shutil
import sys
import tempfile
import threading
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
MAX_UPLOAD_BLOCK_BYTES = 5 * 1024 * 1024
UPLOAD_TEST_ROUTE = "__preview_upload"
UPLOAD_TEST_STORAGE_DIR = "upload_tests"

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
PREVIEW_UPLOAD_GRANT = {
    "grantId": "preview-upload",
    "path": "/PreviewUploadTest",
    "write": True,
    "persist": False,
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


def clear_upload_test_storage(state_dir: str | os.PathLike[str]) -> bool:
    """Clear only the synthetic upload subdirectory below a configured state root."""
    project_root = Path(__file__).resolve().parents[1]
    root = Path(state_dir).expanduser().resolve()
    if _is_relative_to(root, project_root):
        raise ValueError("API preview state must be outside the repository")
    if not root.is_dir():
        return False
    target = root / UPLOAD_TEST_STORAGE_DIR
    if target.is_symlink():
        raise ValueError("preview upload-test storage cannot be a symlink")
    if not target.exists():
        return False
    resolved = target.resolve(strict=True)
    if not _is_relative_to(resolved, root) or not resolved.is_dir():
        raise ValueError("preview upload-test storage is outside its isolated state")
    shutil.rmtree(resolved)
    return True


class PreviewState:
    """Allowlisted fixture and disposable storage used by the API handler."""

    def __init__(self, state_dir: str | os.PathLike[str] | None = None) -> None:
        self.root, self._temporary = _validate_state_path(state_dir)
        self.data_dir = self.root / "data"
        self.saves_dir = self.root / "saves"
        self.upload_tests_dir = self.root / UPLOAD_TEST_STORAGE_DIR
        self._upload_lock = threading.Lock()
        self._ensure_directory(self.data_dir)
        self._ensure_directory(self.saves_dir)
        if self.upload_tests_dir.is_symlink():
            raise ValueError("preview upload-test storage cannot be a symlink")
        self._ensure_directory(self.upload_tests_dir)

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

    @classmethod
    def _safe_upload_segments(cls, segments: list[str]) -> bool:
        return bool(segments) and all(cls._safe_filename(segment) for segment in segments)

    def upload_directory_path(self, relative_segments: list[str]) -> Path | None:
        """Resolve an existing directory inside the synthetic upload store."""
        if relative_segments and not self._safe_upload_segments(relative_segments):
            return None
        current = self.upload_tests_dir
        for segment in relative_segments:
            current = current / segment
            if current.is_symlink() or not current.is_dir():
                return None
            try:
                resolved = current.resolve(strict=True)
            except OSError:
                return None
            if not _is_relative_to(resolved, self.upload_tests_dir.resolve()):
                return None
            current = resolved
        return current

    def upload_file_path(self, relative_segments: list[str]) -> Path | None:
        """Resolve an existing regular fixture file inside the synthetic store."""
        if not self._safe_upload_segments(relative_segments):
            return None
        parent = self.upload_directory_path(relative_segments[:-1])
        if parent is None:
            return None
        target = parent / relative_segments[-1]
        if target.is_symlink() or not target.is_file():
            return None
        try:
            resolved = target.resolve(strict=True)
        except OSError:
            return None
        if not _is_relative_to(resolved, self.upload_tests_dir.resolve()):
            return None
        return resolved

    def list_upload_directory(self, relative_segments: list[str]) -> dict[str, list[str]] | None:
        directory = self.upload_directory_path(relative_segments)
        if directory is None:
            return None
        files: list[str] = []
        subfolders: list[str] = []
        try:
            with os.scandir(directory) as entries:
                for entry in entries:
                    if not self._safe_filename(entry.name) or entry.is_symlink():
                        continue
                    try:
                        if entry.is_dir(follow_symlinks=False):
                            subfolders.append(entry.name)
                        elif entry.is_file(follow_symlinks=False):
                            files.append(entry.name)
                    except OSError:
                        continue
        except OSError:
            return None
        return {
            "files": sorted(files, key=lambda value: (value.casefold(), value)),
            "subFolders": sorted(subfolders, key=lambda value: (value.casefold(), value)),
        }

    def _upload_file_target(self, relative_segments: list[str], *, create_parents: bool) -> Path | None:
        if not self._safe_upload_segments(relative_segments):
            return None
        current = self.upload_tests_dir
        for segment in relative_segments[:-1]:
            current = current / segment
            if current.is_symlink():
                return None
            if not current.exists():
                if not create_parents:
                    return None
                try:
                    current.mkdir(mode=0o700)
                except FileExistsError:
                    pass
                except OSError:
                    return None
            if current.is_symlink() or not current.is_dir():
                return None
            try:
                current = current.resolve(strict=True)
            except OSError:
                return None
            if not _is_relative_to(current, self.upload_tests_dir.resolve()):
                return None
        target = current / relative_segments[-1]
        if target.is_symlink():
            return None
        try:
            if target.exists() and not _is_relative_to(target.resolve(strict=True), self.upload_tests_dir.resolve()):
                return None
        except OSError:
            return None
        return target

    def create_upload_block(self, relative_segments: list[str], content: bytes) -> str:
        """Create the first block without ever replacing an existing file."""
        if len(content) > MAX_UPLOAD_BLOCK_BYTES:
            return "too-large"
        with self._upload_lock:
            target = self._upload_file_target(relative_segments, create_parents=True)
            if target is None:
                return "unsafe"
            if target.exists():
                return "exists"
            try:
                with target.open("xb") as handle:
                    handle.write(content)
                    handle.flush()
            except FileExistsError:
                return "exists"
            except OSError:
                try:
                    target.unlink(missing_ok=True)
                except OSError:
                    pass
                return "error"
        return "created"

    def append_upload_block(self, relative_segments: list[str], content: bytes) -> str:
        """Append one bounded block to a test file; callers must recover uncertain writes."""
        if len(content) > MAX_UPLOAD_BLOCK_BYTES:
            return "too-large"
        with self._upload_lock:
            target = self._upload_file_target(relative_segments, create_parents=False)
            if target is None:
                return "unsafe"
            try:
                if not target.is_file():
                    return "missing"
                with target.open("ab") as handle:
                    handle.write(content)
                    handle.flush()
            except OSError:
                # The append may have reached disk before an I/O failure; do
                # not roll it back or claim that retrying the same block is safe.
                return "uncertain"
        return "appended"

    def clear_upload_test_storage(self) -> None:
        """Remove only the isolated upload fixtures, preserving data/ and saves/."""
        with self._upload_lock:
            clear_upload_test_storage(self.root)
            self.upload_tests_dir.mkdir(mode=0o700, parents=True, exist_ok=True)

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
    _HEALTH_PATH = "/__health"
    _HEALTH_BODY = b"ok\n"
    _HEALTH_METHODS = frozenset({"GET", "HEAD"})

    @property
    def preview_state(self) -> PreviewState:
        return self.server.preview_state  # type: ignore[attr-defined]

    @property
    def allowed_origin(self) -> str:
        return self.server.allowed_origin  # type: ignore[attr-defined]

    @property
    def api_base_path(self) -> str:
        return self.server.api_base_path  # type: ignore[attr-defined]

    @property
    def upload_test_enabled(self) -> bool:
        return self.server.upload_test_enabled  # type: ignore[attr-defined]

    def log_message(self, _format: str, *_args: Any) -> None:
        # Do not log request bodies, names, or other preview data.
        return

    def _origin_allowed(self, method: str = "GET") -> bool:
        origin = self.headers.get("Origin")
        if method in {"GET", "HEAD"}:
            return not origin or origin == self.allowed_origin
        return origin == self.allowed_origin

    def _send_health(self, status: int, body: bytes, *, head: bool = False, allow: str | None = None) -> None:
        """Send a fixed, non-CORS health response without server/version headers."""
        # send_response() adds Server and Date headers. Use send_response_only()
        # so this endpoint exposes no implementation, version, or time details.
        self.send_response_only(status)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if allow is not None:
            self.send_header("Allow", allow)
        self.end_headers()
        if not head and body:
            self.wfile.write(body)

    def _handle_health(self, method: str) -> bool:
        """Handle only the exact root health path before API/CORS routing."""
        if self.path != self._HEALTH_PATH:
            return False
        if method not in self._HEALTH_METHODS:
            self._send_health(
                405,
                b"method not allowed\n",
                head=method == "HEAD",
                allow="GET, HEAD",
            )
            return True
        self._send_health(200, self._HEALTH_BODY, head=method == "HEAD")
        return True

    def send_error(self, code: int, message: str | None = None, explain: str | None = None) -> None:
        """Keep unknown health-route methods on the same fixed, private response."""
        if code == 501 and self.path == self._HEALTH_PATH:
            self._send_health(
                405,
                b"method not allowed\n",
                head=self.command == "HEAD",
                allow="GET, HEAD",
            )
            return
        super().send_error(code, message, explain)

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
        if re.search(r"%(?:2[fF]|5[cC])", raw_path):
            # Slash and backslash must remain structural delimiters. Reject
            # encoded variants so an upload path cannot change shape on decode.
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
        if raw_length is None or not raw_length.isascii() or not raw_length.isdigit():
            self._error(411, "Content-Length is required")
            return None
        if len(raw_length) > 12:
            self._error(413, "request body exceeds preview limit")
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

    def _send_upload_test_file(self, file_path: Path) -> None:
        """Stream a synthetic upload file, supporting one standard byte range."""
        try:
            total = file_path.stat().st_size
        except OSError:
            self._error(404, "preview upload-test file not found")
            return

        content_type = {
            ".mkv": "video/x-matroska",
            ".mp4": "video/mp4",
        }.get(file_path.suffix.lower(), "application/octet-stream")
        range_header = self.headers.get("Range")
        status = 200
        start = 0
        end = max(total - 1, -1)
        extra: dict[str, str] = {"Accept-Ranges": "bytes"}

        if range_header is not None:
            match = re.fullmatch(r"bytes=(\d*)-(\d*)", range_header.strip())
            if len(range_header) > 100 or not match or (not match.group(1) and not match.group(2)) or total == 0:
                self._error(416, "requested byte range is not satisfiable", extra={"Content-Range": f"bytes */{total}"})
                return
            try:
                if not match.group(1):
                    suffix_length = int(match.group(2))
                    if suffix_length <= 0:
                        raise ValueError
                    start = max(total - suffix_length, 0)
                    end = total - 1
                else:
                    start = int(match.group(1))
                    end = min(int(match.group(2)) if match.group(2) else total - 1, total - 1)
            except ValueError:
                self._error(416, "requested byte range is not satisfiable", extra={"Content-Range": f"bytes */{total}"})
                return
            if start >= total or end < start:
                self._error(416, "requested byte range is not satisfiable", extra={"Content-Range": f"bytes */{total}"})
                return
            status = 206
            extra["Content-Range"] = f"bytes {start}-{end}/{total}"

        length = max(end - start + 1, 0)
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(length))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        for name, value in extra.items():
            self.send_header(name, value)
        origin = self.headers.get("Origin")
        if origin == self.allowed_origin:
            self.send_header("Access-Control-Allow-Origin", self.allowed_origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Expose-Headers", "Accept-Ranges, Content-Range")
        self.end_headers()

        if length == 0:
            return
        try:
            with file_path.open("rb") as handle:
                handle.seek(start)
                remaining = length
                while remaining:
                    chunk = handle.read(min(64 * 1024, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
        except OSError:
            # The response is already committed; do not log file paths or data.
            return

    @staticmethod
    def _test_upload_media_type(filename: str, supplied: str) -> bool:
        extension = Path(filename).suffix.lower()
        media_type = supplied.split(";", 1)[0].strip().lower()
        if extension == ".mkv":
            return media_type in {"", "application/octet-stream", "video/x-matroska", "video/mkv"}
        if extension == ".mp4":
            return media_type in {"", "application/octet-stream", "video/mp4"}
        return False

    def _route_upload_test(self, method: str, segments: list[str], query: dict[str, list[str]]) -> None:
        if segments == ["folders"]:
            if method != "GET":
                self._error(405, "method is not allowed for this preview route", extra={"Allow": "GET"})
                return
            if set(query) != {"write"} or query.get("write") != ["true"]:
                self._error(400, "upload-test folders requires write=true only")
                return
            self._json(200, [PREVIEW_UPLOAD_GRANT])
            return

        if segments[0:1] != ["folder"] or len(segments) < 2 or segments[1] != PREVIEW_UPLOAD_GRANT["grantId"]:
            self._error(404, "preview upload-test route or grant not found")
            return
        if query:
            self._error(400, "upload-test folder does not accept query parameters")
            return

        relative_segments = segments[2:]
        if method == "GET":
            listing = self.preview_state.list_upload_directory(relative_segments)
            if listing is not None:
                self._json(200, listing)
                return
            file_path = self.preview_state.upload_file_path(relative_segments)
            if file_path is None:
                self._error(404, "preview upload-test folder or file not found")
                return
            self._send_upload_test_file(file_path)
            return

        if method not in {"PUT", "PATCH"}:
            self._error(405, "method is not allowed for this preview route", extra={"Allow": "GET, PATCH, PUT"})
            return
        if not relative_segments or not PreviewState._safe_upload_segments(relative_segments):
            self._error(400, "upload-test path must contain safe relative segments")
            return
        filename = relative_segments[-1]
        supplied_type = self.headers.get("Content-Type", "")
        if not self._test_upload_media_type(filename, supplied_type):
            self._error(415, "upload-test accepts only MKV or MP4 with a matching MIME type")
            return
        if self.headers.get("Content-Encoding", "identity").lower() not in {"", "identity"}:
            self._error(415, "encoded request bodies are unsupported")
            return

        update_range = self.headers.get("X-Update-Range")
        if method == "PUT":
            if update_range is not None:
                self._error(400, "PUT must not include X-Update-Range")
                return
            existing = self.preview_state._upload_file_target(relative_segments, create_parents=False)
            if existing is not None and existing.exists():
                self._error(409, "upload-test file already exists; overwrite is disabled")
                return
        else:
            if update_range != "append":
                self._error(400, "PATCH requires X-Update-Range: append")
                return
            existing = self.preview_state.upload_file_path(relative_segments)
            if existing is None:
                self._error(404, "upload-test append target does not exist")
                return

        raw = self._body(MAX_UPLOAD_BLOCK_BYTES)
        if raw is None:
            return
        if method == "PUT":
            result = self.preview_state.create_upload_block(relative_segments, raw)
            if result == "exists":
                self._error(409, "upload-test file already exists; overwrite is disabled")
            elif result == "too-large":
                self._error(413, "upload-test block exceeds 5 MiB")
            elif result == "unsafe":
                self._error(400, "upload-test path is unsafe")
            elif result != "created":
                self._error(500, "upload-test block could not be stored")
            else:
                response_headers = {"Location": urlsplit(self.path).path}
                if self.headers.get("Origin") == self.allowed_origin:
                    response_headers["Access-Control-Expose-Headers"] = "Location"
                self._json(201, {"created": True}, extra=response_headers)
            return

        result = self.preview_state.append_upload_block(relative_segments, raw)
        if result == "missing":
            self._error(404, "upload-test append target does not exist")
        elif result == "unsafe":
            self._error(400, "upload-test path is unsafe")
        elif result == "too-large":
            self._error(413, "upload-test block exceeds 5 MiB")
        elif result == "uncertain":
            self._error(500, "upload-test append result may be partial; verify remote size before retrying")
        else:
            self.send_response(204)
            self.send_header("Content-Length", "0")
            self.send_header("Cache-Control", "no-store")
            origin = self.headers.get("Origin")
            if origin == self.allowed_origin:
                self.send_header("Access-Control-Allow-Origin", self.allowed_origin)
                self.send_header("Vary", "Origin")
            self.end_headers()

    def _route(self, method: str) -> None:
        if not self._origin_allowed(method):
            self._error(403, "origin is not allowed")
            return
        parsed = self._parse_request()
        if parsed is None:
            self._error(400, "invalid API path or query")
            return
        _path, segments, query = parsed

        # Peergos 1.46's sandbox routes these selectors by their slash-terminated
        # prefixes. Accepting a missing slash here hides a production 404.
        selector_segments = segments[1:] if segments[:1] == [UPLOAD_TEST_ROUTE] else segments
        if selector_segments in (["folders"], ["file-picker"]) and not _path.endswith("/"):
            self._error(404, "selector route requires a trailing slash")
            return

        if segments[:1] == [UPLOAD_TEST_ROUTE]:
            if not self.upload_test_enabled:
                self._error(404, "preview upload-test route is disabled")
                return
            self._route_upload_test(method, segments[1:], query)
            return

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
        if self._handle_health("GET"):
            return
        self._route("GET")

    def do_PUT(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler API
        if self._handle_health("PUT"):
            return
        self._route("PUT")

    def do_POST(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler API
        if self._handle_health("POST"):
            return
        self._route("POST")

    def do_OPTIONS(self) -> None:  # noqa: N802 - required for strict CORS preflight
        if self._handle_health("OPTIONS"):
            return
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
        test_route = segments[:1] == [UPLOAD_TEST_ROUTE]
        allowed_headers = {"accept", "content-type"}
        if test_route:
            allowed_headers.update({"range", "x-update-range"})
        if (
            requested_method not in route_methods
            or not requested_headers.issubset(allowed_headers)
            or ("x-update-range" in requested_headers and (not test_route or requested_method != "PATCH"))
            or ("range" in requested_headers and (not test_route or requested_method != "GET"))
        ):
            self._error(403, "CORS preflight request is not allowed")
            return
        allow_methods = ", ".join([*sorted(route_methods), "OPTIONS"])
        allow_headers = ["Accept", "Content-Type"]
        if test_route:
            allow_headers.extend(["Range", "X-Update-Range"])
        headers = {
            "Access-Control-Allow-Methods": allow_methods,
            "Access-Control-Allow-Headers": ", ".join(allow_headers),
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

    def _preflight_methods(self, segments: list[str]) -> set[str] | None:
        """Return methods only for complete, supported route shapes."""
        if segments[:1] == [UPLOAD_TEST_ROUTE]:
            if not self.upload_test_enabled:
                return None
            upload_segments = segments[1:]
            if upload_segments == ["folders"]:
                return {"GET"}
            if (
                len(upload_segments) >= 3
                and upload_segments[0] == "folder"
                and upload_segments[1] == PREVIEW_UPLOAD_GRANT["grantId"]
            ):
                relative = upload_segments[2:]
                if not relative:
                    return {"GET"}
                if not PreviewState._safe_upload_segments(relative):
                    return None
                extension = Path(relative[-1]).suffix.lower()
                if extension in {".mkv", ".mp4"}:
                    return {"GET", "PUT", "PATCH"}
                return {"GET"}
            return None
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
        if self._handle_health("DELETE"):
            return
        self._unsupported_method()

    def do_PATCH(self) -> None:  # noqa: N802
        if self._handle_health("PATCH"):
            return
        self._route("PATCH")

    def do_HEAD(self) -> None:  # noqa: N802
        if self._handle_health("HEAD"):
            return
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
        upload_test_enabled: bool,
    ) -> None:
        super().__init__(address, PreviewAPIHandler)
        self.preview_state = state
        self.allowed_origin = allowed_origin
        self.api_base_path = api_base_path
        self.upload_test_enabled = upload_test_enabled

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
    upload_test_enabled: bool = False,
) -> PreviewAPIServer:
    """Build an API-only server; tests should pass an explicit temporary state dir."""
    if not isinstance(host, str) or not host.strip():
        raise ValueError("host must be a non-empty interface address")
    if not isinstance(port, int) or not 0 <= port <= 65535:
        raise ValueError("port must be between 0 and 65535")
    if not isinstance(upload_test_enabled, bool):
        raise ValueError("upload_test_enabled must be a bool")
    configured_origin = validate_origin(
        DEFAULT_ALLOWED_ORIGIN if allowed_origin is None else allowed_origin,
        "API UI origin",
    )
    configured_path = validate_api_base_path(
        API_PREFIX if api_base_path is None else api_base_path
    )
    state = PreviewState(state_dir)
    try:
        return PreviewAPIServer((host, port), state, configured_origin, configured_path, upload_test_enabled)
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
    parser.add_argument("--clear-upload-test-state", action="store_true")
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
        upload_test_enabled=values["PREVIEW_UPLOAD_TEST_ENABLED"] == "true",
    )
    return parser.parse_args(arguments)


def main(argv: list[str] | None = None) -> int:
    args = config_from_env(argv)
    if args.clear_upload_test_state:
        if not args.state_dir:
            print("Cannot clear preview upload tests without PREVIEW_API_STATE_DIR or --state-dir.", file=sys.stderr)
            return 2
        try:
            clear_upload_test_storage(args.state_dir)
        except (OSError, ValueError) as error:
            print(f"Cannot clear isolated preview upload-test storage: {error}", file=sys.stderr)
            return 2
        print("Isolated preview upload-test storage cleared.", flush=True)
        return 0
    server = make_api_server(
        args.host,
        args.port,
        args.state_dir,
        args.allowed_origin,
        args.api_base_path,
        args.upload_test_enabled,
    )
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
