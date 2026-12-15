const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const API = '/peergos-api/v0';
const board = { schemaVersion: 1, title: 'Board', columns: [{ id: 'todo', name: 'To do', cards: [] }] };

// Run the actual application entry point with a synthetic DOM and fetch. No
// Peergos account, media, browser storage, or network is involved.
function launch(app, contextPath, respond, configure = () => {}) {
  const nodes = new Map();
  const listeners = new Map();
  const requests = [];
  const intervals = [];
  const audioActions = { loads: 0, plays: 0 };
  class Element {
    constructor(name) {
      this.name = name; this.dataset = {}; this.children = [];
      this.style = {
        setProperty(key, value) { this[key] = String(value); },
        removeProperty(key) { const previous = this[key] || ''; delete this[key]; return previous; },
        getPropertyValue(key) { return this[key] || ''; },
      };
      this.listeners = new Map(); this.attributes = new Map(); this.value = '';
      this.textContent = ''; this.disabled = false; this.hidden = false;
      this.classList = { add() {}, remove() {}, toggle() {}, contains() { return false; } };
      this.currentTime = 0; this.duration = 100; this.paused = true;
    }
    addEventListener(type, fn) { this.listeners.set(type, fn); }
    setAttribute(key, value) { this.attributes.set(key, value); }
    removeAttribute(key) { this.attributes.delete(key); }
    append(...items) { this.children.push(...items); }
    appendChild(item) { this.children.push(item); return item; }
    replaceChildren(...items) { this.children = items; }
    querySelectorAll() { return []; }
    insertAdjacentElement(_position, element) { this.adjacent = element; }
    getContext() { return { beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, clearRect() {} }; }
    focus() {}
    pause() { this.paused = true; }
    load() { audioActions.loads += 1; }
    play() { audioActions.plays += 1; this.paused = false; return Promise.resolve(); }
    async dispatch(type, event = {}) {
      const callback = this.listeners.get(type);
      if (callback) await callback({ target: this, preventDefault() {}, ...event });
    }
  }
  function node(selector) {
    if (!nodes.has(selector)) nodes.set(selector, new Element(selector));
    return nodes.get(selector);
  }
  const document = {
    body: new Element('body'), documentElement: new Element('html'),
    querySelector: node, querySelectorAll: () => [], getElementById: (id) => node(`#${id}`),
    createElement: (tag) => new Element(tag),
    createTextNode: (text) => Object.assign(new Element('#text'), { textContent: String(text) }),
    createDocumentFragment: () => new Element('#fragment'),
    addEventListener: (type, fn) => listeners.set(type, fn),
  };
  const search = contextPath === null ? '' : `?path=${encodeURIComponent(contextPath)}&lang=fr&theme=dark`;
  const location = { search, origin: 'https://suite.example.test', href: `https://suite.example.test/${search}` };
  const window = { location, confirm: () => true, addEventListener() {}, scrollTo() {}, setTimeout, clearTimeout, clearInterval() {}, setInterval: (fn) => { intervals.push(fn); return intervals.length; } };
  const sandbox = {
    window, document, location, navigator: { language: 'fr', deviceMemory: 8 },
    URL, URLSearchParams, TextEncoder, TextDecoder, AbortController, console,
    setTimeout, clearTimeout, setInterval: (fn) => { intervals.push(fn); return intervals.length; }, clearInterval() {},
    File, Blob,
    prompt: () => 'Nouvelle colonne',
    fetch: async (url, options = {}) => {
      const request = { url: String(url), method: options.method || 'GET', body: options.body };
      requests.push(request);
      const response = respond(request);
      if (!response) throw new Error(`Unexpected synthetic request: ${request.method} ${request.url}`);
      return response;
    },
  };
  window.fetch = sandbox.fetch;
  window.navigator = sandbox.navigator;
  configure({ window, sandbox, document, node });
  const filename = path.join(root, app, 'assets/js/app.js');
  let source = fs.readFileSync(filename, 'utf8');
  if (app === 'peergos-calendar-view') {
    // Replace only the ES imports with fixture dependencies; execute the app's
    // own launch and import code unchanged in the synthetic browser.
    source = source.replace(/^import .*;$/gm, '');
  }
  vm.runInNewContext(source, sandbox, { filename });
  async function settle() {
    // Stream reads and event handlers may schedule further microtasks.
    for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
  }
  return {
    node, requests, intervals, audioActions, settle,
    async start() { const ready = listeners.get('DOMContentLoaded'); assert.equal(typeof ready, 'function'); await ready(); await settle(); },
  };
}

