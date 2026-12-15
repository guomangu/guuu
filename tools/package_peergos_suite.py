#!/usr/bin/env python3
"""Build one allowlisted, importable GUUU Peergos Custom App suite."""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
import re
import shutil
import sys
from pathlib import Path, PurePosixPath
from typing import Any
from urllib.parse import unquote, urlsplit


PROJECT_ROOT = Path(__file__).resolve().parents[1]
TOOLS_ROOT = Path(__file__).resolve().parent
if str(TOOLS_ROOT) not in sys.path:
    sys.path.insert(0, str(TOOLS_ROOT))

import build_public_media_config  # noqa: E402
import package_peergos_apps as app_bundle  # noqa: E402


SUITE_DIR = "peergos-guuu-suite"
SUITE_FILES = (
    "peergos-app.json",
    "assets/index.html",
    "assets/css/app.css",
    "assets/js/app.js",
    "assets/js/modules.js",
    "assets/js/native-navigation.js",
    "assets/css/native-navigation.css",
)
# Only these modules are distributed in the active suite. The individual app
# packager retains the historical modules for independent releases.
MODULES = ("peergos-mediacenter", "peergos-comic-reader")
SUITE_PERMISSIONS = frozenset({"READ_CHOSEN_FOLDER", "STORE_APP_DATA"})
SUITE_EXTENSIONS = frozenset({
    "aac", "avi", "cbz", "flac", "m4a", "m4b", "m4v", "mkv",
    "mov", "mp3", "mp4", "ogg", "opus", "wav", "webm", "zip",
})
SUITE_FILE_TYPES = frozenset({"audio", "video"})
SUITE_MIME_TYPES = frozenset()
MAX_SUITE_BYTES = 1024 * 1024 * 1024
DISPLAY_NAME = "Peergos_GUUU"


class BundleError(ValueError):
    """Safe validation or packaging failure suitable for CLI output."""


def _regular(path: Path) -> bool:
    try:
        return path.is_file() and not path.is_symlink()
    except OSError:
        return False


def _safe_file(path: Path, root: Path) -> bool:
    if not _regular(path):
        return False
    try:
        path.relative_to(root)
    except ValueError:
        return False
    return not app_bundle._has_symlink(path, root)


def _path_has_symlink_component(path: Path) -> bool:
    absolute = Path(os.path.abspath(path))
    current = Path(absolute.anchor)
    for part in absolute.parts[1:]:
        current /= part
        if current.is_symlink():
            return True
    return False


def _digest(path: Path) -> str:
    hasher = hashlib.sha256()
    try:
        with path.open("rb") as stream:
            for block in iter(lambda: stream.read(1024 * 1024), b""):
                hasher.update(block)
    except OSError:
        raise BundleError("An allowlisted source file could not be read.") from None
    return hasher.hexdigest()


