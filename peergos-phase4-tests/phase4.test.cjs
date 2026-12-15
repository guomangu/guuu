const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { ReadableStream } = require('node:stream/web');

const repoRoot = path.resolve(__dirname, '..');
const podcasterAppSourcePath = process.env.GUUU_PODCASTER_APP_SOURCE
  || path.join(repoRoot, 'peergos-podcaster/assets/js/app.js');
const comicResourceBudgetPath = process.env.GUUU_COMIC_RESOURCE_BUDGET_MODULE
  || path.join(repoRoot, 'peergos-comic-reader/assets/js/resource-budget.js');
const ComicReaderResourceBudget = require(comicResourceBudgetPath);
const apps = [
  'peergos-pdf-studio', 'peergos-kanban', 'peergos-podcaster',
  'peergos-wiki', 'peergos-comic-reader', 'peergos-calendar-view',
  'peergos-clip-studio',
];

function read(relativePath) {
  return fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');
}

function comicReaderAppSource() {
  const sourcePath = process.env.GUUU_COMIC_APP_SOURCE || path.join(repoRoot, 'peergos-comic-reader/assets/js/app.js');
  return fs.readFileSync(sourcePath, 'utf8');
}

function kanbanAppSource() {
  const sourcePath = process.env.GUUU_KANBAN_APP_SOURCE || path.join(repoRoot, 'peergos-kanban/assets/js/app.js');
  return fs.readFileSync(sourcePath, 'utf8');
}

function kanbanIndexHtml() {
  const htmlPath = process.env.GUUU_KANBAN_INDEX_SOURCE || path.join(repoRoot, 'peergos-kanban/assets/index.html');
  return fs.readFileSync(htmlPath, 'utf8');
}

function manifestFor(appName) {
  return JSON.parse(read(`${appName}/peergos-app.json`));
}

function htmlTagById(html, tagName, id) {
  const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`<${tagName}\\b(?=[^>]*\\bid=["']${escapedId}["'])[^>]*>`, 'i').exec(html);
  return match ? match[0] : null;
}

function htmlAttribute(tag, name) {
  if (!tag) return null;
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`\\b${escapedName}=["']([^"']*)["']`, 'i').exec(tag);
  return match ? match[1] : null;
}

function labelTextFor(html, id) {
  const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`<label\\b(?=[^>]*\\bfor=["']${escapedId}["'])[^>]*>([\\s\\S]*?)<\\/label>`, 'i').exec(html);
  return match ? match[1].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() : null;
}

function cssRuleDeclarations(rules, selector) {
  const matches = rules.filter((rule) => rule.selector === selector);
  assert.equal(matches.length, 1, `expected exactly one CSS rule for ${selector}`);
  return Object.fromEntries(matches[0].body.split(';').flatMap((declaration) => {
    const separator = declaration.indexOf(':');
    if (separator < 0) return [];
    return [[declaration.slice(0, separator).trim(), declaration.slice(separator + 1).trim()]];
  }));
}

function wcagContrastRatio(foreground, background) {
  const luminance = (hex) => {
    assert.match(hex, /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i, `expected a three- or six-digit hex color, got ${hex}`);
    const digits = hex.length === 4 ? [...hex.slice(1)].map((channel) => channel.repeat(2)).join('') : hex.slice(1);
    const channels = digits.match(/.{2}/g).map((channel) => parseInt(channel, 16) / 255);
    const linear = channels.map((channel) => channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4);
    return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
  };
  const values = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

function buttonAccessibleName(html, id) {
  const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`<button\\b(?=[^>]*\\bid=["']${escapedId}["'])[^>]*>([\\s\\S]*?)<\\/button>`, 'i').exec(html);
  if (!match) return null;
  const tag = match[0].slice(0, match[0].indexOf('>') + 1);
  const ariaLabel = htmlAttribute(tag, 'aria-label');
  const visibleText = match[1].replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim();
  return { name: ariaLabel || visibleText, tag };
}

function calendarAppSource() {
  const agendaSourcePath = process.env.GUUU_CALENDAR_APP_SOURCE || path.join(repoRoot, 'peergos-calendar-view/assets/js/app.js');
  return fs.readFileSync(agendaSourcePath, 'utf8');
}

function calendarIndexHtml() {
  const htmlPath = process.env.GUUU_CALENDAR_INDEX_SOURCE || path.join(repoRoot, 'peergos-calendar-view/assets/index.html');
  return fs.readFileSync(htmlPath, 'utf8');
}

const globalAppRoutes = [
  { appKey: 'media-center', directory: 'peergos-mediacenter', href: '/', label: 'Media Center' },
  { appKey: 'pdf-studio', directory: 'peergos-pdf-studio', href: '/apps/pdf-studio/', label: 'PDF Studio' },
  { appKey: 'kanban', directory: 'peergos-kanban', href: '/apps/kanban/', label: 'Kanban' },
  { appKey: 'clip-studio', directory: 'peergos-clip-studio', href: '/apps/clip-studio/', label: 'Clip Studio' },
  { appKey: 'calendar-view', directory: 'peergos-calendar-view', href: '/apps/calendar-view/', label: 'Agenda' },
  { appKey: 'podcaster', directory: 'peergos-podcaster', href: '/apps/podcaster/', label: 'Podcaster' },
  { appKey: 'comic-reader', directory: 'peergos-comic-reader', href: '/apps/comic-reader/', label: 'Comics & Manga' },
  { appKey: 'wiki', directory: 'peergos-wiki', href: '/apps/wiki/', label: 'Wiki' },
];
const activeAppRoutes = globalAppRoutes.filter(route =>
  ['peergos-mediacenter', 'peergos-comic-reader'].includes(route.directory));

function htmlTagWithAttribute(html, tagName, attributeName) {
  const escapedTag = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escapedAttribute = attributeName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`<${escapedTag}\\b(?=[^>]*\\b${escapedAttribute}(?:\\s|=|>))[^>]*>`, 'i').exec(html);
  return match ? match[0] : null;
}

function globalNavHarness({ historyLength = 1, referrer = '', origin = 'https://preview.guuu.test' } = {}) {
  const actions = { back: 0, assigned: [], resizeListeners: 0, heightUpdates: [] };
  const buttonListeners = new Map();
  const menuListeners = new Map();
  const button = {
    addEventListener(type, callback) { buttonListeners.set(type, callback); },
  };
  const menu = {
    addEventListener(type, callback) { menuListeners.set(type, callback); },
    getBoundingClientRect() { return { height: 56 }; },
  };
  const nav = {
    querySelector(selector) {
      if (selector === '.global-app-menu') return menu;
      if (selector === '[data-global-back]') return button;
      return null;
    },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { height: 48 }; },
    getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; },
    setAttribute(name, value) { this.attributes.set(name, value); },
    removeAttribute(name) { this.attributes.delete(name); },
    attributes: new Map(),
  };
  const document = {
    referrer,
    documentElement: { style: { setProperty(name, value) { actions.heightUpdates.push([name, value]); } } },
    querySelector(selector) { return selector === '[data-global-nav]' ? nav : null; },
  };
  const window = {
    location: { origin, assign(href) { actions.assigned.push(href); } },
    history: { length: historyLength, back() { actions.back += 1; } },
    addEventListener(type) { if (type === 'resize') actions.resizeListeners += 1; },
    setTimeout() { return {}; },
    clearTimeout() {},
  };

  vm.runInNewContext(fs.readFileSync(path.join(repoRoot, 'peergos-mediacenter/assets/js/global-nav.js'), 'utf8'), {
    document,
    window,
    URL,
  });

  return {
    actions,
    buttonListeners,
    menuListeners,
    async clickBack() {
      const callback = buttonListeners.get('click');
      assert.equal(typeof callback, 'function', 'the native back button has a click handler');
      callback();
      for (let attempt = 0; attempt < 30 && nav.getAttribute('aria-busy') === 'true'; attempt += 1) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      assert.notEqual(nav.getAttribute('aria-busy'), 'true', 'the navigation guard has settled');
    },
  };
}

function kanbanNode(tagName, nodeType = 1, initialText = '') {
  const listeners = new Map();
  const attributes = new Map();
  const node = {
    nodeType,
    tagName: nodeType === 1 ? String(tagName).toUpperCase() : undefined,
    nodeName: nodeType === 1 ? String(tagName).toUpperCase() : (nodeType === 3 ? '#text' : '#document-fragment'),
    childNodes: [],
    children: [],
    parentNode: null,
    dataset: {},
    style: { setProperty() {} },
    className: '',
    value: '',
    selected: false,
    disabled: false,
    hidden: false,
    draggable: false,
    attributes,
    append(...items) {
      for (const item of items) {
        if (!item) continue;
        const nodes = item.nodeType === 11 ? [...item.childNodes] : [item];
        if (item.nodeType === 11) item.replaceChildren();
        for (const child of nodes) {
          child.parentNode = this;
          this.childNodes.push(child);
          if (child.nodeType === 1) this.children.push(child);
        }
      }
    },
    appendChild(item) { this.append(item); return item; },
    replaceChildren(...items) {
      for (const child of this.childNodes) child.parentNode = null;
      this.childNodes = [];
      this.children = [];
      this.append(...items);
      if (this.tagName === 'SELECT') {
        const selected = this.children.find((child) => child.selected);
        this.value = selected ? selected.value : (this.children[0]?.value || '');
      }
    },
    addEventListener(type, callback) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(callback);
    },
    dispatch(type, event = {}) {
      if (event.target === undefined) event.target = this;
      if (event.currentTarget === undefined) event.currentTarget = this;
      let result;
      for (const callback of listeners.get(type) || []) result = callback(event);
      return result;
    },
    setAttribute(name, value) { attributes.set(name, String(value)); },
    getAttribute(name) { return attributes.has(name) ? attributes.get(name) : null; },
    removeAttribute(name) { attributes.delete(name); },
    focus() {},
    showModal() { this.open = true; },
    close() { this.open = false; },
    contains(candidate) {
      return this === candidate || this.childNodes.some((child) => child.contains && child.contains(candidate));
    },
    closest(selector) {
      let current = this;
      while (current) {
        if (selector === '.column' && current.className === 'column') return current;
        current = current.parentNode;
      }
      return null;
    },
  };
  let text = String(initialText);
  Object.defineProperty(node, 'textContent', {
    get() { return text + node.childNodes.map((child) => child.textContent).join(''); },
    set(value) {
      text = String(value ?? '');
      for (const child of node.childNodes) child.parentNode = null;
      node.childNodes = [];
      node.children = [];
    },
  });
  Object.defineProperty(node, 'childElementCount', {
    get() { return node.children.length; },
  });
  node.classList = {
    add(...names) { node.className = [...new Set(`${node.className} ${names.join(' ')}`.trim().split(/\s+/))].join(' '); },
    remove(...names) { node.className = node.className.split(/\s+/).filter((name) => name && !names.includes(name)).join(' '); },
    contains(name) { return node.className.split(/\s+/).includes(name); },
  };
  node._listeners = listeners;
  return node;
}

function kanbanFragmentDocument() {
  const createdElements = [];
  return {
    createdElements,
    createDocumentFragment() { return kanbanNode('#document-fragment', 11); },
    createElement(tagName) {
      const element = kanbanNode(tagName);
      createdElements.push(element);
      return element;
    },
    createTextNode(value) { return kanbanNode('#text', 3, value); },
  };
}

function kanbanTreeNodes(root) {
  const nodes = [];
  const visit = (node) => {
    nodes.push(node);
    for (const child of node.childNodes || []) visit(child);
  };
  visit(root);
  return nodes;
}

function kanbanRendererHarness() {
  const document = kanbanFragmentDocument();
  const window = { PEERGOS_API_BASE: 'https://api.guuu.test/peergos-api/v0', crypto: null };
  const documentListeners = new Map();
  document.addEventListener = (type, callback) => documentListeners.set(type, callback);
  const fetchCalls = [];
  const source = kanbanAppSource();
  vm.runInNewContext(source, {
    window,
    document,
    location: { search: '' },
    URLSearchParams,
    URL,
    Date,
    Math,
    fetch: async (...args) => { fetchCalls.push(args); throw new Error('renderer must not make network requests'); },
    console,
  }, { filename: process.env.GUUU_KANBAN_APP_SOURCE || 'peergos-kanban/assets/js/app.js' });
  return { document, documentListeners, fetchCalls, window };
}

function kanbanAppHarness({
  search = '',
  fileStatus = 200,
  fileBoard = null,
  fileRaw,
  fileHeaders = {},
  privateStatus = 404,
  privateBoard = null,
  privateRaw,
  privateHeaders = {},
  chunkSize,
  omitBody = false,
  deviceMemory,
  onFetch = null,
  confirmResponses = [],
  promptValue = 'Renommée',
} = {}) {
  const elements = new Map();
  const documentListeners = new Map();
  const fetchCalls = [];
  const confirmMessages = [];
  const promptCalls = [];
  const document = kanbanFragmentDocument();
  const tagForSelector = {
    '#card-dialog': 'dialog',
    '#card-form': 'form',
    '#card-status': 'select',
    '#card-title': 'input',
    '#card-description': 'textarea',
    '#card-label': 'input',
    '#card-color': 'input',
    '#card-due': 'input',
    '#board': 'section',
  };
  document.querySelector = (selector) => {
    if (!elements.has(selector)) {
      const tagName = tagForSelector[selector] || (selector.startsWith('#') ? 'div' : 'span');
      const element = document.createElement(tagName);
      element.id = selector.startsWith('#') ? selector.slice(1) : selector;
      elements.set(selector, element);
    }
    return elements.get(selector);
  };
  document.addEventListener = (type, callback) => documentListeners.set(type, callback);
  const apiBase = 'https://api.guuu.test/peergos-api/v0';
  const response = (status, value, options = {}) => {
    const raw = options.raw === undefined ? (value === null ? '' : JSON.stringify(value)) : String(options.raw);
    const bytes = options.bytes === undefined ? new TextEncoder().encode(raw) : new Uint8Array(options.bytes);
    const size = Number.isSafeInteger(options.chunkSize) && options.chunkSize > 0
      ? options.chunkSize
      : Number.isSafeInteger(chunkSize) && chunkSize > 0 ? chunkSize : Math.max(1, bytes.byteLength || 1);
    const metrics = { jsonCalls: 0, textCalls: 0, readCalls: 0, cancelCalls: 0 };
    const headers = new Map(Object.entries({ ETag: '"fixture-v1"', ...options.headers }).map(([name, value]) => [name.toLowerCase(), String(value)]));
    let offset = 0;
    const body = omitBody || options.omitBody ? null : new ReadableStream({
      pull(controller) {
        metrics.readCalls += 1;
        if (offset >= bytes.byteLength) { controller.close(); return; }
        const end = Math.min(bytes.byteLength, offset + size);
        controller.enqueue(bytes.slice(offset, end));
        offset = end;
      },
      cancel() { metrics.cancelCalls += 1; },
    }, { highWaterMark: 0 });
    return {
      status,
      ok: status >= 200 && status < 300,
      headers: { get(name) { return headers.get(String(name).toLowerCase()) ?? null; } },
      body,
      metrics,
      async json() { metrics.jsonCalls += 1; return JSON.parse(raw); },
      async text() { metrics.textCalls += 1; return raw; },
    };
  };
  const fetch = async (url, options = {}) => {
    const request = { url: String(url), method: options.method || 'GET', body: options.body || null, headers: options.headers || {} };
    fetchCalls.push(request);
    if (typeof onFetch === 'function') {
      const overridden = await onFetch({ request, response });
      if (overridden !== undefined) return overridden;
    }
    if (request.method === 'GET' && request.url === `${apiBase}/data/boards.json`) {
      return response(privateStatus, privateBoard, { raw: privateRaw, headers: privateHeaders });
    }
    if (request.method === 'GET') return response(fileStatus, fileBoard, { raw: fileRaw, headers: fileHeaders });
    return response(200, {});
  };
  const confirm = (message) => {
    confirmMessages.push(String(message));
    return confirmResponses.length ? confirmResponses.shift() : false;
  };
  const prompt = (...args) => { promptCalls.push(args); return promptValue; };
  const window = { PEERGOS_API_BASE: apiBase, crypto: null, confirm, prompt };
  const navigator = { deviceMemory };
  vm.runInNewContext(kanbanAppSource(), {
    window,
    document,
    navigator,
    location: { search },
    URLSearchParams,
    URL,
    TextDecoder,
    TextEncoder,
    ReadableStream,
    Date,
    Math,
    fetch,
    confirm,
    prompt,
    console,
  }, { filename: process.env.GUUU_KANBAN_APP_SOURCE || 'peergos-kanban/assets/js/app.js' });

  async function initialize() {
    const onReady = documentListeners.get('DOMContentLoaded');
    assert.equal(typeof onReady, 'function', 'Kanban registers its real DOMContentLoaded initializer');
    onReady();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  }

  return { confirmMessages, document, documentListeners, elements, fetchCalls, initialize, promptCalls, window, response };
}

function kanbanBoardPayloadAtBytes(targetBytes, cardCount = 900) {
  assert.ok(Number.isSafeInteger(targetBytes) && targetBytes > 0);
  assert.ok(Number.isSafeInteger(cardCount) && cardCount > 0 && cardCount <= 1000);
  const cards = Array.from({ length: cardCount }, (_, index) => ({
    id: `cap-${index}`,
    title: `Carte ${index}`,
    description: 'x'.repeat(4000),
    label: '',
    color: '#7c9cff',
    due: '',
  }));
  const board = {
    schemaVersion: 1,
    title: 'Board bytes',
    columns: [
      { id: 'todo', name: 'À faire', cards: cards.slice(0, Math.min(500, cards.length)) },
      ...(cards.length > 500 ? [{ id: 'doing', name: 'En cours', cards: cards.slice(500) }] : []),
    ],
  };
  let bytes = new TextEncoder().encode(JSON.stringify(board)).byteLength;
  let remaining = targetBytes - bytes;
  assert.ok(remaining >= 0, 'base Kanban fixture must fit the byte target');
  const candidates = board.columns.flatMap((column) => column.cards);
  // Keep the first card below its field limit: save tests edit that card to
  // prove the UTF-8 payload guard runs before the outgoing PUT.
  for (const card of candidates.reverse()) {
    if (remaining === 0) break;
    const additional = Math.min(1000, remaining);
    card.description += 'x'.repeat(additional);
    remaining -= additional;
  }
  assert.equal(remaining, 0, 'board description limits must provide enough padding capacity');
  const raw = JSON.stringify(board);
  bytes = new TextEncoder().encode(raw).byteLength;
  assert.equal(bytes, targetBytes, 'Kanban fixture matches its exact UTF-8 byte budget');
  return { board, raw };
}

const calendarICAL = require(path.join(repoRoot, 'peergos-calendar-view/assets/vendor/ical.min.js')).default;
const calendarColorModule = require(path.join(repoRoot, 'peergos-calendar-view/assets/js/event-color.mjs'));

function calendarStreamResponse(body, {
  status = 200,
  headers = {},
  chunkSize = 64 * 1024,
  emptyChunksBeforeData = 0,
  missingBody = false,
} = {}) {
  const bytes = typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(body || []);
  const normalizedHeaders = new Map(Object.entries({ ETag: '"fixture-v1"', ...headers }).map(([name, value]) => [name.toLowerCase(), String(value)]));
  const metrics = { cancelCalls: 0, chunks: 0, jsonCalls: 0, textCalls: 0, bytes: 0 };
  let offset = 0;
  let emptyChunks = emptyChunksBeforeData;
  let cancelled = false;
  const response = {
    ok: status >= 200 && status < 300,
    status,
    headers: { get(name) { return normalizedHeaders.get(String(name).toLowerCase()) ?? null; } },
    body: missingBody ? null : {
      getReader() {
        return {
          async read() {
            if (cancelled) return { done: true };
            if (emptyChunks > 0) {
              emptyChunks -= 1;
              metrics.chunks += 1;
              return { done: false, value: new Uint8Array(0) };
            }
            if (offset >= bytes.length) return { done: true };
            const end = Math.min(bytes.length, offset + chunkSize);
            const value = new Uint8Array(bytes.subarray(offset, end));
            offset = end;
            metrics.chunks += 1;
            metrics.bytes += value.byteLength;
            return { done: false, value };
          },
          async cancel() {
            cancelled = true;
            metrics.cancelCalls += 1;
          },
        };
      },
    },
    async json() {
      metrics.jsonCalls += 1;
      return JSON.parse(new TextDecoder().decode(bytes));
    },
    async text() {
      metrics.textCalls += 1;
      return new TextDecoder().decode(bytes);
    },
  };
  return { response, metrics };
}

function calendarFile(body, options = {}) {
  const source = typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(body || []);
  const streamed = calendarStreamResponse(source, options);
  return {
    size: options.fileSize ?? source.byteLength,
    stream() { return streamed.response.body; },
    async text() {
      streamed.metrics.textCalls += 1;
      return source.toString('utf8');
    },
    metrics: streamed.metrics,
  };
}

function calendarStoredEvent(id, overrides = {}) {
  return {
    id,
    title: id,
    start: '2026-03-10T10:00:00.000Z',
    end: '2026-03-10T11:00:00.000Z',
    allDay: false,
    location: '',
    description: '',
    color: 'teal',
    rrule: '',
    icalStart: 'DTSTART:20260310T100000Z',
    icalEnd: 'DTEND:20260310T110000Z',
    icalDuration: '',
    recurrenceProperties: [],
    icalTimezones: [],
    ...overrides,
  };
}

function calendarMediaCatalogStub() {
  return {
    loadSharedMediaCatalog: async () => ({ events: [], accepted: 0, skipped: 0, truncated: false, folderLabel: '', cancelled: true }),
    expandMediaReleaseEvents: (events) => ({ events: Array.isArray(events) ? events : [], truncated: false }),
  };
}

