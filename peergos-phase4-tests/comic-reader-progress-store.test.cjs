const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { ReadableStream } = require('node:stream/web');

const storeModulePath = process.env.GUUU_COMIC_PROGRESS_STORE_MODULE
  || path.join(__dirname, '..', 'peergos-comic-reader', 'assets', 'js', 'progress-store.js');
const exportedStore = require(storeModulePath);
const ComicReaderProgressStore = exportedStore.ComicReaderProgressStore || exportedStore;
const appPath = process.env.GUUU_COMIC_APP_SOURCE
  || path.join(__dirname, '..', 'peergos-comic-reader', 'assets', 'js', 'app.js');
const htmlPath = process.env.GUUU_COMIC_INDEX_SOURCE
  || path.join(__dirname, '..', 'peergos-comic-reader', 'assets', 'index.html');

assert.equal(typeof ComicReaderProgressStore, 'function', 'progress store is exported for deterministic tests');

const storeUrl = '/peergos-api/v0/data/comics-progress.json';

const encoder = new TextEncoder();

function streamedResponse(status, chunks, options = {}) {
  const metrics = { reads: 0, cancelled: false };
  let index = 0;
  const stream = new ReadableStream({
    pull(controller) {
      if (index >= chunks.length) {
        controller.close();
        return;
      }
      metrics.reads += 1;
      controller.enqueue(chunks[index++]);
    },
    cancel() { metrics.cancelled = true; },
  }, { highWaterMark: 0 });
  const advertised = options.contentLength;
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get(name) { return String(name).toLowerCase() === 'content-length' && options.includeLength !== false ? advertised : null; } },
    body: options.noBody ? null : stream,
    metrics,
    async json() { throw new Error('unbounded Response.json() must not be used'); },
  };
}

function response(status, body, options = {}) {
  const bytes = options.rawBytes || encoder.encode(JSON.stringify(body));
  const chunkSize = options.chunkSize || bytes.length || 1;
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += chunkSize) chunks.push(bytes.slice(offset, offset + chunkSize));
  const contentLength = Object.prototype.hasOwnProperty.call(options, 'contentLength')
    ? options.contentLength
    : String(bytes.byteLength);
  return streamedResponse(status, chunks, { ...options, contentLength });
}

function makeStore(fetcher) {
  return new ComicReaderProgressStore({ url: storeUrl, fetcher });
}

function snapshot(path, page) {
  return Object.freeze({ path, page });
}

function nextTurn() {
  return new Promise((resolve) => setImmediate(resolve));
}

test('bounded JSON reader decodes UTF-8 across chunks without relying on Content-Length', async () => {
  const raw = encoder.encode(JSON.stringify({ title: 'été 🧭', items: [] }));
  const result = response(200, null, { rawBytes: raw, chunkSize: 1, includeLength: false });

  assert.deepEqual(await ComicReaderProgressStore.readJsonResponse(result, { maxBytes: raw.byteLength + 1 }), {
    title: 'été 🧭', items: [],
  });
  assert.ok(result.metrics.reads > 3, 'the body was consumed as multiple chunks');
  assert.equal(result.metrics.cancelled, false);
});

test('bounded JSON reader rejects a declared oversized body before reading and cancels it', async () => {
  const result = response(200, { ok: true }, { contentLength: '99' });
  await assert.rejects(
    ComicReaderProgressStore.readJsonResponse(result, { maxBytes: 8 }),
    /limite|taille/i,
  );
  assert.equal(result.metrics.reads, 0, 'Content-Length is only an early rejection hint');
  assert.equal(result.metrics.cancelled, true);
});

test('bounded JSON reader counts actual bytes when Content-Length is absent or misleading', async (t) => {
  const exactBytes = encoder.encode('{"a":1}');
  const exact = response(200, null, { rawBytes: exactBytes, includeLength: false });
  assert.deepEqual(await ComicReaderProgressStore.readJsonResponse(exact, { maxBytes: exactBytes.byteLength }), { a: 1 });
  const oneOver = response(200, null, { rawBytes: exactBytes, includeLength: false });
  await assert.rejects(ComicReaderProgressStore.readJsonResponse(oneOver, { maxBytes: exactBytes.byteLength - 1 }), /limite|taille/i);
  assert.equal(oneOver.metrics.cancelled, true);

  for (const fixture of [
    { name: 'absent', options: { includeLength: false } },
    { name: 'too small', options: { contentLength: '1' } },
  ]) {
    await t.test(fixture.name, async () => {
      const raw = encoder.encode('{"a":12345}');
      const result = response(200, null, { ...fixture.options, rawBytes: raw, chunkSize: 2 });
      await assert.rejects(
        ComicReaderProgressStore.readJsonResponse(result, { maxBytes: 8 }),
        /limite|taille/i,
      );
      assert.equal(result.metrics.cancelled, true, 'the reader cancels after the actual byte count exceeds the cap');
    });
  }
});

