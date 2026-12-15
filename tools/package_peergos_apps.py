#!/usr/bin/env python3
"""Validate and stage GUUU's Peergos apps without network or source writes."""

from __future__ import annotations

import argparse
import hashlib
import html.parser
import json
import os
import re
import shutil
import sys
from pathlib import Path, PurePosixPath
from typing import Any
from urllib.parse import unquote, urlsplit


PROJECT_ROOT = Path(__file__).resolve().parents[1]
BASE = (
    "peergos-app.json", "assets/index.html", "assets/css/app.css",
    "assets/js/app.js", "assets/js/global-nav.js",
)
APP_SPECS: dict[str, tuple[str, frozenset[str], tuple[str, ...]]] = {
    "peergos-mediacenter": ("Peergos_MediaCenter", frozenset({"STORE_APP_DATA", "READ_CHOSEN_FOLDER"}),
        (*BASE, "assets/js/peergos-client.js", "assets/js/media-metadata.js", "assets/js/scanner.js",
         "assets/js/upload-queue.js", "assets/js/upload-session-store.js", "assets/img/tmdb-blue-short.svg",
         "assets/cast-receiver.html", "assets/js/cast-session.js", "assets/js/cast-receiver.js")),
    "peergos-pdf-studio": ("Peergos_PDF_Studio", frozenset({"READ_CHOSEN_FOLDER"}),
        (*BASE, "THIRD_PARTY_NOTICES.md", "assets/js/resource-budget.js", "assets/vendor/pdf-lib.min.js")),
    "peergos-kanban": ("Peergos_Kanban", frozenset({"EDIT_CHOSEN_FILE", "STORE_APP_DATA"}),
        (*BASE, "assets/board.kanban")),
    "peergos-clip-studio": ("Peergos_Clip_Studio", frozenset({"READ_CHOSEN_FOLDER"}), (
        *BASE, "THIRD_PARTY_NOTICES.md", "assets/vendor/ffmpeg/814.ffmpeg.js",
        "assets/vendor/ffmpeg/FFMPEG-CORE-LICENSE.md", "assets/vendor/ffmpeg/FFMPEG-WASM-MIT.txt",
        "assets/vendor/ffmpeg/ffmpeg-core.js", "assets/vendor/ffmpeg/ffmpeg-core.wasm", "assets/vendor/ffmpeg/ffmpeg.js")),
    "peergos-calendar-view": ("Peergos_Agenda", frozenset({"STORE_APP_DATA", "READ_CHOSEN_FOLDER"}), (
        *BASE, "THIRD_PARTY_NOTICES.md", "assets/js/event-color.mjs", "assets/js/media-catalog-client.mjs",
        "assets/js/media-catalog.mjs", "assets/vendor/FULLCALENDAR-CORE-LICENSE.md", "assets/vendor/FULLCALENDAR-LICENSE.md",
        "assets/vendor/ICALJS-LICENSE.txt", "assets/vendor/fullcalendar-locales-all.global.min.js",
        "assets/vendor/fullcalendar.global.min.js", "assets/vendor/ical.min.js")),
    "peergos-podcaster": ("Peergos_Podcaster", frozenset({"READ_CHOSEN_FOLDER", "STORE_APP_DATA"}), BASE),
    "peergos-comic-reader": ("Peergos_Comics", frozenset({"READ_CHOSEN_FOLDER", "STORE_APP_DATA"}), (
        *BASE, "THIRD_PARTY_NOTICES.md", "assets/js/image-limits.js", "assets/js/page-resource-window.js",
        "assets/js/progress-store.js", "assets/js/resource-budget.js", "assets/vendor/jszip.min.js")),
    "peergos-wiki": ("Peergos_Wiki", frozenset({"READ_CHOSEN_FOLDER", "EDIT_CHOSEN_FILE"}), BASE),
}
EXPECTED_APPS = tuple(APP_SPECS)
APP_FILES = {app: spec[2] for app, spec in APP_SPECS.items()}
EXPECTED_DISPLAY_NAMES = {app: spec[0] for app, spec in APP_SPECS.items()}
EXPECTED_PERMISSIONS = {app: spec[1] for app, spec in APP_SPECS.items()}
PERMISSIONS = frozenset({"READ_CHOSEN_FOLDER", "EDIT_CHOSEN_FILE", "STORE_APP_DATA"})
GENERATED_ASSETS = {"peergos-mediacenter": "assets/js/media-limits.generated.js", "peergos-clip-studio": "assets/js/media-limits.generated.js"}
MAX_FILE_BYTES = 64 * 1024 * 1024
MAX_APP_BYTES = 128 * 1024 * 1024


