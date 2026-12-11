# QA Cycle 8 — Derived preview origins and API prefix

## Scope

The preview configuration tests now treat `PREVIEW_UI_ORIGIN`,
`PREVIEW_API_ORIGIN`, and `PREVIEW_API_BASE_PATH` as the configurable sources.
They verify that the API base is derived from the API origin and path, and that
the CORS origin follows the UI origin. Synthetic dotenv cases cover the
canonical `guuu.fr` configuration, custom HTTPS origins, loopback HTTP for
local development, environment/CLI precedence, rejected origins and unsafe
paths, and ignored stale derived-key assignments. `.env.example` is checked for
the canonical source keys and absence of duplicate derived keys. Compose
interpolation references are checked against the example schema; Compose has
no preview service or preview listener references.

Static preview tests verify custom API-base injection and a matching CSP on
the root and all eight app routes. They also retain the no-injection,
same-origin CSP fallback case. Client regressions cover base normalization and
the same-origin fallback for all eight apps; a Node VM smoke test exercises the
Media Center client against canonical, custom, and empty bases. API tests
verify custom route prefixing, CORS origin derivation, rejection of the old
prefix, and route-specific preflight behavior.

All configuration tests use temporary synthetic dotenv files or the checked-in
`.env.example`. The workspace `.env` was not opened, read, displayed, or
committed. No MKV or other user media was accessed. Tests use loopback and
temporary state only; no live Peergos service is contacted.

## Validation

After fast-forwarding this worker worktree to the integrated Cycle 8 main, the
preview tests ran against the new configurable-origin implementation. The
first run exposed three stale expectations in this test branch: an arbitrary
valid HTTPS host was treated as invalid, the old API prefix returned HTTP 400
rather than 404, and a synthetic dotenv fixture still supplied the derived
`PREVIEW_API_BASE`. Those expectations were corrected and the complete suite
was rerun successfully.

```sh
python3 -B -W error::ResourceWarning -m unittest discover -s tests/preview -v
```

Checks executed on this branch:

| Command | Result |
| --- | --- |
| `python3 -B -W error::ResourceWarning -m unittest discover -s tests/preview -v` | PASS, 34/34 |
| `node --test peergos-mediacenter/tests/phase3.test.cjs` | PASS, 17/17 |
| `node --test peergos-phase4-tests/phase4.test.cjs` | PASS, 27/27 |
| `python3 -B -W error::ResourceWarning -m unittest discover -s tests/phase5 -v` | PASS, 29/29 |
| `node --check` over all app and test `.js`/`.cjs` files | PASS, 20 files |
| PyYAML `safe_load` of `docker-compose.yml` and service-shape assertion | PASS |
| Docker CLI availability | UNAVAILABLE; Compose runtime validation not run |
| In-memory Python compile of `tests/preview/test_preview_*.py` | PASS, 3 files |
| `git diff --check` | PASS |

The main worktree's local `.env` migration was reported by the orchestrator;
this worker did not open or inspect that file. Its contents are not included
here. The Compose check parses the checked-in YAML only and does not resolve
environment substitutions or start containers.
