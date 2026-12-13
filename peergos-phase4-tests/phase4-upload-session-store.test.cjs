const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const repoRoot = path.resolve(__dirname, '..');
const storePath = path.join(repoRoot, 'peergos-mediacenter/assets/js/upload-session-store.js');
const storageKey = 'guuu.media-upload-session.v1';
const currentKey = `${storageKey}::current`;
const indexKeyPrefix = `${storageKey}::index:`;

function makeStorage(initial = null, options = {}) {
  const values = new Map(initial === null ? [] : [[storageKey, initial]]);
  const calls = { get: 0, set: 0, remove: 0, reads: [], writes: [], removals: [] };
  return {
    calls,
    values,
    get raw() { return values.get(storageKey) ?? null; },
    set raw(value) {
      if (value === null) values.delete(storageKey);
      else values.set(storageKey, value);
    },
    get pointer() { return values.get(currentKey) ?? null; },
    get length() { return values.size; },
    key(index) { return [...values.keys()][index] ?? null; },
    getItem(key) {
      calls.get += 1;
      calls.reads.push(key);
      if (options.readThrows) throw new Error('synthetic read failure');
      return values.get(key) ?? null;
    },
    setItem(key, value) {
      calls.set += 1;
      if (options.writeThrows) throw new Error('synthetic quota failure');
      calls.writes.push(key);
      if (options.writeThrowsAt === calls.set) throw new Error('synthetic quota failure');
      values.set(key, value);
    },
    removeItem(key) {
      calls.remove += 1;
      if (options.removeThrows) throw new Error('synthetic clear failure');
      calls.removals.push(key);
      values.delete(key);
    },
  };
}

function loadStore(storage = makeStorage(), options = {}) {
  const window = { sessionStorage: storage };
  if (!options.noCrypto) {
    window.crypto = options.crypto || crypto.webcrypto;
    window.TextEncoder = TextEncoder;
  }
  vm.runInNewContext(fs.readFileSync(storePath, 'utf8'), { window, Promise, Set, Map, Number, String, Math, Array, Uint8Array, TextEncoder }, {
    filename: 'peergos-mediacenter/assets/js/upload-session-store.js',
  });
  return { window, store: window.MediaUploadSessionStore, storage };
}

function item(index, overrides = {}) {
  const id = String(index).padStart(4, '0');
  return {
    relativePath: `Season 01/Episode ${id}.mkv`,
    size: 128,
    lastModified: 1_700_000_000_000 + index,
    mimeType: 'video/x-matroska',
    status: 'queued',
    offset: 0,
    lastAttempt: null,
    ...overrides,
  };
}

function manifest(items = [item(0)], overrides = {}) {
  return {
    version: 1,
    updatedAt: 1_800_000_000_000,
    destinationFingerprint: 'a'.repeat(64),
    items,
    ...overrides,
  };
}

test('session store is versioned, bounded, and reads without network or mutation', () => {
  const storage = makeStorage();
  let networkCalls = 0;
  const { store } = loadStore(storage, { crypto: { subtle: crypto.webcrypto.subtle } });
  const originalFetch = global.fetch;
  global.fetch = () => { networkCalls += 1; throw new Error('network is forbidden'); };
  try {
    assert.equal(store.VERSION, 1);
    assert.equal(store.MAX_ENTRIES, 1000);
    assert.equal(store.MAX_MANIFEST_BYTES, 2 * 1024 * 1024);
    assert.equal(store.load().status, 'empty');
    assert.equal(storage.calls.set, 0, 'loading an empty store does not write');
    assert.equal(networkCalls, 0, 'bootstrap reads never make network requests');
  } finally {
    global.fetch = originalFetch;
  }
});

