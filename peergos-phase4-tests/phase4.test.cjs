const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const repoRoot = path.resolve(__dirname, '..');
const apps = ['peergos-pdf-studio', 'peergos-kanban'];

function read(relativePath) {
  return fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');
}

function manifestFor(appName) {
  return JSON.parse(read(`${appName}/peergos-app.json`));
}

test('PDF Studio and Kanban manifests satisfy Peergos field limits and scoped permissions', () => {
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

test('application scripts avoid dynamic evaluation and render user content through safe DOM APIs', () => {
  const pdfApp = read('peergos-pdf-studio/assets/js/app.js');
  const kanbanApp = read('peergos-kanban/assets/js/app.js');
  for (const [name, source] of [['PDF Studio', pdfApp], ['Kanban', kanbanApp]]) {
    assert.doesNotMatch(source, /\beval\s*\(|\bnew\s+Function\s*\(/, `${name}: dynamic evaluation`);
    assert.doesNotMatch(source, /(?:fetch|XMLHttpRequest|WebSocket)\s*\(\s*["']https?:\/\//i, `${name}: external network URL`);
    assert.match(source, /\.textContent\s*=/, `${name}: expected textContent rendering`);
    assert.doesNotMatch(source, /\.innerHTML\s*=/, `${name}: avoid raw HTML insertion`);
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
