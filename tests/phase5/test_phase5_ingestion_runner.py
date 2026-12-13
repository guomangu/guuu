"""Hermetic tests for the disposable Phase 5 ingestion test entry point."""

from __future__ import annotations

import importlib.util
import io
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock


PROJECT_ROOT = Path(__file__).resolve().parents[2]
RUNNER_PATH = PROJECT_ROOT / "tools" / "test_phase5_ingestion.py"
SPEC = importlib.util.spec_from_file_location("guuu_phase5_ingestion_runner", RUNNER_PATH)
if SPEC is None or SPEC.loader is None:
    raise RuntimeError(f"Could not load test entry point at {RUNNER_PATH}")
runner = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(runner)


class TrackingTemporaryDirectory:
    def __init__(self, path: Path):
        self.path = path
        self.entered = False
        self.exited = False

    def __enter__(self) -> Path:
        self.entered = True
        return self.path

    def __exit__(self, *_args) -> bool:
        self.exited = True
        return False


class Phase5IngestionRunnerTests(unittest.TestCase):
    def setUp(self):
        self.repo_root = PROJECT_ROOT.resolve()
        self.temporary_root = Path(tempfile.gettempdir()) / "guuu-phase46-fake-venv"
        self.temporary_directory = TrackingTemporaryDirectory(self.temporary_root)
        self.created_with = []

        def temporary_directory_factory(**kwargs):
            self.created_with.append(kwargs)
            return self.temporary_directory

        self.temporary_directory_factory = temporary_directory_factory

    def make_command_runner(self, return_codes):
        remaining_codes = iter(return_codes)
        calls = []

        def command_runner(command, **kwargs):
            calls.append((command, kwargs))
            return subprocess.CompletedProcess(command, next(remaining_codes))

        return command_runner, calls

    def test_import_resolves_checkout_root_independently_of_current_directory(self):
        original_directory = Path.cwd()
        with tempfile.TemporaryDirectory() as external_directory:
            try:
                os.chdir(external_directory)
                spec = importlib.util.spec_from_file_location(
                    "guuu_phase5_runner_from_other_cwd", RUNNER_PATH,
                )
                self.assertIsNotNone(spec)
                self.assertIsNotNone(spec.loader)
                imported = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(imported)
                self.assertEqual(PROJECT_ROOT.resolve(), imported.REPO_ROOT)
            finally:
                os.chdir(original_directory)

    def test_success_installs_only_lock_then_runs_only_ingestion_suite_and_cleans(self):
        command_runner, calls = self.make_command_runner([0, 0, 0])
        errors = io.StringIO()

        status = runner.run_phase5_ingestion(
            repo_root=self.repo_root,
            python_executable="/python/base",
            command_runner=command_runner,
            temp_directory_factory=self.temporary_directory_factory,
            error_stream=errors,
        )

        venv_directory = self.temporary_root / "venv"
        venv_python = str(runner._venv_python(venv_directory, os_name="posix"))
        requirements = str(self.repo_root / "tests" / "requirements-schema-test.txt")
        expected_commands = [
            ["/python/base", "-m", "venv", str(venv_directory)],
            [
                venv_python,
                "-m",
                "pip",
                "install",
                "--disable-pip-version-check",
                "--no-input",
                "-r",
                requirements,
            ],
            [venv_python, "-m", "unittest", "-v", "tests.phase5.test_ingest_media"],
        ]

        self.assertEqual(0, status)
        self.assertEqual(expected_commands, [command for command, _kwargs in calls])
        self.assertTrue(self.temporary_directory.entered)
        self.assertTrue(self.temporary_directory.exited)
        self.assertEqual([{"prefix": runner.TEMP_DIRECTORY_PREFIX}], self.created_with)
        self.assertEqual("", errors.getvalue())
        for _command, kwargs in calls:
            self.assertEqual(self.repo_root, kwargs["cwd"])
            self.assertFalse(kwargs["shell"])
            self.assertFalse(kwargs["check"])

    def test_install_failure_code_propagates_and_temp_environment_is_cleaned(self):
        command_runner, calls = self.make_command_runner([0, 23, 0])

        status = runner.run_phase5_ingestion(
            repo_root=self.repo_root,
            python_executable="python-base",
            command_runner=command_runner,
            temp_directory_factory=self.temporary_directory_factory,
            error_stream=io.StringIO(),
        )

        self.assertEqual(23, status)
        self.assertEqual(2, len(calls), "the suite must not run after an install failure")
        self.assertTrue(self.temporary_directory.exited)

    def test_test_failure_code_propagates_and_temp_environment_is_cleaned(self):
        command_runner, calls = self.make_command_runner([0, 0, 41])

        status = runner.run_phase5_ingestion(
            repo_root=self.repo_root,
            python_executable="python-base",
            command_runner=command_runner,
            temp_directory_factory=self.temporary_directory_factory,
            error_stream=io.StringIO(),
        )

        self.assertEqual(41, status)
        self.assertEqual(3, len(calls))
        self.assertTrue(self.temporary_directory.exited)

    def test_venv_creation_failure_code_propagates_and_cleans(self):
        command_runner, calls = self.make_command_runner([29, 0, 0])

        status = runner.run_phase5_ingestion(
            repo_root=self.repo_root,
            python_executable="python-base",
            command_runner=command_runner,
            temp_directory_factory=self.temporary_directory_factory,
            error_stream=io.StringIO(),
        )

        self.assertEqual(29, status)
        self.assertEqual(1, len(calls))
        self.assertTrue(self.temporary_directory.exited)

    def test_oserror_starting_subprocess_returns_127_and_cleans(self):
        command_runner = mock.Mock(side_effect=FileNotFoundError("python missing"))
        errors = io.StringIO()

        status = runner.run_phase5_ingestion(
            repo_root=self.repo_root,
            python_executable="missing-python",
            command_runner=command_runner,
            temp_directory_factory=self.temporary_directory_factory,
            error_stream=errors,
        )

        self.assertEqual(127, status)
        self.assertTrue(self.temporary_directory.exited)
        self.assertIn("impossible de lancer la commande", errors.getvalue())

    def test_missing_lock_fails_before_tempdir_or_subprocess(self):
        command_runner = mock.Mock()
        temporary_factory = mock.Mock()
        errors = io.StringIO()

        status = runner.run_phase5_ingestion(
            repo_root=self.temporary_root,
            python_executable="python-base",
            command_runner=command_runner,
            temp_directory_factory=temporary_factory,
            error_stream=errors,
        )

        self.assertEqual(2, status)
        command_runner.assert_not_called()
        temporary_factory.assert_not_called()
        self.assertIn("Fichier de dépendances de test absent", errors.getvalue())


if __name__ == "__main__":
    unittest.main()
