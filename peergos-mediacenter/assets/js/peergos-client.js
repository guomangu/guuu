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
      throw new PeergosApiError("Peergos returned HTTP " + response.status + " for this request.", response.status, url);
    }
    return response;
  }

  async function jsonResponse(response, endpoint) {
    try {
      return await response.json();
    } catch (error) {
      throw new PeergosApiError("Peergos returned an invalid JSON response.", response.status, endpoint);
    }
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

  function assertPrivateJsonDepth(text, maxDepth, status, endpoint) {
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
          throw new PeergosApiError("Peergos returned private app data nested beyond the supported safety limit.", status, endpoint, "INVALID_PRIVATE_DATA");
        }
      } else if (character === 0x7d || character === 0x5d) depth -= 1;
    }
  }

  async function boundedPrivateJsonResponse(response, name, endpoint) {
    const limit = getDataBudget(name);
    const declaredLength = contentLength(response);
    if (declaredLength !== null && declaredLength > limit) {
      cancelResponseBody(response);
      throw privateDataTooLarge(name, limit, response.status, endpoint);
    }
    if (!response.body || typeof response.body.getReader !== "function" || typeof root.TextDecoder !== "function") {
      cancelResponseBody(response);
      throw new PeergosApiError("Peergos returned private app data without a readable byte stream.", response.status, endpoint, "PRIVATE_DATA_STREAM_UNAVAILABLE");
    }

    let reader;
    try {
      reader = response.body.getReader();
    } catch (error) {
      cancelResponseBody(response);
      throw new PeergosApiError("Peergos returned private app data without a readable byte stream.", response.status, endpoint, "PRIVATE_DATA_STREAM_UNAVAILABLE");
    }

    const decoder = new root.TextDecoder("utf-8", { fatal: true });
    let chunks = [];
    let byteCount = 0;
    let chunkCount = 0;
    let streamComplete = false;
    let text;
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) {
          streamComplete = true;
          break;
        }
        chunkCount += 1;
        if (chunkCount > MAX_PRIVATE_STREAM_CHUNKS) {
          try { await reader.cancel(); } catch (error) { /* best effort */ }
          throw new PeergosApiError("Peergos returned private app data in too many tiny stream chunks.", response.status, endpoint, "PRIVATE_DATA_STREAM_TOO_FRAGMENTED");
        }
        const chunk = part.value;
        if (!chunk || !ArrayBuffer.isView(chunk) || typeof chunk.byteLength !== "number") {
          throw new PeergosApiError("Peergos returned an invalid private app data stream.", response.status, endpoint, "INVALID_PRIVATE_DATA");
        }
        if (chunk.byteLength > limit - byteCount) {
          try { await reader.cancel(); } catch (error) { /* best effort */ }
          throw privateDataTooLarge(name, limit, response.status, endpoint);
        }
        byteCount += chunk.byteLength;
        try {
          const decoded = decoder.decode(chunk, { stream: true });
          if (decoded) chunks.push(decoded);
        } catch (error) {
          throw new PeergosApiError("Peergos returned invalid UTF-8 for private app data.", response.status, endpoint, "INVALID_PRIVATE_DATA");
        }
      }
      let tail;
      try {
        tail = decoder.decode();
      } catch (error) {
        throw new PeergosApiError("Peergos returned incomplete UTF-8 for private app data.", response.status, endpoint, "INVALID_PRIVATE_DATA");
      }
      if (tail) chunks.push(tail);
      text = chunks.join("");
      chunks = null;
      assertPrivateJsonDepth(text, MAX_PRIVATE_JSON_DEPTH, response.status, endpoint);
      try {
        return JSON.parse(text);
      } catch (error) {
        throw new PeergosApiError("Peergos returned invalid JSON for private app data.", response.status, endpoint, "INVALID_PRIVATE_DATA");
      }
    } catch (error) {
      if (!streamComplete) {
        try { await reader.cancel(); } catch (cancelError) { /* best effort */ }
      }
      if (chunks) chunks.length = 0;
      if (error instanceof PeergosApiError) throw error;
      throw new PeergosApiError("Peergos private app data could not be read completely.", response.status, endpoint, "PRIVATE_DATA_READ_FAILED");
    } finally {
      try { reader.releaseLock(); } catch (error) { /* a failed stream may not release cleanly */ }
    }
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
    const body = await jsonResponse(response, endpoint);
    if (!Array.isArray(body)) throw new PeergosApiError("Peergos returned an invalid grants list.", response.status, endpoint);
    return body.map(grantRecord).filter(Boolean);
  }

  async function requestGrant(options) {
    if (!options || options.persist !== true) throw new TypeError("Media Center requires an explicit persistent folder grant");
    const endpoint = API_ROOT + "/folders?persist=true";
    const response = await expectOk(endpoint, { method: "GET", headers: { Accept: "application/json" } });
    const body = await jsonResponse(response, endpoint);
    if (!Array.isArray(body)) throw new PeergosApiError("Peergos returned an invalid folder grant response.", response.status, endpoint);
    // Closing the native picker is an ordinary cancellation, represented by an empty array.
    if (body.length === 0) return null;
    const grants = body.map(grantRecord).filter(Boolean);
    const persistent = grants.find((grant) => !grant.stale && grant.persist === true);
    if (!persistent) {
      throw new PeergosApiError("Peergos did not confirm a persistent folder grant.", response.status, endpoint);
    }
    return persistent;
  }

  async function requestUploadGrant() {
    const testBase = previewUploadBase();
    const endpointBase = testBase || API_ROOT;
    const endpoint = endpointBase + "/folders?write=true";
    const response = await expectOk(endpoint, { method: "GET", headers: { Accept: "application/json" } });
    const body = await jsonResponse(response, endpoint);
    if (!Array.isArray(body)) throw new PeergosApiError("Peergos returned an invalid folder grant response.", response.status, endpoint);
    if (body.length === 0) return null;
    const grants = body.map(grantRecord).filter(Boolean);
    const writable = grants.find((grant) => grant.write === true && grant.stale === false);
    if (!writable) {
      throw new PeergosApiError("Le dossier choisi n’a pas accordé l’écriture. Aucun fichier ne sera téléversé.", response.status, endpoint);
    }
    return Object.freeze(Object.assign({}, writable, { uploadTestMode: Boolean(testBase) }));
  }

  async function listFolder(grantId, relativePath) {
    const endpoint = grantUrl(grantId, relativePath || "");
    const response = await expectOk(endpoint, { method: "GET", headers: { Accept: "application/json" } });
    const body = await jsonResponse(response, endpoint);
    if (!body || typeof body !== "object" || Array.isArray(body) || !Array.isArray(body.files) || !Array.isArray(body.subFolders)) {
      throw new PeergosApiError("Peergos returned an invalid folder listing.", response.status, endpoint);
    }
    const validNames = (names) => names.map((name) => {
      if (typeof name !== "string") throw new PeergosApiError("Peergos returned an invalid folder entry.", response.status, endpoint);
      const segments = safeSegments(name, "folder entry");
      if (segments.length !== 1) throw new PeergosApiError("Peergos returned a non-relative folder entry.", response.status, endpoint);
      return segments[0];
    });
    return { files: validNames(body.files), subFolders: validNames(body.subFolders) };
  }

  async function listUploadFolder(grant, relativePath) {
    const endpoint = uploadGrantUrl(grant, relativePath || "");
    const response = await expectOk(endpoint, { method: "GET", headers: { Accept: "application/json" } });
    const body = await jsonResponse(response, endpoint);
    if (!body || typeof body !== "object" || Array.isArray(body) || !Array.isArray(body.files) || !Array.isArray(body.subFolders)) {
      throw new PeergosApiError("Peergos returned an invalid folder listing.", response.status, endpoint);
    }
    const validNames = (names) => names.map((name) => {
      if (typeof name !== "string") throw new PeergosApiError("Peergos returned an invalid folder entry.", response.status, endpoint);
      const segments = safeSegments(name, "folder entry");
      if (segments.length !== 1) throw new PeergosApiError("Peergos returned a non-relative folder entry.", response.status, endpoint);
      return segments[0];
    });
    return { files: validNames(body.files), subFolders: validNames(body.subFolders) };
  }

  async function readFile(grantId, relativePath) {
    const endpoint = grantUrl(grantId, relativePath);
    const response = await expectOk(endpoint, { method: "GET" });
    return response.text();
  }

  function fileUrl(grantId, relativePath) {
    return grantUrl(grantId, relativePath);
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
    if (name === "catalog.json" && !Array.isArray(value.items)) throw new TypeError("Catalogue data must contain an items array");
    if (name === "watch-progress.json" && (!value.items || typeof value.items !== "object" || Array.isArray(value.items))) {
      throw new TypeError("Playback progress must contain an items object");
    }
    if (name === "catalog.json" && value.items.length > 10000) {
      throw new PeergosApiError("The saved media catalogue contains more entries than the scanner supports.", 0, endpoint, "INVALID_PRIVATE_DATA");
    }
    if (name === "watch-progress.json") {
      let progressCount = 0;
      for (const key in value.items) {
        if (Object.prototype.hasOwnProperty.call(value.items, key)) progressCount += 1;
        if (progressCount > 10000) {
          throw new PeergosApiError("The saved playback history contains more entries than the Media Center supports.", 0, endpoint, "INVALID_PRIVATE_DATA");
        }
      }
    }
    let serialized;
    try {
      // JSON.stringify may allocate the serialized string before the byte check;
      // the check avoids a second full-size UTF-8 buffer and prevents any PUT over budget.
      serialized = JSON.stringify(value);
    } catch (error) {
      throw new TypeError("Private app data could not be serialized as JSON");
    }
    if (typeof serialized !== "string") throw new TypeError("Private app data could not be serialized as JSON");
    const limit = getDataBudget(name);
    if (utf8ByteLength(serialized, limit) > limit) {
      throw privateDataTooLarge(name, limit, 0, endpoint);
    }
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
    fileUrl,
    getDataBudget,
    uploadFileUrl: uploadGrantUrl,
    readData,
    writeData,
    PeergosApiError,
  });
})(window);
