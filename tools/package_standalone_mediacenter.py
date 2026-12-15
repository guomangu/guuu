#!/usr/bin/env python3
"""Package the stock Peergos Media Center without network or implicit files."""

from __future__ import annotations

import argparse
import hashlib
from html.parser import HTMLParser
import json
import os
from pathlib import Path, PurePosixPath
import re
import struct
import sys
from urllib.parse import unquote, urlsplit
import zipfile


ROOT = Path(__file__).resolve().parents[1]
STANDALONE = "standalone/peergos-mediacenter"
# Only these legacy files are copied. Everything else is maintained independently.
SOURCES = {
    "peergos-app.json": STANDALONE + "/peergos-app.json",
    "assets/icon.png": STANDALONE + "/assets/icon.png",
    "assets/THIRD_PARTY_NOTICES.md": STANDALONE + "/THIRD_PARTY_NOTICES.md",
    "assets/index.html": STANDALONE + "/assets/index.html",
    "assets/css/app.css": STANDALONE + "/assets/css/app.css",
    "assets/js/app.js": STANDALONE + "/assets/js/app.js",
    "assets/js/audio-tags.js": STANDALONE + "/assets/js/audio-tags.js",
    "assets/js/catalog.js": STANDALONE + "/assets/js/catalog.js",
    "assets/js/peergos-client.js": "peergos-mediacenter/assets/js/peergos-client.js",
    "assets/js/scanner.js": "peergos-mediacenter/assets/js/scanner.js",
}
MAX_FILE_BYTES = 4 * 1024 * 1024
MAX_PACKAGE_BYTES = 16 * 1024 * 1024
PERMISSIONS = {"STORE_APP_DATA", "READ_CHOSEN_FOLDER"}


class PackageError(ValueError):
    """The source or destination does not meet the standalone package contract."""


def _unique_pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise PackageError("Duplicate manifest key.")
        result[key] = value
    return result


def _source_bytes(root: Path, relative: str) -> bytes:
    current = root
    for part in PurePosixPath(relative).parts:
        current /= part
        if current.is_symlink():
            raise PackageError("A source path contains a symbolic link.")
    if not current.is_file() or current.stat().st_size > MAX_FILE_BYTES:
        raise PackageError("A required source file is missing or too large: " + relative)
    with current.open("rb") as stream:
        data = stream.read(MAX_FILE_BYTES + 1)
    if len(data) > MAX_FILE_BYTES:
        raise PackageError("A required source file is too large: " + relative)
    return data


def _manifest(data: bytes) -> dict:
    try:
        value = json.loads(data.decode("utf-8"), object_pairs_hook=_unique_pairs)
    except (UnicodeError, json.JSONDecodeError):
        raise PackageError("Invalid UTF-8 JSON manifest.") from None
    fields = {"schemaVersion", "displayName", "version", "author", "description", "launchable",
              "folderAction", "libraryFolders", "appIcon", "fileExtensions", "fileTypes", "permissions"}
    if not isinstance(value, dict) or set(value) != fields:
        raise PackageError("Unexpected manifest fields.")
    if type(value["schemaVersion"]) is not int or value["schemaVersion"] != 1:
        raise PackageError("Unsupported manifest schema.")
    if value["displayName"] != "GUUU_Media_Center" or value["appIcon"] != "icon.png":
        raise PackageError("Unexpected app identity or icon.")
    if not isinstance(value["version"], str) or not re.fullmatch(r"\d+\.\d+\.\d+-[A-Za-z0-9._-]+", value["version"]):
        raise PackageError("Invalid version.")
    for key, maximum in (("author", 32), ("description", 100), ("version", 40)):
        if not isinstance(value[key], str) or not value[key].strip() or len(value[key]) > maximum:
            raise PackageError("Invalid manifest field: " + key)
    if any(value[key] is not True for key in ("launchable", "folderAction", "libraryFolders")):
        raise PackageError("The app must support launch and library folders.")
    permissions = value["permissions"]
    if not isinstance(permissions, list) or len(permissions) != 2 or not all(isinstance(p, str) for p in permissions) or set(permissions) != PERMISSIONS:
        raise PackageError("Unexpected permissions.")
    for key in ("fileExtensions", "fileTypes"):
        items = value[key]
        if (not isinstance(items, list) or not items or not all(isinstance(i, str) for i in items)
                or len(items) != len(set(items))):
            raise PackageError("Invalid associations: " + key)
    if (any(not re.fullmatch(r"[a-z0-9]{1,10}", ext) for ext in value["fileExtensions"])
            or set(value["fileTypes"]) != {"audio", "video"}):
        raise PackageError("Invalid media associations.")
    return value


