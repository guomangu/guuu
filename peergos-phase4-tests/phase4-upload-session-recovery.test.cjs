const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { ReadableStream } = require('node:stream/web');

const repoRoot = path.resolve(__dirname, '..');
const queuePath = path.join(repoRoot, 'peergos-mediacenter/assets/js/upload-queue.js');
const storePath = path.join(repoRoot, 'peergos-mediacenter/assets/js/upload-session-store.js');
const grantA = { grantId: 'synthetic-grant-a', write: true, persist: false, granted: 1, stale: false };
const fingerprintA = 'a'.repeat(64);
const fingerprintB = 'b'.repeat(64);

function read(relativePath) {
  return fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');
}

function loadQueueWindow() {
  const window = { navigator: {} };
  vm.runInNewContext(fs.readFileSync(queuePath, 'utf8'), {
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
    Date,
    Array,
    Uint8Array,
    ArrayBuffer,
    encodeURIComponent,
    decodeURIComponent,
    setTimeout,
    clearTimeout,
  }, { filename: 'peergos-mediacenter/assets/js/upload-queue.js' });
  return window;
}

function makeFile(relativePath, bytes = [11, 22, 33, 44], overrides = {}) {
  const data = Uint8Array.from(bytes);
  const name = relativePath.split('/').pop();
  return {
    name,
    size: data.byteLength,
    type: 'video/x-matroska',
    lastModified: 1_800_000_000_000,
    webkitRelativePath: `Selected folder/${relativePath}`,
    slice(start, end) {
      return new Blob([data.slice(start, end)]);
    },
    bytes: data,
    ...overrides,
  };
}

function makeLockManager() {
  return {
    request(_name, _options, callback) {
      return Promise.resolve().then(() => callback({ name: 'synthetic-media-lock' }));
    },
  };
}

function response(status, headers = {}, bodyBytes = null) {
  const normalized = new Map(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), String(value)]));
  let body = null;
  if (bodyBytes) {
    const bytes = Uint8Array.from(bodyBytes);
    body = new ReadableStream({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    }, { highWaterMark: 0 });
  }
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (name) => normalized.get(name.toLowerCase()) ?? null },
    body,
    async json() { return {}; },
    async text() { return ''; },
  };
}

function createQueue(overrides = {}) {
  const window = loadQueueWindow();
  const factory = window.MediaUploadQueue.createQueue;
  const calls = [];
  const client = {
    uploadFileUrl(grant, relativePath) {
      return `/mock/folder/${encodeURIComponent(grant.grantId)}/${relativePath.split('/').map(encodeURIComponent).join('/')}`;
    },
    async listUploadFolder() { return { files: [], subFolders: [] }; },
  };
  const queue = factory({
    client,
    locks: makeLockManager(),
    chunkSize: 2,
    uploadDutyCyclePercent: 30,
    checkRemote: async () => false,
    fetchImpl: async (url, request = {}) => {
      calls.push({ url, method: request.method ?? 'GET', headers: request.headers ?? {} });
      return response(request.method === 'PATCH' ? 204 : 201);
    },
    ...overrides,
  });
  return { queue, calls, window };
}

function checkpointedManifest(queue) {
  return queue.getSessionManifest(fingerprintA);
}

function makeOffsetZeroAttemptManifest(relativePath = 'Films/first-put.mkv') {
  return {
    version: 1,
    updatedAt: 1_800_000_000_000,
    destinationFingerprint: fingerprintA,
    items: [{
      relativePath,
      size: 2,
      lastModified: 1_800_000_000_000,
      mimeType: 'video/x-matroska',
      status: 'needs-review',
      offset: 0,
      lastAttempt: { start: 0, end: 2 },
    }],
  };
}

function restoreOffsetZeroAttemptQueue(overrides = {}) {
  const created = createQueue(overrides);
  const source = makeFile('Films/first-put.mkv', [41, 42]);
  restore(created.queue, makeOffsetZeroAttemptManifest());
  assert.equal(created.queue.confirmDestinationFingerprint(fingerprintA), true);
  const attached = created.queue.attachReselectedFiles([source]);
  assert.equal(attached.matched, 1);
  return { ...created, source, item: created.queue.getItems()[0] };
}

function restore(queue, manifest) {
  const result = queue.restoreSessionManifest(manifest);
  assert.equal(result?.ok, true, JSON.stringify(result));
  return result;
}

