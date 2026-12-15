// Feed URLs from the shipped modules into the real pinned Peergos worker.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const {webcrypto} = require('node:crypto');
const [project, upstream] = process.argv.slice(2);
const worker = fs.readFileSync(path.join(upstream, 'assets/apps/sandbox/sw-sandbox.js'), 'utf8');
const origin = 'https://sandbox.guuu.fr';
const api = '/peergos-api/v0';
function environment() {
  const self = {location: {origin}, registration: {scope: origin + '/'},
    addEventListener() {}, clients: {get: async () => null, matchAll: async () => []}};
  const ctx = vm.createContext({self, URL, Headers, Request, Response, Uint8Array, TextEncoder,
    TextDecoder, crypto: webcrypto, setTimeout, clearTimeout});
  vm.runInContext(worker, ctx);
  // Only replace the host reply. The worker's path classification, validation,
  // query parsing and message construction remain unchanged.
  vm.runInContext("returnAppData = () => Promise.resolve(new Response('host reply'))", ctx);
  return {self, ctx, run: expr => vm.runInContext(expr, ctx)};
}
function request(url, method = 'GET') {
  return new Request(url, {method, ...(method === 'POST' || method === 'PUT' ? {body: '{}'} : {})});
}
async function route(env, endpoint, method) {
  const messages = [];
  const inst = {appName: 'peergos_guuu', port: {postMessage: m => messages.push(m)}};
  const response = await env.run('appResponse')({request: request(origin + endpoint, method)}, inst);
  return {response, messages};
}

// Extract only explicit API templates and concatenated constants. Interpolated
// values are representative path segments; the worker receives the real URL
// shape from the source, including its slash and query string.
function endpoints(module) {
  const files = ['app.js', 'peergos-client.js', 'media-catalog-client.mjs'];
  const found = new Set();
  for (const file of files) {
    const filename = path.join(project, 'peergos-' + module, 'assets/js', file);
    if (!fs.existsSync(filename)) continue;
    const source = fs.readFileSync(filename, 'utf8');
    // Also catch a malformed picker next to a correctly formed picker, including
    // a query built through interpolation (e.g. /folders\${query}).
    assert.doesNotMatch(source, /\/(?:folders|file-picker)(?=[?$"'`])/, module + ': missing picker slash in ' + file);
    for (const m of source.matchAll(/\x60\$\{(?:API|API_BASE|base)\}([^\x60]*)\x60/g)) {
      let suffix = m[1];
      if (!/^\/(?:folders|file-picker|folder|grants|data|save)(?:\/|\?|$)/.test(suffix)) continue;
      suffix = suffix.replace(/\$\{query\}/g, '?persist=true').replace(/\$\{[^}]*\}/g, 'sample');
      found.add(api + suffix);
    }
    for (const m of source.matchAll(/(?:API_ROOT|endpointBase|base)\s*\+\s*"([^"]+)"/g)) {
      if (/^\/(?:folders|file-picker|folder|grants|data|save)(?:\/|\?|$)/.test(m[1])) {
        found.add(api + m[1]);
      }
    }
  }
  return [...found];
}

test('cross-origin requests cannot poison the worker or the following local app response', async () => {
  const env = environment();
  let foreign;
  env.self.onfetch({request: request('https://foreign.example/peergos-api/v0/grants/'),
    respondWith: p => { foreign = p; }});
  assert.equal((await foreign).status, 403);
  const messages = [];
  const inst = {appName: 'peergos_guuu', port: {postMessage: m => messages.push(m)}};
  const appResponse = env.run('appResponse');
  assert.equal((await appResponse({request: request('https://foreign.example/peergos-api/v0/grants/')}, inst)).status, 404);
  assert.equal(messages.length, 0);
  assert.equal((await appResponse({request: request(origin + api + '/grants/')}, inst)).status, 200);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].api, api + '/grants/');
  assert.equal(messages[0].filePath, '');
});

test('direct navigation retains the original instance and cannot claim a different one', async () => {
  const env = environment();
  const map = env.run('clientInstances');
  const id = '0123456789abcdef0123456789abcdef';
  const other = 'fedcba9876543210fedcba9876543210';
  map.set('old-client', id);
  const resolve = env.run('requesterInstanceId');
  assert.equal(await resolve({clientId: 'old-client', resultingClientId: 'new-client',
    request: {mode: 'navigate', url: origin + '/modules/next/assets/index.html?pgi=' + other}}), id);
  assert.equal(map.get('new-client'), id);
  assert.equal(await resolve({clientId: 'new-client', request: {mode: 'cors', url: origin + '/x?pgi=' + other}}), id);
  assert.equal(await resolve({clientId: '', resultingClientId: 'initial',
    request: {mode: 'navigate', url: origin + '/modules/first/assets/index.html?pgi=' + id}}), id);
  assert.equal(map.get('initial'), id);
});

