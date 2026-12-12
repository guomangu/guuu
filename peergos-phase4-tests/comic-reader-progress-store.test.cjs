const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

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

function response(status, body, jsonError = null) {
  return {
    status,
    ok: status >= 200 && status < 300,
    async json() {
      if (jsonError) throw jsonError;
      return body;
    },
  };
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
      makeResponse: () => response(200, null, new SyntaxError('invalid synthetic JSON')),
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
  const saveStart = appSource.indexOf('async function saveProgress');
  const snapshot = 'const snapshot = Object.freeze({ path: state.archivePath, page: state.index });';
  const captureIndex = appSource.indexOf(snapshot, saveStart);
  const firstAwaitIndex = appSource.indexOf('await ', saveStart);
  const storeSaveIndex = appSource.indexOf('await progressStore.save(snapshot);', saveStart);
  const progressScriptIndex = htmlSource.indexOf('js/progress-store.js');
  const appScriptIndex = htmlSource.indexOf('js/app.js');

  assert.ok(appSource.includes('new window.ComicReaderProgressStore('), 'app uses the tested progress store');
  assert.equal(appSource.includes('async function loadProgress('), false, 'unsafe fallback loader is removed');
  assert.match(appSource, /La progression n’a pas pu être lue; elle ne sera pas remplacée par une valeur vide/);
  assert.ok(saveStart >= 0 && captureIndex > saveStart, 'saveProgress captures a snapshot');
  assert.ok(firstAwaitIndex > captureIndex, 'snapshot is captured before any await');
  assert.ok(storeSaveIndex > captureIndex, 'the captured snapshot is passed to the store');
  assert.ok(progressScriptIndex >= 0 && progressScriptIndex < appScriptIndex, 'progress helper loads before app.js');
});
