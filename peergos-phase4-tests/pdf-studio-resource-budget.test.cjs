const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { ReadableStream } = require('node:stream/web');

const repoRoot = path.resolve(__dirname, '..');
const modulePath = process.env.GUUU_PDF_RESOURCE_BUDGET_MODULE
  || path.join(repoRoot, 'peergos-pdf-studio/assets/js/resource-budget.js');
const appPath = process.env.GUUU_PDF_APP_SOURCE
  || path.join(repoRoot, 'peergos-pdf-studio/assets/js/app.js');
const PdfStudioResourceBudget = require(modulePath);
const MIB = 1024 * 1024;

function streamedResponse(chunks, headers = {}) {
  const values = new Map(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), String(value)]));
  const metrics = { getReaderCalls: 0, pulls: 0, cancelCalls: 0 };
  let chunkIndex = 0;
  const stream = new ReadableStream({
    pull(controller) {
      metrics.pulls += 1;
      if (chunkIndex >= chunks.length) {
        controller.close();
        return;
      }
      controller.enqueue(chunks[chunkIndex++]);
    },
    cancel() { metrics.cancelCalls += 1; },
  }, { highWaterMark: 0 });
  const originalGetReader = stream.getReader.bind(stream);
  stream.getReader = (...args) => {
    metrics.getReaderCalls += 1;
    return originalGetReader(...args);
  };
  return {
    ok: true,
    status: 200,
    headers: { get(name) { return values.get(String(name).toLowerCase()) ?? null; } },
    body: stream,
    metrics,
  };
}

const PICKER_CAP_BYTES = 64 * 1024;

function streamedJsonResponse(value, { contentLength = 'actual', chunkSize = 4096, rawBytes } = {}) {
  const bytes = rawBytes === undefined
    ? Buffer.from(typeof value === 'string' ? value : JSON.stringify(value), 'utf8')
    : Buffer.from(rawBytes);
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    chunks.push(Uint8Array.from(bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length))));
  }
  const headers = {};
  if (contentLength === 'actual') headers['Content-Length'] = String(bytes.length);
  else if (contentLength !== null) headers['Content-Length'] = String(contentLength);
  const response = streamedResponse(chunks, headers);
  response.metrics.jsonCalls = 0;
  response.json = async () => {
    response.metrics.jsonCalls += 1;
    return JSON.parse(bytes.toString('utf8'));
  };
  return response;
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

function flushPromises() {
  return new Promise((resolve) => setImmediate(resolve));
}

function createElement(tagName = 'div') {
  const listeners = new Map();
  const attributes = new Map();
  const element = {
    tagName: String(tagName).toUpperCase(),
    textContent: '',
    value: '',
    disabled: false,
    hidden: false,
    className: '',
    dataset: {},
    children: [],
    listeners,
    addEventListener(type, callback) {
      const callbacks = listeners.get(type) || [];
      callbacks.push(callback);
      listeners.set(type, callbacks);
    },
    setAttribute(name, value) { attributes.set(String(name), String(value)); },
    getAttribute(name) { return attributes.get(String(name)) ?? null; },
    removeAttribute(name) { attributes.delete(String(name)); },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = [...items]; },
    getContext() {
      return {
        clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
      };
    },
    focus() {},
    setPointerCapture() {},
    getBoundingClientRect() { return { left: 0, top: 0, width: 640, height: 180 }; },
    toDataURL() { return 'data:image/png;base64,synthetic'; },
  };
  element.classList = {
    add(...names) {
      element.className = [...new Set(`${element.className} ${names.join(' ')}`.trim().split(/\s+/).filter(Boolean))].join(' ');
    },
    toggle(name, force) {
      const names = new Set(element.className.split(/\s+/).filter(Boolean));
      if (force === undefined ? !names.has(name) : force) names.add(name);
      else names.delete(name);
      element.className = [...names].join(' ');
    },
  };
  return element;
}

function makeDocument() {
  const elements = new Map();
  const documentListeners = new Map();
  return {
    elements,
    documentListeners,
    querySelector(selector) {
      if (!elements.has(selector)) {
        const element = createElement(selector === '#signature' ? 'canvas' : 'div');
        element.querySelectorAll = (query) => {
          const names = new Set(String(query).split(',').map((name) => name.trim().toUpperCase()));
          const found = new Set(elements.values());
          const visit = (node) => {
            found.add(node);
            for (const child of node.children || []) visit(child);
          };
          visit(element);
          return [...found].filter((node) => names.has(node.tagName));
        };
        if (selector === '#from-page' || selector === '#to-page' || selector === '#signature-page') element.value = '1';
        if (selector === '#rotation-angle') element.value = '90';
        if (selector === '#output-name') element.value = 'document-modifie.pdf';
        elements.set(selector, element);
      }
      return elements.get(selector);
    },
    createElement,
    addEventListener(type, callback) {
      const callbacks = documentListeners.get(type) || [];
      callbacks.push(callback);
      documentListeners.set(type, callbacks);
    },
  };
}

