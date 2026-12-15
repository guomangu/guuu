#!/usr/bin/env python3
"""Build a local GUUU metadata candidate from the pinned cycle 127 JAR."""
import argparse
import base64
import copy
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import zipfile

import assemble_peergos_native_jar as jar

ROOT = Path(__file__).resolve().parents[1]
INTEGRATION = ROOT / "integrations/peergos-web-ui"
BASE_SHA = "d5bb4bb703d281ed5e07272cc0ea93f044d2434bcee0d95028a73a2ad2dfe65b"
JAVA_SHA = "d50afd4e6edcd591bf49cd04d001122ab64ee86e70c0b16304d91ddedfa89094"
PATCHES = {
    "cycle129.patch": "1db2c8a7942cde80f7f7e9de975513a79a60d545815c1708ba05550324043be9",
    "cycle129-static-handler.patch": "96c77b6149137693446d458230decfb3b31aa01ecd8f726753c479df5500c215",
}
INVENTORY = INTEGRATION / "cycle129-assets.sha256"
OLD_INVENTORY = INTEGRATION / "cycle126-assets.sha256"
PREFIX = "webroot/apps/guuu-suite-126/assets/"
SANDBOX = "webroot/apps/sandbox/"
ORIGINAL_SW_SHA = "16cfe44ea4fc9a4130014757f5a3661d3e0029be39e570a87f8707e3cf1e6a85"
ORIGINAL_INIT_SHA = "4edb0e5884600a956795239103d6ba843100c6cb2426f0d5214aa571b2db0e51"
CLASSES = {
    "peergos/server/net/StaticHandler.class",
    "peergos/server/net/StaticHandler$1.class",
    "peergos/server/net/StaticHandler$Asset.class",
}
JAVA_PATH = "src/peergos/server/net/StaticHandler.java"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read_inventory(path):
    if path.is_symlink() or not path.is_file():
        raise ValueError("Missing or unsafe inventory.")
    result = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        match = re.fullmatch(r"([0-9a-f]{64})  ([A-Za-z0-9_./+-]+)", line)
        if not match:
            raise ValueError("Invalid inventory entry.")
        sha, name = match.groups()
        if name in result or any(part in ("", ".", "..") for part in name.split("/")):
            raise ValueError("Unsafe or duplicate inventory path.")
        result[name] = sha
    if not result:
        raise ValueError("Empty inventory.")
    return result


def verified_assets(root, inventory):
    if root.is_symlink() or not root.is_dir():
        raise ValueError("Assets must be a regular directory.")
    files = {}
    for path in root.rglob("*"):
        if path.is_symlink():
            raise ValueError("Assets contain a symbolic link.")
        if path.is_file():
            name = path.relative_to(root).as_posix()
            if name not in inventory or jar.sha256_file(path) != inventory[name]:
                raise ValueError("Assets do not match the reviewed inventory.")
            files[name] = path.read_bytes()
    if files.keys() != inventory.keys():
        raise ValueError("Assets are missing from the reviewed inventory.")
    return files


def run(args, cwd=None):
    subprocess.run(args, cwd=cwd, check=True, timeout=300)


def sri_tag(name, data):
    d = hashlib.sha256(data).digest()
    return f'{name}?v={d.hex()[:8]}" integrity="sha256-{base64.b64encode(d).decode()}"'


def replace_tag(page, name, old, new):
    before, after = sri_tag(name, old), sri_tag(name, new)
    text = page.decode("utf-8")
    if text.count(before) != 1:
        raise ValueError("Unexpected script integrity tag.")
    return text.replace(before, after).encode("utf-8")


def update_loader(data, old, new):
    text = data.decode("utf-8")
    start = "const paths = new Set(["
    end = "]);\nconst types = Object.freeze({"
    if text.count(start) != 1 or text.count(end) != 1:
        raise ValueError("Unexpected native asset loader.")
    left = text.index(start) + len(start)
    right = text.index(end, left)
    paths = json.loads("[" + text[left:right] + "]")
    if paths != ["/" + name for name in sorted(old)] or not set(old).issubset(new):
        raise ValueError("Unexpected original native asset allowlist.")
    entries = "\n" + ",\n".join("  " + json.dumps("/" + name) for name in sorted(new)) + "\n"
    text = text[:left] + entries + text[right:]
    marker = "const types = Object.freeze({html: 'text/html',"
    if text.count(marker) != 1:
        raise ValueError("Unexpected native MIME map.")
    return text.replace(marker, "const types = Object.freeze({svg: 'image/svg+xml', html: 'text/html',").encode()


