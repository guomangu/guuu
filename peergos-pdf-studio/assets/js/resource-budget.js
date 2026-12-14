(function attachPdfStudioResourceBudget(root, createApi) {
  'use strict';
  const api = createApi();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.PdfStudioResourceBudget = api;
})(typeof globalThis === 'object' ? globalThis : this, function createPdfStudioResourceBudget() {
  'use strict';

  const MIB = 1024 * 1024;
  const ABSOLUTE_FILE_LIMIT = 200 * MIB;
  const MAX_PICKER_RESPONSE_BYTES = 64 * 1024;
  const MAX_PICKER_RESPONSE_CHUNKS = 1024;
  const MAX_PICKER_JSON_DEPTH = 8;
  const MAX_PICKER_JSON_TOKENS = 128;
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

  function assertJsonStructure(text, maxDepth, maxTokens) {
    let depth = 0;
    let tokens = 0;
    let inString = false;
    let escaped = false;
    let inPrimitive = false;

    for (let index = 0; index < text.length; index += 1) {
      const character = text[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (character === '\\') escaped = true;
        else if (character === '"') inString = false;
        continue;
      }

      if (character === '"') {
        inString = true;
        inPrimitive = false;
        tokens += 1;
      } else if (character === '{' || character === '[') {
        inPrimitive = false;
        depth += 1;
        tokens += 1;
        if (depth > maxDepth) throw new RangeError('La réponse du sélecteur est trop imbriquée.');
      } else if (character === '}' || character === ']') {
        inPrimitive = false;
        depth -= 1;
        tokens += 1;
        if (depth < 0) throw new SyntaxError('La réponse du sélecteur est invalide.');
      } else if (character === ',' || character === ':') {
        inPrimitive = false;
        tokens += 1;
      } else if (/\s/.test(character)) {
        inPrimitive = false;
      } else if (!inPrimitive) {
        inPrimitive = true;
        tokens += 1;
      }

      if (tokens > maxTokens) throw new RangeError('La réponse du sélecteur contient trop d’éléments.');
    }
    if (inString || depth !== 0) throw new SyntaxError('La réponse du sélecteur est incomplète.');
  }

  async function readPickerJson(response) {
    const body = response && response.body;
    let advertisedLength = null;
    try { advertisedLength = contentLength(response); } catch (_) { /* Actual stream byte counts remain authoritative. */ }
    if (advertisedLength !== null && advertisedLength > MAX_PICKER_RESPONSE_BYTES) {
      await cancelResponse(response, null);
      throw new RangeError('La réponse du sélecteur dépasse la limite de 64 Kio.');
    }
    if (!body || typeof body.getReader !== 'function') {
      await cancelResponse(response, null);
      throw new Error('Le sélecteur Peergos doit fournir un flux lisible pour borner sa réponse.');
    }

    let reader;
    try { reader = body.getReader(); }
    catch (_) {
      await cancelResponse(response, null);
      throw new Error('Le flux du sélecteur Peergos ne peut pas être lu de façon bornée.');
    }

    const chunks = [];
    let totalBytes = 0;
    let totalChunks = 0;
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
        totalChunks += 1;
        if (totalChunks > MAX_PICKER_RESPONSE_CHUNKS) throw new RangeError('La réponse du sélecteur contient trop de blocs.');
        const chunk = result.value;
        if (!(chunk instanceof Uint8Array)) throw new TypeError('Le flux du sélecteur Peergos contient un bloc invalide.');
        if (chunk.byteLength > MAX_PICKER_RESPONSE_BYTES - totalBytes) throw new RangeError('La réponse du sélecteur dépasse la limite de 64 Kio.');
        if (chunk.byteLength) {
          chunks.push(chunk);
          totalBytes += chunk.byteLength;
        }
      }
    } catch (error) {
      chunks.length = 0;
      await cancelReader();
      throw error;
    } finally {
      try { reader.releaseLock(); } catch (_) { /* A closed stream may already be released. */ }
    }

    let bytes;
    try {
      bytes = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
    } finally {
      chunks.length = 0;
    }

    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch (_) { throw new TypeError('La réponse du sélecteur n’est pas un texte UTF‑8 valide.'); }
    assertJsonStructure(text, MAX_PICKER_JSON_DEPTH, MAX_PICKER_JSON_TOKENS);
    try { return JSON.parse(text); }
    catch (_) { throw new SyntaxError('La réponse du sélecteur contient un JSON invalide.'); }
  }

  return Object.freeze({
    ABSOLUTE_FILE_LIMIT,
    MAX_PICKER_RESPONSE_BYTES,
    MAX_PICKER_RESPONSE_CHUNKS,
    MAX_PICKER_JSON_DEPTH,
    MAX_PICKER_JSON_TOKENS,
    getBudget,
    canAdmitFileTotal,
    assertCanAdmitFileTotal,
    readResponseLimited,
    readPickerJson
  });
});
