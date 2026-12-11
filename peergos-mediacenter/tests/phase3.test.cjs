const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const appRoot = path.resolve(__dirname, '..');

test('Peergos manifest is valid and asks only for the required read and app-data permissions', () => {
  const manifestPath = path.join(appRoot, 'peergos-app.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  assert.equal(manifest.schemaVersion, 1);
  assert.match(manifest.displayName, /^[A-Za-z0-9_-]{1,25}$/);
  assert.match(manifest.description, /^.{1,100}$/);
  assert.match(manifest.author, /^.{1,32}$/);
  assert.match(manifest.version, /^\d+\.\d+\.\d+-[A-Za-z0-9._-]+$/);
  assert.equal(manifest.launchable, true);
  assert.equal(manifest.folderAction, true);
  assert.equal(manifest.libraryFolders, true);
  assert.deepEqual([...manifest.permissions].sort(), ['READ_CHOSEN_FOLDER', 'STORE_APP_DATA']);
  assert.ok(manifest.fileExtensions.includes('mp4'));
  assert.ok(manifest.fileExtensions.includes('mp3'));
  assert.deepEqual(manifest.fileTypes, ['video', 'audio']);
});

test('entry point and styles use local assets only', () => {
  const htmlPath = path.join(appRoot, 'assets', 'index.html');
  const cssPath = path.join(appRoot, 'assets', 'css', 'app.css');
  assert.ok(fs.existsSync(htmlPath), 'assets/index.html must exist');
  assert.ok(fs.existsSync(cssPath), 'assets/css/app.css must exist');

  const html = fs.readFileSync(htmlPath, 'utf8');
  const css = fs.readFileSync(cssPath, 'utf8');
  const localRefs = [...html.matchAll(/(?:src|href)=["']([^"']+)["']/gi)].map((match) => match[1]);
  for (const ref of localRefs) {
    assert.doesNotMatch(ref, /^(?:https?:)?\/\//i, `external HTML asset reference: ${ref}`);
    if (!ref.startsWith('#') && !ref.startsWith('data:')) {
      assert.ok(fs.existsSync(path.resolve(path.dirname(htmlPath), ref)), `local asset does not exist: ${ref}`);
    }
  }
  assert.doesNotMatch(html, /<script\b[^>]*\bsrc\s*=\s*["'](?:https?:)?\/\//i);
  assert.doesNotMatch(css, /@import\s+(?:url\()?\s*["']?(?:https?:)?\/\//i);
  assert.doesNotMatch(css, /url\(\s*["']?(?:https?:)?\/\//i);
});

test('browser code does not use dynamic evaluation or external script origins', () => {
  const jsRoot = path.join(appRoot, 'assets', 'js');
  assert.ok(fs.existsSync(jsRoot), 'assets/js must exist');
  const jsFiles = fs.readdirSync(jsRoot).filter((name) => name.endsWith('.js'));
  assert.ok(jsFiles.length > 0, 'expected local JavaScript modules');
  for (const name of jsFiles) {
    const source = fs.readFileSync(path.join(jsRoot, name), 'utf8');
    assert.doesNotMatch(source, /\beval\s*\(|\bnew\s+Function\s*\(/, `${name} uses dynamic evaluation`);
    assert.doesNotMatch(source, /(?:fetch|XMLHttpRequest|WebSocket)\s*\(\s*["']https?:\/\//i, `${name} references an external URL`);
  }
});

function loadBrowserScript(relativePath, fetchImpl) {
  const window = { fetch: fetchImpl };
  const context = {
    window,
    fetch: fetchImpl,
    URL,
    URLSearchParams,
    encodeURIComponent,
    decodeURIComponent,
    console,
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(appRoot, relativePath), 'utf8'), context, {
    filename: relativePath,
  });
  return window;
}

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

test('client requests and validates a persistent grant through the documented folder picker', async () => {
  const calls = [];
  const window = loadBrowserScript('assets/js/peergos-client.js', async (url, options = {}) => {
    calls.push({ url: String(url), options });
    return jsonResponse([{ grantId: 'grant-1', persist: true, write: false, granted: 1, stale: false }]);
  });

  const grant = await window.PeergosClient.requestGrant({ persist: true });
  assert.equal(grant.grantId, 'grant-1');
  assert.equal(grant.persist, true);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/peergos-api\/v0\/folders\/?\?persist=true$/);
  assert.equal(calls[0].options.method || 'GET', 'GET');
});

test('client handles picker cancellation and does not accept malformed grants', async (t) => {
  await t.test('cancellation returns no grant', async () => {
    const window = loadBrowserScript('assets/js/peergos-client.js', async () => jsonResponse([]));
    assert.equal(await window.PeergosClient.requestGrant({ persist: true }), null);
  });
  await t.test('an item without a valid grant id is ignored', async () => {
    const window = loadBrowserScript('assets/js/peergos-client.js', async () => jsonResponse([{ path: '/Media' }]));
    assert.equal(await window.PeergosClient.requestGrant({ persist: true }), null);
  });
  await t.test('a response with the wrong top-level shape is rejected', async () => {
    const window = loadBrowserScript('assets/js/peergos-client.js', async () => jsonResponse({ grantId: 'grant-1' }));
    await assert.rejects(window.PeergosClient.requestGrant({ persist: true }));
  });
});

test('client constructs file URLs only from a grant id and a safe relative path', async () => {
  const window = loadBrowserScript('assets/js/peergos-client.js', async () => jsonResponse({ files: [], subFolders: [] }));
  const url = window.PeergosClient.fileUrl('grant-1', 'Films/A Film/video.mp4');
  assert.equal(url, '/peergos-api/v0/folder/grant-1/Films/A%20Film/video.mp4');
  assert.throws(() => window.PeergosClient.fileUrl('grant-1', '../secret.txt'));
  assert.throws(() => window.PeergosClient.fileUrl('grant-1', '/absolute/file.mp4'));
});

test('scanner recurses only through approved grants and returns normalized media', async () => {
  const responses = new Map([
    ['/peergos-api/v0/folder/grant-1/', { files: [], subFolders: ['Films'] }],
    ['/peergos-api/v0/folder/grant-1/Films', { files: ['Example (2020).mp4', 'metadata.json', 'sub_fr.vtt'], subFolders: [] }],
    ['/peergos-api/v0/folder/grant-1/Films/metadata.json', { type: 'movie', title: 'Example', year: 2020, subtitles: [{ lang: 'fr', file: 'sub_fr.vtt' }] }],
  ]);
  const window = loadBrowserScript('assets/js/peergos-client.js', async (url) => {
    const value = responses.get(String(url));
    if (!value) return jsonResponse({}, 404);
    return jsonResponse(value);
  });
  vm.runInContext(fs.readFileSync(path.join(appRoot, 'assets/js/scanner.js'), 'utf8'), vm.createContext({ window, console, URL, URLSearchParams, encodeURIComponent, decodeURIComponent }));

  const client = window.PeergosClient;
  const records = await window.MediaScanner.scan(client, [{ grantId: 'grant-1', stale: false, path: '/Media' }]);
  assert.equal(records.length, 1);
  assert.equal(records[0].title, 'Example');
  assert.equal(records[0].type, 'movie');
  assert.equal(records[0].grantId, 'grant-1');
  assert.equal(records[0].relativePath, 'Films/Example (2020).mp4');
  assert.deepEqual(Array.from(records[0].subtitles, (track) => track.lang), ['fr']);
});
