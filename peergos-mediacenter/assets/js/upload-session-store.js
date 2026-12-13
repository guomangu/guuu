(function (root) {
  "use strict";

  const VERSION = 1;
  const STORAGE_FORMAT_VERSION = 2;
  const MAX_ENTRIES = 1000;
  const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
  const STORAGE_KEY = "guuu.media-upload-session.v1";
  const CURRENT_KEY = STORAGE_KEY + "::current";
  const INDEX_KEY_PREFIX = STORAGE_KEY + "::index:";
  const ITEM_KEY_PREFIX = STORAGE_KEY + "::item:";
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

  // Corrupt data remains fail-closed until the user explicitly discards it.
  let corruptStateSeen = false;
  let generationChangedSeen = false;
  let activeState = null;

  function isPlainObject(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    if (prototype === null || prototype === Object.prototype) return true;
    return Object.prototype.toString.call(value) === "[object Object]"
      && prototype
      && Object.getPrototypeOf(prototype) === null
      && prototype.constructor
      && prototype.constructor.name === "Object";
  }

  function hasOnlyKeys(value, allowed) {
    return Object.keys(value).every((key) => allowed.has(key));
  }

  function isFingerprint(value) {
    return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
  }

  function isSafeRelativePath(value) {
    if (typeof value !== "string" || !value || value.length > 4096 || CONTROL_CHARACTERS.test(value)) return false;
    if (value.startsWith("/") || value.startsWith("\\") || /^[a-z]:/i.test(value) || value.includes("\\")) return false;
    if (/%(?:2f|5c)/i.test(value) || value.normalize("NFC") !== value) return false;
    return value.split("/").every((segment) => (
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
      if (start !== input.offset && end !== input.offset) return null;
      lastAttempt = { start, end };
    }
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
    if (input.destinationFingerprint !== null && !isFingerprint(input.destinationFingerprint)) return null;
    if (!Array.isArray(input.items) || input.items.length > MAX_ENTRIES) return null;

    const seen = new Set();
    const items = [];
    for (const rawItem of input.items) {
      const item = normalizeItem(rawItem);
      if (!item || seen.has(item.relativePath)) return null;
      if (
        item.status !== "done"
        && (item.offset > 0 || item.lastAttempt !== null)
        && !isFingerprint(input.destinationFingerprint)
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

  function encodeJson(value) {
    try {
      return JSON.stringify(value);
    } catch (error) {
      return null;
    }
  }

  function storageEntryBytes(key, value) {
    return (key.length + value.length) * 2;
  }

  function copyManifest(manifest) {
    return {
      version: VERSION,
      updatedAt: manifest.updatedAt,
      destinationFingerprint: manifest.destinationFingerprint,
      items: manifest.items.map((item) => ({
        ...item,
        lastAttempt: item.lastAttempt ? { ...item.lastAttempt } : null,
      })),
    };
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

  function itemStorageKey(generation, index) {
    return ITEM_KEY_PREFIX + generation + ":" + index;
  }

  function indexStorageKey(generation) {
    return INDEX_KEY_PREFIX + generation;
  }

  function makeGeneration() {
    // This is an opaque collision-avoidance token, not a credential.
    return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 14);
  }

  function normalizeIndex(input) {
    if (!isPlainObject(input)) return null;
    const allowedKeys = new Set([
      "formatVersion",
      "version",
      "generation",
      "updatedAt",
      "destinationFingerprint",
      "items",
    ]);
    if (!hasOnlyKeys(input, allowedKeys)) return null;
    if (input.formatVersion !== STORAGE_FORMAT_VERSION || input.version !== VERSION) return null;
    if (typeof input.generation !== "string" || !/^[a-z0-9-]{8,64}$/.test(input.generation)) return null;
    if (!Number.isSafeInteger(input.updatedAt) || input.updatedAt < 0) return null;
    if (input.destinationFingerprint !== null && !isFingerprint(input.destinationFingerprint)) return null;
    if (!Array.isArray(input.items) || input.items.length > MAX_ENTRIES) return null;

    const seen = new Set();
    const items = [];
    for (const inputItem of input.items) {
      if (!isPlainObject(inputItem) || !hasOnlyKeys(inputItem, new Set(["relativePath", "size", "lastModified", "mimeType"]))) return null;
      if (!isSafeRelativePath(inputItem.relativePath)) return null;
      if (!Number.isSafeInteger(inputItem.size) || inputItem.size < 0) return null;
      if (inputItem.lastModified !== null && (!Number.isSafeInteger(inputItem.lastModified) || inputItem.lastModified < 0)) return null;
      if (typeof inputItem.mimeType !== "string" || inputItem.mimeType.length > 128 || CONTROL_CHARACTERS.test(inputItem.mimeType)) return null;
      if (seen.has(inputItem.relativePath)) return null;
      seen.add(inputItem.relativePath);
      items.push({
        relativePath: inputItem.relativePath,
        size: inputItem.size,
        lastModified: inputItem.lastModified,
        mimeType: inputItem.mimeType,
      });
    }
    return {
      formatVersion: STORAGE_FORMAT_VERSION,
      version: VERSION,
      generation: input.generation,
      updatedAt: input.updatedAt,
      destinationFingerprint: input.destinationFingerprint,
      items,
    };
  }

  function normalizeCurrentPointer(input) {
    if (!isPlainObject(input) || !hasOnlyKeys(input, new Set(["formatVersion", "version", "generation"]))) return null;
    if (input.formatVersion !== STORAGE_FORMAT_VERSION || input.version !== VERSION) return null;
    if (typeof input.generation !== "string" || !/^[a-z0-9-]{8,64}$/.test(input.generation)) return null;
    return { formatVersion: STORAGE_FORMAT_VERSION, version: VERSION, generation: input.generation };
  }

  function parseProgress(raw, metadata) {
    if (typeof raw !== "string" || raw.length * 2 > MAX_MANIFEST_BYTES) return null;
    let input;
    try {
      input = JSON.parse(raw);
    } catch (error) {
      return null;
    }
    if (!isPlainObject(input) || !hasOnlyKeys(input, new Set(["status", "offset", "lastAttempt", "updatedAt"]))) return null;
    if (!Number.isSafeInteger(input.updatedAt) || input.updatedAt < 0) return null;
    const item = normalizeItem({
      ...metadata,
      status: input.status,
      offset: input.offset,
      lastAttempt: input.lastAttempt,
    });
    return item ? { item, updatedAt: input.updatedAt } : null;
  }

  function makeIndex(manifest, generation) {
    return {
      formatVersion: STORAGE_FORMAT_VERSION,
      version: VERSION,
      generation,
      updatedAt: manifest.updatedAt,
      destinationFingerprint: manifest.destinationFingerprint,
      items: manifest.items.map((item) => ({
        relativePath: item.relativePath,
        size: item.size,
        lastModified: item.lastModified,
        mimeType: item.mimeType,
      })),
    };
  }

  function makeProgress(item, updatedAt) {
    return {
      status: item.status,
      offset: item.offset,
      lastAttempt: item.lastAttempt,
      updatedAt,
    };
  }

  function encodeNewGeneration(manifest, storage) {
    let generation = "";
    let progress = [];
    let index = null;
    let indexRaw = "";
    let pointerRaw = "";
    for (let attempt = 0; attempt < 4; attempt += 1) {
      generation = makeGeneration();
      let collision = false;
      try {
        if (storage.getItem(indexStorageKey(generation)) !== null) collision = true;
      } catch (error) {
        return { ok: false, reason: "storage-read-failed" };
      }
      progress = [];
      if (collision) continue;
      for (let itemIndex = 0; itemIndex < manifest.items.length; itemIndex += 1) {
        const key = itemStorageKey(generation, itemIndex);
        let existing;
        try {
          existing = storage.getItem(key);
        } catch (error) {
          return { ok: false, reason: "storage-read-failed" };
        }
        if (existing !== null) {
          collision = true;
          break;
        }
        const raw = encodeJson(makeProgress(manifest.items[itemIndex], manifest.updatedAt));
        if (raw === null) return { ok: false, reason: "serialization-failed" };
        progress.push({ key, raw });
      }
      if (collision) continue;
      index = makeIndex(manifest, generation);
      indexRaw = encodeJson(index);
      if (indexRaw === null) return { ok: false, reason: "serialization-failed" };
      pointerRaw = encodeJson({ formatVersion: STORAGE_FORMAT_VERSION, version: VERSION, generation });
      if (pointerRaw === null) return { ok: false, reason: "serialization-failed" };
      break;
    }
    if (!index || progress.length !== manifest.items.length) return { ok: false, reason: "generation-unavailable" };

    let bytes = storageEntryBytes(CURRENT_KEY, pointerRaw) + storageEntryBytes(indexStorageKey(generation), indexRaw);
    for (const entry of progress) bytes += storageEntryBytes(entry.key, entry.raw);
    if (bytes > MAX_MANIFEST_BYTES) return { ok: false, reason: "manifest-too-large", bytes };
    return { ok: true, generation, index, indexRaw, pointerRaw, progress, bytes };
  }

  function cleanupGenerationKeys(storage, generationToKeep) {
    try {
      if (typeof storage.key !== "function" || !Number.isSafeInteger(storage.length)) return false;
      const keys = [];
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (typeof key === "string" && (key.startsWith(ITEM_KEY_PREFIX) || key.startsWith(INDEX_KEY_PREFIX))) keys.push(key);
      }
      let success = true;
      for (const key of keys) {
        if (generationToKeep && (
          key.startsWith(ITEM_KEY_PREFIX + generationToKeep + ":")
          || key === indexStorageKey(generationToKeep)
        )) continue;
        try {
          storage.removeItem(key);
        } catch (error) {
          success = false;
        }
      }
      if (generationToKeep) {
        try { storage.removeItem(STORAGE_KEY); } catch (error) { success = false; }
      }
      return success;
    } catch (error) {
      return false;
    }
  }

  function isLegacyManifest(input) {
    return isPlainObject(input)
      && input.formatVersion === undefined
      && input.version === VERSION
      && Array.isArray(input.items);
  }

  function measureUnreferencedBytes(storage, referencedKeys) {
    try {
      if (typeof storage.key !== "function" || !Number.isSafeInteger(storage.length)) return null;
      let bytes = 0;
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (typeof key !== "string") continue;
        const managed = key === STORAGE_KEY
          || key === CURRENT_KEY
          || key.startsWith(ITEM_KEY_PREFIX)
          || key.startsWith(INDEX_KEY_PREFIX);
        if (!managed || referencedKeys.has(key)) continue;
        const value = storage.getItem(key);
        if (typeof value !== "string") return null;
        bytes += storageEntryBytes(key, value);
      }
      return bytes;
    } catch (error) {
      return null;
    }
  }

  function readIndexedManifest(storage, indexKey, indexRaw, parsedIndex, currentRaw) {
    const index = normalizeIndex(parsedIndex);
    if (!index) return null;
    const progressRaws = [];
    const items = [];
    let updatedAt = index.updatedAt;
    let bytes = storageEntryBytes(indexKey, indexRaw);
    const referencedKeys = new Set([indexKey]);
    if (currentRaw !== null) {
      bytes += storageEntryBytes(CURRENT_KEY, currentRaw);
      referencedKeys.add(CURRENT_KEY);
    }
    for (let itemIndex = 0; itemIndex < index.items.length; itemIndex += 1) {
      const key = itemStorageKey(index.generation, itemIndex);
      referencedKeys.add(key);
      let raw;
      try {
        raw = storage.getItem(key);
      } catch (error) {
        return null;
      }
      if (raw === null) return null;
      const progress = parseProgress(raw, index.items[itemIndex]);
      if (!progress) return null;
      updatedAt = Math.max(updatedAt, progress.updatedAt);
      bytes += storageEntryBytes(key, raw);
      progressRaws.push(raw);
      items.push(progress.item);
    }
    if (bytes > MAX_MANIFEST_BYTES) return null;
    const unreferencedBytes = measureUnreferencedBytes(storage, referencedKeys);
    if (unreferencedBytes === null) return null;
    bytes += unreferencedBytes;
    const manifest = normalizeManifest({
      version: VERSION,
      updatedAt,
      destinationFingerprint: index.destinationFingerprint,
      items,
    });
    if (!manifest) return null;
    return { index, manifest, progressRaws, bytes };
  }

  function load() {
    if (corruptStateSeen) return { status: "corrupt", reason: "corrupt-state-requires-discard" };
    const storage = getStorage();
    if (!storage) return { status: "unavailable", reason: "storage-unavailable" };
    let currentRaw;
    try {
      currentRaw = storage.getItem(CURRENT_KEY);
    } catch (error) {
      return { status: "unavailable", reason: "storage-read-failed" };
    }
    if (currentRaw !== null) {
      if (typeof currentRaw !== "string" || currentRaw.length * 2 > MAX_MANIFEST_BYTES) {
        corruptStateSeen = true;
        return { status: "corrupt", reason: "current-pointer-too-large" };
      }
      let pointerInput;
      try { pointerInput = JSON.parse(currentRaw); } catch (error) {
        corruptStateSeen = true;
        return { status: "corrupt", reason: "invalid-current-pointer" };
      }
      const pointer = normalizeCurrentPointer(pointerInput);
      if (!pointer) {
        corruptStateSeen = true;
        return { status: "corrupt", reason: "invalid-current-pointer" };
      }
      const indexKey = indexStorageKey(pointer.generation);
      let indexRaw;
      try { indexRaw = storage.getItem(indexKey); } catch (error) {
        return { status: "unavailable", reason: "storage-read-failed" };
      }
      if (typeof indexRaw !== "string" || indexRaw.length * 2 > MAX_MANIFEST_BYTES) {
        corruptStateSeen = true;
        return { status: "corrupt", reason: "missing-or-oversized-generation-index" };
      }
      let parsedIndex;
      try { parsedIndex = JSON.parse(indexRaw); } catch (error) {
        corruptStateSeen = true;
        return { status: "corrupt", reason: "invalid-generation-index" };
      }
      if (!isPlainObject(parsedIndex) || parsedIndex.generation !== pointer.generation) {
        corruptStateSeen = true;
        return { status: "corrupt", reason: "generation-index-mismatch" };
      }
      const loaded = readIndexedManifest(storage, indexKey, indexRaw, parsedIndex, currentRaw);
      if (!loaded) {
        corruptStateSeen = true;
        return { status: "corrupt", reason: "invalid-index-or-item-progress" };
      }
      activeState = {
        kind: "indexed",
        currentRaw,
        indexKey,
        indexRaw,
        index: loaded.index,
        itemIndexes: new Map(loaded.index.items.map((item, index) => [item.relativePath, index])),
        manifest: loaded.manifest,
        progressRaws: loaded.progressRaws,
        bytes: loaded.bytes,
      };
      return { status: "ready", manifest: copyManifest(loaded.manifest) };
    }

    let legacyRaw;
    try { legacyRaw = storage.getItem(STORAGE_KEY); } catch (error) {
      return { status: "unavailable", reason: "storage-read-failed" };
    }
    if (legacyRaw === null) {
      activeState = { kind: "empty", indexRaw: null, currentRaw: null };
      return { status: "empty" };
    }
    if (typeof legacyRaw !== "string" || legacyRaw.length * 2 > MAX_MANIFEST_BYTES) {
      corruptStateSeen = true;
      return { status: "corrupt", reason: "manifest-too-large" };
    }

    let parsedLegacy;
    try { parsedLegacy = JSON.parse(legacyRaw); } catch (error) {
      corruptStateSeen = true;
      return { status: "corrupt", reason: "invalid-json" };
    }
    if (isLegacyManifest(parsedLegacy)) {
      const manifest = normalizeManifest(parsedLegacy);
      if (!manifest) {
        corruptStateSeen = true;
        return { status: "corrupt", reason: "invalid-legacy-manifest" };
      }
      activeState = { kind: "legacy", indexRaw: legacyRaw, currentRaw: null, manifest };
      return { status: "ready", manifest: copyManifest(manifest) };
    }
    corruptStateSeen = true;
    return { status: "corrupt", reason: "invalid-legacy-manifest" };
  }

  function ensureCurrentState(storage, verifyIndex = true) {
    if (corruptStateSeen) return { status: "corrupt", reason: "corrupt-state-requires-discard" };
    if (!verifyIndex && activeState && activeState.kind !== "indexed") {
      return { status: activeState.kind === "empty" ? "empty" : "ready", state: activeState };
    }
    let currentRaw;
    try {
      currentRaw = storage.getItem(CURRENT_KEY);
    } catch (error) {
      return { status: "unavailable", reason: "storage-read-failed" };
    }
    if (!verifyIndex && activeState && activeState.kind === "indexed") {
      if (currentRaw === activeState.currentRaw) return { status: "ready", state: activeState };
      generationChangedSeen = true;
      activeState = null;
      const refreshed = load();
      if (refreshed.status === "corrupt" || refreshed.status === "unavailable") return refreshed;
      return { status: "changed", reason: "session-generation-changed" };
    }

    if (currentRaw !== null) {
      if (activeState && activeState.kind === "indexed" && activeState.currentRaw === currentRaw) {
        return { status: "ready", state: activeState };
      }
      const result = load();
      return result.status === "ready" ? { status: "ready", state: activeState } : result;
    }

    let legacyRaw;
    try { legacyRaw = storage.getItem(STORAGE_KEY); } catch (error) {
      return { status: "unavailable", reason: "storage-read-failed" };
    }
    if (legacyRaw === null) {
      activeState = { kind: "empty", indexRaw: null, currentRaw: null };
      return { status: "empty" };
    }
    if (activeState && activeState.currentRaw === null && activeState.indexRaw === legacyRaw) {
      return { status: "ready", state: activeState };
    }
    const result = load();
    return result.status === "ready" ? { status: "ready", state: activeState } : result;
  }

  function save(manifestInput) {
    if (corruptStateSeen) return { ok: false, reason: "corrupt-state-requires-discard" };
    const manifest = normalizeManifest(manifestInput);
    if (!manifest) return { ok: false, reason: "invalid-manifest" };
    const storage = getStorage();
    if (!storage) return { ok: false, reason: "storage-unavailable" };
    const current = ensureCurrentState(storage);
    if (current.status === "corrupt") return { ok: false, reason: current.reason };
    if (current.status === "unavailable") return { ok: false, reason: current.reason };

    const encoded = encodeNewGeneration(manifest, storage);
    if (!encoded.ok) return encoded;
    const createdKeys = [];
    try {
      for (const entry of encoded.progress) {
        storage.setItem(entry.key, entry.raw);
        createdKeys.push(entry.key);
      }
      const newIndexKey = indexStorageKey(encoded.generation);
      storage.setItem(newIndexKey, encoded.indexRaw);
      createdKeys.push(newIndexKey);
    } catch (error) {
      let cleanupFailed = false;
      for (const key of createdKeys) {
        try { storage.removeItem(key); } catch (cleanupError) { cleanupFailed = true; }
      }
      if (cleanupFailed && activeState && activeState.kind === "indexed") {
        activeState.bytes = measureOwnedStorage(storage) ?? (MAX_MANIFEST_BYTES + 1);
      }
      return { ok: false, reason: "storage-write-failed", bytes: encoded.bytes };
    }

    // The small pointer is the commit point. Until it succeeds, readers
    // continue to use the previous generation's index and progress keys.
    try {
      storage.setItem(CURRENT_KEY, encoded.pointerRaw);
    } catch (error) {
      let cleanupFailed = false;
      for (const key of createdKeys) {
        try { storage.removeItem(key); } catch (cleanupError) { cleanupFailed = true; }
      }
      if (cleanupFailed && activeState && activeState.kind === "indexed") {
        activeState.bytes = measureOwnedStorage(storage) ?? (MAX_MANIFEST_BYTES + 1);
      }
      return { ok: false, reason: "storage-write-failed", bytes: encoded.bytes };
    }

    activeState = {
      kind: "indexed",
      currentRaw: encoded.pointerRaw,
      indexKey: indexStorageKey(encoded.generation),
      indexRaw: encoded.indexRaw,
      index: encoded.index,
      itemIndexes: new Map(encoded.index.items.map((item, index) => [item.relativePath, index])),
      manifest,
      progressRaws: encoded.progress.map((entry) => entry.raw),
      bytes: encoded.bytes,
    };
    generationChangedSeen = false;
    const cleanupOk = cleanupGenerationKeys(storage, encoded.generation);
    if (!cleanupOk) activeState.bytes = measureOwnedStorage(storage) ?? (MAX_MANIFEST_BYTES + 1);
    return { ok: true, bytes: encoded.bytes, cleanupFailed: !cleanupOk };
  }

  function measureOwnedStorage(storage) {
    try {
      if (typeof storage.key !== "function" || !Number.isSafeInteger(storage.length)) return null;
      let bytes = 0;
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (
          key !== STORAGE_KEY
          && key !== CURRENT_KEY
          && (typeof key !== "string" || (!key.startsWith(ITEM_KEY_PREFIX) && !key.startsWith(INDEX_KEY_PREFIX)))
        ) continue;
        const value = storage.getItem(key);
        if (typeof value !== "string") return null;
        bytes += storageEntryBytes(key, value);
      }
      return bytes;
    } catch (error) {
      return null;
    }
  }

  function saveItem(manifestInput) {
    if (corruptStateSeen) return { ok: false, reason: "corrupt-state-requires-discard" };
    if (generationChangedSeen) return { ok: false, reason: "session-generation-changed" };
    const manifest = normalizeManifest(manifestInput);
    if (!manifest || manifest.items.length !== 1) return { ok: false, reason: "invalid-item-checkpoint" };
    const storage = getStorage();
    if (!storage) return { ok: false, reason: "storage-unavailable" };
    // The full index is loaded/validated at bootstrap and after every full
    // save. Do not fetch or serialize that queue-sized index on each 1 MiB
    // upload checkpoint; stale writes target only the old generation key.
    const current = ensureCurrentState(storage, false);
    if (current.status !== "ready") return { ok: false, reason: current.reason || "session-not-initialized" };
    const state = current.state;
    if (state.kind === "legacy") return { ok: false, reason: "legacy-state-requires-full-save" };
    if (state.kind !== "indexed") return { ok: false, reason: "session-not-initialized" };
    if (manifest.destinationFingerprint !== state.index.destinationFingerprint) {
      return { ok: false, reason: "destination-identity-changed" };
    }

    const item = manifest.items[0];
    const index = state.itemIndexes.get(item.relativePath);
    if (!Number.isSafeInteger(index)) return { ok: false, reason: "item-not-in-session-index" };
    const metadata = state.index.items[index];
    if (
      metadata.size !== item.size
      || metadata.lastModified !== item.lastModified
      || metadata.mimeType !== item.mimeType
    ) return { ok: false, reason: "item-source-metadata-changed" };

    const key = itemStorageKey(state.index.generation, index);
    let previousRaw;
    try {
      previousRaw = storage.getItem(key);
    } catch (error) {
      return { ok: false, reason: "storage-read-failed" };
    }
    if (previousRaw === null) {
      corruptStateSeen = true;
      return { ok: false, reason: "missing-item-progress" };
    }
    if (previousRaw !== state.progressRaws[index]) {
      // Another actor changed this generation since it was loaded. Rebuild
      // the in-memory index on the next operation rather than overwriting a
      // value whose byte-budget/accounting snapshot is stale.
      activeState = null;
      return { ok: false, reason: "item-progress-changed-reload-required" };
    }
    if (!parseProgress(previousRaw, metadata)) {
      corruptStateSeen = true;
      return { ok: false, reason: "corrupt-item-progress" };
    }
    const progressRaw = encodeJson(makeProgress(item, manifest.updatedAt));
    if (progressRaw === null) return { ok: false, reason: "serialization-failed" };
    const projectedBytes = state.bytes - storageEntryBytes(key, previousRaw) + storageEntryBytes(key, progressRaw);
    if (projectedBytes > MAX_MANIFEST_BYTES) return { ok: false, reason: "manifest-too-large", bytes: projectedBytes };

    try {
      storage.setItem(key, progressRaw);
    } catch (error) {
      return { ok: false, reason: "storage-write-failed", bytes: projectedBytes };
    }
    state.progressRaws[index] = progressRaw;
    state.manifest.items[index] = item;
    state.manifest.updatedAt = Math.max(state.manifest.updatedAt, manifest.updatedAt);
    state.bytes = projectedBytes;
    return { ok: true, bytes: projectedBytes };
  }

  function clear() {
    const storage = getStorage();
    if (!storage || typeof storage.removeItem !== "function") return { ok: false, reason: "storage-unavailable" };
    try {
      storage.removeItem(CURRENT_KEY);
      storage.removeItem(STORAGE_KEY);
    } catch (error) {
      corruptStateSeen = true;
      return { ok: false, reason: "storage-clear-failed" };
    }
    if (!cleanupGenerationKeys(storage, null)) {
      corruptStateSeen = true;
      activeState = null;
      return { ok: false, reason: "storage-clear-failed" };
    }
    corruptStateSeen = false;
    generationChangedSeen = false;
    activeState = null;
    return { ok: true };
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
    saveItem,
    clear,
    fingerprintGrantId,
  });
})(window);
