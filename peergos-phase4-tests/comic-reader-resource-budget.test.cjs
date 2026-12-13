const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { ReadableStream } = require('node:stream/web');

const repoRoot = path.resolve(__dirname, '..');
const modulePath = process.env.GUUU_COMIC_RESOURCE_BUDGET_MODULE
  || path.join(repoRoot, 'peergos-comic-reader/assets/js/resource-budget.js');
const ComicReaderResourceBudget = require(modulePath);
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

function readOnlyNavigator(values) {
  return Object.defineProperties({}, {
    deviceMemory: { value: values.deviceMemory, enumerable: true },
    hardwareConcurrency: { value: values.hardwareConcurrency, enumerable: true },
    userAgent: { get() { throw new Error('UA sniffing is forbidden in this test'); } },
  });
}

test('comic reader profiles use advisory device hints and conservative unknown fallback', () => {
  const cases = [
    [{}, 'unknown'],
    [{ deviceMemory: undefined, hardwareConcurrency: 8 }, 'unknown'],
    [{ deviceMemory: undefined, hardwareConcurrency: 2 }, 'unknown'],
    [{ deviceMemory: 1, hardwareConcurrency: 8 }, 'constrained'],
    [{ deviceMemory: 2, hardwareConcurrency: 8 }, 'constrained'],
    [{ deviceMemory: 4, hardwareConcurrency: undefined }, 'standard'],
    [{ deviceMemory: 4, hardwareConcurrency: 5 }, 'standard'],
    [{ deviceMemory: 8, hardwareConcurrency: 5 }, 'capable'],
    [{ deviceMemory: 8, hardwareConcurrency: 6 }, 'capable'],
    [{ deviceMemory: 16, hardwareConcurrency: 6 }, 'capable'],
    [{ deviceMemory: 32, hardwareConcurrency: 6 }, 'capable'],
  ];
  for (const [hints, expected] of cases) {
    assert.equal(ComicReaderResourceBudget.resolveProfile(hints).id, expected,
      `hints ${JSON.stringify(hints)} select ${expected}`);
  }

  for (const hints of [
    {}, { deviceMemory: NaN, hardwareConcurrency: Infinity },
    { deviceMemory: -1, hardwareConcurrency: 0 },
    { deviceMemory: 0, hardwareConcurrency: 8 },
    { deviceMemory: '8', hardwareConcurrency: '8' },
  ]) {
    assert.equal(ComicReaderResourceBudget.resolveProfile(hints).id, 'unknown',
      'missing or malformed hints do not promote the reader to a capable profile');
  }
  assert.equal(ComicReaderResourceBudget.profileFromNavigator(readOnlyNavigator({ deviceMemory: 8, hardwareConcurrency: 8 })).id,
    'capable', 'navigator capability hints are read without consulting userAgent');
  assert.equal(ComicReaderResourceBudget.profileFromNavigator(null).id, 'unknown');

  assert.equal(ComicReaderResourceBudget.resolveProfile({ deviceMemory: 4, hardwareConcurrency: 5 }).maxInflight, 1,
    'hardwareConcurrency never promotes memory limits or concurrency below six reported cores');
  assert.equal(ComicReaderResourceBudget.resolveProfile({ deviceMemory: 8, hardwareConcurrency: 5 }).maxInflight, 1);
  assert.equal(ComicReaderResourceBudget.resolveProfile({ deviceMemory: 8, hardwareConcurrency: 6 }).maxInflight, 2);
  assert.equal(ComicReaderResourceBudget.resolveProfile({ deviceMemory: 16, hardwareConcurrency: 64 }).id, 'capable',
    'larger positive hints remain within the same hard-capped capable profile');
  assert.equal(ComicReaderResourceBudget.resolveProfile({ deviceMemory: 32, hardwareConcurrency: 64 }).maxArchiveBytes,
    ComicReaderResourceBudget.HARD_CAPS.maxArchiveBytes,
    'large deviceMemory hints cannot raise the immutable archive ceiling');
  assert.equal(ComicReaderResourceBudget.resolveProfile({ deviceMemory: 8 }).maxArchiveBytes,
    ComicReaderResourceBudget.resolveProfile({ deviceMemory: 8, hardwareConcurrency: 64 }).maxArchiveBytes,
    'core count never changes the memory caps');
  assert.equal(ComicReaderResourceBudget.resolveProfile({ hardwareConcurrency: 2 }).maxInflight, 1,
    'unknown memory retains conservative caps even when core count is low');
});