test('picker paths require a trailing slash and preserve query parameters', async () => {
  const env = environment();
  for (const category of ['folders', 'file-picker']) {
    const broken = await route(env, api + '/' + category + '?persist=true', 'GET');
    assert.equal(broken.messages[0].api, '', 'the missing slash is treated as a file request');
    const fixed = await route(env, api + '/' + category + '/?persist=true&write=true', 'GET');
    assert.equal(fixed.messages[0].api, api + '/' + category + '/');
    assert.equal(fixed.messages[0].params.get('persist'), 'true');
    assert.equal(fixed.messages[0].params.get('write'), 'true');
  }
});

test('granted paths and conditional writes retain their exact host arguments', async () => {
  const env = environment();
  const folder = await route(env, api + '/folder/grant/%C3%89t%C3%A9%20%231%3F%25.mp4', 'GET');
  assert.equal(folder.messages[0].api, api + '/folder/');
  assert.equal(folder.messages[0].filePath, 'grant/Été #1?%.mp4');
  const messages = [];
  const inst = {appName: 'peergos_guuu', port: {postMessage: m => messages.push(m)}};
  const req = new Request(origin + api + '/data/calendar.json', {
    method: 'PUT', body: '{}', headers: {'If-Match': '"v1"'},
  });
  assert.equal((await env.run('appResponse')({request: req}, inst)).status, 200);
  assert.equal(messages[0].api, api + '/data/');
  assert.equal(messages[0].filePath, 'calendar.json');
  assert.equal(messages[0].ifMatch, '"v1"');
});

test('range responses preserve nonempty bytes, content range, MIME and ETag', async () => {
  const env = environment();
  const entry = env.run('new StreamingEntry(-1)');
  entry.setFileSize(20);
  entry.setMimeType('video/mp4');
  entry.etag = '"version-1"';
  entry.bytes = new Uint8Array([0, 127, 128, 255]);
  const response = await env.run('returnRangeRequest')(5, 8, entry, 'peergos_guuu');
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('Content-Range'), 'bytes 5-8/20');
  assert.equal(response.headers.get('Content-Length'), '4');
  assert.equal(response.headers.get('Content-Type'), 'video/mp4');
  assert.equal(response.headers.get('Accept-Ranges'), 'bytes');
  assert.equal(response.headers.get('ETag'), '"version-1"');
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [0, 127, 128, 255]);
});

test('range waits for all bytes and times out with 416 for incomplete data', async () => {
  const env = environment();
  const entry = env.run('new StreamingEntry(-1)');
  entry.setFileSize(20);
  entry.setMimeType('video/mp4');
  entry.bytes = new Uint8Array([1]);
  let ticks = 0;
  env.ctx.setTimeout = (callback, delay) => {
    assert.equal(delay, 1000);
    ticks++;
    if (ticks === 2) entry.bytes = new Uint8Array([1, 2, 3]);
    queueMicrotask(callback);
  };
  const response = await env.run('returnRangeRequest')(0, 2, entry, 'peergos_guuu');
  assert.equal(ticks, 2);
  assert.equal(response.status, 206);
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [1, 2, 3]);

  entry.bytes = new Uint8Array([1]);
  ticks = 0;
  env.ctx.setTimeout = (callback, delay) => {
    assert.equal(delay, 1000);
    ticks++;
    queueMicrotask(callback);
  };
  const timeout = await env.run('returnRangeRequest')(0, 2, entry, 'peergos_guuu');
  assert.equal(timeout.status, 416);
  assert.equal(timeout.headers.get('Content-Range'), 'bytes */20');
  assert.equal((await timeout.arrayBuffer()).byteLength, 0);
  assert.ok(ticks > 0 && ticks < 100);
});

const expected = {
  mediacenter: ['folders', 'grants', 'folder', 'data'],
  'pdf-studio': ['file-picker', 'save'],
  kanban: ['data', 'save'],
  'clip-studio': ['file-picker', 'save'],
  'calendar-view': ['file-picker', 'save', 'data', 'folders', 'folder'],
  podcaster: ['folders', 'grants', 'folder', 'data'],
  'comic-reader': ['file-picker', 'data'],
  wiki: ['folders', 'grants', 'folder', 'save'],
};

for (const [module, categories] of Object.entries(expected)) {
  test(module + ' URLs reach the corresponding Peergos API handler', async () => {
    const env = environment();
    const seen = new Set();
    for (const endpoint of endpoints(module)) {
      const url = new URL(endpoint, origin);
      const category = url.pathname.slice(api.length + 1).split('/')[0];
      seen.add(category);
      if (category === 'folders' || category === 'file-picker')
        assert.equal(url.pathname, api + '/' + category + '/', module + ': ' + endpoint);
      const method = category === 'save' ? 'POST' : 'GET';
      const {response, messages} = await route(env, endpoint, method);
      assert.equal(response.status, 200, module + ': ' + endpoint);
      assert.equal(messages.length, 1, module + ': ' + endpoint);
      assert.equal(messages[0].api, api + '/' + category + '/', module + ': ' + endpoint);
      assert.equal(messages[0].apiMethod, method);
    }
    for (const category of categories) assert.ok(seen.has(category), module + ' missing ' + category);
  });
}