test('a same-tab manifest restores 128 metadata-only rows without bootstrap writes or requests', () => {
  const sourceFiles = Array.from({ length: 128 }, (_unused, index) => {
    const extension = index % 2 ? 'mp4' : 'mkv';
    const mimeType = extension === 'mp4' ? 'video/mp4' : 'video/x-matroska';
    return makeFile(`Films/Episode-${String(index).padStart(3, '0')}.${extension}`, [index % 255], { type: mimeType });
  });
  const first = createQueue();
  assert.equal(first.queue.confirmDestinationFingerprint(fingerprintA), true);
  first.queue.enqueue(sourceFiles);
  const manifest = checkpointedManifest(first.queue);
  assert.equal(manifest.items.length, 128);
  assert.equal(manifest.version, 1);
  assert.equal(manifest.destinationFingerprint, fingerprintA);
  assert.doesNotMatch(JSON.stringify(manifest), /synthetic-grant-a|"bytes"|"file"|handle/i);

  let checkpointsAtRestore = 0;
  let networkCalls = 0;
  const recovered = createQueue({
    onCheckpoint: () => { checkpointsAtRestore += 1; return true; },
    fetchImpl: async () => { networkCalls += 1; throw new Error('bootstrap network is forbidden'); },
  });
  const result = restore(recovered.queue, manifest);
  assert.equal(result.restored, 128);
  assert.equal(checkpointsAtRestore, 0, 'restoring in-memory rows does not rewrite sessionStorage during boot');
  assert.equal(networkCalls, 0, 'loading a manifest does not probe or upload');
  assert.equal(recovered.queue.getItems().length, 128);
  assert.ok(recovered.queue.getItems().every((item) => item.sourceAttached === false));

  const reselected = sourceFiles.map((file) => makeFile(file.webkitRelativePath.slice('Selected folder/'.length), Array.from(file.bytes), {
    type: file.type,
    lastModified: file.lastModified,
  }));
  const attached = recovered.queue.attachReselectedFiles(reselected);
  assert.deepEqual(JSON.parse(JSON.stringify(attached)), { matched: 128, missing: 0, mismatched: 0, ambiguous: 0, extras: 0 });
  assert.ok(recovered.queue.getItems().every((item) => item.sourceAttached === true));
  assert.equal(networkCalls, 0, 'explicit source re-selection still does not start a transfer');
});

test('source mismatch, ambiguity, and a different destination remain blocked', async () => {
  const original = [
    makeFile('Films/size.mkv', [1, 2]),
    makeFile('Films/time.mkv', [3, 4]),
    makeFile('Films/duplicate.mkv', [5, 6]),
  ];
  const seeded = createQueue();
  seeded.queue.enqueue(original);
  const manifest = checkpointedManifest(seeded.queue);
  const calls = [];
  const recovered = createQueue({
    fetchImpl: async (...args) => { calls.push(args); return response(201); },
  });
  restore(recovered.queue, manifest);
  assert.equal(recovered.queue.confirmDestinationFingerprint(fingerprintB), false);

  const wrongSize = makeFile('Films/size.mkv', [1, 2, 3], { lastModified: original[0].lastModified });
  const wrongTime = makeFile('Films/time.mkv', [3, 4], { lastModified: original[1].lastModified + 1 });
  const duplicateOne = makeFile('Films/duplicate.mkv', [5, 6], { lastModified: original[2].lastModified });
  const duplicateTwo = makeFile('Films/duplicate.mkv', [5, 6], {
    lastModified: original[2].lastModified,
    webkitRelativePath: 'Other root/Films/duplicate.mkv',
  });
  const extra = makeFile('Films/not-in-manifest.mkv', [7]);
  const attached = recovered.queue.attachReselectedFiles([wrongSize, wrongTime, duplicateOne, duplicateTwo, extra]);
  assert.equal(attached.matched, 0);
  assert.equal(attached.mismatched, 2);
  assert.equal(attached.ambiguous, 1);
  assert.equal(attached.extras, 1);
  assert.ok(recovered.queue.getItems().every((item) => item.sourceAttached === false));
  assert.ok(recovered.queue.getItems().every((item) => item.status === 'needs-review'));
  assert.equal(recovered.queue.confirmDestinationFingerprint(fingerprintB), false);
  await assert.rejects(recovered.queue.start({ ...grantA }), /destination|grant|destination|reprise/i);
  assert.equal(calls.length, 0, 'mismatched sources/destination cannot make a request');
  assert.equal(recovered.queue.confirmDestinationFingerprint(fingerprintA), true);
  await recovered.queue.start(grantA);
  assert.equal(calls.length, 0, 'correct destination does not bypass source identity failures');
});

