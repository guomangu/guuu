#!/usr/bin/env python3
"""Run the repository's hermetic validation suites in a fixed sequence.

The default path does not load the repository's real ``.env`` or invoke media
ingestion. Preview tests start only short-lived synthetic HTTP listeners on
loopback and ephemeral ports; no public request or external, long-running, or
production service is contacted. The ingestion runner is opt-in because its
isolated bootstrap may ask pip to contact a package index.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Sequence


@dataclass(frozen=True)
class Suite:
    """One named command, executed with the repository as its working dir."""

    name: str
    command: tuple[str, ...]


def build_suites(
    repo_root: Path | None = None,
    *,
    python: str | None = None,
    node: str = "node",
    include_ingestion: bool = False,
) -> list[Suite]:
    """Build the explicit validation sequence without consulting the shell."""

    root = Path(repo_root).resolve() if repo_root is not None else Path(__file__).resolve().parents[1]
    python_cmd = python or sys.executable
    phase4_tests = sorted((root / "peergos-phase4-tests").glob("*.test.cjs"))
    if not phase4_tests:
        raise FileNotFoundError(f"No Phase 4 test files found under {root / 'peergos-phase4-tests'}")

    suites = [
        Suite(
            "Media Center Phase 3",
            (node, "--test", "peergos-mediacenter/tests/phase3.test.cjs",
             "peergos-mediacenter/tests/cycle125-chosen-file-url.test.cjs",
             "peergos-mediacenter/tests/cycle125-scanner-dedup.test.cjs"),
        ),
        Suite(
            "Calendar release catalog",
            (node, "--test", "peergos-calendar-view/tests/media-release-catalog.test.cjs"),
        ),
        Suite(
            "Phase 4 (all test files)",
            (node, "--test", *(path.relative_to(root).as_posix() for path in phase4_tests)),
        ),
        Suite(
            "Preview (all unittest modules)",
            (
                python_cmd,
                "-B",
                "-m",
                "unittest",
                "discover",
                "-s",
                "tests/preview",
                "-p",
                "test_*.py",
                "-v",
            ),
        ),
        Suite(
            "Phase 5 safe local tests (mocked runner and configuration)",
            (
                python_cmd,
                "-B",
                "-m",
                "unittest",
                "-v",
                "tests.phase5.test_phase5_ingestion_runner",
                "tests.phase5.test_public_media_config",
                "tests.phase5.test_peergos_secure_config",
                "tests.phase5.test_peergos_resource_preflight",
                "tests.phase5.test_run_peergos_podman.PeergosAdaptiveResourceBudgetTests",
                "tests.phase5.test_wait_for_bind_address",
                "tests.phase5.test_project_validation_runner",
            ),
        ),
        Suite(
            "Peergos manifest permission audit",
            (python_cmd, "-B", "tools/audit_peergos_permissions.py"),
        ),
        Suite(
            "Peergos Custom Apps installation bundle",
            (python_cmd, "-B", "-m", "unittest", "-v", "tests.test_peergos_app_bundle"),
        ),
        Suite(
            "Unified Peergos Custom App suite bundle and preview",
            (python_cmd, "-B", "-m", "unittest", "-v", "tests.test_peergos_suite"),
        ),
        Suite(
            "Peergos native JAR assembly",
            (python_cmd, "-B", "-m", "unittest", "-v", "tests.test_assemble_peergos_native_jar",
             "tests.test_assemble_peergos_cycle132", "tests.test_assemble_peergos_cycle134"),
        ),
        Suite(
            "Peergos native launcher regression",
            (python_cmd, "-B", "-m", "unittest", "-v", "tests.test_peergos_launcher_cycle119",
             "tests.test_peergos_release_runner", "tests.test_peergos_inline_cycle124",
             "tests.test_peergos_native_cycle125"),
        ),
        Suite(
            "Peergos native resources and worker recovery",
            (python_cmd, "-B", "-m", "unittest", "-v",
             "tests.test_peergos_cycle126_inventory", "tests.test_peergos_cycle126_patch",
             "tests.test_peergos_cycle126_permissions", "tests.test_peergos_cycle126_routing",
             "tests.test_peergos_reconnect_cycle127"),
        ),
        Suite(
            "Standalone Media Center package",
            (python_cmd, "-B", "-m", "unittest", "-v", "tests.test_package_standalone_mediacenter"),
        ),
        Suite(
            "Standalone Media Center catalog",
            (node, "--test", "standalone/peergos-mediacenter/tests/catalog.test.cjs"),
        ),
        Suite(
            "Community candidate inventory",
            (python_cmd, "-B", "-m", "unittest", "-v", "tests.test_community_candidates"),
        ),
    ]

    if include_ingestion:
        suites.append(
            Suite(
                "Phase 5 ingestion (explicit opt-in; pip may use network)",
                (python_cmd, "-B", "tools/test_phase5_ingestion.py"),
            )
        )
    return suites


def run_suites(
    suites: Sequence[Suite],
    repo_root: Path | None = None,
    *,
    run: Callable[..., subprocess.CompletedProcess] = subprocess.run,
    output: Callable[[str], object] | None = None,
) -> int:
    """Run commands serially, showing every suite and preserving its status."""

    root = Path(repo_root).resolve() if repo_root is not None else Path(__file__).resolve().parents[1]
    emit = output or print
    failures: list[tuple[str, int]] = []
    total = len(suites)

    for index, suite in enumerate(suites, start=1):
        emit(f"[{index}/{total}] START {suite.name}")
        emit(f"[{index}/{total}] argv={json.dumps(list(suite.command), ensure_ascii=False)}")
        try:
            completed = run(
                list(suite.command),
                cwd=str(root),
                shell=False,
                check=False,
            )
        except KeyboardInterrupt:
            emit(f"[{index}/{total}] INTERRUPTED {suite.name}; exit=130")
            if failures:
                emit("Failures before interruption: " + ", ".join(f"{name}={code}" for name, code in failures))
            emit("Global exit=130")
            return 130
        except OSError as error:
            code = 127
            failures.append((suite.name, code))
            emit(f"[{index}/{total}] FAIL {suite.name}; exit={code}; {error}")
            continue

        code = int(completed.returncode)
        if code == 0:
            emit(f"[{index}/{total}] PASS {suite.name}; exit=0")
        else:
            failures.append((suite.name, code))
            emit(f"[{index}/{total}] FAIL {suite.name}; exit={code}")

    if failures:
        emit("Failed suites: " + ", ".join(f"{name}={code}" for name, code in failures))
        emit("Global exit=1")
        return 1

    emit(f"All {total} suites passed; global exit=0")
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=(
            "Run the project's local validation suites sequentially. The default "
            "mode performs no ingestion or dependency installation. Preview tests "
            "use only short-lived synthetic HTTP listeners on loopback and "
            "ephemeral ports."
        ),
        epilog=(
            "--include-ingestion invokes the existing isolated Phase 5 ingestion "
            "runner. Its pip bootstrap may contact a package index over the network. "
            "The Preview suite starts only short-lived synthetic HTTP test servers "
            "on loopback and ephemeral ports; no public network or external/long-running "
            "service is contacted. The default mode does not read "
            "the repository's real .env or access Peergos, S3, real user media, "
            "cgroups, or ffmpeg."
        ),
    )
    parser.add_argument(
        "--include-ingestion",
        action="store_true",
        help="explicitly opt in to ingestion tests; pip may require network access",
    )
    args = parser.parse_args(argv)

    root = Path(__file__).resolve().parents[1]
    if args.include_ingestion:
        print("WARNING: opt-in ingestion runner may use pip and network access.")
    try:
        suites = build_suites(root, include_ingestion=args.include_ingestion)
    except (FileNotFoundError, OSError) as error:
        print(f"Cannot build validation plan: {error}", file=sys.stderr)
        return 2
    return run_suites(suites, root)


if __name__ == "__main__":
    raise SystemExit(main())
