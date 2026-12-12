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

Not run by this worker. The mini-orchestrator must run and record the full acceptance commands on `main` after merging the test branch. Keep those results distinct from the focused worker checks above.

The full Media Center Phase 3 suite has a generated-file precondition: `peergos-mediacenter/assets/js/media-limits.generated.js` is ignored and is produced by `python3 tools/build_public_media_config.py` from the root project directory. That command requires the local `.env` to contain all allow-listed public integer settings. This worker did not read `.env` or create the generated file. Run the documented generator in an appropriately configured local checkout before the full suite, and do not commit its outputs.

## BrowserOS Neo

The coordinated read-only check visited only `https://guuu.fr/` in one tab. The root page showed the Peergos connection screen. No form fields were touched, and no additional route, API, domain, account, storage, or media was accessed. The authenticated Media Center journey is **NON EXÉCUTÉ** because the root page did not expose the authenticated application without signing in.