def _load_suite_manifest(path: Path) -> dict[str, Any]:
    try:
        data = app_bundle._manifest(path)
    except app_bundle.BundleError as error:
        raise BundleError(str(error)) from None
    if data.get("schemaVersion") != 1 or data.get("displayName") != DISPLAY_NAME:
        raise BundleError("The unified app manifest has an unexpected schema or display name.")
    if data.get("launchable") is not True or data.get("folderAction") is not True or data.get("libraryFolders") is not True:
        raise BundleError("The unified app must be launchable and support folder and library launches.")
    for field, maximum in (("version", 40), ("description", 100), ("author", 32)):
        value = data.get(field)
        if not isinstance(value, str) or not value.strip() or len(value) > maximum:
            raise BundleError(f"The unified app manifest field {field} is missing or too long.")
    if not re.fullmatch(r"\d+\.\d+\.\d+-[A-Za-z0-9._-]+", data["version"]):
        raise BundleError("The unified app version does not match the reviewed manifest format.")
    if not re.fullmatch(r"[A-Za-z0-9._-]{1,25}", DISPLAY_NAME):
        raise BundleError("The unified app display name is not supported by the Peergos manifest contract.")

    permissions = data.get("permissions")
    if (not isinstance(permissions, list) or not all(isinstance(item, str) for item in permissions)
            or len(permissions) != len(set(permissions)) or frozenset(permissions) != SUITE_PERMISSIONS):
        raise BundleError("The unified app must request exactly the permissions used by its active modules.")
    extensions = data.get("fileExtensions")
    if (not isinstance(extensions, list) or not all(
            isinstance(item, str) and re.fullmatch(r"[a-z0-9][a-z0-9.+-]{0,20}", item) for item in extensions)
            or len(extensions) != len(set(extensions)) or frozenset(extensions) != SUITE_EXTENSIONS):
        raise BundleError("The unified app file extensions do not match the reviewed union of module extensions.")
    mime_types = data.get("mimeTypes", [])
    if (not isinstance(mime_types, list) or not all(isinstance(item, str) and "/" in item for item in mime_types)
            or len(mime_types) != len(set(mime_types))
            or frozenset(mime_types) != SUITE_MIME_TYPES):
        raise BundleError("The unified app MIME types do not match the reviewed module union.")
    file_types = data.get("fileTypes")
    if (not isinstance(file_types, list) or not all(
            isinstance(item, str) and item in {"audio", "image", "text", "video"} for item in file_types)
            or len(file_types) != len(set(file_types)) or frozenset(file_types) != SUITE_FILE_TYPES):
        raise BundleError("The unified app fileTypes do not match the reviewed union of module types.")
    new_extensions = data.get("newFileExtensions", [])
    if new_extensions != []:
        raise BundleError("The active suite must not register additional new-file actions.")
    return data


def _local_target(source: Path, value: str, root: Path) -> Path | None:
    value = value.strip()
    if not value or value.startswith(("#", "data:", "blob:", "mailto:", "tel:")):
        return None
    parsed = urlsplit(value)
    if value.startswith("//") or parsed.scheme.lower() in {"http", "https"}:
        raise BundleError("The suite shell contains an external asset URL.")
    if parsed.scheme or parsed.netloc:
        raise BundleError("The suite shell contains an unsupported URI scheme.")
    path = unquote(parsed.path)
    if not path:
        return None
    if "\\" in path or "\x00" in path:
        raise BundleError("A suite asset reference contains invalid characters.")
    lexical = root / path.lstrip("/") if path.startswith("/") else source.parent / PurePosixPath(path)
    lexical = Path(os.path.abspath(lexical))
    try:
        lexical.relative_to(root)
    except ValueError:
        raise BundleError("A suite asset reference escapes the app directory.") from None
    if app_bundle._has_symlink(lexical, root):
        raise BundleError("A suite asset reference traverses a symlink.")
    resolved = lexical.resolve(strict=False)
    try:
        resolved.relative_to(root.resolve())
    except ValueError:
        raise BundleError("A suite asset reference escapes the app directory.") from None
    return resolved


def _check_local_ref(source: Path, value: str, root: Path, allowed: set[str]) -> None:
    target = _local_target(source, value, root)
    if target is None:
        return
    relative = target.relative_to(root.resolve()).as_posix()
    if relative not in allowed or not _safe_file(target, root.resolve()):
        raise BundleError("A suite shell references a missing or non-allowlisted local file.")


