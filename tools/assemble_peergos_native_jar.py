#!/usr/bin/env python3
"""Build a GUUU-patched UI on the pinned Peergos JAR, without starting a service."""

from __future__ import annotations

import argparse
import copy
import hashlib
import os
from pathlib import Path, PurePosixPath
import shutil
import stat
import subprocess
import sys
import tempfile
import zipfile


WEB_UI_REV = "d240ea420338713aa8ac6c4c1b2bba08aaf79dd5"
PEERGOS_REV = "9de7934d65a9cd6460468ce1cafae87808128667"
ORIGINAL_SHA256 = "94ca0ab0f3b6ee07965ab31451fd486b39a5c913e4b0cba907097d5ee77cc918"
SOURCE_HASHES = {
    "assets/apps/sandbox/sandbox.js": "181b7cc323bd3cf71a2fd084a58dd0b686e6cefcc8dd647964de5a9b2d83724d",
    "src/components/App.vue": "9ee6c0c40f0df165b994ac1c10bb7d9694a0ec125e8b066cde7f963ca8d27fd6",
    "src/components/navigation/AppNavigation.vue": "f690361d1386d593cf93e7eb27a4b7b40616c47537751505f2d19411327caa73",
    "src/components/navigation/GuuuSuiteMenu.vue": "53daff266fafaa2a006b554ee6f45b54e119a907698853f17f1d7fd337faa69e",
    "src/components/sandbox/AppSandbox.vue": "c44f142462527b67e23d11b74db9a592a54b832647e5a3541362377ce81d35e2",
    "src/guuu-suite.js": "b686d94100a38a618ac1393e25a8b943453fee61ce0249c768787757e538c4ce",
    "src/mixins/router/index.js": "b7fe5694fb17e99cf0c0e07e69500ec00cfecfcb20b2f5942abb1b1d1370aed5",
    "src/views/Launcher.vue": "e4a2c1c106e575cd432ed2131dfe8335ba89ea91bc5fc1ed5077fb7127931e37",
}
REPLACEMENTS = (
    "apps/sandbox/sandbox.html",
    "apps/sandbox/sandbox.js",
    "css/peergos.css",
    "index.html",
    "js/peergos.js",
    "secret.html",
)
BUILD_OUTPUTS = ("js/peergos.js", "css/peergos.css", "apps/sandbox/sandbox.js")


class BuildError(ValueError):
    """The input or build is unsuitable for a safe candidate."""


def sha256_file(path: Path) -> str:
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def _regular_file(path: Path) -> None:
    if path.is_symlink() or not path.is_file():
        raise BuildError(f"Expected a regular file: {path}")