class BundleError(ValueError):
    """Safe user-facing validation or packaging failure."""


def _regular(path: Path) -> bool:
    try:
        return path.is_file() and not path.is_symlink()
    except OSError:
        return False


def _has_symlink(path: Path, root: Path) -> bool:
    """Check lexical path components before resolve() can hide an alias."""
    try:
        relative = path.relative_to(root)
    except ValueError:
        return True
    current = root
    for part in relative.parts:
        current /= part
        if current.is_symlink():
            return True
    return False


def _manifest(path: Path) -> dict[str, Any]:
    if not _regular(path):
        raise BundleError("peergos-app.json is missing or not a regular file.")
    try:
        if path.stat().st_size > 1024 * 1024:
            raise BundleError("peergos-app.json exceeds the size limit.")

        def unique_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
            result: dict[str, Any] = {}
            for key, value in pairs:
                if key in result:
                    raise BundleError("peergos-app.json contains a duplicate key.")
                result[key] = value
            return result

        result = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique_keys)
    except BundleError:
        raise
    except (OSError, UnicodeError, json.JSONDecodeError):
        raise BundleError("peergos-app.json is not valid UTF-8 JSON.") from None
    if not isinstance(result, dict):
        raise BundleError("peergos-app.json must contain a JSON object.")
    return result


def _validate_manifest(app: str, data: dict[str, Any]) -> None:
    name, expected_permissions, _files = APP_SPECS[app]
    if data.get("schemaVersion") != 1 or data.get("displayName") != name or data.get("launchable") is not True:
        raise BundleError(f"{app}: schema, display name, or launchable flag is invalid.")
    for field in ("version", "description", "author"):
        value = data.get(field)
        if not isinstance(value, str) or not value.strip() or len(value) > 500:
            raise BundleError(f"{app}: manifest field {field} is missing or invalid.")
    permissions = data.get("permissions")
    if (not isinstance(permissions, list) or not all(isinstance(item, str) for item in permissions)
            or len(permissions) != len(set(permissions)) or not set(permissions) <= PERMISSIONS
            or frozenset(permissions) != expected_permissions):
        raise BundleError(f"{app}: permissions differ from the reviewed release contract.")
    extensions = data.get("fileExtensions")
    if (not isinstance(extensions, list) or not extensions
            or any(not isinstance(item, str) or not re.fullmatch(r"[a-z0-9][a-z0-9.+-]{0,20}", item) for item in extensions)
            or len(extensions) != len(set(extensions))):
        raise BundleError(f"{app}: fileExtensions are missing or invalid.")
    types = data.get("fileTypes", [])
    if not isinstance(types, list) or any(not isinstance(item, str) or item not in {"audio", "image", "text", "video"} for item in types):
        raise BundleError(f"{app}: fileTypes contain an unsupported value.")
    mime_types = data.get("mimeTypes", [])
    if not isinstance(mime_types, list) or any(not isinstance(item, str) or "/" not in item for item in mime_types):
        raise BundleError(f"{app}: mimeTypes contain an invalid value.")
    for field in ("folderAction", "libraryFolders"):
        if field in data and not isinstance(data[field], bool):
            raise BundleError(f"{app}: {field} must be a boolean.")
    new_types = data.get("newFileExtensions", [])
    if not isinstance(new_types, list) or any(
        not isinstance(item, dict) or set(item) != {"extension", "name"}
        or item["extension"] not in extensions or not isinstance(item["name"], str) or not item["name"].strip()
        for item in new_types
    ):
        raise BundleError(f"{app}: newFileExtensions contain an invalid entry.")