function makePdfDocument() {
  let pageCount = 1;
  return {
    getPageCount() { return pageCount; },
    getPageIndices() { return Array.from({ length: pageCount }, (_, index) => index); },
    async copyPages(_source, indices) { return indices.map(() => ({})); },
    addPage() { pageCount += 1; },
    removePage() { pageCount -= 1; },
    getPage() {
      return {
        getRotation() { return { angle: 0 }; },
        setRotation() {},
        getSize() { return { width: 400, height: 600 }; },
        drawImage() {},
        drawText() {},
      };
    },
    async save() { return Uint8Array.of(7, 8, 9); },
  };
}

function appHarness({ paths = [], pickerResponses = [], deviceMemory = 1, fileResponse } = {}) {
  const document = makeDocument();
  const selectedPaths = [...paths];
  const responseQueue = [...pickerResponses];
  const fetchCalls = [];
  const pdfMetrics = { loadCalls: 0, createCalls: 0, createHandler: async () => makePdfDocument() };
  const PDFLib = {
    PDFDocument: {
      async load() {
        pdfMetrics.loadCalls += 1;
        return makePdfDocument();
      },
      create() {
        pdfMetrics.createCalls += 1;
        return pdfMetrics.createHandler();
      },
    },
    degrees(angle) { return { angle }; },
    StandardFonts: { Helvetica: 'Helvetica' },
    rgb: (...values) => values,
  };
  const window = {
    PEERGOS_API_BASE: '/peergos-api/v0',
    navigator: { deviceMemory },
    PDFLib,
    PdfStudioResourceBudget,
  };
  const fetch = async (url, request = {}) => {
    const method = request.method || 'GET';
    fetchCalls.push({ url, method, body: request.body });
    if (method === 'PUT') return { ok: true, status: 201 };
    if (String(url).includes('/file-picker/?extension=pdf')) {
      if (responseQueue.length) return responseQueue.shift();
      const selected = selectedPaths.shift();
      return streamedJsonResponse(selected ? [selected] : []);
    }
    return fileResponse ? fileResponse(url) : streamedResponse([Uint8Array.of(1, 2, 3)]);
  };

  vm.runInNewContext(fs.readFileSync(appPath, 'utf8'), {
    window,
    navigator: { deviceMemory },
    document,
    fetch,
    Uint8Array,
    Number,
    String,
    Math,
    Promise,
    Error,
    encodeURIComponent,
    decodeURIComponent,
  }, { filename: appPath });
  for (const callback of document.documentListeners.get('DOMContentLoaded') || []) callback();

  return {
    document,
    elements: document.elements,
    fetchCalls,
    pdfMetrics,
    trigger(selector, type = 'click', event = {}) {
      const element = document.querySelector(selector);
      const callbacks = element.listeners.get(type) || [];
      let result;
      for (const callback of callbacks) result = callback({ target: element, ...event });
      return result;
    },
    async addPdf() {
      await this.trigger('#add-pdf');
      await flushPromises();
    },
    get puts() { return fetchCalls.filter((call) => call.method === 'PUT' && call.url.includes('/save/')); },
  };
}

test('PDF resource profiles bound known low/high hints and use a conservative unknown fallback', () => {
  const low = PdfStudioResourceBudget.getBudget(2);
  assert.deepEqual({
    profile: low.profile,
    deviceMemoryGiB: low.deviceMemoryGiB,
    perFileBytes: low.perFileBytes,
    aggregateBytes: low.aggregateBytes,
    perFileMiB: low.perFileMiB,
    aggregateMiB: low.aggregateMiB,
  }, {
    profile: 'very-low', deviceMemoryGiB: 2,
    perFileBytes: 32 * MIB, aggregateBytes: 64 * MIB,
    perFileMiB: 32, aggregateMiB: 64,
  });

  const high = PdfStudioResourceBudget.getBudget(16);
  assert.equal(high.profile, 'high');
  assert.equal(high.deviceMemoryGiB, 16);
  assert.equal(high.perFileBytes, 200 * MIB, 'a high hint remains within the absolute per-file cap');
  assert.equal(high.aggregateBytes, 200 * MIB, 'aggregate residency also stays within the absolute cap');

  for (const hint of [undefined, null, 0, -1, NaN, Infinity, '8']) {
    const fallback = PdfStudioResourceBudget.getBudget(hint);
    assert.equal(fallback.profile, 'unknown', `invalid hint ${String(hint)} uses the unknown profile`);
    assert.equal(fallback.deviceMemoryGiB, null);
    assert.equal(fallback.perFileBytes, 16 * MIB);
    assert.equal(fallback.aggregateBytes, 32 * MIB);
  }
});