def _validate_suite_assets(root: Path, manifest: dict[str, Any], files: tuple[str, ...]) -> None:
    import html.parser as html_parser

    html_path = root / "assets/index.html"
    if not _safe_file(html_path, root):
        raise BundleError("The unified app entry point is missing or unsafe.")
    try:
        html_content = html_path.read_text(encoding="utf-8")
    except (OSError, UnicodeError):
        raise BundleError("The unified app entry point must be UTF-8.") from None
    if "<html" not in html_content.lower() or "<body" not in html_content.lower():
        raise BundleError("The unified app entry point must be a complete HTML document.")

    class Refs(html_parser.HTMLParser):
        def __init__(self) -> None:
            super().__init__(convert_charrefs=True)
            self.refs: list[str] = []
            self.inline_css: list[str] = []
            self.in_style = False
            self.has_base = False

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

        def handle_endtag(self, tag: str) -> None:
            if tag.lower() == "style":
                self.in_style = False

        def handle_data(self, data: str) -> None:
            if self.in_style:
                self.inline_css.append(data)

    parser = Refs()
    parser.feed(html_content)
    if parser.has_base:
        raise BundleError("A base element makes suite-relative asset resolution ambiguous.")
    allowed = set(files)
    for reference in parser.refs:
        _check_local_ref(html_path, reference, root, allowed)

    css_url = re.compile(r"url\(\s*(['\"]?)(.*?)\1\s*\)", re.I | re.S)
    css_import = re.compile(r"@import\s+(?:url\(\s*)?(['\"])(.*?)\1\s*\)?", re.I)
    for source_css in (root / "assets/css/app.css", root / "assets/css/native-navigation.css"):
        try:
            contents = source_css.read_text(encoding="utf-8")
        except (OSError, UnicodeError):
            raise BundleError("The suite stylesheet must be UTF-8.") from None
        references = [match.group(2) for match in css_url.finditer(contents)]
        references.extend(match.group(2) for match in css_import.finditer(contents))
        for reference in references:
            _check_local_ref(source_css, reference, root, allowed)
    for css in parser.inline_css:
        references = [match.group(2) for match in css_url.finditer(css)]
        references.extend(match.group(2) for match in css_import.finditer(css))
        for reference in references:
            _check_local_ref(html_path, reference, root, allowed)

    imports = (
        re.compile(r"\bimport\s+(?:[^'\"]+?\s+from\s+)?['\"]([^'\"]+)['\"]"),
        re.compile(r"\bimport\s*\(\s*['\"]([^'\"]+)['\"]\s*\)"),
        re.compile(r"\bimportScripts\s*\(\s*['\"]([^'\"]+)['\"]\s*\)"),
        re.compile(r"\bnew\s+URL\s*\(\s*['\"]([^'\"]+)['\"]\s*,\s*import\.meta\.url\s*\)"),
    )
    external_network = re.compile(
        r"(?:\bfetch|\bimportScripts|\bEventSource|\bWebSocket|\bWorker|\bSharedWorker)"
        r"\s*\(\s*['\"](?:https?://|//)[^'\"]+['\"]"
        r"|\.open\s*\(\s*['\"][A-Z]+['\"]\s*,\s*['\"](?:https?://|//)[^'\"]+['\"]", re.I)
    for rel in ("assets/js/app.js", "assets/js/modules.js", "assets/js/native-navigation.js"):
        source = root / rel
        try:
            content = source.read_text(encoding="utf-8")
        except (OSError, UnicodeError):
            raise BundleError("The suite JavaScript entry points must be UTF-8.") from None
        if external_network.search(content):
            raise BundleError("The suite JavaScript contains a hard-coded external network request.")
        references = [match.group(1) for pattern in imports for match in pattern.finditer(content)]
        for pattern in imports[:2]:
            for match in pattern.finditer(content):
                if not match.group(1).startswith(("./", "../", "/", "http:", "https:", "data:")):
                    raise BundleError("Bare ES module dependencies are not allowed in the suite.")
        for reference in references:
            _check_local_ref(source, reference, root, allowed)

    modules_file = root / "assets/js/modules.js"
    modules_source = modules_file.read_text(encoding="utf-8")
    for source in (modules_source, (root / "assets/js/native-navigation.js").read_text(encoding="utf-8")):
        ids = set(re.findall(r"""['"](peergos-[a-z0-9-]+)['"]""", source))
        if ids != set(MODULES):
            raise BundleError("The suite module map and navigation must contain exactly the active modules.")
    if "modules/" not in modules_source or "assets/index.html" not in modules_source:
        raise BundleError("The suite module map must resolve each local module entry point.")
    if manifest.get("appIcon") is not None:
        icon = manifest["appIcon"]
        if not isinstance(icon, str):
            raise BundleError("The suite appIcon must be a local path string.")
        _check_local_ref(root / "assets/index.html", icon, root, allowed)


def _public_config(source_root: Path) -> str:
    env_example = source_root / ".env.example"
    if not _safe_file(env_example, source_root):
        raise BundleError("The tracked .env.example is missing or unsafe.")
    try:
        values = build_public_media_config.load_public_limits(env_example)
        return build_public_media_config.render_javascript(values)
    except (OSError, UnicodeError, SyntaxError, ValueError, KeyError, TypeError):
        raise BundleError("Public media settings could not be generated from the tracked .env.example.") from None


