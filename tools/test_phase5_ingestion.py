#!/usr/bin/env python3
"""Run the hermetic Phase 5 ingestion tests in a disposable virtualenv.

This entry point installs only the pinned test dependencies from
``tests/requirements-schema-test.txt``. It does not install dependencies for
the production CLI, activate a shell environment, or run the media pipeline.
Package installation may need network access for this test-only lockfile.
"""

from __future__ import annotations

import os
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Callable, TextIO


REPO_ROOT = Path(__file__).resolve().parents[1]
REQUIREMENTS_FILE = Path("tests") / "requirements-schema-test.txt"
TEST_MODULE = "tests.phase5.test_ingest_media"
TEMP_DIRECTORY_PREFIX = "guuu-phase5-ingestion-"


def _venv_python(venv_dir: Path, os_name: str | None = None) -> Path:
    """Return the interpreter path created by ``python -m venv``."""
    platform_name = os.name if os_name is None else os_name
    if platform_name == "nt":
        return venv_dir / "Scripts" / "python.exe"
    return venv_dir / "bin" / "python"


def _run_command(
    runner: Callable[..., subprocess.CompletedProcess],
    command: list[str],
    *,
    cwd: Path,
    step: str,
    error_stream: TextIO,
) -> int:
    """Run a command without a shell and return its exact exit code."""
    try:
        result = runner(command, cwd=cwd, check=False, shell=False)
    except OSError as error:
        print(f"{step}: impossible de lancer la commande ({error}).", file=error_stream)
        return 127
    return result.returncode


def run_phase5_ingestion(
    *,
    repo_root: str | Path = REPO_ROOT,
    python_executable: str | None = None,
    command_runner: Callable[..., subprocess.CompletedProcess] | None = None,
    temp_directory_factory: Callable[..., object] | None = None,
    error_stream: TextIO | None = None,
) -> int:
    """Install the test lock temporarily, run only ingestion tests, then clean up.

    The injectable factories keep setup/cleanup and exit-code handling
    independently testable without installing packages in unit tests.
    """
    root = Path(repo_root).resolve()
    requirements = root / REQUIREMENTS_FILE
    errors = sys.stderr if error_stream is None else error_stream
    runner = subprocess.run if command_runner is None else command_runner
    temporary_directory = (
        tempfile.TemporaryDirectory
        if temp_directory_factory is None
        else temp_directory_factory
    )
    base_python = sys.executable if python_executable is None else python_executable

    if not requirements.is_file():
        print(f"Fichier de dépendances de test absent : {requirements}", file=errors)
        return 2

    try:
        with temporary_directory(prefix=TEMP_DIRECTORY_PREFIX) as temporary_root:
            venv_dir = Path(temporary_root) / "venv"
            status = _run_command(
                runner,
                [base_python, "-m", "venv", str(venv_dir)],
                cwd=root,
                step="Création du venv temporaire",
                error_stream=errors,
            )
            if status != 0:
                return status

            venv_python = str(_venv_python(venv_dir))
            status = _run_command(
                runner,
                [
                    venv_python,
                    "-m",
                    "pip",
                    "install",
                    "--disable-pip-version-check",
                    "--no-input",
                    "-r",
                    str(requirements),
                ],
                cwd=root,
                step="Installation des dépendances de test",
                error_stream=errors,
            )
            if status != 0:
                return status

            return _run_command(
                runner,
                [venv_python, "-m", "unittest", "-v", TEST_MODULE],
                cwd=root,
                step="Exécution des tests d’ingestion Phase 5",
                error_stream=errors,
            )
    except OSError as error:
        print(f"Préparation de l’environnement temporaire impossible ({error}).", file=errors)
        return 1


def main() -> int:
    try:
        return run_phase5_ingestion()
    except KeyboardInterrupt:
        print("Exécution interrompue; l’environnement temporaire est nettoyé.", file=sys.stderr)
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