def _git(root: Path, *args: str) -> str:
    try:
        result = subprocess.run(
            ["git", "-C", str(root), *args], capture_output=True,
            text=True, timeout=30, check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise BuildError("Git could not be run.") from error
    if result.returncode:
        raise BuildError(f"Git failed: {args[0]}.")
    return result.stdout.rstrip("\n")


def verify_checkout(checkout: Path) -> None:
    checkout = Path(checkout).resolve()
    if Path(_git(checkout, "rev-parse", "--show-toplevel")).resolve() != checkout:
        raise BuildError("Checkout must be the web-ui repository root.")
    if _git(checkout, "rev-parse", "HEAD") != WEB_UI_REV:
        raise BuildError("Unexpected web-ui revision.")
    submodule = checkout / "peergos"
    if submodule.is_symlink() or not submodule.is_dir():
        raise BuildError("Missing or unsafe Peergos submodule.")
    if Path(_git(submodule, "rev-parse", "--show-toplevel")).resolve() != submodule:
        raise BuildError("Peergos submodule is not initialized.")
    if _git(submodule, "rev-parse", "HEAD") != PEERGOS_REV or _git(submodule, "status", "--porcelain", "--untracked-files=all"):
        raise BuildError("Unexpected or modified Peergos submodule.")
    status = _git(checkout, "status", "--porcelain=v1", "--untracked-files=all")
    # Git quotes paths when needed. The reviewed paths are plain ASCII.
    actual = set()
    for line in status.splitlines():
        if line[:2] not in (" M", "??"):
            raise BuildError("Checkout has staged or unexpected changes.")
        actual.add(line[3:])
    if actual != set(SOURCE_HASHES):
        raise BuildError("Checkout must contain exactly the reviewed GUUU patch.")
    for name, digest in SOURCE_HASHES.items():
        path = checkout / name
        _regular_file(path)
        if path.resolve() != path or sha256_file(path) != digest:
            raise BuildError(f"Unexpected patched source: {name}.")


def _entries(archive: zipfile.ZipFile) -> list[zipfile.ZipInfo]:
    entries = archive.infolist()
    if len(entries) > 100_000 or sum(item.file_size for item in entries) > 1024**3:
        raise BuildError("Archive exceeds the supported size.")
    seen: set[str] = set()
    for item in entries:
        name = item.filename
        parts = name.rstrip("/").split("/")
        if (not name or name.startswith("/") or "\\" in name
                or any(part in ("", ".", "..") for part in parts)
                or PurePosixPath(name).is_absolute()
                or stat.S_ISLNK(item.external_attr >> 16)
                or item.file_size > 128 * 1024**2
                or name in seen):
            raise BuildError("Archive contains an unsafe or duplicate entry.")
        seen.add(name)
        if (name.upper().startswith("META-INF/SIG-") or
                (name.upper().startswith("META-INF/") and name.upper().endswith((".SF", ".RSA", ".DSA", ".EC")))):
            raise BuildError("Signed JARs cannot be safely rewritten.")
    return entries


def extract_webroot(original: Path, destination: Path) -> Path:
    """Extract only webroot into a new directory. Never overwrite an existing tree."""
    _regular_file(Path(original))
    destination = Path(destination)
    destination.mkdir(parents=False, exist_ok=False)
    try:
        with zipfile.ZipFile(original) as archive:
            entries = _entries(archive)
            for item in entries:
                if not item.filename.startswith("webroot/") or item.is_dir():
                    continue
                target = destination / item.filename
                target.parent.mkdir(parents=True, exist_ok=True)
                with archive.open(item) as source, target.open("xb") as output:
                    shutil.copyfileobj(source, output)
        root = destination / "webroot"
        if not root.is_dir():
            raise BuildError("Archive contains no webroot.")
        return root
    except Exception:
        shutil.rmtree(destination)
        raise


def rewrite_jar(original: Path, webroot_dir: Path, output: Path, replacements=REPLACEMENTS) -> None:
    """Write a new JAR, allowing only the reviewed web resources to change."""
    original, webroot_dir, output = Path(original), Path(webroot_dir), Path(output)
    _regular_file(original)
    if os.path.lexists(output):
        raise BuildError("Output already exists.")
    if webroot_dir.is_symlink() or not webroot_dir.is_dir():
        raise BuildError("Expected a regular webroot directory.")
    webroot_dir = webroot_dir.resolve()
    required = {"webroot/" + name for name in replacements}
    temp_name: str | None = None
    try:
        with zipfile.ZipFile(original) as source:
            entries = _entries(source)
            names = {item.filename for item in entries if not item.is_dir()}
            if not required.issubset(names):
                raise BuildError("Original JAR lacks required web resources.")
            on_disk = set()
            for path in webroot_dir.rglob("*"):
                if path.is_symlink():
                    raise BuildError("Webroot contains a symbolic link.")
                if path.is_file():
                    on_disk.add("webroot/" + path.relative_to(webroot_dir).as_posix())
            expected = {name for name in names if name.startswith("webroot/")}
            if on_disk != expected:
                raise BuildError("Webroot files differ from the original inventory.")
            fd, temp_name = tempfile.mkstemp(prefix=".guuu-jar-", dir=output.parent)
            os.close(fd)
            with zipfile.ZipFile(temp_name, "w") as target:
                for item in entries:
                    data = source.read(item)
                    if item.filename.startswith("webroot/") and not item.is_dir():
                        path = webroot_dir / item.filename.removeprefix("webroot/")
                        _regular_file(path)
                        updated = path.read_bytes()
                        if item.filename not in required and updated != data:
                            raise BuildError("A resource outside the reviewed set changed.")
                        data = updated
                    target.writestr(copy.copy(item), data)
            with zipfile.ZipFile(temp_name) as candidate:
                if candidate.testzip() is not None:
                    raise BuildError("Candidate JAR failed its CRC check.")
            # Atomic publication without replacing any existing path, even in a race.
            os.link(temp_name, output)
    finally:
        if temp_name is not None:
            Path(temp_name).unlink(missing_ok=True)


def _run(command: list[str], cwd: Path) -> None:
    try:
        result = subprocess.run(command, cwd=cwd, check=False, timeout=1800)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise BuildError(f"Could not complete {command[0]}.") from error
    if result.returncode:
        raise BuildError(f"Build command failed: {command[0]}.")


def build(original: Path, checkout: Path, output: Path, ant: str = "ant", java: str = "java") -> str:
    original, checkout, output = Path(original).absolute(), Path(checkout).resolve(), Path(output).absolute()
    _regular_file(original)
    if sha256_file(original) != ORIGINAL_SHA256:
        raise BuildError("Original JAR SHA-256 does not match the pinned image.")
    if os.path.lexists(output) or not output.parent.is_dir():
        raise BuildError("Output must be a new path in an existing directory.")
    if output.resolve().is_relative_to(checkout):
        raise BuildError("Output must be outside the Peergos checkout.")
    verify_checkout(checkout)
    if (checkout / "server").is_symlink() or os.path.lexists(checkout / "server/webroot"):
        raise BuildError("Use a fresh checkout without a pre-existing server/webroot.")
    _run([ant, "ui"], checkout)
    verify_checkout(checkout)
    built = checkout / "server/webroot"
    for name in BUILD_OUTPUTS:
        path = built / name
        _regular_file(path)
        if path.resolve() != path:
            raise BuildError("Build output contains a symbolic link.")
    if sha256_file(built / "apps/sandbox/sandbox.js") != SOURCE_HASHES["assets/apps/sandbox/sandbox.js"]:
        raise BuildError("Built sandbox does not match the reviewed source.")
    js = (built / "js/peergos.js").read_bytes()
    if (b"guuu-navigate" not in js or b"guuu-module" not in js
            or b"if (app.name === guuuSuite.appName)" not in js
            or b"const isGuuuLaunch =" not in js
            or b".filter(a => !a.folderAction || a.name === guuuSuite.appName)" not in js):
        raise BuildError("Built interface lacks the GUUU navigation or launcher fix.")
    with tempfile.TemporaryDirectory(prefix="guuu-native-") as temp:
        root = extract_webroot(original, Path(temp) / "original")
        for name in BUILD_OUTPUTS:
            shutil.copyfile(built / name, root / name)
        _run([java, "AddSri.java", str(root)], checkout)
        _run([java, "AddSri.java", str(root), "-check"], checkout)
        rewrite_jar(original, root, output)
    return sha256_file(output)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--original", required=True, type=Path, help="pinned stock Peergos JAR")
    parser.add_argument("--checkout", required=True, type=Path, help="reviewed and patched web-ui checkout")
    parser.add_argument("--output", required=True, type=Path, help="new candidate JAR outside the checkout")
    parser.add_argument("--ant", default="ant", help="Apache Ant executable")
    parser.add_argument("--java", default="java", help="Java 25 executable")
    args = parser.parse_args(argv)
    try:
        digest = build(args.original, args.checkout, args.output, args.ant, args.java)
    except (BuildError, OSError, zipfile.BadZipFile) as error:
        print(f"Candidate build refused. {error}", file=sys.stderr)
        return 2
    print(f"SHA256 {digest}  {args.output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
