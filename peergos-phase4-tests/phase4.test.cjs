const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const repoRoot = path.resolve(__dirname, '..');
const apps = [
  'peergos-pdf-studio', 'peergos-kanban', 'peergos-podcaster',
  'peergos-wiki', 'peergos-comic-reader',
];

function read(relativePath) {
  return fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');
}

function manifestFor(appName) {
  return JSON.parse(read(`${appName}/peergos-app.json`));
}

test('all integrated manifests satisfy Peergos field limits and scoped permissions', () => {
  for (const appName of apps) {
    const manifest = manifestFor(appName);
    assert.equal(manifest.schemaVersion, 1, `${appName}: schemaVersion`);
    assert.match(manifest.displayName, /^[A-Za-z0-9_-]{1,25}$/, `${appName}: displayName`);
    assert.match(manifest.version, /^\d+\.\d+\.\d+-[A-Za-z0-9._-]+$/, `${appName}: version`);
    assert.ok(manifest.description.length > 0 && manifest.description.length <= 100, `${appName}: description`);
    assert.ok(manifest.author.length > 0 && manifest.author.length <= 32, `${appName}: author`);
    assert.equal(manifest.launchable, true, `${appName}: launchable`);
  }

  assert.deepEqual(manifestFor('peergos-pdf-studio').permissions, ['READ_CHOSEN_FOLDER']);
  const kanban = manifestFor('peergos-kanban');
  assert.deepEqual([...kanban.permissions].sort(), ['EDIT_CHOSEN_FILE', 'STORE_APP_DATA']);
  assert.deepEqual(kanban.newFileExtensions, [{ extension: 'kanban', name: 'Tableau Kanban' }]);
  assert.equal(fs.statSync(path.join(repoRoot, 'peergos-kanban/assets/board.kanban')).size, 0,
    'newFileExtensions requires an empty placeholder asset');

  assert.deepEqual([...manifestFor('peergos-podcaster').permissions].sort(), ['READ_CHOSEN_FOLDER', 'STORE_APP_DATA']);
  const wiki = manifestFor('peergos-wiki');
  assert.deepEqual([...wiki.permissions].sort(), ['EDIT_CHOSEN_FILE', 'READ_CHOSEN_FOLDER']);
  assert.equal(wiki.folderAction, true);
  const comics = manifestFor('peergos-comic-reader');
  assert.deepEqual([...comics.permissions].sort(), ['READ_CHOSEN_FOLDER', 'STORE_APP_DATA']);
  assert.deepEqual(comics.fileExtensions, ['cbz', 'zip']);
});

