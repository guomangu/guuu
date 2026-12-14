const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');
const { ReadableStream } = require('node:stream/web');

const spikeUrl = pathToFileURL(path.resolve(__dirname, '../tools/cast_stream_spike.mjs')).href;
const pumpModule = import(spikeUrl);
const MAX_CHUNK_BYTES = 256 * 1024;
const MAX_QUEUED_BYTES = 1024 * 1024;

class FakeTransport extends EventTarget {
  constructor({ autoDrain = true, capture = false, sendError = null, pendingSend = false } = {}) {
    super();
    this.readyState = 'open';
    this.bufferedAmount = 0;
    this.bufferedAmountLowThreshold = 0;
    this.autoDrain = autoDrain;
    this.capture = capture;
    this.sendError = sendError;
    this.pendingSend = pendingSend;
    this.resolvePendingSend = null;
    this.sendCount = 0;
    this.totalBytes = 0;
    this.maxBufferedAmount = 0;
    this.capturedBytes = [];
    this.firstBytePerChunk = [];
    this.memory = { rssStart: process.memoryUsage().rss, rssPeak: 0, heapStart: process.memoryUsage().heapUsed, heapPeak: 0 };
  }

  send(chunk) {
    if (this.sendError) throw this.sendError;
    if (this.readyState !== 'open') throw new Error('transport is not open');
    assert.ok(chunk instanceof Uint8Array, 'the pump sends Uint8Array chunks');
    this.sendCount += 1;
    this.totalBytes += chunk.byteLength;
    this.bufferedAmount += chunk.byteLength;
    this.maxBufferedAmount = Math.max(this.maxBufferedAmount, this.bufferedAmount);
    if (chunk.byteLength) this.firstBytePerChunk.push(chunk[0]);
    if (this.capture) this.capturedBytes.push(...chunk);
    const usage = process.memoryUsage();
    this.memory.rssPeak = Math.max(this.memory.rssPeak, usage.rss);
    this.memory.heapPeak = Math.max(this.memory.heapPeak, usage.heapUsed);
    this.dispatchEvent(new Event('sent'));

    if (this.pendingSend) {
      return new Promise((resolve) => { this.resolvePendingSend = resolve; });
    }

    if (this.autoDrain) {
      queueMicrotask(() => {
        if (this.readyState !== 'open') return;
        this.bufferedAmount = 0;
        this.dispatchEvent(new Event('bufferedamountlow'));
      });
    }
  }

  drain() {
    this.bufferedAmount = 0;
    this.dispatchEvent(new Event('bufferedamountlow'));
  }

  closeNow() {
    this.readyState = 'closed';
    this.dispatchEvent(new Event('close'));
  }

  failNow() {
    this.dispatchEvent(new Event('error'));
  }
}

function streamFromChunks(chunks, metrics = { pullCount: 0, cancelCount: 0 }) {
  let index = 0;
  const stream = new ReadableStream({
    pull(controller) {
      metrics.pullCount += 1;
      if (index >= chunks.length) {
        controller.close();
        return;
      }
      controller.enqueue(chunks[index++]);
    },
    cancel() { metrics.cancelCount += 1; },
  }, { highWaterMark: 0 });
  return { stream, metrics };
}

function pendingReadStream(metrics = { pullCount: 0, cancelCount: 0 }) {
  let markPullStarted;
  const pullStarted = new Promise((resolve) => { markPullStarted = resolve; });
  const stream = new ReadableStream({
    pull() {
      metrics.pullCount += 1;
      markPullStarted();
      return new Promise(() => {});
    },
    cancel() { metrics.cancelCount += 1; },
  }, { highWaterMark: 0 });
  return { stream, metrics, pullStarted };
}

function waitForSends(transport, expectedCount) {
  if (transport.sendCount >= expectedCount) return Promise.resolve();
  return new Promise((resolve) => {
    const onSent = () => {
      if (transport.sendCount < expectedCount) return;
      transport.removeEventListener('sent', onSent);
      resolve();
    };
    transport.addEventListener('sent', onSent);
  });
}

async function settles(promise, message = 'operation did not settle') {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), 2000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

