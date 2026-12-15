#!/usr/bin/env python3
"""Inventory the pinned public Peergos examples without copying their code."""
import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import subprocess

REVISION = "0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7"
CANDIDATES = {
    "M01": "vlc.js", "M02": "webamp", "M04": "album", "M05": "photoroll",
    "M07": "img-viewer", "M09": "mini-photo-editor", "M11": "exiftool",
    "M15": "device-capture", "M16": "weboffice", "M17": "doc-viewer",
    "M20": "pandoc", "M21": "file2pdf", "M24": "ebookreader",
    "M28": "projectify", "M33": "drawio", "M37": "calculator",
    "M38": "forum", "M39": "chat", "M40": "email", "M41": "address-book",
    "M42": "passwords", "M43": "chess", "M47": "doom", "M48": "chat-api",
    "M49": "file-picker", "M50": "folder-picker",
}
TEXT = {".js", ".mjs", ".html", ".css", ".json", ".txt", ".md"}
LICENSE_NAME = re.compile(r"license|licence|notice|copyright|copying", re.I)
URL_HOST = re.compile(rb"https?://([a-z0-9][a-z0-9.-]*[a-z0-9])", re.I)


def git(root, *args):
    return subprocess.check_output(["git", "-C", str(root), *args])


def inventory(root, revision=REVISION, candidates=CANDIDATES):
    root = Path(root).resolve()
    resolved = git(root, "rev-parse", revision + "^{commit}").decode().strip()
    if resolved != revision:
        raise ValueError("A full pinned commit is required.")
    names = list(candidates.values())
    raw = git(root, "ls-tree", "-r", "-z", revision, "--", *names)
    files = {name: [] for name in names}
    hosts = {name: set() for name in names}
    licenses = {name: [] for name in names}
    scanned = {name: 0 for name in names}
    for entry in raw.split(b"\0"):
        if not entry:
            continue
        header, encoded = entry.split(b"\t", 1)
        mode, kind, blob = header.decode().split()
        path = encoded.decode("utf-8")
        parts = PurePosixPath(path).parts
        if mode not in ("100644", "100755") or kind != "blob" or len(parts) < 2 or any(p in (".", "..") for p in parts):
            raise ValueError("Unsupported Git entry: " + path)
        name = parts[0]
        if name not in files:
            raise ValueError("Unexpected candidate.")
        source = root.joinpath(*parts)
        if any(parent.is_symlink() for parent in [source, *source.parents] if parent != root and root in parent.parents) or not source.is_file() or root not in source.resolve().parents:
            raise ValueError("Missing or unsafe checkout file: " + path)
        size = source.stat().st_size
        sha256 = hashlib.sha256()
        git_hash = hashlib.sha1(f"blob {size}\0".encode())
        inspect_text = source.suffix.lower() in TEXT and size <= 4 * 1024 * 1024
        text = bytearray() if inspect_text else None
        with source.open("rb") as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                sha256.update(chunk)
                git_hash.update(chunk)
                if text is not None:
                    text.extend(chunk)
        if git_hash.hexdigest() != blob:
            raise ValueError("Checkout differs from pinned Git blob: " + path)
        relative = "/".join(parts[1:])
        files[name].append({"path": relative, "bytes": size, "sha256": sha256.hexdigest(), "gitBlob": blob})
        if LICENSE_NAME.search(source.name):
            licenses[name].append(relative)
        if text is not None:
            scanned[name] += 1
            hosts[name].update(h.decode("ascii").lower() for h in URL_HOST.findall(text))
    result = {}
    for key, name in candidates.items():
        manifest_path = root / name / "peergos-app.json"
        if not manifest_path.is_file() or not any(f["path"] == "peergos-app.json" for f in files[name]):
            raise ValueError("Manifest missing: " + name)
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        if not isinstance(manifest, dict):
            raise ValueError("Invalid manifest: " + name)
        result[key] = {
            "directory": name,
            "manifest": {field: manifest.get(field) for field in (
                "displayName", "version", "schemaVersion", "permissions", "launchable",
                "folderAction", "libraryFolders", "fileExtensions", "fileTypes", "mimeTypes",
            )},
            "licenseFilePaths": sorted(licenses[name]),
            "textFilesScanned": scanned[name],
            "literalHttpHosts": sorted(hosts[name]),
            "files": sorted(files[name], key=lambda f: f["path"]),
        }
    return {"repository": "https://github.com/Peergos/example-apps", "revision": resolved, "candidates": result}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkout", type=Path, required=True, help="Checkout with all 26 candidate directories present")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    data = inventory(args.checkout)
    args.output.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