test('1000 synthetic entries round-trip and active work is restored as needs-review', () => {
  const { store, storage } = loadStore();
  const rows = Array.from({ length: 1000 }, (_unused, index) => item(index));
  rows[25] = item(25, { status: 'uploading', offset: 0, lastAttempt: { start: 0, end: 64 } });
  const saved = store.save(manifest(rows));
  assert.equal(saved.ok, true);
  assert.ok(saved.bytes < store.MAX_MANIFEST_BYTES);
  const loaded = store.load();
  assert.equal(loaded.status, 'ready');
  assert.equal(loaded.manifest.items.length, 1000);
  assert.equal(loaded.manifest.items[25].status, 'needs-review');
  assert.equal(storage.calls.set, 1002, 'one initial progress record per row plus generation index and pointer commit');
  assert.equal(storage.calls.writes.at(-1), currentKey, 'the current pointer is the final full-save commit write');
  assert.ok(storage.calls.writes.at(-2).startsWith(indexKeyPrefix), 'generation metadata is written before the pointer');
});

test('offset recovery metadata accepts only a matching bounded last range', () => {
  const { store } = loadStore();
  assert.equal(store.save(manifest([item(0, { offset: 64, lastAttempt: { start: 0, end: 64 } })])).ok, true);
  const invalid = store.save(manifest([item(1, { offset: 64, lastAttempt: { start: 0, end: 63 } })]));
  assert.equal(invalid.ok, false);
  assert.equal(invalid.reason, 'invalid-manifest');
  assert.equal(store.save(manifest([item(2, { offset: 129, lastAttempt: { start: 64, end: 129 } })])).reason, 'invalid-manifest');
  assert.equal(store.save(manifest([item(3, { status: 'needs-review', offset: 64, lastAttempt: null })])).ok, true,
    'unfinished rows may derive a bounded verification range from offset after reselecting the source');
  assert.equal(store.save(manifest([item(4, { status: 'needs-review', offset: 64, lastAttempt: null })], {
    destinationFingerprint: null,
  })).reason, 'invalid-manifest', 'progress requires a destination identity before recovery');
  assert.equal(store.save(manifest([item(6, { status: 'needs-review', offset: 0, lastAttempt: { start: 0, end: 64 } })], {
    destinationFingerprint: null,
  })).reason, 'invalid-manifest', 'an uncertain first PUT attempt also requires a destination identity');
  assert.equal(store.save(manifest([item(5, { status: 'done', offset: 64, lastAttempt: null })])).reason, 'invalid-manifest',
    'a terminal completed row must retain its final confirmed range');
  assert.equal(store.save(manifest([item(7, { status: 'done', offset: 128, lastAttempt: { start: 0, end: 128 } })], {
    destinationFingerprint: null,
  })).ok, true, 'terminal completed rows remain displayable without a destination identity');
});

test('one item checkpoint writes only its progress key and round-trips the public v1 manifest', () => {
  const storage = makeStorage();
  const { store } = loadStore(storage);
  assert.equal(store.save(manifest([item(0), item(1)])).ok, true);
  storage.calls.set = 0;
  storage.calls.writes.length = 0;
  storage.calls.reads.length = 0;

  const changedItem = item(0, { status: 'needs-review', offset: 64, lastAttempt: { start: 0, end: 64 } });
  const checkpoint = manifest([changedItem]);
  const result = store.saveItem(checkpoint);
  assert.equal(result.ok, true);
  assert.equal(storage.calls.set, 1);
  assert.equal(storage.calls.writes.length, 1);
  assert.ok(storage.calls.writes[0].includes('::item:'), 'a block checkpoint writes only one progress key');
  assert.deepEqual(storage.calls.reads, [currentKey, storage.calls.writes[0]],
    'a block checkpoint reads only the small current pointer and its own progress record');

  const mismatchedDestination = store.saveItem({ ...checkpoint, destinationFingerprint: 'b'.repeat(64) });
  assert.equal(mismatchedDestination.reason, 'destination-identity-changed');
  const mismatchedSource = store.saveItem(manifest([item(0, {
    size: 127,
    status: 'needs-review',
    offset: 64,
    lastAttempt: { start: 0, end: 64 },
  })]));
  assert.equal(mismatchedSource.reason, 'item-source-metadata-changed', 'source metadata mismatch is refused');
  assert.equal(storage.calls.set, 1, 'rejected checkpoints do not write another key');

  const writesBeforeLoad = storage.calls.set;
  const restored = loadStore(storage).store.load();
  assert.equal(storage.calls.set, writesBeforeLoad, 'loading the reconstructed manifest is read-only');
  assert.equal(restored.status, 'ready');
  assert.equal(restored.manifest.version, 1);
  assert.equal(restored.manifest.items.length, 2);
  assert.equal(restored.manifest.items[0].offset, 64);
  assert.equal(restored.manifest.items[0].lastAttempt.start, 0);
  assert.equal(restored.manifest.items[0].lastAttempt.end, 64);
  assert.equal(restored.manifest.items[1].offset, 0);
});

