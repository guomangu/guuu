#!/usr/bin/env node

/**
 * Local-only, synthetic stream pump spike. This is not production Cast code.
 * It bounds the application's queued bytes and one source chunk, but cannot
 * bound the source's own queues or browser/OS/network/transport buffers.
 * The transport must have exactly one writer while this pump is active.
 *
 * Run `node tools/cast_stream_spike.mjs --measure` to stream generated 16,
 * 64, and 256 MiB fixtures through the same pump and an immediate-drain fake.
 * This Node diagnostic is not an RSS ceiling or a WebRTC/TV measurement.
 */

import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

export const MAX_CHUNK_BYTES = 256 * 1024;
export const MAX_QUEUED_BYTES = 1024 * 1024;

function abortReason(signal) {
  if (signal?.reason instanceof Error) return signal.reason;
  const error = new Error("Synthetic stream pump was aborted.");
  error.name = "AbortError";
  return error;
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw abortReason(signal);
}

function validateOptions(options) {
  const maxChunkBytes = options.maxChunkBytes ?? MAX_CHUNK_BYTES;
  const maxQueuedBytes = options.maxQueuedBytes ?? MAX_QUEUED_BYTES;
  const signal = options.signal;

  if (!Number.isSafeInteger(maxChunkBytes) || maxChunkBytes <= 0 || maxChunkBytes > MAX_CHUNK_BYTES) {
    throw new RangeError(`maxChunkBytes must be an integer from 1 to ${MAX_CHUNK_BYTES}.`);
  }
  if (!Number.isSafeInteger(maxQueuedBytes) || maxQueuedBytes <= 0 || maxQueuedBytes > MAX_QUEUED_BYTES) {
    throw new RangeError(`maxQueuedBytes must be an integer from 1 to ${MAX_QUEUED_BYTES}.`);
  }
  if (maxChunkBytes > maxQueuedBytes) {
    throw new RangeError("maxChunkBytes cannot exceed maxQueuedBytes.");
  }
  if (signal !== undefined && (
    !signal
    || typeof signal.aborted !== "boolean"
    || typeof signal.addEventListener !== "function"
    || typeof signal.removeEventListener !== "function"
  )) {
    throw new TypeError("signal must provide the AbortSignal interface.");
  }
  return { maxChunkBytes, maxQueuedBytes, signal };
}

function validateTransport(transport) {
  if (!transport || typeof transport.send !== "function") {
    throw new TypeError("transport.send must be a function.");
  }
  if (typeof transport.addEventListener !== "function" || typeof transport.removeEventListener !== "function") {
    throw new TypeError("transport must support EventTarget listeners.");
  }
  if (typeof transport.readyState !== "string") {
    throw new TypeError("transport.readyState must be a string.");
  }
  readBufferedAmount(transport);
  if (!Number.isFinite(transport.bufferedAmountLowThreshold) || transport.bufferedAmountLowThreshold < 0) {
    throw new TypeError("transport.bufferedAmountLowThreshold must be a non-negative number.");
  }
}

function readBufferedAmount(transport) {
  const amount = transport.bufferedAmount;
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new TypeError("transport.bufferedAmount must be a non-negative safe integer.");
  }
  return amount;
}

function ensureOpen(transport) {
  if (transport.readyState !== "open") {
    throw new Error(`Synthetic transport is not open (readyState=${transport.readyState}).`);
  }
}

function requestReaderCancel(reader, reason) {
  try {
    Promise.resolve(reader.cancel(reason)).catch(() => {});
  } catch {
    // Keep the original stream/send/abort error as the useful failure.
  }
}

function runWithTransportFailure(startOperation, reader, transport, signal) {
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    const cleanup = () => {
      transport.removeEventListener("close", onClose);
      transport.removeEventListener("error", onError);
      signal?.removeEventListener("abort", onAbort);
    };
    const settle = (error, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) {
        requestReaderCancel(reader, error);
        rejectPromise(error);
      } else {
        resolvePromise(value);
      }
    };
    const onClose = () => settle(new Error("Synthetic transport closed during stream transfer."));
    const onError = (event) => settle(event?.error instanceof Error ? event.error : new Error("Synthetic transport reported an error."));
    const onAbort = () => settle(abortReason(signal));

    transport.addEventListener("close", onClose);
    transport.addEventListener("error", onError);
    signal?.addEventListener("abort", onAbort, { once: true });

    try {
      throwIfAborted(signal);
      ensureOpen(transport);
    } catch (error) {
      settle(error);
      return;
    }

    Promise.resolve().then(() => {
      if (settled) return undefined;
      try {
        throwIfAborted(signal);
        ensureOpen(transport);
        return startOperation();
      } catch (error) {
        settle(error);
        return undefined;
      }
    }).then(
      (value) => {
        if (!settled) settle(null, value);
      },
      (error) => settle(error instanceof Error ? error : new Error(String(error))),
    );
  });
}