test('source reselection before grant reauthorization preserves the destination fingerprint across reloads', async (t) => {
  const cases = [
    { name: 'offset-zero uncertain first PUT', lastAttempt: { start: 0, end: 2 }, expectsVerification: true },
    { name: 'offset-zero queued file without an attempt', lastAttempt: null, expectsVerification: false },
  ];

  for (const scenario of cases) {
    await t.test(scenario.name, () => {
      const relativePath = `Films/${scenario.name.replaceAll(' ', '-')}.mkv`;
      const source = makeFile(relativePath, [61, 62]);
      const initialManifest = {
        version: 1,
        updatedAt: 1_800_000_000_000,
        destinationFingerprint: fingerprintA,
        items: [{
          relativePath,
          size: source.size,
          lastModified: source.lastModified,
          mimeType: source.type,
          status: scenario.lastAttempt ? 'needs-review' : 'queued',
          offset: 0,
          lastAttempt: scenario.lastAttempt,
        }],
      };
      const checkpoints = [];
      const checkpointResults = [];
      let networkCalls = 0;
      let rangeProbes = 0;
      let folderListings = 0;
      const first = createQueue({
        checkRemote: null,
        onCheckpoint(reason, manifest) {
          checkpoints.push({ reason, manifest: JSON.parse(JSON.stringify(manifest)) });
          checkpointResults.push(true);
          return true;
        },
        client: {
          uploadFileUrl() { throw new Error('upload URL must not be requested during source selection'); },
          async listUploadFolder() {
            folderListings += 1;
            throw new Error('folder listing must not run during source selection');
          },
        },
        rangeProbe: async () => {
          rangeProbes += 1;
          throw new Error('Range probe must not run during source selection');
        },
        fetchImpl: async () => {
          networkCalls += 1;
          throw new Error('network must not run during source selection');
        },
      });

      restore(first.queue, initialManifest);
      assert.equal(checkpoints.length, 0, 'bootstrap restore does not write a checkpoint');
      assert.equal(first.queue.attachReselectedFiles([source]).matched, 1);
      assert.equal(first.queue.getItems()[0].sourceAttached, true);
      assert.equal(first.queue.getItems()[0].status, scenario.lastAttempt ? 'needs-review' : 'queued');
      assert.equal(first.queue.getItems()[0].requiresRemoteVerification, scenario.expectsVerification);
      assert.equal(checkpoints.length, 1, 'source selection is checkpointed before destination grant reauthorization');
      assert.equal(checkpoints[0].reason, 'source-reselected');
      assert.equal(checkpointResults[0], true, 'the checkpoint store reports success without a save warning');

      const saved = checkpoints[0].manifest;
      assert.equal(saved.destinationFingerprint, fingerprintA, 'reselection must retain the saved destination identity');
      assert.equal(saved.items[0].relativePath, relativePath);
      assert.equal(saved.items[0].offset, 0);
      assert.deepEqual(saved.items[0].lastAttempt, scenario.lastAttempt);
      assert.doesNotMatch(JSON.stringify(saved), /synthetic-grant-a|"bytes"|"file"|handle/i, 'the saved checkpoint contains metadata, not media or handles');
      assert.doesNotMatch(first.queue.getItems()[0].error, /save|persist|quota|sauvegarde/i);

      let reloadCheckpointCalls = 0;
      const reloaded = createQueue({
        onCheckpoint: () => { reloadCheckpointCalls += 1; return true; },
        fetchImpl: async () => { networkCalls += 1; throw new Error('reload must not contact the network'); },
        rangeProbe: async () => { rangeProbes += 1; throw new Error('reload must not probe Range'); },
        client: {
          uploadFileUrl() { throw new Error('reload must not request an upload URL'); },
          async listUploadFolder() { folderListings += 1; throw new Error('reload must not list folders'); },
        },
      });
      restore(reloaded.queue, saved);
      const restoredItem = reloaded.queue.getItems()[0];
      assert.equal(restoredItem.sourceAttached, false, 'File bytes are not restored from the session manifest');
      assert.equal(restoredItem.status, 'needs-review', 'source selection is required again after reload');
      assert.equal(restoredItem.offset, 0);
      assert.deepEqual(
        JSON.parse(JSON.stringify(reloaded.queue.getSessionManifest(fingerprintA).items[0].lastAttempt)),
        scenario.lastAttempt,
      );
      assert.equal(restoredItem.requiresRemoteVerification, scenario.expectsVerification);
      assert.equal(reloaded.queue.confirmDestinationFingerprint(fingerprintB), false, 'a different destination remains refused after reload');
      assert.equal(reloadCheckpointCalls, 0);
      assert.equal(networkCalls, 0);
      assert.equal(rangeProbes, 0);
      assert.equal(folderListings, 0);
    });
  }
});

test('checkpoint storage keeps bulk queue snapshots sparse and pre-block checkpoints item-only', async () => {
  const checkpoints = [];
  const requests = [];
  let queue;
  const created = createQueue({
    onCheckpoint(reason, manifest, options) {
      checkpoints.push({ reason, manifest: JSON.parse(JSON.stringify(manifest)), options });
      return true;
    },
    now: () => 0,
    sleep: async () => {},
    fetchImpl: async (_url, request = {}) => {
      requests.push(request.method);
      if (request.method === 'PATCH') queue.stopAfterCurrentBlock();
      return response(request.method === 'PATCH' ? 204 : 201);
    },
  });
  queue = created.queue;

  const bulkFiles = [makeFile('A-first.mkv', [1, 2, 3])];
  for (let index = 1; index < 1000; index += 1) {
    bulkFiles.push(makeFile(`Z-bulk-${String(index).padStart(4, '0')}.mkv`, [index % 255]));
  }
  queue.enqueue(bulkFiles);
  assert.equal(checkpoints.length, 1);
  assert.equal(checkpoints[0].reason, 'enqueue');
  assert.equal(checkpoints[0].manifest.items.length, 1000, 'enqueue persists the complete bounded inventory once');
  assert.equal(checkpoints[0].options, undefined, 'bulk inventory checkpoint is not marked item-only');

  assert.equal(queue.confirmDestinationFingerprint(fingerprintA), true);
  assert.equal(checkpoints.length, 2);
  assert.equal(checkpoints[1].reason, 'destination-selected');
  assert.equal(checkpoints[1].manifest.items.length, 1000, 'explicit destination selection persists one complete snapshot');

  await queue.start(grantA);
  assert.deepEqual(requests, ['PUT', 'PATCH'], 'only the first synthetic file is transferred before stop');
  assert.equal(checkpoints.length, 4, 'there is no full-manifest write on each progress/change event');
  const attempts = checkpoints.filter((entry) => entry.reason === 'upload-attempt');
  assert.equal(attempts.length, 2, 'one checkpoint is made immediately before each of the two test blocks');
  for (const attempt of attempts) {
    assert.deepEqual(JSON.parse(JSON.stringify(attempt.options)), { itemOnly: true });
    assert.equal(attempt.manifest.items.length, 1, 'a block checkpoint contains only its active row');
    assert.equal(attempt.manifest.items[0].relativePath, 'A-first.mkv');
    assert.equal(attempt.manifest.destinationFingerprint, fingerprintA);
  }
  const fullSnapshots = checkpoints.filter((entry) => entry.options?.itemOnly !== true);
  assert.deepEqual(fullSnapshots.map((entry) => entry.reason), ['enqueue', 'destination-selected']);
  assert.equal(queue.getItems().length, 1000);
  assert.equal(queue.getItems()[0].offset, 3);
  assert.ok(queue.getItems().slice(1).every((item) => item.offset === 0));
});

