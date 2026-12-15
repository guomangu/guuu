const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const test = require('node:test');

const repo = path.resolve(__dirname, '..');
const integration = path.join(repo, 'integrations/peergos-web-ui');
const patch = fs.readFileSync(path.join(integration, 'cycle129.patch'), 'utf8');
const additions = patch.split('\n').filter(line => line.startsWith('+') && !line.startsWith('+++')).map(line => line.slice(1)).join('\n');
const start = additions.indexOf('const GUUU_TMDB_MAX_BYTES');
const end = additions.indexOf('        guuuTmdbActive--;\n    }\n}', start) + '        guuuTmdbActive--;\n    }\n}'.length;
assert.ok(start >= 0 && end > start, 'the reviewed patch contains the complete metadata handler');
const handler = additions.slice(start, end);
const origin = 'https://guuu.test';
const id = 'a'.repeat(32);
const clientUrl = origin + '/modules/peergos-mediacenter/assets/index.html?pgi=' + id;
const auth = 'Bearer ' + 'token_'.repeat(8);

function harness({ url = clientUrl, clientType = 'window', fetch = async () => new Response('{}', {
  headers: { 'Content-Type': 'application/json' }
}) } = {}) {
  const calls = [];
  const clientInstances = new Map([['client', id]]);
  const self = { location: new URL(origin), clients: { async get(key) {
    return key === 'client' ? { type: clientType, url } : null;
  } } };
  const ctx = { self, clientInstances, URL, Response, AbortController, Uint8Array, setTimeout, clearTimeout,
    fetch: async (...args) => { calls.push(args); return fetch(...args); } };
  vm.runInNewContext(handler + '\nglobalThis.testHooks = {guuuTmdbResponse};', ctx);
  const instance = { id, appName: 'peergos_guuu', tile: false };
  function request(route = '/guuu-tmdb/3/search/movie?query=Film&language=fr-FR', opts = {}) {
    const target = new URL(route, origin);
    const req = new Request(target, { method: opts.method || 'GET', headers: { Authorization: opts.auth ?? auth }, signal: opts.signal });
    return ctx.testHooks.guuuTmdbResponse({ clientId: opts.clientId ?? 'client', request: req },
      opts.instance || instance, target);
  }
  return { request, calls, clientInstances };
}

test('native GUUU handler maps only reviewed routes to fixed TMDb origin and private GET options', async () => {
  const h = harness();
  const response = await h.request();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(h.calls.length, 1);
  const [url, options] = h.calls[0];
  const target = new URL(url);
  assert.equal(target.origin, 'https://api.themoviedb.org');
  assert.equal(target.pathname, '/3/search/movie');
  assert.equal(target.searchParams.get('query'), 'Film');
  assert.ok(!url.includes(auth.slice(7)));
  assert.equal(options.headers.Authorization, auth);
  assert.equal(options.method, 'GET');
  assert.equal(options.credentials, 'omit');
  assert.equal(options.redirect, 'error');
  assert.equal(options.referrerPolicy, 'no-referrer');
  assert.equal(options.cache, 'no-store');
  assert.equal((await h.request('/guuu-tmdb/3/tv/123?language=fr-FR&append_to_response=credits')).status, 200);
  assert.equal(new URL(h.calls[1][0]).pathname, '/3/tv/123');
});

test('native handler denies wrong app, tile, identity, origin, methods, routes and parameters before network', async () => {
  const h = harness();
  const cases = [
    [undefined, { instance: { id, appName: 'other' } }, 403],
    [undefined, { instance: { id, appName: 'peergos_guuu', tile: true } }, 403],
    [undefined, { clientId: 'other' }, 403],
    [undefined, { method: 'POST' }, 403],
    ['https://evil.test/guuu-tmdb/3/search/movie?query=x&language=fr-FR', {}, 403],
    ['/guuu-tmdb/3/search/person?query=x&language=fr-FR', {}, 400],
    ['/guuu-tmdb/3/movie/0?language=fr-FR', {}, 400],
    ['/guuu-tmdb/3/movie/1?language=fr-FR&append_to_response=videos', {}, 400],
    ['/guuu-tmdb/3/search/movie?query=x&language=fr-FR&query=y', {}, 400],
    ['/guuu-tmdb/3/search/movie?query=x&language=fr-FR&url=https://evil.test', {}, 400],
    ['/guuu-tmdb/3/search/movie?query=x&language=../', {}, 400],
    ['/guuu-tmdb/3/search/movie?query=&language=fr-FR', {}, 400],
    [undefined, { auth: 'Bearer short' }, 401],
  ];
  for (const [route, opts, status] of cases) assert.equal((await h.request(route, opts)).status, status, String(route));
  assert.equal(h.calls.length, 0);
  for (const config of [{ url: clientUrl.replace(origin, 'https://evil.test') },
    { url: clientUrl.replace('/index.html', '/other.html') },
    { url: clientUrl + '&pgi=' + id }, { url: clientUrl.replace(id, 'b'.repeat(32)) }, { clientType: 'worker' }]) {
    const invalid = harness(config);
    assert.equal((await invalid.request()).status, 403);
    assert.equal(invalid.calls.length, 0);
  }
});