class _HTMLRefs(html.parser.HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.refs: list[str] = []
        self.inline_css: list[str] = []
        self.has_base = False
        self.in_style = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        values = {key.lower(): value or "" for key, value in attrs}
        if tag.lower() == "base":
            self.has_base = True
        if tag.lower() == "style":
            self.in_style = True
        if values.get("style"):
            self.inline_css.append(values["style"])
        if tag.lower() == "script" and values.get("src"):
            self.refs.append(values["src"])
        if tag.lower() == "link" and values.get("href"):
            self.refs.append(values["href"])
        if tag.lower() in {"img", "source", "audio", "video", "track", "iframe"}:
            self.refs.extend(values[key] for key in ("src", "poster") if values.get(key))
            if values.get("srcset"):
                self.refs.extend(item.strip().split()[0] for item in values["srcset"].split(",") if item.strip())
        if tag.lower() == "object" and values.get("data"):
            self.refs.append(values["data"])
        if tag.lower() == "form" and values.get("action"):
            self.refs.append(values["action"])
        if tag.lower() != "a" and values.get("href") and tag.lower() not in {"link"}:
            self.refs.append(values["href"])

    def handle_endtag(self, tag: str) -> None:
        if tag.lower() == "style":
            self.in_style = False

    def handle_data(self, data: str) -> None:
        if self.in_style:
            self.inline_css.append(data)


def _icon_refs(value: Any) -> list[str]:
    refs: list[str] = []
    if isinstance(value, dict):
        for key, child in value.items():
            if key.lower() in {"icon", "iconpath", "iconurl"} and isinstance(child, str):
                refs.append(child)
            elif key.lower() in {"icons", "icon"}:
                refs.extend(_icon_refs(child))
            elif key.lower() == "src" and isinstance(child, str):
                refs.append(child)
    elif isinstance(value, list):
        for child in value:
            refs.extend(_icon_refs(child))
    return refs


def _target(source: Path, value: str, app_root: Path) -> Path | None:
    value = value.strip()
    if not value or value.startswith(("#", "data:", "blob:", "mailto:", "tel:")):
        return None
    parsed = urlsplit(value)
    if value.startswith("//") or parsed.scheme.lower() in {"http", "https"}:
        raise BundleError(f"{app_root.name}: a runtime asset references an external URL.")
    if parsed.scheme or parsed.netloc:
        raise BundleError(f"{app_root.name}: an unsupported URI scheme is used for a runtime asset.")
    path = unquote(parsed.path)
    if not path:
        return None
    if "\\" in path or "\x00" in path:
        raise BundleError(f"{app_root.name}: a runtime asset path contains invalid characters.")
    lexical = (app_root / path.lstrip("/")) if path.startswith("/") else (source.parent / PurePosixPath(path))
    lexical = Path(os.path.abspath(lexical))
    root = Path(os.path.abspath(app_root))
    try:
        relative = lexical.relative_to(root).as_posix()
    except ValueError:
        raise BundleError(f"{app_root.name}: a runtime asset path escapes the app directory.") from None
    if relative != GENERATED_ASSETS.get(app_root.name) and _has_symlink(lexical, root):
        raise BundleError(f"{app_root.name}: a runtime asset path traverses a symlink.")
    resolved = lexical.resolve(strict=False)
    try:
        resolved.relative_to(app_root.resolve())
    except ValueError:
        raise BundleError(f"{app_root.name}: a runtime asset path escapes the app directory.") from None
    return resolved


def _check_ref(source: Path, value: str, root: Path, allowed: set[str]) -> None:
    target = _target(source, value, root)
    if target is None:
        return
    relative = target.relative_to(root.resolve()).as_posix()
    if relative == GENERATED_ASSETS.get(root.name):
        return  # rendered from .env.example into staging, never copied from source
    if not _regular(target) or _has_symlink(target, root.resolve()):
        raise BundleError(f"{root.name}: a referenced local asset is missing or unsafe.")
    if relative not in allowed:
        raise BundleError(f"{root.name}: a referenced local asset is outside the release allowlist.")


def _validate_references(app: str, root: Path, data: dict[str, Any], files: tuple[str, ...]) -> None:
    html_path = root / "assets/index.html"
    if not _regular(html_path) or "assets/index.html" not in files:
        raise BundleError(f"{app}: assets/index.html is required.")
    try:
        text = html_path.read_text(encoding="utf-8")
    except (OSError, UnicodeError):
        raise BundleError(f"{app}: assets/index.html must be UTF-8 text.") from None
    if "<html" not in text.lower() or "<body" not in text.lower():
        raise BundleError(f"{app}: assets/index.html is not a full HTML document.")
    parser = _HTMLRefs()
    parser.feed(text)
    if parser.has_base:
        raise BundleError(f"{app}: a base element makes asset resolution ambiguous.")
    allowed = set(files) | ({GENERATED_ASSETS[app]} if app in GENERATED_ASSETS else set())
    for ref in parser.refs:
        _check_ref(html_path, ref, root, allowed)
    for ref in _icon_refs(data):
        _check_ref(root / "peergos-app.json", ref, root, allowed)

    css_url = re.compile(r"url\(\s*(['\"]?)(.*?)\1\s*\)", re.I | re.S)
    css_import = re.compile(r"@import\s+(?:url\(\s*)?(['\"])(.*?)\1\s*\)?", re.I)
    for css in parser.inline_css:
        refs = [m.group(2) for m in css_url.finditer(css)] + [m.group(2) for m in css_import.finditer(css)]
        for ref in refs:
            _check_ref(html_path, ref, root, allowed)
    imports = (
        re.compile(r"\bimport\s+(?:[^'\"]+?\s+from\s+)?['\"]([^'\"]+)['\"]"),
        re.compile(r"\bimport\s*\(\s*['\"]([^'\"]+)['\"]\s*\)"),
        re.compile(r"\bimportScripts\s*\(\s*['\"]([^'\"]+)['\"]\s*\)"),
        re.compile(r"\bnew\s+URL\s*\(\s*['\"]([^'\"]+)['\"]\s*,\s*import\.meta\.url\s*\)"),
    )
    network = re.compile(
        r"(?:\bfetch|\bimportScripts|\bEventSource|\bWebSocket|\bWorker|\bSharedWorker)"
        r"\s*\(\s*['\"](?:https?://|//)[^'\"]+['\"]"
        r"|\.open\s*\(\s*['\"][A-Z]+['\"]\s*,\s*['\"](?:https?://|//)[^'\"]+['\"]", re.I)
    for rel in files:
        source = root / rel
        if source.suffix.lower() not in {".css", ".js", ".mjs"} or rel.endswith(".min.js"):
            continue
        try:
            content = source.read_text(encoding="utf-8")
        except (OSError, UnicodeError):
            raise BundleError(f"{app}: a runtime text asset is not UTF-8.") from None
        if source.suffix.lower() == ".css":
            refs = [m.group(2) for m in css_url.finditer(content)] + [m.group(2) for m in css_import.finditer(content)]
        else:
            refs = [m.group(1) for pattern in imports for m in pattern.finditer(content)]
            if network.search(content):
                raise BundleError(f"{app}: runtime code contains a hard-coded external network request.")
            for pattern in imports[:2]:
                if any(not m.group(1).startswith(("./", "../", "/", "//", "http:", "https:", "data:"))
                       for m in pattern.finditer(content)):
                    raise BundleError(f"{app}: a bare ES module dependency is not allowed.")
        for ref in refs:
            _check_ref(source, ref, root, allowed)


def validate_app(app_name: str, app_path: Path) -> list[Path]:
    """Validate an app; return its stable allowlisted source file paths."""
    if app_name not in APP_SPECS:
        raise BundleError("Unknown Peergos app name.")
    root = Path(app_path)
    if root.is_symlink() or not root.is_dir():
        raise BundleError(f"{app_name}: app source must be a directory.")
    _name, _permissions, files = APP_SPECS[app_name]
    manifest_path = root / "peergos-app.json"
    if _has_symlink(manifest_path, root):
        raise BundleError(f"{app_name}: manifest path traverses a symlink.")
    data = _manifest(manifest_path)
    _validate_manifest(app_name, data)
    total = 0
    for rel in files:
        path = root / rel
        if not _regular(path) or _has_symlink(path, root):
            raise BundleError(f"{app_name}: allowlisted file {rel} is missing or unsafe.")
        size = path.stat().st_size
        if size > MAX_FILE_BYTES:
            raise BundleError(f"{app_name}: an allowlisted file exceeds 64 MiB.")
        total += size
    if total > MAX_APP_BYTES:
        raise BundleError(f"{app_name}: allowlisted app files exceed 128 MiB.")
    if any(rel.startswith("assets/vendor/") for rel in files) and "THIRD_PARTY_NOTICES.md" not in files:
        raise BundleError(f"{app_name}: vendor assets require a third-party notice.")
    _validate_references(app_name, root, data, files)
    return [Path(rel) for rel in files]


def _public_config() -> str:
    """Use the existing allowlisted generator with .env.example only."""
    generator = PROJECT_ROOT / "tools/build_public_media_config.py"
    try:
        namespace: dict[str, Any] = {"__file__": str(generator), "__name__": "_guuu_public_config"}
        exec(compile(generator.read_text(encoding="utf-8"), str(generator), "exec"), namespace)
        values = namespace["load_public_limits"](PROJECT_ROOT / ".env.example")
        return namespace["render_javascript"](values)
    except (OSError, UnicodeError, SyntaxError, ValueError, KeyError, TypeError):
        raise BundleError("Public app limits could not be generated from the tracked .env.example.") from None


def build_bundle(source_root: Path, output_dir: Path) -> dict[str, object]:
    """Build a bundle beneath a new, explicit output directory; never overwrite."""
    source_root = Path(source_root).resolve()
    output = Path(output_dir).expanduser()
    if not source_root.is_dir() or output.name in {"", ".", ".."}:
        raise BundleError("Choose a valid source root and explicit new output directory.")
    parent = output.parent.resolve()
    if not parent.is_dir():
        raise BundleError("The output directory's parent must already exist.")
    destination = parent / output.name
    if destination.exists() or destination.is_symlink():
        raise BundleError("Output path already exists; choose a new path. Existing contents are never overwritten.")

    validated: dict[str, list[Path]] = {}
    for app in EXPECTED_APPS:
        app_path = source_root / app
        if app_path.is_symlink() or not app_path.is_dir():
            raise BundleError(f"{app}: app directory is missing or unsafe.")
        validated[app] = validate_app(app, app_path)
    guide = PROJECT_ROOT / "PEERGOS_APP_INSTALL.md"
    if not _regular(guide):
        raise BundleError("PEERGOS_APP_INSTALL.md is required to prepare the bundle.")
    try:
        guide_bytes = guide.read_bytes()
    except OSError:
        raise BundleError("Installation guide could not be read.") from None
    config = _public_config()

    try:
        destination.mkdir(mode=0o755)  # exclusive; no cleanup or overwrite on failure
        upload = destination / "upload"
        upload.mkdir(mode=0o755)
        for app in EXPECTED_APPS:
            app_out = upload / app
            app_out.mkdir(mode=0o755)
            for rel in validated[app]:
                source, target = source_root / app / rel, app_out / rel
                if not _regular(source) or _has_symlink(source, source_root / app):
                    raise BundleError(f"{app}: source changed after validation; package was stopped.")
                target.parent.mkdir(parents=True, exist_ok=True, mode=0o755)
                shutil.copyfile(source, target)
                target.chmod(0o644)
            if app in GENERATED_ASSETS:
                target = app_out / GENERATED_ASSETS[app]
                target.parent.mkdir(parents=True, exist_ok=True, mode=0o755)
                target.write_text(config, encoding="utf-8", newline="\n")
                target.chmod(0o644)
        inventory: list[str] = []
        files = sorted(path for path in upload.rglob("*") if path.is_file())
        for path in files:
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            inventory.append(f"{digest}  {path.relative_to(destination).as_posix()}\n")
        (destination / "SHA256SUMS.txt").write_text("".join(inventory), encoding="utf-8", newline="\n")
        (destination / "INSTALLATION.md").write_bytes(guide_bytes)
        (destination / "INSTALLATION.md").chmod(0o644)
    except OSError:
        # A partial directory is retained for explicit inspection/removal.
        raise BundleError("Filesystem error while writing the new staging directory.") from None
    return {"output_dir": destination, "upload_dir": destination / "upload", "apps": list(EXPECTED_APPS),
            "app_count": len(EXPECTED_APPS), "file_count": len(files),
            "sha256_inventory": destination / "SHA256SUMS.txt", "installation_guide": destination / "INSTALLATION.md"}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Validate and stage eight GUUU Peergos apps locally, without network access.",
        epilog="--output-dir must be new. Select an individual upload/<app> folder in Peergos. Existing files are never erased.")
    parser.add_argument("--output-dir", type=Path, required=True, metavar="NEW_DIRECTORY",
                        help="explicit new package directory; its parent must already exist")
    args = parser.parse_args(argv)
    try:
        result = build_bundle(PROJECT_ROOT, args.output_dir)
    except BundleError as error:
        print(f"Peergos app bundle failed: {error}", file=sys.stderr)
        return 2
    print(f"Prepared {result['app_count']} app folders in {result['upload_dir']}.")
    print(f"Hashed {result['file_count']} files (see {result['sha256_inventory']}).")
    print(f"Guide: {result['installation_guide']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
