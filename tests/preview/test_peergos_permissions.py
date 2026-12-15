"""Static least-privilege checks for the eight Peergos app manifests."""

from __future__ import annotations

import importlib.util
import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from types import ModuleType


PROJECT_ROOT = Path(__file__).resolve().parents[2]
AUDITOR_PATH = PROJECT_ROOT / "tools" / "audit_peergos_permissions.py"
APP_SLUGS = (
    "calendar-view",
    "clip-studio",
    "comic-reader",
    "kanban",
    "mediacenter",
    "pdf-studio",
    "podcaster",
    "wiki",
)


def load_auditor() -> ModuleType:
    spec = importlib.util.spec_from_file_location("guuu_permission_auditor", AUDITOR_PATH)
    if spec is None or spec.loader is None:
        raise AssertionError(f"cannot load permission auditor: {AUDITOR_PATH}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def copy_audit_inputs(destination: Path) -> Path:
    """Copy only manifests and first-party JS into a small synthetic tree."""
    root = destination / "guuu-copy"
    for slug in APP_SLUGS:
        app_name = f"peergos-{slug}"
        source = PROJECT_ROOT / app_name
        target = root / app_name
        target.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source / "peergos-app.json", target / "peergos-app.json")
        source_js = source / "assets" / "js"
        if not source_js.is_dir():
            continue
        for item in source_js.rglob("*"):
            if not item.is_file() or "vendor" in item.parts or ".min." in item.name:
                continue
            copied = target / "assets" / "js" / item.relative_to(source_js)
            copied.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(item, copied)
    return root


class PeergosPermissionAuditTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.auditor = load_auditor()

    def test_all_checked_in_manifests_match_first_party_routes(self) -> None:
        self.assertEqual([], self.auditor.audit_permissions(PROJECT_ROOT))

    def test_save_dialog_does_not_require_edit_chosen_file(self) -> None:
        manifest_path = PROJECT_ROOT / "peergos-pdf-studio" / "peergos-app.json"
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        source = (PROJECT_ROOT / "peergos-pdf-studio/assets/js/app.js").read_text(encoding="utf-8")

        self.assertIn("/save/", source)
        self.assertNotIn("/data/", source)
        self.assertNotIn("EDIT_CHOSEN_FILE", manifest["permissions"])

        with tempfile.TemporaryDirectory(prefix="guuu-peergos-permission-edit-") as temporary:
            copied_root = copy_audit_inputs(Path(temporary))
            copied_manifest = copied_root / "peergos-pdf-studio" / "peergos-app.json"
            copied_value = json.loads(copied_manifest.read_text(encoding="utf-8"))
            copied_value["permissions"].append("EDIT_CHOSEN_FILE")
            copied_manifest.write_text(json.dumps(copied_value), encoding="utf-8")

            findings = self.auditor.audit_permissions(copied_root)
            self.assertTrue(
                any("peergos-pdf-studio: EDIT_CHOSEN_FILE" in finding for finding in findings),
                findings,
            )

    def test_private_data_routes_require_store_app_data(self) -> None:
        with tempfile.TemporaryDirectory(prefix="guuu-peergos-permission-store-") as temporary:
            copied_root = copy_audit_inputs(Path(temporary))
            manifest_path = copied_root / "peergos-kanban" / "peergos-app.json"
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            manifest["permissions"].remove("STORE_APP_DATA")
            manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

            findings = self.auditor.audit_permissions(copied_root)
            self.assertTrue(
                any("peergos-kanban: STORE_APP_DATA" in finding for finding in findings),
                findings,
            )

    def test_source_data_route_drift_is_detected(self) -> None:
        with tempfile.TemporaryDirectory(prefix="guuu-peergos-permission-route-") as temporary:
            copied_root = copy_audit_inputs(Path(temporary))
            source_path = copied_root / "peergos-kanban/assets/js/app.js"
            source = source_path.read_text(encoding="utf-8")
            self.assertIn("/data/boards.json", source)
            source_path.write_text(source.replace("/data/boards.json", "/private/boards.json"), encoding="utf-8")

            findings = self.auditor.audit_permissions(copied_root)
            self.assertTrue(
                any("peergos-kanban: /data/" in finding for finding in findings),
                findings,
            )

    def test_grant_listing_route_drift_is_detected(self) -> None:
        with tempfile.TemporaryDirectory(prefix="guuu-peergos-permission-grants-") as temporary:
            copied_root = copy_audit_inputs(Path(temporary))
            client_path = copied_root / "peergos-mediacenter/assets/js/peergos-client.js"
            client = client_path.read_text(encoding="utf-8")
            self.assertIn("/grants/", client)
            client_path.write_text(client.replace("/grants/", "/grant-list/"), encoding="utf-8")

            findings = self.auditor.audit_permissions(copied_root)
            self.assertTrue(
                any("peergos-mediacenter: /grants/" in finding for finding in findings),
                findings,
            )

    def test_runtime_write_grants_remain_separate_from_manifest_edit_permission(self) -> None:
        manifest = json.loads(
            (PROJECT_ROOT / "peergos-mediacenter/peergos-app.json").read_text(encoding="utf-8")
        )
        client = (PROJECT_ROOT / "peergos-mediacenter/assets/js/peergos-client.js").read_text(encoding="utf-8")
        wiki_manifest = json.loads(
            (PROJECT_ROOT / "peergos-wiki/peergos-app.json").read_text(encoding="utf-8")
        )
        wiki_source = (PROJECT_ROOT / "peergos-wiki/assets/js/app.js").read_text(encoding="utf-8")
        kanban_manifest = json.loads(
            (PROJECT_ROOT / "peergos-kanban/peergos-app.json").read_text(encoding="utf-8")
        )
        kanban_source = (PROJECT_ROOT / "peergos-kanban/assets/js/app.js").read_text(encoding="utf-8")

        self.assertNotIn("EDIT_CHOSEN_FILE", manifest["permissions"])
        self.assertIn("write=true", client)
        self.assertIn("grant.write", client)
        self.assertIn("EDIT_CHOSEN_FILE", kanban_manifest["permissions"])
        self.assertIn("state.boardPath", kanban_source)
        self.assertIn("method:'PUT'", kanban_source)
        self.assertIn("EDIT_CHOSEN_FILE", wiki_manifest["permissions"])
        self.assertIn("file.mode === 'direct-file'", wiki_source)
        self.assertIn("method: 'PUT'", wiki_source)
        self.assertIn("?persist=true&write=true", wiki_source)
        self.assertIn("grant.write === true", wiki_source)
        self.assertEqual([], self.auditor.audit_permissions(PROJECT_ROOT))

    def test_missing_runtime_write_consent_guard_is_reported(self) -> None:
        with tempfile.TemporaryDirectory(prefix="guuu-peergos-permission-grant-") as temporary:
            copied_root = copy_audit_inputs(Path(temporary))
            client_path = copied_root / "peergos-mediacenter/assets/js/peergos-client.js"
            client = client_path.read_text(encoding="utf-8")
            self.assertIn("/folders/?write=true", client)
            client_path.write_text(client.replace("/folders/?write=true", "/folders/?persist=true"), encoding="utf-8")

            findings = self.auditor.audit_permissions(copied_root)
            self.assertTrue(
                any("peergos-mediacenter: runtime write grant" in finding for finding in findings),
                findings,
            )

        with tempfile.TemporaryDirectory(prefix="guuu-peergos-permission-wiki-grant-") as temporary:
            copied_root = copy_audit_inputs(Path(temporary))
            wiki_path = copied_root / "peergos-wiki/assets/js/app.js"
            wiki_source = wiki_path.read_text(encoding="utf-8")
            self.assertIn("grant.write === true", wiki_source)
            wiki_path.write_text(wiki_source.replace("grant.write === true", "grant.write === false"), encoding="utf-8")

            findings = self.auditor.audit_permissions(copied_root)
            self.assertTrue(
                any("peergos-wiki: runtime write grant" in finding for finding in findings),
                findings,
            )

    def test_save_routes_are_classified_as_destination_dialogs_not_direct_edits(self) -> None:
        with tempfile.TemporaryDirectory(prefix="guuu-peergos-permission-save-") as temporary:
            copied_root = copy_audit_inputs(Path(temporary))
            pdf_manifest_path = copied_root / "peergos-pdf-studio" / "peergos-app.json"
            pdf_manifest = json.loads(pdf_manifest_path.read_text(encoding="utf-8"))
            self.assertNotIn("EDIT_CHOSEN_FILE", pdf_manifest["permissions"])

            # Replacing /save/ with a different endpoint is a route-class drift
            # even though the operation remains a PUT.
            pdf_source_path = copied_root / "peergos-pdf-studio/assets/js/app.js"
            pdf_source = pdf_source_path.read_text(encoding="utf-8")
            self.assertIn("/save/", pdf_source)
            pdf_source_path.write_text(pdf_source.replace("/save/", "/direct/"), encoding="utf-8")

            findings = self.auditor.audit_permissions(copied_root)
            self.assertTrue(
                any("peergos-pdf-studio: /save/" in finding for finding in findings),
                findings,
            )


if __name__ == "__main__":
    unittest.main()
