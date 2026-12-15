"""Mock-only contract tests for the unified local validation entry point."""

from __future__ import annotations

import contextlib
import importlib.util
import io
import os
import subprocess
import sys
import unittest
from pathlib import Path
from unittest import mock


PROJECT_ROOT = Path(__file__).resolve().parents[2]
RUNNER_PATH = PROJECT_ROOT / "tools" / "run_validation.py"
SPEC = importlib.util.spec_from_file_location("project_validation_runner", RUNNER_PATH)
if SPEC is None or SPEC.loader is None:
    raise RuntimeError(f"Validation runner is missing or not importable: {RUNNER_PATH}")
runner = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = runner
SPEC.loader.exec_module(runner)


class ProjectValidationRunnerTests(unittest.TestCase):
    def test_build_suites_explicitly_lists_required_suites_in_order(self):
        suites = runner.build_suites(PROJECT_ROOT, python="python-test", node="node-test")

        self.assertEqual(
            [suite.name for suite in suites],
            [
                "Media Center Phase 3",
                "Calendar release catalog",
                "Phase 4 (all test files)",
                "Preview (all unittest modules)",
                "Phase 5 safe local tests (mocked runner and configuration)",
                "Peergos manifest permission audit",
                "Peergos Custom Apps installation bundle",
                "Unified Peergos Custom App suite bundle and preview",
                "Peergos native JAR assembly",
                "Peergos native launcher regression",
                "Peergos native resources and worker recovery",
                "Standalone Media Center package",
                "Standalone Media Center catalog",
                "Community candidate inventory",
            ],
        )
        self.assertEqual(
            suites[0].command,
            ("node-test", "--test", "peergos-mediacenter/tests/phase3.test.cjs",
             "peergos-mediacenter/tests/cycle125-chosen-file-url.test.cjs",
             "peergos-mediacenter/tests/cycle125-scanner-dedup.test.cjs"),
        )
        self.assertEqual(
            suites[1].command,
            ("node-test", "--test", "peergos-calendar-view/tests/media-release-catalog.test.cjs"),
        )
        phase4_files = tuple(
            path.relative_to(PROJECT_ROOT).as_posix()
            for path in sorted((PROJECT_ROOT / "peergos-phase4-tests").glob("*.test.cjs"))
        )
        self.assertTrue(phase4_files)
        self.assertEqual(suites[2].command, ("node-test", "--test", *phase4_files))
        self.assertEqual(
            suites[3].command,
            (
                "python-test",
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
        )
        self.assertEqual(
            suites[4].command,
            (
                "python-test",
                "-B",
                "-m",
                "unittest",
                "-v",
                "tests.phase5.test_phase5_ingestion_runner",
                "tests.phase5.test_public_media_config",
                "tests.phase5.test_peergos_secure_config",
                "tests.phase5.test_peergos_resource_preflight",
                "tests.phase5.test_run_peergos_podman.PeergosAdaptiveResourceBudgetTests",
                "tests.phase5.test_project_validation_runner",
            ),
        )
        self.assertEqual(
            suites[5].command,
            ("python-test", "-B", "tools/audit_peergos_permissions.py"),
        )
        self.assertEqual(
            suites[6].command,
            ("python-test", "-B", "-m", "unittest", "-v", "tests.test_peergos_app_bundle"),
        )
        self.assertEqual(
            suites[7].command,
            ("python-test", "-B", "-m", "unittest", "-v", "tests.test_peergos_suite"),
        )
        self.assertEqual(
            suites[8].command,
            ("python-test", "-B", "-m", "unittest", "-v", "tests.test_assemble_peergos_native_jar",
             "tests.test_assemble_peergos_cycle132"),
        )
        self.assertEqual(
            suites[9].command,
            ("python-test", "-B", "-m", "unittest", "-v", "tests.test_peergos_launcher_cycle119",
             "tests.test_peergos_release_runner", "tests.test_peergos_inline_cycle124",
             "tests.test_peergos_native_cycle125"),
        )
        self.assertIn("tests.test_peergos_reconnect_cycle127", suites[10].command)
        self.assertIn("tests.test_peergos_cycle126_inventory", suites[10].command)
        self.assertIn("tests.test_peergos_cycle126_permissions", suites[10].command)
        self.assertEqual(
            suites[11].command,
            ("python-test", "-B", "-m", "unittest", "-v", "tests.test_package_standalone_mediacenter"),
        )
        self.assertEqual(
            suites[12].command,
            ("node-test", "--test", "standalone/peergos-mediacenter/tests/catalog.test.cjs"),
        )
        self.assertEqual(
            suites[13].command,
            ("python-test", "-B", "-m", "unittest", "-v", "tests.test_community_candidates"),
        )
        rendered = " ".join(" ".join(suite.command) for suite in suites)
        for excluded in (
            "test_ingest_media",
            "test_media_resource_caps",
            "tools/test_phase5_ingestion.py",
            ".env",
            "ffmpeg",
        ):
            self.assertNotIn(excluded, rendered)
        podman_args = [
            arg for suite in suites for arg in suite.command
            if arg.startswith("tests.phase5.test_run_peergos_podman")
        ]
        self.assertEqual(podman_args, [
            "tests.phase5.test_run_peergos_podman.PeergosAdaptiveResourceBudgetTests"
        ])

    def test_default_root_is_derived_from_runner_file_not_current_directory(self):
        original_cwd = Path.cwd()
        other_dir = original_cwd.parent
        try:
            os.chdir(other_dir)
            suites = runner.build_suites(python="python-test", node="node-test")
        finally:
            os.chdir(original_cwd)

        root_from_runner = Path(runner.__file__).resolve().parents[1]
        self.assertEqual(root_from_runner, PROJECT_ROOT)
        self.assertEqual(
            suites[2].command[2:],
            tuple(path.relative_to(PROJECT_ROOT).as_posix()
                  for path in sorted((PROJECT_ROOT / "peergos-phase4-tests").glob("*.test.cjs"))),
        )

    def test_ingestion_runner_is_added_only_by_explicit_opt_in(self):
        default_suites = runner.build_suites(PROJECT_ROOT, python="python-test", node="node-test")
        opt_in_suites = runner.build_suites(
            PROJECT_ROOT, python="python-test", node="node-test", include_ingestion=True
        )

        self.assertEqual(len(opt_in_suites), len(default_suites) + 1)
        ingestion = opt_in_suites[-1]
        self.assertIn("ingestion", ingestion.name.lower())
        self.assertIn("pip may use network", ingestion.name)
        self.assertEqual(
            ingestion.command,
            ("python-test", "-B", "tools/test_phase5_ingestion.py"),
        )
        self.assertFalse(any("test_phase5_ingestion.py" in " ".join(s.command) for s in default_suites))

    def test_run_suites_is_sequential_uses_shell_false_and_keeps_each_exit_code(self):
        suites = [
            runner.Suite("first", ("cmd-first", "arg")),
            runner.Suite("second", ("cmd-second",)),
            runner.Suite("third", ("cmd-third",)),
        ]
        output: list[str] = []
        statuses = iter((0, 7, 0))
        invoked: list[tuple[list[str], dict[str, object]]] = []

        def fake_run(command, **kwargs):
            invoked.append((command, kwargs))
            return subprocess.CompletedProcess(command, next(statuses))

        result = runner.run_suites(suites, PROJECT_ROOT, run=fake_run, output=output.append)

        self.assertEqual(result, 1)
        self.assertEqual([command for command, _ in invoked], [list(suite.command) for suite in suites])
        for _command, kwargs in invoked:
            self.assertEqual(kwargs, {"cwd": str(PROJECT_ROOT), "shell": False, "check": False})
        self.assertEqual(
            [line for line in output if "START " in line],
            ["[1/3] START first", "[2/3] START second", "[3/3] START third"],
        )
        self.assertIn("[2/3] FAIL second; exit=7", output)
        self.assertIn("Failed suites: second=7", output)
        self.assertIn("Global exit=1", output)

    def test_oserror_is_reported_as_127_and_later_suite_still_runs(self):
        suites = [runner.Suite("missing command", ("missing",)), runner.Suite("after", ("ok",))]
        output: list[str] = []
        invoked: list[list[str]] = []

        def fake_run(command, **_kwargs):
            invoked.append(command)
            if command[0] == "missing":
                raise OSError("synthetic launch failure")
            return subprocess.CompletedProcess(command, 0)

        self.assertEqual(
            runner.run_suites(suites, PROJECT_ROOT, run=fake_run, output=output.append), 1
        )
        self.assertEqual(invoked, [["missing"], ["ok"]])
        self.assertTrue(any("FAIL missing command; exit=127" in line for line in output))
        self.assertTrue(any("Failed suites: missing command=127" in line for line in output))

    def test_keyboard_interrupt_returns_130_and_does_not_launch_later_suite(self):
        suites = [
            runner.Suite("first", ("first",)),
            runner.Suite("interrupted", ("interrupt",)),
            runner.Suite("not started", ("last",)),
        ]
        output: list[str] = []
        invoked: list[list[str]] = []

        def fake_run(command, **_kwargs):
            invoked.append(command)
            if command[0] == "interrupt":
                raise KeyboardInterrupt
            return subprocess.CompletedProcess(command, 5)

        result = runner.run_suites(suites, PROJECT_ROOT, run=fake_run, output=output.append)

        self.assertEqual(result, 130)
        self.assertEqual(invoked, [["first"], ["interrupt"]])
        self.assertIn("[2/3] INTERRUPTED interrupted; exit=130", output)
        self.assertIn("Failures before interruption: first=5", output)
        self.assertIn("Global exit=130", output)

    def test_help_warns_that_opt_in_ingestion_may_use_pip_and_network(self):
        stdout = io.StringIO()
        with (
            mock.patch.object(sys, "argv", ["tools/run_validation.py"]),
            contextlib.redirect_stdout(stdout),
            self.assertRaises(SystemExit) as raised,
        ):
            runner.main(["--help"])

        self.assertEqual(raised.exception.code, 0)
        help_text = " ".join(stdout.getvalue().lower().split())
        self.assertIn("usage: run_validation.py", help_text)
        self.assertIn("--include-ingestion", help_text)
        self.assertIn("pip", help_text)
        self.assertIn("network", help_text)
        self.assertIn("default mode does not read the repository's real .env", help_text)
        self.assertIn("loopback", help_text)
        self.assertIn("ephemeral ports", help_text)


if __name__ == "__main__":
    unittest.main()