test('bounded PDF picker reader accepts chunked UTF-8 through the exact 64 KiB cap', async () => {
  const prefix = Buffer.from('["/documents/café.pdf"', 'utf8');
  const suffix = Buffer.from(']', 'utf8');
  const exactBytes = Buffer.concat([
    prefix,
    Buffer.alloc(PICKER_CAP_BYTES - prefix.length - suffix.length, 0x20),
    suffix,
  ]);
  assert.equal(exactBytes.length, PICKER_CAP_BYTES);
  const response = streamedJsonResponse(null, { contentLength: null, chunkSize: 97, rawBytes: exactBytes });

  const selected = await PdfStudioResourceBudget.readPickerJson(response);

  assert.deepEqual(selected, ['/documents/café.pdf']);
  assert.equal(response.metrics.jsonCalls, 0, 'picker JSON is decoded from the bounded stream, never response.json()');
  assert.equal(response.metrics.cancelCalls, 0, 'an exact-cap valid response is not cancelled');
});

test('bounded PDF picker reader rejects invalid UTF-8, malformed/deep JSON and token-heavy input', async (t) => {
  const deepJson = `${'['.repeat(9)}"/documents/book.pdf"${']'.repeat(9)}`;
  const manyTokens = `{${Array.from({ length: 70 }, (_, index) => `"key${index}":${index}`).join(',')}}`;
  const cases = [
    ['invalid UTF-8', streamedJsonResponse(null, { rawBytes: Uint8Array.of(0xc3, 0x28) })],
    ['malformed JSON', streamedJsonResponse(null, { rawBytes: Buffer.from('[', 'utf8') })],
    ['excessive JSON depth', streamedJsonResponse(deepJson)],
    ['too many JSON tokens', streamedJsonResponse(manyTokens)],
  ];

  for (const [label, response] of cases) {
    await t.test(label, async () => {
      await assert.rejects(PdfStudioResourceBudget.readPickerJson(response));
      assert.equal(response.metrics.jsonCalls, 0, `${label}: unbounded json() must not be used`);
    });
  }

  await t.test('missing readable body', async () => {
    const response = {
      ok: true,
      status: 200,
      headers: { get() { return null; } },
      body: null,
      async json() { throw new Error('unbounded json must not run'); },
    };
    await assert.rejects(PdfStudioResourceBudget.readPickerJson(response));
  });
});

test('bounded PDF picker reader prechecks declared oversize and counts bytes when Content-Length lies', async (t) => {
  await t.test('overdeclared Content-Length is rejected before pulling', async () => {
    const response = streamedJsonResponse(['/documents/one.pdf'], {
      contentLength: PICKER_CAP_BYTES + 1,
    });
    await assert.rejects(PdfStudioResourceBudget.readPickerJson(response));
    assert.equal(response.metrics.getReaderCalls, 0);
    assert.equal(response.metrics.pulls, 0);
    assert.ok(response.metrics.cancelCalls >= 1);
  });

  for (const contentLength of [null, 1]) {
    await t.test(contentLength === null ? 'missing Content-Length' : 'underdeclared Content-Length', async () => {
      const oversized = Buffer.concat([
        Buffer.from('["/documents/one.pdf",', 'utf8'),
        Buffer.alloc(PICKER_CAP_BYTES, 0x20),
        Buffer.from('"/documents/two.pdf"]', 'utf8'),
      ]);
      const response = streamedJsonResponse(null, {
        contentLength,
        chunkSize: 8192,
        rawBytes: oversized,
      });
      await assert.rejects(PdfStudioResourceBudget.readPickerJson(response));
      assert.ok(response.metrics.cancelCalls >= 1, 'runtime byte counting cancels the over-limit body');
      assert.ok(response.metrics.pulls <= Math.ceil(oversized.length / 8192), 'the reader stops at the chunk that crosses the cap');
    });
  }

  await t.test('chunk storm is cancelled', async () => {
    const response = streamedResponse([
      ...Array.from({ length: 1025 }, () => new Uint8Array(0)),
      Uint8Array.from(Buffer.from('[]')),
    ]);
    await assert.rejects(PdfStudioResourceBudget.readPickerJson(response));
    assert.ok(response.metrics.cancelCalls >= 1);
  });
});