test('HTML/CSS references resolve locally and do not point to CDNs', () => {
  for (const appName of apps) {
    const appRoot = path.join(repoRoot, appName);
    const htmlPath = path.join(appRoot, 'assets/index.html');
    const html = fs.readFileSync(htmlPath, 'utf8');
    const cssPath = path.join(appRoot, 'assets/css/app.css');
    assert.ok(fs.existsSync(cssPath), `${appName}: CSS exists`);
    const references = [...html.matchAll(/(?:src|href)=["']([^"']+)["']/gi)].map((match) => match[1]);
    assert.ok(references.length, `${appName}: has local asset references`);
    for (const reference of references) {
      assert.doesNotMatch(reference, /^(?:https?:)?\/\//i, `${appName}: external reference ${reference}`);
      if (!reference.startsWith('#') && !reference.startsWith('data:')) {
        assert.ok(fs.existsSync(path.resolve(path.dirname(htmlPath), reference)), `${appName}: missing ${reference}`);
      }
    }
    const css = fs.readFileSync(cssPath, 'utf8');
    assert.doesNotMatch(css, /@import\s+(?:url\()?\s*["']?(?:https?:)?\/\//i, `${appName}: external CSS import`);
    assert.doesNotMatch(css, /url\(\s*["']?(?:https?:)?\/\//i, `${appName}: external CSS URL`);
  }
});

test('all integrated app scripts avoid dynamic evaluation and unsafe user HTML insertion', () => {
  for (const appName of apps) {
    const source = read(`${appName}/assets/js/app.js`);
    assert.doesNotMatch(source, /\beval\s*\(|\bnew\s+Function\s*\(/, `${appName}: dynamic evaluation`);
    assert.doesNotMatch(source, /(?:fetch|XMLHttpRequest|WebSocket)\s*\(\s*["']https?:\/\//i, `${appName}: external network URL`);
    assert.match(source, /\.textContent\s*=/, `${appName}: expected textContent rendering`);
    assert.doesNotMatch(source, /\.innerHTML\s*=/, `${appName}: avoid raw HTML insertion`);
  }
});

test('PDF Studio pins its local UMD bundle and records the matching registry integrity and file hash', async () => {
  const bundlePath = path.join(repoRoot, 'peergos-pdf-studio/assets/vendor/pdf-lib.min.js');
  const bundle = fs.readFileSync(bundlePath);
  const hash = crypto.createHash('sha256').update(bundle).digest('hex');
  const notices = read('peergos-pdf-studio/THIRD_PARTY_NOTICES.md');
  assert.equal(hash, '0f9a5cad07941f0826586c94e089d89b918c46e5c17cf2d5a3c6f666e3bc694f');
  assert.match(notices, /pdf-lib@1\.17\.1/);
  assert.match(notices, /MIT/);
  assert.match(notices, /sha512-V\/mpyJAoTsN4cnP31vc0wfNA1\+p20evqqnap0KLoRUN0Yk\/p3wN52DOEsL4oBFcLdb76hlpKPtzJIgo67j\/XLw==/);
  for (const dependency of ['@pdf-lib/standard-fonts', '@pdf-lib/upng', 'pako', 'tslib']) {
    assert.ok(notices.includes(dependency), `notice missing bundled dependency ${dependency}`);
  }

  const pdfLib = require(bundlePath);
  const input = await pdfLib.PDFDocument.create();
  input.addPage([300, 400]);
  input.addPage([400, 500]);
  const inputBytes = await input.save();
  const source = await pdfLib.PDFDocument.load(inputBytes);
  const merged = await pdfLib.PDFDocument.create();
  const copied = await merged.copyPages(source, [0, 1]);
  copied.forEach((page) => merged.addPage(page));
  assert.equal(merged.getPageCount(), 2);
  merged.removePage(0);
  merged.getPage(0).setRotation(pdfLib.degrees(90));
  const saved = await merged.save();
  const reloaded = await pdfLib.PDFDocument.load(saved);
  assert.equal(reloaded.getPageCount(), 1);
  assert.equal(reloaded.getPage(0).getRotation().angle, 90);
});

test('Peergos integrations use the documented picker, selected-path, app-data, and save routes', () => {
  const pdf = read('peergos-pdf-studio/assets/js/app.js');
  assert.match(pdf, /\/peergos-api\/v0\/file-picker\?extension=pdf/);
  assert.match(pdf, /\/peergos-api\/v0\/\$\{safePath\}/);
  assert.match(pdf, /\/peergos-api\/v0\/save\//);
  assert.match(pdf, /200 \* 1024 \* 1024/, 'PDF memory limit is surfaced in code');

  const kanban = read('peergos-kanban/assets/js/app.js');
  assert.match(kanban, /\/peergos-api\/v0\/data\/boards\.json/);
  assert.match(kanban, /\/peergos-api\/v0\/save\//);
  assert.match(kanban, /\/peergos-api\/v0\/\' \+ segments/);
  assert.match(kanban, /part==='\.\.'|part === '\.\.'/);
});

test('Kanban new-file placeholder is empty and the app validates persisted board shapes', () => {
  assert.equal(fs.statSync(path.join(repoRoot, 'peergos-kanban/assets/board.kanban')).size, 0);
  const source = read('peergos-kanban/assets/js/app.js');
  assert.match(source, /function validateBoard\(value\)/);
  assert.match(source, /columns\.length > 30/);
  assert.match(source, /cards\.slice\(0,500\)/);
});

test('Podcaster exposes required audio controls and saves private progress/bookmarks periodically', () => {
  const html = read('peergos-podcaster/assets/index.html');
  const source = read('peergos-podcaster/assets/js/app.js');
  for (const control of ['audio', 'back-15', 'forward-30', 'speed', 'sleep-timer', 'add-bookmark']) {
    assert.match(html, new RegExp(`id=["']${control}["']`), `missing Podcaster control ${control}`);
  }
  assert.match(source, /\/data\/audiobooks-state\.json/);
  assert.match(source, /method:\s*'PUT'/);
  assert.match(source, /setInterval\(\(\) => \{ if \(!audio\.paused && state\.current\) persistPosition\(\); \}, 10000\)/);
  assert.match(source, /currentTime\s*-\s*15/);
  assert.match(source, /currentTime\s*\+\s*30/);
  assert.match(source, /playbackRate\s*=\s*Number/);
  assert.match(source, /saved\.bookmarks\.push/);
  assert.match(source, /const API = '\/peergos-api\/v0'/);
  assert.match(source, /\$\{API\}\/grants\//);
  assert.match(source, /\$\{API\}\/folders\?persist=true/);
  assert.match(source, /\$\{API\}\/folder\//);
});

test('Wiki renders Markdown as text nodes and uses only documented file/grant/save APIs', () => {
  const source = read('peergos-wiki/assets/js/app.js');
  assert.match(source, /function renderPreview\(markdown\)/);
  assert.match(source, /document\.createElement\(`h\$\{heading\[1\]\.length\}`\)/);
  assert.match(source, /node\.textContent\s*=\s*heading\[2\]/);
  assert.match(source, /item\.textContent\s*=\s*bullet\[1\]/);
  assert.doesNotMatch(source, /\.innerHTML\s*=/);
  assert.match(source, /const API = '\/peergos-api\/v0'/);
  assert.match(source, /\$\{API\}\/grants\//);
  assert.match(source, /const query = write \? '\?persist=true&write=true' : '\?persist=true'/);
  assert.match(source, /\$\{API\}\/folders\$\{query\}/);
  assert.match(source, /\$\{API\}\/folder\//);
  assert.match(source, /\$\{API\}\/save\//);
  assert.match(source, /write\s*===\s*true/);
});

test('Comic Reader local JSZip is pinned, licensed and passes an archive roundtrip', async () => {
  const bundlePath = path.join(repoRoot, 'peergos-comic-reader/assets/vendor/jszip.min.js');
  const hash = crypto.createHash('sha256').update(fs.readFileSync(bundlePath)).digest('hex');
  const notices = read('peergos-comic-reader/THIRD_PARTY_NOTICES.md');
  assert.equal(hash, '2fb22173b6aed96fe05ca735309acfa1f277a73a02114c62a52b0d11a6858c00');
  assert.match(notices, /jszip@3\.10\.1/);
  assert.match(notices, /MIT/);
  assert.match(notices, /34aee70eb18ea1faec2f589208a157d1feb091c2/);

  const JSZip = require(bundlePath);
  const source = new JSZip();
  source.file('pages/010.png', 'page-ten');
  source.file('pages/002.png', 'page-two');
  const archive = await source.generateAsync({ type: 'uint8array' });
  const loaded = await JSZip.loadAsync(archive);
  assert.equal(await loaded.file('pages/002.png').async('string'), 'page-two');
  assert.equal(await loaded.file('pages/010.png').async('string'), 'page-ten');
});

test('Comic Reader supports safe picker/context paths, persistence, natural sorting and view modes', () => {
  const source = read('peergos-comic-reader/assets/js/app.js');
  assert.match(source, /const API = '\/peergos-api\/v0'/);
  assert.match(source, /\$\{API\}\/file-picker\?extension=cbz%2Czip/);
  assert.match(source, /\$\{API\}\/data\/comics-progress\.json/);
  assert.match(source, /localeCompare\(b\.name, undefined, \{ numeric: true/);
  assert.match(source, /state\.mode === 'double'/);
  assert.match(source, /state\.mode === 'vertical'/);
  assert.match(source, /state\.direction === 'rtl'/);
  const html = read('peergos-comic-reader/assets/index.html');
  for (const mode of ['single', 'double', 'vertical']) assert.match(html, new RegExp(`value=["']${mode}["']`));
  assert.match(source, /MAX_COMPRESSED = 150 \* 1024 \* 1024/);
  assert.match(source, /MAX_UNCOMPRESSED = 500 \* 1024 \* 1024/);
});

test('integrated apps use no unverified calendar, WebDAV, FUSE, or external service endpoint', () => {
  for (const appName of apps) {
    const source = read(`${appName}/assets/js/app.js`);
    assert.doesNotMatch(source, /\/peergos-api\/v0\/(?:caldav|webdav|fuse)\b/i, `${appName}: unverified route`);
    assert.doesNotMatch(source, /https?:\/\//i, `${appName}: embedded external endpoint`);
  }
});