test('partial queue state without a destination fingerprint is rejected atomically', () => {
  const { queue } = createQueue();
  const manifest = {
    version: 1,
    updatedAt: 1_800_000_000_000,
    destinationFingerprint: null,
    items: [{
      relativePath: 'Films/partial.mkv',
      size: 8,
      lastModified: 1_800_000_000_000,
      mimeType: 'video/x-matroska',
      status: 'needs-review',
      offset: 4,
      lastAttempt: null,
    }],
  };
  const result = queue.restoreSessionManifest(manifest);
  assert.equal(result.ok, false);
  assert.equal(queue.getItems().length, 0, 'invalid/unsafe state is not partially restored');
});

test('an uncertain first PUT stays review-only until verification proves it safe', async (t) => {
  const scenarios = [
    {
      name: 'missing remote target permits PUT after probe and listing',
      probe: { state: 'missing', remoteSize: 0 },
      targetExists: false,
      expectedStatus: 'done',
      expectedEvents: ['range-probe', 'list:', 'list:Films', 'PUT'],
      expectedPuts: 1,
    },
    {
      name: 'unwritten first block permits PUT only when listing is absent',
      probe: { state: 'unwritten', remoteSize: 0 },
      targetExists: false,
      expectedStatus: 'done',
      expectedEvents: ['range-probe', 'list:', 'list:Films', 'PUT'],
      expectedPuts: 1,
    },
    {
      name: 'existing target blocks PUT after an unwritten Range result',
      probe: { state: 'unwritten', remoteSize: 0 },
      targetExists: true,
      expectedStatus: 'duplicate',
      expectedEvents: ['range-probe', 'list:', 'list:Films'],
      expectedPuts: 0,
    },
    {
      name: 'committed first block is recognized without another PUT',
      probe: { state: 'committed', offset: 2, remoteSize: 2 },
      targetExists: false,
      expectedStatus: 'done',
      expectedEvents: ['range-probe'],
      expectedPuts: 0,
    },
    {
      name: 'ambiguous Range result blocks PUT',
      probe: { state: 'unknown', message: 'ambiguous remote state' },
      targetExists: false,
      expectedStatus: 'needs-review',
      expectedEvents: ['range-probe'],
      expectedPuts: 0,
    },
    {
      name: 'a different committed Range blocks PUT',
      probe: { state: 'committed', offset: 1, remoteSize: 1 },
      targetExists: false,
      expectedStatus: 'needs-review',
      expectedEvents: ['range-probe'],
      expectedPuts: 0,
    },
    {
      name: 'a failed fresh listing after an unwritten Range blocks PUT',
      probe: { state: 'unwritten', remoteSize: 0 },
      targetExists: false,
      listingFails: true,
      expectedStatus: 'failed',
      expectedEvents: ['range-probe', 'list:', 'list:Films'],
      expectedPuts: 0,
    },
  ];

  for (const scenario of scenarios) {
    await t.test(scenario.name, async () => {
      const events = [];
      let retryStarted = false;
      const { queue } = createQueue({
        checkRemote: null,
        client: {
          uploadFileUrl(grant, relativePath) {
            return `/mock/folder/${encodeURIComponent(grant.grantId)}/${relativePath.split('/').map(encodeURIComponent).join('/')}`;
          },
          async listUploadFolder(_grant, relativePath) {
            events.push(`list:${relativePath}`);
            if (!retryStarted) {
              if (relativePath === '') return { files: [], subFolders: ['Films'] };
              if (relativePath === 'Films') return { files: [], subFolders: [] };
              throw new Error(`unexpected prime listing path: ${relativePath}`);
            }
            if (relativePath === '') return { files: [], subFolders: ['Films'] };
            if (relativePath !== 'Films') throw new Error(`unexpected recovery listing path: ${relativePath}`);
            if (scenario.listingFails) throw new Error('synthetic listing failure');
            return {
              files: scenario.targetExists ? ['first-put.mkv'] : [],
              subFolders: [],
            };
          },
        },
        rangeProbe: async (_grant, observedItem, attempt) => {
          events.push('range-probe');
          assert.equal(observedItem.relativePath, 'Films/first-put.mkv');
          assert.deepEqual(JSON.parse(JSON.stringify(attempt)), { start: 0, end: 2 });
          return scenario.probe;
        },
        fetchImpl: async (_url, request = {}) => {
          const method = request.method ?? 'GET';
          events.push(method);
          return response(method === 'PATCH' ? 204 : 201);
        },
      });

      // Seed the folder listing cache in this session. Recovery must invalidate it
      // and read Peergos again before it decides that a first PUT is safe.
      assert.equal(queue.confirmDestinationFingerprint(fingerprintA), true);
      queue.enqueue([makeFile('Films/cache-primer.mkv', [1, 2])]);
      await queue.start(grantA);
      assert.deepEqual(events, ['list:', 'list:Films', 'PUT']);
      assert.equal(queue.remove(queue.getItems()[0].id), true);
      events.length = 0;

      restore(queue, makeOffsetZeroAttemptManifest());
      assert.equal(queue.confirmDestinationFingerprint(fingerprintA), true);
      const source = makeFile('Films/first-put.mkv', [41, 42]);
      const attached = queue.attachReselectedFiles([source]);
      assert.equal(attached.matched, 1);
      const item = queue.getItems()[0];
      retryStarted = true;

      assert.equal(item.status, 'needs-review', 'reselection must preserve uncertainty from the first PUT');
      assert.deepEqual(events, []);
      await queue.start(grantA);
      assert.deepEqual(events, [], 'ordinary Start must not retry an uncertain first PUT');
      assert.equal(queue.getItems()[0].status, 'needs-review');

      await queue.retry(item.id, grantA);
      assert.deepEqual(events, scenario.expectedEvents, 'Range probe, fresh folder listing, and any PUT happen in order');
      assert.equal(events.filter((method) => method === 'PUT').length, scenario.expectedPuts);
      assert.equal(events.filter((method) => method === 'PATCH').length, 0);
      assert.equal(queue.getItems()[0].status, scenario.expectedStatus);
      assert.deepEqual(Array.from(source.bytes), [41, 42], 'verification and retry leave source bytes intact');
    });
  }
});