function readWithAbort(reader, transport, signal) {
  return runWithTransportFailure(() => reader.read(), reader, transport, signal);
}

function waitForBufferedAmountLow(transport, threshold, signal) {
  throwIfAborted(signal);
  ensureOpen(transport);
  if (readBufferedAmount(transport) <= threshold) return Promise.resolve();

  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    const cleanup = () => {
      transport.removeEventListener("bufferedamountlow", onLow);
      transport.removeEventListener("close", onClose);
      transport.removeEventListener("error", onError);
      signal?.removeEventListener("abort", onAbort);
    };
    const settle = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) rejectPromise(error);
      else resolvePromise();
    };
    const check = () => {
      try {
        throwIfAborted(signal);
        ensureOpen(transport);
        if (readBufferedAmount(transport) <= threshold) settle();
      } catch (error) {
        settle(error);
      }
    };
    const onLow = () => check();
    const onClose = () => settle(new Error("Synthetic transport closed while waiting for queue capacity."));
    const onError = (event) => settle(event?.error instanceof Error ? event.error : new Error("Synthetic transport reported an error."));
    const onAbort = () => settle(abortReason(signal));

    transport.addEventListener("bufferedamountlow", onLow);
    transport.addEventListener("close", onClose);
    transport.addEventListener("error", onError);
    signal?.addEventListener("abort", onAbort, { once: true });

    try {
      // The room reservation is the largest accepted source chunk. Updating
      // the threshold before the second check closes the event-registration
      // race if the queue drained just before listeners were installed.
      transport.bufferedAmountLowThreshold = threshold;
      check();
    } catch (error) {
      settle(error);
    }
  });
}

/**
 * Pump a lazy byte stream into an EventTarget-shaped synthetic transport.
 * Back-pressure is checked before each read, reserving room for a maximum
 * sized chunk so the pump never reads the next chunk while the queue is full.
 *
 * @param {ReadableStream<Uint8Array>} source
 * @param {{readyState:string, bufferedAmount:number, bufferedAmountLowThreshold:number,
 *   addEventListener:Function, removeEventListener:Function, send:Function}} transport
 * @param {{signal?:AbortSignal, maxChunkBytes?:number, maxQueuedBytes?:number}} options
 * @returns {Promise<{bytesSent:number, chunksSent:number}>}
 */
export async function pumpSyntheticReadableStream(source, transport, options = {}) {
  if (!source || typeof source.getReader !== "function") {
    throw new TypeError("source must be a ReadableStream.");
  }
  if (!options || typeof options !== "object") {
    throw new TypeError("options must be an object.");
  }
  const { maxChunkBytes, maxQueuedBytes, signal } = validateOptions(options);
  validateTransport(transport);
  throwIfAborted(signal);
  ensureOpen(transport);

  const reader = source.getReader();
  const originalLowThreshold = transport.bufferedAmountLowThreshold;
  const roomThreshold = maxQueuedBytes - maxChunkBytes;
  let bytesSent = 0;
  let chunksSent = 0;
  let completed = false;

  try {
    while (true) {
      throwIfAborted(signal);
      ensureOpen(transport);

      while (readBufferedAmount(transport) > roomThreshold) {
        await waitForBufferedAmountLow(transport, roomThreshold, signal);
        throwIfAborted(signal);
        ensureOpen(transport);
      }

      const { value, done } = await readWithAbort(reader, transport, signal);
      if (done) {
        completed = true;
        break;
      }
      if (!(value instanceof Uint8Array)) {
        throw new TypeError("source chunks must be Uint8Array values.");
      }
      if (value.byteLength > maxChunkBytes) {
        throw new RangeError(`source chunk ${value.byteLength} exceeds maxChunkBytes ${maxChunkBytes}.`);
      }
      if (value.byteLength === 0) continue;

      throwIfAborted(signal);
      ensureOpen(transport);
      if (readBufferedAmount(transport) + value.byteLength > maxQueuedBytes) {
        throw new Error("Transport queue changed outside the single-writer budget.");
      }

      await runWithTransportFailure(() => transport.send(value), reader, transport, signal);
      const queuedAfterSend = readBufferedAmount(transport);
      if (queuedAfterSend > maxQueuedBytes) {
        throw new Error("Transport queue exceeded maxQueuedBytes after send.");
      }
      bytesSent += value.byteLength;
      chunksSent += 1;
    }
    return { bytesSent, chunksSent };
  } catch (error) {
    requestReaderCancel(reader, error);
    throw error;
  } finally {
    try {
      transport.bufferedAmountLowThreshold = originalLowThreshold;
    } catch {
      // A broken transport setter must not hide the transfer result.
    }
    try {
      reader.releaseLock();
    } catch {
      // A pending cancellation can keep the stream locked until its source
      // settles. The original error/result is more useful than masking it.
    }
    if (!completed) requestReaderCancel(reader, new Error("Synthetic stream pump ended before EOF."));
  }
}