function calendarRecurrenceApi(colorModule = calendarColorModule) {
  const source = calendarAppSource()
    .replace(/^import ICAL from ['"]\.\.\/vendor\/ical\.min\.js['"];[ \t]*\r?\n/, 'const ICAL = window.ICAL;\n')
    .replace(/^import \{ DEFAULT_EVENT_COLOR, normalizeEventColor \} from ['"]\.\/event-color\.mjs['"];[ \t]*\r?\n?/m,
      'const { DEFAULT_EVENT_COLOR, normalizeEventColor } = window.CalendarColor;\n')
    .replace(/^import \{ loadSharedMediaCatalog \} from ['"]\.\/media-catalog-client\.mjs['"];[ \t]*\r?\n?/m,
      'const { loadSharedMediaCatalog } = window.MediaCatalog;\n')
    .replace(/^import \{ expandMediaReleaseEvents \} from ['"]\.\/media-catalog\.mjs['"];[ \t]*\r?\n?/m,
      'const { expandMediaReleaseEvents } = window.MediaCatalog;\n');
  const window = { ICAL: calendarICAL, CalendarColor: colorModule, MediaCatalog: calendarMediaCatalogStub() };
  const document = {
    getElementById() { return null; },
    addEventListener() {},
  };
  vm.runInNewContext(source, { window, document, Date, URLSearchParams, crypto: { randomUUID: () => 'generated-id' }, setTimeout });
  assert.ok(window.CalendarRecurrence, 'Agenda exposes its recurrence API for deterministic tests');
  return window.CalendarRecurrence;
}

function calendarFixture({ uid, start, end, rrule, rdate, exdate, tzid, color, allDay = false }) {
  const dateProp = (name, value) => allDay ? `${name};VALUE=DATE:${value}` : `${name}${tzid ? `;TZID=${tzid}` : ''}:${value}`;
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0',
    ...(tzid ? [
      'BEGIN:VTIMEZONE', `TZID:${tzid}`,
      'BEGIN:DAYLIGHT', 'TZOFFSETFROM:-0500', 'TZOFFSETTO:-0400', 'TZNAME:EDT', 'DTSTART:19700308T020000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU', 'END:DAYLIGHT',
      'BEGIN:STANDARD', 'TZOFFSETFROM:-0400', 'TZOFFSETTO:-0500', 'TZNAME:EST', 'DTSTART:19701101T020000', 'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU', 'END:STANDARD',
      'END:VTIMEZONE',
    ] : []),
    'BEGIN:VEVENT', `UID:${uid}`, dateProp('DTSTART', start), dateProp('DTEND', end),
    ...(color ? [`COLOR:${color}`] : []),
    ...(rrule ? [`RRULE:${rrule}`] : []),
    ...(rdate ? [dateProp('RDATE', rdate)] : []),
    ...(exdate ? [dateProp('EXDATE', exdate)] : []),
    'SUMMARY:Recurrence fixture', 'END:VEVENT', 'END:VCALENDAR', ''
  ].join('\r\n');
}

function calendarICSWithPadding(targetBytes) {
  const base = calendarFixture({
    uid: 'boundary-event', start: '20260310T100000Z', end: '20260310T110000Z',
  });
  const ending = 'END:VCALENDAR\r\n';
  const prefix = base.slice(0, -ending.length);
  const suffix = '\r\nEND:VCALENDAR\r\n';
  const property = 'X-PADDING:';
  const paddingBytes = targetBytes - Buffer.byteLength(prefix + property + suffix, 'utf8');
  assert.ok(paddingBytes >= 0, 'target ICS budget can contain the event fixture');
  const result = `${prefix}${property}${'x'.repeat(paddingBytes)}${suffix}`;
  assert.equal(Buffer.byteLength(result, 'utf8'), targetBytes, 'ICS fixture matches exact UTF-8 byte budget');
  return result;
}

function calendarICSWithEvents(count, description = '') {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0'];
  for (let index = 0; index < count; index += 1) {
    lines.push(
      'BEGIN:VEVENT', `UID:count-${index}`, 'DTSTART:20260310T100000Z', 'DTEND:20260310T110000Z',
      `SUMMARY:Event ${index}`,
    );
    if (description) lines.push(`DESCRIPTION:${description}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR', '');
  return lines.join('\r\n');
}

function calendarJSONAtByteLength(targetBytes) {
  const prefix = '{"events":[],"timezones":[],"padding":"';
  const suffix = '"}';
  const paddingBytes = targetBytes - Buffer.byteLength(prefix + suffix, 'utf8');
  assert.ok(paddingBytes >= 0, 'target JSON budget can contain the empty store fixture');
  const result = `${prefix}${'x'.repeat(paddingBytes)}${suffix}`;
  assert.equal(Buffer.byteLength(result, 'utf8'), targetBytes, 'JSON fixture matches exact UTF-8 byte budget');
  return result;
}

function calendarJSONWithEvents(events) {
  return JSON.stringify({ events, timezones: [] });
}

function calendarVisibleEvents(harness) {
  return harness.calendars.flatMap((calendar) => calendar.eventSources.flat());
}

function calendarEditorHarness({
  stored = { events: [], timezones: [] },
  stateBody,
  stateHeaders = {},
  stateStatus = 200,
  stateChunkSize = 64 * 1024,
  stateEmptyChunksBeforeData = 0,
  stateMissingBody = false,
  dataPutStatus = 200,
  deviceMemory = 16,
  pickerBody = '[]',
  pickerHeaders = {},
  pickerStatus = 200,
  pickerChunkSize = 64 * 1024,
  fileBody = '',
  fileHeaders = {},
  fileChunkSize = 64 * 1024,
} = {}) {
  const ids = [
    'event-dialog', 'status', 'dialog-title', 'event-id', 'event-title', 'event-all-day',
    'event-start', 'event-end', 'event-location', 'event-description', 'event-color',
    'event-recurrence', 'delete-event', 'event-form', 'new-event', 'cancel-event',
    'close-dialog', 'export-ics', 'load-media-catalog', 'import-drive', 'import-file', 'calendar',
  ];
  const elements = new Map(ids.map((id) => {
    const element = {
      id,
      value: '',
      type: '',
      checked: false,
      hidden: false,
      textContent: '',
      dataset: {},
      files: [],
      options: [],
      listeners: new Map(),
      addEventListener(type, callback) { this.listeners.set(type, callback); },
      dispatch(type, extra = {}) {
        const callback = this.listeners.get(type);
        if (!callback) return undefined;
        return callback({
          target: this,
          preventDefault() {},
          ...extra,
        });
      },
      querySelector(selector) {
        if (selector === 'option[data-preserve-recurrence]') {
          return this.options.find((option) => option.dataset?.preserveRecurrence) || null;
        }
        return null;
      },
      append(option) { this.options.push(option); },
      focus() {},
    };
    return [id, element];
  }));
  const dialog = elements.get('event-dialog');
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  const listeners = new Map();
  const document = {
    body: { dataset: {} },
    getElementById(id) { return elements.get(id) || null; },
    createElement() {
      return { value: '', textContent: '', dataset: {}, remove() {} };
    },
    addEventListener(type, callback) { listeners.set(type, callback); },
  };
  const calendars = [];
  class CalendarStub {
    constructor(_host, options) {
      this.options = options;
      this.view = { activeStart: new Date('2026-01-01T00:00:00Z'), activeEnd: new Date('2027-01-01T00:00:00Z') };
      this.eventSources = [];
      calendars.push(this);
    }
    render() {}
    removeAllEvents() { this.eventSources = []; }
    addEventSource(events) { this.eventSources.push(events); }
  }
  const requests = [];
  const responseMetrics = [];
  let data = JSON.parse(JSON.stringify(stored));
  let hasWritten = false;
  let exportedICS = '';
  const dataUrl = '/peergos-api/v0/data/calendar.json';
  const saveUrl = '/peergos-api/v0/save/calendar.ics';
  async function fetch(url, options = {}) {
    const request = { url: String(url), method: options.method || 'GET', body: options.body, headers: options.headers || {} };
    requests.push(request);
    if (request.url === dataUrl && request.method === 'GET') {
      const state = calendarStreamResponse(stateBody === undefined || hasWritten ? JSON.stringify(data) : stateBody, {
        status: stateStatus,
        headers: stateHeaders,
        chunkSize: stateChunkSize,
        emptyChunksBeforeData: stateEmptyChunksBeforeData,
        missingBody: stateMissingBody,
      });
      responseMetrics.push(state.metrics);
      return state.response;
    }
    if (request.url === dataUrl && request.method === 'PUT') {
      if (dataPutStatus >= 200 && dataPutStatus < 300) { data = JSON.parse(request.body); hasWritten = true; }
      return { ok: dataPutStatus >= 200 && dataPutStatus < 300, status: dataPutStatus, json: async () => ({}) };
    }
    if (request.url === saveUrl && request.method === 'PUT') {
      exportedICS = String(request.body || '');
      return { ok: true, status: 200, json: async () => ({}) };
    }
    if (request.url.includes('/file-picker/?extension=ics') && request.method === 'GET') {
      const picker = calendarStreamResponse(pickerBody, { status: pickerStatus, headers: pickerHeaders, chunkSize: pickerChunkSize });
      responseMetrics.push(picker.metrics);
      return picker.response;
    }
    if (request.method === 'GET') {
      const file = calendarStreamResponse(fileBody, { headers: fileHeaders, chunkSize: fileChunkSize });
      responseMetrics.push(file.metrics);
      return file.response;
    }
    return { ok: false, status: 404, json: async () => ({}) };
  }
  const window = {
    ICAL: calendarICAL,
    CalendarColor: calendarColorModule,
    MediaCatalog: calendarMediaCatalogStub(),
    FullCalendar: { Calendar: CalendarStub },
    PEERGOS_API_BASE: '/peergos-api/v0',
    location: { search: '' },
  };
  const source = calendarAppSource()
    .replace(/^import ICAL from ['"]\.\.\/vendor\/ical\.min\.js['"];[ \t]*\r?\n/, 'const ICAL = window.ICAL;\n')
    .replace(/^import \{ DEFAULT_EVENT_COLOR, normalizeEventColor \} from ['"]\.\/event-color\.mjs['"];[ \t]*\r?\n?/m,
      'const { DEFAULT_EVENT_COLOR, normalizeEventColor } = window.CalendarColor;\n')
    .replace(/^import \{ loadSharedMediaCatalog \} from ['"]\.\/media-catalog-client\.mjs['"];[ \t]*\r?\n?/m,
      'const { loadSharedMediaCatalog } = window.MediaCatalog;\n')
    .replace(/^import \{ expandMediaReleaseEvents \} from ['"]\.\/media-catalog\.mjs['"];[ \t]*\r?\n?/m,
      'const { expandMediaReleaseEvents } = window.MediaCatalog;\n');
  vm.runInNewContext(source, {
    window,
    document,
    Date,
    URLSearchParams,
    crypto,
    fetch,
    navigator: { language: 'fr', deviceMemory },
    TextDecoder,
    TextEncoder,
    setTimeout,
    console,
  }, { filename: process.env.GUUU_CALENDAR_APP_SOURCE || 'peergos-calendar-view/assets/js/app.js' });

  async function initialize() {
    const onReady = listeners.get('DOMContentLoaded');
    assert.equal(typeof onReady, 'function', 'Agenda registers its DOMContentLoaded initializer');
    onReady();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  }
  async function settleWrites() {
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  }
  async function waitForCalendarEvents(count, timeoutMs = 5000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (calendars[0]?.eventSources.flat().length === count) return;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    throw new Error(`Timed out waiting for ${count} calendar events; status: ${elements.get('status').textContent}`);
  }
  return {
    calendars,
    data: () => data,
    dialog,
    elements,
    exportedICS: () => exportedICS,
    initialize,
    requests,
    responseMetrics,
    settleWrites,
    status: () => elements.get('status').textContent,
    waitForCalendarEvents,
  };
}

function clipStudioHarness({
  ffmpegExitCode = 0,
  ffmpegNeverResolves = false,
  saveStatus = 200,
  apiBase = 'https://api.guuu.fr/peergos-api/v0',
  mediaLimits = {},
  resultBytes = [0x4d, 0x34, 0x41],
  pickerResponses = [],
  peergosFileResponse,
} = {}) {
  const appRoot = path.join(repoRoot, 'peergos-clip-studio');
  const clipAppPath = process.env.GUUU_CLIP_STUDIO_APP_SOURCE || path.join(appRoot, 'assets/js/app.js');
  const source = fs.readFileSync(clipAppPath, 'utf8');
  const ids = ['status', 'drive-picker', 'local-file', 'source-name', 'start-time', 'end-time',
    'operation', 'output-name', 'progress-bar', 'progress-text', 'process', 'clip-resource-limits'];
  const elements = new Map(ids.map((id) => [id, {
    id,
    value: '',
    textContent: '',
    disabled: id === 'process',
    dataset: {},
    style: {},
    files: [],
    listeners: new Map(),
    addEventListener(type, callback) { this.listeners.set(type, callback); },
    dispatch(type, event = {}) {
      const callback = this.listeners.get(type);
      return callback ? callback({ target: this, ...event }) : undefined;
    },
  }]));
  elements.get('operation').value = 'cut-mp4';
  elements.get('output-name').value = 'extrait.mp4';
  elements.get('start-time').value = '0';
  elements.get('end-time').value = '';

  const ffmpegInstances = [];
  const timers = new Map();
  let nextTimerId = 1;
  let resolveExecStarted;
  const execStarted = new Promise((resolve) => { resolveExecStarted = resolve; });
  const setTimeoutMock = (callback, delay) => {
    const id = nextTimerId++;
    timers.set(id, { callback, delay, cleared: false });
    return id;
  };
  const clearTimeoutMock = (id) => {
    const timer = timers.get(id);
    if (timer) timer.cleared = true;
  };
  class FFmpegStub {
    constructor() {
      this.execCalls = [];
      this.execTimeouts = [];
      this.writes = [];
      this.reads = [];
      this.loadCalls = 0;
      this.deletedFiles = [];
      this.listeners = new Map();
      this.terminated = false;
      this.terminationCount = 0;
      ffmpegInstances.push(this);
    }
    on(name, callback) { this.listeners.set(name, callback); }
    async load() { this.loadCalls += 1; }
    async writeFile(name, bytes) { this.writes.push({ name, bytes: Array.from(bytes) }); }
    exec(args, timeout) {
      this.execCalls.push([...args]);
      this.execTimeouts.push(timeout);
      resolveExecStarted();
      if (ffmpegNeverResolves) return new Promise(() => {});
      return Promise.resolve(ffmpegExitCode);
    }
    async readFile(name) { this.reads.push(name); return Uint8Array.from(resultBytes); }
    async deleteFile(name) { this.deletedFiles.push(name); }
    terminate() { this.terminated = true; this.terminationCount += 1; }
  }

  const requests = [];
  const pickerResponseQueue = [...pickerResponses];
  const fetch = async (url, options = {}) => {
    const request = { url: String(url), options };
    requests.push(request);
    if (String(url).includes('/file-picker/?extension=mp4,mkv,avi,mov,webm')) {
      return pickerResponseQueue.shift() || clipJsonResponse([]);
    }
    if ((options.method || 'GET') === 'GET') {
      return peergosFileResponse || clipRawResponse(Uint8Array.of(1, 2, 3), {
        'Content-Length': '3', 'Content-Type': 'video/mp4',
      });
    }
    return { ok: saveStatus >= 200 && saveStatus < 300, status: saveStatus };
  };
  let ready;
  const document = {
    baseURI: 'https://guuu.fr/apps/clip-studio/',
    body: { dataset: {} },
    getElementById(id) { return elements.get(id); },
    addEventListener(type, callback) { if (type === 'DOMContentLoaded') ready = callback; },
  };
  const lockManager = {
    request(_name, _options, callback) { return Promise.resolve(callback({ name: 'synthetic-lock' })); },
  };
  const window = {
    location: { search: '' },
    navigator: { locks: lockManager },
    PEERGOS_API_BASE: apiBase,
    PEERGOS_MEDIA_LIMITS: mediaLimits,
    FFmpegWASM: { FFmpeg: FFmpegStub },
  };
  vm.runInNewContext(source, {
    window, document, URL, URLSearchParams, Uint8Array, Blob, Math, Number, String,
    Promise, Error, TypeError, RangeError, TextDecoder, TextEncoder, File, ReadableStream,
    encodeURIComponent, decodeURIComponent, fetch, setTimeout: setTimeoutMock, clearTimeout: clearTimeoutMock,
  }, { filename: clipAppPath });
  ready();

  return {
    elements,
    ffmpegInstances,
    requests,
    timers,
    execStarted,
    async invokeProcessHandlerDirectly() {
      const process = elements.get('process');
      const handler = process.listeners.get('click');
      assert.equal(typeof handler, 'function', 'process handler is registered');
      return handler({ target: process });
    },
    wasmLoadCalls: () => ffmpegInstances.reduce((total, ffmpeg) => total + ffmpeg.loadCalls, 0),
    async selectSyntheticSource(name = 'synthetic-short.mp4', size = 1024) {
      const input = elements.get('local-file');
      const file = {
        name,
        size,
        arrayBufferCalls: 0,
        async arrayBuffer() {
          this.arrayBufferCalls += 1;
          return Uint8Array.from([0, 1, 2, 3]).buffer;
        },
      };
      input.files = [file];
      await input.dispatch('change');
      return file;
    },
  };
}

const CLIP_PICKER_CAP_BYTES = 64 * 1024;

function clipRawResponse(rawBytes, headers = {}, { chunkSize = 4096, emptyChunks = 0, missingBody = false } = {}) {
  const bytes = Buffer.from(rawBytes);
  const values = new Map(Object.entries(headers).map(([name, value]) => [String(name).toLowerCase(), String(value)]));
  const metrics = { pulls: 0, chunks: 0, bytes: 0, cancelCalls: 0, getReaderCalls: 0, jsonCalls: 0 };
  let offset = 0;
  let emptyChunksRemaining = emptyChunks;
  const body = missingBody ? null : new ReadableStream({
    pull(controller) {
      metrics.pulls += 1;
      if (emptyChunksRemaining > 0) {
        emptyChunksRemaining -= 1;
        metrics.chunks += 1;
        controller.enqueue(new Uint8Array(0));
        return;
      }
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      const end = Math.min(bytes.byteLength, offset + chunkSize);
      const chunk = bytes.subarray(offset, end);
      offset = end;
      metrics.chunks += 1;
      metrics.bytes += chunk.byteLength;
      controller.enqueue(Uint8Array.from(chunk));
    },
    cancel() { metrics.cancelCalls += 1; },
  }, { highWaterMark: 0 });
  if (body && typeof body.getReader === 'function') {
    const originalGetReader = body.getReader.bind(body);
    body.getReader = (...args) => {
      metrics.getReaderCalls += 1;
      return originalGetReader(...args);
    };
  }
  return {
    ok: true,
    status: 200,
    headers: { get(name) { return values.get(String(name).toLowerCase()) ?? null; } },
    body,
    metrics,
    async json() {
      metrics.jsonCalls += 1;
      return JSON.parse(bytes.toString('utf8'));
    },
  };
}

function clipJsonResponse(value, options = {}) {
  const bytes = Buffer.from(typeof value === 'string' ? value : JSON.stringify(value), 'utf8');
  const headers = { ...(options.headers || {}) };
  if (options.contentLength === 'actual') headers['Content-Length'] = String(bytes.byteLength);
  else if (options.contentLength !== null && options.contentLength !== undefined) headers['Content-Length'] = String(options.contentLength);
  return clipRawResponse(bytes, headers, options);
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

  assert.deepEqual([...manifestFor('peergos-pdf-studio').permissions].sort(), ['READ_CHOSEN_FOLDER']);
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
    const generatedPublicAsset = appName === 'peergos-clip-studio'
      ? 'js/media-limits.generated.js'
      : null;
    if (generatedPublicAsset) {
      assert.equal(
        references.filter((reference) => reference === generatedPublicAsset).length,
        1,
        `${appName}: HTML must reference the expected generated public media config exactly once`,
      );
    }
    for (const reference of references) {
      assert.doesNotMatch(reference, /^(?:https?:)?\/\//i, `${appName}: external reference ${reference}`);
      // This allowlisted file is generated from .env at packaging time and ignored by Git.
      if (reference === generatedPublicAsset) continue;
      if (reference.startsWith('/')) {
        assert.ok(globalAppRoutes.some((route) => route.href === reference),
          `${appName}: unknown same-origin route ${reference}`);
        continue;
      }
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
  const extracted = await pdfLib.PDFDocument.create();
  const selectedPage = await extracted.copyPages(source, [1]);
  selectedPage.forEach((page) => extracted.addPage(page));
  assert.equal(extracted.getPageCount(), 1, 'a page range can be copied into an extract document');

  const merged = await pdfLib.PDFDocument.create();
  const copied = await merged.copyPages(source, [0, 1]);
  copied.forEach((page) => merged.addPage(page));
  assert.equal(merged.getPageCount(), 2);
  merged.removePage(0);
  merged.getPage(0).setRotation(pdfLib.degrees(90));
  const font = await merged.embedFont(pdfLib.StandardFonts.Helvetica);
  merged.getPage(0).drawText('Synthetic text signature', {
    x: 24, y: 24, size: 12, font, color: pdfLib.rgb(0.1, 0.1, 0.1),
  });
  const saved = await merged.save();
  const reloaded = await pdfLib.PDFDocument.load(saved);
  assert.equal(reloaded.getPageCount(), 1);
  assert.equal(reloaded.getPage(0).getRotation().angle, 90);
});

test('PDF Studio minimal read permission, controls, text signature and PDF operations are accessible and wired', () => {
  const manifest = manifestFor('peergos-pdf-studio');
  assert.deepEqual([...manifest.permissions].sort(), ['READ_CHOSEN_FOLDER']);

  const html = read('peergos-pdf-studio/assets/index.html');
  const namedButtons = {
    'add-pdf': 'Ajouter un PDF',
    merge: 'Fusionner les PDF',
    'save-active': 'Exporter le PDF actif',
    extract: 'Extraire la plage',
    'delete-page': 'Supprimer la page de',
    'rotate-page': 'Appliquer à la page',
    'clear-signature': 'Effacer',
    'apply-signature': 'Insérer la signature',
    'apply-text-signature': 'Insérer la signature textuelle',
  };
  for (const [id, expectedName] of Object.entries(namedButtons)) {
    const control = buttonAccessibleName(html, id);
    assert.ok(control, `missing button #${id}`);
    assert.equal(htmlAttribute(control.tag, 'type'), 'button', `${id} is a button`);
    assert.ok(control.name.includes(expectedName), `${id} has accessible name '${control.name}'`);
  }

  for (const [id, expectedLabel] of Object.entries({
    'output-name': 'Nom du fichier exporté',
    'from-page': 'De la page',
    'to-page': 'À la page',
    'rotation-angle': 'Rotation',
    'signature-page': 'Page',
    'signature-text': 'Signature textuelle',
  })) {
    const tagName = id === 'rotation-angle' ? 'select' : 'input';
    assert.ok(htmlTagById(html, tagName, id), `missing #${id}`);
    assert.ok(labelTextFor(html, id)?.includes(expectedLabel), `#${id} must have associated label '${expectedLabel}'`);
  }

  const signatureText = htmlTagById(html, 'input', 'signature-text');
  assert.equal(htmlAttribute(signatureText, 'maxlength'), '120', 'text signature input is bounded');
  const describedBy = (htmlAttribute(signatureText, 'aria-describedby') || '').split(/\s+/).filter(Boolean);
  assert.ok(describedBy.includes('signature-text-error'), 'text input references its live validation message');
  for (const descriptionId of describedBy) {
    assert.ok(htmlTagById(html, '[a-z][a-z0-9-]*', descriptionId) || new RegExp(`\\bid=["']${descriptionId}["']`, 'i').test(html),
      `aria-describedby target #${descriptionId} exists`);
  }
  assert.ok(/id=["']signature-text-error["'][^>]*(?:role=["']alert["']|aria-live=)/i.test(html),
    'text signature validation remains announced to assistive technology');
  const canvas = htmlTagById(html, 'canvas', 'signature');
  assert.equal(htmlAttribute(canvas, 'aria-label'), 'Zone de signature manuscrite');

  const source = read('peergos-pdf-studio/assets/js/app.js');
  assert.match(source, /\$\{API_BASE\}\/save\//, 'PDF outputs use the explicit Peergos save dialog');
  assert.ok(!manifest.permissions.includes('EDIT_CHOSEN_FILE'), 'PDF Studio does not request direct source-file editing');
  for (const operation of [
    /async function mergePdfs\(/,
    /copyPages\(/,
    /pdf\.removePage\(/,
    /page\.setRotation\(/,
    /pdf\.embedPng\(/,
    /page\.drawImage\(/,
    /function insertTextSignature\(pdf,\s*pageNumber,\s*text\)/,
    /pdf\.embedFont\(PDFLib\.StandardFonts\.Helvetica\)/,
    /page\.drawText\(text,/,
  ]) assert.match(source, operation);
  assert.match(source, /editActive\('extract'\)/);
  assert.match(source, /editActive\('delete'\)/);
  assert.match(source, /editActive\('rotate'\)/);
  assert.match(source, /editActive\('sign'\)/);
  assert.match(source, /editActive\('sign-text'\)/);
  assert.match(source, /clear-signature[\s\S]*?clearRect/);
  assert.match(source, /select\.textContent = file\.name/);
  assert.match(source, /select\.title = 'Définir comme PDF actif'/);
  assert.match(source, /remove\.setAttribute\('aria-label', `Retirer \$\{file\.name\}`\)/);
});

test('Peergos integrations use the documented picker, selected-path, app-data, and save routes', () => {
  const pdf = read('peergos-pdf-studio/assets/js/app.js');
  assert.match(pdf, /\$\{API_BASE\}\/file-picker\/\?extension=pdf/);
  assert.match(pdf, /\$\{API_BASE\}\/\$\{safePath\}/);
  assert.match(pdf, /\$\{API_BASE\}\/save\//);
  assert.match(pdf, /200 \* 1024 \* 1024/, 'PDF memory limit is surfaced in code');

  const kanban = kanbanAppSource();
  assert.match(kanban, /\$\{API_BASE\}\/data\/boards\.json/);
  assert.match(kanban, /\$\{API_BASE\}\/save\//);
  assert.match(kanban, /API_BASE \+ '\/' \+ segments/);
  assert.match(kanban, /part==='\.\.'|part === '\.\.'/);
});

test('all eight app clients normalize the injected API base and preserve same-origin fallback routes', () => {
  const clients = {
    'peergos-mediacenter': ['assets/js/peergos-client.js', 'API_ROOT', 'API_ROOT + "/grants/"'],
    'peergos-pdf-studio': ['assets/js/app.js', 'API_BASE', '${API_BASE}/file-picker/?extension=pdf'],
    'peergos-kanban': ['assets/js/app.js', 'API_BASE', '${API_BASE}/data/boards.json'],
    'peergos-clip-studio': ['assets/js/app.js', 'API_BASE', '${API_BASE}/file-picker/?extension=mp4,mkv,avi,mov,webm'],
    'peergos-calendar-view': ['assets/js/app.js', 'API_BASE', '${API_BASE}/data/calendar.json'],
    'peergos-podcaster': ['assets/js/app.js', 'API', '${API}/data/audiobooks-state.json'],
    'peergos-comic-reader': ['assets/js/app.js', 'API', '${API}/data/comics-progress.json'],
    'peergos-wiki': ['assets/js/app.js', 'API', '${API}/grants/'],
  };

  for (const [app, [relativePath, apiVariable, route]] of Object.entries(clients)) {
    const source = read(`${app}/${relativePath}`);
    assert.match(source, /PEERGOS_API_BASE/, `${app} reads the injected setting`);
    assert.match(source, /\.trim\(\)/, `${app} trims the configured base`);
    assert.match(source, /configuredApiBase\.replace\(\/\\\/\+\$\//, `${app} removes trailing slashes`);
    assert.match(source, /\|\|\s*['"]\/peergos-api\/v0['"]/, `${app} keeps the same-origin fallback`);
    assert.ok(source.includes(apiVariable), `${app} declares its API base variable`);
    assert.ok(source.includes(route), `${app} constructs a documented route from the API base`);
  }
});

test('Kanban new-file placeholder is empty and the app validates persisted board shapes', () => {
  assert.equal(fs.statSync(path.join(repoRoot, 'peergos-kanban/assets/board.kanban')).size, 0);
  const source = kanbanAppSource();
  assert.match(source, /function validateBoard\(value\)/);
  assert.match(source, /const MAX_COLUMNS = 30;/);
  assert.match(source, /columns\.length > MAX_COLUMNS/);
  assert.doesNotMatch(source, /cards\.slice\(0,\s*500\)/, 'invalid imports are rejected, never silently truncated');
});

test('Kanban accepts an exact unknown-profile byte limit through a strict UTF-8 response stream', async () => {
  const maxBytes = 4 * 1024 * 1024;
  const fixture = kanbanBoardPayloadAtBytes(maxBytes);
  let metrics;
  const harness = kanbanAppHarness({
    search: '?path=%2Fshare%2Fexact.kanban',
    onFetch({ request, response }) {
      if (request.method !== 'GET') return undefined;
      const result = response(200, null, {
        raw: fixture.raw,
        headers: { 'content-length': String(maxBytes) },
        chunkSize: 64 * 1024,
      });
      metrics = result.metrics;
      return result;
    },
  });
  await harness.initialize();

  assert.equal(harness.elements.get('#mode').textContent, 'Fichier .kanban choisi');
  assert.equal(harness.elements.get('#board-title').textContent, 'Board bytes');
  assert.equal(kanbanTreeNodes(harness.elements.get('#board')).filter((node) => node.tagName === 'ARTICLE').length, 900);
  assert.deepEqual(harness.fetchCalls.map((request) => request.method), ['GET'], 'opening a shared file does not autosave it');
  assert.equal(metrics.jsonCalls, 0, 'response.json() is never used for the bounded body');
  assert.equal(metrics.textCalls, 0, 'response.text() is never used for the bounded body');
  assert.ok(metrics.readCalls > 0, 'the exact-size body is consumed incrementally');
});

test('Kanban cancels over-limit file streams even without or with an understated Content-Length', async (t) => {
  const maxBytes = 4 * 1024 * 1024;
  const fixture = kanbanBoardPayloadAtBytes(maxBytes + 1);
  for (const scenario of [
    { name: 'missing Content-Length', headers: {} },
    { name: 'understated Content-Length', headers: { 'content-length': '1' } },
  ]) {
    await t.test(scenario.name, async () => {
      let metrics;
      const harness = kanbanAppHarness({
        search: '?path=%2Fshare%2Ftoo-large.kanban',
        onFetch({ request, response }) {
          if (request.method !== 'GET') return undefined;
          const result = response(200, null, {
            raw: fixture.raw,
            headers: scenario.headers,
            chunkSize: 64 * 1024,
          });
          metrics = result.metrics;
          return result;
        },
      });
      await harness.initialize();
      assert.equal(harness.elements.get('#mode').textContent, 'Fichier Kanban non chargé');
      assert.match(harness.elements.get('#status').textContent, /4\s*Mio|limite de sécurité/i);
      assert.equal(harness.elements.get('#export').disabled, true, 'failed imports keep all mutation controls locked');
      assert.deepEqual(harness.fetchCalls.map((request) => request.method), ['GET'], 'the rejected import never saves a fallback board');
      assert.ok(metrics.cancelCalls > 0, 'the reader cancels the stream as soon as the real count exceeds the cap');
      assert.equal(metrics.jsonCalls, 0);
      assert.equal(metrics.textCalls, 0);
    });
  }
});

test('Kanban rejects a declared oversized body before reading and fails closed on unsupported or malformed streams', async (t) => {
  const valid = JSON.stringify({ schemaVersion: 1, title: 'Board', columns: [{ id: 'todo', name: 'À faire', cards: [] }] });
  const deepJson = `${'['.repeat(18)}0${']'.repeat(18)}`;
  const cases = [
    {
      name: 'declared size above the cap',
      options: { raw: valid, headers: { 'content-length': String(4 * 1024 * 1024 + 1) } },
      message: /4\s*Mio|limite de sécurité/i,
      check(metrics) { assert.equal(metrics.readCalls, 0, 'declared oversize rejects before reading'); assert.ok(metrics.cancelCalls > 0); },
    },
    {
      name: 'missing readable body',
      options: { raw: valid, omitBody: true },
      message: /flux|stream|indisponible/i,
      check() {},
    },
    {
      name: 'invalid UTF-8 bytes',
      options: { bytes: [0xc3, 0x28] },
      message: /UTF-8|JSON|invalide/i,
      check() {},
    },
    {
      name: 'invalid JSON text',
      options: { raw: '{"columns":[' },
      message: /JSON|invalide/i,
      check() {},
    },
    {
      name: 'excessive JSON depth',
      options: { raw: deepJson },
      message: /profondeur|nested|limite/i,
      check() {},
    },
  ];
  for (const scenario of cases) {
    await t.test(scenario.name, async () => {
      let metrics;
      const harness = kanbanAppHarness({
        search: '?path=%2Fshare%2Finvalid.kanban',
        onFetch({ request, response }) {
          if (request.method !== 'GET') return undefined;
          const result = response(200, null, scenario.options);
          metrics = result.metrics;
          return result;
        },
      });
      await harness.initialize();
      assert.equal(harness.elements.get('#mode').textContent, 'Fichier Kanban non chargé');
      assert.match(harness.elements.get('#status').textContent, scenario.message);
      assert.deepEqual(harness.fetchCalls.map((request) => request.method), ['GET']);
      assert.equal(metrics.jsonCalls, 0);
      assert.equal(metrics.textCalls, 0);
      scenario.check(metrics);
    });
  }
});

test('Kanban never truncates imported card arrays or overlong fields', async (t) => {
  const makeCards = (count) => Array.from({ length: count }, (_, index) => ({
    id: `card-${index}`,
    title: `Carte ${index}`,
    description: '',
    label: '',
    color: '#7c9cff',
    due: '',
  }));
  const exactBoard = {
    schemaVersion: 1,
    title: 'T'.repeat(120),
    columns: [{ id: 'todo', name: 'N'.repeat(80), cards: makeCards(500) }],
  };
  exactBoard.columns[0].cards[0] = {
    ...exactBoard.columns[0].cards[0],
    title: 'C'.repeat(160),
    description: 'D'.repeat(5000),
    label: 'L'.repeat(40),
  };
  const exact = kanbanAppHarness({ search: '?path=%2Fshare%2Fexact-fields.kanban', fileBoard: exactBoard });
  await exact.initialize();
  assert.equal(exact.elements.get('#mode').textContent, 'Fichier .kanban choisi');
  assert.equal(kanbanTreeNodes(exact.elements.get('#board')).filter((node) => node.tagName === 'ARTICLE').length, 500);
  assert.deepEqual(exact.fetchCalls.map((request) => request.method), ['GET']);

  const invalidCases = [
    ['501st card', { columns: [{ id: 'todo', name: 'À faire', cards: makeCards(501) }] }],
    ['column name +1', { columns: [{ id: 'todo', name: 'N'.repeat(81), cards: [] }] }],
    ['card title +1', { columns: [{ id: 'todo', name: 'À faire', cards: [{ id: 'card', title: 'T'.repeat(161) }] }] }],
    ['description +1', { columns: [{ id: 'todo', name: 'À faire', cards: [{ id: 'card', title: 'Carte', description: 'D'.repeat(5001) }] }] }],
    ['label +1', { columns: [{ id: 'todo', name: 'À faire', cards: [{ id: 'card', title: 'Carte', label: 'L'.repeat(41) }] }] }],
    ['board title +1', { title: 'T'.repeat(121), columns: [{ id: 'todo', name: 'À faire', cards: [] }] }],
  ];
  for (const [name, overrides] of invalidCases) {
    await t.test(name, async () => {
      const board = { schemaVersion: 1, title: 'Invalid', columns: [], ...overrides };
      const harness = kanbanAppHarness({ search: '?path=%2Fshare%2Finvalid.kanban', fileBoard: board });
      await harness.initialize();
      assert.equal(harness.elements.get('#mode').textContent, 'Fichier Kanban non chargé');
      assert.equal(harness.elements.get('#export').disabled, true);
      assert.match(harness.elements.get('#status').textContent, /invalide|limite|format|500 cartes/i);
      assert.deepEqual(harness.fetchCalls.map((request) => request.method), ['GET'], 'invalid data is never rewritten or exported');
    });
  }
});

test('Kanban refuses an oversized edited save before PUT while keeping the imported board in the editor', async () => {
  const maxBytes = 4 * 1024 * 1024;
  const fixture = kanbanBoardPayloadAtBytes(maxBytes - 500);
  const harness = kanbanAppHarness({ search: '?path=%2Fshare%2Fnear-cap.kanban', fileRaw: fixture.raw });
  await harness.initialize();
  const article = kanbanTreeNodes(harness.elements.get('#board')).find((node) => node.tagName === 'ARTICLE');
  assert.ok(article);
  article.dispatch('click');
  assert.ok(harness.elements.get('#card-description').value.length < 5000);
  harness.elements.get('#card-description').value = 'D'.repeat(5000);
  harness.elements.get('#save-card').dispatch('click', { preventDefault() {} });
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(harness.fetchCalls.map((request) => request.method), ['GET'], 'no PUT is sent after the edit pushes the JSON over budget');
  assert.match(harness.elements.get('#status').textContent, /4\s*Mio|limite de sécurité/i);
  assert.equal(harness.elements.get('#mode').textContent, 'Fichier .kanban choisi', 'the imported document stays open and editable');
  assert.equal(harness.elements.get('#board-title').textContent, 'Board bytes');
});

test('Kanban Markdown editor exposes an accessible description of supported and refused syntax', () => {
  const html = kanbanIndexHtml();
  const textarea = htmlTagById(html, 'textarea', 'card-description');
  assert.ok(textarea, 'the Markdown editor exists');
  const helpId = htmlAttribute(textarea, 'aria-describedby');
  assert.ok(helpId, 'the Markdown editor references its accessible help');
  const escapedId = helpId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const helpMatch = new RegExp(`<([a-z][\\w-]*)\\b(?=[^>]*\\bid=["']${escapedId}["'])[^>]*>([\\s\\S]*?)<\\/\\1>`, 'i').exec(html);
  assert.ok(helpMatch, `aria-describedby target #${helpId} exists`);
  const helpText = helpMatch[2].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  for (const phrase of ['# Titre', '- élément', '1. élément', '**gras**', '*italique*', '[lien]', '[courriel]', 'HTML reste du texte', 'images Markdown sont refusées']) {
    assert.ok(helpText.includes(phrase), `accessible Markdown help explains ${phrase}`);
  }
  assert.match(helpText, /http, https et mailto/i, 'help explains the allowed link protocols');
});

test('Kanban Markdown renders paragraphs, emphasis, code and safe HTTP/HTTPS/mailto links as DOM nodes', () => {
  const { document, fetchCalls, window } = kanbanRendererHarness();
  assert.equal(typeof window.KanbanMarkdown?.render, 'function', 'the Markdown renderer is exported before app initialization');
  const source = 'Un **texte fort** et *emphase* avec `code`.\n\n[HTTP](http://example.test/a) [HTTPS](https://example.test/b) [courriel](mailto:qa@example.test)';
  const fragment = window.KanbanMarkdown.render(source);
  const nodes = kanbanTreeNodes(fragment);
  const tags = nodes.filter((node) => node.nodeType === 1).map((node) => node.tagName.toLowerCase());

  assert.equal(fragment.nodeType, 11, 'render returns a DocumentFragment');
  assert.equal(tags.filter((tag) => tag === 'p').length, 2, 'blank lines separate paragraphs');
  for (const tag of ['strong', 'em', 'code', 'a']) assert.ok(tags.includes(tag), `${tag} is rendered as a DOM element`);
  const anchors = nodes.filter((node) => node.tagName === 'A');
  assert.equal(anchors.length, 3);
  assert.deepEqual(anchors.map((anchor) => anchor.href), [
    'http://example.test/a',
    'https://example.test/b',
    'mailto:qa@example.test',
  ]);
  assert.deepEqual(fetchCalls, [], 'rendering does not load linked content');
});

test('Kanban card edit action and Markdown links remain independent native controls', async () => {
  const title = 'Lien indépendant';
  const markdown = [
    '[HTTP](http://127.0.0.1:18892/mock-http)',
    '[HTTPS](https://127.0.0.1:18892/mock-https)',
    '[Courriel](mailto:qa@example.test)',
  ].join(' ');
  const board = {
    schemaVersion: 1,
    title: 'Cycle 65',
    columns: [{
      id: 'todo', name: 'À faire', cards: [{ id: 'card-links', title, description: markdown, label: '', color: '#7c9cff', due: '' }],
    }],
  };
  const harness = kanbanAppHarness({ search: '?path=%2Fshare%2Flinks.kanban', fileBoard: board });
  await harness.initialize();

  const article = kanbanTreeNodes(harness.elements.get('#board')).find((node) => node.tagName === 'ARTICLE');
  assert.ok(article, 'the imported Kanban card is an article');
  assert.equal(article.getAttribute('role'), null, 'the article is not exposed as a button');
  assert.equal(article.getAttribute('tabindex'), null, 'the article itself is outside the tab order');
  assert.equal(article.getAttribute('aria-label'), null, 'the article has no button-style accessible name');
  assert.equal(article._listeners.has('keydown'), false, 'the article does not intercept keys from its descendants');
  assert.equal(article.draggable, true, 'the card remains draggable independently of its semantics');

  const nodes = kanbanTreeNodes(article);
  for (const node of nodes.filter((candidate) => candidate.nodeType === 1)) {
    const originalClosest = node.closest.bind(node);
    node.closest = function (selector) {
      if (selector === '.column') return originalClosest(selector);
      const tags = String(selector).split(',').map((part) => part.trim().toLowerCase());
      let current = this;
      while (current) {
        if (tags.includes(current.tagName?.toLowerCase())) return current;
        current = current.parentNode;
      }
      return null;
    };
  }
  const edit = nodes.find((node) => node.tagName === 'BUTTON' && node.className.includes('task-card-edit'));
  assert.ok(edit, 'the card exposes a real Modifier button');
  assert.equal(edit.type, 'button', 'Modifier is a non-submit native button');
  assert.equal(edit.getAttribute('aria-label'), `Modifier ${title}`, 'Modifier has a descriptive accessible name');
  assert.equal(edit.parentNode.tagName, 'H3', 'the title remains the heading and contains the edit action');
  assert.equal(edit.getAttribute('tabindex'), null, 'the native button keeps its natural keyboard order');

  const anchors = nodes.filter((node) => node.tagName === 'A');
  assert.equal(anchors.length, 3, 'all safe Markdown links remain native anchors');
  assert.deepEqual(anchors.map((anchor) => anchor.textContent), ['HTTP', 'HTTPS', 'Courriel']);
  assert.deepEqual(anchors.map((anchor) => anchor.href), [
    'http://127.0.0.1:18892/mock-http',
    'https://127.0.0.1:18892/mock-https',
    'mailto:qa@example.test',
  ]);
  for (const anchor of anchors) {
    assert.equal(anchor.tagName, 'A');
    assert.equal(anchor.parentNode.className, 'markdown-paragraph');
    assert.equal(edit.contains(anchor), false, 'a Markdown link is never nested in the edit button');
  }

  const kanbanCss = read('peergos-kanban/assets/css/app.css');
  const editFocusRule = /\.task-card-edit:focus-visible\s*\{([^}]*)\}/i.exec(kanbanCss);
  assert.ok(editFocusRule, 'Modifier has a dedicated visible keyboard-focus rule');
  const focusOutline = /(?:^|;)\s*outline\s*:\s*([^;]+)/i.exec(editFocusRule[1]);
  assert.ok(focusOutline, 'Modifier focus uses a visible outline');
  assert.match(focusOutline[1].trim(), /^3px\s+solid\s+var\(--accent\)$/i,
    'the outline uses the opaque theme accent instead of a translucent color');
  const lightAccent = /:root\s*\{[^}]*--accent\s*:\s*(#[\da-f]{6})/i.exec(kanbanCss)?.[1];
  assert.ok(lightAccent, 'the light theme defines a concrete accent token');
  const focusContrast = wcagContrastRatio(lightAccent, '#ffffff');
  assert.ok(focusContrast >= 3, `focus outline contrast ${focusContrast.toFixed(2)}:1 is below 3:1 on white`);

  const dialog = harness.document.querySelector('#card-dialog');
  let editorOpenCount = 0;
  dialog.showModal = () => { dialog.open = true; editorOpenCount += 1; };
  const cardTitle = harness.document.querySelector('#card-title');
  const dispatchBubbling = (target, type, properties = {}) => {
    const event = {
      ...properties,
      type,
      target,
      currentTarget: null,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.propagationStopped = true; },
    };
    let current = target;
    while (current) {
      event.currentTarget = current;
      for (const listener of current._listeners?.get(type) || []) listener(event);
      if (event.propagationStopped) break;
      current = current.parentNode;
    }
    return event;
  };
  const activateButtonByKeyboard = (button, key) => {
    const keydown = dispatchBubbling(button, 'keydown', { key });
    if (!keydown.defaultPrevented) dispatchBubbling(button, 'click');
    return keydown;
  };
  const activateAnchorByEnter = (anchor) => {
    const keydown = dispatchBubbling(anchor, 'keydown', { key: 'Enter' });
    if (!keydown.defaultPrevented) dispatchBubbling(anchor, 'click');
    return keydown;
  };
  const assertEditorClosedAndNoWrites = (message) => {
    assert.equal(dialog.open, false, message);
    assert.equal(harness.fetchCalls.some((request) => request.method === 'PUT'), false, 'navigation does not persist board data');
  };

  const beforeSurfaceClick = editorOpenCount;
  dispatchBubbling(article, 'click');
  assert.equal(editorOpenCount, beforeSurfaceClick + 1, 'a click on noninteractive card surface still opens the editor');
  dialog.close();

  const beforeEditClick = editorOpenCount;
  dispatchBubbling(edit, 'click');
  assert.equal(dialog.open, true, 'clicking Modifier opens the card editor');
  assert.equal(editorOpenCount, beforeEditClick + 1, 'the bubbling edit click opens the dialog exactly once');
  assert.equal(cardTitle.value, title, 'the editor receives the selected card title');
  dialog.close();
  for (const key of ['Enter', ' ']) {
    const beforeKeyboard = editorOpenCount;
    const keydown = activateButtonByKeyboard(edit, key);
    assert.equal(keydown.defaultPrevented, false, 'native button keyboard activation is not intercepted');
    assert.equal(dialog.open, true, `${key === ' ' ? 'Space' : key} activates Modifier`);
    assert.equal(editorOpenCount, beforeKeyboard + 1, 'keyboard activation opens the editor exactly once');
    assert.equal(cardTitle.value, title);
    dialog.close();
  }

  for (const anchor of anchors) {
    const beforeLinkClick = editorOpenCount;
    const click = dispatchBubbling(anchor, 'click');
    assert.equal(click.defaultPrevented, false, 'click preserves native link activation');
    assertEditorClosedAndNoWrites('clicking a Markdown link does not open the editor');
    assert.equal(editorOpenCount, beforeLinkClick, 'bubbled anchor click does not invoke the article edit action');

    const beforeLinkEnter = editorOpenCount;
    const enter = activateAnchorByEnter(anchor);
    assert.equal(enter.defaultPrevented, false, 'Enter preserves native anchor activation');
    assertEditorClosedAndNoWrites('Enter on a Markdown link does not open the editor');
    assert.equal(editorOpenCount, beforeLinkEnter, 'native Enter activation does not invoke the article edit action');

    const beforeLinkSpace = editorOpenCount;
    const space = dispatchBubbling(anchor, 'keydown', { key: ' ' });
    assert.equal(space.defaultPrevented, false, 'Space is not repurposed as a card edit shortcut on an anchor');
    assertEditorClosedAndNoWrites('Space on a Markdown link does not open the editor');
    assert.equal(editorOpenCount, beforeLinkSpace, 'Space on the anchor does not invoke the article edit action');
  }

  assert.deepEqual(harness.fetchCalls.map((request) => request.method), ['GET'], 'link navigation and editing do not issue PUTs');
});

test('Kanban Markdown maps headings to h4-h6 and bounds ordered and unordered lists to three levels', () => {
  const { window } = kanbanRendererHarness();
  const source = [
    '# Premier titre',
    '## Deuxième titre',
    '### Troisième titre',
    '###### Titre six',
    '',
    '- racine à puces',
    '  * niveau deux',
    '    + niveau trois',
    '      - niveau quatre aplati',
    '- racine mixte',
    '  1. ordre imbriqué',
    '    + puce imbriquée',
    '1. premier ordonné',
    '2) deuxième ordonné',
  ].join('\n');
  const fragment = window.KanbanMarkdown.render(source);
  const nodes = kanbanTreeNodes(fragment);
  const tags = nodes.filter((node) => node.nodeType === 1).map((node) => node.tagName.toLowerCase());

  assert.ok(tags.includes('h4'));
  assert.ok(tags.includes('h5'));
  assert.ok(tags.includes('h6'));
  assert.ok(tags.includes('ul'));
  assert.ok(tags.includes('ol'));
  assert.ok(tags.includes('li'));
  assert.deepEqual(nodes.filter((node) => /^H[4-6]$/.test(node.tagName || '')).map((node) => [node.tagName, node.textContent]), [
    ['H4', 'Premier titre'],
    ['H5', 'Deuxième titre'],
    ['H6', 'Troisième titre'],
    ['H6', 'Titre six'],
  ]);
  assert.match(fragment.textContent, /niveau quatre aplati/);
  assert.match(fragment.textContent, /puce imbriquée/);
  function listDepth(node, depth = 0) {
    const next = depth + (node.tagName === 'UL' || node.tagName === 'OL' ? 1 : 0);
    return Math.max(next, ...(node.childNodes || []).map((child) => listDepth(child, next)), next);
  }
  assert.ok(listDepth(fragment) <= 3, 'nested lists never exceed the three-container limit');
});

test('Kanban Markdown keeps unsafe links and raw HTML literal and refuses image syntax without creating images', () => {
  const { document, fetchCalls, window } = kanbanRendererHarness();
  const unsafeSource = [
    '[js](javascript:alert(1))',
    '[data](data:text/html,unsafe)',
    '[vbs](vbscript:msgbox(1))',
    '[relative](//evil.example/path)',
    '[userinfo](https://user:pass@trusted.example/path)',
    '[malformed](https://[broken)',
  ].join(' ');
  const unsafe = window.KanbanMarkdown.render(unsafeSource);
  const unsafeNodes = kanbanTreeNodes(unsafe);
  assert.equal(unsafeNodes.filter((node) => node.tagName === 'A').length, 0);
  assert.match(unsafe.textContent, /javascript:alert/);
  assert.match(unsafe.textContent, /lien refusé/i);

  const htmlSource = '<script>alert(1)</script><b>brut</b> &lt;entité&gt;';
  const literalHtml = window.KanbanMarkdown.render(htmlSource);
  const literalNodes = kanbanTreeNodes(literalHtml);
  assert.equal(literalNodes.filter((node) => ['SCRIPT', 'B', 'IMG'].includes(node.tagName)).length, 0);
  assert.match(literalHtml.textContent, /<script>alert\(1\)<\/script><b>brut<\/b>/);
  assert.match(literalHtml.textContent, /&lt;entité&gt;/);

  const image = window.KanbanMarkdown.render('![portrait](https://images.example/private.png)');
  const imageNodes = kanbanTreeNodes(image);
  assert.equal(imageNodes.filter((node) => node.tagName === 'IMG').length, 0);
  assert.ok(image.textContent.includes('portrait'));
  assert.match(image.textContent, /image refusée/i);
  assert.equal(document.createdElements.some((element) => element.tagName === 'IMG'), false);
  assert.deepEqual(fetchCalls, [], 'unsafe links and image syntax trigger no network requests');
  assert.doesNotMatch(kanbanAppSource(), /\.innerHTML\s*=/);
});

test('Kanban Markdown bounds nesting and safely handles the 5,000-character limit and overlong source', () => {
  const { window } = kanbanRendererHarness();
  const render = window.KanbanMarkdown.render;
  const exactlyAtLimit = 'k'.repeat(5000);
  assert.doesNotThrow(() => render(exactlyAtLimit));
  assert.equal(render(exactlyAtLimit).textContent.length, 5000);

  const tooLong = 'k'.repeat(5000) + '[live](https://example.test/active)';
  const overlongFragment = render(tooLong);
  assert.equal(kanbanTreeNodes(overlongFragment).filter((node) => node.tagName === 'A').length, 0,
    'links beyond the input limit do not become active elements');

  const deeplyNestedLabel = '['.repeat(12) + 'label' + ']'.repeat(12) + '(https://example.test/nested)';
  assert.doesNotThrow(() => render(deeplyNestedLabel));
  assert.equal(kanbanTreeNodes(render(deeplyNestedLabel)).filter((node) => node.tagName === 'A').length, 0,
    'deeply nested link labels are kept literal at the parser depth bound');
});

test('Kanban preserves raw Markdown through file import, card editing, save, export and re-import', async () => {
  const originalMarkdown = '**Gras** et *italique*, `code`, [site](https://example.test) <b>littéral</b>';
  const editedMarkdown = 'Liste brute\n\n![image](https://img.example/a.png) et [refus](javascript:alert(1))';
  const board = {
    schemaVersion: 1,
    title: 'Cycle 11 Import',
    columns: [{
      id: 'todo', name: 'À faire', cards: [{ id: 'card-1', title: 'Notes', description: originalMarkdown, label: '', color: '#7c9cff', due: '' }],
    }],
  };
  const first = kanbanAppHarness({ search: '?path=%2Fshare%2Fnotes.kanban', fileBoard: board });
  await first.initialize();
  assert.deepEqual(first.fetchCalls.map((request) => request.method), ['GET'], 'opening a shared .kanban file does not autosave it');

  const card = kanbanTreeNodes(first.elements.get('#board')).find((node) => node.tagName === 'ARTICLE');
  assert.ok(card, 'the imported card is rendered');
  card.dispatch('click');
  assert.equal(first.elements.get('#card-description').value, originalMarkdown, 'the editor receives the original Markdown source');
  first.elements.get('#card-title').value = 'Notes éditées';
  first.elements.get('#card-description').value = editedMarkdown;
  first.elements.get('#save-card').dispatch('click', { preventDefault() {} });
  await new Promise((resolve) => setImmediate(resolve));

  const apiSave = first.fetchCalls.find((request) => request.method === 'PUT' && request.url.endsWith('/share/notes.kanban'));
  assert.ok(apiSave, `editing saves to the opened .kanban path (status: ${first.elements.get('#status').textContent})`);
  assert.equal(JSON.parse(apiSave.body).columns[0].cards[0].description, editedMarkdown);

  await first.elements.get('#export').dispatch('click');
  const exported = first.fetchCalls.find((request) => request.method === 'PUT' && request.url.includes('/save/'));
  assert.ok(exported, 'the board exports through the save route');
  const exportedBoard = JSON.parse(exported.body);
  assert.equal(exportedBoard.board, undefined, '.kanban export remains the raw board shape');
  assert.equal(exportedBoard.columns[0].cards[0].description, editedMarkdown, 'export keeps the exact Markdown source');

  const second = kanbanAppHarness({ search: '?path=%2Fexports%2Fcycle-11.kanban', fileBoard: exportedBoard });
  await second.initialize();
  const reimportedCard = kanbanTreeNodes(second.elements.get('#board')).find((node) => node.tagName === 'ARTICLE');
  reimportedCard.dispatch('click');
  assert.equal(second.elements.get('#card-description').value, editedMarkdown, 're-import keeps source Markdown editable');
  await second.elements.get('#export').dispatch('click');
  const reexport = second.fetchCalls.find((request) => request.method === 'PUT' && request.url.includes('/save/'));
  assert.deepEqual(JSON.parse(reexport.body), exportedBoard, '.kanban import/export round-trip preserves the board and source text');
});

test('failed Kanban imports stay read-only, never autosave a blank board, and require confirmation to start private data', async () => {
  const failed = kanbanAppHarness({
    search: '?path=%2Fmissing%2Fbroken.kanban',
    fileStatus: 500,
    privateStatus: 200,
    privateBoard: { board: { title: 'Existing', columns: [] } },
    confirmResponses: [false, true],
  });
  await failed.initialize();
  assert.deepEqual(failed.fetchCalls.map((request) => [request.method, request.url]), [
    ['GET', 'https://api.guuu.test/peergos-api/v0/missing/broken.kanban'],
  ], 'failed import leaves its path intact and does not autosave fallback data');
  assert.match(failed.elements.get('#status').textContent, /Rien n’a été sauvegardé/i);

  const board = failed.elements.get('#board');
  const snapshot = JSON.stringify(kanbanTreeNodes(board).map((node) => ({
    tagName: node.tagName || '',
    textContent: node.textContent,
    disabled: node.disabled,
    dataset: node.dataset,
  })));
  assert.equal(failed.elements.get('#add-column').disabled, true);
  assert.equal(failed.elements.get('#export').disabled, true);
  assert.equal(failed.elements.get('#save-card').disabled, true);
  assert.equal(failed.elements.get('#delete-card').disabled, true);
  assert.equal(failed.elements.get('#new-board').disabled, false, 'only the explicit new-board recovery action stays enabled');

  failed.document.querySelector('#card-title').value = 'Tentative interdite';
  failed.document.querySelector('#card-description').value = 'Markdown tentative';
  failed.document.querySelector('#card-status').value = board.children.find((node) => node.tagName === 'SECTION').dataset.column;
  failed.elements.get('#add-column').dispatch('click');
  await failed.elements.get('#export').dispatch('click');
  failed.elements.get('#save-card').dispatch('click', { preventDefault() {} });
  failed.elements.get('#delete-card').dispatch('click');
  failed.elements.get('#card-form').dispatch('submit', { preventDefault() {} });
  const firstColumn = board.children.find((node) => node.tagName === 'SECTION');
  assert.ok(firstColumn);
  const addCard = kanbanTreeNodes(firstColumn).find((node) => node.tagName === 'BUTTON' && node.className.includes('add-card'));
  assert.ok(addCard);
  assert.equal(addCard.disabled, true);
  addCard.dispatch('click');
  firstColumn.dispatch('drop', { preventDefault() {}, dataTransfer: { getData() { return 'missing-card'; } } });
  const rename = kanbanTreeNodes(firstColumn).find((node) => node.tagName === 'BUTTON' && /Renommer/.test(node.getAttribute('aria-label') || ''));
  const remove = kanbanTreeNodes(firstColumn).find((node) => node.tagName === 'BUTTON' && /Supprimer/.test(node.getAttribute('aria-label') || ''));
  assert.ok(rename);
  assert.ok(remove);
  assert.equal(rename.disabled, true);
  assert.equal(remove.disabled, true);
  rename.dispatch('click');
  remove.dispatch('click');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(failed.promptCalls.length, 0, 'programmatic rename is guarded in addition to the disabled control');
  assert.equal(failed.fetchCalls.length, 1, 'programmatic mutation/export/save attempts make no PUT');
  assert.equal(JSON.stringify(kanbanTreeNodes(board).map((node) => ({
    tagName: node.tagName || '',
    textContent: node.textContent,
    disabled: node.disabled,
    dataset: node.dataset,
  }))), snapshot, 'programmatic attempts do not change the displayed board');

  const beforeCancel = failed.elements.get('#board-title').textContent;
  await failed.elements.get('#new-board').dispatch('click');
  assert.deepEqual(failed.fetchCalls.map(({ method }) => method), ['GET', 'GET'], 'canceling confirmation only checks the private board');
  assert.equal(failed.elements.get('#board-title').textContent, beforeCancel);
  assert.equal(failed.confirmMessages.length, 1);

  await failed.elements.get('#new-board').dispatch('click');
  assert.equal(failed.confirmMessages.length, 2);
  assert.match(failed.confirmMessages[1], /Créer un tableau privé vide/i);
  const privateWrite = failed.fetchCalls.find((request) => request.method === 'PUT');
  assert.ok(privateWrite);
  assert.equal(privateWrite.url, 'https://api.guuu.test/peergos-api/v0/data/boards.json');
  const privatePayload = JSON.parse(privateWrite.body);
  assert.equal(privatePayload.board.title, 'Mon tableau');
  assert.ok(Array.isArray(privatePayload.board.columns));
  assert.ok(Number.isFinite(privatePayload.updatedAt));
});

test('Kanban creates private data only after an edit when boards.json is missing', async () => {
  const privateBoard = kanbanAppHarness({ privateStatus: 404 });
  await privateBoard.initialize();
  assert.deepEqual(privateBoard.fetchCalls.map((request) => request.method), ['GET'], 'opening an empty board does not write');
  await privateBoard.elements.get('#add-column').dispatch('click');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(privateBoard.fetchCalls.map((request) => request.method), ['GET', 'PUT']);
  assert.equal(privateBoard.fetchCalls[1].url, 'https://api.guuu.test/peergos-api/v0/data/boards.json');
  assert.ok(JSON.parse(privateBoard.fetchCalls[1].body).board.columns.length > 0);
});

test('Podcaster exposes required audio controls and saves private progress/bookmarks periodically', () => {
  const html = read('peergos-podcaster/assets/index.html');
  const source = fs.readFileSync(podcasterAppSourcePath, 'utf8');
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
  assert.match(source, /configuredApiBase\.replace\(\/\\\/\+\$\/, ''\) \|\| '\/peergos-api\/v0'/);
  assert.match(source, /\$\{API\}\/grants\//);
  assert.match(source, /\$\{API\}\/folders\/\?persist=true/);
  assert.match(source, /\$\{API\}\/folder\//);
});

function podcasterElement(tagName = 'div') {
  const listeners = new Map();
  return {
    tagName: String(tagName).toUpperCase(),
    children: [],
    listeners,
    dataset: {},
    attributes: new Map(),
    textContent: '',
    innerHTML: '',
    className: '',
    type: '',
    value: '',
    hidden: false,
    disabled: false,
    currentTime: 0,
    duration: 60,
    paused: true,
    playbackRate: 1,
    src: '',
    playCalls: 0,
    addEventListener(type, callback) {
      const callbacks = listeners.get(type) || [];
      callbacks.push(callback);
      listeners.set(type, callbacks);
    },
    async dispatch(type, event = {}) {
      for (const callback of listeners.get(type) || []) await callback({ target: this, ...event });
    },
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = [...nodes]; },
    setAttribute(name, value) { this.attributes.set(name, String(value)); },
    load() { this.loadCalls = (this.loadCalls || 0) + 1; },
    play() {
      this.playCalls += 1;
      this.paused = false;
      this.ended = false;
      for (const callback of listeners.get('play') || []) callback({ target: this });
      return { catch() {} };
    },
    pause() { this.paused = true; },
  };
}

function podcasterHarness({
  files = ['Book.m4b'],
  metadata = null,
  duration = 60,
  onStateLoad = null,
  onStateWrite = null,
  grants = [{ grantId: 'podcaster-test', stale: false }],
  onFetch = null,
  deviceMemory,
  promptText = '',
} = {}) {
  const source = read('peergos-podcaster/assets/js/app.js');
  const ids = [...new Set([...source.matchAll(/\$\('#([^']+)'\)/g)].map((match) => match[1]))];
  const elements = new Map(ids.map((id) => [`#${id}`, podcasterElement(id === 'audio' ? 'audio' : 'div')]));
  const audio = elements.get('#audio');
  audio.duration = duration;
  const documentListeners = new Map();
  const document = {
    documentElement: { lang: '' },
    querySelector(selector) {
      if (!elements.has(selector)) elements.set(selector, podcasterElement());
      return elements.get(selector);
    },
    createElement(tagName) { return podcasterElement(tagName); },
    addEventListener(type, callback) { documentListeners.set(type, callback); },
  };
  const fetchCalls = [];
  const response = (status, body = null, text = undefined, headers = {}, streamOptions = {}) => {
    const raw = text === undefined ? (body === null ? '' : JSON.stringify(body)) : String(text);
    const bytes = streamOptions.bytes === undefined
      ? new TextEncoder().encode(raw)
      : new Uint8Array(streamOptions.bytes);
    const chunkSize = Number.isSafeInteger(streamOptions.chunkSize) && streamOptions.chunkSize > 0
      ? streamOptions.chunkSize
      : Math.max(1, bytes.byteLength || 1);
    let offset = 0;
    const metrics = { jsonCalls: 0, textCalls: 0, cancelCalls: 0, readCalls: 0 };
    const responseHeaders = new Map(Object.entries({ ETag: '"fixture-v1"', ...headers }).map(([name, value]) => [name.toLowerCase(), String(value)]));
    const stream = new ReadableStream({
      pull(controller) {
        metrics.readCalls += 1;
        if (offset >= bytes.byteLength) {
          controller.close();
          return;
        }
        const end = Math.min(bytes.byteLength, offset + chunkSize);
        controller.enqueue(bytes.slice(offset, end));
        offset = end;
      },
      cancel() { metrics.cancelCalls += 1; },
    }, { highWaterMark: 0 });
    const result = {
      status,
      ok: status >= 200 && status < 300,
      headers: { get(name) { return responseHeaders.get(String(name).toLowerCase()) ?? null; } },
      body: stream,
      metrics,
      async json() { metrics.jsonCalls += 1; return JSON.parse(raw); },
      async text() { metrics.textCalls += 1; return raw; },
    };
    return result;
  };
  let writtenState = null;
  const fetch = async (url, options = {}) => {
    fetchCalls.push({ url, options });
    if (typeof onFetch === 'function') {
      const overridden = await onFetch({ url, options, response });
      if (overridden !== undefined) return overridden;
    }
    if (url.endsWith('/data/audiobooks-state.json')) {
      if (options.method !== 'PUT') {
        if (writtenState !== null) return response(200, writtenState);
        if (typeof onStateLoad === 'function') return onStateLoad({ url, options, response });
        return response(404);
      }
      const result = typeof onStateWrite === 'function'
        ? await onStateWrite({ url, options, response }) : response(200);
      if (result.ok) writtenState = JSON.parse(options.body);
      return result;
    }
    if (url.endsWith('/grants/')) return response(200, grants);
    if (url.endsWith(`/folder/${grants[0]?.grantId}/`)) return response(200, { files, subFolders: [] });
    if (url.endsWith(`/folder/${grants[0]?.grantId}/metadata.json`) && metadata) {
      return response(200, null, JSON.stringify(metadata));
    }
    return response(404);
  };
  const location = { search: '' };
  const window = {
    PEERGOS_API_BASE: '/peergos-api/v0',
    prompt() { return promptText; },
  };
  const navigator = { language: 'fr' };
  if (deviceMemory !== undefined) navigator.deviceMemory = deviceMemory;
  const intervals = [];
  vm.runInNewContext(source, {
    document,
    window,
    location,
    navigator,
    fetch,
    URLSearchParams,
    TextDecoder,
    TextEncoder,
    ReadableStream,
    setInterval(callback) { intervals.push(callback); return intervals.length; },
    clearInterval() {},
    setTimeout: () => 1,
    clearTimeout() {},
    Date,
    console,
  }, { filename: 'peergos-podcaster/assets/js/app.js' });
  return {
    elements,
    audio,
    fetchCalls,
    intervals,
    async initialize() { await documentListeners.get('DOMContentLoaded')(); },
    async playTrack(index = 0) {
      const trackList = elements.get('#track-list');
      const button = trackList.children[index]?.children[0];
      assert.ok(button, `expected track button ${index}`);
      await button.dispatch('click');
      assert.equal(typeof audio.onloadedmetadata, 'function');
      await audio.onloadedmetadata();
      return button;
    },
  };
}

function podcasterPaddedJson(totalBytes, prefix, suffix = '"}') {
  const paddingLength = totalBytes - prefix.length - suffix.length;
  assert.ok(paddingLength >= 0, 'JSON padding budget must fit its envelope');
  const raw = `${prefix}${'x'.repeat(paddingLength)}${suffix}`;
  assert.equal(new TextEncoder().encode(raw).byteLength, totalBytes, 'fixture should match the requested UTF-8 byte budget exactly');
  return raw;
}

test('Podcaster pages a 5,000-track library and rejects the 5,001st track atomically', async () => {
  let fileCount = 5000;
  const grants = [{ grantId: 'podcaster-test', stale: false }];
  const app = podcasterHarness({
    grants,
    onFetch({ url, response }) {
      if (url.endsWith('/grants/')) return response(200, grants);
      if (url.endsWith('/folder/podcaster-test/')) {
        return response(200, { files: Array.from({ length: fileCount }, (_, index) => `Book ${String(index).padStart(4, '0')}.m4b`), subFolders: [] });
      }
      return undefined;
    },
  });
  await app.initialize();

  const list = app.elements.get('#track-list');
  const previous = app.elements.get('#track-page-prev');
  const next = app.elements.get('#track-page-next');
  const pageStatus = app.elements.get('#track-page-status');
  assert.equal(app.elements.get('#track-count').textContent, '5000');
  assert.equal(list.children.length, 50, 'the first page creates only 50 track rows');
  assert.equal(previous.disabled, true);
  assert.equal(next.disabled, false);
  assert.match(pageStatus.textContent, /1\s*\/\s*100|1.*100/);

  await next.dispatch('click');
  assert.equal(list.children.length, 50, 'the next page remains bounded to 50 rows');
  assert.equal(previous.disabled, false);
  assert.match(pageStatus.textContent, /2\s*\/\s*100|2.*100/);

  const filter = app.elements.get('#filter');
  filter.value = 'Book 4999';
  await filter.dispatch('input');
  assert.equal(list.children.length, 1, 'filtering selects a single matching track');
  assert.equal(previous.disabled, true);
  assert.equal(next.disabled, true);
  assert.match(pageStatus.textContent, /1\s*\/\s*1|1.*1/);

  fileCount = 5001;
  filter.value = '';
  await filter.dispatch('input');
  await app.elements.get('#scan-folder').dispatch('click');
  assert.equal(app.elements.get('#track-count').textContent, '5000', 'a result beyond the global cap does not replace the previous complete library');
  assert.equal(list.children.length, 50, 'a failed rescan leaves the current bounded page intact');
  assert.equal(app.elements.get('#status').dataset.kind, 'error');
  assert.equal(app.fetchCalls.filter((call) => call.options.method === 'PUT').length, 0, 'a rejected scan never writes partial state');
});

test('Podcaster scans multiple grants serially and preserves the previous library when one grant fails', async () => {
  const grants = [
    { grantId: 'grant-a', stale: false },
    { grantId: 'grant-b', stale: false },
  ];
  let failGrantB = false;
  let activeListings = 0;
  let maximumActiveListings = 0;
  const app = podcasterHarness({
    grants,
    onFetch: async ({ url, response }) => {
      if (url.endsWith('/grants/')) return response(200, grants);
      const match = /\/folder\/([^/]+)\/$/.exec(url);
      if (match) {
        activeListings += 1;
        maximumActiveListings = Math.max(maximumActiveListings, activeListings);
        await new Promise((resolve) => setTimeout(resolve, 0));
        activeListings -= 1;
        if (failGrantB && match[1] === 'grant-b') throw new Error('simulated grant outage');
        return response(200, { files: [`Book ${match[1]}.m4b`], subFolders: [] });
      }
      return undefined;
    },
  });

  await app.initialize();
  assert.equal(maximumActiveListings, 1, 'only one grant folder is fetched at a time');
  assert.equal(app.elements.get('#track-count').textContent, '2');
  const before = app.elements.get('#track-list').children.map((row) => row.children[0].children[1].children[0].textContent);

  failGrantB = true;
  await app.elements.get('#scan-folder').dispatch('click');
  const after = app.elements.get('#track-list').children.map((row) => row.children[0].children[1].children[0].textContent);
  assert.deepEqual(after, before, 'a later grant failure keeps all results from the last complete scan');
  assert.equal(app.elements.get('#track-count').textContent, '2');
  assert.equal(app.elements.get('#status').dataset.kind, 'error');
  assert.equal(app.fetchCalls.filter((call) => call.options.method === 'PUT').length, 0, 'an incomplete scan does not persist partial results');
});

test('Podcaster enforces the grant-count budget before traversal and preserves the prior library', async () => {
  let grantCount = 800;
  let excessiveGrantBytes = 0;
  const listedFolderIds = [];
  const app = podcasterHarness({
    onFetch({ url, response }) {
      if (url.endsWith('/grants/')) {
        const values = Array.from({ length: grantCount }, (_, index) => ({
          grantId: `grant-${String(index).padStart(4, '0')}`,
          stale: false,
        }));
        const payload = JSON.stringify(values);
        if (grantCount === 801) excessiveGrantBytes = new TextEncoder().encode(payload).byteLength;
        return response(200, null, payload);
      }
      const match = /\/folder\/([^/]+)\/$/.exec(url);
      if (match) {
        listedFolderIds.push(match[1]);
        return response(200, {
          files: match[1] === 'grant-0000' ? ['Prior.m4b'] : [],
          subFolders: [],
        });
      }
      return undefined;
    },
  });

  await app.initialize();
  const initialFolderCalls = listedFolderIds.length;
  assert.equal(initialFolderCalls, 800, 'the exact grant limit remains traversable');
  assert.equal(app.elements.get('#track-count').textContent, '1');
  grantCount = 801;
  await app.elements.get('#scan-folder').dispatch('click');

  assert.ok(excessiveGrantBytes < 256 * 1024, 'the fixture reaches the count ceiling without exceeding the unknown-profile byte ceiling');
  assert.equal(listedFolderIds.length, initialFolderCalls, '801 grants are rejected before opening any folder');
  assert.equal(app.elements.get('#track-count').textContent, '1', 'a grant-count failure leaves the prior catalogue intact');
  assert.equal(app.elements.get('#status').dataset.kind, 'error');
  assert.equal(app.fetchCalls.filter((call) => call.options.method === 'PUT').length, 0);
});

test('Podcaster enforces the 800-directory budget globally and keeps a complete prior scan at +1', async () => {
  const grants = [{ grantId: 'podcaster-test', stale: false }];
  let childCount = 799;
  const app = podcasterHarness({
    grants,
    onFetch({ url, response }) {
      if (url.endsWith('/grants/')) return response(200, grants);
      const root = '/folder/podcaster-test/';
      if (url.endsWith(root)) {
        return response(200, { files: ['Before.m4b'], subFolders: Array.from({ length: childCount }, (_, index) => `Child-${index}`) });
      }
      if (url.includes(root)) return response(200, { files: [], subFolders: [] });
      return undefined;
    },
  });
  await app.initialize();
  assert.equal(app.elements.get('#track-count').textContent, '1', 'root plus 799 children is exactly the global directory ceiling');
  const beforeRequests = app.fetchCalls.filter((call) => call.url.includes('/folder/podcaster-test/')).length;

  childCount = 800;
  await app.elements.get('#scan-folder').dispatch('click');
  const afterRequests = app.fetchCalls.filter((call) => call.url.includes('/folder/podcaster-test/')).length;
  assert.equal(afterRequests - beforeRequests, 800, 'the 801st directory is rejected before issuing its listing request');
  assert.equal(app.elements.get('#track-count').textContent, '1', 'the over-budget scan never publishes a partial catalogue');
  assert.equal(app.elements.get('#track-list').children[0].children[0].children[1].children[0].textContent, 'Before.m4b');
  assert.equal(app.elements.get('#status').dataset.kind, 'error');
  assert.equal(app.fetchCalls.filter((call) => call.options.method === 'PUT').length, 0);
});

test('Podcaster allows depth 12 and rejects depth 13 before listing the deeper folder', async () => {
  const grants = [{ grantId: 'podcaster-test', stale: false }];
  let deepestFolderDepth = 12;
  const listedDepths = [];
  const app = podcasterHarness({
    grants,
    onFetch({ url, response }) {
      if (url.endsWith('/grants/')) return response(200, grants);
      const match = /\/folder\/podcaster-test\/(.*)$/.exec(url);
      if (!match) return undefined;
      const folderPath = match[1].replace(/\/$/, '');
      const depth = folderPath ? folderPath.split('/').length : 0;
      listedDepths.push(depth);
      return response(200, {
        files: depth === deepestFolderDepth ? ['Depth-12.m4b'] : [],
        subFolders: depth < deepestFolderDepth ? [`d${depth + 1}`] : [],
      });
    },
  });

  await app.initialize();
  assert.equal(app.elements.get('#track-count').textContent, '1', 'a media folder at depth 12 is reachable');
  assert.equal(Math.max(...listedDepths), 12);
  const listedBefore = listedDepths.length;

  deepestFolderDepth = 13;
  await app.elements.get('#scan-folder').dispatch('click');
  assert.equal(listedDepths.length - listedBefore, 13, 'the rescan lists depths 0–12 but rejects depth 13 before its request');
  assert.equal(app.elements.get('#track-count').textContent, '1', 'a depth-limit error preserves the previous library');
  assert.equal(app.elements.get('#status').dataset.kind, 'error');
  assert.equal(app.fetchCalls.filter((call) => call.options.method === 'PUT').length, 0);
});

test('Podcaster reads grant and directory JSON by bounded UTF-8 streams with real byte counts', async (t) => {
  const KiB = 1024;
  const MiB = 1024 * KiB;
  const grants = [{ grantId: 'podcaster-test', stale: false }];
  const grantCap = 256 * KiB;
  const listingCap = 4 * MiB;
  const cases = [
    {
      name: 'exact unknown-profile grant and listing limits are accepted without Response.json()',
      grantBytes: grantCap,
      listingBytes: listingCap,
      exact: true,
    },
    {
      name: 'an underreported grant response over the cap is canceled before traversal',
      grantBytes: grantCap + 1,
      grantOversize: true,
      underreportedGrant: true,
    },
    {
      name: 'a declared oversized grant response is rejected before reading its body',
      grantBytes: grantCap,
      grantOversize: true,
      declaredOversizedGrant: true,
    },
    {
      name: 'an underreported listing over the cap is canceled and preserves the last library',
      grantBytes: null,
      listingBytes: listingCap + 1,
      oversize: true,
    },
    {
      name: 'a declared oversized listing is rejected before parsing',
      grantBytes: null,
      listingBytes: listingCap + 1,
      oversize: true,
      declaredOversize: true,
    },
  ];

  for (const scenario of cases) {
    await t.test(scenario.name, async () => {
      let rejectOversize = false;
      const responses = [];
      const app = podcasterHarness({
        grants,
        onFetch({ url, response }) {
          if (url.endsWith('/grants/')) {
            if (scenario.grantBytes === null) return response(200, grants);
            const raw = podcasterPaddedJson(scenario.grantBytes,
              '[{"grantId":"podcaster-test","stale":false,"padding":"', '"}]');
            const grantHeaders = scenario.underreportedGrant
              ? {}
              : { 'Content-Length': String(scenario.declaredOversizedGrant ? grantCap + 1 : scenario.grantBytes) };
            const result = response(200, null, raw, grantHeaders, { chunkSize: 64 * KiB });
            responses.push(result);
            return result;
          }
          if (url.endsWith('/folder/podcaster-test/')) {
            const expected = rejectOversize || scenario.exact ? scenario.listingBytes : null;
            if (expected !== null) {
              const raw = podcasterPaddedJson(expected, '{"files":[],"subFolders":[],"padding":"', '"}');
              const declared = scenario.declaredOversize ? listingCap + 1 : expected;
              const result = response(200, null, raw, { 'Content-Length': String(declared) }, { chunkSize: 64 * KiB });
              responses.push(result);
              return result;
            }
            return response(200, { files: ['Existing.m4b'], subFolders: [] });
          }
          return undefined;
        },
      });

      await app.initialize();
      if (scenario.grantOversize) {
        assert.equal(app.elements.get('#status').dataset.kind, 'error', 'an oversized grants response fails closed');
        assert.equal(app.elements.get('#track-count').textContent, '', 'no grant data is used after a rejected response');
        assert.equal(app.fetchCalls.filter((call) => call.options.method === 'PUT').length, 0);
        assert.equal(responses[0].metrics.jsonCalls, 0);
        assert.equal(responses[0].metrics.textCalls, 0);
        if (scenario.underreportedGrant) assert.ok(responses[0].metrics.cancelCalls >= 1, 'the overflowing grants stream is canceled');
        else assert.equal(responses[0].metrics.readCalls, 0, 'declared overflow is rejected before reading');
        return;
      }
      assert.equal(app.elements.get('#track-count').textContent, scenario.exact ? '0' : '1');
      if (scenario.oversize) {
        rejectOversize = true;
        await app.elements.get('#scan-folder').dispatch('click');
        assert.equal(app.elements.get('#track-count').textContent, '1', 'oversized scan data must not replace the previous library');
        assert.equal(app.elements.get('#status').dataset.kind, 'error');
        assert.equal(responses.at(-1).metrics.jsonCalls, 0, 'bounded responses must never call Response.json()');
        assert.equal(responses.at(-1).metrics.textCalls, 0, 'bounded responses must never fall back to Response.text()');
        assert.ok(responses.at(-1).metrics.cancelCalls >= 1, 'the oversized stream should be canceled');
        assert.equal(app.fetchCalls.filter((call) => call.options.method === 'PUT').length, 0);
      } else {
        assert.notEqual(app.elements.get('#status').dataset.kind, 'error', 'an exact-limit response is accepted');
        assert.equal(responses.every((item) => item.metrics.jsonCalls === 0 && item.metrics.textCalls === 0), true);
      }
    });
  }
});

test('Podcaster rejects malformed, unavailable, deeply nested, and excessively fragmented response bodies', async (t) => {
  const deep = { grantId: 'podcaster-test', stale: false };
  let nested = deep;
  for (let index = 0; index < 34; index += 1) nested = { child: nested };
  const fragmentedRaw = JSON.stringify([{ grantId: 'podcaster-test', stale: false, padding: 'x'.repeat(8192) }]);
  const scenarios = [
    ['invalid UTF-8', (response) => response(200, null, '', {}, { bytes: new Uint8Array([0x5b, 0xc3, 0x28, 0x5d]), chunkSize: 1 })],
    ['invalid JSON', (response) => response(200, null, '[not-json]')],
    ['too deeply nested JSON', (response) => response(200, null, JSON.stringify([nested]))],
    ['too many small chunks', (response) => response(200, null, fragmentedRaw, {}, { chunkSize: 1 })],
    ['no readable body', (response) => { const result = response(200, []); result.body = null; return result; }],
  ];

  for (const [label, makeResponse] of scenarios) {
    await t.test(label, async () => {
      let responseValue;
      const app = podcasterHarness({
        onFetch({ url, response }) {
      if (!url.endsWith('/grants/')) return undefined;
          responseValue = makeResponse(response);
          return responseValue;
        },
      });
      await app.initialize();
      assert.equal(app.elements.get('#status').dataset.kind, 'error', `${label}: invalid data fails closed`);
      assert.equal(app.fetchCalls.filter((call) => call.options.method === 'PUT').length, 0, `${label}: invalid grants cannot cause a state write`);
      assert.equal(responseValue.metrics.jsonCalls, 0, `${label}: the unbounded JSON API is never used`);
      assert.equal(responseValue.metrics.textCalls, 0, `${label}: the unbounded text API is never used`);
      if (label === 'invalid UTF-8' || label === 'too many small chunks') {
        assert.ok(responseValue.metrics.cancelCalls >= 1, `${label}: the rejected stream is canceled`);
      }
    });
  }
});

test('Podcaster bounds private state reads and refuses a progress PUT that would exceed the byte budget', async () => {
  const MiB = 1024 * 1024;
  const stateCap = 4 * MiB;
  const grants = [{ grantId: 'podcaster-test', stale: false }];
  const bodyPrefix = '{"items":{"podcaster-test:Book.m4b":{"positionSeconds":0,"updatedAt":0,"bookmarks":[]}},"padding":"';
  const exactState = podcasterPaddedJson(stateCap, bodyPrefix, '"}');
  const exactResponses = [];
  const exact = podcasterHarness({
    grants,
    onStateLoad: ({ response }) => {
      const result = response(200, null, exactState, { 'Content-Length': String(stateCap) }, { chunkSize: 64 * 1024 });
      exactResponses.push(result);
      return result;
    },
  });
  await exact.initialize();
  assert.equal(exact.elements.get('#saved-state-warning').hidden, true, 'the exact state limit remains readable');
  assert.equal(exactResponses[0].metrics.jsonCalls, 0);
  assert.equal(exactResponses[0].metrics.textCalls, 0);
  assert.equal(exact.fetchCalls.filter((call) => call.options.method === 'PUT').length, 0,
    'loading an exact-limit state does not write or truncate it');

  const oversizedState = podcasterPaddedJson(stateCap + 1, bodyPrefix, '"}');
  const overResponses = [];
  const over = podcasterHarness({
    grants,
    onStateLoad: ({ response }) => {
      const result = response(200, null, oversizedState, { 'Content-Length': String(stateCap) }, { chunkSize: 64 * 1024 });
      overResponses.push(result);
      return result;
    },
  });
  await over.initialize();
  assert.equal(over.elements.get('#saved-state-warning').hidden, false, 'a byte-count overflow is surfaced as a persistent warning');
  await over.playTrack();
  over.audio.currentTime = 17;
  await over.audio.dispatch('pause');
  assert.equal(over.fetchCalls.filter((call) => call.options.method === 'PUT').length, 0, 'an unreadable prior state is never replaced with an empty state');
  assert.equal(overResponses[0].metrics.jsonCalls, 0);
  assert.ok(overResponses[0].metrics.cancelCalls >= 1, 'the underreported oversized state body is canceled');
});

test('Podcaster refuses a normalized progress state that crosses the state cap before PUT', async () => {
  const stateCap = 4 * 1024 * 1024;
  const items = {};
  const noteSlots = [];
  for (let itemIndex = 0; itemIndex < 130; itemIndex += 1) {
    const bookmarks = Array.from({ length: itemIndex === 0 ? 99 : 100 }, () => {
      const bookmark = { positionSeconds: 0, note: '' };
      noteSlots.push(bookmark);
      return bookmark;
    });
    const key = itemIndex === 0
      ? 'podcaster-test:Book.m4b'
      : `grant-${String(itemIndex).padStart(3, '0')}:Book-${itemIndex}.m4b`;
    items[key] = { positionSeconds: 0, updatedAt: 0, bookmarks };
  }
  const savedState = { items };
  const encoder = new TextEncoder();
  let remainingNoteBytes = stateCap - 100 - encoder.encode(JSON.stringify(savedState)).byteLength;
  assert.ok(remainingNoteBytes > 0);
  for (const bookmark of noteSlots) {
    const size = Math.min(300, remainingNoteBytes);
    bookmark.note = 'x'.repeat(size);
    remainingNoteBytes -= size;
    if (!remainingNoteBytes) break;
  }
  assert.equal(remainingNoteBytes, 0, 'valid bookmark notes can fill the state close to its cap');
  const serializedState = JSON.stringify(savedState);
  assert.equal(encoder.encode(serializedState).byteLength, stateCap - 100);

  const grants = [{ grantId: 'podcaster-test', stale: false }];
  const app = podcasterHarness({
    grants,
    promptText: 'x'.repeat(300),
    onStateLoad: ({ response }) => response(200, null, serializedState, {
      'Content-Length': String(stateCap - 100),
    }, { chunkSize: 64 * 1024 }),
  });
  await app.initialize();
  assert.equal(app.elements.get('#saved-state-warning').hidden, true, 'the nearly full state remains within bounds when loaded');
  await app.playTrack();
  await app.elements.get('#add-bookmark').dispatch('click');
  assert.equal(app.fetchCalls.filter((call) => call.options.method === 'PUT').length, 0,
    'adding a valid bookmark that crosses the byte cap is rejected before any PUT');
  assert.equal(app.elements.get('#status').dataset.kind, 'error');
});

test('Podcaster bounds each metadata sidecar and falls back to the audio filename when one file is oversized', async () => {
  const MiB = 1024 * 1024;
  const grants = [{ grantId: 'podcaster-test', stale: false }];
  const capPlusOne = podcasterPaddedJson(4 * MiB + 1, '{"title":"Ignored","padding":"', '"}');
  let metadataResponse;
  const app = podcasterHarness({
    grants,
    onFetch({ url, response }) {
      if (url.endsWith('/grants/')) return response(200, grants);
      if (url.endsWith('/folder/podcaster-test/')) return response(200, { files: ['metadata.json', 'Fallback.m4b'], subFolders: [] });
      if (url.endsWith('/folder/podcaster-test/metadata.json')) {
        metadataResponse = response(200, null, capPlusOne, { 'Content-Length': String(capPlusOne.length) }, { chunkSize: 64 * 1024 });
        return metadataResponse;
      }
      return undefined;
    },
  });
  await app.initialize();
  assert.equal(app.elements.get('#track-count').textContent, '1', 'a per-file metadata failure does not hide otherwise readable audio');
  assert.match(app.elements.get('#track-list').children[0].children[0].children[1].children[0].textContent, /Fallback\.m4b/,
    'oversized metadata falls back to the media filename');
  assert.equal(metadataResponse.metrics.jsonCalls, 0);
  assert.equal(metadataResponse.metrics.textCalls, 0);
  assert.ok(metadataResponse.metrics.cancelCalls >= 1, 'the sidecar stream is canceled when its declared size exceeds the cap');
});

test('Podcaster accepts an exact cumulative listing and metadata budget and rejects +1 atomically', async () => {
  const MiB = 1024 * 1024;
  const scanCap = 8 * MiB;
  const grants = [{ grantId: 'podcaster-test', stale: false }];
  const listingBodies = [
    { files: [], subFolders: ['Album-A', 'Album-B'] },
    { files: ['metadata.json', 'Album-A.m4b'], subFolders: [] },
    { files: ['metadata.json', 'Album-B.m4b'], subFolders: [] },
  ];
  const listingBytes = listingBodies.reduce((sum, body) => sum + new TextEncoder().encode(JSON.stringify(body)).byteLength, 0);
  const metadataABytes = 4 * MiB;
  const metadataBBytes = scanCap - listingBytes - metadataABytes;
  assert.ok(metadataBBytes > 0 && metadataBBytes <= 4 * MiB);
  let overflowSecondScan = false;
  let metadataReads = 0;
  const makeAlbumMetadata = (title, bytes) => podcasterPaddedJson(bytes, `{"title":"${title}","padding":"`, '"}');
  const app = podcasterHarness({
    grants,
    onFetch({ url, response }) {
      if (url.endsWith('/grants/')) return response(200, grants);
      if (url.endsWith('/folder/podcaster-test/')) return response(200, listingBodies[0]);
      const album = /\/folder\/podcaster-test\/(Album-[AB])$/.exec(url);
      if (album) return response(200, listingBodies[album[1] === 'Album-A' ? 1 : 2]);
      const metadata = /\/folder\/podcaster-test\/(Album-[AB])\/metadata\.json$/.exec(url);
      if (metadata) {
        metadataReads += 1;
        const size = metadata[1] === 'Album-A'
          ? metadataABytes
          : metadataBBytes + (overflowSecondScan ? 1 : 0);
        return response(200, null, makeAlbumMetadata(metadata[1], size), {}, { chunkSize: 64 * 1024 });
      }
      return undefined;
    },
  });
  await app.initialize();
  assert.equal(metadataReads, 2);
  assert.equal(app.elements.get('#track-count').textContent, '2', 'the encoded listings and sidecars exactly fill the unknown-profile cumulative budget');

  overflowSecondScan = true;
  await app.elements.get('#scan-folder').dispatch('click');
  assert.equal(metadataReads, 4, 'the second scan attempts exactly the sidecar that crosses the byte cap');
  assert.equal(app.elements.get('#track-count').textContent, '2', 'the third sidecar exceeds the scan budget and cannot publish partial results');
  assert.equal(app.elements.get('#status').dataset.kind, 'error');
  assert.equal(app.fetchCalls.filter((call) => call.options.method === 'PUT').length, 0);
});

test('Podcaster caps and renders chapters as text and only seeks the active track', async () => {
  const chapters = Array.from({ length: 105 }, (_, index) => ({
    title: index === 0 ? '<svg onload=alert(1)>' : `Chapter ${index}`,
    startSeconds: index,
  }));
  const app = podcasterHarness({
    files: ['metadata.json', 'Book.m4b', 'Other.mp3'],
    metadata: { title: 'Book', audioFile: 'Book.m4b', chapters },
    duration: 200,
  });
  await app.initialize();
  const tracks = app.elements.get('#track-list').children;
  assert.equal(tracks.length, 2);

  await app.playTrack(0);
  assert.equal(app.audio.playCalls, 1);
  const chapterRows = app.elements.get('#chapter-list').children;
  assert.equal(chapterRows.length, 100, 'the sidecar cap is enforced before rendering');
  const injectedTitle = chapterRows[0].children[1];
  assert.equal(injectedTitle.textContent, '<svg onload=alert(1)>');
  assert.equal(injectedTitle.innerHTML, '', 'untrusted chapter names are never parsed as HTML');

  app.audio.currentTime = 5;
  await chapterRows[20].children[0].dispatch('click');
  assert.equal(app.audio.currentTime, 20);

  await app.playTrack(1);
  assert.equal(app.elements.get('#chapters-section').hidden, true, 'a neighboring file does not inherit another file’s chapters');
  app.audio.currentTime = 7;
  await chapterRows[20].children[0].dispatch('click');
  assert.equal(app.audio.currentTime, 7, 'a stale chapter button cannot seek a different active track');
});

test('Podcaster keeps legacy sidecars, filters invalid chapter times, and plays files without chapters', async () => {
  const legacy = podcasterHarness({
    files: ['metadata.json', 'Legacy.m4b'],
    metadata: { title: 'Legacy book', chapters: [
      { title: 'Start', startSeconds: 0 },
      { title: 'Duplicate', startSeconds: '0' },
      { title: 'Negative', startSeconds: -1 },
      { title: 'Not finite', startSeconds: 'Infinity' },
      { title: 'At duration', startSeconds: 30 },
      { title: 'HTML <b>label</b>', startSeconds: 10 },
    ] },
    duration: 30,
  });
  await legacy.initialize();
  await legacy.playTrack();
  const legacyRows = legacy.elements.get('#chapter-list').children;
  assert.deepEqual(legacyRows.map((row) => row.children[1].textContent), ['Start', 'HTML <b>label</b>']);
  assert.equal(legacyRows[1].children[1].innerHTML, '');
  legacy.audio.currentTime = 4;
  await legacyRows[1].children[0].dispatch('click');
  assert.equal(legacy.audio.currentTime, 10);

  const noChapters = podcasterHarness({ files: ['Ordinary.mp3'], duration: 15 });
  await noChapters.initialize();
  await noChapters.playTrack();
  assert.equal(noChapters.audio.playCalls, 1, 'absence of a sidecar does not interrupt audio playback');
  assert.equal(noChapters.elements.get('#chapters-section').hidden, true);
  assert.match(noChapters.audio.src, /Ordinary\.mp3$/);
});

test('Podcaster serializes progress writes and coalesces pending snapshots to the newest state', async () => {
  const writes = [];
  let activeWrites = 0;
  let maximumActiveWrites = 0;
  let persistedState = null;
  const app = podcasterHarness({
    files: ['Book.m4b'],
    onStateWrite: ({ options, response }) => new Promise((resolve) => {
      const body = JSON.parse(options.body);
      activeWrites += 1;
      maximumActiveWrites = Math.max(maximumActiveWrites, activeWrites);
      writes.push({
        body,
        complete(status = 200) {
          activeWrites -= 1;
          if (status >= 200 && status < 300) persistedState = body;
          resolve(response(status));
        },
      });
    }),
  });
  await app.initialize();
  await app.playTrack();

  app.audio.currentTime = 11;
  const firstSave = app.audio.dispatch('pause');
  app.audio.currentTime = 22;
  const secondSave = app.audio.dispatch('pause');
  app.audio.currentTime = 33;
  const thirdSave = app.audio.dispatch('pause');

  assert.equal(writes.length, 1, 'only the first PUT starts while it is unresolved');
  assert.equal(writes[0].body.items['podcaster-test:Book.m4b'].positionSeconds, 11);
  assert.equal(activeWrites, 1);

  writes[0].complete();
  for (let turn = 0; turn < 10 && writes.length < 2; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(writes.length, 2, 'pending updates are coalesced into one follow-up PUT');
  assert.equal(writes[1].body.items['podcaster-test:Book.m4b'].positionSeconds, 33);
  assert.equal(activeWrites, 1);

  writes[1].complete();
  await Promise.all([firstSave, secondSave, thirdSave]);
  assert.equal(activeWrites, 0);
  assert.equal(maximumActiveWrites, 1, 'PUTs must never overlap');
  assert.equal(persistedState.items['podcaster-test:Book.m4b'].positionSeconds, 33);
});

test('Podcaster keeps playback available but blocks writes when saved state cannot be loaded', async () => {
  const failures = [
    ['network failure', async () => { throw new Error('network unavailable'); }],
    ['HTTP 503', ({ response }) => response(503)],
    ['malformed JSON', ({ response }) => ({
      ...response(200),
      async json() { throw new SyntaxError('invalid JSON'); },
    })],
    ['invalid state shape', ({ response }) => response(200, { items: [] })],
  ];

  for (const [label, createResponse] of failures) {
    const app = podcasterHarness({ onStateLoad: createResponse });
    await app.initialize();
    await app.playTrack();
    assert.equal(app.audio.playCalls, 1, `${label}: an unreadable progress file does not prevent playback`);

    const retry = app.elements.get('#retry-state');
    assert.ok(retry, `${label}: the persistent warning exposes a retry action`);
    assert.equal(app.elements.get('#saved-state-warning').hidden, false, `${label}: retry warning remains visible while persistence is blocked`);
    assert.match(app.elements.get('#saved-state-message').textContent, /aucune position ni aucun signet ne sera enregistré/i,
      `${label}: the warning explains that playback is available but persistence is blocked`);
    assert.equal(retry.disabled, false, `${label}: retry is available after the failed request settles`);
    assert.equal(app.elements.get('#add-bookmark').disabled, true, `${label}: a bookmark cannot be changed while state is unreadable`);

    app.audio.currentTime = 27;
    await app.audio.dispatch('pause');
    await app.audio.dispatch('ended');
    app.audio.paused = false;
    app.intervals.forEach((callback) => callback());
    await app.elements.get('#add-bookmark').dispatch('click');
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(app.fetchCalls.filter((call) => call.options.method === 'PUT').length, 0,
      `${label}: pause, ended, ticker and bookmark controls must not overwrite remote state`);
  }
});

test('Podcaster treats a missing state file as empty and allows the first progress save', async () => {
  const app = podcasterHarness({ onStateLoad: ({ response }) => response(404) });
  await app.initialize();
  assert.equal(app.elements.get('#saved-state-warning').hidden, true);
  await app.playTrack();
  app.audio.currentTime = 19;
  await app.audio.dispatch('pause');

  const writes = app.fetchCalls.filter((call) => call.options.method === 'PUT');
  assert.equal(writes.length, 1);
  assert.equal(JSON.parse(writes[0].options.body).items['podcaster-test:Book.m4b'].positionSeconds, 19);
});

test('Podcaster retry reloads remote state before enabling progress writes', async () => {
  const serverState = {
    items: {
      'podcaster-test:Book.m4b': {
        positionSeconds: 8,
        updatedAt: 123,
        bookmarks: [{ positionSeconds: 4, note: 'keep this bookmark' }],
      },
      'podcaster-test:Other.m4b': {
        positionSeconds: 41,
        updatedAt: 456,
        bookmarks: [{ positionSeconds: 37, note: 'keep other book' }],
      },
    },
  };
  let stateReads = 0;
  const app = podcasterHarness({
    onStateLoad: ({ response }) => ++stateReads === 1 ? response(503) : response(200, serverState),
  });
  await app.initialize();
  await app.playTrack();
  app.audio.currentTime = 23;
  assert.equal(app.fetchCalls.filter((call) => call.options.method === 'PUT').length, 0,
    'the first failed read must not be followed by an empty-state PUT');

  const retry = app.elements.get('#retry-state');
  assert.equal(app.elements.get('#saved-state-warning').hidden, false);
  await retry.dispatch('click');
  assert.equal(stateReads, 2, 'retry rereads the private state before writes are enabled');
  assert.equal(app.elements.get('#saved-state-warning').hidden, true);
  assert.equal(app.elements.get('#add-bookmark').disabled, false);

  await app.audio.dispatch('pause');
  const writes = app.fetchCalls.filter((call) => call.options.method === 'PUT');
  assert.ok(writes.length >= 1, 'a successful retry permits the next progress checkpoint');
  const finalState = JSON.parse(writes.at(-1).options.body);
  assert.equal(finalState.items['podcaster-test:Book.m4b'].positionSeconds, 23,
    'the active track keeps its current playback position');
  assert.equal(finalState.items['podcaster-test:Book.m4b'].bookmarks[0].note, 'keep this bookmark',
    'the existing track bookmarks are preserved');
  assert.equal(finalState.items['podcaster-test:Other.m4b'].positionSeconds, 41,
    'unrelated remote progress remains intact');
  assert.equal(finalState.items['podcaster-test:Other.m4b'].bookmarks[0].note, 'keep other book');
});

test('Podcaster retry preserves a later remote position when local playback is behind', async () => {
  const serverState = {
    items: {
      'podcaster-test:Book.m4b': {
        positionSeconds: 45,
        updatedAt: 123,
        bookmarks: [{ positionSeconds: 42, note: 'remote bookmark' }],
      },
      'podcaster-test:Other.m4b': {
        positionSeconds: 41,
        updatedAt: 456,
        bookmarks: [{ positionSeconds: 37, note: 'other book' }],
      },
    },
  };
  let stateReads = 0;
  const app = podcasterHarness({
    onStateLoad: ({ response }) => ++stateReads === 1 ? response(503) : response(200, serverState),
  });
  await app.initialize();
  await app.playTrack();
  app.audio.currentTime = 23;
  await app.elements.get('#retry-state').dispatch('click');

  assert.equal(app.audio.currentTime, 45,
    'retry restores the later valid remote position instead of leaving a stale local position active');
  await app.audio.dispatch('pause');
  const writes = app.fetchCalls.filter((call) => call.options.method === 'PUT');
  assert.ok(writes.length >= 1);
  const finalState = JSON.parse(writes.at(-1).options.body);
  assert.equal(finalState.items['podcaster-test:Book.m4b'].positionSeconds, 45,
    'a lower local position must not replace the remote checkpoint');
  assert.equal(finalState.items['podcaster-test:Book.m4b'].bookmarks[0].note, 'remote bookmark');
  assert.equal(finalState.items['podcaster-test:Other.m4b'].positionSeconds, 41);
});

test('Podcaster retry ignores an out-of-duration remote position', async () => {
  const serverState = {
    items: {
      'podcaster-test:Book.m4b': { positionSeconds: 120, updatedAt: 123, bookmarks: [] },
    },
  };
  let stateReads = 0;
  const app = podcasterHarness({
    duration: 60,
    onStateLoad: ({ response }) => ++stateReads === 1 ? response(503) : response(200, serverState),
  });
  await app.initialize();
  await app.playTrack();
  app.audio.currentTime = 23;
  await app.elements.get('#retry-state').dispatch('click');

  assert.equal(app.audio.currentTime, 23, 'a checkpoint beyond the media duration is not restored');
  await app.audio.dispatch('pause');
  const writes = app.fetchCalls.filter((call) => call.options.method === 'PUT');
  assert.ok(writes.length >= 1);
  const finalState = JSON.parse(writes.at(-1).options.body);
  assert.equal(finalState.items['podcaster-test:Book.m4b'].positionSeconds, 23,
    'the valid local position replaces only the unusable out-of-range value');
});

test('Podcaster retry preserves completion and unrelated state after playback ends offline', async () => {
  const serverState = {
    items: {
      'podcaster-test:Book.m4b': {
        positionSeconds: 45,
        updatedAt: 123,
        bookmarks: [{ positionSeconds: 42, note: 'keep current-book bookmark' }],
      },
      'podcaster-test:Other.m4b': {
        positionSeconds: 41,
        updatedAt: 456,
        bookmarks: [{ positionSeconds: 37, note: 'keep other book' }],
      },
    },
  };
  let stateReads = 0;
  const app = podcasterHarness({
    onStateLoad: ({ response }) => ++stateReads === 1 ? response(503) : response(200, serverState),
  });
  await app.initialize();
  await app.playTrack();
  app.audio.currentTime = 59;
  app.audio.ended = true;
  await app.audio.dispatch('ended');
  assert.equal(app.fetchCalls.filter((call) => call.options.method === 'PUT').length, 0,
    'ending while the progress store is unavailable does not write an empty state');

  await app.elements.get('#retry-state').dispatch('click');
  const writes = app.fetchCalls.filter((call) => call.options.method === 'PUT');
  assert.equal(writes.length, 1, 'completion is saved only after the remote state reload succeeds');
  const finalState = JSON.parse(writes[0].options.body);
  assert.equal(finalState.items['podcaster-test:Book.m4b'].positionSeconds, 0,
    'the completed local playback resets only the active track position');
  assert.equal(finalState.items['podcaster-test:Book.m4b'].bookmarks[0].note, 'keep current-book bookmark');
  assert.equal(finalState.items['podcaster-test:Other.m4b'].positionSeconds, 41);
  assert.equal(finalState.items['podcaster-test:Other.m4b'].bookmarks[0].note, 'keep other book');
});

test('Podcaster merges completions for multiple tracks after an offline state load', async () => {
  const serverState = {
    items: {
      'podcaster-test:A.m4b': { positionSeconds: 30, updatedAt: 123, bookmarks: [{ positionSeconds: 12, note: 'A' }] },
      'podcaster-test:B.m4b': { positionSeconds: 40, updatedAt: 124, bookmarks: [{ positionSeconds: 13, note: 'B' }] },
      'podcaster-test:Other.m4b': { positionSeconds: 22, updatedAt: 125, bookmarks: [] },
    },
  };
  let stateReads = 0;
  const app = podcasterHarness({
    files: ['A.m4b', 'B.m4b'],
    onStateLoad: ({ response }) => ++stateReads === 1 ? response(503) : response(200, serverState),
  });
  await app.initialize();
  for (const index of [0, 1]) {
    await app.playTrack(index);
    app.audio.currentTime = 59;
    app.audio.ended = true;
    await app.audio.dispatch('ended');
  }
  assert.equal(app.fetchCalls.filter((call) => call.options.method === 'PUT').length, 0);
  await app.elements.get('#retry-state').dispatch('click');
  const writes = app.fetchCalls.filter((call) => call.options.method === 'PUT');
  assert.equal(writes.length, 1);
  const items = JSON.parse(writes[0].options.body).items;
  assert.equal(items['podcaster-test:A.m4b'].positionSeconds, 0);
  assert.equal(items['podcaster-test:B.m4b'].positionSeconds, 0);
  assert.equal(items['podcaster-test:A.m4b'].bookmarks[0].note, 'A');
  assert.equal(items['podcaster-test:B.m4b'].bookmarks[0].note, 'B');
  assert.equal(items['podcaster-test:Other.m4b'].positionSeconds, 22);
});

test('Wiki renders Markdown as text nodes and uses only documented file/grant/save APIs', () => {
  const source = read('peergos-wiki/assets/js/app.js');
  assert.match(source, /window\.WikiMarkdownPreview\s*=\s*Object\.freeze\(/);
  assert.match(source, /MAX_PREVIEW_CHARACTERS\s*=\s*100000/);
  assert.doesNotMatch(source, /\.innerHTML\s*=/);
  assert.match(source, /configuredApiBase\.replace\(\/\\\/\+\$\/, ''\) \|\| '\/peergos-api\/v0'/);
  assert.match(source, /\$\{API\}\/grants\//);
  assert.match(source, /const query = write \? '\?persist=true&write=true' : '\?persist=true'/);
  assert.match(source, /\$\{API\}\/folders\/\$\{query\}/);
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
  const source = comicReaderAppSource();
  assert.match(source, /configuredApiBase\.replace\(\/\\\/\+\$\/, ''\) \|\| '\/peergos-api\/v0'/);
  assert.match(source, /\$\{API\}\/file-picker\/\?extension=cbz%2Czip/);
  assert.match(source, /\$\{API\}\/data\/comics-progress\.json/);
  assert.match(source, /localeCompare\(b\.name, undefined, \{ numeric: true/);
  assert.match(source, /state\.mode === 'double'/);
  assert.match(source, /state\.mode === 'vertical'/);
  assert.match(source, /state\.direction === 'rtl'/);
  const html = read('peergos-comic-reader/assets/index.html');
  for (const mode of ['single', 'double', 'vertical']) assert.match(html, new RegExp(`value=["']${mode}["']`));
  assert.equal(ComicReaderResourceBudget.HARD_CAPS.maxArchiveBytes, 150 * 1024 * 1024,
    'the resource helper retains the absolute 150 MiB compressed archive ceiling');
  assert.equal(ComicReaderResourceBudget.HARD_CAPS.maxUncompressedBytes, 500 * 1024 * 1024,
    'the resource helper retains the absolute decompressed ceiling');
  assert.match(source, /RESOURCE_PROFILE\.maxArchiveBytes/,
    'archive admission uses the selected profile limit');
  assert.match(source, /RESOURCE_BUDGET\.readResponseLimited/,
    'archive loading uses the bounded streaming reader');
  assert.doesNotMatch(source, /result\.arrayBuffer\(/,
    'archive loading has no unbounded arrayBuffer fallback');
  assert.match(source, /RESOURCE_PROFILE\.maxUncompressedBytes/,
    'estimated and actual extraction remain bounded by the selected profile');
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
  assert.match(source, /\$\{API_BASE\}\/data\/calendar\.json/);
  assert.match(source, /\$\{API_BASE\}\/file-picker\/\?extension=ics/);
  assert.match(source, /\$\{API_BASE\}\/save\/calendar\.ics/);
  assert.doesNotMatch(source, /\/peergos-api\/v0\/[^'"`]*caldav/i);
  assert.match(source, /new window\.FullCalendar\.Calendar/);
  assert.match(source, /function parseICS\(text\)/);
  assert.match(source, /function serializeICS\(items(?:,|\))/);
  assert.match(source, /DTSTART;VALUE=DATE/);
  assert.match(source, /DTEND;VALUE=DATE/);
  assert.match(source, /type = allDay \? 'date' : 'datetime-local'/);
});

test('Agenda exposes an accessible named color palette matching its fixed CSS3 allowlist', () => {
  assert.equal(calendarColorModule.DEFAULT_EVENT_COLOR, 'teal');
  assert.deepEqual(Array.from(calendarColorModule.EVENT_COLOR_OPTIONS, ({ value }) => value), [
    'navy', 'firebrick', 'darkgreen', 'darkmagenta', 'teal', 'saddlebrown',
  ]);

  const html = calendarIndexHtml();
  const selectTag = htmlTagById(html, 'select', 'event-color');
  assert.ok(selectTag, 'event editor has a native color selector');
  const descriptionId = htmlAttribute(selectTag, 'aria-describedby');
  assert.ok(descriptionId, 'the selector is associated with accessible help text');
  assert.match(html, new RegExp(`<[^>]+\\bid=["']${descriptionId}["']`), 'the referenced help text exists');
  const start = html.indexOf(selectTag);
  const end = html.indexOf('</select>', start);
  assert.ok(end > start, 'the color selector has a closing tag');
  const optionHtml = html.slice(start, end);
  const options = Array.from(optionHtml.matchAll(/<option\b[^>]*\bvalue=["']([^"']+)["'][^>]*>([^<]*)<\/option>/gi),
    (match) => ({ value: match[1], label: match[2].trim() }));
  assert.deepEqual(options.map(({ value }) => value).sort(),
    Array.from(calendarColorModule.EVENT_COLOR_OPTIONS, ({ value }) => value).sort());
  assert.ok(options.every(({ label }) => label.length > 0), 'every color option has a visible name');
  assert.ok(labelTextFor(html, 'event-color'), 'the selector has an explicit visible label');
});

test('Agenda color helper canonicalizes only the six named CSS3 palette values', () => {
  const { DEFAULT_EVENT_COLOR, EVENT_COLOR_OPTIONS, isEventColor, normalizeEventColor } = calendarColorModule;
  for (const { value } of EVENT_COLOR_OPTIONS) {
    assert.equal(isEventColor(value), true);
    assert.equal(normalizeEventColor(value), value);
    assert.equal(normalizeEventColor(value.toUpperCase()), value);
    assert.equal(normalizeEventColor(` ${value} `), value);
  }
  for (const unsafe of [
    undefined, null, 7, {}, '', 'red', '#fff', 'navy;position:fixed',
    'teal;background:url(javascript:alert(1))', 'url(https://attacker.invalid/x)', 'inherit',
  ]) {
    assert.equal(isEventColor(unsafe), false, `unexpectedly accepted ${String(unsafe)}`);
    assert.equal(normalizeEventColor(unsafe), DEFAULT_EVENT_COLOR, `did not use fallback for ${String(unsafe)}`);
  }
});

test('Calendar imports and exports RFC 7986 COLOR while preserving RRULE, RDATE, EXDATE and TZID', () => {
  const api = calendarRecurrenceApi();
  const source = calendarFixture({
    uid: 'color-tz-series',
    tzid: 'America/New_York',
    start: '20260307T090000',
    end: '20260307T100000',
    color: 'NAVY',
    rrule: 'FREQ=DAILY;COUNT=4',
    rdate: '20260312T090000',
    exdate: '20260308T090000',
  });
  const [event] = api.parseICS(source);
  assert.equal(event.color, 'navy', 'imported case-insensitive CSS3 names are canonicalized');

  const exported = api.serializeICS([event]);
  assert.match(exported, /COLOR:navy\r\n/);
  assert.match(exported, /RRULE:FREQ=DAILY;COUNT=4\r\n/);
  assert.match(exported, /RDATE(?:;TZID=America\/New_York)?:20260312T090000/);
  assert.match(exported, /EXDATE(?:;TZID=America\/New_York)?:20260308T090000/);
  assert.match(exported, /DTSTART;TZID=America\/New_York:20260307T090000/);

  const [roundTripped] = api.parseICS(exported);
  assert.equal(roundTripped.color, 'navy');
  assert.deepEqual(Array.from(roundTripped.recurrenceProperties), Array.from(event.recurrenceProperties));
  assert.equal(roundTripped.icalStart, event.icalStart);
  assert.equal(roundTripped.icalEnd, event.icalEnd);
});

test('Agenda editor creates and edits colors through private JSON persistence and ICS export', async () => {
  const harness = calendarEditorHarness();
  await harness.initialize();
  harness.elements.get('new-event').dispatch('click');
  harness.elements.get('event-title').value = 'Planification';
  harness.elements.get('event-start').value = '2026-03-10T10:00';
  harness.elements.get('event-end').value = '2026-03-10T11:00';
  harness.elements.get('event-color').value = 'navy';
  harness.elements.get('event-recurrence').value = 'WEEKLY';
  harness.elements.get('event-form').dispatch('submit');
  await harness.settleWrites();

  let saved = harness.data();
  assert.equal(saved.events.length, 1);
  const created = saved.events[0];
  assert.equal(created.title, 'Planification');
  assert.equal(created.color, 'navy');
  assert.equal(created.rrule, 'FREQ=WEEKLY');
  const createWrite = harness.requests.find((request) => request.url === '/peergos-api/v0/data/calendar.json' && request.method === 'PUT');
  assert.ok(createWrite, 'creating an event writes private JSON');
  assert.deepEqual(JSON.parse(createWrite.body).events.map(({ color }) => color), ['navy'],
    'the PUT body persists the selected allowlisted color');

  const reload = calendarEditorHarness({ stored: saved });
  await reload.initialize();
  reload.calendars[0].options.eventClick({ event: { id: created.id, extendedProps: { sourceId: created.id } } });
  assert.equal(reload.elements.get('event-color').value, 'navy', 'editing restores the stored color');
  reload.elements.get('event-title').value = 'Planification modifiée';
  reload.elements.get('event-color').value = 'firebrick';
  reload.elements.get('event-form').dispatch('submit');
  await reload.settleWrites();

  saved = reload.data();
  assert.equal(saved.events[0].title, 'Planification modifiée');
  assert.equal(saved.events[0].color, 'firebrick');
  assert.equal(saved.events[0].rrule, 'FREQ=WEEKLY', 'editing color preserves recurrence');
  const editWrite = reload.requests.filter((request) => request.url === '/peergos-api/v0/data/calendar.json' && request.method === 'PUT').at(-1);
  assert.deepEqual(JSON.parse(editWrite.body).events.map(({ color }) => color), ['firebrick'],
    'editing sends the new color in the private JSON PUT body');
  reload.elements.get('export-ics').dispatch('click');
  await reload.settleWrites();
  assert.match(reload.exportedICS(), /COLOR:firebrick\r\n/);
  assert.match(reload.exportedICS(), /RRULE:FREQ=WEEKLY\r\n/);

  reload.elements.get('new-event').dispatch('click');
  reload.elements.get('event-title').value = 'Valeur invalide';
  reload.elements.get('event-start').value = '2026-03-11T10:00';
  reload.elements.get('event-end').value = '2026-03-11T11:00';
  reload.elements.get('event-color').value = 'navy;background:url(javascript:alert(1))';
  reload.elements.get('event-form').dispatch('submit');
  await reload.settleWrites();
  assert.equal(reload.data().events[1].color, calendarColorModule.DEFAULT_EVENT_COLOR,
    'the editor falls back safely when a non-allowlisted value is submitted');
  const unsafeWrite = reload.requests.filter((request) => request.url === '/peergos-api/v0/data/calendar.json' && request.method === 'PUT').at(-1);
  assert.deepEqual(JSON.parse(unsafeWrite.body).events.map(({ color }) => color), ['firebrick', 'teal']);
  assert.doesNotMatch(unsafeWrite.body, /javascript:|background:/i, 'untrusted color text never enters the JSON body');
});

test('Agenda imports unknown ICS colors as the safe default and persists only allowlisted colors', async () => {
  const harness = calendarEditorHarness();
  await harness.initialize();
  const input = harness.elements.get('import-file');
  const importedFile = calendarFile(calendarFixture({
    uid: 'unsafe-color', start: '20260310T100000Z', end: '20260310T110000Z',
    color: 'teal;background:url(javascript:alert(1))',
  }));
  await input.dispatch('change', {
    target: {
      files: [importedFile],
    },
  });
  await harness.settleWrites();

  const saved = harness.data();
  assert.equal(saved.events.length, 1);
  assert.equal(saved.events[0].color, calendarColorModule.DEFAULT_EVENT_COLOR);
  assert.equal(calendarColorModule.isEventColor(saved.events[0].color), true);
  const importWrite = harness.requests.filter((request) => request.url === '/peergos-api/v0/data/calendar.json' && request.method === 'PUT').at(-1);
  assert.deepEqual(JSON.parse(importWrite.body).events.map(({ color }) => color), [calendarColorModule.DEFAULT_EVENT_COLOR]);
  assert.doesNotMatch(JSON.stringify(saved), /javascript:|background:/i);
  assert.equal(importedFile.metrics.textCalls, 0, 'local imports stream bytes instead of using an unbounded File.text() read');
});

test('Agenda reads an ICS exactly at the 10 MiB byte cap and rejects the next byte without partial import', async () => {
  const maxImportBytes = 10 * 1024 * 1024;
  const exactFile = calendarFile(calendarICSWithPadding(maxImportBytes));
  const exact = calendarEditorHarness();
  await exact.initialize();
  await exact.elements.get('import-file').dispatch('change', { target: { files: [exactFile] } });
  await exact.settleWrites();
  assert.equal(exact.data().events.length, 1, 'a valid ICS at the exact byte cap is accepted');
  assert.equal(exact.requests.filter((request) => request.method === 'PUT' && request.url.endsWith('/data/calendar.json')).length, 1);
  assert.equal(exactFile.metrics.bytes, maxImportBytes);
  assert.equal(exactFile.metrics.textCalls, 0);

  const overFile = calendarFile(calendarICSWithPadding(maxImportBytes + 1), { fileSize: maxImportBytes });
  const over = calendarEditorHarness({ stored: { events: [calendarStoredEvent('existing')], timezones: [] } });
  await over.initialize();
  const existingVisible = calendarVisibleEvents(over).map(({ id }) => id);
  await over.elements.get('import-file').dispatch('change', { target: { files: [overFile] } });
  await over.settleWrites();
  assert.deepEqual(over.data().events.map(({ id }) => id), ['existing'], 'oversized import keeps persisted state intact');
  assert.deepEqual(calendarVisibleEvents(over).map(({ id }) => id), existingVisible, 'oversized import keeps displayed events intact');
  assert.equal(over.requests.filter((request) => request.method === 'PUT' && request.url.endsWith('/data/calendar.json')).length, 0,
    'no private write is attempted after the streaming byte cap is crossed');
  assert.ok(overFile.metrics.cancelCalls >= 1, 'the oversized file stream is canceled');
  assert.match(over.status(), /limite|taille|volumine|dépasse/i);
});

test('Agenda adapts its ICS boundary to the reported low-memory profile', async () => {
  const profileLimit = 2 * 1024 * 1024;
  const exact = calendarEditorHarness({ deviceMemory: 2 });
  await exact.initialize();
  const acceptedFile = calendarFile(calendarICSWithPadding(profileLimit));
  await exact.elements.get('import-file').dispatch('change', { target: { files: [acceptedFile] } });
  await exact.settleWrites();
  assert.equal(exact.data().events.length, 1, 'a low-memory profile still accepts its exact adaptive boundary');

  const over = calendarEditorHarness({ deviceMemory: 2 });
  await over.initialize();
  const rejectedFile = calendarFile(calendarICSWithPadding(profileLimit + 1), { fileSize: profileLimit });
  await over.elements.get('import-file').dispatch('change', { target: { files: [rejectedFile] } });
  await over.settleWrites();
  assert.equal(over.data().events.length, 0, 'the low-memory profile rejects one byte over its cap');
  assert.equal(over.requests.filter((request) => request.method === 'PUT').length, 0);
  assert.ok(rejectedFile.metrics.cancelCalls >= 1);
});

test('Agenda bounds private JSON by actual UTF-8 bytes, including missing and inaccurate Content-Length', async () => {
  const maxStoreBytes = 1024 * 1024;
  const exactBody = calendarJSONAtByteLength(maxStoreBytes);
  const exact = calendarEditorHarness({ stateBody: exactBody });
  await exact.initialize();
  assert.doesNotMatch(exact.status(), /Chargement du calendrier impossible/);
  assert.equal(exact.responseMetrics[0].bytes, maxStoreBytes, 'an exact-cap store body is completely read');
  assert.equal(exact.responseMetrics[0].jsonCalls, 0, 'the response is never consumed with response.json()');
  assert.equal(exact.responseMetrics[0].textCalls, 0, 'the response is never consumed with response.text()');

  for (const [label, headers] of [
    ['without Content-Length', {}],
    ['with an understated Content-Length', { 'Content-Length': '1' }],
  ]) {
    const body = calendarJSONAtByteLength(maxStoreBytes + 1);
    const harness = calendarEditorHarness({ stateBody: body, stateHeaders: headers });
    await harness.initialize();
    assert.match(harness.status(), /Chargement du calendrier impossible/,
      `${label}: actual streamed bytes enforce the store cap`);
    assert.equal(harness.responseMetrics[0].jsonCalls, 0);
    assert.equal(harness.responseMetrics[0].textCalls, 0);
    assert.ok(harness.responseMetrics[0].cancelCalls >= 1, `${label}: an over-limit stream is canceled`);
    assert.equal(calendarVisibleEvents(harness).length, 0, `${label}: the failed load does not partially publish events`);
    assert.equal(harness.requests.filter((request) => request.method === 'PUT').length, 0, `${label}: a failed load is never saved`);
  }

  const overestimated = calendarEditorHarness({
    stateBody: '{"events":[],"timezones":[]}',
    stateHeaders: { 'Content-Length': String(maxStoreBytes + 1) },
  });
  await overestimated.initialize();
  assert.match(overestimated.status(), /Chargement du calendrier impossible/,
    'an oversized Content-Length is rejected as a precheck');
  assert.equal(overestimated.responseMetrics[0].bytes, 0, 'the body is not read after an oversized Content-Length precheck');
  assert.equal(overestimated.responseMetrics[0].jsonCalls, 0);
  assert.equal(overestimated.requests.filter((request) => request.method === 'PUT').length, 0);
});

test('Agenda rejects invalid UTF-8, malformed or deeply nested JSON, absent streams, and chunk storms', async () => {
  let deep = null;
  for (let depth = 0; depth < 66; depth += 1) deep = { child: deep };
  const cases = [
    ['invalid UTF-8', { stateBody: Uint8Array.from([0x7b, 0x22, 0x78, 0x22, 0x3a, 0xff, 0x7d]) }],
    ['invalid JSON', { stateBody: '{"events":[}' }],
    ['JSON deeper than the bounded parser permits', {
      stateBody: calendarJSONWithEvents([calendarStoredEvent('deep', { arbitrary: deep })]),
    }],
    ['missing response stream', { stateBody: '{"events":[],"timezones":[]}', stateMissingBody: true }],
    ['excessive empty chunks', {
      stateBody: '{"events":[],"timezones":[]}', stateEmptyChunksBeforeData: 8193,
    }],
  ];
  for (const [label, options] of cases) {
    const harness = calendarEditorHarness(options);
    await harness.initialize();
    assert.match(harness.status(), /Chargement du calendrier impossible/, `${label}: the store is rejected`);
    assert.equal(calendarVisibleEvents(harness).length, 0, `${label}: no partial events are published`);
    assert.equal(harness.requests.filter((request) => request.method === 'PUT').length, 0, `${label}: no save is attempted`);
    if (label === 'invalid UTF-8' || label === 'JSON deeper than the bounded parser permits' || label === 'invalid JSON') {
      assert.equal(harness.responseMetrics[0].jsonCalls, 0, `${label}: response.json() is not used`);
      assert.equal(harness.responseMetrics[0].textCalls, 0, `${label}: response.text() is not used`);
    }
    if (label === 'excessive empty chunks') assert.ok(harness.responseMetrics[0].cancelCalls >= 1, 'chunk storm is canceled');
  }

  const invalidLoad = calendarEditorHarness({ stateBody: '{"events":[}' });
  await invalidLoad.initialize();
  invalidLoad.elements.get('new-event').dispatch('click');
  invalidLoad.elements.get('event-title').value = 'Ne pas enregistrer';
  invalidLoad.elements.get('event-start').value = '2026-03-10T10:00';
  invalidLoad.elements.get('event-end').value = '2026-03-10T11:00';
  invalidLoad.elements.get('event-form').dispatch('submit');
  await invalidLoad.settleWrites();
  assert.equal(invalidLoad.requests.filter((request) => request.method === 'PUT').length, 0,
    'user actions after a failed state load cannot issue a write');
  assert.match(invalidLoad.status(), /n’a pas été chargé|Chargement du calendrier impossible/);
});

test('Agenda accepts 10,000 stored events and rejects 10,001 without publishing a prefix', async () => {
  const events = (count) => Array.from({ length: count }, (_, index) => ({
    id: `event-${index}`,
    start: '2026-03-10T10:00:00.000Z',
    end: '2026-03-10T11:00:00.000Z',
  }));
  const accepted = calendarEditorHarness({ stateBody: calendarJSONWithEvents(events(10000)) });
  await accepted.initialize();
  await accepted.waitForCalendarEvents(10000);
  assert.equal(calendarVisibleEvents(accepted).length, 10000, 'the documented event count boundary is inclusive');
  assert.equal(accepted.requests.filter((request) => request.method === 'PUT').length, 0);

  const rejected = calendarEditorHarness({ stateBody: calendarJSONWithEvents(events(10001)) });
  await rejected.initialize();
  assert.match(rejected.status(), /Chargement du calendrier impossible/);
  assert.equal(calendarVisibleEvents(rejected).length, 0, 'event 10,001 does not leave a partially loaded calendar');
  assert.equal(rejected.requests.filter((request) => request.method === 'PUT').length, 0);
});

test('Agenda import over the total event cap is atomic and keeps previously loaded events', async () => {
  const harness = calendarEditorHarness({ stored: { events: [calendarStoredEvent('existing')], timezones: [] } });
  await harness.initialize();
  const before = calendarVisibleEvents(harness).map(({ id }) => id);
  const file = calendarFile(calendarICSWithEvents(10001));
  await harness.elements.get('import-file').dispatch('change', { target: { files: [file] } });
  await harness.settleWrites();
  assert.deepEqual(harness.data().events.map(({ id }) => id), ['existing']);
  assert.deepEqual(calendarVisibleEvents(harness).map(({ id }) => id), before);
  assert.equal(harness.requests.filter((request) => request.method === 'PUT' && request.url.endsWith('/data/calendar.json')).length, 0);
  assert.match(harness.status(), /limite|événement|évènement|volumine|dépasse/i);
});

test('Agenda keeps loaded and visible events unchanged when a bounded import PUT fails', async () => {
  const harness = calendarEditorHarness({
    stored: { events: [calendarStoredEvent('existing')], timezones: [] },
    dataPutStatus: 503,
  });
  await harness.initialize();
  const storedBefore = harness.data().events.map(({ id }) => id);
  const visibleBefore = calendarVisibleEvents(harness).map(({ id }) => id);
  const file = calendarFile(calendarFixture({
    uid: 'not-committed', start: '20260310T120000Z', end: '20260310T130000Z',
  }));
  await harness.elements.get('import-file').dispatch('change', { target: { files: [file] } });
  await harness.settleWrites();
  assert.equal(harness.requests.filter((request) => request.method === 'PUT' && request.url.endsWith('/data/calendar.json')).length, 1,
    'the valid-size candidate reaches the storage endpoint');
  assert.deepEqual(harness.data().events.map(({ id }) => id), storedBefore, 'a failed PUT leaves the stored document untouched');
  assert.deepEqual(calendarVisibleEvents(harness).map(({ id }) => id), visibleBefore, 'a failed PUT does not publish an in-memory prefix');
  assert.match(harness.status(), /Enregistrement impossible|HTTP 503/i);
});

test('Agenda rejects an oversized private store write before PUT and preserves the visible calendar', async () => {
  const description = 'd'.repeat(16 * 1024);
  const file = calendarFile(calendarICSWithEvents(64, description));
  const harness = calendarEditorHarness();
  await harness.initialize();
  await harness.elements.get('import-file').dispatch('change', { target: { files: [file] } });
  await harness.settleWrites();
  assert.equal(harness.data().events.length, 0, 'the stored document is unchanged');
  assert.equal(calendarVisibleEvents(harness).length, 0, 'the visible calendar does not receive a partial import');
  assert.equal(harness.requests.filter((request) => request.method === 'PUT' && request.url.endsWith('/data/calendar.json')).length, 0,
    'serialized state over the one-MiB store limit is rejected before fetch');
  assert.match(harness.status(), /limite|taille|volumine|dépasse/i);
  assert.equal(file.metrics.textCalls, 0);
});

test('Agenda rejects oversized ICS export before calling the Peergos save endpoint', async () => {
  const events = Array.from({ length: 42 }, (_, index) => calendarStoredEvent(`export-${index}`, {
    title: ','.repeat(4096),
    location: ','.repeat(4096),
    description: ','.repeat(16 * 1024),
  }));
  const json = calendarJSONWithEvents(events);
  assert.ok(Buffer.byteLength(json) < 1024 * 1024, 'loaded JSON fixture remains below its one-MiB input cap');
  const harness = calendarEditorHarness({ stateBody: json, deviceMemory: 2 });
  await harness.initialize();
  assert.equal(calendarVisibleEvents(harness).length, 42, 'bounded input state is loaded before export');
  await harness.elements.get('export-ics').dispatch('click');
  await harness.settleWrites();
  assert.equal(harness.requests.filter((request) => request.url.endsWith('/save/calendar.ics') && request.method === 'PUT').length, 0,
    'an expanded ICS body above the output cap is rejected before network I/O');
  assert.equal(harness.exportedICS(), '', 'no truncated or oversized body reaches the save handler');
  assert.match(harness.status(), /limite|taille|volumine|dépasse/i);
});

test('Agenda bounds the Peergos picker response and uses streamed ICS bytes despite Content-Length errors', async () => {
  const pickerBody = JSON.stringify([`/${'a'.repeat(64 * 1024)}.ics`]);
  assert.ok(Buffer.byteLength(pickerBody) > 64 * 1024);
  const oversizedPicker = calendarEditorHarness({ pickerBody, pickerHeaders: { 'Content-Length': String(Buffer.byteLength(pickerBody)) } });
  await oversizedPicker.initialize();
  await oversizedPicker.elements.get('import-drive').dispatch('click');
  assert.match(oversizedPicker.status(), /limite|taille|volumine|dépasse/i);
  assert.equal(oversizedPicker.responseMetrics[1].jsonCalls, 0, 'picker JSON is read only through its bounded stream');
  assert.equal(oversizedPicker.responseMetrics[1].textCalls, 0);
  assert.equal(oversizedPicker.requests.filter((request) => request.url !== '/peergos-api/v0/data/calendar.json').length, 1,
    'an oversized picker reply does not trigger a file fetch');

  const maxImportBytes = 10 * 1024 * 1024;
  const underreportedBody = calendarICSWithPadding(maxImportBytes + 1);
  const underreported = calendarEditorHarness({
    pickerBody: '["/calendar.ics"]',
    fileBody: underreportedBody,
    fileHeaders: { 'Content-Length': '1' },
    fileChunkSize: 64 * 1024,
  });
  await underreported.initialize();
  await underreported.elements.get('import-drive').dispatch('click');
  assert.equal(underreported.requests.filter((request) => request.method === 'PUT').length, 0,
    'an understated Content-Length cannot bypass the actual byte counter');
  assert.ok(underreported.responseMetrics.at(-1).cancelCalls >= 1, 'over-limit streamed Peergos file is canceled');
  assert.equal(underreported.responseMetrics.at(-1).textCalls, 0);

  const overestimated = calendarEditorHarness({
    pickerBody: '["/calendar.ics"]',
    fileBody: calendarFixture({ uid: 'short-file', start: '20260310T100000Z', end: '20260310T110000Z' }),
    fileHeaders: { 'Content-Length': String(maxImportBytes + 1) },
  });
  await overestimated.initialize();
  await overestimated.elements.get('import-drive').dispatch('click');
  assert.equal(overestimated.requests.filter((request) => request.method === 'PUT').length, 0,
    'an oversized declared length is rejected before parsing or persistence');
  assert.equal(overestimated.responseMetrics.at(-1).bytes, 0, 'declared size is checked before consuming file bytes');
});

test('Calendar serializes all-day events as date-only and timed events as UTC iCalendar values', () => {
  const { serializeICS } = calendarRecurrenceApi();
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
  assert.match(serializeICS([{
    id: 'valid-rrule', title: 'Valid', start: '2026-06-01T10:30:00.000Z', end: '2026-06-01T11:30:00.000Z',
    allDay: false, rrule: 'FREQ=WEEKLY;COUNT=4;BYDAY=MO,WE',
  }]), /RRULE:FREQ=WEEKLY;COUNT=4;BYDAY=MO,WE\r\n/);
});

test('Calendar escapes all untrusted text fields and rejects injected or invalid RRULE properties', () => {
  const { serializeICS } = calendarRecurrenceApi();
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

test('Calendar expands every RFC frequency in a requested window', async () => {
  const api = calendarRecurrenceApi();
  const cases = [
    ['SECONDLY', '20260101T100000Z', '20260101T100003Z', 'FREQ=SECONDLY;COUNT=4'],
    ['MINUTELY', '20260101T100000Z', '20260101T100300Z', 'FREQ=MINUTELY;COUNT=4'],
    ['HOURLY', '20260101T100000Z', '20260101T130000Z', 'FREQ=HOURLY;COUNT=4'],
    ['DAILY', '20260101T100000Z', '20260104T100000Z', 'FREQ=DAILY;COUNT=4'],
    ['WEEKLY', '20260105T100000Z', '20260126T100000Z', 'FREQ=WEEKLY;COUNT=4'],
    ['MONTHLY', '20260115T100000Z', '20260415T100000Z', 'FREQ=MONTHLY;COUNT=4'],
    ['YEARLY', '20260115T100000Z', '20290115T100000Z', 'FREQ=YEARLY;COUNT=4'],
  ];
  for (const [frequency, start, end, rrule] of cases) {
    const [item] = api.parseICS(calendarFixture({ uid: frequency, start, end: start.replace(/T\d{6}Z$/, 'T110000Z'), rrule }));
    const expanded = await api.expand(item, new Date('2026-01-01T00:00:00Z'), new Date('2030-01-01T00:00:00Z'));
    assert.equal(expanded.truncated, false, `${frequency} should finish within the test window`);
    assert.equal(expanded.events.length, 4, `${frequency} occurrence count`);
    assert.ok(expanded.events.every((event) => event.extendedProps.sourceId === frequency));
  }
});

test('Calendar honors BY rules, COUNT and UNTIL without dropping occurrences', async () => {
  const api = calendarRecurrenceApi();
  const [byDay] = api.parseICS(calendarFixture({
    uid: 'by-day', start: '20260113T090000Z', end: '20260113T100000Z',
    rrule: 'FREQ=MONTHLY;COUNT=3;BYDAY=2TU',
  }));
  const byDayEvents = await api.expand(byDay, new Date('2026-01-01T00:00:00Z'), new Date('2026-04-01T00:00:00Z'));
  assert.deepEqual(Array.from(byDayEvents.events, (event) => event.start), [
    '2026-01-13T09:00:00.000Z', '2026-02-10T09:00:00.000Z', '2026-03-10T09:00:00.000Z',
  ]);

  const [bySetPos] = api.parseICS(calendarFixture({
    uid: 'set-position', start: '20261130T090000Z', end: '20261130T100000Z',
    rrule: 'FREQ=MONTHLY;COUNT=3;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1',
  }));
  const lastWeekdays = await api.expand(bySetPos, new Date('2026-11-01T00:00:00Z'), new Date('2027-02-01T00:00:00Z'));
  assert.deepEqual(Array.from(lastWeekdays.events, (event) => event.start), [
    '2026-11-30T09:00:00.000Z', '2026-12-31T09:00:00.000Z', '2027-01-29T09:00:00.000Z',
  ]);

  const [until] = api.parseICS(calendarFixture({
    uid: 'until', start: '20260101T090000Z', end: '20260101T100000Z',
    rrule: 'FREQ=DAILY;UNTIL=20260104T090000Z',
  }));
  const throughUntil = await api.expand(until, new Date('2026-01-01T00:00:00Z'), new Date('2026-01-20T00:00:00Z'));
  assert.deepEqual(Array.from(throughUntil.events, (event) => event.start), [
    '2026-01-01T09:00:00.000Z', '2026-01-02T09:00:00.000Z', '2026-01-03T09:00:00.000Z', '2026-01-04T09:00:00.000Z',
  ]);
});

test('Calendar imports, expands and exports RDATE and EXDATE properties', async () => {
  const api = calendarRecurrenceApi();
  const source = calendarFixture({
    uid: 'date-lists', start: '20260601T100000Z', end: '20260601T110000Z',
    rrule: 'FREQ=DAILY;COUNT=4', rdate: '20260607T100000Z', exdate: '20260602T100000Z',
  }).replace('SUMMARY:Recurrence fixture', 'X-ARBITRARY:discard-me\r\nSUMMARY:Recurrence fixture');
  const [item] = api.parseICS(source);
  assert.equal(Object.prototype.hasOwnProperty.call(item, 'icalComponent'), false,
    'arbitrary imported VEVENT properties are not retained as a raw component');
  const expanded = await api.expand(item, new Date('2026-06-01T00:00:00Z'), new Date('2026-06-10T00:00:00Z'));
  assert.deepEqual(Array.from(expanded.events, (event) => event.start), [
    '2026-06-01T10:00:00.000Z', '2026-06-03T10:00:00.000Z', '2026-06-04T10:00:00.000Z', '2026-06-07T10:00:00.000Z',
  ]);
  const exported = api.serializeICS([item]);
  assert.match(exported, /RRULE:FREQ=DAILY;COUNT=4/);
  assert.match(exported, /RDATE:20260607T100000Z/);
  assert.match(exported, /EXDATE:20260602T100000Z/);
  assert.doesNotMatch(exported, /X-ARBITRARY:|discard-me/);
});

test('Calendar keeps all-day date strings and clears imported RRULE, RDATE and EXDATE when recurrence is removed', async () => {
  const api = calendarRecurrenceApi();
  const [allDay] = api.parseICS(calendarFixture({
    uid: 'all-day', allDay: true, start: '20260601', end: '20260602', rrule: 'FREQ=DAILY;COUNT=3',
  }));
  assert.equal(allDay.allDay, true);
  assert.equal(allDay.start, '2026-06-01');
  assert.equal(allDay.end, '2026-06-02');
  assert.equal(api.editorDatesChanged(allDay, true, '2026-06-01', '2026-06-02'), false,
    'unchanged all-day date strings do not appear changed after opening the editor');
  assert.equal(api.editorDatesChanged(allDay, true, '2026-06-02', '2026-06-03'), true);
  const expanded = await api.expand(allDay, new Date('2026-06-01T00:00:00Z'), new Date('2026-06-05T00:00:00Z'));
  assert.deepEqual(Array.from(expanded.events, (event) => [event.start, event.end]), [
    ['2026-06-01', '2026-06-02'], ['2026-06-02', '2026-06-03'], ['2026-06-03', '2026-06-04'],
  ]);
  const allDayICS = api.serializeICS([allDay]);
  assert.match(allDayICS, /DTSTART;VALUE=DATE:20260601/);
  assert.match(allDayICS, /DTEND;VALUE=DATE:20260602/);

  const [recurring] = api.parseICS(calendarFixture({
    uid: 'remove-recurrence', start: '20260601T100000Z', end: '20260601T110000Z',
    rrule: 'FREQ=DAILY;COUNT=3', rdate: '20260610T100000Z', exdate: '20260602T100000Z',
  }));
  const recurrenceState = api.recurrenceForSelection(recurring, '');
  assert.equal(recurrenceState.rrule, '');
  assert.equal(recurrenceState.recurrenceProperties.length, 0);
  const cleared = { ...recurring, ...recurrenceState };
  const clearedICS = api.serializeICS([cleared]);
  assert.doesNotMatch(clearedICS, /RRULE:|RDATE:|EXDATE:/);
});

test('Calendar keeps old series visible in a distant view instead of truncating at 600', async () => {
  const api = calendarRecurrenceApi();
  const [item] = api.parseICS(calendarFixture({
    uid: 'old-series', start: '19900115T100000Z', end: '19900115T110000Z', rrule: 'FREQ=DAILY',
  }));
  const expanded = await api.expand(item, new Date('2026-01-15T00:00:00Z'), new Date('2026-01-17T00:00:00Z'));
  assert.equal(expanded.truncated, false);
  assert.deepEqual(Array.from(expanded.events, (event) => event.start), [
    '2026-01-15T10:00:00.000Z', '2026-01-16T10:00:00.000Z',
  ]);
});

test('Calendar preserves TZID and local wall time across DST, including date exceptions', async () => {
  const api = calendarRecurrenceApi();
  const [item] = api.parseICS(calendarFixture({
    uid: 'dst-series', tzid: 'America/New_York',
    start: '20260307T090000', end: '20260307T100000',
    rrule: 'FREQ=DAILY;COUNT=4', exdate: '20260308T090000', rdate: '20260312T090000',
  }));
  const expanded = await api.expand(item, new Date('2026-03-07T00:00:00Z'), new Date('2026-03-14T00:00:00Z'));
  assert.deepEqual(Array.from(expanded.events, (event) => event.start), [
    '2026-03-07T14:00:00.000Z', '2026-03-09T13:00:00.000Z', '2026-03-10T13:00:00.000Z', '2026-03-12T13:00:00.000Z',
  ]);
  const exported = api.serializeICS([item]);
  assert.match(exported, /TZID=America\/New_York/);
  assert.match(exported, /RDATE(?:;TZID=America\/New_York)?:20260312T090000/);
  assert.match(exported, /EXDATE(?:;TZID=America\/New_York)?:20260308T090000/);
});

test('Calendar bounds dense unbounded recurrence and marks partial expansion explicitly', async () => {
  const api = calendarRecurrenceApi();
  const [item] = api.parseICS(calendarFixture({
    uid: 'dense', start: '20260101T000000Z', end: '20260101T000001Z', rrule: 'FREQ=SECONDLY',
  }));
  let eventLoopTurn = false;
  setTimeout(() => { eventLoopTurn = true; }, 0);
  const expanded = await api.expand(item, new Date('2026-01-01T00:00:00Z'), new Date('2026-01-02T00:00:00Z'), { maxIterations: 20, chunkSize: 5 });
  assert.equal(expanded.truncated, true, 'a limited expansion cannot look complete');
  assert.equal(expanded.iterations, 21, 'the single lookahead is charged to the work budget');
  assert.ok(eventLoopTurn, 'chunking yields to the browser event loop');
  assert.ok(expanded.events.length <= 20);
});

test('Calendar surfaces a visible warning instead of silently presenting truncated results as complete', () => {
  const source = calendarAppSource();
  assert.match(source, /if\s*\(result\.truncated\)\s*rangeWarnings\.push\(/,
    'recurrence truncation contributes a user-visible warning');
  assert.match(source, /if\s*\(mediaResult\.truncated\)\s*rangeWarnings\.push\(/,
    'media-anniversary truncation contributes a user-visible warning');
  assert.match(source, /if\s*\(rangeWarnings\.length\)\s*\{[\s\S]{0,300}status\(`\$\{rangeWarnings\.join\(' '\)\}[\s\S]{0,100}'warning'/,
    'the aggregated range warnings are announced to the user');
  assert.match(source, /limite de calcul pour cette vue/i);
});

test('Calendar yields during large views and discards results after navigation cancellation', async () => {
  const api = calendarRecurrenceApi();
  const [base] = api.parseICS(calendarFixture({
    uid: 'bulk-base', start: '20260101T090000Z', end: '20260101T100000Z',
  }));
  const items = Array.from({ length: 250 }, (_, index) => ({ ...base, id: `bulk-${index}` }));
  let cancelled = false;
  setTimeout(() => { cancelled = true; }, 0);
  const result = await api.expandEvents(items, new Date('2026-01-01T00:00:00Z'), new Date('2026-01-03T00:00:00Z'), {
    isCancelled: () => cancelled,
  });
  assert.equal(result.cancelled, true);
  assert.equal(result.events.length, 0, 'partial rows from an obsolete view are discarded');
  assert.equal(result.iterations, 200);
  assert.match(calendarAppSource(), /if\s*\(result\.cancelled\s*\|\|\s*generation\s*!==\s*refreshGeneration\)\s*return/,
    'refreshCalendar returns before applying an obsolete expansion');
});

test('Calendar distinguishes complete finite series from truncation at exact iteration and occurrence limits', async () => {
  const api = calendarRecurrenceApi();
  const createSeries = (uid, count) => api.parseICS(calendarFixture({
    uid, start: '20260101T090000Z', end: '20260101T100000Z', rrule: `FREQ=DAILY;COUNT=${count}`,
  }))[0];
  const rangeStart = new Date('2026-01-01T00:00:00Z');
  const rangeEnd = new Date('2026-01-20T00:00:00Z');

  const exactOccurrenceLimit = await api.expand(createSeries('exact-occurrences', 4), rangeStart, rangeEnd, {
    maxIterations: 20, maxOccurrences: 4, chunkSize: 2,
  });
  const overOccurrenceLimit = await api.expand(createSeries('over-occurrences', 5), rangeStart, rangeEnd, {
    maxIterations: 20, maxOccurrences: 4, chunkSize: 2,
  });
  assert.equal(exactOccurrenceLimit.events.length, 4);
  assert.equal(exactOccurrenceLimit.truncated, false);
  assert.equal(overOccurrenceLimit.events.length, 4);
  assert.equal(overOccurrenceLimit.truncated, true);

  const exactIterationLimit = await api.expand(createSeries('exact-iterations', 4), rangeStart, rangeEnd, {
    maxIterations: 4, maxOccurrences: 20, chunkSize: 2,
  });
  const overIterationLimit = await api.expand(createSeries('over-iterations', 5), rangeStart, rangeEnd, {
    maxIterations: 4, maxOccurrences: 20, chunkSize: 2,
  });
  assert.equal(exactIterationLimit.events.length, 4);
  assert.equal(exactIterationLimit.truncated, false);
  assert.equal(overIterationLimit.events.length, 4);
  assert.equal(overIterationLimit.truncated, true);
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
  assert.match(source, /const FFMPEG_THREADS = 1/);
  const processMedia = source.match(/async function processMedia\(\) \{([\s\S]*?)\n  \}/)?.[1] || '';
  assert.ok(processMedia, 'the browser processing handler is present');
  assert.match(processMedia, /CLIP_PROCESSING_SUSPENDED_MESSAGE/);
  assert.doesNotMatch(processMedia, /ffmpeg\.exec|readFile\(|exportToPeergos\(|fetch\(/,
    'suspended browser processing cannot run FFmpeg, read output bytes, or export a result');
  assert.match(notices, /workers same-origin/);
});

test('Clip Studio exposes AAC/M4A without removing MP3 or the MP4 operations', () => {
  const html = read('peergos-clip-studio/assets/index.html');
  const options = [...html.matchAll(/<option\b[^>]*value=["']([^"']+)["'][^>]*>([\s\S]*?)<\/option>/gi)]
    .map((match) => ({ value: match[1], label: match[2].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() }));
  assert.ok(options.some((option) => option.value === 'audio-aac' && /AAC/i.test(option.label) && /M4A/i.test(option.label)));
  assert.ok(options.some((option) => option.value === 'audio-mp3' && /MP3/i.test(option.label)));
  assert.ok(options.some((option) => option.value === 'cut-mp4' && /MP4/i.test(option.label)));
  assert.ok(options.some((option) => option.value === 'remux-mp4' && /MP4/i.test(option.label)));
});

test('Clip Studio light theme text meets WCAG AA while dark theme defaults stay scoped', () => {
  const css = read('peergos-clip-studio/assets/css/app.css');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map((match) => ({ selector: match[1].trim(), body: match[2] }));
  const root = cssRuleDeclarations(rules, ':root');
  const body = cssRuleDeclarations(rules, 'body');
  const button = cssRuleDeclarations(rules, '.button');
  const lightTheme = cssRuleDeclarations(rules, 'body[data-theme=light]');
  const lightPanel = cssRuleDeclarations(rules, 'body[data-theme=light] .panel');

  assert.equal(root['--text'], '#e9f0f3');
  assert.equal(root['--bg'], '#0e151b');
  assert.equal(body.color, 'var(--text)');
  assert.equal(button.color, 'var(--text)');
  assert.equal(cssRuleDeclarations(rules, '.secondary').background, '#1b2832');
  assert.equal(cssRuleDeclarations(rules, '.operation-grid label').color, '#bdcbd0');
  assert.equal(cssRuleDeclarations(rules, '.notes p').color, '#aab8bf');
  assert.equal(cssRuleDeclarations(rules, 'footer').color, '#71838d');

  assert.equal(lightPanel.background, '#fff');
  assert.equal(lightTheme['--bg'], '#edf3f4');
  const overrides = [
    ['.secondary', 'body[data-theme=light] .secondary', 'color', 'background', '#19272c', '#e4ecee', '12.82'],
    ['.operation-grid label', 'body[data-theme=light] .operation-grid label', 'color', null, '#354a52', '#fff', '9.32'],
    ['.notes p', 'body[data-theme=light] .notes p', 'color', null, '#42565e', '#fff', '7.71'],
    ['footer', 'body[data-theme=light] footer', 'color', null, '#4c6068', '#edf3f4', '5.89'],
  ];

  for (const [defaultSelector, lightSelector, foregroundProperty, backgroundProperty, expectedForeground, expectedBackground, expectedRatio] of overrides) {
    const defaultCount = rules.filter((rule) => rule.selector === defaultSelector).length;
    assert.equal(defaultCount, 1, `${defaultSelector} keeps one dark-theme default rule`);
    const lightRule = cssRuleDeclarations(rules, lightSelector);
    const foreground = lightRule[foregroundProperty];
    const background = backgroundProperty
      ? lightRule[backgroundProperty]
      : lightSelector === 'body[data-theme=light] footer' ? lightTheme['--bg'] : lightPanel.background;
    assert.equal(foreground, expectedForeground, `${lightSelector} foreground`);
    if (backgroundProperty) assert.equal(background, expectedBackground, `${lightSelector} background`);
    const ratio = wcagContrastRatio(foreground, background);
    assert.ok(ratio >= 4.5, `${lightSelector} contrast ${ratio.toFixed(2)}:1 is below WCAG AA 4.5:1`);
    assert.equal(ratio.toFixed(2), expectedRatio, `${lightSelector} contrast ratio`);
  }
});

test('Clip Studio disables browser processing after source selection and a click reports local ingest', async () => {
  const harness = clipStudioHarness();
  const file = await harness.selectSyntheticSource();
  const process = harness.elements.get('process');
  assert.equal(process.disabled, true, 'the selected source does not enable suspended browser conversion');

  await process.dispatch('click');

  assert.match(harness.elements.get('status').textContent, /suspend/i);
  assert.match(harness.elements.get('status').textContent, /ingest-media\.py/);
  assert.equal(harness.ffmpegInstances.length, 0, 'a click must not instantiate the FFmpeg worker');
  assert.equal(harness.wasmLoadCalls(), 0, 'the local WASM is never loaded');
  assert.equal(file.arrayBufferCalls, 0, 'the selected source is never read for suspended conversion');
  assert.deepEqual(harness.requests, [], 'suspended processing never fetches or saves');
});

test('Clip Studio handler fails closed even when called directly outside disabled UI', async () => {
  const harness = clipStudioHarness();
  const file = await harness.selectSyntheticSource();
  assert.equal(harness.elements.get('process').disabled, true);

  await harness.invokeProcessHandlerDirectly();

  assert.match(harness.elements.get('status').textContent, /suspend/i);
  assert.match(harness.elements.get('status').textContent, /ingest-media\.py/);
  assert.equal(harness.ffmpegInstances.length, 0, 'bypassing the disabled button still cannot create FFmpegStub');
  assert.equal(harness.wasmLoadCalls(), 0);
  assert.equal(file.arrayBufferCalls, 0);
  assert.deepEqual(harness.requests, [], 'the direct call cannot invoke fetch or save');
});

test('Clip Studio rejects oversized local inputs before reading or starting FFmpeg', async () => {
  const defaultCap = clipStudioHarness();
  const tooLarge = await defaultCap.selectSyntheticSource('oversized.mkv', 32 * 1024 * 1024 + 1);
  assert.equal(tooLarge.arrayBufferCalls, 0, 'a rejected File is not loaded into an ArrayBuffer');
  assert.equal(defaultCap.ffmpegInstances.length, 0, 'the WASM worker is not initialized for an oversized input');
  assert.equal(defaultCap.elements.get('process').disabled, true, 'the rejected input is cleared');
  assert.match(defaultCap.elements.get('status').textContent, /32 MiB/);

  const configuredLowerCap = clipStudioHarness({ mediaLimits: { clipInputMaxBytes: 1024 } });
  const lowerRejected = await configuredLowerCap.selectSyntheticSource('over-configured-limit.mp4', 1025);
  assert.equal(lowerRejected.arrayBufferCalls, 0);
  assert.equal(configuredLowerCap.ffmpegInstances.length, 0);

  const attemptedRaise = clipStudioHarness({ mediaLimits: { clipInputMaxBytes: 64 * 1024 * 1024 } });
  const hardCapRejected = await attemptedRaise.selectSyntheticSource('over-hard-limit.mp4', 32 * 1024 * 1024 + 1);
  assert.equal(hardCapRejected.arrayBufferCalls, 0, 'public configuration cannot raise the hard 32 MiB ceiling');
  assert.equal(attemptedRaise.ffmpegInstances.length, 0);
});

test('Clip Studio reads one valid Peergos selection through a chunked, bounded UTF-8 stream', async () => {
  const picker = clipJsonResponse(['/library/film-épisode.mkv'], { contentLength: null, chunkSize: 2 });
  const harness = clipStudioHarness({ pickerResponses: [picker] });

  await harness.elements.get('drive-picker').dispatch('click');

  assert.equal(picker.metrics.jsonCalls, 0, 'file picker never calls Response.json()');
  assert.ok(picker.metrics.chunks > 1, 'the picker body is consumed in multiple chunks');
  assert.equal(harness.requests.length, 2, 'one valid selection triggers one picker GET and one file GET');
  assert.ok(harness.requests[0].url.includes('/file-picker/?extension=mp4,mkv,avi,mov,webm'));
  assert.ok(harness.requests[1].url.endsWith('/library/film-%C3%A9pisode.mkv'));
  assert.match(harness.elements.get('source-name').textContent, /film-épisode\.mkv/);
});

test('Clip Studio keeps the current source on a normal picker cancellation', async () => {
  const harness = clipStudioHarness({ pickerResponses: [clipJsonResponse([])] });
  await harness.selectSyntheticSource('kept-source.mp4');
  const priorSource = harness.elements.get('source-name').textContent;
  const priorKind = harness.elements.get('status').dataset.kind;

  await harness.elements.get('drive-picker').dispatch('click');

  assert.equal(harness.requests.length, 1, 'empty selection performs no file request');
  assert.equal(harness.elements.get('source-name').textContent, priorSource);
  assert.equal(harness.elements.get('status').dataset.kind, priorKind, 'cancellation does not become an error state');
});

test('Clip Studio rejects oversized and malformed picker responses before fetching or replacing the current source', async (t) => {
  const overlongPath = `/library/${'x'.repeat(2048)}.mkv`;
  const deepJson = `${'['.repeat(9)}${JSON.stringify(['/library/book.mkv'])}${']'.repeat(9)}`;
  const tokenHeavy = `[${Array.from({ length: 70 }, (_, index) => JSON.stringify(`/library/${index}.mkv`)).join(',')}]`;
  const hugeGrant = { paths: ['/library/book.mkv'], padding: 'x'.repeat(CLIP_PICKER_CAP_BYTES + 64) };
  const cases = [
    ['sur-déclaration Content-Length', clipJsonResponse(['/library/book.mkv'], { contentLength: CLIP_PICKER_CAP_BYTES + 1 })],
    ['taille réelle sans Content-Length', clipJsonResponse(hugeGrant, { contentLength: null, chunkSize: 8192 })],
    ['taille réelle malgré Content-Length sous-déclaré', clipJsonResponse(hugeGrant, { contentLength: 1, chunkSize: 8192 })],
    ['UTF-8 invalide', clipRawResponse(Uint8Array.of(0xc3, 0x28))],
    ['JSON incomplet', clipJsonResponse('{')],
    ['JSON trop profond', clipJsonResponse(deepJson)],
    ['trop de jetons ou plusieurs sélections', clipJsonResponse(tokenHeavy)],
    ['plusieurs chemins', clipJsonResponse(['/library/one.mkv', '/library/two.mp4'])],
    ['traversée de chemin', clipJsonResponse(['/library/../private.mkv'])],
    ['extension non prise en charge', clipJsonResponse(['/library/document.pdf'])],
    ['chemin trop long', clipJsonResponse([overlongPath])],
    ['body absent', clipJsonResponse([], { missingBody: true })],
    ['rafale de blocs vides', clipJsonResponse([], { emptyChunks: 1025, contentLength: '2' })],
  ];

  for (const [label, picker] of cases) {
    await t.test(label, async () => {
      const harness = clipStudioHarness({ pickerResponses: [picker] });
      await harness.selectSyntheticSource('source-à-conserver.mp4');
      const priorSource = harness.elements.get('source-name').textContent;
      await harness.elements.get('drive-picker').dispatch('click');

      assert.equal(harness.requests.length, 1, `${label}: invalid response must not fetch a selected file`);
      assert.ok(harness.requests[0].url.includes('/file-picker/?extension='));
      assert.equal(harness.elements.get('source-name').textContent, priorSource, `${label}: existing source remains selected`);
      assert.equal(harness.elements.get('status').dataset.kind, 'error');
      assert.equal(picker.metrics.jsonCalls, 0, `${label}: never use Response.json()`);
      if (/sur-déclaration|taille réelle|rafale/.test(label)) {
        assert.ok(picker.metrics.cancelCalls >= 1, `${label}: response is cancelled`);
      }
    });
  }
});

test('active menus expose two routes and historical interfaces retain their original menus', () => {
  assert.equal(globalAppRoutes.length, 8);
  assert.equal(activeAppRoutes.length, 2);
  const activeNavigationScripts = [];
  const historicalNavigationScripts = [];

  for (const currentApp of globalAppRoutes) {
    const app = currentApp.directory;
    // Retired applications remain in the repository as historical sources.
    const active = activeAppRoutes.includes(currentApp);
    const expectedRoutes = active ? activeAppRoutes : globalAppRoutes;
    const html = read(`${app}/assets/index.html`);
    const navMatches = [...html.matchAll(/<nav\b[^>]*data-global-nav[^>]*>[\s\S]*?<\/nav>/gi)];
    assert.equal(navMatches.length, 1, `${app} has exactly one global navigation landmark`);
    const navMarkup = navMatches[0][0];
    const navTag = navMarkup.slice(0, navMarkup.indexOf('>') + 1);
    assert.equal(htmlAttribute(navTag, 'data-app-key'), currentApp.appKey, `${app} identifies its route`);
    assert.ok(htmlAttribute(navTag, 'aria-label')?.trim(), `${app} names its navigation landmark`);

    const detailsMatches = [...navMarkup.matchAll(/<details\b([^>]*)>([\s\S]*?)<\/details>/gi)];
    assert.equal(detailsMatches.length, 1, `${app} has one native, reflowable app menu`);
    assert.match(detailsMatches[0][1], /(?:^|\s)class=["'][^"']*\bglobal-app-menu\b/i);
    assert.match(detailsMatches[0][2], /<summary\b[^>]*>\s*Applications\s*<\/summary>/i,
      `${app} exposes a keyboard-operable native menu summary`);

    const links = [...navMarkup.matchAll(/<a\b(?=[^>]*\bdata-app-link=["']([^"']+)["'])[^>]*>([\s\S]*?)<\/a>/gi)]
      .map((match) => {
        const tag = match[0].slice(0, match[0].indexOf('>') + 1);
        return {
          key: match[1],
          href: htmlAttribute(tag, 'href'),
          current: htmlAttribute(tag, 'aria-current'),
          markup: match[0],
          label: match[2].replace(/<[^>]*>/g, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim(),
        };
      });
    assert.equal(links.length, expectedRoutes.length, `${app} exposes each expected app exactly once`);
    assert.deepEqual([...new Set(links.map((link) => link.key))].sort(),
      expectedRoutes.map((route) => route.appKey).sort(), `${app} app links are unique and complete`);
    for (const route of expectedRoutes) {
      const link = links.find((candidate) => candidate.key === route.appKey);
      assert.equal(link.href, route.href, `${app} link to ${route.appKey} uses its preview route`);
      assert.equal(link.label, route.label, `${app} link to ${route.appKey} has a clear visible name`);
      assert.doesNotMatch(link.markup, /(?:https?:)?\/\//i, `${app} link to ${route.appKey} stays relative`);
      assert.ok(detailsMatches[0][2].includes(link.markup), `${app} keeps ${route.appKey} inside the details menu`);
    }
    assert.equal(links.filter((link) => link.current === 'page').length, 1,
      `${app} marks exactly one menu link as current`);
    const activeLink = links.find((link) => link.current === 'page');
    assert.equal(activeLink.key, currentApp.appKey, `${app} marks the matching menu link current`);

    const currentLabel = navMarkup.match(/<strong\b(?=[^>]*\bdata-current-app\b)(?=[^>]*\baria-current=["']page["'])[^>]*>([\s\S]*?)<\/strong>/i);
    assert.ok(currentLabel, `${app} has a visible current-app label with aria-current=page`);
    assert.ok(currentLabel[1].replace(/<[^>]*>/g, ' ').replace(/&amp;/gi, '&').trim().length,
      `${app} current-app label is not empty`);

    const backTag = htmlTagWithAttribute(navMarkup, 'button', 'data-global-back');
    assert.ok(backTag, `${app} has a native return button`);
    assert.equal(htmlAttribute(backTag, 'type'), 'button', `${app} return button does not submit app forms`);
    assert.ok(htmlAttribute(backTag, 'aria-label')?.trim(), `${app} return button has an accessible name`);
    const backMarkup = navMarkup.match(/<button\b(?=[^>]*\bdata-global-back\b)[^>]*>[\s\S]*?<\/button>/i)?.[0] || '';
    assert.ok(backMarkup.replace(/<[^>]*>/g, ' ').trim(), `${app} return button has visible text`);

    const skipLink = html.match(/<a\b(?=[^>]*\bhref=["']#main["'])[^>]*>([\s\S]*?)<\/a>/i);
    assert.ok(skipLink, `${app} has a keyboard skip link to the main content`);
    assert.ok(skipLink[1].replace(/<[^>]*>/g, ' ').trim());
    const mainTag = htmlTagById(html, 'main', 'main');
    assert.ok(mainTag, `${app} has the skip link's main landmark target`);
    assert.equal(htmlAttribute(mainTag, 'tabindex'), '-1', `${app} main landmark can receive skip-link focus`);

    const navScript = [...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']*global-nav\.js)["'][^>]*>/gi)];
    assert.equal(navScript.length, 1, `${app} loads one local global-navigation controller`);
    assert.doesNotMatch(navScript[0][1], /(?:https?:)?\/\//i, `${app} loads navigation from a relative path`);
    (active ? activeNavigationScripts : historicalNavigationScripts).push(read(`${app}/assets/${navScript[0][1]}`));

    const css = read(`${app}/assets/css/app.css`);
    assert.match(css, /\.global-nav\s*\{/i, `${app} styles the global navigation`);
    assert.match(css, /\.global-nav\s*:focus-visible/i, `${app} provides a visible keyboard focus indicator`);
    assert.match(css, /@media\s*\(max-width:\s*440px\)/i, `${app} has a compact mobile navigation layout`);
  }

  assert.equal(new Set(activeNavigationScripts).size, 1, 'active interfaces share their navigation behavior');
  assert.equal(new Set(historicalNavigationScripts).size, 1, 'historical interfaces retain their navigation behavior');
  for (const source of [...activeNavigationScripts, ...historicalNavigationScripts]) {
    assert.doesNotMatch(source, /https?:\/\//i, 'navigation code contains no hard-coded origin');
  }
});

test('global Back uses same-origin history and falls back home for empty, external, or invalid referrers', async () => {
  const sameOrigin = globalNavHarness({
    historyLength: 2,
    referrer: 'https://preview.guuu.test/apps/kanban/',
  });
  await sameOrigin.clickBack();
  assert.equal(sameOrigin.actions.back, 1, 'same-origin deep-link history is traversed');
  assert.deepEqual(sameOrigin.actions.assigned, []);

  for (const scenario of [
    { name: 'empty history', historyLength: 1, referrer: '' },
    { name: 'zero reported history', historyLength: 0, referrer: '' },
    { name: 'external referrer', historyLength: 5, referrer: 'https://outside.example/path' },
    { name: 'malformed referrer', historyLength: 5, referrer: 'not an absolute URL' },
  ]) {
    const harness = globalNavHarness(scenario);
    await harness.clickBack();
    assert.equal(harness.actions.back, 0, `${scenario.name} does not leave the preview origin`);
    assert.deepEqual(harness.actions.assigned, ['/'], `${scenario.name} returns to Media Center`);
  }
});
