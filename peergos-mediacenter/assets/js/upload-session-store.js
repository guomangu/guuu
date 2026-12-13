(function (root) {
  "use strict";

  const VERSION = 1;
  const MAX_ENTRIES = 1000;
  const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
  const STORAGE_KEY = "guuu.media-upload-session.v1";
  const ALLOWED_STATUSES = new Set([
    "queued",
    "paused",
    "needs-review",
    "done",
    "duplicate",
    "rejected",
  ]);
  const ACTIVE_STATUSES = new Set(["checking", "uploading", "running"]);
  const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

  // A corrupt saved value is deliberately sticky until the user explicitly
  // discards it. Queue changes must not silently overwrite evidence of a bad
  // or interrupted manifest.
  let corruptStateSeen = false;

  function isPlainObject(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    if (prototype === null || prototype === Object.prototype) return true;
    // Test harnesses and embedded frames may pass ordinary objects across
    // realms, where each realm has a different Object.prototype identity.
    return Object.prototype.toString.call(value) === "[object Object]"
      && prototype
      && Object.getPrototypeOf(prototype) === null
      && prototype.constructor
      && prototype.constructor.name === "Object";
  }

  function hasOnlyKeys(value, allowed) {
    return Object.keys(value).every((key) => allowed.has(key));
  }

  function isSafeRelativePath(value) {
    if (typeof value !== "string" || !value || value.length > 4096 || CONTROL_CHARACTERS.test(value)) return false;
    if (value.startsWith("/") || value.startsWith("\\") || /^[a-z]:/i.test(value) || value.includes("\\")) return false;
    if (/%(?:2f|5c)/i.test(value) || value.normalize("NFC") !== value) return false;
    const segments = value.split("/");
    return segments.every((segment) => (
      segment
      && segment !== "."
      && segment !== ".."
      && !segment.startsWith(".")
      && segment.length <= 255
    ));
  }

  function normalizeItem(input) {
    if (!isPlainObject(input)) return null;
    const allowedKeys = new Set([
      "relativePath",
      "size",
      "lastModified",
      "mimeType",
      "status",
      "offset",
      "lastAttempt",
    ]);
    if (!hasOnlyKeys(input, allowedKeys)) return null;
    if (!isSafeRelativePath(input.relativePath)) return null;
    if (!Number.isSafeInteger(input.size) || input.size < 0) return null;
    if (input.lastModified !== null && (!Number.isSafeInteger(input.lastModified) || input.lastModified < 0)) return null;
    if (typeof input.mimeType !== "string" || input.mimeType.length > 128 || CONTROL_CHARACTERS.test(input.mimeType)) return null;
    if (typeof input.status !== "string") return null;
    const status = ACTIVE_STATUSES.has(input.status) ? "needs-review" : input.status;
    if (!ALLOWED_STATUSES.has(status)) return null;
    if (!Number.isSafeInteger(input.offset) || input.offset < 0 || input.offset > input.size) return null;

    let lastAttempt = null;
    if (input.lastAttempt !== null) {
      if (!isPlainObject(input.lastAttempt) || !hasOnlyKeys(input.lastAttempt, new Set(["start", "end"]))) return null;
      const { start, end } = input.lastAttempt;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end > input.size) return null;
      // The persisted checkpoint may be just before the response (offset is
      // start) or after the last confirmed block (offset is end). Either way,
      // the remote range must be checked before an append after reload.
      if (start !== input.offset && end !== input.offset) return null;
      lastAttempt = { start, end };
    }
    // A terminal completed row is never resumed, but its final checkpoint
    // must still describe the range that produced the completion. For an
    // unfinished row, the queue can derive a bounded tail range from offset
    // and verify it against the newly selected source before any append.
    if (input.offset > 0 && status === "done" && !lastAttempt) return null;
    if (status === "done" && input.offset !== input.size) return null;

    return {
      relativePath: input.relativePath,
      size: input.size,
      lastModified: input.lastModified,
      mimeType: input.mimeType,
      status,
      offset: input.offset,
      lastAttempt,
    };
  }

  function normalizeManifest(input) {
    if (!isPlainObject(input)) return null;
    const allowedKeys = new Set(["version", "updatedAt", "destinationFingerprint", "items"]);
    if (!hasOnlyKeys(input, allowedKeys) || input.version !== VERSION) return null;
    if (!Number.isSafeInteger(input.updatedAt) || input.updatedAt < 0) return null;
    if (input.destinationFingerprint !== null && (
      typeof input.destinationFingerprint !== "string"
      || !/^[a-f0-9]{64}$/.test(input.destinationFingerprint)
    )) return null;
    if (!Array.isArray(input.items) || input.items.length > MAX_ENTRIES) return null;

    const seen = new Set();
    const items = [];
    for (const rawItem of input.items) {
      const item = normalizeItem(rawItem);
      if (!item || seen.has(item.relativePath)) return null;
      if (
        item.status !== "done"
        && (item.offset > 0 || item.lastAttempt !== null)
        && (typeof input.destinationFingerprint !== "string" || !/^[a-f0-9]{64}$/.test(input.destinationFingerprint))
      ) return null;
      seen.add(item.relativePath);
      items.push(item);
    }
    return {
      version: VERSION,
      updatedAt: input.updatedAt,
      destinationFingerprint: input.destinationFingerprint,
      items,
    };
  }

  function encodeManifest(manifest) {
    const normalized = normalizeManifest(manifest);
    if (!normalized) return { ok: false, reason: "invalid-manifest" };
    let serialized;
    try {
      serialized = JSON.stringify(normalized);
    } catch (error) {
      return { ok: false, reason: "serialization-failed" };
    }
    // UTF-16 code units provide a conservative bound before the browser's
    // synchronous sessionStorage quota is consulted.
    const bytes = serialized.length * 2;
    if (bytes > MAX_MANIFEST_BYTES) return { ok: false, reason: "manifest-too-large", bytes };
    return { ok: true, serialized, bytes };
  }

  function getStorage() {
    try {
      const storage = root.sessionStorage;
      if (!storage || typeof storage.getItem !== "function" || typeof storage.setItem !== "function") return null;
      return storage;
    } catch (error) {
      return null;
    }
  }

  function load() {
    const storage = getStorage();
    if (!storage) return { status: "unavailable", reason: "storage-unavailable" };
    let raw;
    try {
      raw = storage.getItem(STORAGE_KEY);
    } catch (error) {
      return { status: "unavailable", reason: "storage-read-failed" };
    }
    if (raw === null) return { status: "empty" };
    if (typeof raw !== "string" || raw.length * 2 > MAX_MANIFEST_BYTES) {
      corruptStateSeen = true;
      return { status: "corrupt", reason: "manifest-too-large" };
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      corruptStateSeen = true;
      return { status: "corrupt", reason: "invalid-json" };
    }
    const manifest = normalizeManifest(parsed);
    if (!manifest) {
      corruptStateSeen = true;
      return { status: "corrupt", reason: "invalid-manifest" };
    }
    return { status: "ready", manifest };
  }

  function save(manifest) {
    if (corruptStateSeen) return { ok: false, reason: "corrupt-state-requires-discard" };
    const encoded = encodeManifest(manifest);
    if (!encoded.ok) return encoded;
    const storage = getStorage();
    if (!storage) return { ok: false, reason: "storage-unavailable", bytes: encoded.bytes };
    try {
      storage.setItem(STORAGE_KEY, encoded.serialized);
      return { ok: true, bytes: encoded.bytes };
    } catch (error) {
      return { ok: false, reason: "storage-write-failed", bytes: encoded.bytes };
    }
  }

  function clear() {
    const storage = getStorage();
    if (!storage || typeof storage.removeItem !== "function") return { ok: false, reason: "storage-unavailable" };
    try {
      storage.removeItem(STORAGE_KEY);
      corruptStateSeen = false;
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: "storage-clear-failed" };
    }
  }

  async function fingerprintGrantId(grantId) {
    if (typeof grantId !== "string" || !grantId.trim() || CONTROL_CHARACTERS.test(grantId)) return null;
    try {
      const subtle = root.crypto && root.crypto.subtle;
      const Encoder = root.TextEncoder || (typeof TextEncoder === "function" ? TextEncoder : null);
      if (!subtle || typeof subtle.digest !== "function" || !Encoder) return null;
      const digest = await subtle.digest("SHA-256", new Encoder().encode(grantId));
      return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    } catch (error) {
      return null;
    }
  }

  root.MediaUploadSessionStore = Object.freeze({
    VERSION,
    MAX_ENTRIES,
    MAX_MANIFEST_BYTES,
    STORAGE_KEY,
    load,
    save,
    clear,
    fingerprintGrantId,
  });
})(window);
