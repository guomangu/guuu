const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { ReadableStream } = require('node:stream/web');

const repoRoot = path.resolve(__dirname, '..');
const appPath = process.env.GUUU_COMIC_APP_SOURCE
  || path.join(repoRoot, 'peergos-comic-reader/assets/js/app.js');
const resourceBudgetPath = process.env.GUUU_COMIC_RESOURCE_BUDGET_MODULE
  || path.join(repoRoot, 'peergos-comic-reader/assets/js/resource-budget.js');
const progressStorePath = process.env.GUUU_COMIC_PROGRESS_STORE_MODULE
  || path.join(repoRoot, 'peergos-comic-reader/assets/js/progress-store.js');
const appSource = fs.readFileSync(appPath, 'utf8');
const ImageLimits = require(path.join(repoRoot, 'peergos-comic-reader/assets/js/image-limits.js'));
const ProgressStore = require(progressStorePath);
const JSZip = require(path.join(repoRoot, 'peergos-comic-reader/assets/vendor/jszip.min.js'));
const ResourceBudget = require(resourceBudgetPath);

function png(width, height) {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  bytes[11] = 13;
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  bytes[16] = (width >>> 24) & 0xff;
  bytes[17] = (width >>> 16) & 0xff;
  bytes[18] = (width >>> 8) & 0xff;
  bytes[19] = width & 0xff;
  bytes[20] = (height >>> 24) & 0xff;
  bytes[21] = (height >>> 16) & 0xff;
  bytes[22] = (height >>> 8) & 0xff;
  bytes[23] = height & 0xff;
  return bytes;
}

function makeElement(tagName = 'div') {
  const listeners = new Map();
  const classes = new Set();
  return {
    tagName: String(tagName).toUpperCase(),
    textContent: '',
    value: '',
    disabled: false,
    dataset: {},
    children: [],
    listeners,
    classList: {
      add(...names) { names.forEach((name) => classes.add(name)); },
      remove(...names) { names.forEach((name) => classes.delete(name)); },
      toggle(name, force) {
        const enabled = force === undefined ? !classes.has(name) : Boolean(force);
        if (enabled) classes.add(name); else classes.delete(name);
        return enabled;
      },
    },
    addEventListener(type, callback) {
      const callbacks = listeners.get(type) || [];
      callbacks.push(callback);
      listeners.set(type, callbacks);
    },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = [...items]; },
    setAttribute() {},
    removeAttribute() {},
  };
}

function responseForArchive(bytes) {
  const stream = new ReadableStream({
    start(controller) { controller.enqueue(bytes); controller.close(); },
  }, { highWaterMark: 0 });
  return {
    ok: true,
    status: 200,
    headers: { get(name) { return String(name).toLowerCase() === 'content-length' ? String(bytes.byteLength) : null; } },
    body: stream,
    async arrayBuffer() { throw new Error('unbounded arrayBuffer path must not be used'); },
  };
}

function responseForJson(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const metrics = { reads: 0, cancelled: false };
  let sent = false;
  const stream = new ReadableStream({
    pull(controller) {
      if (sent) { controller.close(); return; }
      sent = true;
      metrics.reads += 1;
      controller.enqueue(bytes);
    },
    cancel() { metrics.cancelled = true; },
  }, { highWaterMark: 0 });
  return {
    ok: true,
    status: 200,
    headers: { get(name) { return String(name).toLowerCase() === 'content-length' ? String(bytes.byteLength) : null; } },
    body: stream,
    metrics,
    async json() { throw new Error('unbounded Response.json() must not be used'); },
  };
}

async function syntheticArchive(pageCount) {
  const archive = new JSZip();
  for (let index = 0; index < pageCount; index += 1) {
    archive.file(`pages/${String(index + 1).padStart(4, '0')}.png`, png(1, 1), { compression: 'STORE' });
  }
  return archive.generateAsync({ type: 'uint8array', compression: 'STORE' });
}

