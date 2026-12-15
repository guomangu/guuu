#!/usr/bin/env python3
"""Build a native candidate with bounded embedded media tags from cycle 132."""
import argparse
import os
from pathlib import Path
import tempfile
import zipfile

import assemble_peergos_cycle129 as previous
import assemble_peergos_cycle132 as cycle132
import assemble_peergos_native_jar as jar

BASE_SHA = "203eb0ea589a24673b7935020ba654fd3c97968ed4a067f062717a30c8db55d4"
INVENTORY = cycle132.INTEGRATION / "cycle134-assets.sha256"
ROOT = Path(__file__).resolve().parents[1]
MODULE = "modules/peergos-mediacenter/assets/js/"
SOURCES = {
    "index.html": ROOT / "integrations/peergos-web-ui/cycle134-index.html",
    MODULE + "media-metadata.js": ROOT / "peergos-mediacenter/assets/js/media-metadata.js",
    MODULE + "scanner.js": ROOT / "peergos-mediacenter/assets/js/scanner.js",
}
CHANGED = set(SOURCES)


def validate_inventories(old, new):
    if old.keys() != new.keys() or {name for name in old if old[name] != new[name]} != CHANGED:
        raise ValueError("Unexpected cycle 134 asset changes.")


def build(base, assets, output):
    base, output = base.absolute(), output.absolute()
    assets = assets.absolute() if assets is not None else None
    if base.is_symlink() or not base.is_file() or jar.sha256_file(base) != BASE_SHA:
        raise ValueError("Unexpected pinned base JAR.")
    if os.path.lexists(output) or not output.parent.is_dir():
        raise ValueError("Output must be a new file in an existing directory.")
    old = previous.read_inventory(cycle132.INVENTORY)
    new = previous.read_inventory(INVENTORY)
    validate_inventories(old, new)
    files = previous.verified_assets(assets, new) if assets is not None else None
    with tempfile.TemporaryDirectory(prefix="guuu-134-", dir=output.parent) as tmp:
        candidate = Path(tmp) / "candidate.jar"
        with zipfile.ZipFile(base) as archive:
            entries = jar._entries(archive)
            prefix = previous.PREFIX
            names = {entry.filename for entry in entries if not entry.is_dir()}
            if {name.removeprefix(prefix) for name in names if name.startswith(prefix)} != set(old):
                raise ValueError("Unexpected base asset inventory.")
            for name, digest in old.items():
                if previous.digest(archive.read(prefix + name)) != digest:
                    raise ValueError("Base asset does not match the reviewed inventory.")
            if files is None:
                files = {name: archive.read(prefix + name) for name in old}
                for name, path in SOURCES.items():
                    if path.is_symlink() or not path.is_file():
                        raise ValueError("Missing or unsafe source asset.")
                    files[name] = path.read_bytes()
                if {name: previous.digest(data) for name, data in files.items()} != new:
                    raise ValueError("Source assets do not match the reviewed inventory.")
            replacements = {prefix + name: files[name] for name in CHANGED}
            cycle132.rewrite(archive, candidate, entries, replacements, {}, set())
        with zipfile.ZipFile(candidate) as archive:
            jar._entries(archive)
            if archive.testzip() is not None:
                raise ValueError("Candidate failed its CRC check.")
        os.link(candidate, output)
    return jar.sha256_file(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", type=Path, required=True)
    parser.add_argument("--assets", type=Path, help="Optional reviewed suite assets directory")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    print(build(args.base, args.assets, args.output))
