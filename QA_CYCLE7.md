# QA Cycle 7 — Accessible PDF editing and preview fixture

## Scope

The regression suite now checks that PDF Studio declares both `READ_CHOSEN_FOLDER` and `EDIT_CHOSEN_FILE`, gives its controls accessible names and associated field labels, announces text-signature validation through `aria-describedby` and a live region, and keeps the handwritten signature canvas named. The P4 smoke test exercises synthetic PDF merge, extraction, page deletion, rotation and Helvetica text drawing with the bundled `pdf-lib` library; source assertions verify that the UI wires the handwritten and text-signature actions and clear control.

The preview API test uses only the generated `preview-sample.pdf` fixture. It checks that the PDF picker returns `/folder/preview-readonly/preview-sample.pdf`, that the file is served from the read-only preview grant as a valid two-page `application/pdf`, and that out-of-grant or missing paths are rejected. A synthetic PDF save returns HTTP 200 and is confined to the test's temporary state directory.

## Validation

Commands run after synchronizing this worktree with the Cycle 7 frontend and backend commits:

| Command | Result |
| --- | --- |
| `node --test peergos-mediacenter/tests/phase3.test.cjs` | PASS, 17/17 |
| `node --test peergos-phase4-tests/phase4.test.cjs` | PASS, 27/27 |
| `python3 -B -W error::ResourceWarning -m unittest discover -s tests/preview -v` | PASS, 28/28 |
| `python3 -B -W error::ResourceWarning -m unittest discover -s tests/phase5 -v` | PASS, 29/29 |
| `node --check` over all app and test `.js`/`.cjs` files | PASS, 20 files |
| `git diff --check` | PASS |

The API tests bind to loopback with ephemeral ports and use temporary state. No test contacts a live Peergos service.

## BrowserOS and limits

The full BrowserOS flow is coordinated by the QA mini-orchestrator and is not claimed by this worker report. It should verify repeated PDF selection, merge/export, extract, delete, rotation, handwritten signature, text signature, clear, and HTTP 200 save responses in the browser.

The API is a synthetic mock with one read-only fixture grant and an in-memory generated two-page PDF. Save tests write only into disposable temporary state; they do not prove Peergos permissions or external writes. PDF picker integration is limited to this fixture; other file pickers remain empty. No scan or media playback is exercised. The user MKV was not accessed or read.
