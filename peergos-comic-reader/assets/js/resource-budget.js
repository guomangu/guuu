((root, factory) => {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ComicReaderResourceBudget = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  'use strict';

  const MiB = 1024 * 1024;
  const HARD_CAPS = Object.freeze({
    maxArchiveBytes: 150 * MiB,
    maxArchiveWorkingBytes: 300 * MiB,
    maxUncompressedBytes: 500 * MiB,
    maxPages: 2000,
    maxImageBytes: 48 * MiB,
    maxPixels: 16_000_000,
    maxInflight: 2,
    maxResident: 3
  });

  const PROFILE_LIMITS = Object.freeze({
    unknown: Object.freeze({ id: 'unknown', label: 'Prudent (capacités inconnues)', maxArchiveBytes: 16 * MiB, maxArchiveWorkingBytes: 32 * MiB, maxUncompressedBytes: 64 * MiB, maxPages: 256, maxImageBytes: 8 * MiB, maxPixels: 2_000_000, maxInflight: 1, maxResident: 1 }),
    constrained: Object.freeze({ id: 'constrained', label: 'Appareil contraint', maxArchiveBytes: 32 * MiB, maxArchiveWorkingBytes: 64 * MiB, maxUncompressedBytes: 96 * MiB, maxPages: 500, maxImageBytes: 12 * MiB, maxPixels: 4_000_000, maxInflight: 1, maxResident: 2 }),
    standard: Object.freeze({ id: 'standard', label: 'Standard prudent', maxArchiveBytes: 64 * MiB, maxArchiveWorkingBytes: 128 * MiB, maxUncompressedBytes: 192 * MiB, maxPages: 1000, maxImageBytes: 24 * MiB, maxPixels: 8_000_000, maxInflight: 1, maxResident: 2 }),
    capable: Object.freeze({ id: 'capable', label: 'Capacités déclarées élevées', maxArchiveBytes: 150 * MiB, maxArchiveWorkingBytes: 300 * MiB, maxUncompressedBytes: 500 * MiB, maxPages: 2000, maxImageBytes: 48 * MiB, maxPixels: 16_000_000, maxInflight: 2, maxResident: 3 })
  });

  function positiveFinite(value) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
  }

  function positiveInteger(value) {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }

  function resolveProfile(hints = {}) {
    const memory = positiveFinite(hints && hints.deviceMemory);
    const cores = positiveInteger(hints && hints.hardwareConcurrency);
    let memoryProfile;
    if (memory === null) memoryProfile = PROFILE_LIMITS.unknown;
    else if (memory <= 2) memoryProfile = PROFILE_LIMITS.constrained;
    else if (memory < 8) memoryProfile = PROFILE_LIMITS.standard;
    else memoryProfile = PROFILE_LIMITS.capable;

    const maxInflight = memoryProfile.maxInflight > 1 && cores !== null && cores >= 6
      ? memoryProfile.maxInflight
      : 1;
    return maxInflight === memoryProfile.maxInflight
      ? memoryProfile
      : Object.freeze({ ...memoryProfile, maxInflight });
  }

  function profileFromNavigator(navigatorLike) {
    const source = navigatorLike && typeof navigatorLike === 'object' ? navigatorLike : {};
    return resolveProfile({
      deviceMemory: source.deviceMemory,
      hardwareConcurrency: source.hardwareConcurrency
    });
  }

  function abortError(signal) {
    if (signal && signal.reason instanceof Error) return signal.reason;
    if (typeof DOMException === 'function') return new DOMException('La lecture de l’archive a été annulée.', 'AbortError');
    const error = new Error('La lecture de l’archive a été annulée.');
    error.name = 'AbortError';
    return error;
  }

  async function cancelBody(body) {
    if (!body || typeof body.cancel !== 'function') return;
    try { await body.cancel(); } catch (error) { /* cancellation is best effort after rejection */ }
  }

  function declaredLength(response) {
    const headers = response && response.headers;
    if (!headers || typeof headers.get !== 'function') return null;
    const raw = headers.get('Content-Length');
    if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
    const value = Number(raw);
    return Number.isSafeInteger(value) ? value : null;
  }

  async function readResponseLimited(response, requestedMaxBytes, options = {}) {
    if (!Number.isSafeInteger(requestedMaxBytes) || requestedMaxBytes <= 0) {
      throw new RangeError('La limite de lecture de l’archive est invalide.');
    }
    const maxBytes = Math.min(requestedMaxBytes, HARD_CAPS.maxArchiveBytes);
    const body = response && response.body;
    const signal = options && options.signal;
    if (signal && signal.aborted) {
      await cancelBody(body);
      throw abortError(signal);
    }

    const declared = declaredLength(response);
    if (declared !== null && declared > maxBytes) {
      await cancelBody(body);
      throw new RangeError('Archive trop volumineuse pour le profil de cet appareil.');
    }
    if (!body || typeof body.getReader !== 'function') {
      await cancelBody(body);
      throw new TypeError('Lecture en flux indisponible : ce navigateur ne peut pas ouvrir l’archive de façon bornée.');
    }

    let reader;
    try { reader = body.getReader(); }
    catch (error) {
      await cancelBody(body);
      throw new TypeError('Impossible d’ouvrir le flux de l’archive de façon bornée.');
    }
    const chunks = [];
    let total = 0;
    let abortRequested = false;
    const cancelForAbort = () => {
      abortRequested = true;
      try { Promise.resolve(reader.cancel(abortError(signal))).catch(() => {}); } catch (error) { /* read loop reports abort */ }
    };
    if (signal && typeof signal.addEventListener === 'function') signal.addEventListener('abort', cancelForAbort, { once: true });

    try {
      while (true) {
        if (abortRequested || (signal && signal.aborted)) throw abortError(signal);
        const result = await reader.read();
        if (abortRequested || (signal && signal.aborted)) throw abortError(signal);
        if (result.done) break;
        const chunk = result.value;
        if (!(chunk instanceof Uint8Array)) throw new TypeError('Le flux de l’archive a renvoyé un bloc illisible.');
        if (chunk.byteLength > maxBytes - total) throw new RangeError('Archive trop volumineuse pour le profil de cet appareil.');
        if (declared !== null && chunk.byteLength > declared - total) throw new RangeError('Le flux de l’archive dépasse sa taille annoncée.');
        if (chunk.byteLength) {
          chunks.push(chunk);
          total += chunk.byteLength;
        }
      }

      const bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return bytes;
    } catch (error) {
      try { await reader.cancel(error); } catch (cancelError) { /* preserve the original failure */ }
      throw error;
    } finally {
      chunks.length = 0;
      if (signal && typeof signal.removeEventListener === 'function') signal.removeEventListener('abort', cancelForAbort);
      try { reader.releaseLock(); } catch (error) { /* a faulty stream must not hide the read result */ }
    }
  }

  return Object.freeze({ HARD_CAPS, PROFILE_LIMITS, resolveProfile, profileFromNavigator, readResponseLimited });
});
