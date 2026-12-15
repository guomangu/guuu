const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { ReadableStream } = require('node:stream/web');

const repoRoot = path.resolve(__dirname, '..');
const queuePath = path.join(repoRoot, 'peergos-mediacenter/assets/js/upload-queue.js');
const MAX_CHUNK = 1 * 1024 * 1024;
const testGrant = () => ({ grantId: 'preview-upload', write: true, persist: false, granted: 1, stale: false });

function read(relativePath) {
  return fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');
}

function loadQueueWindow(mediaLimits = {}, navigator = { deviceMemory: 8, hardwareConcurrency: 8 }) {
  const source = fs.readFileSync(queuePath, 'utf8');
  const window = { PEERGOS_MEDIA_LIMITS: mediaLimits };
  if (navigator !== undefined) window.navigator = navigator;
  vm.runInNewContext(source, {
    window,
    Blob,
    Promise,
    Set,
    Map,
    Error,
    TypeError,
    Number,
    String,
    Math,
    encodeURIComponent,
    decodeURIComponent,
    setTimeout,
    clearTimeout,
  }, { filename: 'peergos-mediacenter/assets/js/upload-queue.js' });
  return window;
}

function loadQueueFactory(mediaLimits = {}, navigator = undefined) {
  const window = loadQueueWindow(mediaLimits, navigator);
  assert.equal(typeof window.MediaUploadQueue?.createQueue, 'function', 'queue module exposes a DOM-free test factory');
  return window.MediaUploadQueue.createQueue;
}

function fakeFile(relativePath, size = 1, type = '') {
  const name = relativePath.split('/').pop();
  const slices = [];
  return {
    name,
    size,
    type,
    webkitRelativePath: relativePath,
    slices,
    slice(start, end) {
      const boundedEnd = Math.min(end ?? size, size);
      const length = Math.max(0, boundedEnd - start);
      slices.push({ start, end: boundedEnd, size: length });
      return new Blob([new Uint8Array(length)]);
    },
  };
}

function okResponse(status = 201, headers = {}) {
  const normalizedHeaders = new Map(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (name) => normalizedHeaders.get(name.toLowerCase()) ?? null },
    async json() { return {}; },
    async text() { return ''; },
  };
}

function streamedResponse(status, headers, bytes, chunkBytes = bytes.byteLength) {
  let offset = 0;
  const metrics = { maxChunkBytes: 0, cancelCount: 0 };
  const body = new ReadableStream({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      const end = Math.min(bytes.byteLength, offset + chunkBytes);
      const chunk = bytes.subarray(offset, end);
      metrics.maxChunkBytes = Math.max(metrics.maxChunkBytes, chunk.byteLength);
      offset = end;
      controller.enqueue(chunk);
    },
    cancel() { metrics.cancelCount += 1; },
  }, { highWaterMark: 0 });
  return { ...okResponse(status, headers), body, metrics };
}

function queueOptions(overrides = {}) {
  const calls = [];
  const client = {
    uploadFileUrl(grant, relativePath) {
      return `/peergos-api/v0/folder/${encodeURIComponent(grant.grantId)}/${relativePath.split('/').map(encodeURIComponent).join('/')}`;
    },
    async listUploadFolder() { return { files: [], subFolders: [] }; },
  };
  return {
    calls,
    options: {
      client,
      locks: {
        request(name, _options, callback) {
          return Promise.resolve().then(() => callback({ name }));
        },
      },
      checkRemote: async () => false,
      rangeProbe: async (_grant, _path, _start, _end, expectedTotal) => ({
        confirmed: true,
        remoteSize: expectedTotal,
      }),
      fetchImpl: async (url, request = {}) => {
        const bodySize = request.body?.size ?? request.body?.byteLength ?? 0;
        calls.push({ url, method: request.method ?? 'GET', bodySize, headers: request.headers ?? {} });
        return okResponse(request.method === 'PATCH' ? 204 : 201);
      },
      ...overrides,
    },
  };
}

function makeQueue(overrides = {}, mediaLimits = {}) {
  const { calls, options } = queueOptions(overrides);
  return { calls, queue: loadQueueFactory(mediaLimits)(options) };
}