test('a duplicate terminal row does not require verification or block later queue items', async () => {
  const firstSource = makeFile('Films/uncertain.mkv', [41, 42]);
  const nextSource = makeFile('Films/next.mkv', [51, 52]);
  const manifest = makeOffsetZeroAttemptManifest(firstSource.webkitRelativePath.slice('Selected folder/'.length));
  manifest.items.push({
    relativePath: 'Films/next.mkv',
    size: nextSource.size,
    lastModified: nextSource.lastModified,
    mimeType: nextSource.type,
    status: 'queued',
    offset: 0,
    lastAttempt: null,
  });
  const events = [];
  const putUrls = [];
  const { queue } = createQueue({
    checkRemote: null,
    client: {
      uploadFileUrl(grant, relativePath) {
        return `/mock/folder/${encodeURIComponent(grant.grantId)}/${relativePath.split('/').map(encodeURIComponent).join('/')}`;
      },
      async listUploadFolder(_grant, relativePath) {
        events.push(`list:${relativePath}`);
        if (relativePath === '') return { files: [], subFolders: ['Films'] };
        assert.equal(relativePath, 'Films');
        return { files: ['uncertain.mkv'], subFolders: [] };
      },
    },
    rangeProbe: async (_grant, observedItem, attempt) => {
      events.push('range-probe');
      assert.equal(observedItem.relativePath, 'Films/uncertain.mkv');
      assert.deepEqual(JSON.parse(JSON.stringify(attempt)), { start: 0, end: 2 });
      return { state: 'unwritten', remoteSize: 0 };
    },
    fetchImpl: async (url, request = {}) => {
      events.push(request.method ?? 'GET');
      if (request.method === 'PUT') putUrls.push(url);
      return response(request.method === 'PATCH' ? 204 : 201);
    },
  });

  restore(queue, manifest);
  assert.equal(queue.confirmDestinationFingerprint(fingerprintA), true);
  assert.equal(queue.attachReselectedFiles([firstSource, nextSource]).matched, 2);
  const [uncertain] = queue.getItems();
  await queue.retry(uncertain.id, grantA);
  assert.equal(queue.getItems()[0].status, 'duplicate');
  assert.equal(queue.getItems()[0].requiresRemoteVerification, false, 'terminal duplicates do not need a range probe');
  assert.deepEqual(events, ['range-probe', 'list:', 'list:Films']);
  assert.deepEqual(putUrls, [], 'an existing remote target is never replaced');

  events.length = 0;
  await queue.start(grantA);
  assert.deepEqual(events, ['PUT'], 'the remaining queued source is still processed');
  assert.deepEqual(putUrls, [`/mock/folder/${encodeURIComponent(grantA.grantId)}/Films/next.mkv`]);
  assert.equal(queue.getItems()[0].requiresRemoteVerification, false);
  assert.equal(queue.getItems()[1].status, 'done');
  assert.deepEqual(Array.from(firstSource.bytes), [41, 42]);
  assert.deepEqual(Array.from(nextSource.bytes), [51, 52]);
});