class _References(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.refs = []
        self.document_tags = []

    def handle_starttag(self, tag, attrs):
        if len(attrs) != len({key for key, _value in attrs}):
            raise PackageError("Duplicate HTML attributes are not permitted.")
        attrs = dict(attrs)
        if tag in {"html", "head", "body"}:
            self.document_tags.append(tag)
        if tag in {"base", "iframe", "object", "embed"}:
            raise PackageError("Unexpected embedded content in the entry page.")
        if any(key.startswith("on") or key in {"srcdoc", "srcset", "style"} for key in attrs):
            raise PackageError("Inline handlers and unreviewed resource attributes are not permitted.")
        if tag == "meta" and (attrs.get("http-equiv") or "").lower() == "refresh":
            raise PackageError("Automatic navigation is not permitted.")
        if tag == "script" and not attrs.get("src"):
            raise PackageError("Inline scripts are not permitted.")
        for key in ("src", "href", "poster", "action", "formaction", "xlink:href", "background"):
            if key in attrs:
                self.refs.append(attrs[key] or "")

    handle_startendtag = handle_starttag


def _check_ref(source: str, ref: str, files: dict[str, bytes]):
    if not ref or ref.startswith("#"):
        return
    try:
        url = urlsplit(ref)
    except ValueError:
        raise PackageError("Malformed asset reference.") from None
    path = unquote(url.path)
    if url.scheme or url.netloc or path.startswith("/") or "\\" in path:
        raise PackageError("External or absolute asset reference.")
    parts = PurePosixPath(path).parts
    if not parts or any(part in {".", ".."} for part in parts):
        raise PackageError("Unsafe asset reference.")
    target = (PurePosixPath(source).parent / path).as_posix()
    if target not in files:
        raise PackageError("Missing packaged asset reference: " + target)


def _validated_files(root: Path) -> tuple[dict[str, bytes], dict]:
    files = {target: _source_bytes(root, source) for target, source in SOURCES.items()}
    if sum(map(len, files.values())) > MAX_PACKAGE_BYTES:
        raise PackageError("Package exceeds the size limit.")
    manifest = _manifest(files["peergos-app.json"])
    icon = files["assets/icon.png"]
    if len(icon) < 33 or not icon.startswith(b"\x89PNG\r\n\x1a\n") or icon[12:16] != b"IHDR":
        raise PackageError("The app icon must be a PNG.")
    width, height = struct.unpack(">II", icon[16:24])
    if not (16 <= width <= 512 and 16 <= height <= 512):
        raise PackageError("The app icon dimensions are invalid.")
    try:
        parser = _References()
        parser.feed(files["assets/index.html"].decode("utf-8"))
        if parser.document_tags != ["html", "head", "body"]:
            raise PackageError("The entry page must be a complete HTML document.")
        for ref in parser.refs:
            _check_ref("assets/index.html", ref, files)
        css = files["assets/css/app.css"].decode("utf-8")
        for match in re.finditer(r"url\(\s*(['\"]?)(.*?)\1\s*\)", css, re.I | re.S):
            _check_ref("assets/css/app.css", match.group(2).strip(), files)
        if re.search(r"@import\b", css, re.I):
            raise PackageError("CSS imports are not permitted.")
    except UnicodeError:
        raise PackageError("HTML and CSS must be UTF-8.") from None
    return files, manifest


def _zip(path: Path, files: dict[str, bytes]):
    # Stored entries make the archive independent of zlib versions.
    with path.open("xb") as stream, zipfile.ZipFile(stream, "w", compression=zipfile.ZIP_STORED) as archive:
        for name, data in sorted(files.items()):
            entry = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, data)


def build(root: Path, output: Path) -> dict[str, Path]:
    root = Path(root).resolve()
    output = Path(output).absolute()
    if not root.is_dir() or output.name in {"", ".", ".."} or not output.parent.is_dir():
        raise PackageError("Choose a new output directory in an existing parent.")
    if any(p.is_symlink() for p in (output, *output.parents)):
        raise PackageError("The output path cannot contain symbolic links.")
    if os.path.lexists(output):
        raise PackageError("The output directory already exists.")
    files, manifest = _validated_files(root)
    guide_data = _source_bytes(root, STANDALONE + "/INSTALL.md")
    stem = "guuu-media-center-" + manifest["version"]
    # Exclusive directory creation prevents replacement of an existing package.
    try:
        output.mkdir()
    except FileExistsError:
        raise PackageError("The output directory already exists.") from None
    folder = output / stem
    folder.mkdir()
    for name, data in sorted(files.items()):
        target = folder / name
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open("xb") as stream:
            stream.write(data)
    archive = output / (stem + ".zip")
    _zip(archive, files)
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    checksum = output / (stem + ".zip.sha256")
    with checksum.open("x", encoding="ascii", newline="\n") as stream:
        stream.write(f"{digest}  {archive.name}\n")
    guide = output / "INSTALL.md"
    with guide.open("xb") as stream:
        stream.write(guide_data)
    return {"folder": folder, "archive": archive, "checksum": checksum, "guide": guide}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", required=True, type=Path, help="new directory for the folder, ZIP and SHA-256")
    args = parser.parse_args()
    try:
        result = build(ROOT, args.output_dir)
    except (PackageError, OSError) as error:
        print("Media Center packaging failed: " + str(error), file=sys.stderr)
        return 2
    for kind, path in result.items():
        print(f"{kind}: {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