test('bounded JSON reader fails closed for missing streams, invalid UTF-8, and invalid JSON', async (t) => {
  const valid = encoder.encode('{"ok":true}');
  const malformedUtf8 = encoder.encode(JSON.stringify({ items: { '/livré.cbz': { page: 1, updatedAt: 1 } } }));
  const invalidLead = malformedUtf8.findIndex((byte) => byte === 0xc3);
  assert.ok(invalidLead >= 0, 'fixture contains a multibyte UTF-8 sequence');
  malformedUtf8[invalidLead + 1] = 0x28;

  for (const fixture of [
    { name: 'non-readable body', result: streamedResponse(200, [], { noBody: true }) },
    { name: 'invalid UTF-8', result: response(200, null, { rawBytes: malformedUtf8 }) },
    { name: 'invalid JSON', result: response(200, null, { rawBytes: encoder.encode('{not-json') }) },
  ]) {
    await t.test(fixture.name, async () => {
      await assert.rejects(ComicReaderProgressStore.readJsonResponse(fixture.result));
    });
  }
  assert.deepEqual(await ComicReaderProgressStore.readJsonResponse(response(200, { ok: true }, { rawBytes: valid })), { ok: true });
});

test('bounded JSON reader enforces structural depth, token, and chunk ceilings', async () => {
  await assert.rejects(
    ComicReaderProgressStore.readJsonResponse(response(200, null, { rawBytes: encoder.encode('{"a":{"b":1}}') }), { maxDepth: 1 }),
    /profondeur/i,
  );
  await assert.rejects(
    ComicReaderProgressStore.readJsonResponse(response(200, null, { rawBytes: encoder.encode('{"a":1}') }), { maxTokens: 2 }),
    /éléments/i,
  );
  const manyChunks = response(200, null, {
    rawBytes: encoder.encode(`${' '.repeat(ComicReaderProgressStore.LIMITS.maxChunks)}{}`),
    chunkSize: 1,
    includeLength: false,
  });
  await assert.rejects(ComicReaderProgressStore.readJsonResponse(manyChunks), /blocs/i);
  assert.equal(manyChunks.metrics.cancelled, true);
  assert.equal(manyChunks.metrics.reads, ComicReaderProgressStore.LIMITS.maxChunks + 1);
});

test('picker path validator accepts exactly the item ceiling and rejects inconsistent entries', () => {
  const limits = ComicReaderProgressStore.LIMITS;
  const paths = Array.from({ length: limits.maxPickerItems }, (_, index) => `/library/${index}.cbz`);
  assert.equal(ComicReaderProgressStore.validatePickerPaths(paths), paths);
  assert.throws(() => ComicReaderProgressStore.validatePickerPaths([...paths, '/library/extra.cbz']), /limite|nombre maximal|trop/i);
  for (const invalid of [null, {}, ['/library/ok.cbz', 7], ['/library/../unsafe.cbz'], ['relative.cbz'], ['/library/book.txt'], [`/${'x'.repeat(limits.maxPathLength)}.cbz`]]) {
    assert.throws(() => ComicReaderProgressStore.validatePickerPaths(invalid));
  }
});

test('HTTP 404 means an uninitialized progress file and permits a first save', async () => {
  const methods = [];
  let saved = null;
  const store = makeStore(async (url, options = {}) => {
    assert.equal(url, storeUrl);
    const method = options.method || 'GET';
    methods.push(method);
    if (method === 'GET') return response(404, null);
    saved = JSON.parse(options.body);
    return response(200, {});
  });

  assert.deepEqual(await store.load(), { items: {} });
  await store.save(snapshot('/library/new.cbz', 3));

  assert.deepEqual(methods, ['GET', 'GET', 'PUT']);
  assert.equal(saved.items['/library/new.cbz'].page, 3);
});