test('streams 16/64/256 MiB lazily with bounded chunks and no full-file retention', async (t) => {
  const { pumpSyntheticReadableStream, createLazySyntheticStream } = await pumpModule;
  assert.equal(typeof pumpSyntheticReadableStream, 'function');
  assert.equal(typeof createLazySyntheticStream, 'function');

  for (const sizeMiB of [16, 64, 256]) {
    await t.test(`${sizeMiB} MiB generated on demand`, async (t) => {
      const totalBytes = sizeMiB * 1024 * 1024;
      const metrics = { bytesProduced: 0, chunksProduced: 0, maxChunkBytes: 0 };
      const stream = createLazySyntheticStream(totalBytes, {
        chunkBytes: MAX_CHUNK_BYTES,
        onChunk(chunk) {
          metrics.bytesProduced += chunk.byteLength;
          metrics.chunksProduced += 1;
          metrics.maxChunkBytes = Math.max(metrics.maxChunkBytes, chunk.byteLength);
        },
      });
      const transport = new FakeTransport();
      const result = await settles(pumpSyntheticReadableStream(stream, transport, {
        maxChunkBytes: MAX_CHUNK_BYTES,
        maxQueuedBytes: MAX_QUEUED_BYTES,
      }));

      assert.equal(result.bytesSent, totalBytes);
      assert.equal(transport.totalBytes, totalBytes);
      assert.equal(metrics.bytesProduced, totalBytes);
      assert.equal(metrics.maxChunkBytes, MAX_CHUNK_BYTES);
      assert.ok(metrics.chunksProduced > 1);
      assert.ok(transport.maxBufferedAmount <= MAX_QUEUED_BYTES);
      assert.equal(transport.firstBytePerChunk.length, metrics.chunksProduced);
      for (let index = 0; index < transport.firstBytePerChunk.length; index += 1) {
        assert.equal(transport.firstBytePerChunk[index], (index % 251) + 1, `chunk ${index} preserves the synthetic marker`);
      }

      t.diagnostic(JSON.stringify({
        totalMiB: sizeMiB,
        chunks: result.chunksSent,
        maxChunkBytes: metrics.maxChunkBytes,
        maxBufferedBytes: transport.maxBufferedAmount,
        rssStartMiB: Number((transport.memory.rssStart / 1024 / 1024).toFixed(1)),
        rssPeakMiB: Number((transport.memory.rssPeak / 1024 / 1024).toFixed(1)),
        heapStartMiB: Number((transport.memory.heapStart / 1024 / 1024).toFixed(1)),
        heapPeakMiB: Number((transport.memory.heapPeak / 1024 / 1024).toFixed(1)),
        note: 'diagnostic sample, no RSS/heap ceiling asserted; not a WebRTC/OS/device measurement',
      }));
    });
  }
});

test('preserves byte-for-byte chunk order', async () => {
  const { pumpSyntheticReadableStream } = await pumpModule;
  const chunks = [Uint8Array.of(0, 1, 2), Uint8Array.of(3), Uint8Array.of(4, 5, 6, 7)];
  const { stream } = streamFromChunks(chunks);
  const transport = new FakeTransport({ capture: true });
  const result = await settles(pumpSyntheticReadableStream(stream, transport, { maxChunkBytes: 8, maxQueuedBytes: 16 }));

  assert.equal(result.bytesSent, 8);
  assert.equal(result.chunksSent, 3);
  assert.deepEqual(transport.capturedBytes, [0, 1, 2, 3, 4, 5, 6, 7]);
});

test('slow transport applies backpressure before another source read', async () => {
  const { pumpSyntheticReadableStream } = await pumpModule;
  const metrics = { pullCount: 0, cancelCount: 0 };
  const { stream } = streamFromChunks([
    new Uint8Array(MAX_CHUNK_BYTES),
    new Uint8Array(MAX_CHUNK_BYTES),
    Uint8Array.of(7),
  ], metrics);
  const transport = new FakeTransport({ autoDrain: false });
  const pending = pumpSyntheticReadableStream(stream, transport, {
    maxChunkBytes: MAX_CHUNK_BYTES,
    maxQueuedBytes: 2 * MAX_CHUNK_BYTES,
  });

  await settles(waitForSends(transport, 2));
  assert.equal(transport.bufferedAmount, 2 * MAX_CHUNK_BYTES);
  assert.equal(metrics.pullCount, 2, 'the source has only supplied the two chunks that fit');

  transport.drain();
  const result = await settles(pending);
  assert.equal(result.bytesSent, 2 * MAX_CHUNK_BYTES + 1);
  assert.equal(transport.totalBytes, result.bytesSent);
});

test('aborting while backpressured cancels the source and settles', async () => {
  const { pumpSyntheticReadableStream } = await pumpModule;
  const metrics = { pullCount: 0, cancelCount: 0 };
  const { stream } = streamFromChunks([
    new Uint8Array(MAX_CHUNK_BYTES),
    new Uint8Array(MAX_CHUNK_BYTES),
    Uint8Array.of(9),
  ], metrics);
  const transport = new FakeTransport({ autoDrain: false });
  const controller = new AbortController();
  const pending = pumpSyntheticReadableStream(stream, transport, {
    signal: controller.signal,
    maxChunkBytes: MAX_CHUNK_BYTES,
    maxQueuedBytes: 2 * MAX_CHUNK_BYTES,
  });

  await settles(waitForSends(transport, 2));
  controller.abort(new Error('synthetic cancel'));
  await assert.rejects(settles(pending), /abort|cancel/i);
  assert.equal(metrics.cancelCount, 1);
  assert.equal(metrics.pullCount, 2, 'no more source reads after abort');
});