async function openSyntheticArchive({
  bytes,
  deviceMemory,
  hardwareConcurrency,
  inflateSize,
  search = '?path=%2Fsynthetic%2Fbook.cbz',
  pickerResponse = null,
  progressResponse = null,
} = {}) {
  const elements = new Map();
  const documentListeners = new Map();
  const document = {
    documentElement: { lang: '' },
    querySelector(selector) {
      if (!elements.has(selector)) elements.set(selector, makeElement());
      return elements.get(selector);
    },
    createElement(tagName) { return makeElement(tagName); },
    addEventListener(type, callback) {
      const callbacks = documentListeners.get(type) || [];
      callbacks.push(callback);
      documentListeners.set(type, callbacks);
    },
  };
  const fetchCalls = [];
  const counters = { zipLoads: 0, imageCollects: 0, bodyArrayBuffers: 0, objectUrls: 0, objectUrlRevokes: 0 };
  const liveObjectUrls = new Set();
  const navigatorLike = { language: 'fr' };
  if (deviceMemory !== undefined) navigatorLike.deviceMemory = deviceMemory;
  if (hardwareConcurrency !== undefined) navigatorLike.hardwareConcurrency = hardwareConcurrency;
  const zipApi = {
    async loadAsync(data, options) {
      counters.zipLoads += 1;
      const loaded = await JSZip.loadAsync(data, options);
      if (typeof inflateSize === 'function') inflateSize(loaded.files);
      return loaded;
    },
  };
  const fetch = async (url, options = {}) => {
    fetchCalls.push({ url: String(url), method: options.method || 'GET' });
    if (String(url).includes('comics-progress.json')) return progressResponse || responseForJson({ items: {} });
    if (String(url).includes('/file-picker/?extension=cbz%2Czip')) return pickerResponse || responseForJson([]);
    const response = responseForArchive(bytes);
    const originalArrayBuffer = response.arrayBuffer;
    response.arrayBuffer = async () => {
      counters.bodyArrayBuffers += 1;
      return originalArrayBuffer();
    };
    return response;
  };
  const imageLimits = {
    ...ImageLimits,
    async collectEntry(...args) {
      counters.imageCollects += 1;
      return ImageLimits.collectEntry(...args);
    },
  };
  const windowListeners = new Map();
  const window = {
    navigator: navigatorLike,
    ComicReaderResourceBudget: ResourceBudget,
    ComicReaderImageLimits: imageLimits,
    ComicReaderProgressStore: ProgressStore,
    JSZip: zipApi,
    fetch,
    addEventListener(type, callback) {
      const callbacks = windowListeners.get(type) || [];
      callbacks.push(callback);
      windowListeners.set(type, callbacks);
    },
  };
  const context = {
    window,
    navigator: navigatorLike,
    document,
    fetch,
    location: { search },
    URLSearchParams,
    AbortController,
    Uint8Array,
    ArrayBuffer,
    Error,
    TypeError,
    RangeError,
    Number,
    String,
    Math,
    Promise,
    Set,
    Map,
    URL: {
      createObjectURL() {
        counters.objectUrls += 1;
        const url = `blob:synthetic-${counters.objectUrls}`;
        liveObjectUrls.add(url);
        return url;
      },
      revokeObjectURL(url) {
        counters.objectUrlRevokes += 1;
        liveObjectUrls.delete(url);
      },
    },
    setTimeout,
    clearTimeout,
    console,
  };
  vm.runInNewContext(appSource, context, { filename: appPath });
  const ready = (documentListeners.get('DOMContentLoaded') || [])[0];
  assert.equal(typeof ready, 'function', 'application registers its one-time initializer');
  await ready();
  return {
    elements,
    fetchCalls,
    counters,
    liveObjectUrls,
    async click(selector) {
      for (const callback of document.querySelector(selector).listeners.get('click') || []) await callback();
    },
    async changeMode(mode) {
      const element = document.querySelector('#mode');
      element.value = mode;
      for (const callback of element.listeners.get('change') || []) await callback();
    },
  };
}

test('synthetic CBZ is parsed before the unknown-profile page ceiling rejects it, with no image extraction or unbounded read', async () => {
  const bytes = await syntheticArchive(ResourceBudget.PROFILE_LIMITS.unknown.maxPages + 1);
  const harness = await openSyntheticArchive({ bytes });
  const status = harness.elements.get('#status');

  assert.equal(harness.counters.zipLoads, 1, 'a real synthetic JSZip archive reaches the parser');
  assert.equal(harness.counters.imageCollects, 0, 'page-count rejection happens before any image decompression');
  assert.equal(harness.counters.objectUrls, 0, 'rejected archives cannot create page object URLs');
  assert.equal(harness.counters.bodyArrayBuffers, 0, 'the app uses the bounded response stream, never arrayBuffer');
  assert.match(status.textContent, /maximum 256 planches/i);
  assert.equal(status.dataset.kind, 'error');
  assert.deepEqual(harness.fetchCalls.map(({ method }) => method), ['GET', 'GET']);
});