test('PDF picker paths and cardinality fail before fetching while existing documents are preserved', async (t) => {
  const invalidSelections = [
    ['multiple paths', ['/documents/one.pdf', '/documents/two.pdf']],
    ['traversal path', ['/documents/../private.pdf']],
    ['wrong extension', ['/documents/video.mkv']],
    ['overlong path', [`/${'x'.repeat(2048)}.pdf`]],
  ];
  for (const [label, selected] of invalidSelections) {
    await t.test(label, async () => {
      const existing = streamedJsonResponse(['/documents/current.pdf'], { contentLength: null, chunkSize: 2 });
      const invalid = streamedJsonResponse(selected);
      const harness = appHarness({ pickerResponses: [existing, invalid] });

      await harness.addPdf();
      const pdfRowsBefore = harness.elements.get('#pdf-list').children.length;
      assert.equal(harness.pdfMetrics.loadCalls, 1);
      await harness.addPdf();

      assert.equal(harness.elements.get('#pdf-list').children.length, pdfRowsBefore, `${label}: loaded PDF list is preserved`);
      assert.equal(harness.pdfMetrics.loadCalls, 1, `${label}: invalid selection is never parsed by PDFLib`);
      assert.equal(harness.fetchCalls.filter((call) => call.url.includes('/documents/')).length, 1,
        `${label}: no second file fetch follows invalid picker data`);
      assert.equal(invalid.metrics.jsonCalls, 0);
    });
  }

  const cancelled = appHarness({ pickerResponses: [streamedJsonResponse([])] });
  await cancelled.addPdf();
  assert.equal(cancelled.pdfMetrics.loadCalls, 0, 'empty picker response remains a normal cancellation');
  assert.equal(cancelled.fetchCalls.filter((call) => call.url.includes('/documents/')).length, 0);
});

test('stream reader accepts exactly the cap and rejects one byte over while cancelling the stream', async () => {
  const cap = 16;
  const exact = streamedResponse([Uint8Array.of(1, 2, 3, 4), Uint8Array.from({ length: 12 }, (_, i) => i)], {
    'Content-Length': String(cap),
  });
  const exactBytes = await PdfStudioResourceBudget.readResponseLimited(exact, cap);
  assert.ok(exactBytes instanceof Uint8Array);
  assert.equal(exactBytes.byteLength, cap);
  assert.equal(exact.metrics.cancelCalls, 0);

  const over = streamedResponse([Uint8Array.from({ length: 9 }, (_, i) => i), Uint8Array.from({ length: 8 }, (_, i) => i)], {});
  await assert.rejects(PdfStudioResourceBudget.readResponseLimited(over, cap), /limite|cap|taille|volume/i);
  assert.equal(over.metrics.cancelCalls, 1, 'crossing the cap cancels the underlying reader');
  assert.ok(over.metrics.pulls <= 2, 'the reader stops as soon as the excess chunk is observed');
});

test('Content-Length above the cap is rejected before the response body is read', async () => {
  const response = streamedResponse([Uint8Array.of(1)], { 'Content-Length': '17' });
  await assert.rejects(PdfStudioResourceBudget.readResponseLimited(response, 16), /limite|cap|taille|volume/i);
  assert.equal(response.metrics.getReaderCalls, 0, 'known oversized bodies are rejected without acquiring a stream reader');
  assert.equal(response.metrics.pulls, 0, 'no bytes are pulled from a known oversized body');
});

test('the absolute 200 MiB file cap overrides a larger requested stream limit', async () => {
  const absoluteCap = PdfStudioResourceBudget.ABSOLUTE_FILE_LIMIT;
  const response = streamedResponse([], { 'Content-Length': String(absoluteCap + 1) });

  await assert.rejects(
    PdfStudioResourceBudget.readResponseLimited(response, absoluteCap + 64 * MIB),
    /200\s*Mio/i,
  );
  assert.equal(response.metrics.getReaderCalls, 0, 'the clamped header preflight rejects before acquiring a reader');
  assert.equal(response.metrics.pulls, 0, 'the oversized response is rejected without pulling any body bytes');
  assert.ok(response.metrics.cancelCalls >= 1, 'the unused oversized response body is cancelled');
});