test('a failed or malformed GET never writes an empty replacement', async (t) => {
  const cases = [
    {
      name: 'network error',
      fetchError: new TypeError('synthetic network failure'),
    },
    {
      name: 'HTTP 503',
      makeResponse: () => response(503, null),
    },
    {
      name: 'invalid JSON',
      makeResponse: () => response(200, null, { rawBytes: encoder.encode('{') }),
    },
    {
      name: 'invalid progress shape',
      makeResponse: () => response(200, { items: [] }),
    },
  ];

  for (const fixture of cases) {
    await t.test(fixture.name, async () => {
      const methods = [];
      const store = makeStore(async (url, options = {}) => {
        assert.equal(url, storeUrl);
        methods.push(options.method || 'GET');
        if (fixture.fetchError) throw fixture.fetchError;
        return fixture.makeResponse();
      });

      await assert.rejects(store.save(snapshot('/library/keep.cbz', 8)));
      assert.deepEqual(methods, ['GET'], 'PUT must not follow an unusable GET');
    });
  }
});

test('progress validation rejects overlong paths, invalid page values, excessive depth, and too many books', async (t) => {
  const limits = ComicReaderProgressStore.LIMITS;
  let deep = { leaf: true };
  for (let depth = 0; depth < limits.maxJsonDepth + 2; depth += 1) deep = { nested: deep };
  const tooManyItems = {};
  for (let index = 0; index <= limits.maxItems; index += 1) {
    tooManyItems[`/library/${index}.cbz`] = { page: 0, updatedAt: 0 };
  }
  const tooLongPath = `/${'x'.repeat(limits.maxPathLength - 3)}.cbz`;
  const cases = [
    { name: 'path length', value: { items: { [tooLongPath]: { page: 0, updatedAt: 0 } } } },
    { name: 'page ceiling', value: { items: { '/library/book.cbz': { page: limits.maxPage + 1, updatedAt: 0 } } } },
    { name: 'updatedAt must be a nonnegative safe integer', value: { items: { '/library/book.cbz': { page: 0, updatedAt: 'now' } } } },
    { name: 'nested JSON depth', value: { items: { '/library/book.cbz': { page: 0, updatedAt: 0, extra: deep } } } },
    { name: 'too many books', value: { items: tooManyItems } },
  ];

  for (const fixture of cases) {
    await t.test(fixture.name, async () => {
      const store = makeStore(async () => response(200, fixture.value));
      await assert.rejects(store.load());
    });
  }
});

test('invalid or oversized private progress is never overwritten by save', async (t) => {
  const limits = ComicReaderProgressStore.LIMITS;
  const cases = [
    { name: 'invalid UTF-8', options: { rawBytes: new Uint8Array([0xc3, 0x28]) } },
    { name: 'oversized body', options: { rawBytes: encoder.encode(JSON.stringify({ items: {}, padding: 'x'.repeat(limits.maxProgressBytes) })), includeLength: false } },
  ];

  for (const fixture of cases) {
    await t.test(fixture.name, async () => {
      const methods = [];
      const original = { items: { '/library/keep.cbz': { page: 7, updatedAt: 12 } } };
      const store = makeStore(async (_url, options = {}) => {
        methods.push(options.method || 'GET');
        return response(200, original, fixture.options);
      });
      await assert.rejects(store.save(snapshot('/library/new.cbz', 8)));
      assert.deepEqual(methods, ['GET'], 'no PUT may follow unreadable private state');
      assert.deepEqual(original.items['/library/keep.cbz'], { page: 7, updatedAt: 12 });
    });
  }
});

test('save rejects a progress state that crosses the byte cap before issuing PUT', async () => {
  const limits = ComicReaderProgressStore.LIMITS;
  const items = {};
  function longPath(index) {
    const prefix = `/b${String(index).padStart(6, '0')}`;
    return `${prefix}${'x'.repeat(limits.maxPathLength - prefix.length - 4)}.cbz`;
  }
  for (let index = 0; index < 505; index += 1) items[longPath(index)] = { page: 1, updatedAt: 1 };
  const original = { items };
  assert.ok(Buffer.byteLength(JSON.stringify(original)) < limits.maxProgressBytes);
  const methods = [];
  const store = makeStore(async (_url, options = {}) => {
    methods.push(options.method || 'GET');
    return response(200, original);
  });

  await assert.rejects(store.save(snapshot(longPath(505), 1)), /limite|taille/i);
  assert.deepEqual(methods, ['GET'], 'oversized serialized state is rejected before the network PUT');
  assert.equal(Object.keys(original.items).length, 505, 'existing state is not truncated or mutated');
});