test('nested first-PUT recovery resolves fresh ancestors and blocks ambiguous paths', async (t) => {
  const scenarios = [
    {
      name: 'missing intermediate subfolder allows nested creation after a missing probe',
      relativePath: 'Films/Series/NewSeason/first-put.mkv',
      probe: { state: 'missing', remoteSize: 0 },
      listings: {
        'Films/Series/NewSeason': { errorStatus: 404 },
        'Films/Series': { files: [], subFolders: [] },
      },
      expectPut: true,
    },
    {
      name: 'missing intermediate subfolder allows nested creation after an unwritten probe',
      relativePath: 'Films/Series/NewSeason/first-put.mkv',
      probe: { state: 'unwritten', remoteSize: 0 },
      listings: {
        'Films/Series/NewSeason': { errorStatus: 404 },
        'Films/Series': { files: [], subFolders: [] },
      },
      expectPut: true,
    },
    {
      name: 'a path segment listed as a file blocks nested creation',
      relativePath: 'Films/Series/NewSeason/first-put.mkv',
      probe: { state: 'missing', remoteSize: 0 },
      listings: {
        'Films/Series/NewSeason': { errorStatus: 404 },
        'Films/Series': { files: ['NewSeason'], subFolders: [] },
      },
      expectPut: false,
    },
    {
      name: 'an advertised folder whose own listing returns 404 blocks nested creation',
      relativePath: 'Films/Series/Season1/first-put.mkv',
      probe: { state: 'unwritten', remoteSize: 0 },
      listings: {
        'Films/Series/Season1': { errorStatus: 404 },
        'Films/Series': { files: [], subFolders: ['Season1'] },
      },
      expectPut: false,
    },
    {
      name: 'an advertised folder whose own listing errors blocks nested creation',
      relativePath: 'Films/Series/Season1/first-put.mkv',
      probe: { state: 'missing', remoteSize: 0 },
      listings: {
        'Films/Series/Season1': { errorStatus: 503 },
        'Films/Series': { files: [], subFolders: ['Season1'] },
      },
      expectPut: false,
    },
  ];

  for (const scenario of scenarios) {
    await t.test(scenario.name, async () => {
      const events = [];
      const putUrls = [];
      let recoveryStarted = false;
      const { queue } = createQueue({
        checkRemote: null,
        client: {
          uploadFileUrl(grant, relativePath) {
            return `/mock/folder/${encodeURIComponent(grant.grantId)}/${relativePath.split('/').map(encodeURIComponent).join('/')}`;
          },
          async listUploadFolder(_grant, relativePath) {
            events.push(`list:${relativePath}`);
            if (!recoveryStarted) {
              const primeListings = {
                '': { files: [], subFolders: ['Films'] },
                Films: { files: [], subFolders: ['Series'] },
                'Films/Series': { files: [], subFolders: [] },
              };
              const primeListing = primeListings[relativePath];
              if (!primeListing) throw new Error(`unexpected prime listing path: ${relativePath}`);
              return primeListing;
            }
            const result = scenario.listings[relativePath] || {
              '': { files: [], subFolders: ['Films'] },
              Films: { files: [], subFolders: ['Series'] },
            }[relativePath];
            if (!result) throw new Error(`unexpected listing path: ${relativePath}`);
            if (result.errorStatus) {
              const error = new Error(`synthetic listing failure ${result.errorStatus}`);
              error.status = result.errorStatus;
              throw error;
            }
            return { files: result.files, subFolders: result.subFolders };
          },
        },
        rangeProbe: async (_grant, observedItem, attempt) => {
          events.push('range-probe');
          assert.equal(observedItem.relativePath, scenario.relativePath);
          assert.deepEqual(JSON.parse(JSON.stringify(attempt)), { start: 0, end: 2 });
          return scenario.probe;
        },
        fetchImpl: async (url, request = {}) => {
          const method = request.method ?? 'GET';
          events.push(method);
          if (method === 'PUT') putUrls.push(url);
          return response(method === 'PATCH' ? 204 : 201);
        },
      });

      // Cache the existing ancestor before recovery. The recovery probe must
      // invalidate stale path knowledge and consult the ancestor after Range.
      assert.equal(queue.confirmDestinationFingerprint(fingerprintA), true);
      queue.enqueue([makeFile('Films/Series/cache-primer.mkv', [1, 2])]);
      await queue.start(grantA);
      assert.deepEqual(events, ['list:', 'list:Films', 'list:Films/Series', 'PUT']);
      assert.equal(queue.remove(queue.getItems()[0].id), true);
      events.length = 0;
      putUrls.length = 0;

      restore(queue, makeOffsetZeroAttemptManifest(scenario.relativePath));
      assert.equal(queue.confirmDestinationFingerprint(fingerprintA), true);
      const source = makeFile(scenario.relativePath, [41, 42]);
      assert.equal(queue.attachReselectedFiles([source]).matched, 1);
      const item = queue.getItems()[0];
      recoveryStarted = true;

      assert.equal(item.status, 'needs-review');
      await queue.start(grantA);
      assert.deepEqual(events, [], 'ordinary Start makes no request for an uncertain PUT');
      await queue.retry(item.id, grantA);

      const probeIndex = events.indexOf('range-probe');
      const ancestorIndex = events.indexOf('list:Films/Series');
      const putIndex = events.indexOf('PUT');
      assert.equal(probeIndex, 0, 'Range verification happens before path resolution');
      assert.ok(ancestorIndex > probeIndex, 'a fresh ancestor listing follows the Range probe');
      assert.equal(putIndex >= 0, scenario.expectPut, 'ambiguous or conflicting paths never send a PUT');
      assert.ok(events.slice(probeIndex + 1).every((event) => event.startsWith('list:') || event === 'PUT'));
      if (scenario.expectPut) {
        assert.ok(putIndex > ancestorIndex, 'PUT is issued only after the missing segment is confirmed');
        assert.deepEqual(putUrls, [`/mock/folder/${encodeURIComponent(grantA.grantId)}/${scenario.relativePath.split('/').map(encodeURIComponent).join('/')}`]);
        assert.equal(queue.getItems()[0].status, 'done');
      } else {
        assert.deepEqual(putUrls, []);
        assert.notEqual(queue.getItems()[0].status, 'done');
      }
      assert.deepEqual(Array.from(source.bytes), [41, 42], 'nested recovery does not mutate source bytes');
    });
  }
});

