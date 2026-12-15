#!/usr/bin/env python3
"""Check or apply the GUUU patch to an exact, clean Peergos web-ui checkout."""

from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path


WEB_UI_REV = "d240ea420338713aa8ac6c4c1b2bba08aaf79dd5"
PEERGOS_REV = "9de7934d65a9cd6460468ce1cafae87808128667"
ROOT = Path(__file__).resolve().parents[1]
PATCH = ROOT / "integrations/peergos-web-ui/cycle116.patch"


class PatchError(ValueError):
    pass


def git(root: Path, *args: str) -> str:
    try:
        result = subprocess.run(
            ["git", "-C", str(root), *args], capture_output=True, text=True,
            check=False, timeout=30,
        )
    except (OSError, subprocess.TimeoutExpired):
        raise PatchError("Git could not be run safely.") from None
    if result.returncode:
        raise PatchError(f"Git command failed: {args[0]}.")
    return result.stdout.strip()


def check_checkout(checkout: Path, patch: Path = PATCH, *, apply: bool = False) -> None:
    """Never reset, fetch, commit or modify a checkout except for an explicit apply."""
    checkout = checkout.resolve()
    patch = patch.absolute()
    if not checkout.is_dir() or not patch.is_file() or patch.is_symlink():
        raise PatchError("A checkout and a regular patch file are required.")
    if Path(git(checkout, "rev-parse", "--show-toplevel")).resolve() != checkout:
        raise PatchError("The checkout must be the web-ui repository root.")
    if git(checkout, "rev-parse", "HEAD") != WEB_UI_REV:
        raise PatchError("The web-ui revision does not match the reviewed revision.")
    submodule = checkout / "peergos"
    if not submodule.is_dir() or submodule.is_symlink():
        raise PatchError("The Peergos submodule is missing or unsafe.")
    if Path(git(submodule, "rev-parse", "--show-toplevel")).resolve() != submodule:
        raise PatchError("The Peergos submodule is not initialized.")
    if git(submodule, "rev-parse", "HEAD") != PEERGOS_REV:
        raise PatchError("The Peergos submodule revision does not match the reviewed revision.")
    if git(submodule, "status", "--porcelain", "--untracked-files=all"):
        raise PatchError("The Peergos submodule is not clean.")
    if git(checkout, "status", "--porcelain", "--untracked-files=all"):
        raise PatchError("The web-ui checkout is not clean. Use a new checkout.")
    git(checkout, "apply", "--check", str(patch))
    if apply:
        git(checkout, "apply", str(patch))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkout", required=True, type=Path, help="clean web-ui repository root")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="check only (default)")
    mode.add_argument("--apply", action="store_true", help="apply to this clean checkout")
    args = parser.parse_args(argv)
    try:
        check_checkout(args.checkout, apply=args.apply)
    except PatchError as error:
        print(f"Patch refused. {error}", file=sys.stderr)
        return 2
    print("Patch applied to the checkout." if args.apply else "Checkout and patch verified.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
