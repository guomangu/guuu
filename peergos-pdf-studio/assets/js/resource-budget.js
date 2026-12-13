(function attachPdfStudioResourceBudget(root, createApi) {
  'use strict';
  const api = createApi();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.PdfStudioResourceBudget = api;
})(typeof globalThis === 'object' ? globalThis : this, function createPdfStudioResourceBudget() {
  'use strict';

  const MIB = 1024 * 1024;
  const ABSOLUTE_FILE_LIMIT = 200 * MIB;
  const profiles = [
    { profile: 'unknown', perFileMiB: 16, aggregateMiB: 32 },
    { profile: 'very-low', maxDeviceMemoryGiB: 2, perFileMiB: 32, aggregateMiB: 64 },
    { profile: 'low', maxDeviceMemoryGiB: 4, perFileMiB: 64, aggregateMiB: 128 },
    { profile: 'moderate', maxDeviceMemoryGiB: 8, perFileMiB: 128, aggregateMiB: 192 },
    { profile: 'high', perFileMiB: 200, aggregateMiB: 200 }
  ];

  function getBudget(deviceMemory) {
    const hint = typeof deviceMemory === 'number' && Number.isFinite(deviceMemory) && deviceMemory > 0
      ? deviceMemory
      : null;
    let selected = profiles[0];
    if (hint !== null) {
      selected = profiles.find((candidate) => Number.isFinite(candidate.maxDeviceMemoryGiB) && hint <= candidate.maxDeviceMemoryGiB) || profiles[profiles.length - 1];
    }
    const perFileMiB = Math.min(selected.perFileMiB, ABSOLUTE_FILE_LIMIT / MIB);
    return {
      profile: selected.profile,
      deviceMemoryGiB: hint,
      perFileMiB,
      aggregateMiB: selected.aggregateMiB,
      perFileBytes: perFileMiB * MIB,
      aggregateBytes: selected.aggregateMiB * MIB
    };
  }

  function canAdmitFileTotal(currentBytes, incomingBytes, budget) {
    if (!budget || !Number.isSafeInteger(budget.aggregateBytes) || budget.aggregateBytes < 0) return false;
    if (!Number.isSafeInteger(currentBytes) || currentBytes < 0) return false;
    if (!Number.isSafeInteger(incomingBytes) || incomingBytes < 0) return false;
    return incomingBytes <= budget.aggregateBytes - currentBytes;
  }

  function assertCanAdmitFileTotal(currentBytes, incomingBytes, budget) {
    if (!canAdmitFileTotal(currentBytes, incomingBytes, budget)) {
      const aggregateMiB = budget && Number.isSafeInteger(budget.aggregateBytes)
        ? Math.floor(budget.aggregateBytes / MIB)
        : 0;
      throw new RangeError(`La limite cumulée de ${aggregateMiB} Mio pour les PDF chargés serait dépassée.`);
    }
    return true;
  }

  function contentLength(response) {
    if (!response || !response.headers || typeof response.headers.get !== 'function') return null;
    const value = response.headers.get('Content-Length');
    if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) return null;
    const parsed = Number(value.trim());
    return Number.isNaN(parsed) ? null : parsed;
  }

  async function cancelResponse(response, reader) {
    try {
      if (reader && typeof reader.cancel === 'function') {
        await reader.cancel();
      } else if (response && response.body && typeof response.body.cancel === 'function') {
        await response.body.cancel();
      }
    } catch (_) {
      // Cancellation is best effort when a fetch implementation has already closed the stream.
    }
  }

  function limitError(maxBytes) {
    const limit = maxBytes >= MIB
      ? `${(Math.round(maxBytes / MIB * 10) / 10).toLocaleString('fr-FR')} Mio`
      : maxBytes >= 1024 ? `${Math.ceil(maxBytes / 1024)} Kio` : `${maxBytes} octets`;
    return new RangeError(`Ce PDF dépasse la limite de ${limit} autorisée pour le traitement en mémoire.`);
  }

  async function readResponseLimited(response, maxBytes) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
      await cancelResponse(response, null);
      throw new RangeError('Aucune capacité mémoire restante pour charger ce PDF.');
    }
    maxBytes = Math.min(maxBytes, ABSOLUTE_FILE_LIMIT);

    const advertisedLength = contentLength(response);
    if (advertisedLength !== null && advertisedLength > maxBytes) {
      await cancelResponse(response, null);
      throw limitError(maxBytes);
    }

    if (!response || !response.body || typeof response.body.getReader !== 'function') {
      await cancelResponse(response, null);
      throw new Error('La lecture PDF sécurisée nécessite un flux de réponse lisible dans ce navigateur.');
    }

    const reader = response.body.getReader();
    const chunks = [];
    let totalBytes = 0;
    let cancellationAttempted = false;
    const cancelReader = async () => {
      if (cancellationAttempted) return;
      cancellationAttempted = true;
      await cancelResponse(response, reader);
    };
    try {
      while (true) {
        const result = await reader.read();
        if (result.done) break;
        const chunk = result.value;
        if (!(chunk instanceof Uint8Array)) {
          await cancelReader();
          throw new Error('Le flux PDF a fourni des données dans un format inattendu.');
        }
        if (chunk.byteLength > maxBytes - totalBytes) {
          await cancelReader();
          throw limitError(maxBytes);
        }
        totalBytes += chunk.byteLength;
        chunks.push(chunk);
      }
    } catch (error) {
      await cancelReader();
      throw error;
    } finally {
      try { reader.releaseLock(); } catch (_) { /* A cancelled/errored stream may already be released. */ }
    }

    const bytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  }

  return Object.freeze({
    ABSOLUTE_FILE_LIMIT,
    getBudget,
    canAdmitFileTotal,
    assertCanAdmitFileTotal,
    readResponseLimited
  });
});
