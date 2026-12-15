#!/usr/bin/env python3
"""Build a local two-module GUUU candidate from the pinned cycle 130 JAR."""
import argparse
import copy
import json
import os
from pathlib import Path
import shutil
import tempfile
import zipfile

import assemble_peergos_cycle129 as previous
import assemble_peergos_cycle130 as cast
import assemble_peergos_native_jar as jar

ROOT = Path(__file__).resolve().parents[1]
INTEGRATION = ROOT / "integrations/peergos-web-ui"
BASE_SHA = "beae3b2a883d4021634ddc0b7a055eb845614acb9f69758029ddbd4d116d2322"
LOADER_SHA = "d965a6490cd32e0fa39904f6dc7dbcf8187b5e53c7e816619e7955d829614df8"
INVENTORY = INTEGRATION / "cycle132-assets.sha256"
LOADER = "webroot/js/peergos.js"
KEPT = ("peergos-mediacenter", "peergos-comic-reader")
RETIRED = (
    "peergos-pdf-studio", "peergos-kanban", "peergos-clip-studio",
    "peergos-calendar-view", "peergos-podcaster", "peergos-wiki",
)
NOTICE_PREFIX = "webroot/apps/guuu-suite-126/notices/"
RETIRED_NOTICES = {
    NOTICE_PREFIX + name for name in ("pdf-studio.md", "clip-studio.md", "calendar-view.md")
}
MODULES_START = (
    "// The installer derives this identity from the suite manifest's displayName.\n"
    "const appName = 'peergos_guuu';\n"
    "const modules = Object.freeze(["
)
MODULES_END = "].map(Object.freeze));"
MODULE_ROWS = (
    "    {id: 'peergos-mediacenter', title: 'Media Center'},",
    "    {id: 'peergos-pdf-studio', title: 'PDF Studio'},",
    "    {id: 'peergos-kanban', title: 'Kanban'},",
    "    {id: 'peergos-clip-studio', title: 'Clip Studio'},",
    "    {id: 'peergos-calendar-view', title: 'Agenda'},",
    "    {id: 'peergos-podcaster', title: 'Podcaster'},",
    "    {id: 'peergos-comic-reader', title: 'Comics & Manga'},",
    "    {id: 'peergos-wiki', title: 'Wiki'},",
)
PATHS_START = "const paths = new Set(["
PATHS_END = "]);\nconst types = Object.freeze({"


def module_block(rows):
    return MODULES_START + "\n" + "\n".join(rows) + "\n" + MODULES_END


def validate_inventory(old, new):
    def module_ids(inventory):
        ids = set()
        for name in inventory:
            if name.startswith("modules/"):
                parts = name.split("/")
                if not (len(parts) >= 4 and parts[2] == "assets" or
                        len(parts) == 3 and parts[2] == "THIRD_PARTY_NOTICES.md"):
                    raise ValueError("Unexpected module asset path.")
                ids.add(parts[1])
        return ids

    if module_ids(old) != set(KEPT + RETIRED) or module_ids(new) != set(KEPT):
        raise ValueError("Unexpected suite module inventory.")
    required = {"index.html", "js/modules.js"}
    required.update(f"modules/{module}/assets/index.html" for module in KEPT)
    required.update(cast.PUBLIC.values())
    if not required.issubset(new):
        raise ValueError("Required suite or cast assets are missing.")
    for name in set(old) - set(new):
        if not any(name.startswith(f"modules/{module}/") for module in RETIRED):
            raise ValueError("Unexpected removal outside retired modules.")


def update_loader(data, old, new):
    text = data.decode("utf-8")
    before = module_block(MODULE_ROWS)
    after = module_block([MODULE_ROWS[i] for i in (0, 6)])
    if text.count(before) != 1 or text.count(PATHS_START) != 1 or text.count(PATHS_END) != 1:
        raise ValueError("Unexpected native suite module or loader.")
    text = text.replace(before, after)
    left = text.index(PATHS_START) + len(PATHS_START)
    right = text.index(PATHS_END, left)
    paths = json.loads("[" + text[left:right] + "]")
    if paths != ["/" + name for name in sorted(old)]:
        raise ValueError("Unexpected original native asset allowlist.")
    entries = "\n" + ",\n".join("  " + json.dumps("/" + name) for name in sorted(new)) + "\n"
    return (text[:left] + entries + text[right:]).encode("utf-8")


