/**
 * Local feasibility spike only; this module is not part of the Peergos player
 * and does not implement Cast, WebRTC, authentication, or an end-user feature.
 *
 * It pumps a caller-owned ReadableStream into a single-writer transport. The
 * bounds cover the transport's reported application queue plus at most one
 * source chunk. They do not bound ReadableStream internals, browser/OS/network
 * buffers, or any transport implementation that reports bufferedAmount
 * inaccurately.
 */

import { ReadableStream } from "node:stream/web";

export const MAX_SPIKE_CHUNK_BYTES = 256 * 1024;
export const MAX_SPIKE_QUEUE_BYTES = 1024 * 1024;

function abortReason(signal) {
  if (signal?.reason !== undefined) return signal.reason;
  const error = new Error("The stream pump was aborted.");
  error.name = "AbortError";
  return error;
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw abortReason(signal);
}

function validateByteLimit(name, value, maximum) {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new RangeError(`${name} must be an integer from 1 to ${maximum}.`);
  }
  return value;
}

function validateSignal(signal) {
  if (
    signal !== undefined &&
    (!signal || typeof signal.aborted !== "boolean" ||
      typeof signal.addEventListener !== "function" ||
      typeof signal.removeEventListener !== "function")
  ) {
    throw new TypeError("signal must be an AbortSignal.");
  }
}

function validateTransport(transport) {
  if (
    !transport ||
    typeof transport.send !== "function" ||
    typeof transport.addEventListener !== "function" ||
    typeof transport.removeEventListener !== "function" ||
    !Object.prototype.hasOwnProperty.call(transport, "readyState") &&
      !("readyState" in transport) ||
    !Object.prototype.hasOwnProperty.call(transport, "bufferedAmount") &&
      !("bufferedAmount" in transport)
  ) {
    throw new TypeError("transport must expose send(), readyState, and EventTarget listeners.");
  }
}

function assertTransportOpen(transport) {
  if (transport.readyState !== "open") {
    throw new Error(`Transport is not open (state: ${String(transport.readyState)}).`);
  }
}

function readBufferedAmount(transport) {
  const amount = transport.bufferedAmount;
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new TypeError("transport.bufferedAmount must be a non-negative safe integer.");
  }
  return amount;
}

function waitForBelowThreshold(transport, threshold, signal) {
  throwIfAborted(signal);
  assertTransportOpen(transport);
  if (readBufferedAmount(transport) <= threshold) return Promise.resolve();

  return new Promise((resolve, reject) => {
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
      if (error) reject(error);
      else resolve();
    };
    const check = () => {
      try {
        throwIfAborted(signal);
        assertTransportOpen(transport);
        if (readBufferedAmount(transport) <= threshold) settle();
      } catch (error) {
        settle(error);
      }
    };
    const onLow = () => check();
    const onClose = () => settle(new Error("Transport closed while waiting for queue capacity."));
    const onError = (event) => {
      settle(event?.error instanceof Error ? event.error : new Error("Transport failed while waiting for queue capacity."));
    };
    const onAbort = () => settle(abortReason(signal));

    transport.addEventListener("bufferedamountlow", onLow);
    transport.addEventListener("close", onClose);
    transport.addEventListener("error", onError);
    signal?.addEventListener("abort", onAbort, { once: true });
    // Recheck after listeners are installed so a drain between the first
    // amount check and listener registration cannot leave the pump stuck.
    check();
  });
}

async function waitForQueueRoom(transport, maxQueuedBytes, maxChunkBytes, signal) {
  const threshold = maxQueuedBytes - maxChunkBytes;
  if (!Number.isSafeInteger(transport.bufferedAmountLowThreshold)) {
    throw new TypeError("transport.bufferedAmountLowThreshold must be writable as an integer.");
  }
  transport.bufferedAmountLowThreshold = threshold;

  while (true) {
    throwIfAborted(signal);
    assertTransportOpen(transport);
    if (readBufferedAmount(transport) <= threshold) return;
    await waitForBelowThreshold(transport, threshold, signal);
  }
}

function readWithAbort(reader, signal) {
  throwIfAborted(signal);
  if (!signal) return reader.read();

  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      callback(value);
    };
    const onAbort = () => {
      const reason = abortReason(signal);
      // Start cancellation immediately; the outer catch awaits cancellation
      // before releasing the reader lock.
      try {
        Promise.resolve(reader.cancel(reason)).catch(() => {});
      } catch {
        // Preserve the abort reason as the observable failure.
      }
      finish(reject, reason);
    };

    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) {
      onAbort();
      return;
    }
    reader.read().then(
      (result) => finish(resolve, result),
      (error) => finish(reject, error),
    );
  });
}

