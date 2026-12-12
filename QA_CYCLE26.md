# Cycle 26 QA report

## Worker test worktree

The following focused checks ran in `worker_tests` after syncing to `be0797c`. All staging data was generated in temporary directories as tiny synthetic byte strings. No user media, network calls, FFmpeg, services, credentials, or buckets were used.

| Check | Command | Result |
| --- | --- | --- |
| Music sidecar contract and staging | `python3 -m unittest discover -s tests/phase5 -p test_ingest_media.py -k music -v` | PASS, 8 tests |
| Scanner metadata and fallback contract | `node --test --test-name-pattern='scanner' peergos-mediacenter/tests/phase3.test.cjs` | PASS, 11 tests |
| JavaScript syntax | `node --check peergos-mediacenter/tests/phase3.test.cjs` | PASS |
| Python syntax | `python3 -m py_compile ingest-media.py tests/phase5/test_ingest_media.py` | PASS |
| Whitespace/error check | `git diff --check` | PASS |

The music checks cover multi-invocation append, explicit and filename-derived track titles, conversion of a legacy single-track sidecar, schema validation, retry/idempotence, duplicate destinations and references, malformed and duplicate-key JSON, unrelated or incompatible metadata, rollback after a sidecar write failure, and the 1000-track ceiling.

## Main worktree validation

The mini-orchestrator ran these checks on `main` after integrating the test branch (main at `863246b`):

| Check | Command | Result |
| --- | --- | --- |
| Phase 5 ingestion | `python3 -m unittest discover -s tests/phase5 -p test_ingest_media.py -v` | PASS, 48 tests |
| Media Center Phase 3 | `node --test peergos-mediacenter/tests/phase3.test.cjs` | PASS, 34 tests (30 top-level and 4 subtests) |
| Phase 4 | `node --test peergos-phase4-tests/*.test.cjs` | PASS, 112 tests |
| JavaScript syntax | `node --check` on scanner, app, and test files | PASS |
| Python syntax | `python3 -m py_compile` on the ingestion script and tests | PASS |
| Schema parsing | JSON parse of `ingest-metadata.schema.json` | PASS |
| Integrated diff | `git diff --check 1aced20..HEAD` | PASS |

The mini-orchestrator confirms that the main-worktree checks used no user media.

## Bounded real-music staging smoke (post-cycle)

After the cycle completed, the root orchestrator used the explicitly supplied `Legelungo` folder to stage two MP3 files below 25 MiB each into a temporary local directory. Both tracks were appended to one album sidecar; the sidecar contained two track entries and retained the legacy first-track `audioFile` field. Source and staged SHA-256 values matched. The temporary directory was removed on exit. Total copied size was **6,975,209 bytes**. No transcoding, FFmpeg, network, Peergos service, API, or bucket was used. This confirms local staging and byte integrity only; it does not test authenticated playback or upload to Peergos.

The ignored `peergos-mediacenter/assets/js/media-limits.generated.js` already existed in the main worktree; the mini-orchestrator did not run its generator for these checks. If it is absent in a future checkout, `python3 tools/build_public_media_config.py` from the project root deterministically generates it (and the corresponding Clip Studio config) using the explicitly allow-listed public integer settings in root `.env`. Do not commit the generated files.

## BrowserOS Neo

The mini-orchestrator reused one existing user tab and visited only `https://guuu.fr/`. A read-only snapshot showed the Peergos connection screen with a prefilled form. No field value was recorded; no field or action was touched. No additional route, API, domain, account, storage, or media was accessed. The authenticated Media Center journey is **NON EXÉCUTÉ** because the page did not expose the authenticated application without signing in.