test('one item delta refuses a concurrently changed progress value and reloads its index', () => {
  const storage = makeStorage();
  const { store } = loadStore(storage);
  assert.equal(store.save(manifest([item(0)])).ok, true);
  const progressKey = storage.calls.writes[0];
  const replacement = JSON.stringify({
    status: 'needs-review',
    offset: 64,
    lastAttempt: null,
    updatedAt: 1_800_000_000_001,
  });
  storage.values.set(progressKey, replacement);
  const writesBefore = storage.calls.set;

  const result = store.saveItem(manifest([item(0, { status: 'needs-review', offset: 64, lastAttempt: null })]));
  assert.equal(result.reason, 'item-progress-changed-reload-required');
  assert.equal(storage.calls.set, writesBefore, 'a stale byte-budget snapshot cannot overwrite the progress key');
  const reloaded = store.load();
  assert.equal(reloaded.status, 'ready');
  assert.equal(reloaded.manifest.items[0].offset, 64);
});

test('full queue replacement publishes the pointer last and preserves the old generation if commit fails', () => {
  const writeOptions = {};
  const storage = makeStorage(null, writeOptions);
  const firstStore = loadStore(storage).store;
  assert.equal(firstStore.save(manifest([item(0)])).ok, true);
  const oldIndex = storage.pointer;
  const existingWrites = storage.calls.set;
  storage.calls.writes.length = 0;
  storage.calls.set = existingWrites;
  writeOptions.writeThrowsAt = existingWrites + 4;

  const result = firstStore.save(manifest([item(1), item(2)]));
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'storage-write-failed');
  assert.equal(storage.pointer, oldIndex, 'a failed pointer commit never replaces the old generation');
  const restored = loadStore(storage).store.load();
  assert.equal(restored.status, 'ready');
  assert.equal(restored.manifest.items.length, 1);
  assert.equal(restored.manifest.items[0].relativePath, item(0).relativePath);
});

test('saveItem rejects a changed or corrupt generation pointer without writing', () => {
  const storage = makeStorage();
  const staleStore = loadStore(storage).store;
  assert.equal(staleStore.save(manifest([item(0)])).ok, true);
  storage.calls.set = 0;
  storage.calls.writes.length = 0;

  const otherStore = loadStore(storage).store;
  assert.equal(otherStore.save(manifest([item(1)])).ok, true);
  const writesBefore = storage.calls.set;
  const changed = staleStore.saveItem(manifest([item(0, { status: 'needs-review', offset: 64, lastAttempt: null })]));
  assert.equal(changed.reason, 'session-generation-changed');
  assert.equal(storage.calls.set, writesBefore, 'a stale generation performs no delta write');
  assert.equal(staleStore.saveItem(manifest([item(0)])).reason, 'session-generation-changed',
    'the stale generation remains blocked until a full save or explicit clear');

  const corruptStorage = makeStorage();
  const corruptStore = loadStore(corruptStorage).store;
  assert.equal(corruptStore.save(manifest([item(0)])).ok, true);
  corruptStorage.values.set(currentKey, '{corrupt pointer');
  const beforeCorruptWrite = corruptStorage.calls.set;
  const corrupt = corruptStore.saveItem(manifest([item(0, { status: 'needs-review', offset: 64, lastAttempt: null })]));
  assert.equal(corrupt.ok, false);
  assert.equal(corruptStorage.calls.set, beforeCorruptWrite);
  assert.equal(corruptStore.save(manifest()).reason, 'corrupt-state-requires-discard');
});