test('Media Center presents the folder uploader without changing the existing explicit library scan', () => {
  const html = read('peergos-mediacenter/assets/index.html');
  const source = read('peergos-mediacenter/assets/js/app.js');
  assert.match(html, /upload-queue\.js/i, 'the queue module is loaded locally');
  assert.match(html, /webkitdirectory/i, 'users can select a directory');
  assert.match(html, /\.mkv/i);
  assert.match(html, /\.mp4/i);
  assert.match(html, /aria-live=["']polite["']/i, 'queue progress is announced accessibly');
  assert.match(source, /Scanner la bibliothèque|scan-button/i, 'library scanning remains a separate action');
  assert.doesNotMatch(source, /scanMediaLibrary\s*\(\s*\)\s*;?\s*(?:await\s+)?(?:upload|queue)/i,
    'uploads do not trigger a scan for every file');
});

test('upload introduction explains bounded cooperative pacing and network wait', () => {
  const html = read('peergos-mediacenter/assets/index.html');
  const match = html.match(/<p\s+class=["']upload-intro["']>([\s\S]*?)<\/p>/i);
  assert.ok(match, 'the upload introduction is present');
  const intro = match[1];
  assert.match(intro, /un par un/i, 'transfers remain sequential');
  assert.match(intro, /1 Mio maximum/i, 'the technical block limit is visible');
  assert.match(intro, /temps passé à attendre le réseau est déduit/i, 'network time is accounted for');
  assert.match(intro, /25 ms/, 'the cooperative wait is bounded');
  assert.match(intro, /ni chargées intégralement en mémoire ni converties/i);
});

test('upload queue avoids full-file reads and range recovery uses bounded windows', () => {
  const source = fs.readFileSync(queuePath, 'utf8');
  assert.doesNotMatch(source, /(?:item|file)\.arrayBuffer\s*\(|readAsArrayBuffer|FileReader/i,
    'the complete File is never copied into an ArrayBuffer');
  assert.match(source, /\.slice\s*\(/, 'the transfer path slices file ranges before sending');
  assert.match(source, /function compareRangeStreams\(/,
    'retry verification compares remote and local streams without materializing either complete buffer');
  assert.match(source, /MAX_RANGE_COMPARE_PART_BYTES\s*=\s*1024\s*\*\s*1024/,
    'local comparison reads are capped at one MiB');
  assert.match(source, /file\.slice\(localWindowStart,\s*localWindowEnd\)[\s\S]{0,160}arrayBuffer\(\)/,
    'only one bounded local file window is materialized at a time');
  assert.match(source, /blockLength\s*>\s*MAX_CHUNK_BYTES/);
  assert.match(source, /chunk\.size\s*>\s*MAX_CHUNK_BYTES/);
});

test('media lock is shared with Clip Studio and busy upload start performs no I/O', async () => {
  const requested = [];
  const lockManager = {
    request(name, options, callback) {
      requested.push({ name, options });
      return Promise.resolve().then(() => callback(null));
    },
  };
  let listCalls = 0;
  const { queue, calls } = makeQueue({
    locks: lockManager,
    client: {
      uploadFileUrl(grant, relativePath) { return `/upload/${grant.grantId}/${relativePath}`; },
      async listUploadFolder() { listCalls += 1; return { files: [], subFolders: [] }; },
    },
  });
  queue.enqueue([fakeFile('Films/locked.mkv', 10, 'video/x-matroska')]);

  await assert.rejects(queue.start(testGrant()), (error) => {
    assert.equal(error.code, 'MEDIA_RESOURCE_BUSY');
    assert.match(error.message, /déjà actif/);
    return true;
  });
  assert.equal(requested.length, 1);
  assert.equal(requested[0].name, 'guuu-media-resource-v1');
  assert.equal(requested[0].options.mode, 'exclusive');
  assert.equal(requested[0].options.ifAvailable, true);
  assert.equal(queue.getItems()[0].status, 'queued', 'busy leaves the row eligible for a later start');
  assert.equal(listCalls, 0, 'busy is detected before remote folder lookup');
  assert.equal(calls.length, 0, 'busy is detected before upload requests');

  const clipSource = read('peergos-clip-studio/assets/js/app.js');
  assert.match(clipSource, /const MEDIA_RESOURCE_LOCK_NAME = ['"]guuu-media-resource-v1['"]/);
  assert.match(clipSource, /mode: ['"]exclusive['"], ifAvailable: true/);
  const clipLoad = clipSource.slice(clipSource.indexOf('async function loadPeergosPath'), clipSource.indexOf('\n  async function pickFromPeergos'));
  const loadLockIndex = clipLoad.indexOf('PeergosMediaResourceLock.run');
  const loadFetchIndex = clipLoad.indexOf('fetch(');
  assert.ok(loadLockIndex >= 0 && loadFetchIndex > loadLockIndex,
    'Clip Studio acquires the shared lock before fetching/reading a Peergos file');
  const clipProcess = clipSource.slice(clipSource.indexOf('async function processMedia'), clipSource.indexOf('\n  function start()'));
  assert.match(clipProcess, /CLIP_PROCESSING_SUSPENDED_MESSAGE/);
  assert.doesNotMatch(clipProcess, /PeergosMediaResourceLock\.run|ensureFFmpeg\(|arrayBuffer\(/,
    'the suspended Clip Studio path cannot initialize FFmpeg or read the selected file');
  assert.match(read('peergos-mediacenter/assets/js/app.js'), /upload-target-status/,
    'the Media Center has a visible status target for lock errors');
  assert.match(read('peergos-mediacenter/assets/js/app.js'), /catch \(error\)\s*\{\s*\$\('#upload-target-status'\)\.textContent = error\.message/,
    'busy errors are displayed to the user');
  assert.match(read('peergos-mediacenter/assets/js/app.js'), /Web Locks est indisponible[\s\S]{0,180}aucun upload ni traitement média ne démarre/,
    'the UI explains that media tasks fail closed when coordination is unavailable');
});

test('shared media lock releases after success/rejection and missing API fails closed', async () => {
  const window = loadQueueWindow();
  const helper = window.PeergosMediaResourceLock;
  assert.equal(helper.name, 'guuu-media-resource-v1');
  let active = false;
  let releases = 0;
  const lockManager = {
    request(name, options, callback) {
      assert.equal(name, helper.name);
      assert.equal(options.mode, 'exclusive');
      assert.equal(options.ifAvailable, true);
      active = true;
      return Promise.resolve()
        .then(() => callback({ name }))
        .finally(() => { active = false; releases += 1; });
    },
  };

  assert.equal(await helper.run(() => {
    assert.equal(active, true, 'task executes while the lock is held');
    return 'done';
  }, lockManager), 'done');
  assert.equal(active, false);
  await assert.rejects(helper.run(() => {
    assert.equal(active, true, 'rejected task still runs inside the held lock');
    return Promise.reject(new Error('synthetic timeout'));
  }, lockManager), /synthetic timeout/);
  assert.equal(active, false, 'rejection/timeout settles before the lock is released');
  assert.equal(releases, 2);

  assert.equal(helper.isSupported(null), false);
  let fallbackRan = false;
  await assert.rejects(helper.run(() => { fallbackRan = true; return 'unlocked'; }, null), (error) => {
    assert.equal(error.code, 'MEDIA_RESOURCE_LOCK_UNAVAILABLE');
    return true;
  });
  assert.equal(fallbackRan, false, 'the absent-API path does not start an uncoordinated task');
  const centerHtml = read('peergos-mediacenter/assets/index.html');
  const clipSource = read('peergos-clip-studio/assets/js/app.js');
  assert.match(centerHtml, /autre onglet|cet onglet|profil/i);
  assert.match(clipSource, /aucune tâche média ne démarre/,
    'Clip Studio fails closed when Web Locks is unavailable');
  assert.match(clipSource, /FFmpeg WASM travaille dans un Worker/,
    'the UI does not claim to impose a process CPU or memory cap');
});

test('1000 synthetic files are queued in stable relative-path order and only one transfer is active', async () => {
  let releaseFirst;
  let firstCallStarted;
  const firstStarted = new Promise((resolve) => { firstCallStarted = resolve; });
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
  let active = 0;
  let maxActive = 0;
  let callCount = 0;
  const order = [];
  const { queue } = makeQueue({
    fetchImpl: async (url, request = {}) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      callCount += 1;
      const pathFromUrl = url.split('/folder/')[1].split('/').slice(1).map(decodeURIComponent).join('/');
      if (request.method !== 'PATCH') order.push(pathFromUrl);
      if (callCount === 1) {
        firstCallStarted();
        await firstGate;
      }
      active -= 1;
      return okResponse(request.method === 'PATCH' ? 204 : 201);
    },
  });

  const files = Array.from({ length: 1000 }, (_value, index) => {
    const extension = index % 2 === 0 ? 'mkv' : 'mp4';
    return fakeFile(`Films/Season 01/Episode ${String(99 - index).padStart(3, '0')}.${extension}`, 8, extension === 'mkv' ? 'video/x-matroska' : 'video/mp4');
  });
  const queued = queue.enqueue(files);
  assert.equal(queued.length, 1000);
  assert.equal(queue.getState().queuedFiles, 1000);
  const queueView = queue.getItems();
  const queuePaths = Array.from(queueView, (entry) => entry.relativePath);
  assert.deepEqual(queuePaths, [...queuePaths].sort());

  const run = queue.start(testGrant());
  await firstStarted;
  await Promise.resolve();
  assert.equal(callCount, 1, 'a later file must not start before the current transfer resolves');
  releaseFirst();
  await run;

  assert.equal(maxActive, 1);
  assert.equal(order.length, 1000);
  assert.deepEqual(order, [...order].sort(), 'relative paths are uploaded in stable order');
  assert.ok(queue.getItems().every((entry) => entry.status === 'done'));
});

test('large videos are sent through Blob slices no larger than one MiB', async () => {
  const { queue, calls } = makeQueue();
  const file = fakeFile('Films/large.mkv', MAX_CHUNK * 2 + 17, 'video/x-matroska');
  queue.enqueue([file]);
  await queue.start(testGrant());

  assert.deepEqual(file.slices.map((part) => part.size), [MAX_CHUNK, MAX_CHUNK, 17]);
  assert.deepEqual(calls.map((call) => call.method), ['PUT', 'PATCH', 'PATCH']);
  assert.ok(calls.every((call) => call.bodySize <= MAX_CHUNK));
  assert.equal(calls.reduce((total, call) => total + call.bodySize, 0), file.size);
});

test('MKV selection accepts registered video/matroska and retains legacy/octet-stream MIME handling', () => {
  const { queue } = makeQueue();
  const selected = queue.enqueue([
    fakeFile('Films/modern.mkv', 3, 'video/matroska'),
    fakeFile('Films/legacy-video.mkv', 3, 'video/x-matroska'),
    fakeFile('Films/legacy-application.mkv', 3, 'application/x-matroska'),
    fakeFile('Films/octet-stream.mkv', 3, 'application/octet-stream'),
  ]);

  assert.equal(selected.length, 4);
  assert.ok(selected.every((item) => item.status === 'queued' && !item.error),
    'all supported MKV media types remain selectable');
  assert.equal(selected[0].mimeType, 'video/matroska', 'the registered modern type is preserved');
  assert.equal(selected[1].mimeType, 'video/x-matroska', 'the common legacy video type remains preserved');
  assert.equal(selected[2].mimeType, 'application/x-matroska', 'the legacy application type remains preserved');
  assert.equal(selected[3].mimeType, 'video/x-matroska', 'generic binary MIME keeps the MKV extension fallback');
});

test('public chunk configuration can lower transfers but never raise the hard one MiB ceiling', async () => {
  const lowered = makeQueue({}, { uploadChunkBytes: 1024 });
  assert.equal(lowered.queue.getState().chunkSize, 1024);
  const smallFile = fakeFile('Films/lowered.mkv', 2049, 'video/x-matroska');
  await lowered.queue.enqueue([smallFile]);
  await lowered.queue.start(testGrant());
  assert.deepEqual(smallFile.slices.map((part) => part.size), [1024, 1024, 1]);

  const attemptedRaise = makeQueue({}, { uploadChunkBytes: MAX_CHUNK * 2 });
  assert.equal(attemptedRaise.queue.getState().chunkSize, MAX_CHUNK);
  const largeFile = fakeFile('Films/hard-cap.mp4', MAX_CHUNK + 1, 'video/mp4');
  await attemptedRaise.queue.enqueue([largeFile]);
  await attemptedRaise.queue.start(testGrant());
  assert.deepEqual(largeFile.slices.map((part) => part.size), [MAX_CHUNK, 1]);
});

test('the queue accepts hundreds of File references without reading their content and caps entries at 1000', () => {
  const { queue } = makeQueue({}, { uploadMaxFiles: 5000 });
  const files = Array.from({ length: 1002 }, (_value, index) => {
    const file = fakeFile(`Films/Bulk/film-${String(index).padStart(4, '0')}.mkv`, 1, 'video/x-matroska');
    file.arrayBuffer = () => { throw new Error('bulk enqueue must not read complete File contents'); };
    return file;
  });

  const added = queue.enqueue(files);
  assert.equal(added.length, 1000);
  assert.equal(added.limitInfo.omittedByFileLimit, 2);
  assert.equal(queue.getItems().length, 1000, 'entries and corresponding DOM rows remain bounded');
  assert.equal(queue.getState().queuedFiles, 1000);
  assert.equal(queue.getState().queuedBytes, 1000);
});

test('the cumulative upload byte cap rejects only files that would exceed the remaining allowance', () => {
  const { queue } = makeQueue({}, { uploadMaxBytes: 16 });
  const files = [
    fakeFile('Films/first.mkv', 10, 'video/x-matroska'),
    fakeFile('Films/too-large.mp4', 7, 'video/mp4'),
    fakeFile('Films/last.mp4', 6, 'video/mp4'),
  ];
  for (const file of files) file.arrayBuffer = () => { throw new Error('queue limits must be checked without reading File contents'); };

  const added = queue.enqueue(files);
  const statuses = new Map(added.map((item) => [item.relativePath, item.status]));
  assert.equal(statuses.get('first.mkv'), 'queued');
  assert.equal(statuses.get('too-large.mp4'), 'rejected');
  assert.equal(statuses.get('last.mp4'), 'queued');
  assert.equal(added.limitInfo.rejectedByByteLimit, 1);
  assert.equal(queue.getState().queuedBytes, 16);
  assert.equal(queue.getState().queuedFiles, 2);
});

test('public cumulative byte configuration cannot raise the hard two TiB queue ceiling', () => {
  const { queue } = makeQueue({}, { uploadMaxBytes: 2 * 1024 ** 4 + 1 });
  assert.equal(queue.getState().maxBytes, 2 * 1024 ** 4);
});

test('completed uploads release their File reference and queue rendering coalesces progress updates', () => {
  const queueSource = fs.readFileSync(queuePath, 'utf8');
  assert.match(queueSource, /item\.status = "done";[\s\S]{0,100}item\.file = null;/,
    'a completed item no longer retains the browser File object');
  assert.match(queueSource, /PROGRESS_EMIT_INTERVAL_MS\s*=\s*1000/,
    'full queue snapshots for byte progress are limited to one per second');

  const appSource = read('peergos-mediacenter/assets/js/app.js');
  const renderScheduler = /function scheduleUploadQueueRender\([^)]*\)\s*\{([\s\S]*?)\n  \}/.exec(appSource)?.[1];
  assert.ok(renderScheduler, 'the upload renderer has a dedicated scheduler');
  assert.match(renderScheduler, /if \(state\.uploadRenderTimer !== null\) return;/,
    'updates arriving inside a scheduled window share one render');
  assert.match(renderScheduler, /window\.setTimeout\([\s\S]*?,\s*250\);/,
    'bulk progress renders are limited to at most four per second');
  assert.match(renderScheduler, /state\.uploadRenderTimer = null;\s*renderUploadQueue\(state\.uploadRenderItems, state\.uploadRenderQueueState\);/,
    'the next update can schedule a fresh render after the timer fires');
});

test('mass queues render 100 visible rows while global totals and the active file stay visible', () => {
  const html = read('peergos-mediacenter/assets/index.html');
  const appSource = read('peergos-mediacenter/assets/js/app.js');
  const css = read('peergos-mediacenter/assets/css/app.css');

  assert.match(appSource, /const UPLOAD_ROWS_PER_PAGE\s*=\s*100/,
    'the DOM row count has a fixed ceiling independent of the total queue size');
  assert.match(appSource, /const pageCount = Math\.max\(1, Math\.ceil\(items\.length \/ UPLOAD_ROWS_PER_PAGE\)\)/,
    'page navigation is derived from the whole queue');
  assert.match(appSource, /const visibleItems = items\.slice\(pageStart, pageStart \+ UPLOAD_ROWS_PER_PAGE\)/,
    'only one bounded page is rendered at a time');
  assert.match(appSource, /for \(const item of items\)/,
    'status and byte totals traverse the complete queue');
  assert.match(appSource, /for \(let itemIndex = 0; itemIndex < visibleItems\.length/,
    'DOM updates traverse only the visible page');
  assert.match(appSource, /const total = items\.length/);
  assert.match(appSource, /const activeNode = \$\('#upload-active-item'\)/,
    'the active file is announced even when it is on another page');
  assert.match(appSource, /upload-active-item[\s\S]{0,500}activeLabel/);

  for (const id of ['upload-queue-pages', 'upload-page-prev', 'upload-page-next', 'upload-page-label', 'upload-active-item']) {
    assert.match(html, new RegExp(`id=["']${id}["']`), `missing upload UI control #${id}`);
  }
  assert.match(html, /id=["']upload-queue-pages["'][^>]*aria-label=/,
    'pagination is named for assistive technology');
  assert.match(css, /\.upload-queue-pages\[hidden\]\s*\{\s*display:\s*none\s*;?\s*\}/,
    'the unused pagination controls remain hidden for short queues');
});

test('the queue requires an explicit current write grant and accepts temporary grants', async () => {
  const { queue, calls } = makeQueue();
  queue.enqueue([fakeFile('Films/valid.mp4', 2, 'video/mp4')]);
  await assert.rejects(queue.start({ ...testGrant(), write: false }), /grant valide avec écriture/i);
  await assert.rejects(queue.start({ ...testGrant(), stale: true }), /grant valide avec écriture/i);
  await queue.start(testGrant());
  assert.equal(calls.length, 1, 'a temporary persist:false write grant is sufficient');
});

test('pause waits for the current block, and queued items can be removed before resume', async () => {
  let releaseBlock;
  let blockStarted;
  const started = new Promise((resolve) => { blockStarted = resolve; });
  const gate = new Promise((resolve) => { releaseBlock = resolve; });
  const calls = [];
  const { queue } = makeQueue({
    fetchImpl: async (_url, request = {}) => {
      calls.push(request.method);
      if (calls.length === 1) {
        blockStarted();
        await gate;
      }
      return okResponse(request.method === 'PATCH' ? 204 : 201);
    },
  });
  const activeFile = fakeFile('Movies/active.mp4', MAX_CHUNK + 1, 'video/mp4');
  const pendingFile = fakeFile('Movies/pending.mkv', 2, 'video/x-matroska');
  const entries = queue.enqueue([activeFile, pendingFile]);
  const pending = entries.find((entry) => entry.relativePath.endsWith('pending.mkv'));
  const run = queue.start(testGrant());
  await started;
  queue.pause();
  assert.equal(queue.remove(pending.id), true, 'an unstarted item can be removed');
  releaseBlock();
  await run;

  assert.deepEqual(calls, ['PUT'], 'pause takes effect after the acknowledged block');
  const active = queue.getItems().find((entry) => entry.relativePath.endsWith('active.mp4'));
  assert.equal(active.offset, MAX_CHUNK);
  assert.equal(active.status, 'paused');
  assert.equal(queue.getItems().some((entry) => entry.id === pending.id), false);

  await queue.start(testGrant());
  assert.deepEqual(calls, ['PUT', 'PATCH']);
  assert.equal(queue.getItems().find((entry) => entry.relativePath.endsWith('active.mp4')).status, 'done');
});

test('stopAfterCurrentBlock lets the in-flight block finish and leaves later files queued', async () => {
  let releaseBlock;
  let blockStarted;
  const started = new Promise((resolve) => { blockStarted = resolve; });
  const gate = new Promise((resolve) => { releaseBlock = resolve; });
  const calls = [];
  const { queue } = makeQueue({
    fetchImpl: async (_url, request = {}) => {
      calls.push(request.method);
      if (calls.length === 1) {
        blockStarted();
        await gate;
      }
      return okResponse(request.method === 'PATCH' ? 204 : 201);
    },
  });
  const activeFile = fakeFile('Movies/active.mkv', MAX_CHUNK + 1, 'video/x-matroska');
  const queuedFile = fakeFile('Movies/queued.mp4', 3, 'video/mp4');
  const items = queue.enqueue([activeFile, queuedFile]);
  const run = queue.start(testGrant());
  await started;
  const stopped = queue.stopAfterCurrentBlock();
  releaseBlock();
  await Promise.all([run, stopped]);

  assert.deepEqual(calls, ['PUT'], 'stop does not abort or start another network block');
  const active = queue.getItems().find((entry) => entry.relativePath.endsWith('active.mkv'));
  const queued = queue.getItems().find((entry) => entry.id === items.find((item) => item.relativePath.endsWith('queued.mp4')).id);
  assert.equal(active.offset, MAX_CHUNK, 'the acknowledged block is retained for safe resume');
  assert.equal(active.status, 'paused');
  assert.equal(queued.status, 'queued');
});

test('duplicate paths are skipped by default and malformed or unsupported entries are rejected', async () => {
  const existing = new Set(['exists.mp4']);
  const { queue, calls } = makeQueue({
    checkRemote: async (_grant, relativePath) => existing.has(relativePath),
  });
  const entries = queue.enqueue([
    fakeFile('Films/exists.mp4', 10, 'video/mp4'),
    fakeFile('Films/exists.mp4', 11, 'video/mp4'),
    fakeFile('Selected/../escape.mkv', 12, 'video/x-matroska'),
    fakeFile('Films/.hidden.mp4', 13, 'video/mp4'),
    fakeFile('Films/mime-mismatch.mkv', 14, 'video/mp4'),
    fakeFile('Films/unsupported.mov', 13, 'video/quicktime'),
  ]);
  assert.ok(entries.some((entry) => entry.status.includes('duplicate')));
  assert.ok(entries.some((entry) => entry.error), 'invalid paths and unsupported types have readable errors');
  await queue.start(testGrant());
  assert.equal(calls.length, 0, 'remote or local duplicates and rejected files are not uploaded');
});

test('default retry compares only the last confirmed range and never resends an uncertain append', async () => {
  let remoteBytes = new Uint8Array();
  const methods = [];
  const rangeResponses = [];
  const { queue } = makeQueue({
    rangeProbe: null,
    fetchImpl: async (_url, request = {}) => {
      methods.push({ method: request.method, range: request.headers?.Range });
      if (request.method === 'PUT') {
        remoteBytes = new Uint8Array(await request.body.arrayBuffer());
        return okResponse(503, { 'Content-Length': '0' });
      }
      const match = String(request.headers?.Range || '').match(/^bytes=(\d+)-(\d+)$/);
      if (!match) return okResponse(416);
      const start = Number(match[1]);
      const end = Math.min(Number(match[2]), remoteBytes.length - 1);
      const bytes = remoteBytes.slice(start, end + 1);
      const headers = {
          'Content-Range': `bytes ${start}-${end}/${remoteBytes.length}`,
      };
      // Omit Content-Length to prove that verification still remains bounded.
      const response = streamedResponse(206, headers, bytes, 1);
      rangeResponses.push(response);
      return response;
    },
  });
  const file = fakeFile('Library/uncertain.mp4', 8, 'video/mp4');
  const [entry] = queue.enqueue([file]);
  await queue.start(testGrant());
  assert.equal(queue.getItems().find((item) => item.id === entry.id).status, 'needs-review');
  assert.equal(await queue.retry(entry.id), true, JSON.stringify(queue.getItems()));

  assert.deepEqual(methods, [
    { method: 'PUT', range: undefined },
    { method: 'GET', range: 'bytes=0-0' },
    { method: 'GET', range: 'bytes=0-7' },
  ]);
  assert.equal(queue.getItems().find((item) => item.id === entry.id).status, 'done');
  assert.ok(rangeResponses[0].metrics.cancelCount >= 1, 'the one-byte probe body is cancelled without reading it');
  assert.ok(rangeResponses[1].metrics.maxChunkBytes <= 1, 'the missing-Content-Length response is consumed in bounded pieces');
});

test('default retry fails closed and cancels an oversized range stream without Content-Length', async () => {
  let writes = 0;
  let streamedRange;
  const { queue } = makeQueue({
    rangeProbe: null,
    fetchImpl: async (_url, request = {}) => {
      if (request.method === 'PUT') {
        writes += 1;
        return okResponse(503);
      }
      const requested = String(request.headers?.Range || '');
      if (requested === 'bytes=0-0') {
        return streamedResponse(206, { 'Content-Range': 'bytes 0-0/8' }, Uint8Array.of(0), 1);
      }
      const response = streamedResponse(206, { 'Content-Range': 'bytes 0-7/8' }, new Uint8Array(9), 9);
      streamedRange = response;
      return response;
    },
  });
  const [entry] = queue.enqueue([fakeFile('Library/oversized-range.mkv', 8, 'video/x-matroska')]);
  await queue.start(testGrant());
  assert.equal(await queue.retry(entry.id), false);
  assert.equal(writes, 1, 'no uncertain range is appended after verification fails');
  assert.ok(streamedRange.metrics.cancelCount >= 1, 'the oversized remote body is cancelled immediately');
  assert.equal(queue.getItems().find((item) => item.id === entry.id).status, 'needs-review');
});

test('range recovery compares a multi-MiB response using bounded local windows', async () => {
  const fileSize = 3 * 1024 * 1024 + 17;
  let remoteBytes = new Uint8Array();
  const streamedParts = [];
  const { queue } = makeQueue({
    rangeProbe: null,
    fetchImpl: async (_url, request = {}) => {
      if (request.method === 'PUT') {
        remoteBytes = new Uint8Array(await request.body.arrayBuffer());
        return okResponse(503);
      }
      if (request.method === 'PATCH') {
        const addition = new Uint8Array(await request.body.arrayBuffer());
        const combined = new Uint8Array(remoteBytes.length + addition.length);
        combined.set(remoteBytes);
        combined.set(addition, remoteBytes.length);
        remoteBytes = combined;
        return okResponse(204);
      }
      const match = String(request.headers?.Range || '').match(/^bytes=(\d+)-(\d+)$/);
      if (!match) return okResponse(416);
      const start = Number(match[1]);
      const end = Math.min(Number(match[2]), remoteBytes.length - 1);
      const bytes = remoteBytes.subarray(start, end + 1);
      const response = streamedResponse(206, { 'Content-Range': `bytes ${start}-${end}/${remoteBytes.length}` }, bytes, fileSize);
      streamedParts.push(response);
      return response;
    },
  });
  const [entry] = queue.enqueue([fakeFile('Library/multi-megabyte.mp4', fileSize, 'video/mp4')]);
  await queue.start(testGrant());
  assert.equal(await queue.retry(entry.id), true, JSON.stringify(queue.getItems()));
  assert.equal(queue.getItems().find((item) => item.id === entry.id).status, 'done', JSON.stringify(queue.getItems()));
  assert.ok(streamedParts.length >= 2);
  assert.ok(streamedParts.every((response) => response.metrics.maxChunkBytes <= MAX_CHUNK));
  assert.equal(streamedParts.at(-1).metrics.maxChunkBytes, MAX_CHUNK,
    'the verified remote block stays bounded to one MiB');
});

test('an unverifiable Content-Range stays needs-review and blocks automatic retransmission', async () => {
  let writeCalls = 0;
  const { queue } = makeQueue({
    fetchImpl: async (_url, request = {}) => {
      if (request.method === 'PUT') {
        writeCalls += 1;
        return okResponse(503);
      }
      return {
        ...okResponse(206, { 'Content-Range': 'bytes 0-0/999', 'Content-Length': '1' }),
        body: { async cancel() {} },
      };
    },
  });
  const [entry] = queue.enqueue([fakeFile('Library/uncertain.mkv', 8, 'video/x-matroska')]);
  await queue.start(testGrant());
  assert.equal(await queue.retry(entry.id), false);

  const item = queue.getItems().find((current) => current.id === entry.id);
  assert.equal(item.status, 'needs-review');
  assert.match(item.error, /taille distante|vérifiez/i);
  assert.equal(writeCalls, 1, 'a mismatched remote size is never appended or replaced automatically');
});

test('a failed chunk is retryable only after range verification confirms the acknowledged offset', async () => {
  let failOnce = true;
  const probes = [];
  const { queue, calls } = makeQueue({
    fetchImpl: async (url, request = {}) => {
      calls.push({ url, method: request.method });
      if (failOnce) {
        failOnce = false;
        return okResponse(503);
      }
      return okResponse(request.method === 'PATCH' ? 204 : 201);
    },
    rangeProbe: async (_grant, item, attempt) => {
      probes.push({ relativePath: item.relativePath, ...attempt });
      return { state: 'unwritten', remoteSize: attempt.start };
    },
  });
  const file = fakeFile('Films/retry.mkv', MAX_CHUNK + 9, 'video/x-matroska');
  const [entry] = queue.enqueue([file]);
  await queue.start(testGrant());
  assert.ok(queue.getItems().find((item) => item.id === entry.id).error);
  assert.equal(await queue.retry(entry.id), true);

  assert.ok(probes.length >= 1, 'retry checks the remote byte range before appending');
  assert.deepEqual(calls.map((call) => call.method), ['PUT', 'PUT', 'PATCH']);
  assert.equal(queue.getItems().find((item) => item.id === entry.id).status, 'done');
});


test('network wait counts toward pacing and never causes an additional upload delay', async () => {
  let clock = 0;
  let activeRequests = 0;
  let maxActiveRequests = 0;
  const sleeps = [];
  const writes = [];
  const { queue } = makeQueue({
    now: () => clock,
    sleep: async (ms) => { sleeps.push(ms); clock += ms; },
    fetchImpl: async (_url, request) => {
      activeRequests += 1;
      maxActiveRequests = Math.max(maxActiveRequests, activeRequests);
      writes.push({ method: request.method, size: request.body.size });
      clock += 750;
      await Promise.resolve();
      activeRequests -= 1;
      return okResponse(request.method === 'PUT' ? 201 : 204);
    },
  });
  const file = fakeFile('Library/network-bound.mp4', MAX_CHUNK * 2 + 17, 'video/mp4');
  queue.enqueue([file]);
  await queue.start(testGrant());
  assert.equal(queue.getItems()[0].status, 'done');
  assert.equal(maxActiveRequests, 1, 'a new chunk never starts before the previous acknowledgement');
  assert.deepEqual(writes.map((entry) => entry.method), ['PUT', 'PATCH', 'PATCH']);
  assert.deepEqual(writes.map((entry) => entry.size), [MAX_CHUNK, MAX_CHUNK, 17]);
  assert.deepEqual(sleeps, [], 'network time already exceeds the pacing target');
  assert.equal(queue.getState().chunkSize, MAX_CHUNK);
});

test('a late visible timer cannot permanently shrink chunks or the effective duty cycle', async () => {
  let clock = 0;
  const sleeps = [];
  const writes = [];
  const { queue } = makeQueue({
    now: () => clock,
    document: { hidden: false, visibilityState: 'visible' },
    onCheckpoint: (reason) => { if (reason === 'upload-attempt') clock += 5; },
    sleep: async (ms) => { sleeps.push(ms); clock += ms + 120; },
    fetchImpl: async (_url, request) => {
      writes.push(request.body.size);
      return okResponse(request.method === 'PUT' ? 201 : 204);
    },
  });
  const before = queue.getState();
  queue.enqueue([fakeFile('Library/timer-lag.mkv', MAX_CHUNK * 3 + 1, 'video/x-matroska')]);
  await queue.start(testGrant());
  const after = queue.getState();
  assert.equal(queue.getItems()[0].status, 'done');
  assert.ok(sleeps.length > 0, 'synthetic synchronous work invokes cooperative yielding');
  assert.ok(sleeps.every((ms) => ms > 0 && ms <= 25), 'each yield is bounded');
  assert.equal(after.chunkSize, before.chunkSize);
  assert.equal(after.effectiveUploadDutyCyclePercent, before.effectiveUploadDutyCyclePercent);
  assert.deepEqual(writes, [MAX_CHUNK, MAX_CHUNK, MAX_CHUNK, 1]);
});
