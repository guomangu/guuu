(function (root) {
  "use strict";

  const configuredApiBase = typeof root.PEERGOS_API_BASE === "string" ? root.PEERGOS_API_BASE.trim() : "";
  const API_ROOT = (configuredApiBase.replace(/\/+$/, "") || "/peergos-api/v0");
  const DATA_FILES = new Set(["catalog.json", "watch-progress.json"]);
  const MIB = 1024 * 1024;
  // deviceMemory is a total-memory hint, never a measurement of current free RAM.
  // Keep the 10k-item scanner ceiling and an absolute cap independent of the hint.
  const PRIVATE_DATA_HARD_CAP_BYTES = 32 * MIB;
  const PRIVATE_DATA_CAPS = Object.freeze({
    "catalog.json": Object.freeze({ unknown: 8 * MIB, low: 8 * MIB, moderate: 16 * MIB, high: 24 * MIB, veryHigh: 32 * MIB }),
    "watch-progress.json": Object.freeze({ unknown: 1 * MIB, low: 1 * MIB, moderate: 2 * MIB, high: 4 * MIB, veryHigh: 8 * MIB }),
  });
  const MAX_PRIVATE_JSON_DEPTH = 64;
  const MAX_PRIVATE_STREAM_CHUNKS = 8192;
  const MAX_PRIVATE_JSON_NODES = 500000;
  const JSON_STRING_ASCII_SAFE = /^[\x20-\x21\x23-\x5b\x5d-\x7e]*$/;
  const JSON_STRING_SPECIALS = /["\\\u0000-\u001f\uD800-\uDFFF]/g;
  const API_JSON_HARD_CAPS = Object.freeze({ grants: 1 * MIB, listing: 16 * MIB });
  const API_JSON_CAPS = Object.freeze({
    grants: Object.freeze({ unknown: 256 * 1024, low: 256 * 1024, moderate: 512 * 1024, high: 768 * 1024, veryHigh: 1 * MIB }),
    listing: Object.freeze({ unknown: 4 * MIB, low: 4 * MIB, moderate: 8 * MIB, high: 12 * MIB, veryHigh: 16 * MIB }),
  });
  const MAX_API_JSON_DEPTH = 8;
  const MAX_API_GRANTS = 4096;
  const MAX_API_FOLDER_FILES = 10000;
  const MAX_API_FOLDER_SUBFOLDERS = 5000;
  const MAX_API_FOLDER_ENTRIES = MAX_API_FOLDER_FILES + MAX_API_FOLDER_SUBFOLDERS;
  const MAX_METADATA_FILE_BYTES = 4 * MIB;
  const MAX_METADATA_JSON_DEPTH = 16;

  class PeergosApiError extends Error {
    constructor(message, status, endpoint, code) {
      super(message);
      this.name = "PeergosApiError";
      this.status = status;
      this.endpoint = endpoint;
      if (code) this.code = code;
    }
  }

  function safeSegments(value, label) {
    if (typeof value !== "string") throw new TypeError((label || "Path") + " must be a string");
    if (value.startsWith("/")) throw new TypeError("Absolute " + (label || "path") + " is not allowed");
    const trimmed = value.replace(/\/+$/g, "");
    if (!trimmed) return [];
    return trimmed.split("/").map((segment) => {
      if (!segment || segment === "." || segment === ".." || segment.startsWith(".") || /[\\\u0000-\u001f\u007f]/.test(segment)) {
        throw new TypeError("Unsafe " + (label || "path") + " segment");
      }
      return segment;
    });
  }

  function grantRecord(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const requiredFields = ["grantId", "write", "persist", "granted", "stale"];
    if (!requiredFields.every((field) => Object.prototype.hasOwnProperty.call(value, field))) return null;
    if (
      typeof value.grantId !== "string"
      || !value.grantId.trim()
      || value.grantId === "."
      || value.grantId === ".."
      || /[\\/\u0000-\u001f\u007f]/.test(value.grantId)
    ) return null;
    if (typeof value.write !== "boolean" || typeof value.persist !== "boolean" || typeof value.stale !== "boolean") return null;
    if (typeof value.granted !== "number" || !Number.isFinite(value.granted) || value.granted < 0) return null;
    const hasPath = Object.prototype.hasOwnProperty.call(value, "path");
    if ((!value.stale && (!hasPath || typeof value.path !== "string")) || (hasPath && typeof value.path !== "string")) return null;
    return {
      grantId: value.grantId,
      path: hasPath ? value.path : "",
      write: value.write === true,
      persist: value.persist === true,
      granted: Number.isFinite(value.granted) ? value.granted : null,
      stale: value.stale,
    };
  }

  async function request(url, options) {
    let response;
    try {
      response = await root.fetch(url, Object.assign({ credentials: "same-origin" }, options || {}));
    } catch (error) {
      throw new PeergosApiError("Peergos request failed. Check the connection and try again.", 0, url);
    }
    return response;
  }

  async function expectOk(url, options) {
    const response = await request(url, options);
    if (!response.ok) {
      cancelResponseBody(response);
      throw new PeergosApiError("Peergos returned HTTP " + response.status + " for this request.", response.status, url);
    }
    return response;
  }

  function getDataBudget(name) {
    if (!DATA_FILES.has(name)) throw new TypeError("Unsupported private app data file");
    const memoryGiB = root.navigator && Number.isFinite(root.navigator.deviceMemory)
      ? root.navigator.deviceMemory
      : null;
    const profile = memoryGiB === null
      ? "unknown"
      : memoryGiB <= 2 ? "low"
        : memoryGiB <= 4 ? "moderate"
          : memoryGiB <= 8 ? "high" : "veryHigh";
    return Math.min(PRIVATE_DATA_CAPS[name][profile], PRIVATE_DATA_HARD_CAP_BYTES);
  }

  function getApiResponseBudget(kind, memoryGiB) {
    if (!Object.prototype.hasOwnProperty.call(API_JSON_CAPS, kind)) throw new TypeError("Unsupported Peergos API response kind");
    const observedMemory = memoryGiB === undefined
      ? (root.navigator && Number.isFinite(root.navigator.deviceMemory) ? root.navigator.deviceMemory : null)
      : (Number.isFinite(memoryGiB) ? memoryGiB : null);
    const profile = observedMemory === null
      ? "unknown"
      : observedMemory <= 2 ? "low"
        : observedMemory <= 4 ? "moderate"
          : observedMemory <= 8 ? "high" : "veryHigh";
    return Math.min(API_JSON_CAPS[kind][profile], API_JSON_HARD_CAPS[kind]);
  }

  function getMetadataFileBudget() {
    // 1,000 tracks at maximum Unicode title/path lengths use about 2.4 MiB;
    // 4 MiB leaves room for the other valid root fields.
    return MAX_METADATA_FILE_BYTES;
  }

  function cancelResponseBody(response) {
    try {
      if (response.body && typeof response.body.cancel === "function") {
        const cancellation = response.body.cancel();
        if (cancellation && typeof cancellation.catch === "function") cancellation.catch(() => {});
      }
    } catch (error) {
      // Body cancellation is best effort; the bounded read still fails closed.
    }
  }

  function privateDataTooLarge(name, limit, status, endpoint) {
    const mib = Math.max(1, Math.ceil(limit / MIB));
    return new PeergosApiError(
      "The saved " + name + " exceeds this device profile's " + mib + " MiB safety limit. Reduce the saved library or playback history and try again.",
      status,
      endpoint,
      "PRIVATE_DATA_TOO_LARGE",
    );
  }

  function contentLength(response) {
    const raw = response.headers && typeof response.headers.get === "function"
      ? response.headers.get("content-length")
      : null;
    if (typeof raw !== "string" || !/^\s*\d+\s*$/.test(raw)) return null;
    const value = Number(raw.trim());
    return Number.isSafeInteger(value) ? value : null;
  }

  function assertJsonDepth(text, maxDepth, fail) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = 0; index < text.length; index += 1) {
      const character = text.charCodeAt(index);
      if (inString) {
        if (escaped) escaped = false;
        else if (character === 0x5c) escaped = true;
        else if (character === 0x22) inString = false;
        continue;
      }
      if (character === 0x22) inString = true;
      else if (character === 0x7b || character === 0x5b) {
        depth += 1;
        if (depth > maxDepth) {
          throw fail("tooDeep");
        }
      } else if (character === 0x7d || character === 0x5d) depth -= 1;
    }
  }

  async function boundedResponseText(response, endpoint, options) {
    const limit = options.limit;
    const fail = (kind) => options.error(kind, limit, response.status, endpoint);
    const declaredLength = contentLength(response);
    if (declaredLength !== null && declaredLength > limit) {
      cancelResponseBody(response);
      throw fail("tooLarge");
    }
    if (!response.body || typeof response.body.getReader !== "function" || typeof root.TextDecoder !== "function") {
      cancelResponseBody(response);
      throw fail("streamUnavailable");
    }

    let reader;
    try {
      reader = response.body.getReader();
    } catch (error) {
      cancelResponseBody(response);
      throw fail("streamUnavailable");
    }

    const decoder = new root.TextDecoder("utf-8", { fatal: true });
    let chunks = [];
    let byteCount = 0;
    let chunkCount = 0;
    let streamComplete = false;
    let cancellationRequested = false;
    let text;
    const cancelReader = async () => {
      if (cancellationRequested) return;
      cancellationRequested = true;
      try { await reader.cancel(); } catch (error) { /* best effort */ }
    };
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) {
          streamComplete = true;
          break;
        }
        chunkCount += 1;
        const chunk = part.value;
        if (!chunk || !ArrayBuffer.isView(chunk) || typeof chunk.byteLength !== "number") {
          throw fail("invalidStream");
        }
        if (chunkCount > MAX_PRIVATE_STREAM_CHUNKS) {
          await cancelReader();
          const error = fail("tooFragmented");
          error.bytesRead = byteCount + chunk.byteLength;
          throw error;
        }
        if (chunk.byteLength > limit - byteCount) {
          await cancelReader();
          const error = fail("tooLarge");
          error.bytesRead = byteCount + chunk.byteLength;
          throw error;
        }
        byteCount += chunk.byteLength;
        try {
          const decoded = decoder.decode(chunk, { stream: true });
          if (decoded) chunks.push(decoded);
        } catch (error) {
          throw fail("invalidUtf8");
        }
      }
      let tail;
      try {
        tail = decoder.decode();
      } catch (error) {
        throw fail("incompleteUtf8");
      }
      if (tail) chunks.push(tail);
      text = chunks.join("");
      chunks = null;
      if (Number.isInteger(options.maxDepth)) assertJsonDepth(text, options.maxDepth, fail);
      return { text, bytes: byteCount };
    } catch (error) {
      if (!streamComplete) {
        await cancelReader();
      }
      if (chunks) chunks.length = 0;
      if (error instanceof PeergosApiError) {
        if (!Number.isSafeInteger(error.bytesRead)) error.bytesRead = byteCount;
        throw error;
      }
      throw fail("readFailed");
    } finally {
      try { reader.releaseLock(); } catch (error) { /* a failed stream may not release cleanly */ }
    }
  }

  async function boundedJsonResponse(response, endpoint, options) {
    const result = await boundedResponseText(response, endpoint, options);
    const fail = (kind) => options.error(kind, options.limit, response.status, endpoint);
    try {
      return JSON.parse(result.text);
    } catch (error) {
      throw fail("invalidJson");
    }
  }

  function privateDataResponseError(name, kind, limit, status, endpoint) {
    const messages = {
      streamUnavailable: "Peergos returned private app data without a readable byte stream.",
      tooFragmented: "Peergos returned private app data in too many tiny stream chunks.",
      invalidStream: "Peergos returned an invalid private app data stream.",
      invalidUtf8: "Peergos returned invalid UTF-8 for private app data.",
      incompleteUtf8: "Peergos returned incomplete UTF-8 for private app data.",
      tooDeep: "Peergos returned private app data nested beyond the supported safety limit.",
      invalidJson: "Peergos returned invalid JSON for private app data.",
      readFailed: "Peergos private app data could not be read completely.",
    };
    if (kind === "tooLarge") return privateDataTooLarge(name, limit, status, endpoint);
    const code = kind === "streamUnavailable" ? "PRIVATE_DATA_STREAM_UNAVAILABLE"
      : kind === "tooFragmented" ? "PRIVATE_DATA_STREAM_TOO_FRAGMENTED"
        : kind === "readFailed" ? "PRIVATE_DATA_READ_FAILED" : "INVALID_PRIVATE_DATA";
    return new PeergosApiError(messages[kind], status, endpoint, code);
  }

  function apiResponseError(kind, resource, status, endpoint) {
    const isListing = resource === "listing";
    const responseLabel = isListing ? "folder listing" : "folder grants";
    const errors = {
      tooLarge: isListing
        ? "Ce dossier dépasse la limite de lecture sûre. Choisissez un dossier plus petit ou répartissez son contenu en plusieurs dossiers."
        : "La réponse Peergos sur les dossiers autorisés dépasse la limite sûre. Réduisez le nombre de dossiers concernés puis réessayez.",
      tooFragmented: "Peergos a renvoyé la réponse " + responseLabel + " sous trop de petits blocs. Réessayez plus tard.",
      invalidStream: "Peergos a renvoyé un flux de réponse " + responseLabel + " invalide.",
      invalidUtf8: "Peergos a renvoyé du texte UTF-8 invalide dans la réponse " + responseLabel + ".",
      incompleteUtf8: "Peergos a renvoyé du texte UTF-8 incomplet dans la réponse " + responseLabel + ".",
      tooDeep: "Peergos a renvoyé une réponse " + responseLabel + " trop imbriquée.",
      invalidJson: "Peergos a renvoyé une réponse JSON " + responseLabel + " invalide.",
      readFailed: "La réponse " + responseLabel + " de Peergos n’a pas pu être lue complètement.",
      streamUnavailable: "Peergos a renvoyé une réponse " + responseLabel + " sans flux lisible.",
    };
    const code = isListing && (kind === "tooLarge" || kind === "tooFragmented")
      ? "MEDIA_DIRECTORY_TOO_LARGE"
      : kind === "tooLarge" ? "API_RESPONSE_TOO_LARGE"
        : kind === "streamUnavailable" ? "API_RESPONSE_STREAM_UNAVAILABLE"
          : kind === "tooFragmented" ? "API_RESPONSE_TOO_FRAGMENTED" : "INVALID_API_RESPONSE";
    return new PeergosApiError(errors[kind], status, endpoint, code);
  }

  function metadataResponseError(kind, limit, status, endpoint) {
    const messages = {
      tooLarge: "Le fichier metadata.json dépasse la limite de lecture sûre pour cet appareil.",
      tooFragmented: "Le fichier metadata.json est transmis sous trop de petits blocs.",
      invalidStream: "Peergos a renvoyé un flux metadata.json invalide.",
      invalidUtf8: "Peergos a renvoyé du texte UTF-8 invalide dans metadata.json.",
      incompleteUtf8: "Peergos a renvoyé du texte UTF-8 incomplet dans metadata.json.",
      tooDeep: "Le fichier metadata.json est imbriqué au-delà de la profondeur autorisée.",
      invalidJson: "Le fichier metadata.json contient un JSON invalide.",
      readFailed: "Le fichier metadata.json n’a pas pu être lu complètement.",
      streamUnavailable: "Peergos a renvoyé metadata.json sans flux lisible.",
    };
    const code = kind === "tooLarge" ? "MEDIA_METADATA_FILE_TOO_LARGE" : "MEDIA_METADATA_INVALID";
    const error = new PeergosApiError(messages[kind] || messages.readFailed, status, endpoint, code);
    if (kind === "tooLarge") error.limit = limit;
    return error;
  }

  function textFileResponseError(kind, limit, status, endpoint) {
    const messages = {
      tooLarge: "Le fichier texte dépasse la limite de lecture sûre pour cet appareil.",
      tooFragmented: "Le fichier texte est transmis sous trop de petits blocs.",
      invalidStream: "Peergos a renvoyé un flux de fichier texte invalide.",
      invalidUtf8: "Peergos a renvoyé du texte UTF-8 invalide.",
      incompleteUtf8: "Peergos a renvoyé du texte UTF-8 incomplet.",
      readFailed: "Le fichier texte n’a pas pu être lu complètement.",
      streamUnavailable: "Peergos a renvoyé le fichier texte sans flux lisible.",
    };
    const code = kind === "tooLarge" ? "MEDIA_TEXT_FILE_TOO_LARGE" : "MEDIA_TEXT_FILE_INVALID";
    const error = new PeergosApiError(messages[kind] || messages.readFailed, status, endpoint, code);
    if (kind === "tooLarge") error.limit = limit;
    return error;
  }

  async function boundedPrivateJsonResponse(response, name, endpoint) {
    return boundedJsonResponse(response, endpoint, {
      limit: getDataBudget(name),
      maxDepth: MAX_PRIVATE_JSON_DEPTH,
      error: (kind, limit, status, url) => privateDataResponseError(name, kind, limit, status, url),
    });
  }

  async function boundedApiJsonResponse(response, kind, endpoint) {
    return boundedJsonResponse(response, endpoint, {
      limit: getApiResponseBudget(kind),
      maxDepth: MAX_API_JSON_DEPTH,
      error: (errorKind, _limit, status, url) => apiResponseError(errorKind, kind, status, url),
    });
  }

  function grantRecords(body, response, endpoint) {
    if (!Array.isArray(body)) throw new PeergosApiError("Peergos returned an invalid grants list.", response.status, endpoint, "INVALID_API_RESPONSE");
    if (body.length > MAX_API_GRANTS) {
      throw new PeergosApiError("Peergos a renvoyé trop de dossiers autorisés pour les traiter en sécurité. Réduisez la sélection puis réessayez.", response.status, endpoint, "API_RESPONSE_TOO_MANY_ENTRIES");
    }
    return body.map(grantRecord).filter(Boolean);
  }

  function folderListing(body, response, endpoint) {
    if (!body || typeof body !== "object" || Array.isArray(body) || !Array.isArray(body.files) || !Array.isArray(body.subFolders)) {
      throw new PeergosApiError("Peergos returned an invalid folder listing.", response.status, endpoint, "INVALID_API_RESPONSE");
    }
    if (
      body.files.length > MAX_API_FOLDER_FILES
      || body.subFolders.length > MAX_API_FOLDER_SUBFOLDERS
      || body.files.length + body.subFolders.length > MAX_API_FOLDER_ENTRIES
    ) {
      throw apiResponseError("tooLarge", "listing", response.status, endpoint);
    }
    const validNames = (names) => names.map((name) => {
      if (typeof name !== "string") throw new PeergosApiError("Peergos returned an invalid folder entry.", response.status, endpoint, "INVALID_API_RESPONSE");
      const segments = safeSegments(name, "folder entry");
      if (segments.length !== 1) throw new PeergosApiError("Peergos returned a non-relative folder entry.", response.status, endpoint, "INVALID_API_RESPONSE");
      return segments[0];
    });
    return { files: validNames(body.files), subFolders: validNames(body.subFolders) };
  }

  function utf8ByteLength(value, limit) {
    let bytes = 0;
    for (let index = 0; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      if (code <= 0x7f) bytes += 1;
      else if (code <= 0x7ff) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
        const next = value.charCodeAt(index + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          bytes += 4;
          index += 1;
        } else bytes += 3;
      } else bytes += 3;
      if (bytes > limit) return bytes;
    }
    return bytes;
  }

  function privateJsonUnsupported() {
    const error = new TypeError("Private app data contains a value not supported by bounded JSON serialization");
    error.code = "PRIVATE_DATA_UNSUPPORTED_VALUE";
    return error;
  }

  function addPrivateJsonBytes(state, amount) {
    if (amount > state.limit - state.bytes) {
      throw privateDataTooLarge(state.name, state.limit, 0, state.endpoint);
    }
    state.bytes += amount;
  }

  function addPrivateJsonNode(state) {
    state.nodes += 1;
    if (state.nodes > MAX_PRIVATE_JSON_NODES) throw privateJsonUnsupported();
  }

  function countRawJsonStringRangeBytes(value, start, end, state, localBytes) {
    let bytes = 0;
    const remaining = state.limit - state.bytes - localBytes;
    if (remaining < 0) throw privateDataTooLarge(state.name, state.limit, 0, state.endpoint);

    if (state.encoder && typeof state.encoder.encodeInto === "function") {
      let offset = start;
      while (offset < end) {
        let chunkEnd = Math.min(end, offset + 8192);
        if (chunkEnd < end) {
          const last = value.charCodeAt(chunkEnd - 1);
          const next = value.charCodeAt(chunkEnd);
          if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) chunkEnd -= 1;
        }
        const segment = value.slice(offset, chunkEnd);
        const encoded = state.encoder.encodeInto(segment, state.encoderBuffer);
        if (encoded.read !== segment.length) throw privateJsonUnsupported();
        bytes += encoded.written;
        if (bytes > remaining) throw privateDataTooLarge(state.name, state.limit, 0, state.endpoint);
        offset = chunkEnd;
      }
      return bytes;
    }

    // Older engines without encodeInto use a bounded, local counter as a fallback.
    let uncheckedCodeUnits = 0;
    for (let index = start; index < end; index += 1) {
      const code = value.charCodeAt(index);
      if (code <= 0x7f) bytes += 1;
      else if (code <= 0x7ff) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff && index + 1 < end) {
        const next = value.charCodeAt(index + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          bytes += 4;
          index += 1;
          uncheckedCodeUnits += 2;
        } else bytes += 3;
      } else bytes += 3;
      uncheckedCodeUnits += 1;
      if (uncheckedCodeUnits >= 256) {
        if (bytes > remaining) throw privateDataTooLarge(state.name, state.limit, 0, state.endpoint);
        uncheckedCodeUnits = 0;
      }
    }
    if (bytes > remaining) throw privateDataTooLarge(state.name, state.limit, 0, state.endpoint);
    return bytes;
  }

  function countJsonStringBytes(value, state, isPropertyName = false) {
    if (isPropertyName && state.propertyNameBytes.has(value)) {
      addPrivateJsonBytes(state, state.propertyNameBytes.get(value));
      return;
    }
    const bytesBefore = state.bytes;
    const remaining = state.limit - state.bytes;
    let localBytes = 2; // opening and closing quotes
    if (localBytes > remaining) throw privateDataTooLarge(state.name, state.limit, 0, state.endpoint);

    if (JSON_STRING_ASCII_SAFE.test(value)) {
      localBytes += value.length;
      if (localBytes > remaining) throw privateDataTooLarge(state.name, state.limit, 0, state.endpoint);
      state.bytes += localBytes;
      if (isPropertyName && state.propertyNameBytes.size < 256) state.propertyNameBytes.set(value, state.bytes - bytesBefore);
      return;
    }

    if (value.length < 128) {
      for (let index = 0; index < value.length; index += 1) {
        const code = value.charCodeAt(index);
        if (code === 0x22 || code === 0x5c) localBytes += 2;
        else if (code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d) localBytes += 2;
        else if (code < 0x20) localBytes += 6;
        else if (code >= 0xd800 && code <= 0xdbff) {
          const next = index + 1 < value.length ? value.charCodeAt(index + 1) : 0;
          if (next >= 0xdc00 && next <= 0xdfff) {
            localBytes += 4;
            index += 1;
          } else localBytes += 6;
        } else if (code >= 0xdc00 && code <= 0xdfff) localBytes += 6;
        else if (code <= 0x7f) localBytes += 1;
        else if (code <= 0x7ff) localBytes += 2;
        else localBytes += 3;
      }
      if (localBytes > remaining) throw privateDataTooLarge(state.name, state.limit, 0, state.endpoint);
      state.bytes += localBytes;
      if (isPropertyName && state.propertyNameBytes.size < 256) state.propertyNameBytes.set(value, state.bytes - bytesBefore);
      return;
    }

    let rawStart = 0;
    let uncheckedEscapes = 0;
    JSON_STRING_SPECIALS.lastIndex = 0;
    let match;
    while ((match = JSON_STRING_SPECIALS.exec(value)) !== null) {
      const index = match.index;
      localBytes += countRawJsonStringRangeBytes(value, rawStart, index, state, localBytes);
      const code = value.charCodeAt(index);
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = index + 1 < value.length ? value.charCodeAt(index + 1) : 0;
        if (next >= 0xdc00 && next <= 0xdfff) {
          localBytes += 4;
          rawStart = index + 2;
          JSON_STRING_SPECIALS.lastIndex = rawStart;
          uncheckedEscapes += 2;
        } else {
          localBytes += 6; // JSON.stringify escapes lone surrogates.
          rawStart = index + 1;
          uncheckedEscapes += 1;
        }
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        localBytes += 6; // JSON.stringify escapes lone surrogates.
        rawStart = index + 1;
        uncheckedEscapes += 1;
      } else {
        localBytes += code === 0x22 || code === 0x5c
          || code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d
          ? 2
          : 6;
        rawStart = index + 1;
        uncheckedEscapes += 1;
      }
      if (uncheckedEscapes >= 256) {
        if (localBytes > remaining) throw privateDataTooLarge(state.name, state.limit, 0, state.endpoint);
        uncheckedEscapes = 0;
      }
    }
    localBytes += countRawJsonStringRangeBytes(value, rawStart, value.length, state, localBytes);
    if (localBytes > remaining) throw privateDataTooLarge(state.name, state.limit, 0, state.endpoint);
    state.bytes += localBytes;
    if (isPropertyName && state.propertyNameBytes.size < 256) state.propertyNameBytes.set(value, state.bytes - bytesBefore);
  }

  function hasNativeConstructor(prototype, name) {
    if (!prototype) return false;
    const descriptor = Object.getOwnPropertyDescriptor(prototype, "constructor");
    const constructor = descriptor && descriptor.value;
    if (typeof constructor !== "function" || constructor.name !== name) return false;
    return /\[native code\]/.test(Function.prototype.toString.call(constructor));
  }

  function isPlainObjectPrototype(prototype, state) {
    if (prototype === null) return true;
    if (state.plainObjectPrototypes.has(prototype)) return true;
    const valid = Object.getPrototypeOf(prototype) === null && hasNativeConstructor(prototype, "Object");
    if (valid) state.plainObjectPrototypes.add(prototype);
    return valid;
  }

  function isPlainArrayPrototype(prototype, state) {
    if (!prototype) return false;
    if (state.plainArrayPrototypes.has(prototype)) return true;
    const valid = hasNativeConstructor(prototype, "Array")
      && isPlainObjectPrototype(Object.getPrototypeOf(prototype), state);
    if (valid) state.plainArrayPrototypes.add(prototype);
    return valid;
  }

  function assertNoPrivateToJson(value, prototype, state) {
    if (Object.getOwnPropertyDescriptor(value, "toJSON")) throw privateJsonUnsupported();
    if (!prototype || state.checkedToJsonPrototypes.has(prototype)) return;
    if (Object.getOwnPropertyDescriptor(prototype, "toJSON")) throw privateJsonUnsupported();
    const basePrototype = Object.getPrototypeOf(prototype);
    if (basePrototype && Object.getOwnPropertyDescriptor(basePrototype, "toJSON")) throw privateJsonUnsupported();
    state.checkedToJsonPrototypes.add(prototype);
  }

  function countPrivateJsonValue(value, inArray, depth, state) {
    addPrivateJsonNode(state);
    if (value === null) {
      addPrivateJsonBytes(state, 4);
      return true;
    }
    if (typeof value === "string") {
      countJsonStringBytes(value, state);
      return true;
    }
    if (typeof value === "boolean") {
      addPrivateJsonBytes(state, value ? 4 : 5);
      return true;
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value)) addPrivateJsonBytes(state, 4); // null
      else addPrivateJsonBytes(state, Object.is(value, -0) ? 1 : Number.prototype.toString.call(value).length);
      return true;
    }
    if (value === undefined || typeof value === "function" || typeof value === "symbol") {
      if (inArray) addPrivateJsonBytes(state, 4); // null
      return inArray;
    }
    if (typeof value === "bigint" || typeof value !== "object") throw privateJsonUnsupported();
    if (depth + 1 > state.maxDepth || state.ancestors.has(value)) throw privateJsonUnsupported();

    const prototype = Object.getPrototypeOf(value);
    const isArray = Array.isArray(value);
    if (isArray ? !isPlainArrayPrototype(prototype, state) : !isPlainObjectPrototype(prototype, state)) {
      throw privateJsonUnsupported();
    }
    assertNoPrivateToJson(value, prototype, state);
    state.ancestors.add(value);
    try {
      if (isArray) {
        const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
        if (!lengthDescriptor || !Object.prototype.hasOwnProperty.call(lengthDescriptor, "value")
          || !Number.isSafeInteger(lengthDescriptor.value) || lengthDescriptor.value < 0) {
          throw privateJsonUnsupported();
        }
        const length = lengthDescriptor.value;
        // Every array element needs at least one byte, plus commas and brackets.
        if (length > Math.floor((state.limit - state.bytes - 2) / 2)) {
          throw privateDataTooLarge(state.name, state.limit, 0, state.endpoint);
        }
        addPrivateJsonBytes(state, 1); // [
        for (let index = 0; index < length; index += 1) {
          if (index > 0) addPrivateJsonBytes(state, 1); // comma
          const key = String(index);
          const descriptor = Object.getOwnPropertyDescriptor(value, key);
          if (descriptor) {
            if (!Object.prototype.hasOwnProperty.call(descriptor, "value")) throw privateJsonUnsupported();
            countPrivateJsonValue(descriptor.value, true, depth + 1, state);
          } else {
            if (key in value) throw privateJsonUnsupported(); // inherited array entries would be observable to JSON.stringify.
            countPrivateJsonValue(undefined, true, depth + 1, state);
          }
        }
        addPrivateJsonBytes(state, 1); // ]
        return true;
      }

      addPrivateJsonBytes(state, 1); // {
      let written = 0;
      for (const key in value) {
        // Own enumerable keys are visited before prototype keys by for-in; stopping here
        // avoids walking an inherited enumerable chain after our plain-prototype check.
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor) break;
        if (!descriptor.enumerable) continue;
        addPrivateJsonNode(state); // also bounds properties whose JSON value is omitted
        if (!Object.prototype.hasOwnProperty.call(descriptor, "value")) throw privateJsonUnsupported();
        const child = descriptor.value;
        if (child === undefined || typeof child === "function" || typeof child === "symbol") continue;
        if (written > 0) addPrivateJsonBytes(state, 1); // comma
        countJsonStringBytes(key, state, true);
        addPrivateJsonBytes(state, 1); // colon
        countPrivateJsonValue(child, false, depth + 1, state);
        written += 1;
      }
      addPrivateJsonBytes(state, 1); // }
      return true;
    } finally {
      state.ancestors.delete(value);
    }
  }

  function measurePrivateJsonWithinBudget(value, name, limit, endpoint) {
    let encoder = null;
    let encoderBuffer = null;
    try {
      const Encoder = root.TextEncoder || (typeof TextEncoder === "function" ? TextEncoder : null);
      if (Encoder) {
        encoder = new Encoder();
        encoderBuffer = new Uint8Array(32768);
      }
    } catch (error) {
      encoder = null;
      encoderBuffer = null;
    }
    const state = {
      name,
      endpoint,
      limit,
      maxDepth: MAX_PRIVATE_JSON_DEPTH,
      bytes: 0,
      nodes: 0,
      ancestors: new WeakSet(),
      plainObjectPrototypes: new WeakSet(),
      plainArrayPrototypes: new WeakSet(),
      checkedToJsonPrototypes: new WeakSet(),
      propertyNameBytes: new Map(),
      encoder,
      encoderBuffer,
    };
    if (!countPrivateJsonValue(value, false, 0, state)) throw privateJsonUnsupported();
    return state.bytes;
  }

  function grantUrl(grantId, relativePath) {
    if (typeof grantId !== "string" || !grantId.trim() || grantId === "." || grantId === ".." || /[\\/\u0000-\u001f\u007f]/.test(grantId)) {
      throw new TypeError("Invalid Peergos grant id");
    }
    const segments = safeSegments(relativePath || "", "relative path");
    const suffix = segments.length ? segments.map(encodeURIComponent).join("/") : "";
    return API_ROOT + "/folder/" + encodeURIComponent(grantId) + "/" + suffix;
  }

  function previewUploadBase() {
    const raw = typeof root.PEERGOS_UPLOAD_TEST_BASE === "string" ? root.PEERGOS_UPLOAD_TEST_BASE.trim() : "";
    if (!raw) return "";
    try {
      const pageUrl = new URL(root.location.href);
      const apiUrl = new URL(API_ROOT, pageUrl.href);
      const testUrl = new URL(raw, pageUrl.href);
      const apiPath = apiUrl.pathname.replace(/\/+$/, "");
      if (
        testUrl.origin !== apiUrl.origin
        || !["http:", "https:"].includes(testUrl.protocol)
        || testUrl.username
        || testUrl.password
        || testUrl.search
        || testUrl.hash
        || !testUrl.pathname.startsWith(apiPath + "/")
      ) return "";
      return testUrl.href.replace(/\/+$/, "");
    } catch (error) {
      return "";
    }
  }

  function uploadFolderUrl(grantId, relativePath, base) {
    if (typeof grantId !== "string" || !grantId.trim() || grantId === "." || grantId === ".." || /[\\/\u0000-\u001f\u007f]/.test(grantId)) {
      throw new TypeError("Invalid Peergos grant id");
    }
    const segments = safeSegments(relativePath || "", "relative path");
    const suffix = segments.length ? segments.map(encodeURIComponent).join("/") : "";
    return base + "/folder/" + encodeURIComponent(grantId) + "/" + suffix;
  }

  function uploadGrantUrl(grant, relativePath) {
    if (!grant || grant.write !== true || grant.stale !== false) {
      throw new TypeError("A current writable Peergos grant is required for upload");
    }
    const testBase = previewUploadBase();
    const base = grant.uploadTestMode === true && testBase ? testBase : API_ROOT;
    return uploadFolderUrl(grant.grantId, relativePath, base);
  }

  async function listGrants() {
    const endpoint = API_ROOT + "/grants/";
    const response = await expectOk(endpoint, { method: "GET", headers: { Accept: "application/json" } });
    const body = await boundedApiJsonResponse(response, "grants", endpoint);
    return grantRecords(body, response, endpoint);
  }

  async function requestGrant(options) {
    if (!options || options.persist !== true) throw new TypeError("Media Center requires an explicit persistent folder grant");
    const endpoint = API_ROOT + "/folders/?persist=true";
    const response = await expectOk(endpoint, { method: "GET", headers: { Accept: "application/json" } });
    const body = await boundedApiJsonResponse(response, "grants", endpoint);
    // Closing the native picker is an ordinary cancellation, represented by an empty array.
    if (Array.isArray(body) && body.length === 0) return null;
    const grants = grantRecords(body, response, endpoint);
    const persistent = grants.find((grant) => !grant.stale && grant.persist === true);
    if (!persistent) {
      throw new PeergosApiError("Peergos did not confirm a persistent folder grant.", response.status, endpoint);
    }
    return persistent;
  }

  async function requestUploadGrant() {
    const testBase = previewUploadBase();
    const endpointBase = testBase || API_ROOT;
    const endpoint = endpointBase + "/folders/?write=true";
    const response = await expectOk(endpoint, { method: "GET", headers: { Accept: "application/json" } });
    const body = await boundedApiJsonResponse(response, "grants", endpoint);
    if (Array.isArray(body) && body.length === 0) return null;
    const grants = grantRecords(body, response, endpoint);
    const writable = grants.find((grant) => grant.write === true && grant.stale === false);
    if (!writable) {
      throw new PeergosApiError("Le dossier choisi n’a pas accordé l’écriture. Aucun fichier ne sera téléversé.", response.status, endpoint);
    }
    return Object.freeze(Object.assign({}, writable, { uploadTestMode: Boolean(testBase) }));
  }

  async function listFolder(grantId, relativePath) {
    const endpoint = grantUrl(grantId, relativePath || "");
    const response = await expectOk(endpoint, { method: "GET", headers: { Accept: "application/json" } });
    const body = await boundedApiJsonResponse(response, "listing", endpoint);
    return folderListing(body, response, endpoint);
  }

  async function listUploadFolder(grant, relativePath) {
    const endpoint = uploadGrantUrl(grant, relativePath || "");
    const response = await expectOk(endpoint, { method: "GET", headers: { Accept: "application/json" } });
    const body = await boundedApiJsonResponse(response, "listing", endpoint);
    return folderListing(body, response, endpoint);
  }

  async function readFile(grantId, relativePath, options) {
    const segments = safeSegments(relativePath || "", "relative path");
    const isMetadata = segments[segments.length - 1] === "metadata.json";
    const hasRequestedLimit = options && Object.prototype.hasOwnProperty.call(options, "maxBytes");
    const requestedLimit = hasRequestedLimit
      ? options.maxBytes
      : getMetadataFileBudget();
    if (!Number.isSafeInteger(requestedLimit) || requestedLimit <= 0) {
      throw new TypeError("Text file read maxBytes must be a positive safe integer");
    }
    const endpoint = grantUrl(grantId, relativePath);
    const response = await expectOk(endpoint, { method: "GET" });
    const limit = Math.min(getMetadataFileBudget(), requestedLimit);
    const result = await boundedResponseText(response, endpoint, {
      limit,
      ...(isMetadata ? { maxDepth: MAX_METADATA_JSON_DEPTH } : {}),
      error: (kind, maxBytes, status, url) => isMetadata
        ? metadataResponseError(kind, maxBytes, status, url)
        : textFileResponseError(kind, maxBytes, status, url),
    });
    return result.text;
  }

  // Read only the leading bytes required for embedded audio tags. A server
  // ignoring Range is still bounded by the stream reader and cancelled.
  async function readFilePrefix(grantId, relativePath, maxBytes = 65536) {
    const limit = 65536;
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > limit) {
      throw new TypeError("Invalid binary prefix limit");
    }
    const endpoint = grantUrl(grantId, relativePath);
    const response = await expectOk(endpoint, {
      method: "GET", headers: { Range: "bytes=0-" + (maxBytes - 1) },
    });
    if (response.status !== 200 && response.status !== 206) {
      cancelResponseBody(response);
      throw new Error("Invalid binary prefix response");
    }
    if (response.status === 206) {
      const range = response.headers && response.headers.get("content-range");
      const match = typeof range === "string" && /^bytes 0-(\d+)\/(\d+|\*)$/i.exec(range);
      // Peergos 1.46 may align the initial Range to its own block size.
      // Consume at most maxBytes even when the declared range is larger.
      if (!match || !Number.isSafeInteger(Number(match[1])) || Number(match[1]) < 0) {
        cancelResponseBody(response);
        throw new Error("Invalid binary prefix range");
      }
    }
    if (!response.body || typeof response.body.getReader !== "function") {
      cancelResponseBody(response);
      throw new Error("Binary prefix stream unavailable");
    }
    const reader = response.body.getReader();
    const bytes = new Uint8Array(maxBytes);
    let length = 0;
    let complete = false;
    let chunks = 0;
    try {
      while (length < maxBytes) {
        const part = await reader.read();
        if (part.done) { complete = true; break; }
        if (!ArrayBuffer.isView(part.value) || ++chunks > 2048) throw new Error("Invalid binary prefix stream");
        const chunk = new Uint8Array(part.value.buffer, part.value.byteOffset, part.value.byteLength);
        const count = Math.min(chunk.byteLength, maxBytes - length);
        bytes.set(chunk.subarray(0, count), length);
        length += count;
      }
    } finally {
      if (!complete) { try { await reader.cancel(); } catch (_) { /* best effort */ } }
    }
    return bytes.subarray(0, length);
  }

  function fileUrl(grantId, relativePath) {
    return grantUrl(grantId, relativePath);
  }

  // Peergos serves a file the app was opened on at its workspace path. The
  // /peergos-api/v0/folder endpoint is reserved for explicit folder grants.
  // Prefixing a chosen file path with the API root makes the sandbox look for
  // an asset named "peergos-api/v0/..." instead of the selected file.
  function chosenFileUrl(path, pageHref) {
    if (typeof path !== "string" || path.length > 2048 || !path.startsWith("/") || path.startsWith("//") || path.endsWith("/")) {
      throw new TypeError("Invalid chosen Peergos file path");
    }
    const segments = safeSegments(path.slice(1), "chosen file path");
    if (segments.length < 2) throw new TypeError("Invalid chosen Peergos file path");
    const page = new URL(pageHref);
    if (!["http:", "https:"].includes(page.protocol) || page.username || page.password) {
      throw new TypeError("Invalid Peergos page URL");
    }
    return new URL("/" + segments.map(encodeURIComponent).join("/"), page.origin).href;
  }

  // A media element hides HTTP statuses from its error event. A bounded HEAD
  // probe after failure distinguishes access/worker problems from codec errors
  // without downloading or buffering the media file.
  async function probeFile(url) {
    let timer;
    let controller;
    try {
      const page = new URL(root.location.href);
      const target = new URL(url, page.href);
      const api = new URL(API_ROOT, page.href);
      if (!["http:", "https:"].includes(target.protocol) || target.username || target.password
          || (target.origin !== page.origin && target.origin !== api.origin)) return 0;
      if (typeof root.AbortController === "function") {
        controller = new root.AbortController();
        timer = root.setTimeout(() => controller.abort(), 10000);
      }
      const response = await request(target.href, {
        method: "HEAD",
        ...(controller ? { signal: controller.signal } : {}),
      });
      return response.status;
    } catch (error) {
      return 0;
    } finally {
      if (timer !== undefined) root.clearTimeout(timer);
    }
  }

  function dataUrl(name) {
    if (typeof name !== "string" || !DATA_FILES.has(name)) throw new TypeError("Unsupported private app data file");
    return API_ROOT + "/data/" + name;
  }

  async function readData(name) {
    const endpoint = dataUrl(name);
    const response = await request(endpoint, { method: "GET", headers: { Accept: "application/json" } });
    if (response.status === 404) {
      cancelResponseBody(response);
      return null;
    }
    if (!response.ok) {
      cancelResponseBody(response);
      throw new PeergosApiError("Peergos returned HTTP " + response.status + " while reading app data.", response.status, endpoint);
    }
    const body = await boundedPrivateJsonResponse(response, name, endpoint);
    if (name === "catalog.json" && (!body || typeof body !== "object" || !Array.isArray(body.items))) {
      throw new PeergosApiError("The saved media catalogue has an invalid format.", response.status, endpoint);
    }
    if (name === "catalog.json" && body.items.length > 10000) {
      throw new PeergosApiError("The saved media catalogue contains more entries than the scanner supports.", response.status, endpoint, "INVALID_PRIVATE_DATA");
    }
    if (name === "watch-progress.json" && (!body || typeof body !== "object" || !body.items || typeof body.items !== "object" || Array.isArray(body.items))) {
      throw new PeergosApiError("The saved playback progress has an invalid format.", response.status, endpoint);
    }
    if (name === "watch-progress.json") {
      let progressCount = 0;
      for (const key in body.items) {
        if (Object.prototype.hasOwnProperty.call(body.items, key)) progressCount += 1;
        if (progressCount > 10000) {
          throw new PeergosApiError("The saved playback history contains more entries than the Media Center supports.", response.status, endpoint, "INVALID_PRIVATE_DATA");
        }
      }
    }
    return body;
  }

  async function writeData(name, value) {
    const endpoint = dataUrl(name);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("Private app data must be an object");
    const itemsDescriptor = Object.getOwnPropertyDescriptor(value, "items");
    if (!itemsDescriptor || !itemsDescriptor.enumerable || !Object.prototype.hasOwnProperty.call(itemsDescriptor, "value")) {
      throw privateJsonUnsupported();
    }
    const items = itemsDescriptor.value;
    if (name === "catalog.json" && !Array.isArray(items)) throw new TypeError("Catalogue data must contain an items array");
    if (name === "watch-progress.json" && (!items || typeof items !== "object" || Array.isArray(items))) {
      throw new TypeError("Playback progress must contain an items object");
    }
    const limit = getDataBudget(name);
    measurePrivateJsonWithinBudget(value, name, limit, endpoint);
    if (name === "catalog.json" && items.length > 10000) {
      throw new PeergosApiError("The saved media catalogue contains more entries than the scanner supports.", 0, endpoint, "INVALID_PRIVATE_DATA");
    }
    if (name === "watch-progress.json") {
      let progressCount = 0;
      for (const key in items) {
        if (!Object.prototype.hasOwnProperty.call(items, key)) break;
        progressCount += 1;
        if (progressCount > 10000) {
          throw new PeergosApiError("The saved playback history contains more entries than the Media Center supports.", 0, endpoint, "INVALID_PRIVATE_DATA");
        }
      }
    }
    let serialized;
    try {
      // The bounded preflight counted the exact UTF-8 representation without creating the JSON string.
      // Only a payload already known to fit is now materialized, preserving the existing wire format.
      serialized = (root.JSON || JSON).stringify(value);
    } catch (error) {
      throw new TypeError("Private app data could not be serialized as JSON");
    }
    if (typeof serialized !== "string") throw new TypeError("Private app data could not be serialized as JSON");
    const response = await expectOk(endpoint, {
      method: "PUT",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: serialized,
    });
    return response.status;
  }

  async function init() {
    const grants = await listGrants();
    return { grants: grants.filter((grant) => !grant.stale) };
  }

  root.PeergosClient = Object.freeze({
    init,
    listGrants,
    requestGrant,
    requestUploadGrant,
    listFolder,
    listUploadFolder,
    readFile,
    readFilePrefix,
    fileUrl,
    chosenFileUrl,
    probeFile,
    getDataBudget,
    getApiResponseBudget,
    getMetadataFileBudget,
    uploadFileUrl: uploadGrantUrl,
    readData,
    writeData,
    PeergosApiError,
  });
})(window);