/**
 * Create deterministic bytes on demand. The stream has zero queue high-water
 * mark and allocates only the next chunk requested by its reader.
 */
export function createLazySyntheticStream(byteLength, options = {}) {
  const chunkBytes = options.chunkBytes ?? MAX_CHUNK_BYTES;
  const onChunk = options.onChunk;
  if (!Number.isSafeInteger(byteLength) || byteLength < 0) {
    throw new RangeError("byteLength must be a non-negative safe integer.");
  }
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes <= 0 || chunkBytes > MAX_CHUNK_BYTES) {
    throw new RangeError(`chunkBytes must be an integer from 1 to ${MAX_CHUNK_BYTES}.`);
  }
  if (onChunk !== undefined && typeof onChunk !== "function") {
    throw new TypeError("onChunk must be a function.");
  }

  let remaining = byteLength;
  let chunkIndex = 0;
  return new ReadableStream({
    pull(controller) {
      if (remaining === 0) {
        controller.close();
        return;
      }
      const size = Math.min(chunkBytes, remaining);
      const chunk = new Uint8Array(size);
      chunk.fill((chunkIndex % 251) + 1);
      chunkIndex += 1;
      remaining -= size;
      onChunk?.(chunk);
      controller.enqueue(chunk);
    },
  }, { highWaterMark: 0 });
}

class ImmediateDrainTransport extends EventTarget {
  readyState = "open";
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;

  constructor(onSend) {
    super();
    this.onSend = onSend;
  }

  send(chunk) {
    if (this.readyState !== "open") throw new Error("Immediate-drain transport is closed.");
    this.onSend?.(chunk);
  }
}

function snapshotMemory() {
  const memory = process.memoryUsage();
  return { rss: memory.rss, heapUsed: memory.heapUsed };
}

async function runMeasurement(byteLength) {
  globalThis.gc?.();
  const before = snapshotMemory();
  let peakSampled = { ...before };
  let checksumChunks = 0;
  const hash = createHash("sha256");
  const observe = (chunk) => {
    hash.update(chunk);
    checksumChunks += 1;
  };
  const source = createLazySyntheticStream(byteLength, { onChunk: observe });
  const transport = new ImmediateDrainTransport(() => {
    const now = snapshotMemory();
    peakSampled.rss = Math.max(peakSampled.rss, now.rss);
    peakSampled.heapUsed = Math.max(peakSampled.heapUsed, now.heapUsed);
  });
  const started = process.hrtime.bigint();
  const result = await pumpSyntheticReadableStream(source, transport);
  const durationMs = Number(process.hrtime.bigint() - started) / 1e6;
  const checksum = hash.digest("hex");
  globalThis.gc?.();
  const after = snapshotMemory();
  return {
    fixtureMiB: byteLength / (1024 * 1024),
    bytesSent: result.bytesSent,
    chunksSent: result.chunksSent,
    checksumChunks,
    sha256: checksum,
    durationMs: Number(durationMs.toFixed(2)),
    rssBeforeBytes: before.rss,
    rssAfterBytes: after.rss,
    rssPeakSampledBytes: peakSampled.rss,
    heapBeforeBytes: before.heapUsed,
    heapAfterBytes: after.heapUsed,
    heapPeakSampledBytes: peakSampled.heapUsed,
    gcExposed: typeof globalThis.gc === "function",
    nodeVersion: process.version,
  };
}

async function main(argv) {
  if (argv[0] !== "--measure") {
    console.error("Usage: node tools/cast_stream_spike.mjs --measure");
    process.exitCode = 2;
    return;
  }
  for (const mebibytes of [16, 64, 256]) {
    const measurement = await runMeasurement(mebibytes * 1024 * 1024);
    process.stdout.write(`${JSON.stringify(measurement)}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.stack : String(error));
    process.exitCode = 1;
  });
}