test('closed or errored transport while backpressured cancels the source', async (t) => {
  const { pumpSyntheticReadableStream } = await pumpModule;

  for (const mode of ['close', 'error']) {
    await t.test(mode, async () => {
      const metrics = { pullCount: 0, cancelCount: 0 };
      const { stream } = streamFromChunks([
        new Uint8Array(MAX_CHUNK_BYTES),
        new Uint8Array(MAX_CHUNK_BYTES),
        Uint8Array.of(8),
      ], metrics);
      const transport = new FakeTransport({ autoDrain: false });
      const pending = pumpSyntheticReadableStream(stream, transport, {
        maxChunkBytes: MAX_CHUNK_BYTES,
        maxQueuedBytes: 2 * MAX_CHUNK_BYTES,
      });

      await settles(waitForSends(transport, 2));
      if (mode === 'close') transport.closeNow();
      else transport.failNow();
      await assert.rejects(settles(pending));
      assert.equal(metrics.cancelCount, 1);
      assert.equal(metrics.pullCount, 2);
    });
  }
});

test('abort, close, and error interrupt a pending source read', async (t) => {
  const { pumpSyntheticReadableStream } = await pumpModule;

  for (const mode of ['abort', 'close', 'error']) {
    await t.test(mode, async () => {
      const { stream, metrics, pullStarted } = pendingReadStream();
      const transport = new FakeTransport();
      const controller = new AbortController();
      const pending = pumpSyntheticReadableStream(stream, transport, {
        signal: controller.signal,
        maxChunkBytes: 8,
        maxQueuedBytes: 16,
      });

      await settles(pullStarted);
      if (mode === 'abort') controller.abort(new Error('synthetic read cancel'));
      else if (mode === 'close') transport.closeNow();
      else transport.failNow();

      await assert.rejects(settles(pending), /abort|cancel|closed|failed|transport/i);
      assert.equal(metrics.pullCount, 1);
      assert.equal(metrics.cancelCount, 1);
      assert.equal(transport.sendCount, 0);
    });
  }
});

test('abort, close, and error interrupt a pending transport send', async (t) => {
  const { pumpSyntheticReadableStream } = await pumpModule;

  for (const mode of ['abort', 'close', 'error']) {
    await t.test(mode, async () => {
      const metrics = { pullCount: 0, cancelCount: 0 };
      const { stream } = streamFromChunks([Uint8Array.of(1, 2, 3)], metrics);
      const transport = new FakeTransport({ autoDrain: false, pendingSend: true });
      const controller = new AbortController();
      const pending = pumpSyntheticReadableStream(stream, transport, {
        signal: controller.signal,
        maxChunkBytes: 8,
        maxQueuedBytes: 16,
      });

      await settles(waitForSends(transport, 1));
      if (mode === 'abort') controller.abort(new Error('synthetic send cancel'));
      else if (mode === 'close') transport.closeNow();
      else transport.failNow();

      await assert.rejects(settles(pending), /abort|cancel|closed|failed|transport/i);
      assert.equal(metrics.cancelCount, 1);
      transport.resolvePendingSend?.();
    });
  }
});

test('rejects a chunk larger than the configured maximum before sending it', async () => {
  const { pumpSyntheticReadableStream } = await pumpModule;
  const metrics = { pullCount: 0, cancelCount: 0 };
  const { stream } = streamFromChunks([new Uint8Array(9)], metrics);
  const transport = new FakeTransport();

  await assert.rejects(settles(pumpSyntheticReadableStream(stream, transport, {
    maxChunkBytes: 8,
    maxQueuedBytes: 16,
  })));
  assert.equal(transport.sendCount, 0);
  assert.equal(metrics.cancelCount, 1);
});

test('rejects non-Uint8Array source chunks', async () => {
  const { pumpSyntheticReadableStream } = await pumpModule;
  const stream = new ReadableStream({
    start(controller) { controller.enqueue(new DataView(new ArrayBuffer(4))); controller.close(); },
  }, { highWaterMark: 0 });
  const transport = new FakeTransport();

  await assert.rejects(settles(pumpSyntheticReadableStream(stream, transport)));
  assert.equal(transport.sendCount, 0);
});

test('source read and send failures reject instead of leaving a pump pending', async (t) => {
  const { pumpSyntheticReadableStream } = await pumpModule;

  await t.test('source read error', async () => {
    const stream = new ReadableStream({
      pull(controller) { controller.error(new Error('synthetic source failure')); },
    }, { highWaterMark: 0 });
    const transport = new FakeTransport();
    await assert.rejects(settles(pumpSyntheticReadableStream(stream, transport)), /synthetic source failure/);
    assert.equal(transport.sendCount, 0);
  });

  await t.test('transport send error', async () => {
    const { stream } = streamFromChunks([Uint8Array.of(1, 2, 3)]);
    const transport = new FakeTransport({ sendError: new Error('synthetic send failure') });
    await assert.rejects(settles(pumpSyntheticReadableStream(stream, transport)), /synthetic send failure/);
  });
});

test('rejects an invalid queue budget', async () => {
  const { pumpSyntheticReadableStream } = await pumpModule;
  const { stream } = streamFromChunks([Uint8Array.of(1)]);
  const transport = new FakeTransport();
  await assert.rejects(settles(pumpSyntheticReadableStream(stream, transport, {
    maxChunkBytes: 16,
    maxQueuedBytes: 8,
  })));
  assert.equal(transport.sendCount, 0);
});
