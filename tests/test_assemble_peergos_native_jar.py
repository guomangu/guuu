"""Hermetic tests for assembling the pinned Peergos native UI candidate."""

import hashlib
import stat
import shutil
import subprocess
import sys
import tempfile
import unittest
import warnings
import zipfile
from unittest.mock import patch
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import assemble_peergos_native_jar as assembly


RESOURCE_NAMES = (
    "apps/sandbox/sandbox.html",
    "apps/sandbox/sandbox.js",
    "css/peergos.css",
    "index.html",
    "js/peergos.js",
    "secret.html",
)


class NativeJarAssemblyTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.original = self.root / "original.jar"
        self.output = self.root / "candidate.jar"
        self.expanded = self.root / "expanded"
        with zipfile.ZipFile(self.original, "w", zipfile.ZIP_DEFLATED) as jar:
            jar.writestr("META-INF/MANIFEST.MF", b"Main-Class: peergos.server.Main\n")
            jar.writestr("peergos/server/Main.class", b"\xca\xfe\xba\xbeoriginal class")
            jar.writestr("lib/other.bin", b"unchanged dependency")
            jar.writestr("webroot/other.txt", b"unchanged web resource")
            for name in RESOURCE_NAMES:
                jar.writestr("webroot/" + name, ("old " + name).encode())

    def extract(self):
        return assembly.extract_webroot(self.original, self.expanded)

    def modify_resources(self, webroot):
        for name in RESOURCE_NAMES:
            (webroot / name).write_bytes(("new " + name).encode())

    def test_hash_and_rewrite_preserve_classes_and_all_other_entries(self):
        self.assertEqual(hashlib.sha256(self.original.read_bytes()).hexdigest(),
                         assembly.sha256_file(self.original))
        webroot = self.extract()
        self.assertEqual(self.expanded / "webroot", webroot)
        self.modify_resources(webroot)
        original_bytes = self.original.read_bytes()
        assembly.rewrite_jar(self.original, webroot, self.output)
        self.assertEqual(original_bytes, self.original.read_bytes())
        with zipfile.ZipFile(self.original) as old, zipfile.ZipFile(self.output) as new:
            self.assertIsNone(new.testzip())
            self.assertEqual(old.namelist(), new.namelist())
            changed = {name for name in old.namelist() if old.read(name) != new.read(name)}
            self.assertEqual({"webroot/" + name for name in RESOURCE_NAMES}, changed)
            self.assertEqual(old.read("peergos/server/Main.class"), new.read("peergos/server/Main.class"))
            for name in RESOURCE_NAMES:
                self.assertEqual((webroot / name).read_bytes(), new.read("webroot/" + name))

    def test_existing_destination_and_output_are_never_overwritten(self):
        self.expanded.mkdir()
        sentinel = self.expanded / "sentinel"
        sentinel.write_bytes(b"keep")
        with self.assertRaises((assembly.BuildError, FileExistsError)):
            self.extract()
        self.assertEqual(b"keep", sentinel.read_bytes())
        webroot = assembly.extract_webroot(self.original, self.root / "fresh")
        self.output.write_bytes(b"keep output")
        with self.assertRaises((assembly.BuildError, FileExistsError)):
            assembly.rewrite_jar(self.original, webroot, self.output)
        self.assertEqual(b"keep output", self.output.read_bytes())

    def test_archive_rejects_traversal_absolute_paths_and_backslashes(self):
        for name in ("../escape", "/webroot/escape", "webroot/../../escape", "webroot/..\\escape"):
            with self.subTest(name=name):
                archive = self.root / "unsafe.jar"
                with zipfile.ZipFile(archive, "w") as jar:
                    jar.writestr(name, b"unsafe")
                with self.assertRaises(assembly.BuildError):
                    assembly.extract_webroot(archive, self.root / "extract")
                self.assertFalse((self.root / "escape").exists())

    def test_archive_rejects_symlink_and_duplicate_entries(self):
        for kind in ("symlink", "duplicate"):
            with self.subTest(kind=kind):
                archive = self.root / (kind + ".jar")
                with zipfile.ZipFile(archive, "w") as jar:
                    if kind == "symlink":
                        entry = zipfile.ZipInfo("webroot/link")
                        entry.create_system = 3
                        entry.external_attr = (stat.S_IFLNK | 0o777) << 16
                        jar.writestr(entry, "../../outside")
                    else:
                        jar.writestr("webroot/duplicate", b"one")
                        with warnings.catch_warnings():
                            warnings.simplefilter("ignore", UserWarning)
                            jar.writestr("webroot/duplicate", b"two")
                with self.assertRaises(assembly.BuildError):
                    assembly.extract_webroot(archive, self.root / (kind + "-extract"))

    def test_rewrite_rejects_unexpected_or_missing_resources(self):
        webroot = self.extract()
        (webroot / "other.txt").write_bytes(b"unexpected change")
        with self.assertRaises(assembly.BuildError):
            assembly.rewrite_jar(self.original, webroot, self.output)
        self.assertFalse(self.output.exists())
        (webroot / "other.txt").write_bytes(b"unchanged web resource")
        (webroot / "index.html").unlink()
        with self.assertRaises(assembly.BuildError):
            assembly.rewrite_jar(self.original, webroot, self.output)
        self.assertFalse(self.output.exists())

    def test_signed_jar_is_rejected(self):
        with zipfile.ZipFile(self.original, "a") as jar:
            jar.writestr("META-INF/RELEASE.SF", b"signature")
        with self.assertRaises(assembly.BuildError):
            self.extract()
        self.assertFalse(self.expanded.exists())

    def test_rewrite_rejects_symlink_and_added_file(self):
        webroot = self.extract()
        extra = webroot / "unexpected.txt"
        extra.write_bytes(b"new")
        with self.assertRaises(assembly.BuildError):
            assembly.rewrite_jar(self.original, webroot, self.output)
        extra.unlink()
        extra.symlink_to(self.original)
        with self.assertRaises(assembly.BuildError):
            assembly.rewrite_jar(self.original, webroot, self.output)
        self.assertFalse(self.output.exists())

    def test_cli_rejects_unpinned_original_before_building(self):
        command = [sys.executable, "-B", str(Path(assembly.__file__).resolve()),
                   "--original", str(self.original), "--checkout", str(self.root / "absent"),
                   "--output", str(self.output), "--ant", "nonexistent-ant"]
        result = subprocess.run(command, capture_output=True, text=True, timeout=15)
        self.assertNotEqual(0, result.returncode, result.stdout + result.stderr)
        self.assertFalse(self.output.exists())
        self.assertNotIn("nonexistent-ant", result.stderr)

    def test_build_orchestrates_tools_and_publishes_only_on_success(self):
        checkout = self.root / "checkout"
        checkout.mkdir()
        built = checkout / "server/webroot"
        compiled_js = (b"guuu-navigate guuu-module if (app.name === guuuSuite.appName) "
                       b"const isGuuuLaunch = .filter(a => !a.folderAction || a.name === guuuSuite.appName)")

        def run_command(command, cwd):
            if command == ["test-ant", "ui"]:
                for name in assembly.BUILD_OUTPUTS:
                    path = built / name
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_bytes(compiled_js if name == "js/peergos.js" else b"new asset")

        hashes = {"assets/apps/sandbox/sandbox.js": hashlib.sha256(b"new asset").hexdigest()}
        with patch.object(assembly, "ORIGINAL_SHA256", assembly.sha256_file(self.original)), \
             patch.object(assembly, "SOURCE_HASHES", hashes), \
             patch.object(assembly, "verify_checkout") as verify, \
             patch.object(assembly, "_run", side_effect=run_command) as run:
            digest = assembly.build(self.original, checkout, self.output, "test-ant", "test-java")
        self.assertEqual(assembly.sha256_file(self.output), digest)
        self.assertEqual(2, verify.call_count)
        self.assertEqual(["test-ant", "ui"], run.call_args_list[0].args[0])
        self.assertEqual(["test-java", "AddSri.java"], run.call_args_list[1].args[0][:2])
        self.assertEqual("-check", run.call_args_list[2].args[0][-1])
        self.output.unlink()
        shutil.rmtree(built)
        with patch.object(assembly, "ORIGINAL_SHA256", assembly.sha256_file(self.original)), \
             patch.object(assembly, "verify_checkout"), \
             patch.object(assembly, "_run", side_effect=assembly.BuildError("failed")):
            with self.assertRaises(assembly.BuildError):
                assembly.build(self.original, checkout, self.output)
        self.assertFalse(self.output.exists())

    def test_build_rejects_missing_launcher_fix_markers(self):
        checkout = self.root / "checkout"
        checkout.mkdir()
        built = checkout / "server/webroot"
        markers = (b"guuu-navigate", b"guuu-module", b"if (app.name === guuuSuite.appName)",
                   b"const isGuuuLaunch =", b".filter(a => !a.folderAction || a.name === guuuSuite.appName)")
        for missing in markers:
            with self.subTest(missing=missing):
                def run_command(command, cwd):
                    self.assertEqual(["test-ant", "ui"], command)
                    for name in assembly.BUILD_OUTPUTS:
                        path = built / name
                        path.parent.mkdir(parents=True, exist_ok=True)
                        path.write_bytes(b" ".join(m for m in markers if m != missing)
                                         if name == "js/peergos.js" else b"new asset")

                hashes = {"assets/apps/sandbox/sandbox.js": hashlib.sha256(b"new asset").hexdigest()}
                with patch.object(assembly, "ORIGINAL_SHA256", assembly.sha256_file(self.original)), \
                     patch.object(assembly, "SOURCE_HASHES", hashes), \
                     patch.object(assembly, "verify_checkout"), \
                     patch.object(assembly, "_run", side_effect=run_command) as run:
                    with self.assertRaisesRegex(assembly.BuildError, "launcher fix"):
                        assembly.build(self.original, checkout, self.output, "test-ant", "test-java")
                    run.assert_called_once()
                self.assertFalse(self.output.exists())
                shutil.rmtree(built)

    def test_build_refuses_existing_build_tree_before_running_ant(self):
        checkout = self.root / "checkout"
        (checkout / "server/webroot").mkdir(parents=True)
        sentinel = checkout / "server/webroot/sentinel"
        sentinel.write_bytes(b"keep")
        with patch.object(assembly, "ORIGINAL_SHA256", assembly.sha256_file(self.original)), \
             patch.object(assembly, "verify_checkout"), patch.object(assembly, "_run") as run:
            with self.assertRaises(assembly.BuildError):
                assembly.build(self.original, checkout, self.output)
            run.assert_not_called()
        self.assertEqual(b"keep", sentinel.read_bytes())
        self.assertFalse(self.output.exists())

    def test_build_refuses_server_symlink_before_running_ant(self):
        checkout = self.root / "checkout"
        checkout.mkdir()
        elsewhere = self.root / "elsewhere"
        elsewhere.mkdir()
        (checkout / "server").symlink_to(elsewhere, target_is_directory=True)
        with patch.object(assembly, "ORIGINAL_SHA256", assembly.sha256_file(self.original)), \
             patch.object(assembly, "verify_checkout"), patch.object(assembly, "_run") as run:
            with self.assertRaises(assembly.BuildError):
                assembly.build(self.original, checkout, self.output)
            run.assert_not_called()
        self.assertEqual([], list(elsewhere.iterdir()))

    def test_build_refuses_output_inside_checkout(self):
        checkout = self.root / "checkout"
        checkout.mkdir()
        with patch.object(assembly, "ORIGINAL_SHA256", assembly.sha256_file(self.original)):
            with self.assertRaises(assembly.BuildError):
                assembly.build(self.original, checkout, checkout / "candidate.jar")
        self.assertFalse((checkout / "candidate.jar").exists())

    def test_checkout_rejects_modified_source_and_unexpected_status(self):
        checkout = self.root / "checkout"
        (checkout / "peergos").mkdir(parents=True)
        source = checkout / "src/test.js"
        source.parent.mkdir()
        source.write_bytes(b"reviewed")
        digest = hashlib.sha256(b"reviewed").hexdigest()

        def git(root, *args):
            if args == ("rev-parse", "--show-toplevel"):
                return str(root)
            if args == ("rev-parse", "HEAD"):
                return assembly.WEB_UI_REV if root == checkout else assembly.PEERGOS_REV
            if root == checkout:
                return " M src/test.js"
            return ""

        with patch.object(assembly, "SOURCE_HASHES", {"src/test.js": digest}), \
             patch.object(assembly, "_git", side_effect=git):
            assembly.verify_checkout(checkout)
            source.write_bytes(b"modified")
            with self.assertRaises(assembly.BuildError):
                assembly.verify_checkout(checkout)
            source.write_bytes(b"reviewed")
            with patch.object(assembly, "_git", side_effect=lambda root, *args:
                              " M src/test.js\n?? unexpected" if root == checkout and args[0] == "status"
                              else git(root, *args)):
                with self.assertRaises(assembly.BuildError):
                    assembly.verify_checkout(checkout)

    def test_checkout_without_git_is_rejected(self):
        checkout = self.root / "checkout"
        checkout.mkdir()
        with self.assertRaises((assembly.BuildError, OSError)):
            assembly.verify_checkout(checkout)


class MetadataCandidateAssemblyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import assemble_peergos_cycle129
        cls.assembly = assemble_peergos_cycle129

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def test_inventory_rejects_duplicates_traversal_and_symbolic_links(self):
        inventory = self.root / "inventory"
        sha = "a" * 64
        for contents in ("", f"{sha}  ../secret\n", f"{sha}  a/../b\n",
                         f"{sha}  a\n{sha}  a\n", f"{sha}  /absolute\n"):
            inventory.write_text(contents, encoding="utf-8")
            with self.assertRaises(ValueError):
                self.assembly.read_inventory(inventory)
        inventory.write_text(f"{sha}  js/file.js\n", encoding="utf-8")
        self.assertEqual(self.assembly.read_inventory(inventory), {"js/file.js": sha})
        link = self.root / "inventory-link"
        link.symlink_to(inventory)
        with self.assertRaises(ValueError):
            self.assembly.read_inventory(link)

    def test_assets_must_match_exact_inventory_and_have_no_symlinks(self):
        assets = self.root / "assets"
        assets.mkdir()
        (assets / "file.js").write_bytes(b"reviewed")
        inventory = {"file.js": hashlib.sha256(b"reviewed").hexdigest()}
        self.assertEqual(self.assembly.verified_assets(assets, inventory), {"file.js": b"reviewed"})
        (assets / "file.js").write_bytes(b"modified")
        with self.assertRaises(ValueError):
            self.assembly.verified_assets(assets, inventory)
        (assets / "file.js").write_bytes(b"reviewed")
        (assets / "extra").write_bytes(b"extra")
        with self.assertRaises(ValueError):
            self.assembly.verified_assets(assets, inventory)
        (assets / "extra").unlink()
        (assets / "link").symlink_to(assets / "file.js")
        with self.assertRaises(ValueError):
            self.assembly.verified_assets(assets, inventory)
        (assets / "link").unlink()
        (assets / "file.js").unlink()
        with self.assertRaises(ValueError):
            self.assembly.verified_assets(assets, inventory)

    def test_native_loader_and_integrity_updates_require_expected_markers(self):
        loader = b'const paths = new Set([\n  "/a.js"\n]);\nconst types = Object.freeze({html: \'text/html\','
        updated = self.assembly.update_loader(loader, {"a.js": "old"}, {"a.js": "old", "b.svg": "new"})
        self.assertIn(b'"/b.svg"', updated)
        self.assertIn(b"svg: 'image/svg+xml'", updated)
        with self.assertRaises(ValueError):
            self.assembly.update_loader(loader, {"different.js": "old"}, {"different.js": "old"})
        old, new = b"old script", b"new script"
        page = self.assembly.sri_tag("script.js", old).encode()
        self.assertEqual(self.assembly.replace_tag(page, "script.js", old, new),
                         self.assembly.sri_tag("script.js", new).encode())
        with self.assertRaises(ValueError):
            self.assembly.replace_tag(page + page, "script.js", old, new)
        with self.assertRaises(ValueError):
            self.assembly.replace_tag(b"missing", "script.js", old, new)


if __name__ == "__main__":
    unittest.main()