test('cumulative admission includes every loaded file and rejects the first byte over aggregate capacity', () => {
  const budget = { aggregateBytes: 100 };
  assert.equal(PdfStudioResourceBudget.canAdmitFileTotal(0, 40, budget), true);
  assert.equal(PdfStudioResourceBudget.canAdmitFileTotal(40, 60, budget), true,
    'multiple files may be admitted up to the exact aggregate limit');
  assert.equal(PdfStudioResourceBudget.canAdmitFileTotal(40, 61, budget), false);
  assert.equal(PdfStudioResourceBudget.canAdmitFileTotal(100, 1, budget), false);
  assert.doesNotThrow(() => PdfStudioResourceBudget.assertCanAdmitFileTotal(40, 60, budget));
  assert.throws(() => PdfStudioResourceBudget.assertCanAdmitFileTotal(40, 61, budget), /limite|cap|total|cumul/i);
});

test('PDF heavy actions are serialized and the action lock clears after success and failure', async () => {
  const harness = appHarness({ paths: ['/documents/one.pdf', '/documents/two.pdf'] });
  await harness.addPdf();
  await harness.addPdf();
  assert.equal(harness.pdfMetrics.loadCalls, 2, 'each selected PDF is parsed once before editing');

  const firstCreate = deferred();
  let holdFirstCreate = true;
  harness.pdfMetrics.createHandler = () => {
    if (holdFirstCreate) {
      holdFirstCreate = false;
      return firstCreate.promise;
    }
    return Promise.resolve(makePdfDocument());
  };
  const firstMerge = harness.trigger('#merge');
  for (let attempt = 0; attempt < 20 && harness.pdfMetrics.createCalls === 0; attempt += 1) await flushPromises();
  assert.equal(harness.pdfMetrics.createCalls, 1, 'the first heavy action reached its deferred PDF operation');
  assert.equal(harness.elements.get('#merge').disabled, true);
  assert.equal(harness.elements.get('#save-active').disabled, true);
  assert.equal(harness.elements.get('#rotate-page').disabled, true);

  harness.trigger('#rotate-page');
  await flushPromises();
  assert.equal(harness.pdfMetrics.createCalls, 1, 'a second heavy action cannot start while the merge lock is held');
  assert.equal(harness.pdfMetrics.loadCalls, 2, 'the rejected second action does not load another PDF');
  assert.equal(harness.puts.length, 0);

  firstCreate.resolve(makePdfDocument());
  await firstMerge;
  assert.equal(harness.puts.length, 1, 'the successful merge exports exactly once');
  assert.equal(harness.elements.get('#merge').disabled, false, 'success releases the action lock');
  assert.equal(harness.elements.get('#rotate-page').disabled, false);

  harness.pdfMetrics.createHandler = async () => { throw new Error('synthetic PDF operation failure'); };
  await harness.trigger('#merge');
  assert.equal(harness.pdfMetrics.createCalls, 2);
  assert.equal(harness.puts.length, 1, 'a failed PDF operation does not export');
  assert.equal(harness.elements.get('#merge').disabled, false, 'failure releases the action lock');

  harness.pdfMetrics.createHandler = async () => makePdfDocument();
  await harness.trigger('#merge');
  assert.equal(harness.pdfMetrics.createCalls, 3, 'a later action can start after failure');
  assert.equal(harness.puts.length, 2, 'the successful retry exports once');
});

test('rejected PDF reads and rejected page edits produce zero save PUTs', async () => {
  const perFileCap = PdfStudioResourceBudget.getBudget(1).perFileBytes;
  const rejectedRead = appHarness({
    paths: ['/documents/too-large.pdf'],
    fileResponse: () => streamedResponse([Uint8Array.of(1)], { 'Content-Length': String(perFileCap + 1) }),
  });
  await rejectedRead.addPdf();
  assert.equal(rejectedRead.pdfMetrics.loadCalls, 0, 'PDFLib does not parse a rejected read');
  assert.equal(rejectedRead.puts.length, 0, 'a rejected read does not send a save PUT');
  assert.equal(rejectedRead.elements.get('#status').dataset.kind, 'error');

  const rejectedEdit = appHarness({ paths: ['/documents/one-page.pdf'] });
  await rejectedEdit.addPdf();
  await rejectedEdit.trigger('#delete-page');
  assert.match(rejectedEdit.elements.get('#status').textContent, /dernière page/i);
  assert.equal(rejectedEdit.puts.length, 0, 'a rejected page operation does not send a save PUT');
});