test('synthetic JSZip directory estimates enforce the selected cumulative expansion and per-image caps before inflation', async () => {
  const profile = ResourceBudget.PROFILE_LIMITS.unknown;
  const bytes = await syntheticArchive(9);
  const eachPageBytes = profile.maxImageBytes;
  const harness = await openSyntheticArchive({
    bytes,
    inflateSize(files) {
      for (const entry of Object.values(files)) {
        if (entry.dir) continue;
        entry._data.uncompressedSize = eachPageBytes;
      }
    },
  });

  assert.equal(harness.counters.zipLoads, 1);
  assert.equal(harness.counters.imageCollects, 0, 'estimated cumulative expansion rejects before page decompression begins');
  assert.equal(harness.counters.objectUrls, 0);
  assert.equal(harness.counters.bodyArrayBuffers, 0);
  assert.match(harness.elements.get('#status').textContent, /limite décompressée estimée de 64 Mio/i,
    'nine allowed-size pages exceed the unknown profile cumulative budget');
});

test('synthetic JSZip directory rejects a page above the selected profile image ceiling before decompression', async () => {
  const profile = ResourceBudget.PROFILE_LIMITS.unknown;
  const bytes = await syntheticArchive(1);
  const harness = await openSyntheticArchive({
    bytes,
    inflateSize(files) {
      for (const entry of Object.values(files)) {
        if (!entry.dir) entry._data.uncompressedSize = profile.maxImageBytes + 1;
      }
    },
  });

  assert.equal(harness.counters.zipLoads, 1);
  assert.equal(harness.counters.imageCollects, 0);
  assert.equal(harness.counters.objectUrls, 0);
  assert.match(harness.elements.get('#status').textContent, /dépasse la limite de 8 Mio par image/i);
});

test('unknown-profile double-page mode falls back to one visible image and keeps the selector/status accessible', async () => {
  const bytes = await syntheticArchive(2);
  const harness = await openSyntheticArchive({ bytes, hardwareConcurrency: 8 });
  assert.equal(harness.counters.imageCollects, 1, 'opening in simple mode inflates only the current page');
  assert.equal(harness.liveObjectUrls.size, 1);

  await harness.changeMode('double');

  assert.equal(harness.elements.get('#mode').value, 'single', 'the unsupported profile is reflected in the visible selector');
  assert.match(harness.elements.get('#status').textContent, /profil|une page|simple|limite|ressource/i,
    'a live status explains why two-page mode was reduced');
  assert.equal(harness.elements.get('#reader-stage').children.filter((child) => child.tagName === 'IMG').length, 1,
    'only one image is retained in the reader stage');
  assert.equal(harness.liveObjectUrls.size, 1, 'switching modes does not retain a second decoded image');
  assert.equal(harness.counters.bodyArrayBuffers, 0);
});

test('Comic Reader opens only a validated CBZ selected by the bounded picker response', async () => {
  const bytes = await syntheticArchive(1);
  const harness = await openSyntheticArchive({
    bytes,
    search: '',
    pickerResponse: responseForJson(['/library/selected.cbz']),
  });

  await harness.click('#open-archive');

  assert.deepEqual(harness.fetchCalls.map(({ url }) => url), [
    '/peergos-api/v0/file-picker/?extension=cbz%2Czip',
    '/peergos-api/v0/data/comics-progress.json',
    '/peergos-api/v0/library/selected.cbz',
  ]);
  assert.match(harness.elements.get('#status').textContent, /Archive ouverte/);
  assert.equal(harness.counters.bodyArrayBuffers, 0, 'the selected archive still uses the bounded archive reader');
});

test('Comic Reader rejects an unsafe picker path before requesting any archive', async () => {
  const harness = await openSyntheticArchive({
    search: '',
    pickerResponse: responseForJson(['/library/../private.cbz']),
  });

  await harness.click('#open-archive');

  assert.deepEqual(harness.fetchCalls.map(({ url }) => url), ['/peergos-api/v0/file-picker/?extension=cbz%2Czip']);
  assert.equal(harness.elements.get('#status').dataset.kind, 'error');
  assert.match(harness.elements.get('#status').textContent, /chemin.*invalide/i);
});

test('Comic Reader cancels an oversized picker body before progression or archive requests', async () => {
  const oversizedPicker = responseForJson('x'.repeat(1024 * 1024));
  const harness = await openSyntheticArchive({
    search: '',
    pickerResponse: oversizedPicker,
  });

  await harness.click('#open-archive');

  assert.deepEqual(harness.fetchCalls.map(({ url }) => url), ['/peergos-api/v0/file-picker/?extension=cbz%2Czip']);
  assert.equal(oversizedPicker.metrics.reads, 0, 'the trustworthy declared size is rejected before the body is read');
  assert.equal(oversizedPicker.metrics.cancelled, true);
  assert.equal(harness.elements.get('#status').dataset.kind, 'error');
});

