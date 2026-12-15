#!/usr/bin/env python3
"""Build a local GUUU browser-cast candidate from the pinned cycle 129 JAR."""
import argparse
import copy
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import zipfile

import assemble_peergos_cycle129 as previous
import assemble_peergos_native_jar as jar

ROOT = Path(__file__).resolve().parents[1]
INTEGRATION = ROOT / "integrations/peergos-web-ui"
BASE_SHA = "df67626b3a614a46bccf55b95318dcec539a8194d7b0544a8b1843a736223e5a"
PATCHES = {
    "cycle129-static-handler.patch": "96c77b6149137693446d458230decfb3b31aa01ecd8f726753c479df5500c215",
    "cycle130-static-handler.patch": "1c763fb07e682392f14e1e2c4449da66c6541f1fa1f8769fcb185ec6094571c8",
    "cycle130-sw.patch": "142046056521978ed3bbe3250a9d26cf818c247a57701c199e3047f8a7464f23",
}
INVENTORY = INTEGRATION / "cycle130-assets.sha256"
SW = "webroot/apps/sandbox/guuu-sw-sandbox.js"
SW_SHA = "8e233a5ffd8491f2bac955ffc156fdf2bfa2d6227dca6cceb1916479e9d464aa"
MODULE = "modules/peergos-mediacenter/assets/"
PUBLIC = {
    "guuu-cast/index.html": MODULE + "cast-receiver.html",
    "guuu-cast/js/cast-session.js": MODULE + "js/cast-session.js",
    "guuu-cast/js/cast-receiver.js": MODULE + "js/cast-receiver.js",
    "guuu-cast/css/app.css": MODULE + "css/app.css",
}


def run(args, cwd=None):
    env = os.environ.copy()
    if cwd:
        # Keep git apply outside any enclosing project checkout.
        env["GIT_CEILING_DIRECTORIES"] = str(cwd.parent)
    subprocess.run(args, cwd=cwd, env=env, check=True, timeout=300)


def apply_patch(tmp, name):
    patch = INTEGRATION / name
    for args in (["git", "apply", "--check"], ["git", "apply"]):
        run(args + [str(patch)], tmp)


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
    return (text[:left] + entries + text[right:]).encode()


def public_page(files):
    page = files[PUBLIC["guuu-cast/index.html"]].decode("utf-8")
    for reference, target in PUBLIC.items():
        if reference.endswith(".html"):
            continue
        relative = reference.removeprefix("guuu-cast/")
        attr = "href" if relative.endswith(".css") else "src"
        marker = f'{attr}="{relative}"'
        if page.count(marker) != 1:
            raise ValueError("Unexpected receiver asset reference.")
        import base64
        sha = base64.b64encode(hashlib.sha256(files[target]).digest()).decode()
        page = page.replace(marker, marker + f' integrity="sha256-{sha}"')
    return page.encode("utf-8")


def build(base, assets, source, output, java):
    base, assets, source, output = (p.absolute() for p in (base, assets, source, output))
    for path, sha in [(base, BASE_SHA), (source, previous.JAVA_SHA)] + [
        (INTEGRATION / name, sha) for name, sha in PATCHES.items()
    ]:
        if path.is_symlink() or not path.is_file() or jar.sha256_file(path) != sha:
            raise ValueError("Unexpected pinned input or patch.")
    if os.path.lexists(output) or not output.parent.is_dir():
        raise ValueError("Output must be a new file in an existing directory.")
    old = previous.read_inventory(previous.INVENTORY)
    new = previous.read_inventory(INVENTORY)
    files = previous.verified_assets(assets, new)
    if not set(PUBLIC.values()).issubset(files):
        raise ValueError("Missing public receiver assets.")
    with tempfile.TemporaryDirectory(prefix="guuu-130-", dir=output.parent) as tmp:
        tmp = Path(tmp)
        replacements, additions = {}, {}
        with zipfile.ZipFile(base) as archive:
            entries = jar._entries(archive)
            names = {entry.filename for entry in entries if not entry.is_dir()}
            if {n.removeprefix(previous.PREFIX) for n in names if n.startswith(previous.PREFIX)} != set(old):
                raise ValueError("Unexpected original asset inventory.")
            for name, sha in old.items():
                if previous.digest(archive.read(previous.PREFIX + name)) != sha:
                    raise ValueError("Original asset differs from the reviewed inventory.")
            for name, data in files.items():
                target = previous.PREFIX + name
                (replacements if target in names else additions)[target] = data
            if any(name.startswith("webroot/guuu-cast/") for name in names):
                raise ValueError("Public receiver already exists in base.")
            for name, source_name in PUBLIC.items():
                data = public_page(files) if name.endswith(".html") else files[source_name]
                additions["webroot/" + name] = data
            sw = archive.read(SW)
            if previous.digest(sw) != SW_SHA:
                raise ValueError("Unexpected GUUU service worker.")
            sw_path = tmp / "apps/sandbox/guuu-sw-sandbox.js"
            sw_path.parent.mkdir(parents=True)
            sw_path.write_bytes(sw)
            apply_patch(tmp, "cycle130-sw.patch")
            replacements[SW] = sw_path.read_bytes()
            run(["node", "--check", str(sw_path)])
            for name in ("js/cast-session.js", "js/cast-receiver.js"):
                run(["node", "--check", str(assets / (MODULE + name))])
            loader = archive.read("webroot/js/peergos.js")
            new_loader = update_loader(loader, old, new)
            check_loader = tmp / "peergos.js"
            check_loader.write_bytes(new_loader)
            run(["node", "--check", str(check_loader)])
            replacements["webroot/js/peergos.js"] = new_loader
            for name, prefix in (("webroot/index.html", "js/peergos.js"),
                                 ("webroot/secret.html", "/js/peergos.js")):
                replacements[name] = previous.replace_tag(archive.read(name), prefix, loader, new_loader)
            java_src = tmp / previous.JAVA_PATH
            java_src.parent.mkdir(parents=True)
            java_src.write_bytes(source.read_bytes())
            apply_patch(tmp, "cycle129-static-handler.patch")
            apply_patch(tmp, "cycle130-static-handler.patch")
            classes = tmp / "classes"
            classes.mkdir()
            run([java, "-m", "jdk.compiler/com.sun.tools.javac.Main", "-source", "17", "-target", "17",
                 "-cp", str(base), "-d", str(classes), str(java_src)])
            compiled = {p.relative_to(classes).as_posix(): p.read_bytes()
                        for p in classes.rglob("*.class")}
            if set(compiled) != previous.CLASSES or not previous.CLASSES.issubset(names):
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
    parser.add_argument("--assets", type=Path, required=True)
    parser.add_argument("--static-handler-source", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--java", default="java")
    args = parser.parse_args()
    print(build(args.base, args.assets, args.static_handler_source, args.output, args.java))
