#!/usr/bin/env python3
"""Build a reviewed service-worker recovery candidate from the cycle 126 JAR."""
import argparse
import base64
import hashlib
from pathlib import Path
import tempfile
import zipfile

import assemble_peergos_native_jar as jar
import assemble_peergos_cycle125 as previous

ROOT = Path(__file__).resolve().parents[1]
PATCH = ROOT / "integrations/peergos-web-ui/cycle127.patch"
BASE_SHA = "1a1fc469855e81e54af750d39750abdb6fc2aecb993c476303618a157410cfe8"
PATCH_SHA = "e8f386fdb17111e4285e11c2a6d5de93b1803436adc284199eb2f759ffab08c4"
FILES = ("apps/sandbox/sw-sandbox.js", "apps/sandbox/sandbox.js", "apps/sandbox/sandbox.html")
NOTICES = {
    "calendar-view": "e584df760c9b58dd6657faccfdecdec3f8e6d3978740d746975f537a38475dee",
    "clip-studio": "247bc8dae86a9ba48efce6d583c09a38adc811f4c33c773b909025e0c20d801b",
    "comic-reader": "3ff12123966ec41c998161aa0f3481cb3cf209a69952483373db3015fead40ef",
    "pdf-studio": "f5bb69dd5036658f74b2b8271b2ae8e3a808fbb731906b73bc82562d04354fe0",
}



def script_tag(data):
    digest = hashlib.sha256(data).digest()
    return 'src="sandbox.js?v=' + digest.hex()[:8] + '" integrity="sha256-' + base64.b64encode(digest).decode() + '"'


def build(base, output):
    base, output = base.resolve(), output.resolve()
    if jar.sha256_file(base) != BASE_SHA or jar.sha256_file(PATCH) != PATCH_SHA:
        raise ValueError("Unexpected base or patch")
    if output.exists() or not output.parent.is_dir():
        raise ValueError("Output must be a new file")
    with tempfile.TemporaryDirectory(prefix="guuu-127-", dir=output.parent) as tmp:
        tmp = Path(tmp)
        root = jar.extract_webroot(base, tmp / "original")
        script = root / FILES[1]
        old_tag = script_tag(script.read_bytes())
        previous.run(["git", "apply", "--check", str(PATCH)], root)
        previous.run(["git", "apply", str(PATCH)], root)
        page = root / FILES[2]
        html = page.read_text()
        if html.count(old_tag) != 1:
            raise ValueError("Unexpected sandbox integrity tag")
        page.write_text(html.replace(old_tag, script_tag(script.read_bytes())))
        for name in FILES[:2]:
            previous.run(["node", "--check", str(root / name)])
        candidate = tmp / "candidate.jar"
        jar.rewrite_jar(base, root, candidate, FILES)
        # Preserve the reviewed notices alongside the publicly served bundles.
        with zipfile.ZipFile(candidate, "a", compression=zipfile.ZIP_DEFLATED) as archive:
            for module, digest in NOTICES.items():
                notice = ROOT / ("peergos-" + module) / "THIRD_PARTY_NOTICES.md"
                if notice.is_symlink() or jar.sha256_file(notice) != digest:
                    raise ValueError("Unexpected third-party notice")
                name = "webroot/apps/guuu-suite-126/notices/" + module + ".md"
                if name in archive.namelist():
                    raise ValueError("Duplicate third-party notice")
                entry = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
                entry.compress_type = zipfile.ZIP_DEFLATED
                archive.writestr(entry, notice.read_bytes())
        with zipfile.ZipFile(candidate) as archive:
            if archive.testzip() is not None:
                raise ValueError("Invalid candidate")
        import os
        os.link(candidate, output)
    return jar.sha256_file(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    print(build(args.base, args.output))
