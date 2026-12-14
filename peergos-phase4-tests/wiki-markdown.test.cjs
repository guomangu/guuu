const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const repoRoot = path.resolve(__dirname, '..');
const appPath = process.env.GUUU_WIKI_APP_SOURCE || path.join(repoRoot, 'peergos-wiki/assets/js/app.js');
const htmlPath = process.env.GUUU_WIKI_HTML_SOURCE || path.join(repoRoot, 'peergos-wiki/assets/index.html');

function node(tagName, nodeType = 1, initialText = '') {
  const attributes = new Map();
  const listeners = new Map();
  const element = {
    nodeType,
    tagName: nodeType === 1 ? String(tagName).toUpperCase() : undefined,
    nodeName: nodeType === 1 ? String(tagName).toUpperCase() : nodeType === 3 ? '#text' : '#document-fragment',
    childNodes: [],
    children: [],
    parentNode: null,
    className: '',
    attributes,
    append(...items) {
      for (let item of items) {
        if (typeof item === 'string') item = document.createTextNode(item);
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
    },
    setAttribute(name, value) { attributes.set(String(name).toLowerCase(), String(value)); },
    getAttribute(name) { return attributes.get(String(name).toLowerCase()) ?? null; },
    removeAttribute(name) { attributes.delete(String(name).toLowerCase()); },
    addEventListener(type, callback) {
      const callbacks = listeners.get(type) || [];
      callbacks.push(callback);
      listeners.set(type, callbacks);
    },
    async dispatch(type, event = {}) {
      if (type === 'click' && element.disabled) return;
      let result;
      for (const callback of listeners.get(type) || []) result = await callback({ target: element, ...event });
      return result;
    },
  };
  let text = String(initialText ?? '');
  Object.defineProperty(element, 'textContent', {
    get() { return text + element.childNodes.map((child) => child.textContent).join(''); },
    set(value) {
      text = String(value ?? '');
      for (const child of element.childNodes) child.parentNode = null;
      element.childNodes = [];
      element.children = [];
      if (nodeType === 1 && text) {
        const textNode = node('#text', 3, text);
        text = '';
        textNode.parentNode = element;
        element.childNodes.push(textNode);
      }
    },
  });
  Object.defineProperty(element, 'innerHTML', {
    get() { throw new Error('Tests interdit `innerHTML` pendant le rendu Wiki.'); },
    set() { throw new Error('Tests interdit `innerHTML` pendant le rendu Wiki.'); },
  });
  for (const name of ['href', 'target', 'rel']) {
    Object.defineProperty(element, name, {
      get() { return attributes.get(name) || ''; },
      set(value) { attributes.set(name, String(value)); },
    });
  }
  element.classList = {
    add(...names) {
      element.className = [...new Set(`${element.className} ${names.join(' ')}`.trim().split(/\s+/).filter(Boolean))].join(' ');
    },
    contains(name) { return element.className.split(/\s+/).includes(name); },
  };
  element.contains = (candidate) => element === candidate || element.childNodes.some((child) => child.contains?.(candidate));
  return element;
}

const createdElements = [];
const document = {
  createElement(tagName) {
    const element = node(tagName);
    createdElements.push(element);
    return element;
  },
  createTextNode(value) { return node('#text', 3, value); },
  createDocumentFragment() { return node('#document-fragment', 11); },
  addEventListener() {},
};

function tree(root) {
  const result = [];
  const visit = (item) => {
    result.push(item);
    for (const child of item.childNodes || []) visit(child);
  };
  visit(root);
  return result;
}

function rendererHarness() {
  createdElements.length = 0;
  const window = { PEERGOS_API_BASE: '/peergos-api/v0', addEventListener() {} };
  vm.runInNewContext(fs.readFileSync(appPath, 'utf8'), {
    window,
    document,
    navigator: { language: 'fr' },
    URL,
    URLSearchParams,
    TextDecoder,
    TextEncoder,
    console,
  }, { filename: appPath });
  assert.equal(typeof window.WikiMarkdownPreview?.render, 'function', 'Wiki exposes its DOM renderer for direct tests');
  return { renderer: window.WikiMarkdownPreview, window };
}

function makeStreamResponse(chunks, { contentLength, bodyMode = 'stream', status = 200, jsonBody } = {}) {
  const state = { reads: 0, canceled: false, bodyCanceled: false, released: false };
  let index = 0;
  const reader = {
    async read() {
      state.reads += 1;
      if (index >= chunks.length) return { done: true, value: undefined };
      return { done: false, value: chunks[index++] };
    },
    async cancel() { state.canceled = true; },
    releaseLock() { state.released = true; },
  };
  const headers = new Map();
  if (contentLength !== undefined) headers.set('content-length', String(contentLength));
  const body = bodyMode === 'stream'
    ? { getReader: () => reader, async cancel() { state.bodyCanceled = true; } }
    : bodyMode === 'no-reader'
      ? { async cancel() { state.bodyCanceled = true; } }
      : null;
  return {
    state,
    response: {
      ok: status >= 200 && status < 300,
      status,
      headers: { get(name) { return headers.get(String(name).toLowerCase()) ?? null; } },
      body,
      async text() { throw new Error('Tests interdit `Response.text()` pour les notes.'); },
      async json() { return jsonBody; },
    },
  };
}

function makeJsonResponse(value, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get() { return null; } },
    body: null,
    async json() { return value; },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasksUntil(predicate, message) {
  for (let turn = 0; turn < 32; turn += 1) {
    if (predicate()) return;
    await Promise.resolve();
  }
  assert.ok(predicate(), message);
}

function assertWikiScanActionsDisabled(harness, expected, message = '') {
  for (const selector of ['#choose-folder', '#write-folder', '#refresh']) {
    assert.equal(harness.elements.get(selector).disabled, expected, `${selector} disabled=${expected}${message ? `: ${message}` : ''}`);
  }
}

function byteChunks(bytes, splitOffsets = []) {
  const boundaries = [0, ...splitOffsets.filter((offset) => offset > 0 && offset < bytes.length), bytes.length]
    .sort((left, right) => left - right);
  const chunks = [];
  for (let index = 1; index < boundaries.length; index += 1) {
    chunks.push(bytes.slice(boundaries[index - 1], boundaries[index]));
  }
  return chunks;
}

function makeBoundedJsonResponse(value, options = {}) {
  const { contentLength, targetBytes, rawText, splitOffsets = [], bodyMode = 'stream', status = 200 } = options;
  const encoder = new TextEncoder();
  let text = rawText === undefined ? JSON.stringify(value) : rawText;
  let bytes = encoder.encode(text);
  if (targetBytes !== undefined) {
    assert.ok(bytes.byteLength <= targetBytes, 'JSON payload fits the requested exact response size');
    text += ' '.repeat(targetBytes - bytes.byteLength);
    bytes = encoder.encode(text);
    assert.equal(bytes.byteLength, targetBytes);
  }
  const declaredLength = Object.hasOwn(options, 'contentLength') ? contentLength : bytes.byteLength;
  const stream = makeStreamResponse(byteChunks(bytes, splitOffsets), {
    contentLength: declaredLength,
    bodyMode,
    status,
  });
  stream.state.jsonCalls = 0;
  stream.response.json = async () => {
    stream.state.jsonCalls += 1;
    throw new Error('Une réponse JSON Wiki doit être lue progressivement et avec une limite, jamais via Response.json().');
  };
  return { ...stream, bytes, text };
}

function textAtUtf8ByteLength(byteLength) {
  const prefix = 'Wiki café — ';
  const suffix = '🙂é';
  const fixedBytes = new TextEncoder().encode(prefix + suffix).byteLength;
  assert.ok(byteLength >= fixedBytes);
  const value = `${prefix}${'x'.repeat(byteLength - fixedBytes)}${suffix}`;
  assert.equal(new TextEncoder().encode(value).byteLength, byteLength);
  return value;
}

function editorHarness({ search = '?path=%2Fnotes%2Fexample.md', folderFiles = [], initialText = '# Initial', deviceMemory, fetchHandler, textEncoderClass = TextEncoder, exposeTestInternals = false } = {}) {
  const elements = new Map();
  const documentListeners = new Map();
  const requests = [];
  const prompts = [];
  const tagBySelector = {
    '#markdown': 'textarea', '#preview': 'div', '#save-note': 'button', '#save-as': 'button',
    '#new-note': 'button', '#choose-folder': 'button', '#write-folder': 'button', '#refresh': 'button',
    '#search': 'input', '#file-list': 'ul', '#file-count': 'p', '#status': 'p', '#save-mode': 'p',
    '#background-save-feedback': 'p',
    '#file-pagination': 'nav', '#previous-page': 'button', '#next-page': 'button', '#page-indicator': 'p',
    '#doc-title': 'h1',
  };
  const appDocument = {
    documentElement: { lang: '' },
    addEventListener(type, callback) { documentListeners.set(type, callback); },
    createElement(tagName) { return node(tagName); },
    createTextNode(value) { return node('#text', 3, value); },
    createDocumentFragment() { return node('#document-fragment', 11); },
    querySelector(selector) {
      if (!elements.has(selector)) {
        const element = node(tagBySelector[selector] || 'div');
        element.id = selector.replace(/^#/, '');
        element.value = '';
        element.disabled = false;
        element.hidden = false;
        element.dataset = {};
        element.listeners = new Map();
        element.addEventListener = (type, callback) => {
          const callbacks = element.listeners.get(type) || [];
          callbacks.push(callback);
          element.listeners.set(type, callbacks);
        };
        element.dispatch = async (type, event = {}) => {
          if (type === 'click' && element.disabled) return;
          let result;
          for (const callback of element.listeners.get(type) || []) result = await callback({ target: element, ...event });
          return result;
        };
        elements.set(selector, element);
      }
      return elements.get(selector);
    },
  };
  const window = {
    PEERGOS_API_BASE: '/peergos-api/v0',
    addEventListener() {},
    confirm() { return true; },
    prompt(...args) { prompts.push(args); return 'note.md'; },
  };
  const fetch = async (url, options = {}) => {
    const request = { url: String(url), ...options };
    requests.push(request);
    if (fetchHandler) return fetchHandler(request, { requests, elements });
    if (request.method === 'PUT' || request.method === 'POST') {
      return { ok: true, status: 200, headers: { get() { return null; } }, body: null, async json() { return {}; } };
    }
    if (String(url).split('?')[0] === '/peergos-api/v0/notes') {
      const listing = new TextEncoder().encode(JSON.stringify({ files: folderFiles, subFolders: [] }));
      return makeStreamResponse([listing], { contentLength: listing.byteLength }).response;
    }
    const bytes = new TextEncoder().encode(initialText);
    return makeStreamResponse([bytes], { contentLength: bytes.byteLength }).response;
  };
  const navigator = { language: 'fr' };
  if (deviceMemory !== undefined) navigator.deviceMemory = deviceMemory;
  let appSource = fs.readFileSync(appPath, 'utf8');
  if (exposeTestInternals) {
    const closureEnd = appSource.lastIndexOf('})();');
    assert.notEqual(closureEnd, -1, 'Wiki app remains a single closure for test-only VM instrumentation');
    appSource = `${appSource.slice(0, closureEnd)}window.__wikiTestInternals = { state, loadDirectContext };\n${appSource.slice(closureEnd)}`;
  }
  vm.runInNewContext(appSource, {
    window,
    document: appDocument,
    location: { search },
    navigator,
    URL,
    URLSearchParams,
    TextDecoder,
    TextEncoder: textEncoderClass,
    fetch,
    AbortController,
    console,
  }, { filename: appPath });
  return { appDocument, documentListeners, elements, prompts, requests, window };
}

test('Wiki renders its documented safe Markdown subset with allowlisted DOM elements', () => {
  const { renderer } = rendererHarness();
  const target = node('div');
  renderer.render([
    '# Titre',
    '',
    '- puce avec **gras**, *emphase* et `code`, foo_bar_baz, __constant__ et _nom_',
    '3. élément ordonné',
    '> citation',
    '',
    '```js',
    'const answer = 42 < 50;',
    '```',
    '[HTTP](http://example.test/a) et [HTTPS](https://example.test/b)',
  ].join('\n'), target);

  const elements = tree(target).filter((item) => item.nodeType === 1);
  const names = elements.map((item) => item.tagName);
  const allowed = new Set(['DIV', 'P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'STRONG', 'EM', 'CODE', 'PRE', 'A']);
  assert.ok(names.every((name) => allowed.has(name)), `unexpected DOM element: ${names.find((name) => !allowed.has(name))}`);
  assert.equal(elements.find((item) => item.tagName === 'H1').textContent, 'Titre');
  assert.ok(elements.some((item) => item.tagName === 'UL'));
  const orderedList = elements.find((item) => item.tagName === 'OL');
  assert.ok(orderedList);
  assert.equal(orderedList.getAttribute('start'), '3', 'the ordered list preserves a non-default first number');
  assert.equal(elements.filter((item) => item.tagName === 'LI').length, 2);
  assert.ok(elements.some((item) => item.tagName === 'STRONG' && item.textContent === 'gras'));
  assert.ok(elements.some((item) => item.tagName === 'EM' && item.textContent === 'emphase'));
  assert.equal(elements.filter((item) => item.tagName === 'EM').length, 1, 'underscores remain literal and do not italicize identifiers');
  assert.ok(target.textContent.includes('foo_bar_baz, __constant__ et _nom_'));
  assert.ok(elements.some((item) => item.tagName === 'CODE' && item.textContent === 'code'));
  assert.ok(elements.some((item) => item.tagName === 'BLOCKQUOTE' && item.textContent === 'citation'));
  const fencedCode = elements.find((item) => item.tagName === 'PRE');
  assert.equal(fencedCode.children[0].tagName, 'CODE');
  assert.equal(fencedCode.textContent, 'const answer = 42 < 50;');

  const anchors = elements.filter((item) => item.tagName === 'A');
  assert.deepEqual(anchors.map((item) => item.href), ['http://example.test/a', 'https://example.test/b']);
  for (const anchor of anchors) {
    assert.equal(anchor.target, '_blank');
    assert.equal(anchor.rel, 'noopener noreferrer');
  }
});

test('Wiki note resource profiles use conservative fallbacks and an absolute hard cap', () => {
  const { window } = rendererHarness();
  const budget = window.WikiNoteResourceBudget;
  const MiB = 1024 * 1024;

  assert.ok(Object.isFrozen(budget), 'the profile table is immutable');
  assert.equal(budget.hardMaxBytes, 8 * MiB);
  for (const [deviceMemory, profile, maxBytes] of [
    [undefined, 'unknown', MiB],
    [Number.NaN, 'unknown', MiB],
    [2, 'constrained', MiB],
    [4, 'low', 2 * MiB],
    [8, 'moderate', 4 * MiB],
    [16, 'capable', 8 * MiB],
  ]) {
    const selected = budget.select(deviceMemory);
    assert.equal(selected.profile, profile);
    assert.equal(selected.maxBytes, maxBytes);
  }
});

test('Wiki reads and saves an exact-limit UTF-8 note split inside a multibyte character', async () => {
  const { window } = rendererHarness();
  const limit = window.WikiNoteResourceBudget.select(undefined).maxBytes;
  const source = textAtUtf8ByteLength(limit);
  const bytes = new TextEncoder().encode(source);
  const chunks = byteChunks(bytes, [bytes.byteLength - 5, bytes.byteLength - 3, bytes.byteLength - 1]);
  const streamed = makeStreamResponse(chunks, { contentLength: bytes.byteLength });
  const harness = editorHarness({
    initialText: source,
    fetchHandler(request) {
      if (request.method === 'PUT' || request.method === 'POST') return makeJsonResponse({});
      return streamed.response;
    },
  });

  await harness.documentListeners.get('DOMContentLoaded')();

  const editor = harness.elements.get('#markdown');
  assert.equal(editor.value, source, 'stream decoding preserves multibyte sequences split across chunks');
  assert.equal(streamed.state.canceled, false);
  assert.equal(streamed.state.released, true);
  await harness.elements.get('#save-note').dispatch('click');
  const put = harness.requests.find((request) => request.method === 'PUT');
  assert.ok(put);
  assert.equal(put.body, source, 'the exact byte limit remains editable and saveable without truncation');
});

test('Wiki keeps the normal under-limit Save As POST and preserves complete Markdown', async () => {
  const source = '# Note sûre\n\nTexte café 🙂';
  const harness = editorHarness({
    initialText: source,
    fetchHandler(request) {
      if (request.method === 'POST' || request.method === 'PUT') return makeJsonResponse({});
      const bytes = new TextEncoder().encode(source);
      return makeStreamResponse([bytes], { contentLength: bytes.byteLength }).response;
    },
  });
  await harness.documentListeners.get('DOMContentLoaded')();
  await harness.elements.get('#save-as').dispatch('click');

  const post = harness.requests.find((request) => request.method === 'POST');
  assert.ok(post);
  assert.match(post.url, /\/save\/note\.md$/);
  assert.equal(post.body, source);
  assert.equal(harness.prompts.length, 1);
  assert.equal(harness.elements.get('#markdown').value, source);
});

test('Wiki applies the selected non-default device profile to exact-limit reads', async () => {
  const { window } = rendererHarness();
  const cap = window.WikiNoteResourceBudget.select(4).maxBytes;
  assert.equal(cap, 2 * 1024 * 1024);
  const source = textAtUtf8ByteLength(cap);
  const bytes = new TextEncoder().encode(source);
  const streamed = makeStreamResponse(byteChunks(bytes, [1024 * 1024]), { contentLength: bytes.byteLength });
  const harness = editorHarness({
    deviceMemory: 4,
    initialText: source,
    fetchHandler(request) {
      if (request.method === 'PUT' || request.method === 'POST') return makeJsonResponse({});
      return streamed.response;
    },
  });

  await harness.documentListeners.get('DOMContentLoaded')();
  assert.equal(harness.elements.get('#markdown').value, source);
  assert.equal(streamed.state.canceled, false);
});

test('Wiki enforces actual streamed bytes when Content-Length is absent or under-reports', async () => {
  const { window } = rendererHarness();
  const cap = window.WikiNoteResourceBudget.select(undefined).maxBytes;
  const priorText = 'Note précédente intacte';
  const priorBytes = new TextEncoder().encode(priorText);
  const tooLargeBytes = new Uint8Array(cap + 1).fill(0x61);

  for (const contentLength of ['1', undefined]) {
    const prior = makeStreamResponse([priorBytes], { contentLength: priorBytes.byteLength });
    const oversized = makeStreamResponse(
      byteChunks(tooLargeBytes, [cap]),
      { contentLength },
    );
    const harness = editorHarness({
      search: '?path=%2Fnotes',
      folderFiles: ['prior.md', 'oversized.md'],
      fetchHandler(request) {
        if (request.url === '/peergos-api/v0/notes') return makeBoundedJsonResponse({ files: ['prior.md', 'oversized.md'], subFolders: [] }).response;
        if (request.url.endsWith('/prior.md')) return prior.response;
        if (request.url.endsWith('/oversized.md')) return oversized.response;
        return makeJsonResponse({});
      },
    });

    await harness.documentListeners.get('DOMContentLoaded')();
    const rows = fileListRows(harness.elements.get('#file-list'));
    await rows.find((row) => rowTitle(row) === 'prior.md').children[0].dispatch('click');
    const editor = harness.elements.get('#markdown');
    assert.equal(editor.value, priorText);
    await fileListRows(harness.elements.get('#file-list'))
      .find((row) => rowTitle(row) === 'oversized.md').children[0].dispatch('click');

    assert.equal(oversized.state.canceled, true, 'the response reader is canceled as soon as the true byte cap is exceeded');
    assert.equal(oversized.state.released, true);
    assert.equal(editor.value, priorText, 'overflow never replaces the open note with partial data');
    assert.match(harness.elements.get('#status').textContent, /limite|taille|gros|ressource/i);
    assert.equal(harness.requests.some((request) => request.method === 'PUT' || request.method === 'POST'), false);
  }
});

test('Wiki fails closed when a note response has no usable readable stream', async () => {
  for (const bodyMode of ['none', 'no-reader']) {
    const priorText = 'Garder cette note';
    const priorBytes = new TextEncoder().encode(priorText);
    const prior = makeStreamResponse([priorBytes], { contentLength: priorBytes.byteLength });
    const missing = makeStreamResponse([], { bodyMode });
    const harness = editorHarness({
      search: '?path=%2Fnotes',
      folderFiles: ['prior.md', 'missing-stream.md'],
      fetchHandler(request) {
        if (request.url === '/peergos-api/v0/notes') return makeBoundedJsonResponse({ files: ['prior.md', 'missing-stream.md'], subFolders: [] }).response;
        if (request.url.endsWith('/prior.md')) return prior.response;
        if (request.url.endsWith('/missing-stream.md')) return missing.response;
        return makeJsonResponse({});
      },
    });
    await harness.documentListeners.get('DOMContentLoaded')();
    const rows = fileListRows(harness.elements.get('#file-list'));
    await rows.find((row) => rowTitle(row) === 'prior.md').children[0].dispatch('click');
    const editor = harness.elements.get('#markdown');
    await fileListRows(harness.elements.get('#file-list'))
      .find((row) => rowTitle(row) === 'missing-stream.md').children[0].dispatch('click');

    assert.equal(editor.value, priorText, `${bodyMode}: unusable stream leaves the current note unchanged`);
    assert.match(harness.elements.get('#status').textContent, /flux|stream|lecture|impossible/i);
    assert.equal(harness.requests.some((request) => request.method === 'PUT' || request.method === 'POST'), false);
  }
});

test('Wiki rejects malformed UTF-8 split across chunks and preserves the open note', async () => {
  const priorText = 'Note précédente complète';
  const priorBytes = new TextEncoder().encode(priorText);
  const prior = makeStreamResponse([priorBytes], { contentLength: priorBytes.byteLength });
  // E2 starts a three-byte UTF-8 sequence. The next chunk begins with 28,
  // which is not a continuation byte, so this is malformed across the boundary.
  const malformed = makeStreamResponse(
    [Uint8Array.of(0xE2), Uint8Array.of(0x28, 0xA1)],
    { contentLength: 3 },
  );
  const harness = editorHarness({
    search: '?path=%2Fnotes',
    folderFiles: ['prior.md', 'malformed.md'],
    fetchHandler(request) {
      if (request.url === '/peergos-api/v0/notes') return makeBoundedJsonResponse({ files: ['prior.md', 'malformed.md'], subFolders: [] }).response;
      if (request.url.endsWith('/prior.md')) return prior.response;
      if (request.url.endsWith('/malformed.md')) return malformed.response;
      return makeJsonResponse({});
    },
  });

  await harness.documentListeners.get('DOMContentLoaded')();
  const list = harness.elements.get('#file-list');
  const priorRow = () => fileListRows(list).find((row) => rowTitle(row) === 'prior.md');
  await priorRow().children[0].dispatch('click');
  const editor = harness.elements.get('#markdown');
  assert.equal(editor.value, priorText);
  await fileListRows(list).find((row) => rowTitle(row) === 'malformed.md').children[0].dispatch('click');

  assert.equal(malformed.state.canceled, true, 'the malformed stream is canceled when UTF-8 decoding fails');
  assert.equal(malformed.state.released, true);
  assert.equal(editor.value, priorText, 'no partial text replaces the existing note');
  assert.ok(priorRow().children[0].classList.contains('active'), 'the selected current note remains unchanged');
  assert.match(harness.elements.get('#status').textContent, /flux|stream|utf-?8|lecture|impossible/i);
  assert.equal(harness.requests.some((request) => request.method === 'PUT' || request.method === 'POST'), false);
});

test('Wiki Content-Length over the cap refuses before reading the response body', async () => {
  const { window } = rendererHarness();
  const cap = window.WikiNoteResourceBudget.select(undefined).maxBytes;
  const oversized = makeStreamResponse([new Uint8Array(cap + 1)], { contentLength: cap + 1 });
  const harness = editorHarness({ fetchHandler: () => oversized.response });

  await harness.documentListeners.get('DOMContentLoaded')();

  assert.equal(oversized.state.reads, 0, 'a trustworthy oversized length is rejected before getReader().read()');
  assert.equal(oversized.state.bodyCanceled, true, 'the rejected response body is canceled before reading');
  assert.match(harness.elements.get('#status').textContent, /limite|taille|gros|ressource/i);
  assert.equal(harness.elements.get('#markdown').value, '', 'no body bytes are assigned to the editor');
});

test('Wiki refuses oversized current and Save As writes before any Peergos request', async () => {
  const { window } = rendererHarness();
  const cap = window.WikiNoteResourceBudget.select(undefined).maxBytes;
  const encoderMetrics = { largestInput: 0, calls: 0 };
  class TrackingTextEncoder extends TextEncoder {
    encode(input = '') {
      encoderMetrics.calls += 1;
      encoderMetrics.largestInput = Math.max(encoderMetrics.largestInput, String(input).length);
      return super.encode(input);
    }
  }
  const harness = editorHarness({
    textEncoderClass: TrackingTextEncoder,
    fetchHandler(request) {
      if (request.method === 'PUT' || request.method === 'POST') return makeJsonResponse({});
      const initial = new TextEncoder().encode('Note initiale');
      return makeStreamResponse([initial], { contentLength: initial.byteLength }).response;
    },
  });
  await harness.documentListeners.get('DOMContentLoaded')();
  const editor = harness.elements.get('#markdown');
  const oversizedText = 'é'.repeat(Math.floor(cap / 2) + 1);
  assert.ok(oversizedText.length <= cap, 'the case must pass the cheap character-count guard');
  editor.value = oversizedText;
  await editor.dispatch('input');
  encoderMetrics.calls = 0;
  encoderMetrics.largestInput = 0;
  await harness.elements.get('#save-note').dispatch('click');
  await harness.elements.get('#save-as').dispatch('click');

  assert.equal(harness.requests.some((request) => request.method === 'PUT' || request.method === 'POST'), false,
    'neither write path sends a body over the selected byte cap');
  assert.equal(harness.prompts.length, 0, 'Save As refuses before opening a destination prompt');
  assert.equal(editor.value, oversizedText, 'refusal never truncates the user text');
  assert.equal(harness.elements.get('#save-note').disabled, false, 'the unsaved draft remains available for correction');
  assert.ok(encoderMetrics.calls > 1, 'UTF-8 length is checked incrementally in chunks');
  assert.ok(encoderMetrics.largestInput <= 16384, 'size checking never encodes the whole source into one large byte array');
  assert.match(harness.elements.get('#status').textContent, /limite|taille|gros|ressource/i);
});

test('Wiki keeps raw HTML, event attributes, image syntax and XSS-shaped labels inert text', () => {
  const { renderer } = rendererHarness();
  const target = node('div');
  const rawHtml = '<img src=x onerror=alert(1)><script>alert(1)</script><div onclick="alert(1)">texte</div>';
  const imageSyntax = '![alt](https://images.example.test/pixel.png)';
  const source = `${rawHtml}\n\n${imageSyntax}\n\n[<img src=x onerror=alert(1)>](https://safe.example.test/)\n\n[x" onclick="alert(1)](https://safe.example.test/)`;
  renderer.render(source, target);

  const elements = tree(target).filter((item) => item.nodeType === 1);
  assert.ok(target.textContent.includes(rawHtml));
  assert.ok(target.textContent.includes(imageSyntax), 'unsupported image Markdown remains visible as literal source');
  assert.ok(!elements.some((item) => ['IMG', 'SCRIPT', 'SVG', 'IFRAME'].includes(item.tagName)));
  assert.equal(elements.filter((item) => item.tagName === 'A').length, 2, 'only the two explicit safe Markdown links become anchors');
  assert.ok(elements.every((item) => [...item.attributes.keys()].every((name) => !/^on/i.test(name))));
  assert.ok(elements.slice(1).every((item) => createdElements.includes(item)), 'rendered elements were created through the allowlisted DOM builder');
});

test('Wiki leaves unsafe, malformed and protocol-relative link URLs as source text', () => {
  const { renderer } = rendererHarness();
  const target = node('div');
  const source = [
    '[javascript](javascript:alert(1))',
    '[data](data:text/html,<script>alert(1)</script>)',
    '[relative](//evil.example.test/path)',
    '[control](https://safe.example.test/\u0001payload)',
    '[malformed](https://[broken)',
    '[unclosed](https://safe.example.test/path',
  ].join('\n');
  assert.doesNotThrow(() => renderer.render(source, target));
  const elements = tree(target).filter((item) => item.nodeType === 1);
  assert.equal(elements.filter((item) => item.tagName === 'A').length, 0);
  assert.ok(target.textContent.includes('[javascript](javascript:alert(1))'));
  assert.ok(target.textContent.includes('[relative](//evil.example.test/path)'));
  assert.ok(target.textContent.includes('[control](https://safe.example.test/\u0001payload)'));
  assert.ok(target.textContent.includes('[malformed](https://[broken)'));
  assert.ok(!elements.some((item) => item.tagName === 'IMG'));
});

test('Wiki preserves malformed inline tokens and unclosed code fences without throwing or dropping source', () => {
  const { renderer } = rendererHarness();
  const target = node('div');
  const source = 'Texte **gras sans fermeture et `code sans fermeture\n2 * 3 * 4\n** bold **\n```js\nconst x = 1;';
  assert.doesNotThrow(() => renderer.render(source, target));
  assert.ok(target.textContent.includes('**gras sans fermeture'));
  assert.ok(target.textContent.includes('`code sans fermeture'));
  assert.ok(target.textContent.includes('2 * 3 * 4'));
  assert.ok(target.textContent.includes('** bold **'));
  assert.equal(tree(target).filter((item) => item.nodeType === 1 && ['EM', 'STRONG'].includes(item.tagName)).length, 0,
    'arithmetic asterisks and spaced emphasis delimiters remain literal');
  assert.ok(target.textContent.includes('```js'));
  assert.ok(target.textContent.includes('const x = 1;'));
});

test('Wiki bounds only the preview at 100,000 characters and keeps the editor and saved body complete', async () => {
  const { renderer } = rendererHarness();
  assert.equal(renderer.maxCharacters, 100000);
  const preview = node('div');
  const { appDocument, documentListeners, elements, requests } = editorHarness();
  const initialize = documentListeners.get('DOMContentLoaded');
  assert.equal(typeof initialize, 'function');
  await initialize();

  const editor = elements.get('#markdown');
  const completeSource = 'x'.repeat(100005);
  editor.value = completeSource;
  await editor.dispatch('input');
  renderer.render(editor.value, preview);

  const notice = tree(preview).find((item) => item.nodeType === 1 && item.className === 'preview-truncated');
  assert.ok(notice, 'preview announces that rendering was truncated');
  assert.equal(notice.getAttribute('role'), 'status');
  assert.match(notice.textContent, /texte complet reste disponible/i);
  assert.equal(editor.value, completeSource, 'rendering does not truncate the textarea source');
  const visibleSource = preview.childNodes
    .filter((item) => item.className !== 'preview-truncated')
    .map((item) => item.textContent)
    .join('');
  assert.equal(visibleSource.length, 100000, 'only the first 100,000 source characters are converted');

  await elements.get('#save-note').dispatch('click');
  const save = requests.find((request) => request.method === 'PUT');
  assert.ok(save, 'the authorized direct-file route still issues its normal PUT');
  assert.equal(save.body, completeSource, 'the saved request body preserves the full source, including text beyond the preview cap');
  assert.equal(editor.value, completeSource);
  assert.equal(appDocument.documentElement.lang, 'fr');
});

test('Wiki caps rendered lines and DOM nodes for newline-heavy notes', () => {
  const { renderer } = rendererHarness();
  assert.equal(renderer.maxLines, 2000);
  assert.equal(renderer.maxNodes, 1200);
  const target = node('div');
  const source = '\n'.repeat(100000);

  const stats = renderer.render(source, target);

  assert.ok(stats.linesScanned <= renderer.maxLines, 'line parsing stops at the documented budget');
  assert.ok(stats.nodesAppended <= renderer.maxNodes, 'the renderer never appends more than the total DOM node budget');
  assert.equal(tree(target).length - 1, stats.nodesAppended, 'the reported DOM count matches the constructed tree');
  assert.equal(stats.truncated, true);
  const notice = tree(target).find((item) => item.nodeType === 1 && item.className === 'preview-truncated');
  assert.ok(notice, 'line-budget exhaustion is visible');
  assert.equal(notice.getAttribute('role'), 'status');
  assert.match(notice.textContent, /limite|budget|aperçu/i);
});

test('Wiki caps inline token nodes and preserves the complete source on save', async () => {
  const { renderer } = rendererHarness();
  assert.equal(renderer.maxNodes, 1200);
  const target = node('div');
  const completeSource = '**x**'.repeat(26001);

  const stats = renderer.render(completeSource, target);

  assert.ok(stats.nodesAppended <= renderer.maxNodes, 'inline tokens share the global node budget');
  assert.equal(tree(target).length - 1, stats.nodesAppended, 'the reported node count includes nested inline nodes');
  assert.equal(stats.truncated, true);
  const notice = tree(target).find((item) => item.nodeType === 1 && item.className === 'preview-truncated');
  assert.ok(notice, 'inline-budget exhaustion is visible');
  assert.equal(notice.getAttribute('role'), 'status');

  const { documentListeners, elements, requests } = editorHarness();
  await documentListeners.get('DOMContentLoaded')();
  const editor = elements.get('#markdown');
  editor.value = completeSource;
  await editor.dispatch('input');
  const editorPreview = elements.get('#preview');
  assert.ok(tree(editorPreview).length - 1 <= renderer.maxNodes);
  assert.equal(editor.value, completeSource, 'preview limits never modify textarea contents');

  await elements.get('#save-note').dispatch('click');
  const save = requests.find((request) => request.method === 'PUT');
  assert.ok(save, 'the note continues through the existing save route');
  assert.equal(save.body, completeSource, 'the complete note, including text outside the rendered preview, is saved');
  assert.equal(editor.value, completeSource);
});

function makeWikiFiles(count) {
  return Array.from({ length: count }, (_unused, index) => `note-${String(index + 1).padStart(4, '0')}.md`);
}

function fileListRows(list) {
  return list.children.filter((item) => item.className === 'file-entry');
}

function rowTitle(row) {
  return row.children.find((item) => item.tagName === 'BUTTON')?.textContent;
}

function visibleWikiTitles(harness) {
  const list = harness.elements.get('#file-list');
  return list ? fileListRows(list).map(rowTitle) : [];
}

async function openDirectWikiFolder(folderFiles) {
  const harness = editorHarness({ search: '?path=%2Fnotes', folderFiles });
  const initialize = harness.documentListeners.get('DOMContentLoaded');
  assert.equal(typeof initialize, 'function');
  await initialize();
  return harness;
}

function writableWikiHarness({ files = ['a.md', 'b.md'], noteBodies = {}, handleRequest } = {}) {
  return editorHarness({
    search: '',
    fetchHandler(request) {
      if (request.url === '/peergos-api/v0/grants/') {
        return makeBoundedJsonResponse([{ grantId: 'notes', stale: false, write: true }]).response;
      }
      if (request.url === '/peergos-api/v0/folder/notes/') {
        return makeBoundedJsonResponse({ files, subFolders: [] }).response;
      }
      const controlled = handleRequest?.(request);
      if (controlled !== undefined) return controlled;
      if (request.url.startsWith('/peergos-api/v0/folder/notes/') && request.url.endsWith('.md') && !request.method) {
        const name = decodeURIComponent(request.url.split('/').pop());
        const bytes = new TextEncoder().encode(noteBodies[name] ?? `# ${name}`);
        return makeStreamResponse([bytes], { contentLength: bytes.byteLength }).response;
      }
      return makeJsonResponse({});
    },
  });
}

async function initializeWritableWiki(harness, expectedFiles = ['a.md', 'b.md']) {
  await harness.documentListeners.get('DOMContentLoaded')();
  assert.deepEqual(visibleWikiTitles(harness), expectedFiles);
}

function wikiNoteButton(harness, title) {
  const row = fileListRows(harness.elements.get('#file-list')).find((candidate) => rowTitle(candidate) === title);
  assert.ok(row, `the Wiki file list contains ${title}`);
  return row.children.find((item) => item.tagName === 'BUTTON');
}

function directoryBudget(window, deviceMemory) {
  const budget = window.WikiDirectoryResourceBudget;
  assert.ok(budget, 'Wiki exposes the immutable directory response and scan budget');
  assert.equal(typeof budget.select, 'function');
  const selected = budget.select(deviceMemory);
  const maxResponseBytes = selected.maxResponseBytes ?? budget.maxResponseBytes;
  const maxScanBytes = selected.maxScanBytes ?? budget.maxScanBytes;
  assert.ok(Number.isSafeInteger(maxResponseBytes) && maxResponseBytes > 0);
  assert.ok(Number.isSafeInteger(maxScanBytes) && maxScanBytes >= maxResponseBytes);
  assert.ok(maxResponseBytes <= budget.hardMaxResponseBytes);
  assert.ok(maxScanBytes <= budget.hardMaxScanBytes);
  return { ...budget, ...selected, maxResponseBytes, maxScanBytes };
}

test('Wiki directory budget has a per-response cap, a cumulative scan cap and hard limits', () => {
  const { window } = rendererHarness();
  const profiles = [
    [undefined, 'unknown', 1 * 1024 * 1024],
    [2, 'constrained', 1 * 1024 * 1024],
    [4, 'low', 2 * 1024 * 1024],
    [8, 'moderate', 4 * 1024 * 1024],
    [16, 'capable', 8 * 1024 * 1024],
  ];
  for (const [deviceMemory, profile, maxScanBytes] of profiles) {
    const selected = directoryBudget(window, deviceMemory);
    assert.equal(selected.profile, profile);
    assert.equal(selected.maxResponseBytes, 256 * 1024);
    assert.equal(selected.maxScanBytes, maxScanBytes);
  }
  const budget = directoryBudget(window, undefined);
  assert.equal(budget.maxResponseBytes, 256 * 1024, 'each JSON grants/listing response uses the approved 256 KiB cap');
  assert.equal(budget.hardMaxResponseBytes, 256 * 1024);
  assert.equal(budget.hardMaxScanBytes, 8 * 1024 * 1024);
  assert.ok(Object.isFrozen(window.WikiDirectoryResourceBudget), 'the public budget seam is immutable');
});

test('Wiki accepts a valid folder listing whose streamed JSON is exactly the per-response cap', async () => {
  const { window } = rendererHarness();
  const { maxResponseBytes } = directoryBudget(window, undefined);
  const listing = makeBoundedJsonResponse({ files: ['exact.md'], subFolders: [] }, {
    targetBytes: maxResponseBytes,
    splitOffsets: [1, 8192, maxResponseBytes - 1],
  });
  const harness = editorHarness({
    search: '?path=%2Fnotes',
    fetchHandler(request) {
      if (request.url === '/peergos-api/v0/notes') return listing.response;
      return makeBoundedJsonResponse('# exact').response;
    },
  });

  await harness.documentListeners.get('DOMContentLoaded')();

  assert.deepEqual(visibleWikiTitles(harness), ['exact.md']);
  assert.equal(listing.state.canceled, false);
  assert.equal(listing.state.jsonCalls, 0, 'the successful listing was parsed from the bounded stream');
  assert.ok(listing.state.reads >= 2, 'the exact-limit response was split across stream reads');
});

test('Wiki cancels a listing with oversized Content-Length before reading it', async () => {
  const { window } = rendererHarness();
  const { maxResponseBytes } = directoryBudget(window, undefined);
  const oversized = makeBoundedJsonResponse({ files: ['hidden.md'], subFolders: [] }, {
    contentLength: maxResponseBytes + 1,
  });
  const harness = editorHarness({
    search: '?path=%2Fnotes',
    fetchHandler: () => oversized.response,
  });

  await harness.documentListeners.get('DOMContentLoaded')();

  assert.equal(oversized.state.reads, 0, 'Content-Length is a precheck and avoids reading an already oversized body');
  assert.equal(oversized.state.bodyCanceled, true, 'the rejected response body is canceled immediately');
  assert.equal(oversized.state.jsonCalls, 0);
  assert.deepEqual(visibleWikiTitles(harness), []);
  assert.match(harness.elements.get('#status').textContent, /limite|taille|gros|ressource|budget/i);
});

test('Wiki prechecks oversized grants and folder-picker responses before reading either stream', async () => {
  const { window } = rendererHarness();
  const { maxResponseBytes } = directoryBudget(window, undefined);
  for (const route of ['/peergos-api/v0/grants/', '/peergos-api/v0/folders?persist=true']) {
    const oversized = makeBoundedJsonResponse([{ grantId: 'untrusted', stale: false, write: true }], {
      contentLength: maxResponseBytes + 1,
    });
    const harness = editorHarness({
      search: '?path=%2Fnotes',
      fetchHandler(request) {
        if (request.url === '/peergos-api/v0/notes') return makeBoundedJsonResponse({ files: ['prior.md'], subFolders: [] }).response;
        if (request.url === route) return oversized.response;
        return makeBoundedJsonResponse('# prior').response;
      },
    });
    await harness.documentListeners.get('DOMContentLoaded')();
    assert.deepEqual(visibleWikiTitles(harness), ['prior.md']);

    if (route.endsWith('/grants/')) await harness.elements.get('#refresh').dispatch('click');
    else await harness.elements.get('#choose-folder').dispatch('click');

    assert.equal(oversized.state.reads, 0, `${route}: Content-Length avoids body reads`);
    assert.equal(oversized.state.bodyCanceled, true, `${route}: oversized response body is canceled`);
    assert.equal(oversized.state.jsonCalls, 0);
    assert.deepEqual(visibleWikiTitles(harness), ['prior.md'], `${route}: current catalogue survives the rejected response`);
    assert.match(harness.elements.get('#status').textContent, /limite|taille|gros|ressource|budget/i);
  }
});

test('Wiki enforces actual listing bytes when Content-Length is missing or invalid', async () => {
  const { window } = rendererHarness();
  const { maxResponseBytes } = directoryBudget(window, undefined);
  const tooLarge = { files: ['hidden.md'], subFolders: [] };
  for (const contentLength of [undefined, 'not-a-number']) {
    const oversized = makeBoundedJsonResponse(tooLarge, {
      contentLength,
      targetBytes: maxResponseBytes + 1,
      splitOffsets: [maxResponseBytes],
    });
    const harness = editorHarness({ search: '?path=%2Fnotes', fetchHandler: () => oversized.response });

    await harness.documentListeners.get('DOMContentLoaded')();

    assert.equal(oversized.state.canceled, true, `${String(contentLength)}: runtime byte counting cancels the over-limit response`);
    assert.equal(oversized.state.released, true);
    assert.ok(oversized.state.reads > 0, 'missing or malformed length does not bypass runtime accounting');
    assert.equal(oversized.state.jsonCalls, 0);
    assert.deepEqual(visibleWikiTitles(harness), []);
    assert.match(harness.elements.get('#status').textContent, /limite|taille|gros|ressource|budget/i);
  }
});

test('Wiki reads grants, folder picker and folder listings through bounded JSON streams only', async () => {
  const { window } = rendererHarness();
  const { maxResponseBytes } = directoryBudget(window, undefined);
  const responses = [];
  const exact = (value) => {
    const response = makeBoundedJsonResponse(value, { targetBytes: maxResponseBytes, splitOffsets: [4096] });
    responses.push(response);
    return response.response;
  };
  const harness = editorHarness({
    search: '',
    fetchHandler(request) {
      if (request.url === '/peergos-api/v0/grants/') return exact([{ grantId: 'existing', stale: false, write: true }]);
      if (request.url === '/peergos-api/v0/folders?persist=true') return exact([{ grantId: 'picked', stale: false, write: true }]);
      if (request.url === '/peergos-api/v0/folder/existing/') return exact({ files: ['existing.md'], subFolders: [] });
      if (request.url === '/peergos-api/v0/folder/picked/') return exact({ files: ['picked.md'], subFolders: [] });
      if (request.url.endsWith('.md')) return makeBoundedJsonResponse('# note').response;
      return makeBoundedJsonResponse({}).response;
    },
  });

  await harness.documentListeners.get('DOMContentLoaded')();
  assert.deepEqual(fileListRows(harness.elements.get('#file-list')).map(rowTitle), ['existing.md']);
  await harness.elements.get('#choose-folder').dispatch('click');

  assert.deepEqual(fileListRows(harness.elements.get('#file-list')).map(rowTitle), ['picked.md']);
  assert.equal(responses.length, 4, 'the grants endpoint, picker endpoint and both folder listings were exercised');
  for (const response of responses) {
    assert.equal(response.state.jsonCalls, 0, 'bounded routes never call Response.json()');
    assert.ok(response.state.reads > 0);
    assert.equal(response.state.canceled, false);
  }
});

test('Wiki scan budget is cumulative across listings and preserves the previous direct catalogue and context', async () => {
  const { window } = rendererHarness();
  const { maxResponseBytes, maxScanBytes } = directoryBudget(window, undefined);
  const oldListing = makeBoundedJsonResponse({ files: ['prior.md'], subFolders: [] });
  const scanResponses = [];
  let deepListingCount = 0;
  const harness = editorHarness({
    search: '?path=%2Fnotes',
    exposeTestInternals: true,
    fetchHandler(request) {
      if (request.url === '/peergos-api/v0/notes') return oldListing.response;
      if (request.url.startsWith('/peergos-api/v0/deep')) {
        const index = deepListingCount++;
        const response = makeBoundedJsonResponse({
          files: [],
          subFolders: index + 1 < Math.ceil(maxScanBytes / maxResponseBytes) + 1 ? [`d${index + 1}`] : [],
        }, { targetBytes: maxResponseBytes });
        scanResponses.push(response);
        return response.response;
      }
      return makeBoundedJsonResponse('# prior').response;
    },
  });
  await harness.documentListeners.get('DOMContentLoaded')();
  const internals = harness.window.__wikiTestInternals;
  assert.equal(internals.state.directFolder, '/notes');
  assert.deepEqual(Array.from(internals.state.files, (file) => file.title), ['prior.md']);

  await assert.rejects(internals.loadDirectContext('/deep'), /limite|budget|taille|scan|ressource/i);

  assert.ok(scanResponses.length >= 2, 'the scan fetched several listings before reaching its shared byte budget');
  assert.ok(scanResponses.some((response) => response.state.canceled || response.state.bodyCanceled), 'the response that crosses the aggregate cap is canceled before or during reading');
  assert.ok(scanResponses.reduce((total, response) => total + response.state.reads, 0) > 0);
  assert.equal(internals.state.directFolder, '/notes', 'a failed scan does not switch the active folder context');
  assert.deepEqual(Array.from(internals.state.files, (file) => file.title), ['prior.md'], 'no partial scan replaces the complete prior catalogue');
  assert.deepEqual(visibleWikiTitles(harness), ['prior.md']);
});

test('Wiki rejects malformed JSON and invalid listing shapes without replacing the prior catalogue', async () => {
  const cases = [
    { name: 'malformed JSON', options: { rawText: '{"files":[' } },
    { name: 'invalid listing shape', value: { files: 'not-an-array', subFolders: [] } },
  ];
  for (const scenario of cases) {
    const prior = makeBoundedJsonResponse({ files: ['prior.md'], subFolders: [] });
    const invalid = makeBoundedJsonResponse(scenario.value ?? {}, scenario.options);
    const harness = editorHarness({
      search: '?path=%2Fnotes',
      exposeTestInternals: true,
      fetchHandler(request) {
        if (request.url === '/peergos-api/v0/notes') return prior.response;
        if (request.url === '/peergos-api/v0/broken') return invalid.response;
        return makeBoundedJsonResponse('# prior').response;
      },
    });
    await harness.documentListeners.get('DOMContentLoaded')();
    const internals = harness.window.__wikiTestInternals;
    await assert.rejects(internals.loadDirectContext('/broken'), /JSON|invalide|parse|réponse|listing/i, scenario.name);
    assert.equal(internals.state.directFolder, '/notes', `${scenario.name}: old direct context is preserved`);
    assert.deepEqual(Array.from(internals.state.files, (file) => file.title), ['prior.md'], `${scenario.name}: old catalogue is preserved`);
    assert.deepEqual(visibleWikiTitles(harness), ['prior.md']);
    assert.equal(invalid.state.jsonCalls, 0, `${scenario.name}: response.json() is never used`);
  }
});

test('Wiki fails closed on folder JSON responses without a readable stream and preserves context', async () => {
  for (const bodyMode of ['none', 'no-reader']) {
    const prior = makeBoundedJsonResponse({ files: ['prior.md'], subFolders: [] });
    const unavailable = makeBoundedJsonResponse({ files: [], subFolders: [] }, { bodyMode });
    const harness = editorHarness({
      search: '?path=%2Fnotes',
      exposeTestInternals: true,
      fetchHandler(request) {
        if (request.url === '/peergos-api/v0/notes') return prior.response;
        if (request.url === '/peergos-api/v0/broken') return unavailable.response;
        return makeBoundedJsonResponse('# prior').response;
      },
    });
    await harness.documentListeners.get('DOMContentLoaded')();
    const internals = harness.window.__wikiTestInternals;

    await assert.rejects(internals.loadDirectContext('/broken'), /progressive|lecture|catalogue|indisponible/i);

    assert.equal(internals.state.directFolder, '/notes', `${bodyMode}: old folder context remains active`);
    assert.deepEqual(Array.from(internals.state.files, (file) => file.title), ['prior.md']);
    assert.deepEqual(visibleWikiTitles(harness), ['prior.md']);
    assert.equal(unavailable.state.jsonCalls, 0);
  }
});

test('Wiki refresh commits grants and catalogue only after every bounded grant scan succeeds', async () => {
  const originalGrants = [
    { grantId: 'first', stale: false, write: true },
    { grantId: 'second', stale: false, write: true },
  ];
  const previousEntries = [];
  let failSecondScan = false;
  let firstScanVersion = 0;
  const harness = editorHarness({
    search: '',
    exposeTestInternals: true,
    fetchHandler(request) {
      if (request.url === '/peergos-api/v0/grants/') return makeBoundedJsonResponse(originalGrants).response;
      if (request.url === '/peergos-api/v0/folder/first/') {
        const listing = makeBoundedJsonResponse({ files: [failSecondScan ? 'partial.md' : 'first.md'], subFolders: [] });
        if (!failSecondScan) previousEntries.push(listing);
        else firstScanVersion += 1;
        return listing.response;
      }
      if (request.url === '/peergos-api/v0/folder/second/') {
        if (failSecondScan) {
          const cap = directoryBudget(harness.window, undefined).maxResponseBytes;
          const oversized = makeBoundedJsonResponse({ files: ['broken.md'], subFolders: [] }, {
            targetBytes: cap + 1,
            contentLength: cap + 1,
          });
          previousEntries.push(oversized);
          return oversized.response;
        }
        return makeBoundedJsonResponse({ files: ['second.md'], subFolders: [] }).response;
      }
      if (request.url.endsWith('.md')) return makeBoundedJsonResponse('# note').response;
      return makeBoundedJsonResponse({}).response;
    },
  });
  await harness.documentListeners.get('DOMContentLoaded')();
  assert.deepEqual(fileListRows(harness.elements.get('#file-list')).map(rowTitle), ['first.md', 'second.md']);
  const internals = harness.window.__wikiTestInternals;
  assert.deepEqual(Array.from(internals.state.grants, (grant) => grant.grantId), ['first', 'second']);
  failSecondScan = true;

  await harness.elements.get('#refresh').dispatch('click');

  assert.deepEqual(Array.from(internals.state.grants, (grant) => grant.grantId), ['first', 'second'], 'a failed refresh leaves the previous grants committed');
  assert.deepEqual(Array.from(internals.state.files, (file) => file.title), ['first.md', 'second.md'], 'a failed refresh does not commit an incomplete/partial catalogue');
  assert.deepEqual(fileListRows(harness.elements.get('#file-list')).map(rowTitle), ['first.md', 'second.md']);
  assert.match(harness.elements.get('#status').textContent, /limite|budget|taille|scan|erreur|impossible/i);
  await fileListRows(harness.elements.get('#file-list'))[0].children[0].dispatch('click');
  assert.equal(harness.elements.get('#save-note').disabled, false, 'the previously committed write grant remains usable after a failed refresh');
  assert.ok(previousEntries.every((response) => response.state.jsonCalls === 0));
  assert.equal(firstScanVersion, 1, 'a successful sibling scan ran, but its partial result was not committed');
});

test('Wiki refresh shares the directory cap across grants and preserves direct context on overflow', async () => {
  const previousGrants = [
    { grantId: 'old-first', stale: false, write: true },
    { grantId: 'old-second', stale: false, write: true },
  ];
  const overflowGrants = [
    { grantId: 'wide', stale: false, write: true },
    { grantId: 'later', stale: false, write: true },
  ];
  const childFolders = Array.from({ length: 799 }, (_unused, index) => `child-${String(index + 1).padStart(3, '0')}`);
  const requestsByMode = { previous: [], overflow: [] };
  let mode = 'previous';
  const harness = editorHarness({
    search: '?path=%2Fold-folder',
    exposeTestInternals: true,
    fetchHandler(request) {
      const record = (value) => {
        const bounded = makeBoundedJsonResponse(value);
        assert.ok(bounded.bytes.byteLength <= 256 * 1024, 'each synthetic response fits the per-response Wiki cap');
        if (mode === 'overflow') requestsByMode.overflow.push(bounded.bytes.byteLength);
        return bounded.response;
      };
      if (request.url === '/peergos-api/v0/grants/') return record(mode === 'previous' ? previousGrants : overflowGrants);
      if (request.url === '/peergos-api/v0/old-folder') return record({ files: ['prior-folder.md'], subFolders: [] });
      const grantId = request.url.match(/^\/peergos-api\/v0\/folder\/([^/]+)\//)?.[1];
      if (mode === 'previous') {
        if (grantId === 'old-first') return record({ files: ['old-first.md'], subFolders: [] });
        if (grantId === 'old-second') return record({ files: ['old-second.md'], subFolders: [] });
      } else {
        if (grantId === 'wide' && request.url === '/peergos-api/v0/folder/wide/') {
          return record({ files: [], subFolders: childFolders });
        }
        if (grantId === 'wide') return record({ files: [], subFolders: [] });
        if (grantId === 'later') return record({ files: ['must-not-be-read.md'], subFolders: [] });
      }
      return record({ files: [], subFolders: [] });
    },
  });

  await harness.documentListeners.get('DOMContentLoaded')();
  const internals = harness.window.__wikiTestInternals;
  assert.equal(internals.state.directFolder, '/old-folder');
  await harness.elements.get('#refresh').dispatch('click');
  assert.deepEqual(Array.from(internals.state.grants, (grant) => grant.grantId), ['old-first', 'old-second']);
  assert.deepEqual(Array.from(internals.state.files, (file) => file.title), ['old-first.md', 'old-second.md']);

  mode = 'overflow';
  const requestStart = harness.requests.length;
  await harness.elements.get('#refresh').dispatch('click');

  const scanRequests = harness.requests.slice(requestStart).filter((request) => request.url.includes('/folder/'));
  assert.equal(scanRequests.length, 800, 'the first root and 799 children consume exactly the global directory budget');
  assert.ok(scanRequests.every((request) => !request.url.startsWith('/peergos-api/v0/folder/later/')),
    'the 801st directory is rejected before a request is made');
  assert.ok(requestsByMode.overflow.reduce((sum, size) => sum + size, 0) < 1024 * 1024,
    'the fixture remains below the conservative 1 MiB cumulative response budget');
  assert.deepEqual(Array.from(internals.state.grants, (grant) => grant.grantId), ['old-first', 'old-second'],
    'a failed global scan retains the previous grants');
  assert.deepEqual(Array.from(internals.state.files, (file) => file.title), ['old-first.md', 'old-second.md'],
    'a failed global scan retains the complete prior catalogue');
  assert.deepEqual(visibleWikiTitles(harness), ['old-first.md', 'old-second.md']);
  assert.equal(internals.state.directFolder, '/old-folder', 'the prior direct-folder context is unchanged');
  assert.match(harness.elements.get('#status').textContent, /nombre maximal de dossiers/i);
});

test('Wiki refresh accepts exactly 4,000 notes and rejects the 4,001st without publishing a partial scan', async () => {
  const oldGrants = [{ grantId: 'old', stale: false, write: true }];
  const targetGrants = [
    { grantId: 'first', stale: false, write: true },
    { grantId: 'second', stale: false, write: true },
  ];
  const exactFiles = {
    first: Array.from({ length: 2000 }, (_unused, index) => `first-${String(index + 1).padStart(4, '0')}.md`),
    second: Array.from({ length: 2000 }, (_unused, index) => `second-${String(index + 1).padStart(4, '0')}.md`),
  };
  let mode = 'old';
  const responseBytes = [];
  const harness = editorHarness({
    search: '',
    exposeTestInternals: true,
    fetchHandler(request) {
      const record = (value) => {
        const bounded = makeBoundedJsonResponse(value);
        assert.ok(bounded.bytes.byteLength <= 256 * 1024, 'each synthetic response fits the per-response Wiki cap');
        responseBytes.push(bounded.bytes.byteLength);
        return bounded.response;
      };
      if (request.url === '/peergos-api/v0/grants/') return record(mode === 'old' ? oldGrants : targetGrants);
      if (request.url === '/peergos-api/v0/folder/old/') return record({ files: ['old.md'], subFolders: [] });
      const grantId = request.url.match(/^\/peergos-api\/v0\/folder\/([^/]+)\//)?.[1];
      if (grantId === 'first') return record({ files: exactFiles.first, subFolders: [] });
      if (grantId === 'second') {
        const secondFiles = mode === 'overflow' ? [...exactFiles.second, 'second-2001.md'] : exactFiles.second;
        return record({ files: secondFiles, subFolders: [] });
      }
      return record({ files: [], subFolders: [] });
    },
  });

  await harness.documentListeners.get('DOMContentLoaded')();
  const internals = harness.window.__wikiTestInternals;
  assert.deepEqual(Array.from(internals.state.files, (file) => file.title), ['old.md']);

  mode = 'exact';
  responseBytes.length = 0;
  await harness.elements.get('#refresh').dispatch('click');
  assert.equal(internals.state.files.length, 4000, 'the global cap itself is inclusive');
  assert.deepEqual(Array.from(internals.state.grants, (grant) => grant.grantId), ['first', 'second']);
  assert.equal(internals.state.files.at(-1).title, 'second-2000.md');
  assert.ok(responseBytes.reduce((sum, size) => sum + size, 0) < 1024 * 1024,
    'the exact-cap fixtures remain below the conservative 1 MiB cumulative response budget');
  const committedTitles = Array.from(internals.state.files, (file) => file.title);
  const committedVisibleTitles = visibleWikiTitles(harness);

  mode = 'overflow';
  responseBytes.length = 0;
  const requestStart = harness.requests.length;
  await harness.elements.get('#refresh').dispatch('click');

  const overflowFolderRequests = harness.requests.slice(requestStart).filter((request) => request.url.includes('/folder/'));
  assert.equal(overflowFolderRequests.length, 2, 'the 4,001st item is rejected while processing the second bounded listing');
  assert.ok(responseBytes.reduce((sum, size) => sum + size, 0) < 1024 * 1024,
    'the overflow fixtures remain below the conservative 1 MiB cumulative response budget');
  assert.deepEqual(Array.from(internals.state.grants, (grant) => grant.grantId), ['first', 'second'],
    'overflow retains the previously committed grant list');
  assert.deepEqual(Array.from(internals.state.files, (file) => file.title), committedTitles,
    'overflow does not publish an extra or partial file');
  assert.deepEqual(visibleWikiTitles(harness), committedVisibleTitles,
    'the rendered catalogue remains at the last successful refresh');
  assert.match(harness.elements.get('#status').textContent, /nombre maximal de notes/i);
});

test('Wiki paginates 4,000 notes and keeps the rendered list DOM strictly bounded', async () => {
  const { elements } = await openDirectWikiFolder(makeWikiFiles(4000));
  const list = elements.get('#file-list');
  const previous = elements.get('#previous-page');
  const next = elements.get('#next-page');
  const pagination = elements.get('#file-pagination');
  const indicator = elements.get('#page-indicator');
  const rows = fileListRows(list);

  assert.equal(rows.length, 50, 'only one page of 50 notes is rendered');
  assert.deepEqual(rows.slice(0, 3).map(rowTitle), ['note-0001.md', 'note-0002.md', 'note-0003.md']);
  assert.deepEqual(rows.slice(-2).map(rowTitle), ['note-0049.md', 'note-0050.md']);
  assert.ok(tree(list).length - 1 <= 151, 'ul + 50 li + 50 buttons + 50 text nodes stay within 151 nodes');
  assert.equal(pagination.hidden, false);
  assert.equal(previous.tagName, 'BUTTON');
  assert.equal(next.tagName, 'BUTTON');
  const html = fs.readFileSync(htmlPath, 'utf8');
  assert.match(html, /<nav\b(?=[^>]*\bid="file-pagination")(?=[^>]*\baria-label="[^"]+")[^>]*>/i,
    'pagination is a labelled navigation landmark');
  assert.match(html, /<button\b(?=[^>]*\bid="previous-page")(?=[^>]*\btype="button")(?=[^>]*\baria-label="[^"]+")(?=[^>]*\baria-controls="file-list")[^>]*>/i);
  assert.match(html, /<button\b(?=[^>]*\bid="next-page")(?=[^>]*\btype="button")(?=[^>]*\baria-label="[^"]+")(?=[^>]*\baria-controls="file-list")[^>]*>/i);
  assert.match(html, /<(?:span|p)\b(?=[^>]*\bid="page-indicator")(?=[^>]*\brole="status")(?=[^>]*\baria-live="polite")[^>]*>/i,
    'page changes have a polite live announcement');
  assert.match(html, /<(?:span|p)\b(?=[^>]*\bid="file-count")(?=[^>]*\brole="status")(?=[^>]*\baria-live="polite")(?=[^>]*\baria-atomic="true")[^>]*>/i,
    'filtered result counts are announced accessibly');
  assert.match(html, /<(?:span|p)\b(?=[^>]*\bid="background-save-feedback")(?=[^>]*\brole="status")(?=[^>]*\baria-live="polite")(?=[^>]*\baria-atomic="true")[^>]*>/i,
    'background write outcomes use a separate polite status region');
  assert.equal(previous.disabled, true, 'the first page disables previous');
  assert.equal(next.disabled, false);
  assert.match(indicator.textContent, /Page\s+1\s+sur\s+80/i);
  assert.match(indicator.textContent, /notes\s+1\s+à\s+50\s+sur\s+4000/i);
  assert.match(elements.get('#file-count').textContent, /^4\s000 notes$/, 'the sidebar reports the indexed-note total');
});

test('Wiki previous and next controls reach the final page and disable at both ends', async () => {
  const { elements } = await openDirectWikiFolder(makeWikiFiles(4000));
  const previous = elements.get('#previous-page');
  const next = elements.get('#next-page');
  const indicator = elements.get('#page-indicator');
  const list = elements.get('#file-list');

  for (let page = 1; page < 80; page += 1) await next.dispatch('click');

  assert.match(indicator.textContent, /Page\s+80\s+sur\s+80/i);
  assert.match(indicator.textContent, /notes\s+3951\s+à\s+4000\s+sur\s+4000/i);
  assert.equal(fileListRows(list).length, 50);
  assert.equal(rowTitle(fileListRows(list)[0]), 'note-3951.md');
  assert.equal(rowTitle(fileListRows(list).at(-1)), 'note-4000.md');
  assert.equal(previous.disabled, false);
  assert.equal(next.disabled, true, 'the last page disables next');

  const lastPageLabel = indicator.textContent;
  await next.dispatch('click');
  assert.equal(indicator.textContent, lastPageLabel, 'a disabled native button cannot advance past the last page');
  await previous.dispatch('click');
  assert.match(indicator.textContent, /Page\s+79\s+sur\s+80/i);
  assert.equal(next.disabled, false);
});

test('Wiki filters across all pages, resets pagination, and handles empty and one-page results', async () => {
  const { elements } = await openDirectWikiFolder(makeWikiFiles(4000));
  const search = elements.get('#search');
  const previous = elements.get('#previous-page');
  const next = elements.get('#next-page');
  const pagination = elements.get('#file-pagination');
  const indicator = elements.get('#page-indicator');
  const list = elements.get('#file-list');

  for (let page = 1; page < 80; page += 1) await next.dispatch('click');
  search.value = 'note-0001';
  await search.dispatch('input');

  const filteredRows = fileListRows(list);
  assert.equal(filteredRows.length, 1, 'a search finds a note on the first page while the user is on the last page');
  assert.deepEqual(filteredRows.map(rowTitle), ['note-0001.md']);
  assert.match(elements.get('#file-count').textContent, /^1 résultat sur 4\s000 notes$/);
  assert.equal(pagination.hidden, true, 'one filtered page hides the page navigation');
  assert.equal(previous.disabled, true);
  assert.equal(next.disabled, true);
  assert.match(indicator.textContent, /Page\s+1\s+sur\s+1/i);
  assert.match(indicator.textContent, /notes\s+1\s+à\s+1\s+sur\s+1/i);

  search.value = 'does-not-exist';
  await search.dispatch('input');
  assert.equal(fileListRows(list).length, 0);
  assert.equal(list.children.length, 1);
  assert.equal(list.children[0].className, 'empty');
  assert.equal(pagination.hidden, true);
  assert.match(elements.get('#file-count').textContent, /^Aucun résultat sur 4\s000 notes$/);
  assert.match(indicator.textContent, /Aucun résultat/i);

  search.value = 'note-0001';
  await search.dispatch('input');
  search.value = '';
  await search.dispatch('input');
  assert.equal(pagination.hidden, false);
  assert.match(indicator.textContent, /Page\s+1\s+sur\s+80/i);
});

test('Wiki preserves the active note across page changes and filters it back into view', async () => {
  const { elements, requests } = await openDirectWikiFolder(makeWikiFiles(120));
  const list = elements.get('#file-list');
  const previous = elements.get('#previous-page');
  const next = elements.get('#next-page');
  const search = elements.get('#search');

  await next.dispatch('click');
  const selected = fileListRows(list)[1];
  assert.equal(rowTitle(selected), 'note-0052.md');
  await selected.children.find((item) => item.tagName === 'BUTTON').dispatch('click');
  assert.ok(fileListRows(list)[1].children[0].classList.contains('active'));
  assert.ok(requests.some((request) => request.url === '/peergos-api/v0/notes/note-0052.md'), 'opening the active note uses the same direct-file route');

  await next.dispatch('click');
  assert.equal(fileListRows(list).some((row) => row.children[0].classList.contains('active')), false, 'a selected note on another page is not misapplied to a different row');
  await previous.dispatch('click');
  assert.equal(rowTitle(fileListRows(list)[1]), 'note-0052.md');
  assert.ok(fileListRows(list)[1].children[0].classList.contains('active'), 'the selected note remains active when its page returns');

  search.value = 'note-0052';
  await search.dispatch('input');
  assert.equal(fileListRows(list).length, 1);
  assert.equal(rowTitle(fileListRows(list)[0]), 'note-0052.md');
  assert.ok(fileListRows(list)[0].children[0].classList.contains('active'), 'filtering the current note preserves its active state');
});

test('Wiki serializes a direct-folder startup scan against refresh and folder selection', async () => {
  const listingGate = deferred();
  const harness = editorHarness({
    search: '?path=%2Fold-folder',
    fetchHandler(request) {
      if (request.url === '/peergos-api/v0/old-folder') return listingGate.promise;
      return makeBoundedJsonResponse({ files: [], subFolders: [] }).response;
    },
  });

  const initializing = harness.documentListeners.get('DOMContentLoaded')();
  assert.equal(harness.requests.length, 1, 'direct-folder initialization starts one listing request');
  assertWikiScanActionsDisabled(harness, true, 'the direct-folder scan is pending');
  assert.match(harness.elements.get('#status').textContent, /scan|indexation|en cours/i,
    'the pending scan state is announced in the existing live status');

  const requestCount = harness.requests.length;
  await harness.elements.get('#refresh').dispatch('click');
  await harness.elements.get('#choose-folder').dispatch('click');
  await harness.elements.get('#write-folder').dispatch('click');
  assert.equal(harness.requests.length, requestCount, 'disabled actions cannot start concurrent grants or listings');

  listingGate.resolve(makeBoundedJsonResponse({ files: ['old.md'], subFolders: [] }).response);
  await initializing;
  assertWikiScanActionsDisabled(harness, false, 'the direct-folder scan completed');
  assert.deepEqual(visibleWikiTitles(harness), ['old.md']);
});

test('Wiki refresh owns the scan lock through all grant listings and releases it after success', async () => {
  const grantsGate = deferred();
  const listingGate = deferred();
  const grants = [{ grantId: 'selected', stale: false, write: true }];
  const harness = editorHarness({
    search: '',
    fetchHandler(request) {
      if (request.url === '/peergos-api/v0/grants/') return grantsGate.promise;
      if (request.url === '/peergos-api/v0/folder/selected/') return listingGate.promise;
      return makeBoundedJsonResponse({}).response;
    },
  });

  const initializing = harness.documentListeners.get('DOMContentLoaded')();
  assert.equal(harness.requests.length, 1, 'startup refresh asks for grants once');
  assertWikiScanActionsDisabled(harness, true, 'the grants response is pending');
  const requestsBeforeBlockedClicks = harness.requests.length;
  await harness.elements.get('#refresh').dispatch('click');
  await harness.elements.get('#choose-folder').dispatch('click');
  await harness.elements.get('#write-folder').dispatch('click');
  assert.equal(harness.requests.length, requestsBeforeBlockedClicks, 'repeat clicks do not create another scan');

  grantsGate.resolve(makeBoundedJsonResponse(grants).response);
  await flushMicrotasksUntil(
    () => harness.requests.some((request) => request.url === '/peergos-api/v0/folder/selected/'),
    'the refresh continues to its folder listing after grants resolve',
  );
  assertWikiScanActionsDisabled(harness, true, 'a grant folder listing is pending');
  listingGate.resolve(makeBoundedJsonResponse({ files: ['selected.md'], subFolders: [] }).response);
  await initializing;

  assertWikiScanActionsDisabled(harness, false, 'the complete refresh succeeded');
  assert.deepEqual(visibleWikiTitles(harness), ['selected.md']);
  assert.deepEqual(harness.requests.map((request) => request.url), [
    '/peergos-api/v0/grants/', '/peergos-api/v0/folder/selected/',
  ]);
});

test('Wiki releases the scan lock when the folder picker is canceled', async () => {
  const pickerGate = deferred();
  const harness = editorHarness({
    search: '?path=%2Fold-folder',
    fetchHandler(request) {
      if (request.url === '/peergos-api/v0/old-folder') {
        return makeBoundedJsonResponse({ files: ['old.md'], subFolders: [] }).response;
      }
      if (request.url === '/peergos-api/v0/folders?persist=true') return pickerGate.promise;
      return makeBoundedJsonResponse({}).response;
    },
  });
  await harness.documentListeners.get('DOMContentLoaded')();
  assertWikiScanActionsDisabled(harness, false);

  const choosing = harness.elements.get('#choose-folder').dispatch('click');
  assertWikiScanActionsDisabled(harness, true, 'the native folder picker is pending');
  const requestCount = harness.requests.length;
  await harness.elements.get('#refresh').dispatch('click');
  await harness.elements.get('#write-folder').dispatch('click');
  assert.equal(harness.requests.length, requestCount, 'other scan actions stay blocked while consent is pending');

  pickerGate.resolve(makeBoundedJsonResponse([]).response);
  await choosing;
  assertWikiScanActionsDisabled(harness, false, 'the picker was canceled');
  assert.deepEqual(visibleWikiTitles(harness), ['old.md'], 'canceling selection keeps the previous catalogue');
  assert.match(harness.elements.get('#status').textContent, /sélection annulée/i);
});

test('Wiki releases the scan lock after a selected grant listing fails without changing the prior catalogue', async () => {
  const listingGate = deferred();
  const harness = editorHarness({
    search: '?path=%2Fold-folder',
    fetchHandler(request) {
      if (request.url === '/peergos-api/v0/old-folder') {
        return makeBoundedJsonResponse({ files: ['old.md'], subFolders: [] }).response;
      }
      if (request.url === '/peergos-api/v0/folders?persist=true&write=true') {
        return makeBoundedJsonResponse([{ grantId: 'new', stale: false, write: true }]).response;
      }
      if (request.url === '/peergos-api/v0/folder/new/') return listingGate.promise;
      return makeBoundedJsonResponse({}).response;
    },
  });
  await harness.documentListeners.get('DOMContentLoaded')();
  const choosing = harness.elements.get('#write-folder').dispatch('click');
  await flushMicrotasksUntil(
    () => harness.requests.some((request) => request.url === '/peergos-api/v0/folder/new/'),
    'the selected grant proceeds to its directory scan',
  );
  assertWikiScanActionsDisabled(harness, true, 'the selected grant directory is pending');
  const requestCount = harness.requests.length;
  await harness.elements.get('#refresh').dispatch('click');
  await harness.elements.get('#choose-folder').dispatch('click');
  assert.equal(harness.requests.length, requestCount, 'a pending selected-grant scan cannot be multiplied');

  listingGate.reject(new Error('synthetic listing failure'));
  await choosing;
  assertWikiScanActionsDisabled(harness, false, 'the selected grant listing failed');
  assert.deepEqual(visibleWikiTitles(harness), ['old.md'], 'a failed grant scan preserves the previous catalogue');
  assert.match(harness.elements.get('#status').textContent, /synthetic listing failure/i);
});

test('Wiki keeps the most recently selected note when older reads resolve later', async () => {
  const firstRead = deferred();
  const secondRead = deferred();
  const harness = writableWikiHarness({
    handleRequest(request) {
      if (request.url.endsWith('/a.md') && !request.method) return firstRead.promise;
      if (request.url.endsWith('/b.md') && !request.method) return secondRead.promise;
    },
  });
  await initializeWritableWiki(harness);

  const openingA = wikiNoteButton(harness, 'a.md').dispatch('click');
  await flushMicrotasksUntil(() => harness.requests.some((request) => request.url.endsWith('/a.md') && !request.method),
    'the first note read has started');
  const firstRequest = harness.requests.find((request) => request.url.endsWith('/a.md') && !request.method);
  assert.ok(firstRequest.signal, 'the note fetch receives an AbortSignal when AbortController is available');

  const openingB = wikiNoteButton(harness, 'b.md').dispatch('click');
  await flushMicrotasksUntil(() => harness.requests.some((request) => request.url.endsWith('/b.md') && !request.method),
    'the newer note read has started');
  assert.equal(firstRequest.signal.aborted, true, 'starting the newer read cancels the older fetch best-effort');

  const secondBytes = new TextEncoder().encode('# B récent');
  secondRead.resolve(makeStreamResponse([secondBytes], { contentLength: secondBytes.byteLength }).response);
  await openingB;
  assert.equal(harness.elements.get('#doc-title').textContent, 'b.md');
  assert.equal(harness.elements.get('#markdown').value, '# B récent');

  // The mock deliberately ignores AbortSignal and returns the old response anyway.
  const firstBytes = new TextEncoder().encode('# A tardif');
  firstRead.resolve(makeStreamResponse([firstBytes], { contentLength: firstBytes.byteLength }).response);
  await openingA;
  assert.equal(harness.elements.get('#doc-title').textContent, 'b.md', 'an obsolete completion cannot switch the current document');
  assert.equal(harness.elements.get('#markdown').value, '# B récent', 'an obsolete response cannot replace newer editor text');
  assert.equal(harness.elements.get('#status').textContent, 'Note ouverte : b.md', 'the obsolete completion does not replace the current status');
});

test('Wiki does not duplicate Save and preserves dirty edits made while the PUT is pending', async () => {
  const putGate = deferred();
  const harness = writableWikiHarness({
    files: ['a.md'],
    noteBodies: { 'a.md': '# Initial' },
    handleRequest(request) {
      if (request.method === 'PUT') return putGate.promise;
    },
  });
  await initializeWritableWiki(harness, ['a.md']);
  await wikiNoteButton(harness, 'a.md').dispatch('click');
  const editor = harness.elements.get('#markdown');
  editor.value = '# Snapshot envoyé';
  await editor.dispatch('input');

  const saving = harness.elements.get('#save-note').dispatch('click');
  await flushMicrotasksUntil(() => harness.requests.some((request) => request.method === 'PUT'), 'the PUT has started');
  const put = harness.requests.find((request) => request.method === 'PUT');
  assert.equal(put.body, '# Snapshot envoyé', 'the request captures the body present when Save began');
  await harness.elements.get('#save-note').dispatch('click');
  assert.equal(harness.requests.filter((request) => request.method === 'PUT').length, 1, 'a repeated click cannot duplicate the write');

  editor.value = '# Modification plus récente';
  await editor.dispatch('input');
  putGate.resolve(makeJsonResponse({}));
  await saving;

  assert.equal(editor.value, '# Modification plus récente', 'the editor remains editable during the write');
  assert.equal(harness.elements.get('#save-note').disabled, false, 'newer edits remain available to save');
  assert.match(harness.elements.get('#save-mode').textContent, /modifications non enregistrées/i,
    'success for an older snapshot does not mark a newer edit clean');
});

test('Wiki does not let a completed PUT for note A alter note B opened meanwhile', async () => {
  const putGate = deferred();
  const harness = writableWikiHarness({
    handleRequest(request) {
      if (request.method === 'PUT' && request.url.endsWith('/a.md')) return putGate.promise;
    },
  });
  await initializeWritableWiki(harness);
  await wikiNoteButton(harness, 'a.md').dispatch('click');
  const editor = harness.elements.get('#markdown');
  editor.value = '# A changed';
  await editor.dispatch('input');
  const savingA = harness.elements.get('#save-note').dispatch('click');
  await flushMicrotasksUntil(() => harness.requests.some((request) => request.method === 'PUT'), 'A’s PUT has started');

  await wikiNoteButton(harness, 'b.md').dispatch('click');
  assert.equal(harness.elements.get('#doc-title').textContent, 'b.md');
  assert.equal(editor.value, '# b.md');
  const statusForB = harness.elements.get('#status').textContent;
  const saveModeForB = harness.elements.get('#save-mode').textContent;
  assert.match(saveModeForB, /écriture autorisée/i,
    'B’s Save mode describes B and is independent of the global write lock');
  assert.equal(harness.elements.get('#save-note').disabled, true, 'the global write lock still prevents a parallel PUT for B');

  putGate.resolve(makeJsonResponse({}));
  await savingA;

  assert.equal(harness.elements.get('#doc-title').textContent, 'b.md');
  assert.equal(editor.value, '# b.md');
  assert.equal(harness.elements.get('#status').textContent, statusForB, 'A’s delayed PUT cannot overwrite B’s status');
  assert.equal(harness.elements.get('#save-mode').textContent, saveModeForB,
    'A’s delayed PUT does not change B’s Save mode');
  assert.equal(harness.elements.get('#save-note').disabled, false, 'Save is available again for the current writable note');
});

test('Wiki keeps note B Save locked without attributing note A’s write to B', async () => {
  const putGate = deferred();
  const harness = writableWikiHarness({
    handleRequest(request) {
      if (request.method === 'PUT' && request.url.endsWith('/a.md')) return putGate.promise;
    },
  });
  await initializeWritableWiki(harness);
  await wikiNoteButton(harness, 'a.md').dispatch('click');
  const editor = harness.elements.get('#markdown');
  editor.value = '# A changé';
  await editor.dispatch('input');
  const savingA = harness.elements.get('#save-note').dispatch('click');
  await flushMicrotasksUntil(() => harness.requests.some((request) => request.method === 'PUT'), 'A’s PUT has started');

  await wikiNoteButton(harness, 'b.md').dispatch('click');
  assert.equal(harness.elements.get('#doc-title').textContent, 'b.md');
  assert.equal(editor.value, '# b.md');
  const saveButton = harness.elements.get('#save-note');
  const saveMode = harness.elements.get('#save-mode');
  const statusForB = harness.elements.get('#status').textContent;
  assert.equal(saveButton.disabled, true, 'the page still serializes PUTs while A is being saved');
  assert.equal(saveButton.getAttribute('aria-busy'), null, 'B’s Save button is not marked busy by A’s request');
  const saveModeForB = saveMode.textContent;
  assert.match(saveModeForB, /écriture autorisée/i,
    'B’s Save mode reflects B’s own write permission while the button enforces the global lock');
  assert.equal(saveMode.getAttribute('role'), 'status', 'the save-state message is exposed as a status');
  assert.equal(saveMode.getAttribute('aria-live'), 'polite', 'the save-state message is announced politely');

  await saveButton.dispatch('click');
  assert.equal(harness.requests.filter((request) => request.method === 'PUT').length, 1,
    'a disabled Save button does not start a parallel PUT for B');

  putGate.resolve(makeJsonResponse({}));
  await savingA;

  assert.equal(harness.elements.get('#doc-title').textContent, 'b.md');
  assert.equal(editor.value, '# b.md', 'A’s completion does not replace B’s text');
  assert.equal(harness.elements.get('#status').textContent, statusForB, 'A’s completion does not overwrite B’s status');
  assert.equal(saveButton.disabled, false, 'B can be saved after A’s PUT completes');
  assert.equal(saveButton.getAttribute('aria-busy'), null);
  assert.equal(saveMode.textContent, saveModeForB, 'A’s completion does not change B’s Save mode');
});

test('Wiki keeps note B dirty and preserves its status when note A PUT fails', async () => {
  const putGate = deferred();
  const harness = writableWikiHarness({
    handleRequest(request) {
      if (request.method === 'PUT' && request.url.endsWith('/a.md')) return putGate.promise;
    },
  });
  await initializeWritableWiki(harness);
  await wikiNoteButton(harness, 'a.md').dispatch('click');
  const editor = harness.elements.get('#markdown');
  editor.value = '# A changé';
  await editor.dispatch('input');
  const savingA = harness.elements.get('#save-note').dispatch('click');
  await flushMicrotasksUntil(() => harness.requests.some((request) => request.method === 'PUT'), 'A’s PUT has started');

  await wikiNoteButton(harness, 'b.md').dispatch('click');
  const saveButton = harness.elements.get('#save-note');
  const saveMode = harness.elements.get('#save-mode');
  const statusForB = harness.elements.get('#status').textContent;
  editor.value = '# Modification locale de B';
  await editor.dispatch('input');
  assert.equal(saveButton.disabled, true, 'the single in-flight PUT still blocks another write');
  const saveModeForDirtyB = saveMode.textContent;
  assert.match(saveModeForDirtyB, /modifications non enregistrées/i,
    'B’s Save mode reflects only B’s local unsaved edits');
  assert.equal(saveButton.getAttribute('aria-busy'), null, 'the pending request for A is not attributed to B’s button');

  putGate.reject(new Error('synthetic A PUT failure'));
  await savingA;

  assert.equal(harness.elements.get('#doc-title').textContent, 'b.md');
  assert.equal(editor.value, '# Modification locale de B', 'A’s failure does not replace B’s editor text');
  assert.equal(harness.elements.get('#status').textContent, statusForB, 'A’s failure does not overwrite B’s status');
  assert.equal(saveButton.disabled, false, 'B can be saved after A’s failed request settles');
  assert.equal(saveButton.getAttribute('aria-busy'), null);
  assert.equal(saveMode.textContent, saveModeForDirtyB, 'A’s failure does not change B’s Save mode or dirty state');
});

async function startBackgroundWriteScenario(method, gate) {
  const harness = writableWikiHarness({
    handleRequest(request) {
      if (request.method === method) return gate.promise;
    },
  });
  await initializeWritableWiki(harness);
  await wikiNoteButton(harness, 'a.md').dispatch('click');
  const editor = harness.elements.get('#markdown');
  editor.value = '# A changed';
  await editor.dispatch('input');

  const action = method === 'PUT' ? '#save-note' : '#save-as';
  const writing = harness.elements.get(action).dispatch('click');
  await flushMicrotasksUntil(() => harness.requests.some((request) => request.method === method), `A’s ${method} has started`);

  await wikiNoteButton(harness, 'b.md').dispatch('click');
  editor.value = '# B dirty local text';
  await editor.dispatch('input');
  const feedback = harness.elements.get('#background-save-feedback');
  assert.ok(feedback, 'the dedicated background-write status region exists');
  assert.match(feedback.textContent, /a\.md/i, 'the in-flight announcement names the captured source note');
  assert.match(feedback.textContent, /en cours|attente|continue en arrière-plan/i,
    'the background write is announced while pending');
  const writeCount = harness.requests.filter((request) => request.method === method).length;
  await harness.elements.get(action).dispatch('click');
  assert.equal(harness.requests.filter((request) => request.method === method).length, writeCount,
    'a repeated action while A’s background write is pending cannot start a duplicate request');
  if (method === 'POST') assert.equal(harness.prompts.length, 1, 'a repeated Save As action cannot reopen its filename prompt');

  return {
    harness,
    editor,
    feedback,
    writing,
    visibleState: {
      title: harness.elements.get('#doc-title').textContent,
      text: editor.value,
      status: harness.elements.get('#status').textContent,
      saveMode: harness.elements.get('#save-mode').textContent,
    },
  };
}

function assertBackgroundWriteDidNotReplaceNoteB(scenario) {
  const { harness, editor, visibleState } = scenario;
  assert.equal(harness.elements.get('#doc-title').textContent, visibleState.title, 'A’s result cannot change B’s title');
  assert.equal(visibleState.title, 'b.md');
  assert.equal(editor.value, visibleState.text, 'A’s result cannot replace B’s editor text');
  assert.equal(visibleState.text, '# B dirty local text');
  assert.equal(harness.elements.get('#status').textContent, visibleState.status, 'A’s result cannot replace B’s navigation status');
  assert.equal(harness.elements.get('#save-mode').textContent, visibleState.saveMode,
    'A’s result cannot change B’s Save mode or dirty state');
  assert.match(visibleState.saveMode, /modifications non enregistrées/i, 'B remains dirty');
  assert.doesNotMatch(harness.elements.get('#save-mode').textContent, /a\.md|échec|erreur|enregistrée dans Peergos/i,
    'A’s outcome is reported only in the dedicated background region');
}

test('Wiki announces a successful background PUT without changing dirty note B', async () => {
  const putGate = deferred();
  const scenario = await startBackgroundWriteScenario('PUT', putGate);
  putGate.resolve(makeJsonResponse({}));
  await scenario.writing;

  assert.match(scenario.feedback.textContent, /a\.md/i);
  assert.match(scenario.feedback.textContent, /enregistr|réussi|sauvegard/i, 'the separate region announces PUT success');
  assertBackgroundWriteDidNotReplaceNoteB(scenario);
});

test('Wiki announces a failed background PUT without changing dirty note B', async () => {
  const putGate = deferred();
  const scenario = await startBackgroundWriteScenario('PUT', putGate);
  putGate.reject(new Error('synthetic A PUT failure'));
  await scenario.writing;

  assert.match(scenario.feedback.textContent, /a\.md/i);
  assert.match(scenario.feedback.textContent, /échec|échou|erreur|impossible/i, 'the separate region announces PUT failure');
  assertBackgroundWriteDidNotReplaceNoteB(scenario);
});

test('Wiki announces a successful background Save As POST without changing dirty note B', async () => {
  const postGate = deferred();
  const scenario = await startBackgroundWriteScenario('POST', postGate);
  postGate.resolve(makeJsonResponse({}));
  await scenario.writing;

  assert.match(scenario.feedback.textContent, /a\.md/i);
  assert.match(scenario.feedback.textContent, /envoy|export|réussi|reçu/i, 'the separate region announces Save As success');
  assertBackgroundWriteDidNotReplaceNoteB(scenario);
});

test('Wiki announces a failed background Save As POST without changing dirty note B', async () => {
  const postGate = deferred();
  const scenario = await startBackgroundWriteScenario('POST', postGate);
  postGate.reject(new Error('synthetic A POST failure'));
  await scenario.writing;

  assert.match(scenario.feedback.textContent, /a\.md/i);
  assert.match(scenario.feedback.textContent, /échec|échou|erreur|impossible/i, 'the separate region announces Save As failure');
  assertBackgroundWriteDidNotReplaceNoteB(scenario);
});

async function startBackgroundWriteScenario(method, gate) {
  const harness = writableWikiHarness({
    handleRequest(request) {
      if (request.method === method) return gate.promise;
    },
  });
  await initializeWritableWiki(harness);
  await wikiNoteButton(harness, 'a.md').dispatch('click');
  const editor = harness.elements.get('#markdown');
  editor.value = '# A changed';
  await editor.dispatch('input');

  const action = method === 'PUT' ? '#save-note' : '#save-as';
  const writing = harness.elements.get(action).dispatch('click');
  await flushMicrotasksUntil(() => harness.requests.some((request) => request.method === method), `A’s ${method} has started`);

  await wikiNoteButton(harness, 'b.md').dispatch('click');
  editor.value = '# B dirty local text';
  await editor.dispatch('input');
  const feedback = harness.elements.get('#background-save-feedback');
  assert.ok(feedback, 'the dedicated background-write status region exists');
  assert.match(feedback.textContent, /a\.md/i, 'the in-flight announcement names the captured source note');
  assert.match(feedback.textContent, /en cours|attente/i, 'the background write is announced while pending');
  const writeCount = harness.requests.filter((request) => request.method === method).length;
  await harness.elements.get(action).dispatch('click');
  assert.equal(harness.requests.filter((request) => request.method === method).length, writeCount,
    'a repeated action while A’s background write is pending cannot start a duplicate request');
  if (method === 'POST') assert.equal(harness.prompts.length, 1, 'a repeated Save As action cannot reopen its filename prompt');

  return {
    harness,
    editor,
    feedback,
    writing,
    visibleState: {
      title: harness.elements.get('#doc-title').textContent,
      text: editor.value,
      status: harness.elements.get('#status').textContent,
      dirty: harness.elements.get('#save-mode').textContent,
    },
  };
}

function assertBackgroundWriteDidNotReplaceNoteB(scenario) {
  const { harness, editor, visibleState } = scenario;
  assert.equal(harness.elements.get('#doc-title').textContent, visibleState.title, 'A’s result cannot change B’s title');
  assert.equal(visibleState.title, 'b.md');
  assert.equal(editor.value, visibleState.text, 'A’s result cannot replace B’s editor text');
  assert.equal(visibleState.text, '# B dirty local text');
  assert.equal(harness.elements.get('#status').textContent, visibleState.status, 'A’s result cannot replace B’s navigation status');
  assert.match(harness.elements.get('#save-mode').textContent, /modifications non enregistrées/i,
    'B stays dirty and its Save mode continues to describe B');
  assert.doesNotMatch(harness.elements.get('#save-mode').textContent, /a\.md|échec|erreur|enregistrée dans Peergos/i,
    'A’s outcome is reported only in the dedicated background region');
}

test('Wiki announces a successful background PUT without changing dirty note B', async () => {
  const putGate = deferred();
  const scenario = await startBackgroundWriteScenario('PUT', putGate);
  putGate.resolve(makeJsonResponse({}));
  await scenario.writing;

  assert.match(scenario.feedback.textContent, /a\.md/i);
  assert.match(scenario.feedback.textContent, /enregistr|réussi|sauvegard/i, 'the separate region announces PUT success');
  assertBackgroundWriteDidNotReplaceNoteB(scenario);
});

test('Wiki announces a failed background PUT without changing dirty note B', async () => {
  const putGate = deferred();
  const scenario = await startBackgroundWriteScenario('PUT', putGate);
  putGate.reject(new Error('synthetic A PUT failure'));
  await scenario.writing;

  assert.match(scenario.feedback.textContent, /a\.md/i);
  assert.match(scenario.feedback.textContent, /échec|échou|erreur|impossible/i, 'the separate region announces PUT failure');
  assertBackgroundWriteDidNotReplaceNoteB(scenario);
});

test('Wiki announces a successful background Save As POST without changing dirty note B', async () => {
  const postGate = deferred();
  const scenario = await startBackgroundWriteScenario('POST', postGate);
  postGate.resolve(makeJsonResponse({}));
  await scenario.writing;

  assert.match(scenario.feedback.textContent, /a\.md/i);
  assert.match(scenario.feedback.textContent, /envoy|export|réussi|reçu/i, 'the separate region announces Save As success');
  assertBackgroundWriteDidNotReplaceNoteB(scenario);
});

test('Wiki announces a failed background Save As POST without changing dirty note B', async () => {
  const postGate = deferred();
  const scenario = await startBackgroundWriteScenario('POST', postGate);
  postGate.reject(new Error('synthetic A POST failure'));
  await scenario.writing;

  assert.match(scenario.feedback.textContent, /a\.md/i);
  assert.match(scenario.feedback.textContent, /échec|échou|erreur|impossible/i, 'the separate region announces Save As failure');
  assertBackgroundWriteDidNotReplaceNoteB(scenario);
});

test('Wiki prevents duplicate Save As POSTs and keeps edits made during the POST dirty', async () => {
  const postGate = deferred();
  const harness = writableWikiHarness({
    files: ['a.md'],
    noteBodies: { 'a.md': '# Initial' },
    handleRequest(request) {
      if (request.method === 'POST') return postGate.promise;
    },
  });
  await initializeWritableWiki(harness, ['a.md']);
  await wikiNoteButton(harness, 'a.md').dispatch('click');
  const editor = harness.elements.get('#markdown');
  editor.value = '# Snapshot Export';
  await editor.dispatch('input');

  const exporting = harness.elements.get('#save-as').dispatch('click');
  await flushMicrotasksUntil(() => harness.requests.some((request) => request.method === 'POST'), 'the Save As POST has started');
  assert.equal(harness.requests.filter((request) => request.method === 'POST').length, 1);
  assert.equal(harness.requests.find((request) => request.method === 'POST').body, '# Snapshot Export');
  assert.equal(harness.elements.get('#save-as').disabled, true, 'Save As is disabled while its POST is in flight');
  await harness.elements.get('#save-as').dispatch('click');
  assert.equal(harness.requests.filter((request) => request.method === 'POST').length, 1, 'a repeated click cannot duplicate the export');
  assert.equal(harness.prompts.length, 1, 'a repeated click does not reopen the filename prompt');

  editor.value = '# Editée pendant export';
  await editor.dispatch('input');
  postGate.resolve(makeJsonResponse({}));
  await exporting;

  assert.equal(editor.value, '# Editée pendant export');
  assert.equal(harness.elements.get('#save-note').disabled, false, 'the newer edit can still be saved');
  assert.match(harness.elements.get('#save-mode').textContent, /modifications non enregistrées/i,
    'Save As success for an older snapshot does not clear a newer edit');
});

test('Wiki suppresses a late AbortError from an obsolete note read', async () => {
  const firstRead = deferred();
  const harness = writableWikiHarness({
    handleRequest(request) {
      if (request.url.endsWith('/a.md') && !request.method) return firstRead.promise;
    },
  });
  await initializeWritableWiki(harness);
  const openingA = wikiNoteButton(harness, 'a.md').dispatch('click');
  await flushMicrotasksUntil(() => harness.requests.some((request) => request.url.endsWith('/a.md') && !request.method),
    'the first note read has started');
  const firstRequest = harness.requests.find((request) => request.url.endsWith('/a.md') && !request.method);
  await wikiNoteButton(harness, 'b.md').dispatch('click');
  assert.equal(firstRequest.signal.aborted, true, 'selecting B aborts the obsolete A fetch');
  const currentStatus = harness.elements.get('#status').textContent;

  const abortError = new Error('obsolete fetch was aborted');
  abortError.name = 'AbortError';
  firstRead.reject(abortError);
  await openingA;

  assert.equal(harness.elements.get('#doc-title').textContent, 'b.md');
  assert.equal(harness.elements.get('#status').textContent, currentStatus,
    'a stale AbortError cannot replace the successful newer-note status');
});