def build(base, assets, source, output, java):
    base, assets, source, output = (p.absolute() for p in (base, assets, source, output))
    for path, sha in [(base, BASE_SHA), (source, JAVA_SHA)] + [
        (INTEGRATION / name, sha) for name, sha in PATCHES.items()
    ]:
        if path.is_symlink() or not path.is_file() or jar.sha256_file(path) != sha:
            raise ValueError("Unexpected pinned input or patch.")
    if os.path.lexists(output) or not output.parent.is_dir():
        raise ValueError("Output must be a new file in an existing directory.")
    old, new = read_inventory(OLD_INVENTORY), read_inventory(INVENTORY)
    files = verified_assets(assets, new)
    if not set(old).issubset(new):
        raise ValueError("This cycle cannot remove native assets.")
    with tempfile.TemporaryDirectory(prefix="guuu-129-", dir=output.parent) as tmp:
        tmp = Path(tmp)
        replacements = {}
        additions = {}
        with zipfile.ZipFile(base) as archive:
            entries = jar._entries(archive)
            names = {entry.filename for entry in entries if not entry.is_dir()}
            if {n.removeprefix(PREFIX) for n in names if n.startswith(PREFIX)} != set(old):
                raise ValueError("Unexpected original asset inventory.")
            for name, sha in old.items():
                if digest(archive.read(PREFIX + name)) != sha:
                    raise ValueError("Original asset differs from the reviewed inventory.")
            for name, data in files.items():
                target = PREFIX + name
                (replacements if target in names else additions)[target] = data
            sandbox = tmp / "apps/sandbox"
            sandbox.mkdir(parents=True)
            sw, init = archive.read(SANDBOX + "sw-sandbox.js"), archive.read(SANDBOX + "init-sw-sandbox.js")
            if digest(sw) != ORIGINAL_SW_SHA or digest(init) != ORIGINAL_INIT_SHA:
                raise ValueError("Unexpected original sandbox.")
            (sandbox / "guuu-sw-sandbox.js").write_bytes(sw)
            (sandbox / "init-sw-sandbox.js").write_bytes(init)
            for args in (["git", "apply", "--check"], ["git", "apply"]):
                run(args + [str(INTEGRATION / "cycle129.patch")], tmp)
            new_init = (sandbox / "init-sw-sandbox.js").read_bytes()
            new_sw = (sandbox / "guuu-sw-sandbox.js").read_bytes()
            for script in ("init-sw-sandbox.js", "guuu-sw-sandbox.js"):
                run(["node", "--check", str(sandbox / script)])
            replacements[SANDBOX + "init-sw-sandbox.js"] = new_init
            additions[SANDBOX + "guuu-sw-sandbox.js"] = new_sw
            replacements[SANDBOX + "worker-sandbox.html"] = replace_tag(
                archive.read(SANDBOX + "worker-sandbox.html"), "init-sw-sandbox.js", init, new_init)
            loader = archive.read("webroot/js/peergos.js")
            new_loader = update_loader(loader, old, new)
            check_loader = tmp / "peergos.js"
            check_loader.write_bytes(new_loader)
            run(["node", "--check", str(check_loader)])
            replacements["webroot/js/peergos.js"] = new_loader
            for name, prefix in (("webroot/index.html", "js/peergos.js"),
                                 ("webroot/secret.html", "/js/peergos.js")):
                replacements[name] = replace_tag(archive.read(name), prefix, loader, new_loader)

            java_src = tmp / JAVA_PATH
            java_src.parent.mkdir(parents=True)
            java_src.write_bytes(source.read_bytes())
            for args in (["git", "apply", "--check"], ["git", "apply"]):
                run(args + [str(INTEGRATION / "cycle129-static-handler.patch")], tmp)
            classes = tmp / "classes"
            classes.mkdir()
            run([java, "-m", "jdk.compiler/com.sun.tools.javac.Main", "-source", "17", "-target", "17",
                 "-cp", str(base), "-d", str(classes), str(java_src)])
            compiled = {p.relative_to(classes).as_posix(): p.read_bytes()
                        for p in classes.rglob("*.class")}
            if set(compiled) != CLASSES or not CLASSES.issubset(names):
                raise ValueError("Unexpected compiled Java classes.")
            replacements.update(compiled)
            if set(additions) & names or not set(replacements).issubset(names):
                raise ValueError("Unexpected JAR entries.")
            candidate = tmp / "candidate.jar"
            with zipfile.ZipFile(candidate, "w") as target:
                for entry in entries:
                    data = replacements.get(entry.filename)
                    if data is None:
                        data = archive.read(entry)
                    target.writestr(copy.copy(entry), data)
                for name, data in sorted(additions.items()):
                    entry = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
                    entry.compress_type = zipfile.ZIP_DEFLATED
                    target.writestr(entry, data)
        with zipfile.ZipFile(candidate) as archive:
            if archive.testzip() is not None:
                raise ValueError("Candidate failed its CRC check.")
        os.link(candidate, output)
    return jar.sha256_file(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", type=Path, required=True)
    parser.add_argument("--assets", type=Path, required=True, help="Packaged suite assets directory")
    parser.add_argument("--static-handler-source", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--java", default="java")
    args = parser.parse_args()
    print(build(args.base, args.assets, args.static_handler_source, args.output, args.java))