function json(value, status = 200) { return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json', ETag: '"fixture-v1"' } }); }
function text(value) { return new Response(value, { status: 200 }); }

test('Kanban launch reads the selected board with encoded segments and only writes after an edit', async () => {
  const selected = '/alice/Plans été/Board #1.kanban';
  const endpoint = `${API}/alice/Plans%20%C3%A9t%C3%A9/Board%20%231.kanban`;
  const app = launch('peergos-kanban', selected, (request) => {
    if (request.url === endpoint && request.method === 'GET') return json(board);
    if (request.url === endpoint && request.method === 'PUT') return json({});
  });
  await app.start();
  assert.deepEqual(app.requests.map(({ url, method }) => [method, url]), [['GET', endpoint]]);
  await app.node('#add-column').dispatch('click');
  await app.settle();
  assert.deepEqual(app.requests.map(({ url, method }) => [method, url]), [['GET', endpoint], ['PUT', endpoint]]);
  assert.equal(JSON.parse(app.requests[1].body).columns.length, 2);
});

test('Kanban never writes private data on startup, for existing and absent boards', async () => {
  for (const existing of [true, false]) {
    const app = launch('peergos-kanban', null, (request) => {
      if (request.url === `${API}/data/boards.json` && request.method === 'GET') return existing ? json({ board }) : new Response(null, { status: 404 });
    });
    await app.start();
    assert.deepEqual(app.requests.map(({ method, url }) => [method, url]), [['GET', `${API}/data/boards.json`]]);
  }
});

test('Podcaster opens audio context without playing or saving until the user plays', async () => {
  const selected = '/alice/Livres audio/Épisode #2.m4b';
  const app = launch('peergos-podcaster', selected, (request) => {
    if (request.url === `${API}/data/audiobooks-state.json`) return json({ items: {} });
  });
  await app.start();
  const audio = app.node('#audio');
  assert.equal(audio.src, `${API}/alice/Livres%20audio/%C3%89pisode%20%232.m4b`);
  assert.equal(typeof audio.onloadedmetadata, 'function');
  audio.onloadedmetadata();
  await app.settle();
  assert.equal(app.audioActions.plays, 0, 'loading metadata must not start playback');
  assert.equal(app.requests.filter((r) => r.method !== 'GET').length, 0, 'opening does not write progress');
  for (const tick of app.intervals) await tick();
  await app.node('#audio').dispatch('pause');
  await app.settle();
  assert.equal(app.requests.filter((r) => r.method !== 'GET').length, 0, 'a paused, never-played track is not saved');
  await audio.play();
  await audio.dispatch('play');
  audio.currentTime = 12;
  await audio.dispatch('pause');
  await app.settle();
  assert.ok(app.requests.some((r) => r.method === 'PUT' && r.url === `${API}/data/audiobooks-state.json`), 'explicit playback may save progress');
});

test('Wiki reads a selected note and writes only on explicit save, with encoded path segments', async () => {
  const selected = '/alice/Notes été/Note #1.md';
  const endpoint = `${API}/alice/Notes%20%C3%A9t%C3%A9/Note%20%231.md`;
  const app = launch('peergos-wiki', selected, (request) => {
    if (request.url === endpoint && request.method === 'GET') return text('# Original');
    if (request.url === endpoint && request.method === 'PUT') return text('');
  });
  await app.start();
  assert.deepEqual(app.requests.map(({ method, url }) => [method, url]), [['GET', endpoint]]);
  assert.equal(app.node('#markdown').value, '# Original');
  app.node('#markdown').value = '# Modifiée';
  await app.node('#markdown').dispatch('input');
  assert.equal(app.requests.length, 1, 'editing is local until save');
  await app.node('#save-note').dispatch('click');
  await app.settle();
  assert.deepEqual(app.requests.map(({ method, url }) => [method, url]), [['GET', endpoint], ['PUT', endpoint]]);
  assert.equal(app.requests[1].body, '# Modifiée');
});

test('Wiki scans a folder read-only and never writes notes from that folder on launch', async () => {
  const endpoint = `${API}/alice/Notes%20partag%C3%A9es`;
  const app = launch('peergos-wiki', '/alice/Notes partagées', (request) => {
    if (request.url === endpoint && request.method === 'GET') return json({ files: ['Note.md', 'other.txt'], subFolders: [] });
    if (request.url === `${endpoint}/Note.md` && request.method === 'GET') return text('# Note');
  });
  await app.start();
  assert.deepEqual(app.requests.map(({ method, url }) => [method, url]), [['GET', endpoint]]);
  assert.equal(app.node('#file-count').textContent, '1 note');
  const noteButton = app.node('#file-list').children[0].children[0];
  await noteButton.dispatch('click');
  await app.settle();
  assert.equal(app.node('#markdown').value, '# Note');
  await app.node('#save-note').dispatch('click');
  await app.settle();
  assert.deepEqual(app.requests.map(({ method, url }) => [method, url]), [
    ['GET', endpoint], ['GET', `${endpoint}/Note.md`],
  ], 'folder notes cannot be written without a write grant');
});

test('Podcaster scans a selected folder and its children without autoplay or writes', async () => {
  const folder = `${API}/alice/Books%20%C3%A9t%C3%A9`;
  const child = `${folder}/Chapter%201`;
  const app = launch('peergos-podcaster', '/alice/Books été/', (request) => {
    if (request.url === `${API}/data/audiobooks-state.json`) return json({ items: {} });
    if (request.url === folder) return json({ files: ['one.m4b', 'cover.jpg'], subFolders: ['Chapter 1'] });
    if (request.url === child) return json({ files: ['two.mp3'], subFolders: [] });
  });
  await app.start();
  assert.deepEqual(app.requests.map(({ method, url }) => [method, url]), [
    ['GET', `${API}/data/audiobooks-state.json`], ['GET', folder], ['GET', child],
  ]);
  assert.equal(app.audioActions.plays, 0);
});

test('selected paths with traversal, backslashes, controls, or an authority never reach the API', async () => {
  for (const appName of ['peergos-kanban', 'peergos-podcaster', 'peergos-wiki']) {
    const extension = appName === 'peergos-kanban' ? 'kanban' : appName === 'peergos-podcaster' ? 'm4b' : 'md';
    for (const selected of [`/alice/../bad.${extension}`, `/alice\\bad.${extension}`, `/alice/\u0000bad.${extension}`, `//other/bad.${extension}`]) {
      const app = launch(appName, selected, (request) => {
        if (request.url === `${API}/data/audiobooks-state.json`) return json({ items: {} });
      });
      await app.start();
      const allowed = appName === 'peergos-podcaster' ? [['GET', `${API}/data/audiobooks-state.json`]] : [];
      assert.deepEqual(app.requests.map(({ method, url }) => [method, url]), allowed, `${appName}: ${JSON.stringify(selected)}`);
      assert.equal(app.audioActions.plays, 0);
    }
  }
});

test('PDF Studio loads the chosen PDF directly and never exports on launch', async () => {
  const endpoint = `${API}/alice/Docs%20%C3%A9t%C3%A9/Report%20%231.pdf`;
  const app = launch('peergos-pdf-studio', '/alice/Docs été/Report #1.pdf', (request) => {
    if (request.url === endpoint && request.method === 'GET') return text('%PDF synthetic');
  }, ({ window }) => {
    window.PdfStudioResourceBudget = require(path.join(root, 'peergos-pdf-studio/assets/js/resource-budget.js'));
    window.PDFLib = { PDFDocument: { async load() { return { getPageCount: () => 1 }; } } };
  });
  await app.start();
  assert.deepEqual(app.requests.map(({ method, url }) => [method, url]), [['GET', endpoint]]);
  assert.match(app.node('#status').textContent, /prêt pour le traitement/);
});

test('Clip Studio opens the selected video without conversion or export', async () => {
  const endpoint = `${API}/alice/Vid%C3%A9os/Clip%20%231.mp4`;
  const app = launch('peergos-clip-studio', '/alice/Vidéos/Clip #1.mp4', (request) => {
    if (request.url === endpoint && request.method === 'GET') return new Response('video', { headers: { 'Content-Type': 'video/mp4' } });
  }, ({ window }) => {
    window.navigator.locks = { request: async (_name, _options, callback) => callback({ name: 'test' }) };
  });
  await app.start();
  assert.deepEqual(app.requests.map(({ method, url }) => [method, url]), [['GET', endpoint]]);
  assert.match(app.node('#source-name').textContent, /Clip #1\.mp4/);
  assert.equal(app.node('#process').disabled, true, 'launch does not start conversion');
});

test('Comics loads the selected archive and does not save progress on opening', async () => {
  const endpoint = `${API}/alice/BD%20%C3%A9t%C3%A9/Album%20%231.cbz`;
  const app = launch('peergos-comic-reader', '/alice/BD été/Album #1.cbz', (request) => {
    if (request.url === `${API}/data/comics-progress.json` && request.method === 'GET') return json({ items: {} });
    if (request.url === endpoint && request.method === 'GET') return new Response('zip');
  }, ({ window }) => {
    window.ComicReaderResourceBudget = require(path.join(root, 'peergos-comic-reader/assets/js/resource-budget.js'));
    window.ComicReaderProgressStore = require(path.join(root, 'peergos-comic-reader/assets/js/progress-store.js'));
    window.ComicReaderImageLimits = {
      declaredSize: () => 1,
      collectEntry: async () => ({ blob: new Blob(['image']) }),
    };
    window.JSZip = { loadAsync: async () => ({ files: { '001.png': { name: '001.png', dir: false } } }) };
  });
  app.node('#mode').value = 'single';
  await app.start();
  assert.deepEqual(app.requests.map(({ method, url }) => [method, url]), [
    ['GET', `${API}/data/comics-progress.json`], ['GET', endpoint],
  ]);
  assert.equal(app.node('#book-title').textContent, 'Album #1.cbz');
});

test('Agenda waits for an explicit import before reading or writing a selected iCalendar file', async () => {
  const endpoint = `${API}/alice/Agenda%20%C3%A9t%C3%A9/Week%20%231.ics`;
  const ics = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\nBEGIN:VEVENT\r\nUID:test@example.test\r\nDTSTAMP:20260101T000000Z\r\nDTSTART:20260102T100000Z\r\nDTEND:20260102T110000Z\r\nSUMMARY:Test\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';
  const app = launch('peergos-calendar-view', '/alice/Agenda été/Week #1.ics', (request) => {
    if (request.url === `${API}/data/calendar.json` && request.method === 'GET') return new Response(null, { status: 404 });
    if (request.url === endpoint && request.method === 'GET') return text(ics);
    if (request.url === `${API}/data/calendar.json` && request.method === 'PUT') return json({});
  }, ({ window, sandbox }) => {
    sandbox.ICAL = require(path.join(root, 'peergos-calendar-view/assets/vendor/ical.min.js')).default;
    sandbox.DEFAULT_EVENT_COLOR = '#123456';
    sandbox.normalizeEventColor = (value) => value || '#123456';
    sandbox.expandMediaReleaseEvents = () => ({ events: [], truncated: false });
    sandbox.loadSharedMediaCatalog = async () => [];
    window.FullCalendar = { Calendar: class {
      constructor() { this.view = { activeStart: new Date('2026-01-01'), activeEnd: new Date('2026-02-01') }; }
      render() {} removeAllEvents() {} addEventSource() {}
    } };
  });
  await app.start();
  assert.deepEqual(app.requests.map(({ method, url }) => [method, url]), [['GET', `${API}/data/calendar.json`]]);
  const importButton = app.node('#import-drive').adjacent;
  assert.ok(importButton, 'launch exposes an explicit import action');
  await importButton.dispatch('click');
  await app.settle();
  assert.deepEqual(app.requests.map(({ method, url }) => [method, url]), [
    ['GET', `${API}/data/calendar.json`], ['GET', endpoint], ['PUT', `${API}/data/calendar.json`],
  ]);
  assert.equal(JSON.parse(app.requests[2].body).events.length, 1);
});

test('Media Center offers explicit playback of the selected file without saving progress', async () => {
  const dataCalls = [];
  const app = launch('peergos-mediacenter', '/alice/Vidéos/Film #1.mp4', () => {}, ({ window }) => {
    window.PeergosClient = {
      init: async () => ({ grants: [] }), listGrants: async () => [],
      chosenFileUrl: (file, page) => new URL('/' + file.slice(1).split('/').map(encodeURIComponent).join('/'), new URL(page).origin).href,
      readData: async (name) => { dataCalls.push(['read', name]); return {}; },
      writeData: async (name) => { dataCalls.push(['write', name]); },
    };
  });
  await app.start();
  assert.deepEqual(app.requests, []);
  assert.deepEqual(dataCalls, [], 'direct launch does not scan or load/save the private catalog');
  const play = app.node('#status-banner').children.find((child) => child.textContent === 'Lire ce fichier');
  assert.ok(play, 'launch offers an explicit playback action');
  assert.equal(app.audioActions.plays, 0);
  await play.dispatch('click');
  const player = app.node('#video-player');
  assert.equal(player.src, 'https://suite.example.test/alice/Vid%C3%A9os/Film%20%231.mp4');
  player.onloadedmetadata();
  player.onplay();
  player.currentTime = 20;
  player.ontimeupdate();
  player.onpause();
  await app.settle();
  assert.deepEqual(dataCalls, [], 'direct playback does not write progress without a grant');
});

test('Media Center directs folder contexts to its native folder picker without reading or writing them', async () => {
  const calls = [];
  const app = launch('peergos-mediacenter', '/alice/Vidéos/', () => {}, ({ window }) => {
    window.PeergosClient = {
      init: async () => ({ grants: [] }), listGrants: async () => [],
      readData: async (name) => { calls.push(name); return {}; },
    };
  });
  await app.start();
  assert.deepEqual(app.requests, []);
  assert.deepEqual(calls, []);
  assert.match(app.node('#status-banner').textContent, /Choisissez un dossier média/);
});
