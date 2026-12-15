#!/usr/bin/env python3
"""Build a native GUUU resource delivery candidate on the reviewed cycle 125 JAR."""
import argparse
import hashlib
from pathlib import Path
import shutil
import tempfile
import zipfile

import assemble_peergos_cycle125 as previous
import assemble_peergos_native_jar as jar

ROOT = Path(__file__).resolve().parents[1]
PATCH = ROOT / "integrations/peergos-web-ui/cycle126.patch"
INVENTORY = ROOT / "integrations/peergos-web-ui/cycle126-assets.sha256"
BASE_SHA = "641aa30dbc9c40a2213cf8f679ec5f7c769b4210d7a81bd135a0057497b0b482"
PATCH_SHA = "7c0702b4bf3f9fd714921406af4e81b18933bd0c38d42ecf9e8d77713add7a23"


def verified_assets(directory):
    expected = {}
    for line in INVENTORY.read_text().splitlines():
        digest, name = line.split("  ", 1)
        if not name or name.startswith("/") or any(p in ("", ".", "..") for p in name.split("/")) or name in expected:
            raise ValueError("Invalid asset inventory")
        expected[name] = digest
    actual = {}
    for path in directory.rglob("*"):
        if path.is_symlink():
            raise ValueError("Asset symlinks are forbidden")
        if path.is_file():
            actual[path.relative_to(directory).as_posix()] = jar.sha256_file(path)
    if actual != expected:
        raise ValueError("Asset inventory does not match the reviewed release")
    return expected


def build(base, source, assets, output, ant, java):
    base, source, assets, output = (p.resolve() for p in (base, source, assets, output))
    if jar.sha256_file(base) != BASE_SHA or jar.sha256_file(PATCH) != PATCH_SHA or jar.sha256_file(previous.PATCH) != previous.PATCH_SHA:
        raise ValueError("Unexpected base or patch")
    if output.exists() or not output.parent.is_dir():
        raise ValueError("Output must be a new file")
    if jar._git(source, "rev-parse", previous.WEB_REV) != previous.WEB_REV:
        raise ValueError("Unexpected source revision")
    inventory = verified_assets(assets)
    with tempfile.TemporaryDirectory(prefix="guuu-126-", dir=output.parent) as tmp:
        tmp = Path(tmp)
        checkout = tmp / "web-ui"
        previous.run(["git", "clone", "--shared", "--no-checkout", str(source), str(checkout)])
        previous.run(["git", "checkout", "--detach", previous.WEB_REV], checkout)
        for patch in (previous.PATCH, PATCH):
            previous.run(["git", "apply", "--index", str(patch)], checkout)
        changed = set(jar._git(checkout, "diff", "--cached", "--name-only").splitlines())
        if changed != previous.FILES | {"src/guuu-suite-assets.js"}:
            raise ValueError("Unexpected patched source files")
        previous.run([ant, "ui"], checkout)
        root = jar.extract_webroot(base, tmp / "original")
        for name in ("js/peergos.js", "css/peergos.css"):
            shutil.copyfile(checkout / "server/webroot" / name, root / name)
        previous.run([java, "AddSri.java", str(root)], checkout)
        previous.run([java, "AddSri.java", str(root), "-check"], checkout)
        with zipfile.ZipFile(base) as archive:
            replaced = tuple(name.removeprefix("webroot/") for name in archive.namelist()
                             if name.startswith("webroot/") and not name.endswith("/")
                             and (root / name.removeprefix("webroot/")).read_bytes() != archive.read(name))
        if not all(name in ("js/peergos.js", "css/peergos.css") or name.endswith(".html") for name in replaced):
            raise ValueError("Unexpected webroot change")
        candidate = tmp / "candidate.jar"
        jar.rewrite_jar(base, root, candidate, replaced)
        with zipfile.ZipFile(candidate, "a", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
            for name in inventory:
                entry = zipfile.ZipInfo("webroot/apps/guuu-suite-126/assets/" + name, (1980, 1, 1, 0, 0, 0))
                entry.compress_type = zipfile.ZIP_DEFLATED
                archive.writestr(entry, (assets / name).read_bytes())
        with zipfile.ZipFile(candidate) as archive:
            if archive.testzip() is not None:
                raise ValueError("Candidate failed CRC verification")
        # Hard-link publishes without replacing an existing output.
        import os
        os.link(candidate, output)
    return jar.sha256_file(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("base", "source", "assets", "output"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--ant", default="ant")
    parser.add_argument("--java", default="java")
    args = parser.parse_args()
    print(build(args.base, args.source, args.assets, args.output, args.ant, args.java))
