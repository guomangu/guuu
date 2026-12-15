#!/usr/bin/env python3
"""Statically audit Peergos app permissions against first-party API usage.

This tool reads the eight module manifests and first-party JavaScript under
each module's ``assets/js`` directory. If the unified GUUU suite is present,
it also reads its manifest and audits the combined first-party module sources.
It never loads runtime configuration, starts a server, or contacts Peergos.

The permission map is intentionally explicit. In particular, a ``PUT`` alone
does not imply ``EDIT_CHOSEN_FILE``: writes to ``/data/`` use
``STORE_APP_DATA``, ``/save/`` opens a user-selected save dialog, and writes
through a granted folder require the separate runtime grant returned by the
Peergos picker.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Iterable


EXPECTED_PERMISSIONS: dict[str, frozenset[str]] = {
    "peergos-calendar-view": frozenset({"READ_CHOSEN_FOLDER", "STORE_APP_DATA"}),
    "peergos-clip-studio": frozenset({"READ_CHOSEN_FOLDER"}),
    "peergos-comic-reader": frozenset({"READ_CHOSEN_FOLDER", "STORE_APP_DATA"}),
    "peergos-kanban": frozenset({"EDIT_CHOSEN_FILE", "STORE_APP_DATA"}),
    "peergos-mediacenter": frozenset({"READ_CHOSEN_FOLDER", "STORE_APP_DATA"}),
    "peergos-pdf-studio": frozenset({"READ_CHOSEN_FOLDER"}),
    "peergos-podcaster": frozenset({"READ_CHOSEN_FOLDER", "STORE_APP_DATA"}),
    "peergos-wiki": frozenset({"EDIT_CHOSEN_FILE", "READ_CHOSEN_FOLDER"}),
}
SUITE_APP = "peergos-guuu-suite"
ACTIVE_SUITE_MODULES = ("peergos-mediacenter", "peergos-comic-reader")
SUITE_PERMISSIONS = frozenset().union(*(EXPECTED_PERMISSIONS[name] for name in ACTIVE_SUITE_MODULES))
LEGACY_SUITE_PERMISSIONS = frozenset().union(*EXPECTED_PERMISSIONS.values())
AUDITED_APPS = frozenset(EXPECTED_PERMISSIONS) | {SUITE_APP}

KNOWN_PERMISSIONS = frozenset(
    {
        "STORE_APP_DATA",
        "EDIT_CHOSEN_FILE",
        "READ_CHOSEN_FOLDER",
        "EXCHANGE_MESSAGES_WITH_FRIENDS",
        "USE_MAILBOX",
        "MANAGE_CONTACTS",
        "ACCESS_PROFILE_PHOTO",
        "CSP_UNSAFE_EVAL",
    }
)

PRIVATE_DATA_APPS = frozenset(
    {
        "peergos-calendar-view",
        "peergos-comic-reader",
        "peergos-kanban",
        "peergos-mediacenter",
        "peergos-podcaster",
    }
)

SAVE_DIALOG_APPS = frozenset(
    {
        "peergos-calendar-view",
        "peergos-clip-studio",
        "peergos-kanban",
        "peergos-pdf-studio",
        "peergos-wiki",
    }
)

FILE_PICKER_APPS = frozenset(
    {
        "peergos-calendar-view",
        "peergos-clip-studio",
        "peergos-comic-reader",
        "peergos-pdf-studio",
    }
)

FOLDER_PICKER_APPS = frozenset(
    {
        "peergos-calendar-view",
        "peergos-mediacenter",
        "peergos-podcaster",
        "peergos-wiki",
    }
)

GRANT_LIST_APPS = frozenset(
    {
        "peergos-mediacenter",
        "peergos-podcaster",
        "peergos-wiki",
    }
)

GRANTED_FOLDER_FILE_APPS = frozenset(
    {
        "peergos-calendar-view",
        "peergos-mediacenter",
        "peergos-podcaster",
        "peergos-wiki",
    }
)

# These two apps modify the actual file selected/launched by the user. Other
# apps may issue PUTs to private app data, runtime-granted folders, or /save/;
# none of those cases by themselves imply EDIT_CHOSEN_FILE.
DIRECT_CHOSEN_FILE_EDIT_MARKERS: dict[str, tuple[str, ...]] = {
    "peergos-kanban": (
        "state.boardPath",
        "apiPath(state.boardPath)",
        "method:'PUT'",
    ),
    "peergos-wiki": (
        "file.mode === 'direct-file'",
        "directUrl(file.directPath)",
        "method: 'PUT'",
    ),
}


class AuditInputError(Exception):
    """The selected project tree cannot be read as a supported repo."""


def _first_party_js(app_dir: Path) -> list[Path]:
    scripts_dir = app_dir / "assets" / "js"
    if not scripts_dir.is_dir():
        raise AuditInputError(f"{app_dir.name}: missing assets/js directory")
    files = sorted(
        path
        for path in scripts_dir.rglob("*")
        if path.is_file()
        and path.suffix in {".js", ".mjs", ".cjs"}
        and "vendor" not in path.relative_to(scripts_dir).parts
        and ".min." not in path.name
    )
    if not files:
        raise AuditInputError(f"{app_dir.name}: no first-party JavaScript under assets/js")
    return files


def _read_app(project_root: Path, app_name: str) -> tuple[dict[str, object], str]:
    app_dir = project_root / app_name
    manifest_path = app_dir / "peergos-app.json"
    if not manifest_path.is_file():
        raise AuditInputError(f"{app_name}: missing peergos-app.json")
    try:
        manifest_value = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        raise AuditInputError(f"{app_name}: cannot parse peergos-app.json") from error
    if not isinstance(manifest_value, dict):
        raise AuditInputError(f"{app_name}: peergos-app.json must contain an object")

    sources: list[str] = []
    for path in _first_party_js(app_dir):
        try:
            sources.append(path.read_text(encoding="utf-8"))
        except (OSError, UnicodeError) as error:
            raise AuditInputError(f"{app_name}: cannot read first-party source {path.name}") from error
    return manifest_value, "\n".join(sources)


def _read_manifest(project_root: Path, app_name: str) -> dict[str, object]:
    manifest_path = project_root / app_name / "peergos-app.json"
    if not manifest_path.is_file():
        raise AuditInputError(f"{app_name}: missing peergos-app.json")
    try:
        manifest_value = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        raise AuditInputError(f"{app_name}: cannot parse peergos-app.json") from error
    if not isinstance(manifest_value, dict):
        raise AuditInputError(f"{app_name}: peergos-app.json must contain an object")
    return manifest_value


def _has_method(source: str, method: str) -> bool:
    return re.search(rf"\bmethod\s*:\s*['\"]{re.escape(method)}['\"]", source) is not None


def _audit_active_suite(manifest: dict[str, object], module_sources: dict[str, str]) -> list[str]:
    """Audit the active two-module union."""
    diagnostics = []
    raw = manifest.get("permissions", [])
    if not isinstance(raw, list) or not all(isinstance(item, str) for item in raw):
        return [f"{SUITE_APP}: permissions: expected an array of strings"]
    actual = set(raw)
    if len(actual) != len(raw):
        diagnostics.append(f"{SUITE_APP}: permissions: duplicate entries are not allowed")
    for permission in sorted(SUITE_PERMISSIONS - actual):
        diagnostics.append(f"{SUITE_APP}: {permission}: required by the active modules")
    for permission in sorted(actual - SUITE_PERMISSIONS):
        diagnostics.append(f"{SUITE_APP}: {permission}: not justified by the active modules")
    for field in ("folderAction", "libraryFolders"):
        if manifest.get(field) is not True:
            diagnostics.append(f"{SUITE_APP}: READ_CHOSEN_FOLDER: {field} must be enabled")
    for name in ACTIVE_SUITE_MODULES:
        source = module_sources.get(name)
        if not source:
            diagnostics.append(f"{SUITE_APP}: {name}: active module source missing")
            continue
        if "/data/" not in source:
            diagnostics.append(f"{SUITE_APP}: {name}: STORE_APP_DATA route missing")
        if any(all(marker in source for marker in markers)
               for markers in DIRECT_CHOSEN_FILE_EDIT_MARKERS.values()):
            diagnostics.append(f"{SUITE_APP}: {name}: direct chosen-file edits require review")
    media = module_sources.get("peergos-mediacenter", "")
    for route in ("/folders", "/grants/", "/folder/"):
        if route not in media:
            diagnostics.append(f"{SUITE_APP}: {route}: active folder access route missing")
    return diagnostics


def _audit_legacy_suite(manifest: dict[str, object], module_sources: dict[str, str]) -> list[str]:
    """Audit the suite permission union against its eight source modules."""
    diagnostics: list[str] = []
    raw_permissions = manifest.get("permissions", [])
    if not isinstance(raw_permissions, list) or any(not isinstance(item, str) for item in raw_permissions):
        return [f"{SUITE_APP}: permissions: expected an array of strings"]
    actual = set(raw_permissions)
    if len(raw_permissions) != len(actual):
        diagnostics.append(f"{SUITE_APP}: permissions: duplicate entries are not allowed")
    for unknown in sorted(actual - KNOWN_PERMISSIONS):
        diagnostics.append(f"{SUITE_APP}: {unknown}: unknown Peergos permission")
    for missing in sorted(LEGACY_SUITE_PERMISSIONS - actual):
        diagnostics.append(f"{SUITE_APP}: {missing}: required by the union of the eight modules")
    for extra in sorted(actual - LEGACY_SUITE_PERMISSIONS):
        if extra in KNOWN_PERMISSIONS:
            diagnostics.append(f"{SUITE_APP}: {extra}: not justified by the union of the eight modules")

    if manifest.get("folderAction") is not True:
        diagnostics.append(f"{SUITE_APP}: READ_CHOSEN_FOLDER: folderAction must be enabled")
    if manifest.get("libraryFolders") is not True:
        diagnostics.append(f"{SUITE_APP}: READ_CHOSEN_FOLDER: libraryFolders must be enabled")

    route_uses = {
        "/data/": any("/data/" in source for source in module_sources.values()),
        "/save/": any(
            "/save/" in source and (_has_method(source, "PUT") or _has_method(source, "POST"))
            for source in module_sources.values()
        ),
        "/file-picker": any("/file-picker" in source for source in module_sources.values()),
        "/folders": any("/folders" in source for source in module_sources.values()),
        "/grants/": any("/grants/" in source for source in module_sources.values()),
        "/folder/": any("/folder/" in source for source in module_sources.values()),
    }
    route_purpose = {
        "/data/": "STORE_APP_DATA requires private app-data routes in the module sources",
        "/save/": "save-dialog routes must remain present in a bundled module",
        "/file-picker": "READ_CHOSEN_FOLDER requires file-picker routes in the module sources",
        "/folders": "READ_CHOSEN_FOLDER requires folder-picker routes in the module sources",
        "/grants/": "folder-grant handling must remain present in a bundled module",
        "/folder/": "granted-folder file access must remain present in a bundled module",
    }
    for route, present in route_uses.items():
        if not present:
            diagnostics.append(f"{SUITE_APP}: {route}: {route_purpose[route]}")

    for app_name in ("peergos-kanban", "peergos-wiki"):
        if not all(marker in module_sources.get(app_name, "")
                   for marker in DIRECT_CHOSEN_FILE_EDIT_MARKERS[app_name]):
            diagnostics.append(f"{SUITE_APP}: EDIT_CHOSEN_FILE: direct chosen-file markers missing from {app_name}")

    if ("STORE_APP_DATA" in actual) != route_uses["/data/"]:
        diagnostics.append(f"{SUITE_APP}: STORE_APP_DATA: permission and module /data/ routes disagree")
    uses_read_paths = manifest.get("folderAction") is True and (
        route_uses["/folders"] or route_uses["/file-picker"]
    )
    if ("READ_CHOSEN_FOLDER" in actual) != uses_read_paths:
        diagnostics.append(f"{SUITE_APP}: READ_CHOSEN_FOLDER: permission and module access paths disagree")
    uses_direct_edits = all(
        all(marker in module_sources.get(app_name, "") for marker in DIRECT_CHOSEN_FILE_EDIT_MARKERS[app_name])
        for app_name in ("peergos-kanban", "peergos-wiki")
    )
    if ("EDIT_CHOSEN_FILE" in actual) != uses_direct_edits:
        diagnostics.append(f"{SUITE_APP}: EDIT_CHOSEN_FILE: permission and direct chosen-file edits disagree")
    return diagnostics


def audit_permissions(project_root: Path, suite_profile: str = "active") -> list[str]:
    """Return deterministic permission/route mismatches; an empty list means OK.

    The route checks are intentionally limited to stable first-party markers and
    curated operation classes. They do not infer a manifest permission from an
    HTTP verb alone.
    """
    if suite_profile not in ("active", "legacy"):
        raise ValueError("Unknown suite audit profile")
    root = Path(project_root)
    if not root.is_dir():
        return [f"audit input: project root does not exist: {root}"]

    diagnostics: list[str] = []
    manifest_paths = {path.parent.name for path in root.glob("peergos-*/peergos-app.json")}
    for unexpected in sorted(manifest_paths - AUDITED_APPS):
        diagnostics.append(f"{unexpected}: app is missing from the audited permission matrix")
    for missing in sorted(EXPECTED_PERMISSIONS.keys() - manifest_paths):
        diagnostics.append(f"{missing}: peergos-app.json is missing")
    if (root / SUITE_APP).exists() and SUITE_APP not in manifest_paths:
        diagnostics.append(f"{SUITE_APP}: peergos-app.json is missing")

    loaded: dict[str, tuple[dict[str, object], str]] = {}
    for app_name in EXPECTED_PERMISSIONS:
        if app_name not in manifest_paths:
            continue
        try:
            loaded[app_name] = _read_app(root, app_name)
        except AuditInputError as error:
            diagnostics.append(f"audit input: {error}")

    if any(item.startswith("audit input:") for item in diagnostics):
        return sorted(diagnostics)

    for app_name, (manifest, source) in loaded.items():
        raw_permissions = manifest.get("permissions", [])
        if not isinstance(raw_permissions, list) or any(not isinstance(item, str) for item in raw_permissions):
            diagnostics.append(f"{app_name}: permissions: expected an array of strings")
            continue
        actual = set(raw_permissions)
        expected = set(EXPECTED_PERMISSIONS[app_name])

        if len(raw_permissions) != len(actual):
            diagnostics.append(f"{app_name}: permissions: duplicate entries are not allowed")
        for unknown in sorted(actual - KNOWN_PERMISSIONS):
            diagnostics.append(f"{app_name}: {unknown}: unknown Peergos permission")
        for missing in sorted(expected - actual):
            diagnostics.append(f"{app_name}: {missing}: required by the audited operation matrix")
        for extra in sorted(actual - expected):
            if extra in KNOWN_PERMISSIONS:
                diagnostics.append(f"{app_name}: {extra}: not justified by the audited operation matrix")

        uses_private_data = "/data/" in source
        expects_private_data = app_name in PRIVATE_DATA_APPS
        if uses_private_data and not expects_private_data:
            diagnostics.append(f"{app_name}: /data/: route has no STORE_APP_DATA allowance in the matrix")
        elif expects_private_data and not uses_private_data:
            diagnostics.append(f"{app_name}: /data/: STORE_APP_DATA declared but private data route was not found")
        if ("STORE_APP_DATA" in actual) != uses_private_data:
            diagnostics.append(f"{app_name}: STORE_APP_DATA: permission and /data/ route disagree")

        has_folder_action = manifest.get("folderAction") is True
        uses_folder_picker = "/folders" in source
        uses_file_picker = "/file-picker" in source
        expects_read = "READ_CHOSEN_FOLDER" in expected
        has_read_entrypoint = has_folder_action or uses_folder_picker or uses_file_picker
        if expects_read and not has_read_entrypoint:
            diagnostics.append(f"{app_name}: READ_CHOSEN_FOLDER: no chosen-folder/file access path was found")
        if not expects_read and has_read_entrypoint:
            diagnostics.append(f"{app_name}: READ_CHOSEN_FOLDER: chosen-folder/file access path is missing from the matrix")
        if ("READ_CHOSEN_FOLDER" in actual) != expects_read:
            # The exact permission comparison above emits the more specific
            # missing/extra permission diagnostic. This adds route context.
            diagnostics.append(f"{app_name}: READ_CHOSEN_FOLDER: permission and access path disagree")

        uses_save = "/save/" in source and (_has_method(source, "PUT") or _has_method(source, "POST"))
        expects_save = app_name in SAVE_DIALOG_APPS
        if uses_save != expects_save:
            diagnostics.append(f"{app_name}: /save/: save-dialog route and audited route matrix disagree")

        uses_file_picker = "/file-picker" in source
        expects_file_picker = app_name in FILE_PICKER_APPS
        if uses_file_picker != expects_file_picker:
            diagnostics.append(f"{app_name}: /file-picker: route and audited route matrix disagree")

        uses_folder_picker = "/folders" in source
        expects_folder_picker = app_name in FOLDER_PICKER_APPS
        if uses_folder_picker != expects_folder_picker:
            diagnostics.append(f"{app_name}: /folders: route and audited route matrix disagree")

        uses_grant_list = "/grants/" in source
        expects_grant_list = app_name in GRANT_LIST_APPS
        if uses_grant_list != expects_grant_list:
            diagnostics.append(f"{app_name}: /grants/: grant-list route and audited route matrix disagree")

        uses_granted_folder_file = "/folder/" in source
        expects_granted_folder_file = app_name in GRANTED_FOLDER_FILE_APPS
        if uses_granted_folder_file != expects_granted_folder_file:
            diagnostics.append(f"{app_name}: /folder/: granted-folder route and audited route matrix disagree")

        uses_direct_edit = app_name in DIRECT_CHOSEN_FILE_EDIT_MARKERS and all(
            marker in source for marker in DIRECT_CHOSEN_FILE_EDIT_MARKERS[app_name]
        )
        expects_direct_edit = app_name in DIRECT_CHOSEN_FILE_EDIT_MARKERS
        if uses_direct_edit != expects_direct_edit:
            diagnostics.append(f"{app_name}: direct chosen-file write: route and audited route matrix disagree")
        if ("EDIT_CHOSEN_FILE" in actual) != expects_direct_edit:
            diagnostics.append(f"{app_name}: EDIT_CHOSEN_FILE: permission must match direct chosen-file writes")

    if SUITE_APP in manifest_paths:
        try:
            suite_manifest = _read_manifest(root, SUITE_APP)
        except AuditInputError as error:
            diagnostics.append(f"audit input: {error}")
        else:
            audit_suite = _audit_active_suite if suite_profile == "active" else _audit_legacy_suite
            diagnostics.extend(audit_suite(
                suite_manifest,
                {app_name: source for app_name, (_manifest, source) in loaded.items()},
            ))

    # Runtime write grants are user consent at the folder picker, not manifest
    # permissions. Check their request and returned-capability guards explicitly.
    media_sources = loaded.get("peergos-mediacenter", ({}, ""))[1]
    if (
        "peergos-mediacenter" in loaded
        and (
            "/folders/?write=true" not in media_sources
            or "grant.write === true" not in media_sources
            or "grant.stale === false" not in media_sources
            or not re.search(r"grant\.write\s*===\s*true", media_sources)
        )
    ):
        diagnostics.append(
            "peergos-mediacenter: runtime write grant: requires an explicit write=true picker and a checked writable, fresh grant"
        )

    wiki_sources = loaded.get("peergos-wiki", ({}, ""))[1]
    if (
        "peergos-wiki" in loaded
        and (
            "?persist=true&write=true" not in wiki_sources
            or "grant.write === true" not in wiki_sources
            or "file.mode === 'grant'" not in wiki_sources
            or not _has_method(wiki_sources, "PUT")
        )
    ):
        diagnostics.append(
            "peergos-wiki: runtime write grant: requires explicit write consent and a grant.write check before grant-file PUT"
        )

    return sorted(set(diagnostics))


def _default_project_root() -> Path:
    return Path(__file__).resolve().parents[1]


def main(argv: Iterable[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=_default_project_root(), help="source project root containing the eight modules and optional unified suite")
    parser.add_argument("--suite-profile", choices=("active", "legacy"), default="active",
                        help="audit the active suite or a historical eight-module checkout")
    args = parser.parse_args(argv)

    diagnostics = audit_permissions(args.root, args.suite_profile)
    if diagnostics:
        for diagnostic in diagnostics:
            print(diagnostic, file=sys.stderr)
        return 2 if any(item.startswith("audit input:") for item in diagnostics) else 1

    for app_name in EXPECTED_PERMISSIONS:
        permissions = ",".join(sorted(EXPECTED_PERMISSIONS[app_name])) or "none"
        print(f"OK {app_name}: permissions={permissions}")
    if (args.root / SUITE_APP / "peergos-app.json").is_file():
        permissions = SUITE_PERMISSIONS if args.suite_profile == "active" else LEGACY_SUITE_PERMISSIONS
        suite_permissions = ",".join(sorted(permissions))
        print(f"OK {SUITE_APP}: permissions={suite_permissions}")
        print(f"Peergos permission/route audit: PASS (8 module manifests + {args.suite_profile} suite; runtime grants checked separately)")
    else:
        print("Peergos permission/route audit: PASS (8 manifests; runtime grants checked separately)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