test('native handler bounds failures, content type and body sizes without reflecting secrets', async () => {
  for (const [make, expected] of [
    [() => new Response(auth, { status: 401 }), 401],
    [() => new Response(auth, { status: 429 }), 429],
    [() => new Response(auth, { status: 500 }), 502],
    [() => new Response('<html/>', { headers: { 'Content-Type': 'text/html' } }), 502],
    [() => new Response('{}', { headers: { 'Content-Type': 'application/json', 'Content-Length': '1048577' } }), 502],
    [() => new Response('x'.repeat(1048577), { headers: { 'Content-Type': 'application/json' } }), 502],
    [() => { throw Error(auth); }, 502]
  ]) {
    const h = harness({ fetch: async () => make() });
    const response = await h.request();
    assert.equal(response.status, expected);
    assert.ok(!(await response.text()).includes(auth));
  }
});

test('native handler limits concurrent requests and releases capacity after completion', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const h = harness({ fetch: async () => { await gate; return new Response('{}', { headers: { 'Content-Type': 'application/json' } }); } });
  const pending = Array.from({ length: 4 }, () => h.request());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await h.request()).status, 429);
  assert.equal(h.calls.length, 4);
  release();
  assert.ok((await Promise.all(pending)).every(response => response.status === 200));
  assert.equal((await h.request()).status, 200);
});

test('native handler propagates cancellation and caps zero-byte chunks', async () => {
  let cancelled = false;
  const h = harness({ fetch: async (_url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(Error('aborted')), { once: true });
  }) });
  const controller = new AbortController();
  const pending = h.request(undefined, { signal: controller.signal });
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  assert.equal((await pending).status, 408);
  const chunks = harness({ fetch: async () => ({
    ok: true, headers: new Headers({ 'Content-Type': 'application/json' }),
    body: { getReader() { return {
      async read() { return { done: false, value: new Uint8Array(0) }; },
      async cancel() { cancelled = true; }
    }; } }
  }) });
  assert.equal((await chunks.request()).status, 502);
  assert.equal(cancelled, true);
});

test('native policy and build pins constrain the exception to the GUUU worker', () => {
  const javaPatch = fs.readFileSync(path.join(integration, 'cycle129-static-handler.patch'), 'utf8');
  const build = fs.readFileSync(path.join(repo, 'tools/assemble_peergos_cycle129.py'), 'utf8');
  const sha = data => createHash('sha256').update(data).digest('hex');
  for (const [file, contents] of [['cycle129.patch', patch], ['cycle129-static-handler.patch', javaPatch]]) {
    assert.ok(build.includes('"' + file + '": "' + sha(contents) + '"'), file + ' is pinned in the builder');
  }
  const lines = javaPatch.split('\n').filter(line => line.startsWith('+') && !line.startsWith('+++'));
  const added = lines.join('\n');
  assert.match(added, /isSubdomain && path\.equals\("apps\/sandbox\/guuu-sw-sandbox\.js"\)/);
  assert.match(added, /https:\/\/api\.themoviedb\.org/);
  assert.match(added, /Connection-Allowlist/);
  assert.doesNotMatch(added, /connect-src[^\n]*\*/);
  assert.match(additions, /disposition === "attachment; filename\*=UTF-8''peergos_guuu"/);
  assert.match(additions, /guuu \? 'guuu-sw-sandbox\.js' : 'sw-sandbox\.js'/);
});

test('sandbox registration waits for the requested worker and rejects replacement', async () => {
  const start = additions.indexOf('function waitForSandboxWorker');
  const marker = '    });\n}';
  const end = additions.indexOf(marker, start) + marker.length;
  assert.ok(start >= 0 && end > start);
  const ctx = { setTimeout, clearTimeout };
  vm.runInNewContext(additions.slice(start, end) + '\nglobalThis.wait = waitForSandboxWorker;', ctx);
  const expected = 'https://guuu.test/guuu-sw-sandbox.js';
  const active = { active: { scriptURL: expected } };
  assert.equal(await ctx.wait(active, expected), active);
  await assert.rejects(ctx.wait({ active: { scriptURL: 'https://guuu.test/sw-sandbox.js' } }, expected));
  let listener;
  const worker = { scriptURL: expected, state: 'installing',
    addEventListener(_type, cb) { listener = cb; }, removeEventListener() { listener = null; } };
  const registration = { active: { scriptURL: 'https://guuu.test/sw-sandbox.js' }, installing: worker };
  const ready = ctx.wait(registration, expected);
  worker.state = 'activated'; listener();
  assert.equal(await ready, registration);
  worker.state = 'installing';
  const replaced = ctx.wait(registration, expected);
  worker.state = 'redundant'; listener();
  await assert.rejects(replaced, /replaced/);
});