test('a matching destination resumes only after remote size and last-range verification', async () => {
  const source = makeFile('Films/partial.mkv', [10, 20, 30, 40]);
  const manifest = {
    version: 1,
    updatedAt: 1_800_000_000_000,
    destinationFingerprint: fingerprintA,
    items: [{
      relativePath: 'Films/partial.mkv',
      size: 4,
      lastModified: source.lastModified,
      mimeType: 'video/x-matroska',
      status: 'needs-review',
      offset: 2,
      lastAttempt: { start: 0, end: 2 },
    }],
  };
  const serverBytes = [10, 20];
  const order = [];
  const { queue } = createQueue({
    fetchImpl: async (_url, request = {}) => {
      order.push(request.method === 'GET' ? `GET ${request.headers.Range}` : request.method);
      if (request.method === 'GET') {
        if (request.headers.Range === 'bytes=0-0') {
          return response(206, { 'Content-Range': `bytes 0-0/${serverBytes.length}`, 'Content-Length': 1 }, [serverBytes[0]]);
        }
        const match = String(request.headers.Range).match(/^bytes=(\d+)-(\d+)$/);
        if (match) {
          const start = Number(match[1]);
          const end = Number(match[2]);
          return response(206, {
            'Content-Range': `bytes ${start}-${end}/${serverBytes.length}`,
            'Content-Length': end - start + 1,
          }, serverBytes.slice(start, end + 1));
        }
        return response(404);
      }
      assert.equal(request.method, 'PATCH');
      const addition = new Uint8Array(await request.body.arrayBuffer());
      serverBytes.push(...addition);
      return response(204);
    },
  });
  restore(queue, manifest);
  assert.equal(queue.confirmDestinationFingerprint(fingerprintB), false);
  assert.equal(queue.confirmDestinationFingerprint(fingerprintA), true);
  assert.equal(queue.attachReselectedFiles([source]).matched, 1);
  await queue.start(grantA);
  const item = queue.getItems()[0];
  assert.equal(await queue.retry(item.id), true);
  assert.deepEqual(order.slice(0, 2), ['GET bytes=0-0', 'GET bytes=0-1']);
  assert.ok(order.indexOf('PATCH') > 0, 'PATCH happens only after a remote size probe');
  assert.deepEqual(Array.from(serverBytes), Array.from(source.bytes));
});

for (const crashPoint of ['before remote commit', 'after remote commit before response']) {
  test(`ambiguous PATCH recovery after crash ${crashPoint} checks the range before any append`, async () => {
    const bytes = [10, 20, 30, 40];
    const original = makeFile('Films/crash.mkv', bytes);
    const server = [];
    let captured;
    let firstPatch = true;
    const first = createQueue({
      onCheckpoint(reason, manifest) {
        const row = manifest.items.find((entry) => entry.relativePath === 'Films/crash.mkv');
        if (row && row.lastAttempt?.start === 2) captured = structuredClone(manifest);
        return true;
      },
      fetchImpl: async (_url, request = {}) => {
        if (request.method === 'GET') return response(404);
        const chunk = new Uint8Array(await request.body.arrayBuffer());
        if (request.method === 'PUT') {
          server.splice(0, server.length, ...chunk);
          return response(201);
        }
        if (request.method === 'PATCH' && firstPatch) {
          firstPatch = false;
          if (crashPoint === 'after remote commit before response') server.push(...chunk);
          throw new Error('synthetic tab loss before response observation');
        }
        server.push(...chunk);
        return response(204);
      },
    });
    assert.equal(first.queue.confirmDestinationFingerprint(fingerprintA), true);
    first.queue.enqueue([original]);
    await first.queue.start(grantA);
    assert.ok(captured, 'the checkpoint is saved before the uncertain PATCH request');
    assert.deepEqual(server, crashPoint === 'after remote commit before response' ? [10, 20, 30, 40] : [10, 20]);
    assert.deepEqual(Array.from(original.bytes), bytes, 'upload attempts do not mutate the source bytes');

    const recoveredFile = makeFile('Films/crash.mkv', bytes, { lastModified: original.lastModified });
    const requestOrder = [];
    const resumed = createQueue({
      fetchImpl: async (_url, request = {}) => {
        requestOrder.push(request.method === 'GET' ? request.headers.Range : request.method);
        if (request.method === 'GET' && request.headers.Range === 'bytes=0-0') {
          if (server.length === 0) return response(404);
          return response(206, { 'Content-Range': `bytes 0-0/${server.length}`, 'Content-Length': 1 }, [server[0]]);
        }
        if (request.method === 'GET') {
          const match = String(request.headers.Range).match(/^bytes=(\d+)-(\d+)$/);
          if (!match) return response(416);
          const start = Number(match[1]);
          const end = Number(match[2]);
          return response(206, {
            'Content-Range': `bytes ${start}-${end}/${server.length}`,
            'Content-Length': end - start + 1,
          }, server.slice(start, end + 1));
        }
        if (request.method === 'PATCH') {
          server.push(...new Uint8Array(await request.body.arrayBuffer()));
          return response(204);
        }
        throw new Error(`unexpected ${request.method}`);
      },
    });
    restore(resumed.queue, captured);
    assert.equal(resumed.queue.confirmDestinationFingerprint(fingerprintA), true);
    assert.equal(resumed.queue.attachReselectedFiles([recoveredFile]).matched, 1);
    await resumed.queue.start(grantA);
    const row = resumed.queue.getItems()[0];
    const retryPromise = resumed.queue.retry(row.id);
    await retryPromise;
    assert.ok(requestOrder[0] === 'bytes=0-0', 'remote total-size probe happens first');
    if (crashPoint === 'after remote commit before response') {
      assert.deepEqual(requestOrder, ['bytes=0-0', 'bytes=2-3']);
      assert.equal(server.length, 4, 'committed last block is recognized without a duplicate PATCH');
    } else {
      assert.deepEqual(requestOrder, ['bytes=0-0', 'bytes=0-0', 'bytes=0-1', 'PATCH']);
      assert.equal(server.length, 4, 'unwritten last block is appended only after remote size confirmation');
    }
    assert.deepEqual(Array.from(recoveredFile.bytes), bytes, 'recovery never alters the reselected source');
  });
}