async function cancelReader(reader, reason) {
  try {
    await reader.cancel(reason);
  } catch {
    // A prior abort or source failure may already have canceled the reader.
  }
}

/**
 * Pump a lazy byte stream into a single-writer, RTCDataChannel-like transport.
 * The transport must expose `readyState === "open"`, integer `bufferedAmount`,
 * writable `bufferedAmountLowThreshold`, EventTarget listeners, and `send`.
 *
 * Backpressure is checked before each source read, reserving room for one
 * maximum-size chunk. Thus the pump does not request another chunk while the
 * reported application queue is saturated. A source chunk larger than the
 * configured limit is rejected instead of copied/split into new allocations.
 *
 * @returns {Promise<{bytesSent: number, chunksSent: number}>}
 */
export async function pumpReadableStream(stream, transport, options = {}) {
  if (!stream || typeof stream.getReader !== "function") {
    throw new TypeError("stream must be a ReadableStream.");
  }
  validateTransport(transport);
  const maxChunkBytes = validateByteLimit(
    "maxChunkBytes",
    options.maxChunkBytes ?? MAX_SPIKE_CHUNK_BYTES,
    MAX_SPIKE_CHUNK_BYTES,
  );
  const maxQueuedBytes = validateByteLimit(
    "maxQueuedBytes",
    options.maxQueuedBytes ?? MAX_SPIKE_QUEUE_BYTES,
    MAX_SPIKE_QUEUE_BYTES,
  );
  if (maxChunkBytes > maxQueuedBytes) {
    throw new RangeError("maxChunkBytes cannot exceed maxQueuedBytes.");
  }
  validateSignal(options.signal);

  const { signal } = options;
  const reader = stream.getReader();
  let bytesSent = 0;
  let chunksSent = 0;
  let completed = false;

  try {
    while (true) {
      await waitForQueueRoom(transport, maxQueuedBytes, maxChunkBytes, signal);
      throwIfAborted(signal);
      const { value, done } = await readWithAbort(reader, signal);
      if (done) {
        completed = true;
        break;
      }
      if (!(value instanceof Uint8Array)) {
        throw new TypeError("Source chunks must be Uint8Array values.");
      }
      if (value.byteLength > maxChunkBytes) {
        throw new RangeError(`Source chunk exceeds maxChunkBytes (${value.byteLength} > ${maxChunkBytes}).`);
      }
      if (value.byteLength === 0) continue;

      throwIfAborted(signal);
      assertTransportOpen(transport);
      if (readBufferedAmount(transport) + value.byteLength > maxQueuedBytes) {
        throw new Error("Transport queue changed while the source was read; single-writer invariant violated.");
      }
      await transport.send(value);
      assertTransportOpen(transport);
      if (readBufferedAmount(transport) > maxQueuedBytes) {
        throw new Error("Transport exceeded maxQueuedBytes after send.");
      }
      bytesSent += value.byteLength;
      chunksSent += 1;
      if (!Number.isSafeInteger(bytesSent)) {
        throw new RangeError("Total bytes sent exceed the safe integer range.");
      }
    }

    return { bytesSent, chunksSent };
  } catch (error) {
    if (!completed) await cancelReader(reader, error);
    throw error;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Preserve the original transport/source failure if a pending read is
      // still settling after cancellation.
    }
  }
}

/**
 * Create a pull-based synthetic source without preallocating totalBytes.
 * Every emitted chunk is filled on demand and has a constant, non-media value.
 */
export function createSyntheticByteStream(totalBytes, chunkBytes = MAX_SPIKE_CHUNK_BYTES) {
  if (!Number.isSafeInteger(totalBytes) || totalBytes < 0) {
    throw new RangeError("totalBytes must be a non-negative safe integer.");
  }
  validateByteLimit("chunkBytes", chunkBytes, MAX_SPIKE_CHUNK_BYTES);

  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset >= totalBytes) {
        controller.close();
        return;
      }
      const length = Math.min(chunkBytes, totalBytes - offset);
      const chunk = new Uint8Array(length);
      chunk.fill(0x5a);
      offset += length;
      controller.enqueue(chunk);
    },
    cancel() {
      offset = totalBytes;
    },
  }, { highWaterMark: 0 });
}