def plan(archive, old, new, files):
    validate_inventory(old, new)
    entries = jar._entries(archive)
    names = {entry.filename for entry in entries if not entry.is_dir()}
    if {n.removeprefix(previous.PREFIX) for n in names if n.startswith(previous.PREFIX)} != set(old):
        raise ValueError("Unexpected original asset inventory.")
    if set(files) != set(new):
        raise ValueError("Assets do not match the reviewed inventory.")
    for name, sha in old.items():
        if previous.digest(archive.read(previous.PREFIX + name)) != sha:
            raise ValueError("Original asset differs from the reviewed inventory.")
    if not RETIRED_NOTICES.issubset(names):
        raise ValueError("Unexpected original notices.")
    loader = archive.read(LOADER)
    if previous.digest(loader) != LOADER_SHA:
        raise ValueError("Unexpected original native loader.")
    updated = update_loader(loader, old, new)
    replacements = {LOADER: updated}
    for name, prefix in (("webroot/index.html", "js/peergos.js"),
                         ("webroot/secret.html", "/js/peergos.js")):
        replacements[name] = previous.replace_tag(archive.read(name), prefix, loader, updated)
    additions = {}
    for name, data in files.items():
        target = previous.PREFIX + name
        (replacements if target in names else additions)[target] = data
    for name, source in cast.PUBLIC.items():
        target = "webroot/" + name
        if target not in names:
            raise ValueError("Missing original public cast asset.")
        replacements[target] = cast.public_page(files) if name.endswith(".html") else files[source]
    removed = {previous.PREFIX + name for name in set(old) - set(new)} | RETIRED_NOTICES
    if not set(replacements).issubset(names) or set(additions) & names or removed & set(replacements):
        raise ValueError("Conflicting JAR changes.")
    return entries, replacements, additions, removed


def rewrite(archive, output, entries, replacements, additions, removed):
    with zipfile.ZipFile(output, "w") as target:
        for entry in entries:
            if entry.filename in removed:
                continue
            if entry.filename in replacements:
                target.writestr(copy.copy(entry), replacements[entry.filename])
            else:
                with archive.open(entry) as source, target.open(copy.copy(entry), "w") as dest:
                    shutil.copyfileobj(source, dest, length=1024 * 1024)
        for name, data in sorted(additions.items()):
            entry = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            entry.compress_type = zipfile.ZIP_DEFLATED
            target.writestr(entry, data)


def build(base, assets, output):
    base, assets, output = (path.absolute() for path in (base, assets, output))
    if base.is_symlink() or not base.is_file() or jar.sha256_file(base) != BASE_SHA:
        raise ValueError("Unexpected pinned base JAR.")
    if os.path.lexists(output) or not output.parent.is_dir():
        raise ValueError("Output must be a new file in an existing directory.")
    old = previous.read_inventory(cast.INVENTORY)
    new = previous.read_inventory(INVENTORY)
    validate_inventory(old, new)
    files = previous.verified_assets(assets, new)
    with tempfile.TemporaryDirectory(prefix="guuu-132-", dir=output.parent) as tmp:
        candidate = Path(tmp) / "candidate.jar"
        with zipfile.ZipFile(base) as archive:
            changes = plan(archive, old, new, files)
            rewrite(archive, candidate, *changes)
        with zipfile.ZipFile(candidate) as archive:
            jar._entries(archive)
            if archive.testzip() is not None:
                raise ValueError("Candidate failed its CRC check.")
        os.link(candidate, output)
    return jar.sha256_file(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", type=Path, required=True)
    parser.add_argument("--assets", type=Path, required=True, help="Reviewed suite assets directory")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    print(build(args.base, args.assets, args.output))
