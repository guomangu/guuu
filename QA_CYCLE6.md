# QA Cycle 6 — Isolated preview servers

## Scope

This cycle adds automated contract and security coverage for the separate static preview server and synthetic Peergos API. Tests create temporary project fixtures and state directories, bind only to `127.0.0.1` with an ephemeral port, and make no external requests. The `.env` parser is exercised with synthetic temporary files; the workspace `.env` is not read. `.env.example` is read as a non-secret configuration template.

Coverage includes the root Media Center and all eight allowlisted app paths, GET/HEAD behavior, no directory listings, traversal and symlink rejection, conditional API-base injection and CSP, the API route/method/CORS allowlists, deterministic read-only picker/grant responses, six JSON stores, and isolated local save/data writes. Tests also cover dotenv allowlisting and precedence (defaults < dotenv < process environment < CLI flags), plus the eight clients’ configured API-base and same-origin fallback.

## Validation

Commands run after synchronizing the worker worktree with the backend preview implementation:

| Command | Result |
| --- | --- |
| `node --test peergos-mediacenter/tests/phase3.test.cjs` | PASS, 17/17 |
| `node --test peergos-phase4-tests/phase4.test.cjs` | PASS, 26/26 |
| `python3 -B -W error::ResourceWarning -m unittest discover -s tests/phase5 -v` | PASS, 29/29 |
| `python3 -B -W error::ResourceWarning -m unittest discover -s tests/preview -v` | PASS, 27/27 |
| `node --check` over all app and test `.js`/`.cjs` files | PASS, 20 files |
| `git diff --check` | PASS |

The preview suite runs against loopback servers on ephemeral ports and temporary storage. The P3, P4, P5, and JavaScript syntax checks were rerun against the synchronized code.

## Preview process commands

Run the two commands in separate terminals after the preview DNS/TLS routes are configured. CLI arguments override the corresponding `.env` values.

```sh
python3 tools/preview_server.py --host 10.8.0.4 --port 8888 --api-base https://api.guuu.fr/peergos-api/v0
```

```sh
python3 tools/preview_api.py --host 10.8.0.4 --port 3333 --state-dir /tmp/guuu-preview-api
```

The static process serves only app assets and injects the configured API base into HTML. The API process stores only synthetic preview state under the supplied directory, outside the repository; its folder and file pickers return empty results. Stop either process with `Ctrl-C`. Keep the existing port 8888 preview active until the final cutover; stop that old process only when replacing it with the static preview server.

## BrowserOS review

BrowserOS used one `https://guuu.fr` tab for the review. HTTPS requests to both `guuu.fr` and `api.guuu.fr` reached their listeners. The root and all seven `/apps/<slug>/` routes rendered with HTTP 200; the injected client base was `https://api.guuu.fr/peergos-api/v0`.

The UI issued GET requests for grants, folder contents, `data/catalog.json`, `data/watch-progress.json`, `data/boards.json`, `data/calendar.json`, and `data/audiobooks-state.json`. PDF Studio, Clip Studio, Agenda, Comic Reader, Wiki, and Podcaster also issued their folder/file-picker GET requests; the pickers returned no actual files. For Agenda, a disposable event produced a PUT to `data/calendar.json` with HTTP 200, followed by a GET with HTTP 200; the event appeared in the UI. The API was then stopped, the new `/tmp/guuu-preview-api` state removed, and the API restarted. After reload, a control GET returned HTTP 200 with `events: []`, and the disposable title was absent. Browser console showed no errors.

This verifies the synthetic preview API flow only. It does not exercise Peergos or external writes, complete file flows for PDF Studio, Clip Studio, or Comic Reader, scanning, or media playback. The final MKV remains untouched and unread; this review does not establish end-to-end coverage of every platform feature.

## Limits

No real Peergos grant, scan, or remote write is exercised. API grants are synthetic and read-only; picker responses are empty. PDF Studio, Clip Studio, and Comic Reader therefore have no end-to-end file-selection workflows in this cycle. A later milestone should add small synthetic fixtures for those flows before the final media playback validation.

The real `/home/gamo/ecotonomica/workspace/Ghost in the Shell (1995).mkv` file was not read, copied, processed, or tested. It remains reserved for the final playback check after all app paths are integrated and verified. BrowserOS against `https://guuu.fr` is coordinated separately by the mini-orchestrator.