test('save enforces the page ceiling before fetching and accepts the exact page boundary', async () => {
  let calls = 0;
  const store = makeStore(async (_url, options = {}) => {
    calls += 1;
    return options.method === 'PUT' ? response(200, {}) : response(404, null);
  });
  await assert.rejects(store.save(snapshot('/library/too-far.cbz', ComicReaderProgressStore.LIMITS.maxPage + 1)));
  assert.equal(calls, 0, 'invalid page snapshots are rejected without a GET or PUT');
  const saved = await store.save(snapshot('/library/last-page.cbz', ComicReaderProgressStore.LIMITS.maxPage));
  assert.equal(saved.items['/library/last-page.cbz'].page, ComicReaderProgressStore.LIMITS.maxPage);
});

test('concurrent saves serialize read-merge-write and preserve earlier books', async () => {
  const order = [];
  let stored = { items: { '/library/existing.cbz': { page: 6, updatedAt: 10 } } };
  const store = makeStore(async (url, options = {}) => {
    assert.equal(url, storeUrl);
    const method = options.method || 'GET';
    order.push(method);
    await nextTurn();
    if (method === 'GET') return response(200, structuredClone(stored));
    stored = JSON.parse(options.body);
    await nextTurn();
    return response(200, {});
  });

  const first = snapshot('/library/first.cbz', 4);
  const second = snapshot('/library/second.cbz', 9);
  await Promise.all([store.save(first), store.save(second)]);

  assert.deepEqual(order, ['GET', 'PUT', 'GET', 'PUT']);
  assert.deepEqual(Object.keys(stored.items).sort(), [
    '/library/existing.cbz',
    '/library/first.cbz',
    '/library/second.cbz',
  ]);
  assert.equal(stored.items['/library/existing.cbz'].page, 6);
  assert.equal(stored.items['/library/first.cbz'].page, 4);
  assert.equal(stored.items['/library/second.cbz'].page, 9);
  assert.deepEqual(first, { path: '/library/first.cbz', page: 4 }, 'save must not mutate its snapshot');
  assert.deepEqual(second, { path: '/library/second.cbz', page: 9 }, 'save must not mutate its snapshot');
});

test('a failed PUT rejects instead of reporting progress as saved', async () => {
  const methods = [];
  const store = makeStore(async (url, options = {}) => {
    assert.equal(url, storeUrl);
    const method = options.method || 'GET';
    methods.push(method);
    if (method === 'GET') return response(200, { items: {} });
    return response(500, null);
  });

  await assert.rejects(store.save(snapshot('/library/failed.cbz', 5)));
  assert.deepEqual(methods, ['GET', 'PUT']);
});

test('Comic Reader wires the progress store and freezes its page/path before awaiting save', () => {
  const appSource = fs.readFileSync(appPath, 'utf8');
  const htmlSource = fs.readFileSync(htmlPath, 'utf8');
  const storeSource = fs.readFileSync(storeModulePath, 'utf8');
  const saveStart = appSource.indexOf('async function saveProgress');
  const snapshot = 'const snapshot = Object.freeze({ path: state.archivePath, page: state.index });';
  const captureIndex = appSource.indexOf(snapshot, saveStart);
  const firstAwaitIndex = appSource.indexOf('await ', saveStart);
  const storeSaveIndex = appSource.indexOf('await progressStore.save(snapshot);', saveStart);
  const progressScriptIndex = htmlSource.indexOf('js/progress-store.js');
  const appScriptIndex = htmlSource.indexOf('js/app.js');

  assert.ok(appSource.includes('new PROGRESS_STORE('), 'app uses the tested progress store');
  assert.match(appSource, /PROGRESS_STORE\.readJsonResponse\(result/);
  assert.match(appSource, /PROGRESS_STORE\.validatePickerPaths\(paths\)/);
  assert.doesNotMatch(appSource, /result\.json\(\)/, 'the file picker must use the bounded response reader');
  assert.doesNotMatch(storeSource, /response\.json\(\)/, 'the private progress store must not consume unbounded JSON bodies');
  assert.equal(appSource.includes('async function loadProgress('), false, 'unsafe fallback loader is removed');
  assert.match(appSource, /La progression n’a pas pu être lue; elle ne sera pas remplacée par une valeur vide/);
  assert.ok(saveStart >= 0 && captureIndex > saveStart, 'saveProgress captures a snapshot');
  assert.ok(firstAwaitIndex > captureIndex, 'snapshot is captured before any await');
  assert.ok(storeSaveIndex > captureIndex, 'the captured snapshot is passed to the store');
  assert.ok(progressScriptIndex >= 0 && progressScriptIndex < appScriptIndex, 'progress helper loads before app.js');
});
