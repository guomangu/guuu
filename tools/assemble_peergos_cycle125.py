#!/usr/bin/env python3
"""Build the reviewed GUUU UI on the official Peergos 1.46.0 JAR."""
import argparse
from pathlib import Path
import shutil
import subprocess
import tempfile

import assemble_peergos_native_jar as jar

ROOT = Path(__file__).resolve().parents[1]
WEB_REV = "5fe0c23267e7d8cc919ff17f31fa4439f1ecd59f"
STOCK_SHA = "68bb74546a14d7903417b158e11809c50b2f019414eb8a1051305067d0c6db81"
PATCH_SHA = "991a19358096130f456f2baf93d1a6c7df1bed4f196db12ce709ffc42eaeb7c1"
PATCH = ROOT / "integrations/peergos-web-ui/cycle125.patch"
FILES = {
    "assets/apps/sandbox/sandbox.js", "assets/apps/sandbox/StreamSaver-sandbox.js",
    "assets/apps/sandbox/sw-sandbox.js", "src/components/App.vue",
    "src/components/navigation/AppNavigation.vue",
    "src/components/navigation/GuuuSuiteMenu.vue",
    "src/components/navigation/NavigationMenuItem.vue",
    "src/components/sandbox/AppSandbox.vue", "src/guuu-suite.js",
    "src/mixins/router/index.js", "src/views/Launcher.vue",
}


REPLACEMENTS = jar.REPLACEMENTS + ("apps/sandbox/StreamSaver-sandbox.js", "apps/sandbox/sw-sandbox.js")
BUILD_OUTPUTS = jar.BUILD_OUTPUTS + ("apps/sandbox/StreamSaver-sandbox.js", "apps/sandbox/sw-sandbox.js")


def run(args, cwd=None):
    subprocess.run(args, cwd=cwd, check=True, timeout=1800)


def build(stock, source, output, ant, java):
    stock, source, output = (p.resolve() for p in (stock, source, output))
    if jar.sha256_file(stock) != STOCK_SHA or jar.sha256_file(PATCH) != PATCH_SHA:
        raise ValueError("Unexpected stock JAR or reviewed patch.")
    if output.exists() or not output.parent.is_dir():
        raise ValueError("Output must be a new file in an existing directory.")
    if jar._git(source, "rev-parse", WEB_REV) != WEB_REV:
        raise ValueError("Source repository lacks the pinned revision.")
    with tempfile.TemporaryDirectory(prefix="guuu-125-build-") as tmp:
        tmp = Path(tmp)
        checkout = tmp / "web-ui"
        run(["git", "clone", "--shared", "--no-checkout", str(source), str(checkout)])
        run(["git", "checkout", "--detach", WEB_REV], checkout)
        run(["git", "apply", "--index", str(PATCH)], checkout)
        changed = set(jar._git(checkout, "diff", "--cached", "--name-only").splitlines())
        if changed != FILES:
            raise ValueError("Patch changes unexpected files.")
        run([ant, "ui"], checkout)
        root = jar.extract_webroot(stock, tmp / "original")
        for name in BUILD_OUTPUTS:
            shutil.copyfile(checkout / "server/webroot" / name, root / name)
        js = (root / "js/peergos.js").read_bytes()
        if not all(token in js for token in (b"guuu-navigate", b"guuu-module", b"guuu-exit-result", b"guuu-navigate-result", b"guuuNavigationTarget")):
            raise ValueError("Built UI lacks GUUU navigation.")
        run([java, "AddSri.java", str(root)], checkout)
        run([java, "AddSri.java", str(root), "-check"], checkout)
        jar.rewrite_jar(stock, root, output, REPLACEMENTS)
    return jar.sha256_file(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--stock", type=Path, required=True)
    parser.add_argument("--source", type=Path, required=True, help="Local web-ui Git repository containing the pinned revision")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--ant", default="ant")
    parser.add_argument("--java", default="java")
    args = parser.parse_args()
    print(build(args.stock, args.source, args.output, args.ant, args.java))