def _copy_verified(source: Path, target: Path, expected_digest: str, root: Path) -> None:
    if not _safe_file(source, root):
        raise BundleError("An allowlisted source changed or became unsafe during packaging.")
    try:
        contents = source.read_bytes()
    except OSError:
        raise BundleError("An allowlisted source changed or became unreadable during packaging.") from None
    if hashlib.sha256(contents).hexdigest() != expected_digest:
        raise BundleError("An allowlisted source changed during packaging; no bundle was certified.")
    target.parent.mkdir(parents=True, exist_ok=True, mode=0o755)
    try:
        target.write_bytes(contents)
        target.chmod(0o644)
    except OSError:
        raise BundleError("Filesystem error while writing a staged application file.") from None


def build_bundle(source_root: Path, output_dir: Path) -> dict[str, object]:
    """Stage a single importable Peergos app under a new explicit output dir."""
    project_source = Path(source_root).expanduser()
    if _path_has_symlink_component(project_source):
        raise BundleError("The source project path cannot contain symbolic links.")
    project = project_source.resolve()
    output = Path(output_dir).expanduser()
    if not project.is_dir() or output.name in {"", ".", ".."}:
        raise BundleError("Choose a valid source root and explicit new output directory.")
    if _path_has_symlink_component(output.parent):
        raise BundleError("The output parent path cannot contain symbolic links.")
    parent = output.parent.resolve()
    if not parent.is_dir():
        raise BundleError("The output directory's parent must already exist.")
    destination = parent / output.name
    if destination.exists() or destination.is_symlink():
        raise BundleError("Output path already exists; choose a new path. Existing contents are never overwritten.")
    try:
        if destination.is_relative_to(project):
            raise BundleError("Choose an output directory outside the project source tree.")
    except AttributeError:
        if os.path.commonpath((str(destination), str(project))) == str(project):
            raise BundleError("Choose an output directory outside the project source tree.")

    suite_source = project / SUITE_DIR
    if suite_source.is_symlink() or not suite_source.is_dir():
        raise BundleError("The unified app source directory is missing or unsafe.")
    root_files: dict[str, str] = {}
    total_bytes = 0
    for relative in SUITE_FILES:
        source = suite_source / relative
        if not _safe_file(source, suite_source):
            raise BundleError(f"The unified app is missing or has an unsafe allowlisted file: {relative}.")
        size = source.stat().st_size
        if size > app_bundle.MAX_FILE_BYTES:
            raise BundleError("A unified app file exceeds the 64 MiB size limit.")
        total_bytes += size
        root_files[relative] = _digest(source)
    manifest = _load_suite_manifest(suite_source / "peergos-app.json")
    try:
        _validate_suite_assets(suite_source, manifest, SUITE_FILES)
    except app_bundle.BundleError as error:
        raise BundleError(str(error)) from None

    module_files: dict[str, dict[str, str]] = {}
    for module in MODULES:
        module_root = project / module
        try:
            validated = app_bundle.validate_app(module, module_root)
        except app_bundle.BundleError as error:
            raise BundleError(f"{module}: {error}") from None
        selected: dict[str, str] = {}
        for relative_path in validated:
            relative = relative_path.as_posix()
            if relative == "peergos-app.json":
                continue  # only the suite manifest is installed by Peergos
            source = module_root / relative
            if not _safe_file(source, module_root):
                raise BundleError(f"{module}: a source changed or is unsafe: {relative}.")
            size = source.stat().st_size
            if size > app_bundle.MAX_FILE_BYTES:
                raise BundleError(f"{module}: an allowlisted file exceeds 64 MiB.")
            total_bytes += size
            selected[relative] = _digest(source)
        module_files[module] = selected

    guide = project / "PEERGOS_SUITE_INSTALL.md"
    if not _safe_file(guide, project):
        raise BundleError("PEERGOS_SUITE_INSTALL.md is missing or unsafe.")
    try:
        guide_bytes = guide.read_bytes()
    except OSError:
        raise BundleError("Installation guide could not be read.") from None
    media_config = _public_config(project)
    media_config_bytes = media_config.encode("utf-8")
    generated_assets = [
        (module, app_bundle.GENERATED_ASSETS[module])
        for module in MODULES if module in app_bundle.GENERATED_ASSETS
    ]
    for module, generated_path in generated_assets:
        relative = generated_path
        module_files[module][relative] = hashlib.sha256(media_config_bytes).hexdigest()
        total_bytes += len(media_config_bytes)
    if total_bytes > MAX_SUITE_BYTES:
        raise BundleError("The complete suite exceeds the 1 GiB package size limit.")

    app_dir = destination / "upload" / SUITE_DIR
    try:
        destination.mkdir(mode=0o755)
        app_dir.mkdir(parents=True, mode=0o755)
        for relative, expected in root_files.items():
            _copy_verified(suite_source / relative, app_dir / relative, expected, suite_source)
        for module, files in module_files.items():
            source_root_module = project / module
            for relative, expected in files.items():
                target_rel = f"assets/modules/{module}/{relative}"
                if relative.endswith("media-limits.generated.js") and relative not in app_bundle.APP_FILES[module]:
                    target = app_dir / target_rel
                    target.parent.mkdir(parents=True, exist_ok=True, mode=0o755)
                    target.write_bytes(media_config_bytes)
                    target.chmod(0o644)
                    continue
                _copy_verified(source_root_module / relative, app_dir / target_rel, expected, source_root_module)

            # A native module is the sandbox's direct document. Attach the
            # bridge to each packaged entry point without changing the
            # standalone module sources or copying unreviewed files.
            entry = app_dir / f"assets/modules/{module}/assets/index.html"
            try:
                html = entry.read_text(encoding="utf-8")
                if html.count("</head>") != 1:
                    raise BundleError("A module entry point must contain one closing head tag.")
                additions = (
                    '  <link rel="stylesheet" href="css/native-navigation.css">\n'
                    '  <script defer src="js/native-navigation.js"></script>\n'
                )
                entry.write_text(html.replace("</head>", additions + "</head>", 1), encoding="utf-8", newline="\n")
            except (OSError, UnicodeError):
                raise BundleError("A module entry point could not be prepared.") from None
            for relative in ("assets/js/native-navigation.js", "assets/css/native-navigation.css"):
                module_relative = relative.removeprefix("assets/")
                _copy_verified(suite_source / relative,
                               app_dir / f"assets/modules/{module}/assets/{module_relative}",
                               root_files[relative], suite_source)

        app_files = sorted(path for path in app_dir.rglob("*") if path.is_file())
        inventory_lines = []
        for path in app_files:
            digest = _digest(path)
            inventory_lines.append(f"{digest}  {path.relative_to(destination).as_posix()}\n")
        (destination / "SHA256SUMS.txt").write_text("".join(inventory_lines), encoding="utf-8", newline="\n")
        (destination / "INSTALLATION.md").write_bytes(guide_bytes)
        (destination / "INSTALLATION.md").chmod(0o644)
        (destination / "SHA256SUMS.txt").chmod(0o644)
    except BundleError:
        raise
    except OSError:
        # A partial directory remains visible for explicit inspection/removal.
        raise BundleError("Filesystem error while writing the new staging directory.") from None
    return {
        "output_dir": destination,
        "app_dir": app_dir,
        "file_count": len(app_files),
        "module_count": len(MODULES),
        "modules": list(MODULES),
        "sha256_inventory": destination / "SHA256SUMS.txt",
        "installation_guide": destination / "INSTALLATION.md",
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Validate and stage one GUUU Peergos Custom App suite without network access.",
        epilog="--output-dir must be new. Upload only upload/peergos-guuu-suite; existing files are never erased.")
    parser.add_argument("--output-dir", type=Path, required=True, metavar="NEW_DIRECTORY",
                        help="explicit new package directory; its parent must already exist")
    args = parser.parse_args(argv)
    try:
        result = build_bundle(PROJECT_ROOT, args.output_dir)
    except BundleError as error:
        print(f"Peergos unified app bundle failed: {error}", file=sys.stderr)
        return 2
    print(f"Prepared one app with {result['module_count']} modules: {result['app_dir']}")
    print(f"Hashed {result['file_count']} app files (see {result['sha256_inventory']}).")
    print(f"Installation guide: {result['installation_guide']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