test('partial manifests without a lastAttempt verify the prior suffix; mismatch or short remote target blocks PATCH', async (t) => {
  const localBytes = [10, 20, 30, 40, 50, 60];
  const manifest = {
    version: 1,
    updatedAt: 1_800_000_000_000,
    destinationFingerprint: fingerprintA,
    items: [{
      relativePath: 'Films/legacy-partial.mkv',
      size: localBytes.length,
      lastModified: 1_800_000_000_000,
      mimeType: 'video/x-matroska',
      status: 'needs-review',
      offset: 4,
      lastAttempt: null,
    }],
  };

  for (const scenario of [
    { name: 'matching prior suffix', remote: [10, 20, 30, 40], shouldAppend: true },
    { name: 'different prior suffix', remote: [10, 20, 30, 99], shouldAppend: false },
    { name: 'remote target is shorter than offset', remote: [10, 20, 30], shouldAppend: false },
  ]) {
    await t.test(scenario.name, async () => {
      const source = makeFile('Films/legacy-partial.mkv', localBytes, { lastModified: manifest.items[0].lastModified });
      const remote = [...scenario.remote];
      const order = [];
      const { queue } = createQueue({
        fetchImpl: async (_url, request = {}) => {
          if (request.method === 'GET' && request.headers.Range === 'bytes=0-0') {
            order.push('GET bytes=0-0');
            if (!remote.length) return response(416, { 'Content-Range': 'bytes */0' });
            return response(206, { 'Content-Range': `bytes 0-0/${remote.length}`, 'Content-Length': 1 }, [remote[0]]);
          }
          if (request.method === 'GET') {
            const match = String(request.headers.Range).match(/^bytes=(\d+)-(\d+)$/);
            assert.ok(match, `expected bounded Range request, got ${request.headers.Range}`);
            const start = Number(match[1]);
            const end = Number(match[2]);
            order.push(`GET bytes=${start}-${end}`);
            return response(206, {
              'Content-Range': `bytes ${start}-${end}/${remote.length}`,
              'Content-Length': end - start + 1,
            }, remote.slice(start, end + 1));
          }
          order.push(request.method);
          if (request.method === 'PATCH') {
            remote.push(...new Uint8Array(await request.body.arrayBuffer()));
            return response(204);
          }
          throw new Error(`unexpected ${request.method}`);
        },
      });
      restore(queue, manifest);
      assert.equal(queue.confirmDestinationFingerprint(fingerprintA), true);
      assert.equal(queue.attachReselectedFiles([source]).matched, 1);
      await queue.start(grantA);
      const row = queue.getItems()[0];
      await queue.retry(row.id);
      assert.ok(order[0] === 'GET bytes=0-0', 'remote total size is checked before resuming');
      assert.equal(order.includes('PATCH'), scenario.shouldAppend, 'no PATCH occurs before the previous source suffix is verified');
      if (scenario.shouldAppend) {
        assert.deepEqual(order.slice(0, 2), ['GET bytes=0-0', 'GET bytes=0-3']);
        assert.deepEqual(remote, localBytes);
      } else {
        assert.ok(!order.includes('PATCH'));
      }
    });
  }
});

test('checkpoint storage failures do not break an explicitly started in-session upload', async () => {
  let requests = 0;
  const { queue } = createQueue({
    onCheckpoint: () => false,
    fetchImpl: async (_url, request = {}) => {
      requests += 1;
      return response(request.method === 'PATCH' ? 204 : 201);
    },
  });
  assert.equal(queue.confirmDestinationFingerprint(fingerprintA), true);
  queue.enqueue([makeFile('Films/volatile.mkv', [1, 2])]);
  await queue.start(grantA);
  assert.equal(requests, 1, 'a failed persistence callback does not change current-session queue behavior');
  assert.equal(queue.getItems()[0].status, 'done');
});
