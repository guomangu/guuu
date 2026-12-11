const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const repoRoot = path.resolve(__dirname, '..');
const apps = [
  'peergos-pdf-studio', 'peergos-kanban', 'peergos-podcaster',
  'peergos-wiki', 'peergos-comic-reader', 'peergos-calendar-view',
  'peergos-clip-studio',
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

  const agenda = manifestFor('peergos-calendar-view');
  assert.deepEqual([...agenda.permissions].sort(), ['READ_CHOSEN_FOLDER', 'STORE_APP_DATA']);
  assert.deepEqual(agenda.fileExtensions, ['ics']);
  assert.equal(agenda.folderAction, true);
  const clip = manifestFor('peergos-clip-studio');
  assert.deepEqual(clip.permissions, ['READ_CHOSEN_FOLDER']);
  assert.deepEqual([...clip.fileExtensions].sort(), ['avi', 'mkv', 'mov', 'mp4', 'webm']);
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

test('Calendar keeps vendor assets local, pins hashes and licenses, and uses no CalDAV endpoint', () => {
  const app = 'peergos-calendar-view';
  const notices = read(`${app}/THIRD_PARTY_NOTICES.md`);
  const vendors = [
    ['fullcalendar.global.min.js', '673b42b6c0032ca6d414afd7ea73989c9af479e9665765f77612c307f24ae9f3'],
    ['fullcalendar-locales-all.global.min.js', '9737a6d16f0509a2de82708d8444271786cc9e9abd0eee088940e89d2397080f'],
    ['ical.min.js', '6643f20634241dc040e02c2f10e3c48cf9bcda4b3180f4321a3d05a3a83dfe52'],
  ];
  for (const [file, expectedHash] of vendors) {
    const vendorPath = path.join(repoRoot, app, 'assets/vendor', file);
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(vendorPath)).digest('hex'), expectedHash, `${file} SHA-256`);
    assert.ok(notices.includes(file), `${file} listed in notices`);
  }
  for (const license of ['FULLCALENDAR-LICENSE.md', 'FULLCALENDAR-CORE-LICENSE.md', 'ICALJS-LICENSE.txt']) {
    assert.ok(fs.existsSync(path.join(repoRoot, app, 'assets/vendor', license)), `${license} exists`);
  }
  assert.match(notices, /FullCalendar[^\n]*6\.1\.15/);
  assert.match(notices, /`ical\.js` 2\.2\.1/);
  for (const integrity of [
    'sha512-CFnh1yswjRh9puJVDk8VGwTlyZ6eXxr4qLI7QCA0+bozyAm+BluP1US5mOtgk0gEq23nQxGSNDoBvAraz++saQ==',
    'sha512-BuX7o6ALpLb84cMw1FCB9/cSgF4JbVO894cjJZ6kP74jzbUZNjtwffwRdA+Id8rrLjT30d/7TrkW90k4zbXB5Q==',
    'sha512-yK/UlPbEs316igb/tjRgbFA8ZV75rCsBJp/hWOatpyaPNlgw0dGDmU+FoicOcwX4xXkeXOkYiOmCqNPFpNPkQg==',
  ]) assert.ok(notices.includes(integrity), `missing npm integrity ${integrity}`);
  assert.match(notices, /MIT/);
  assert.match(notices, /MPL-2\.0/);
  const source = read(`${app}/assets/js/app.js`);
  assert.match(source, /\/peergos-api\/v0\/data\/calendar\.json/);
  assert.match(source, /\/peergos-api\/v0\/file-picker\?extension=ics/);
  assert.match(source, /\/peergos-api\/v0\/save\/calendar\.ics/);
  assert.doesNotMatch(source, /\/peergos-api\/v0\/[^'"`]*caldav/i);
  assert.match(source, /new window\.FullCalendar\.Calendar/);
  assert.match(source, /function parseICS\(text\)/);
  assert.match(source, /function serializeICS\(items\)/);
  assert.match(source, /DTSTART;VALUE=DATE/);
  assert.match(source, /DTEND;VALUE=DATE/);
  assert.match(source, /type = allDay \? 'date' : 'datetime-local'/);
});

test('Calendar serializes all-day events as date-only and timed events as UTC iCalendar values', () => {
  const source = read('peergos-calendar-view/assets/js/app.js');
  const escapeStart = source.indexOf('  function escapeICS(');
  const localStart = source.indexOf('  function localInput(', escapeStart);
  const dateStart = source.indexOf('  function parseDate(', localStart);
  const parseICSStart = source.indexOf('  function parseICS(', dateStart);
  const serializeStart = source.indexOf('  function serializeICS(', parseICSStart);
  const expandStart = source.indexOf('  function expandRecurring(', serializeStart);
  assert.ok([escapeStart, localStart, dateStart, parseICSStart, serializeStart, expandStart].every((index) => index >= 0));
  const functions = source.slice(escapeStart, localStart) + source.slice(dateStart, parseICSStart) + source.slice(serializeStart, expandStart);
  const { serializeICS, safeRRule } = vm.runInNewContext(`(() => { ${functions}; return { serializeICS, safeRRule }; })()`, { Date });
  const text = serializeICS([
    { id: 'day', title: 'Date', start: '2026-06-01', end: '2026-06-02', allDay: true },
    { id: 'timed', title: 'Heure', start: '2026-06-01T10:30:00.000Z', end: '2026-06-01T11:30:00.000Z', allDay: false },
    { id: 'recurring', title: 'Weekly', start: '2026-06-01T10:30:00.000Z', end: '2026-06-01T11:30:00.000Z', allDay: false, rrule: 'FREQ=WEEKLY;COUNT=4;BYDAY=MO,WE' },
  ]);
  assert.match(text, /DTSTART;VALUE=DATE:20260601\r\n/);
  assert.match(text, /DTEND;VALUE=DATE:20260602\r\n/);
  assert.match(text, /DTSTART:20260601T103000Z\r\n/);
  assert.match(text, /DTEND:20260601T113000Z\r\n/);
  assert.match(text, /RRULE:FREQ=WEEKLY;COUNT=4;BYDAY=MO,WE\r\n/);
  assert.equal(safeRRule('FREQ=WEEKLY;COUNT=4;BYDAY=MO,WE'), 'FREQ=WEEKLY;COUNT=4;BYDAY=MO,WE');
});

test('Calendar escapes all untrusted text fields and rejects injected or invalid RRULE properties', () => {
  const source = read('peergos-calendar-view/assets/js/app.js');
  const escapeStart = source.indexOf('  function escapeICS(');
  const localStart = source.indexOf('  function localInput(', escapeStart);
  const dateStart = source.indexOf('  function parseDate(', localStart);
  const parseICSStart = source.indexOf('  function parseICS(', dateStart);
  const serializeStart = source.indexOf('  function serializeICS(', parseICSStart);
  const expandStart = source.indexOf('  function expandRecurring(', serializeStart);
  const functions = source.slice(escapeStart, localStart) + source.slice(dateStart, parseICSStart) + source.slice(serializeStart, expandStart);
  const { serializeICS } = vm.runInNewContext(`(() => { ${functions}; return { serializeICS }; })()`, { Date });
  const injected = serializeICS([{
    id: 'uid\r\nX-INJECTED:uid',
    title: 'title\r\nX-INJECTED:title',
    start: '2026-06-01T10:30:00.000Z',
    end: '2026-06-01T11:30:00.000Z',
    allDay: false,
    location: 'location\rX-INJECTED:location',
    description: 'description\nX-INJECTED:description\u0001',
  }]);
  assert.doesNotMatch(injected, /\r\nX-INJECTED:/);
  assert.equal(injected.includes('\u0001'), false);
  assert.equal(injected.split('\r\n').filter((line) => line.startsWith('X-INJECTED:')).length, 0);
  assert.match(injected, /UID:uid\\nX-INJECTED:uid\r\n/);
  assert.match(injected, /SUMMARY:title\\nX-INJECTED:title\r\n/);
  assert.match(injected, /LOCATION:location\\nX-INJECTED:location\r\n/);
  assert.match(injected, /DESCRIPTION:description\\nX-INJECTED:description/);

  for (const rule of [
    'FREQ=WEEKLY\r\nX-INJECTED:1',
    'FREQ=WEEKLY\nX-INJECTED:1',
    'FREQ=WEEKLY\rX-INJECTED:1',
    'FREQ=WEEKLY;X-ATTACK=1',
    'FREQ=MONTHLY;BYMONTHDAY=0',
    'FREQ=WEEKLY;FREQ=DAILY',
    'FREQ=WEEKLY\u0001',
  ]) {
    assert.throws(() => serializeICS([{
      id: 'valid-id', title: 'Valid title', start: '2026-06-01T10:30:00.000Z',
      end: '2026-06-01T11:30:00.000Z', allDay: false, rrule: rule,
    }]), undefined, `unsafe RRULE was accepted: ${JSON.stringify(rule)}`);
  }
});

test('Clip Studio pins the local single-thread FFmpeg assets, provenance, licenses and processing contract', () => {
  const app = 'peergos-clip-studio';
  const base = `${app}/assets/vendor/ffmpeg`;
  const notices = read(`${app}/THIRD_PARTY_NOTICES.md`);
  const expected = new Map([
    ['ffmpeg.js', 'a4c09a1997ac582a735fc21e20f9913df4af6dde4ebb373f1d714a4b6e7616f1'],
    ['814.ffmpeg.js', '8cd38f1f2d4765208c9faf93a84d6cb73aebb66d438d5741adc95916c8db520d'],
    ['ffmpeg-core.js', 'a34873964b0f62aec516bac75e3aa9086ec3535d4d07f0269aa94ea748b6cb71'],
    ['ffmpeg-core.wasm', '2390efa7fb66e7e42dbae15427571a5ffc96b829480904c30f471f0a78967f61'],
  ]);
  for (const [file, expectedHash] of expected) {
    const digest = crypto.createHash('sha256').update(fs.readFileSync(path.join(repoRoot, base, file))).digest('hex');
    assert.equal(digest, expectedHash, `${file} SHA-256`);
  }
  assert.equal(fs.statSync(path.join(repoRoot, base, 'ffmpeg-core.wasm')).size, 32129114,
    'single-thread FFmpeg core is exactly 32,129,114 bytes (about 31 decimal MB / 30.64 MiB)');
  for (const license of ['FFMPEG-WASM-MIT.txt', 'FFMPEG-CORE-LICENSE.md']) {
    const text = read(`${base}/${license}`);
    assert.match(text, /MIT License/);
  }
  assert.match(notices, /@ffmpeg\/ffmpeg` 0\.12\.10/);
  assert.match(notices, /@ffmpeg\/core` 0\.12\.6/);
  assert.match(notices, /MIT/);
  assert.match(notices, /e0d4c62a229ba58ea0c6e6b881e289f2fefe97c4/);
  assert.match(notices, /v0\.12\.10/);
  assert.match(notices, /sha512-lVtk8PW8e\+NUzGZhPTWj2P1J4\/NyuCrbDD3O9IGpSeLYtUZKBqZO8CNj1WYGghep\/MXoM8e1qVY1GztTkf8YYQ==/);
  assert.match(notices, /sha512-PrjWBTfGn2WVn9T7wGnzfFwChbqWeZc7tM9vvJZVRadYFUDakfzy7W0LpYC0cvvK0xT82qlBsk38lQhJ\/Hps5A==/);

  const html = read(`${app}/assets/index.html`);
  const source = read(`${app}/assets/js/app.js`);
  const worker = read(`${base}/814.ffmpeg.js`);
  assert.match(html, /vendor\/ffmpeg\/ffmpeg\.js/);
  assert.match(source, /coreURL: localAsset\('ffmpeg-core\.js'\), wasmURL: localAsset\('ffmpeg-core\.wasm'\)/);
  assert.match(worker, /\.\/ffmpeg-core\.js/);
  assert.doesNotMatch(worker, /unpkg\.com\/\@ffmpeg\/core/);
  assert.doesNotMatch(source, /https?:\/\//i);
  assert.match(source, /operation === 'cut-mp4'/);
  assert.match(source, /operation === 'cut-mp4' && start > 0\) args\.push\('-ss', String\(start\)\)/);
  assert.match(source, /operation === 'cut-mp4' && end !== null\) args\.push\('-t', String\(end - start\)\)/);
  assert.match(source, /args\.push\('-c', 'copy', '-movflags', '\+faststart'\)/);
  assert.match(source, /operation === 'audio-mp3'/);
  assert.match(source, /ffmpeg\.exec\(args\)/);
  assert.match(source, /ffmpeg\.readFile\(outputName\)/);
  assert.match(source, /\/peergos-api\/v0\/save\//);
  assert.match(notices, /workers same-origin/);
});