test('every adaptive profile stays within immutable archive, expansion, image, pixel, page, and residency hard caps', () => {
  const { HARD_CAPS, PROFILE_LIMITS } = ComicReaderResourceBudget;
  assert.deepEqual({
    maxArchiveBytes: HARD_CAPS.maxArchiveBytes,
    maxArchiveWorkingBytes: HARD_CAPS.maxArchiveWorkingBytes,
    maxUncompressedBytes: HARD_CAPS.maxUncompressedBytes,
    maxPages: HARD_CAPS.maxPages,
    maxImageBytes: HARD_CAPS.maxImageBytes,
    maxPixels: HARD_CAPS.maxPixels,
    maxInflight: HARD_CAPS.maxInflight,
    maxResident: HARD_CAPS.maxResident,
  }, {
    maxArchiveBytes: 150 * MIB,
    maxArchiveWorkingBytes: 300 * MIB,
    maxUncompressedBytes: 500 * MIB,
    maxPages: 2000,
    maxImageBytes: 48 * MIB,
    maxPixels: 16_000_000,
    maxInflight: 2,
    maxResident: 3,
  });

  for (const [name, profile] of Object.entries(PROFILE_LIMITS)) {
    for (const key of Object.keys(HARD_CAPS)) {
      assert.ok(profile[key] <= HARD_CAPS[key], `${name}.${key} must remain at or below its hard ceiling`);
    }
    assert.equal(profile.maxArchiveWorkingBytes, 2 * profile.maxArchiveBytes,
      `${name} includes a bounded archive assembly allowance`);
  }
  assert.deepEqual(
    ['unknown', 'constrained', 'standard', 'capable'].map((name) => PROFILE_LIMITS[name].maxInflight),
    [1, 1, 1, 2],
    'unknown and constrained devices never decode more than one page at once',
  );
});

test('limited reader accepts exactly the cap and ignores malformed Content-Length while enforcing actual bytes', async () => {
  const exact = streamedResponse([Uint8Array.of(1, 2, 3), Uint8Array.of(4, 5)], { 'Content-Length': '5' });
  const bytes = await ComicReaderResourceBudget.readResponseLimited(exact, 5);
  assert.deepEqual([...bytes], [1, 2, 3, 4, 5]);
  assert.equal(exact.metrics.cancelCalls, 0);
  assert.equal(exact.body.locked, false, 'successful reads release the reader lock');

  for (const contentLength of ['not-a-number', '-1', '1.5', '9007199254740992']) {
    const response = streamedResponse([Uint8Array.of(1, 2)], { 'Content-Length': contentLength });
    const result = await ComicReaderResourceBudget.readResponseLimited(response, 4);
    assert.equal(result.byteLength, 2, `invalid Content-Length ${contentLength} is ignored; the stream is still counted`);
    assert.equal(response.body.locked, false);
  }
});

test('a reliable oversized Content-Length is rejected and cancelled before any reader or pull', async () => {
  const response = streamedResponse([Uint8Array.of(1)], { 'Content-Length': '6' });
  await assert.rejects(ComicReaderResourceBudget.readResponseLimited(response, 5), RangeError);
  assert.equal(response.metrics.getReaderCalls, 0);
  assert.equal(response.metrics.pulls, 0);
  assert.equal(response.metrics.cancelCalls, 1, 'unused oversized response body is cancelled');
});

test('actual stream overflow is rejected at the first excess chunk and cancels/releases the reader', async () => {
  const response = streamedResponse([Uint8Array.of(1, 2, 3), Uint8Array.of(4, 5, 6)], {});
  await assert.rejects(ComicReaderResourceBudget.readResponseLimited(response, 5), RangeError);
  assert.equal(response.metrics.cancelCalls, 1);
  assert.equal(response.body.locked, false, 'overflow cleanup releases the reader lock');
  assert.ok(response.metrics.pulls <= 2, 'the reader stops after observing the first chunk over budget');
});

