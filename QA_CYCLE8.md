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

This worker branch predates the integrated Cycle 8 preview implementation, so
the runtime suite is intentionally deferred until the parent merges the
backend change. Running it against the stale `tools/` in this branch would test
an incompatible interface. The full command to run after integration is:

```sh
python3 -B -W error::ResourceWarning -m unittest discover -s tests/preview -v
```

Checks executed on this branch:

| Command | Result |
| --- | --- |
| In-memory Python compile of `tests/preview/test_preview_*.py` | PASS, 3 files |
| `git diff --check` | PASS |
| Preview runtime unittest suite | DEFERRED until Cycle 8 backend integration |

After synchronization, record the preview suite result here before marking the
cycle validated.