test('legacy flat manifests load without writes and migrate only on explicit full save', () => {
  const legacy = JSON.stringify(manifest([item(0)]));
  const storage = makeStorage(legacy);
  const { store } = loadStore(storage);
  const loaded = store.load();
  assert.equal(loaded.status, 'ready');
  assert.equal(loaded.manifest.items.length, 1);
  assert.equal(storage.calls.set, 0, 'loading a legacy manifest is read-only');
  assert.equal(store.saveItem(manifest([item(0, { offset: 64, lastAttempt: { start: 0, end: 64 } })])).reason, 'legacy-state-requires-full-save');
  assert.equal(storage.calls.set, 0, 'delta writes cannot mutate a legacy flat record');
  assert.equal(store.save(loaded.manifest).ok, true, 'explicit full save migrates into the indexed layout');
  assert.equal(loadStore(storage).store.load().status, 'ready');
});

test('unknown fields, unsafe paths, duplicates and malformed JSON fail closed without clearing', () => {
  const storage = makeStorage('{broken json');
  const { store } = loadStore(storage);
  assert.equal(store.load().status, 'corrupt');
  assert.equal(storage.raw, '{broken json');
  assert.equal(store.save(manifest()).reason, 'corrupt-state-requires-discard');
  assert.equal(storage.raw, '{broken json', 'queue changes cannot silently overwrite a corrupt manifest');
  assert.equal(store.clear().ok, true, 'explicit discard clears the corrupt record');
  assert.equal(store.save(manifest()).ok, true, 'a new queue can be saved after explicit discard');

  for (const malformed of [
    manifest([item(1, { relativePath: '../escape.mkv' })]),
    manifest([item(1, { relativePath: 'Films/.hidden.mkv' })]),
    manifest([item(1), item(1)]),
    manifest([item(1, { grantId: 'secret-grant' })]),
    manifest([item(1, { status: 'done', offset: 12, lastAttempt: null })]),
    manifest([item(1, { size: 10, offset: 10, status: 'done', lastAttempt: { start: 0, end: 10 } })], { version: 2 }),
  ]) {
    const fresh = loadStore();
    assert.equal(fresh.store.save(malformed).reason, 'invalid-manifest');
  }
});

test('quota overflow and sessionStorage failures are reported without changing active-session state', () => {
  const storage = makeStorage();
  const { store } = loadStore(storage);
  const longSegment = 'a'.repeat(250);
  const longName = 'b'.repeat(245) + '.mkv';
  const longPath = [longSegment, longSegment, longSegment, longSegment, longSegment, longSegment, longSegment, longName].join('/');
  const tooLarge = manifest(Array.from({ length: 1000 }, (_unused, index) => item(index, {
    relativePath: `${String(index).padStart(4, '0')}/${longPath}`,
  })));
  assert.equal(store.save(tooLarge).reason, 'manifest-too-large');
  assert.equal(storage.raw, null, 'oversized state is rejected before sessionStorage is changed');

  const failingStore = loadStore(makeStorage(null, { writeThrows: true })).store;
  assert.equal(failingStore.save(manifest()).reason, 'storage-write-failed');
  const unreadableStore = loadStore(makeStorage(null, { readThrows: true })).store;
  const unreadable = unreadableStore.load();
  assert.equal(unreadable.status, 'unavailable');
  assert.equal(unreadable.reason, 'storage-read-failed');
  const noStorage = loadStore(null).store;
  assert.equal(noStorage.load().status, 'unavailable');
  assert.equal(noStorage.save(manifest()).reason, 'storage-unavailable');
});

test('grant identity uses a one-way digest and never stores the raw identifier', async () => {
  const storage = makeStorage();
  const { store } = loadStore(storage);
  const grantId = 'synthetic-private-grant-id';
  const fingerprint = await store.fingerprintGrantId(grantId);
  assert.match(fingerprint, /^[a-f0-9]{64}$/);
  assert.equal(store.save(manifest([], { destinationFingerprint: fingerprint })).ok, true);
  assert.equal([...storage.values.values()].some((value) => value.includes(grantId)), false);
  assert.equal(await loadStore(makeStorage(), { noCrypto: true }).store.fingerprintGrantId(grantId), null);
});