test('a stream that contradicts its reliable Content-Length is rejected and released', async () => {
  const response = streamedResponse([Uint8Array.of(1, 2)], { 'Content-Length': '1' });
  await assert.rejects(ComicReaderResourceBudget.readResponseLimited(response, 8), RangeError);
  assert.equal(response.metrics.cancelCalls, 1);
  assert.equal(response.body.locked, false);
});

test('an errored response stream propagates failure and releases the reader lock', async () => {
  const stream = new ReadableStream({
    pull(controller) { controller.error(new Error('synthetic body stream failure')); },
  }, { highWaterMark: 0 });
  const response = { headers: { get() { return null; } }, body: stream };
  await assert.rejects(ComicReaderResourceBudget.readResponseLimited(response, 8), /synthetic body stream failure/);
  assert.equal(stream.locked, false, 'read errors do not leave the response body locked');
});

test('requested archive bytes are clamped to the absolute hard cap before acquiring the reader', async () => {
  const absoluteCap = ComicReaderResourceBudget.HARD_CAPS.maxArchiveBytes;
  const response = streamedResponse([], { 'Content-Length': String(absoluteCap + 1) });
  await assert.rejects(
    ComicReaderResourceBudget.readResponseLimited(response, absoluteCap + 4096),
    RangeError,
  );
  assert.equal(response.metrics.getReaderCalls, 0);
  assert.equal(response.metrics.pulls, 0);
  assert.equal(response.metrics.cancelCalls, 1);
});

test('missing or unreadable response bodies fail closed without an arrayBuffer fallback', async () => {
  let arrayBufferCalls = 0;
  const noBody = {
    ok: true,
    headers: { get() { return null; } },
    body: null,
    async arrayBuffer() { arrayBufferCalls += 1; return Uint8Array.of(1).buffer; },
  };
  await assert.rejects(ComicReaderResourceBudget.readResponseLimited(noBody, 8), TypeError);
  assert.equal(arrayBufferCalls, 0);

  const brokenBody = {
    getReader() { throw new Error('synthetic reader unavailable'); },
    cancelCalls: 0,
    async cancel() { this.cancelCalls += 1; },
  };
  await assert.rejects(ComicReaderResourceBudget.readResponseLimited({ ...noBody, body: brokenBody }, 8), /reader|flux|disponible/i);
  assert.equal(brokenBody.cancelCalls, 1, 'a stream that cannot provide a reader is cancelled best-effort');
  assert.equal(arrayBufferCalls, 0);
});

test('an already-aborted request is cancelled safely and rejected as AbortError', async () => {
  const response = streamedResponse([Uint8Array.of(1)], {});
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    ComicReaderResourceBudget.readResponseLimited(response, 8, { signal: controller.signal }),
    (error) => error && error.name === 'AbortError',
  );
  assert.equal(response.metrics.getReaderCalls, 0, 'pre-aborted requests do not acquire a reader');
  assert.equal(response.metrics.pulls, 0);
  assert.equal(response.metrics.cancelCalls, 1);
});

test('aborting during a pending stream read rejects, cancels, and releases the reader', async () => {
  const controller = new AbortController();
  const metrics = { pulls: 0, cancelCalls: 0 };
  let markPendingRead;
  let releasePendingRead;
  const pendingRead = new Promise((resolve) => { markPendingRead = resolve; });
  const body = new ReadableStream({
    pull(streamController) {
      metrics.pulls += 1;
      if (metrics.pulls === 1) {
        streamController.enqueue(Uint8Array.of(1));
        return;
      }
      markPendingRead();
      return new Promise((resolve) => { releasePendingRead = resolve; });
    },
    cancel() {
      metrics.cancelCalls += 1;
      if (releasePendingRead) releasePendingRead();
    },
  }, { highWaterMark: 0 });
  const response = { headers: { get() { return null; } }, body };
  const reading = ComicReaderResourceBudget.readResponseLimited(response, 8, { signal: controller.signal });
  await pendingRead;
  controller.abort();

  await assert.rejects(reading, (error) => error && error.name === 'AbortError');
  assert.equal(metrics.cancelCalls, 1);
  assert.equal(body.locked, false, 'aborting an in-flight read releases the lock');
});

