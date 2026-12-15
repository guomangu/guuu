#!/usr/bin/env python3
"""Prepare the separate Cycle 116 app and upstream patch release offline."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import sys
import tempfile
import zipfile
from pathlib import Path

import package_peergos_suite as suite
from apply_peergos_web_ui_patch import PATCH, ROOT, WEB_UI_REV, PEERGOS_REV


REMOVED = (
    "814.ffmpeg.js",
    "ffmpeg-core.js",
    "ffmpeg-core.wasm",
    "ffmpeg.js",
)
SCRIPT = '  <script defer src="vendor/ffmpeg/ffmpeg.js"></script>\n'
RELEASE_VERSION = "1.0.1"
SUSPENDED = """async function processMedia() {
    byId('process').disabled = true;
    byId('progress-text').textContent = 'Traitement suspendu';
    status(CLIP_PROCESSING_SUSPENDED_MESSAGE);
    return false;
  }"""


def compact_clip(app: Path) -> None:
    """Omit unused conversion binaries only while the UI remains suspended."""
    clip = app / "assets/modules/peergos-clip-studio"
    html = clip / "assets/index.html"
    js = clip / "assets/js/app.js"
    html_text = html.read_text(encoding="utf-8")
    js_text = js.read_text(encoding="utf-8")
    if (html_text.count(SCRIPT) != 1
            or len(re.findall(r"\bensureFFmpeg\s*\(", js_text)) != 1
            or SUSPENDED not in js_text
            or "addEventListener('click', processMedia)" not in js_text
            or 'id="process" class="button primary process-button" type="button" disabled' not in html_text):
        raise ValueError("Clip Studio is no longer demonstrably suspended; review its dependencies.")
    vendor = clip / "assets/vendor/ffmpeg"
    for name in REMOVED:
        if not (vendor / name).is_file() or (vendor / name).is_symlink():
            raise ValueError("An expected Clip Studio dependency is missing or unsafe.")
    html.write_text(html_text.replace(SCRIPT, ""), encoding="utf-8", newline="\n")
    for name in REMOVED:
        (vendor / name).unlink()
    notices = clip / "THIRD_PARTY_NOTICES.md"
    original = notices.read_text(encoding="utf-8")
    notices.write_text(
        "Cycle 116 : les fichiers JavaScript et WebAssembly FFmpeg sont omis du paquet "
        "de production. La conversion dans le navigateur reste suspendue. Les licences "
        "et les références du code source sont conservées ci-dessous. Le traitement "
        "CLI reste manuel, avec `python3 ingest-media.py clip --help`.\n\n" + original,
        encoding="utf-8", newline="\n",
    )


def digest(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def update_manifest_version(app: Path) -> None:
    """Publish the compact suite as an update with the same Peergos identity."""
    path = app / "peergos-app.json"
    manifest = json.loads(path.read_text(encoding="utf-8"))
    if manifest.get("displayName") != "Peergos_GUUU" or manifest.get("version") != "1.0.0-cycle113":
        raise ValueError("The suite identity or source version changed; review the release version.")
    manifest["version"] = RELEASE_VERSION
    path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")


def build_release(output: Path, *, archive: bool = False) -> Path:
    output = Path(os.path.abspath(output.expanduser()))
    if (suite._path_has_symlink_component(output) or output.exists()
            or not output.parent.is_dir() or output.is_relative_to(ROOT)):
        raise ValueError("Choose a new directory outside the source tree, with an existing parent.")
    zip_path = output.with_name(output.name + ".zip")
    zip_hash = zip_path.with_name(zip_path.name + ".sha256")
    if archive and (zip_path.exists() or zip_path.is_symlink() or zip_hash.exists() or zip_hash.is_symlink()):
        raise ValueError("The archive or its checksum already exists.")
    required = (
        (PATCH, Path("integrations/peergos-web-ui/cycle116.patch")),
        (ROOT / "tools/apply_peergos_web_ui_patch.py", Path("tools/apply_peergos_web_ui_patch.py")),
        (ROOT / "BUILD_AND_ROLLBACK_CYCLE116.md", Path("BUILD_AND_ROLLBACK.md")),
    )
    for source, _ in required:
        if not suite._safe_file(source, ROOT) or not source.stat().st_size:
            raise ValueError("A required Cycle 116 release file is missing or unsafe.")
    with tempfile.TemporaryDirectory(prefix="guuu-cycle116-", dir=output.parent) as temp:
        payload = Path(temp) / "release"
        suite.build_bundle(ROOT, payload)
        app = payload / "upload/peergos-guuu-suite"
        update_manifest_version(app)
        compact_clip(app)
        for source, relative in required:
            target = payload / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, target)
        (payload / "RELEASE.txt").write_text(
            f"GUUU Cycle 116\nweb-ui {WEB_UI_REV}\nPeergos {PEERGOS_REV}\n"
            "Application Peergos_GUUU, conversion FFmpeg navigateur suspendue.\n",
            encoding="utf-8", newline="\n",
        )
        inventory = payload / "SHA256SUMS.txt"
        inventory.unlink()
        files = sorted(path for path in payload.rglob("*") if path.is_file())
        inventory.write_text("".join(
            f"{digest(path)}  {path.relative_to(payload).as_posix()}\n" for path in files
        ), encoding="utf-8", newline="\n")
        shutil.copytree(payload, output)
    if archive:
        # Exclusive creation preserves any existing archive.
        with zipfile.ZipFile(zip_path, "x", compression=zipfile.ZIP_STORED) as target:
            for path in sorted(p for p in output.rglob("*") if p.is_file()):
                info = zipfile.ZipInfo(f"guuu-cycle116-release/{path.relative_to(output).as_posix()}", (1980, 1, 1, 0, 0, 0))
                info.external_attr = 0o100644 << 16
                with path.open("rb") as src, target.open(info, "w") as dst:
                    shutil.copyfileobj(src, dst, 1024 * 1024)
        with zip_hash.open("x", encoding="utf-8", newline="\n") as stream:
            stream.write(f"{digest(zip_path)}  {zip_path.name}\n")
    return output


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", required=True, type=Path, help="new directory outside the source tree")
    parser.add_argument("--zip", action="store_true", help="also create a deterministic ZIP and checksum")
    args = parser.parse_args(argv)
    try:
        output = build_release(args.output_dir, archive=args.zip)
    except (ValueError, OSError, suite.BundleError, zipfile.BadZipFile) as error:
        print(f"Cycle 116 packaging failed. {error}", file=sys.stderr)
        return 2
    print(f"Cycle 116 release prepared at {output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
