"""Hermetic safety checks for the isolated stock Peergos QA launcher."""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zipfile

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("peergos_stock_qa", ROOT / "tools/peergos_stock_qa.py")
qa = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(qa)


class StockPeergosQATests(unittest.TestCase):
    def test_java_command_is_local_and_contains_no_credentials(self):
        command = qa.build_java_command(Path("/qa/Peergos.jar"), Path("/qa/a"), 18991, 19991)
        self.assertIn("-Xmx512m", command)
        self.assertEqual(command[command.index("-listen-host") + 1], "127.0.0.1")
        self.assertEqual(command[command.index("-proxy-target") + 1], "/ip4/127.0.0.1/tcp/19991")
        self.assertEqual(command[command.index("-max-daily-signups") + 1], "20")
        self.assertFalse(any("password" in value.lower() for value in command))
        for port, proxy in [(80, 19991), (18991, 18992), (18992, 0), (18991, 65536)]:
            with self.subTest(port=port, proxy=proxy), self.assertRaises(qa.QAError):
                qa.build_java_command(Path("/qa/jar"), Path("/qa/a"), port, proxy)

    def test_scope_denies_external_network_and_caps_resources(self):
        command = qa.build_scope_command(Path("/qa/tool.py"), "a", Path("/qa/a"), Path("/qa/jar"), "guuu-stock-qa-test.scope")
        for setting in ("MemoryMax=768M", "MemorySwapMax=0", "CPUQuota=75%", "TasksMax=256",
                        "IPAddressDeny=any", "IPAddressAllow=localhost"):
            self.assertIn("--property=" + setting, command)
        self.assertIn("_inside", command)
        self.assertNotIn("peergos.password", " ".join(command))

    def test_effective_cgroup_limits_are_required(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "cgroup"
            group = root / "qa.scope"
            group.mkdir(parents=True)
            proc = Path(tmp) / "proc-cgroup"
            proc.write_text("0::/qa.scope\n")
            (group / "memory.max").write_text(str(qa.MEMORY_MAX))
            (group / "memory.swap.max").write_text("0")
            (group / "cpu.max").write_text("75000 100000")
            self.assertEqual(qa.verify_cgroup(root, proc), group)
            for name, value in (("memory.max", "max"), ("memory.swap.max", "1"),
                                ("cpu.max", "max 100000"), ("cpu.max", "100000 100000")):
                path = group / name
                old = path.read_text()
                path.write_text(value)
                with self.subTest(name=name, value=value), self.assertRaises(qa.QAError):
                    qa.verify_cgroup(root, proc)
                path.write_text(old)
            proc.write_text("0::/../other\n")
            with self.assertRaises(qa.QAError):
                qa.verify_cgroup(root, proc)

    def test_jar_digest_and_webroot_extraction_are_strict(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            archive = root / "release.jar"
            with zipfile.ZipFile(archive, "w") as z:
                z.writestr("webroot/index.html", "index")
                z.writestr("webroot/init-sw.js", "worker")
                z.writestr("private.txt", "excluded")
            digest = hashlib.sha256(archive.read_bytes()).hexdigest()
            with self.assertRaises(qa.QAError):
                qa.verify_jar(archive)
            with patch.object(qa, "JAR_SHA256", digest):
                qa.verify_jar(archive)
                qa.extract_webroot(archive, root / "webroot")
                with self.assertRaises(qa.QAError):
                    qa.extract_webroot(archive, root / "webroot")
            self.assertEqual({p.name for p in (root / "webroot").iterdir()}, {"index.html", "init-sw.js"})
            self.assertFalse((root / "private.txt").exists())

    def test_archive_path_traversal_and_symlinks_are_rejected_before_extraction(self):
        for name, mode in (("webroot/../escape", 0), ("webroot/link", 0o120777 << 16)):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                archive = root / "release.jar"
                with zipfile.ZipFile(archive, "w") as z:
                    z.writestr("webroot/index.html", "index")
                    z.writestr("webroot/init-sw.js", "worker")
                    entry = zipfile.ZipInfo(name)
                    entry.external_attr = mode
                    z.writestr(entry, "bad")
                with patch.object(qa, "verify_jar"):
                    with self.assertRaises(qa.QAError):
                        qa.extract_webroot(archive, root / "webroot")
                self.assertFalse((root / "webroot").exists())
                self.assertFalse((root / "escape").exists())

    def test_existing_or_symlink_state_is_never_reused(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            existing = root / "existing"
            existing.mkdir()
            marker = existing / "keep"
            marker.write_text("untouched")
            link = root / "link"
            link.symlink_to(existing, target_is_directory=True)
            for path in (existing, link):
                with self.subTest(path=path), self.assertRaises(qa.QAError):
                    qa.run(argparse.Namespace(jar=root / "jar", state_dir=path, instance="a"))
            self.assertEqual(marker.read_text(), "untouched")

    def test_network_filter_refuses_missing_rules_without_connecting(self):
        result = subprocess.CompletedProcess([], 0, stdout="IPAddressAllow=127.0.0.0/8\nIPAddressDeny=\n")
        with patch.object(qa.subprocess, "run", return_value=result) as run, patch.object(qa.socket, "socket") as sock:
            with self.assertRaises(qa.QAError):
                qa.verify_network_filter("guuu-stock-qa-test.scope")
            self.assertEqual(run.call_count, 1)
            sock.assert_not_called()

    def test_stop_refuses_unrelated_scope(self):
        with patch.object(qa.subprocess, "run") as run:
            with self.assertRaises(qa.QAError):
                qa.stop_scope("production.service", None)
            run.assert_not_called()


if __name__ == "__main__":
    unittest.main()
