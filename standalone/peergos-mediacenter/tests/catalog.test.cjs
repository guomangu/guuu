const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../../..');
const plain = value => JSON.parse(JSON.stringify(value));
function setup() {
  const window = { TextDecoder, navigator: { deviceMemory: 4 } };
  const ctx = vm.createContext({ window, TextDecoder, Uint8Array, ArrayBuffer, setTimeout, clearTimeout });
  for (const file of [
    'standalone/peergos-mediacenter/assets/js/audio-tags.js',
    'peergos-mediacenter/assets/js/scanner.js',
    'standalone/peergos-mediacenter/assets/js/catalog.js'
  ]) vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), ctx);
  const grant = (grantId, p) => ({ grantId, path: p, persist: true, stale: false });
  let grants = [grant('one', '/alice/A'), grant('two', '/alice/B')];
  let data = null, writes = 0, fail = false, blocked;
  const folders = { one: { '': { files: ['Film.mp4'], subFolders: [] } }, two: { '': { files: ['Film.mp4'], subFolders: [] } } };
  const client = Object.freeze({
    async listGrants() { return plain(grants); },
    async requestGrant() { return grants[0] || null; },
    async readData() { return data === null ? null : plain(data); },
    async writeData(name, value) {
      assert.equal(name, 'catalog.json');
      if (fail) throw Error('quota');
      writes++;
      data = plain(value);
    },
    async listFolder(id, folder) {
      if (blocked) await blocked;
      const listing = folders[id]?.[folder];
      if (!listing) throw Error('network');
      return plain(listing);
    },
    async readFile() { throw Error('no sidecar'); },
    async readFilePrefix() { return new Uint8Array(); }
  });
  return {
    api: window.StandaloneCatalog.create(client, window.MediaScanner), window, folders, grant,
    setGrants(v) { grants = v; }, setFail(v) { fail = v; },
    setBlocked(v) { blocked = v; }, getData() { return data; }, getWrites() { return writes; }
  };
}

test('explicit grants, source-specific IDs, progress, favorites and last opening', async () => {
  const env = setup();
  assert.deepEqual(plain(await env.api.load()), { items: [], favorites: [], lastOpened: {} });
  assert.equal((await env.api.addFolder()).grantId, 'one');
  const progress = [];
  const first = await env.api.scan({ onProgress: p => progress.push(plain(p)) });
  assert.equal(first.items.length, 2);
  assert.notEqual(first.items[0].id, first.items[1].id);
  assert.equal(first.items[0].sourcePath, '/alice/A');
  assert.equal(progress.at(-1).phase, 'complete');
  assert.equal(progress.at(-1).folders, 2);
  assert.equal(progress.at(-1).files, 2);
  const id = first.items[0].id;
  assert.deepEqual(plain((await env.api.toggleFavorite(id)).favorites), [id]);
  const opened = await env.api.markOpened(id);
  assert.ok(Number.isSafeInteger(opened.lastOpened[id]));
  assert.deepEqual(plain((await env.api.scan()).favorites), [id]);
  const copy = await env.api.exportCopy();
  assert.equal(copy.schemaVersion, 1);
  assert.equal(copy.items[0].grantId, undefined);
  assert.equal((await env.api.importCopy(copy)).items.length, 2);
});

test('revocation purges inaccessible titles and preferences; new grant can remap same source', async () => {
  const env = setup();
  const initial = await env.api.scan();
  const id = initial.items[0].id;
  await env.api.toggleFavorite(id);
  await env.api.markOpened(id);
  env.setGrants([env.grant('replacement', '/alice/A')]);
  const remapped = await env.api.load();
  assert.equal(remapped.items.length, 1);
  assert.equal(remapped.items[0].grantId, 'replacement');
  assert.equal(remapped.items[0].id, id);
  env.setGrants([]);
  const revoked = await env.api.load();
  assert.equal(revoked.items.length, 0);
  assert.equal(revoked.favorites.length, 0);
  assert.equal(Object.keys(revoked.lastOpened).length, 0);
  assert.equal(env.getData().items.length, 0);
});

test('failed scan, failed save and cancellation preserve the previous catalogue', async () => {
  const env = setup();
  const initial = await env.api.scan();
  await env.api.toggleFavorite(initial.items[0].id);
  const before = plain(env.getData()), writes = env.getWrites();
  delete env.folders.two[''];
  await assert.rejects(env.api.scan());
  assert.deepEqual(env.getData(), before);
  assert.equal(env.getWrites(), writes);
  env.folders.two[''] = { files: ['Film.mp4'], subFolders: [] };
  env.setFail(true);
  await assert.rejects(env.api.scan());
  assert.deepEqual(env.getData(), before);
  env.setFail(false);
  let release;
  env.setBlocked(new Promise(resolve => { release = resolve; }));
  const controller = new AbortController();
  const pending = env.api.scan({ signal: controller.signal });
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  release();
  assert.deepEqual(env.getData(), before);
});

test('import validates the entire copy before writing and cannot grant access', async () => {
  const env = setup();
  await env.api.scan();
  const copy = await env.api.exportCopy();
  const writes = env.getWrites();
  for (const corrupt of [
    c => { c.items[1].sourcePath = '/other/private'; },
    c => { c.items[1].relativePath = '../secret.mp4'; },
    c => { c.items[1].mediaPath = 'different.mp4'; },
    c => { c.items.push(c.items[0]); },
    c => { c.schemaVersion = 2; },
    c => { c.favorites.push('unknown'); },
    c => { c.lastOpened[c.items[0].id] = -1; }
  ]) {
    const bad = plain(copy);
    corrupt(bad);
    await assert.rejects(env.api.importCopy(bad));
    assert.equal(env.getWrites(), writes);
  }
});

test('grant changes during a scan do not commit a partial catalogue', async () => {
  const env = setup();
  await env.api.scan();
  const before = plain(env.getData());
  let release;
  env.setBlocked(new Promise(resolve => { release = resolve; }));
  const pending = env.api.scan();
  await new Promise(resolve => setImmediate(resolve));
  env.setGrants([env.grant('one', '/alice/A')]);
  release();
  await assert.rejects(pending, { code: 'GRANTS_CHANGED' });
  // Refresh may purge the revoked source, but it never writes scan results.
  assert.equal(env.getData().items.length, 1);
  assert.equal(before.items.length, 2);
});

test('series children accept favorites and opening dates', async () => {
  const env = setup();
  const scanner = { scan: async () => [{
    grantId: 'one', relativePath: '', type: 'series', title: 'Série',
    children: [{ grantId: 'one', relativePath: 'S01/01.mp4', mediaPath: 'S01/01.mp4', type: 'episode', title: 'Épisode' }]
  }] };
  const client = {
    readData: async () => null, listGrants: async () => [env.grant('one', '/alice/A')],
    writeData: async () => {}
  };
  // Persist writes in the mock, as each operation re-reads private data.
  let saved = null;
  client.readData = async () => saved;
  client.writeData = async (_, value) => { saved = plain(value); };
  const api = env.window.StandaloneCatalog.create(client, scanner);
  const data = await api.scan();
  const id = data.items[0].children[0].id;
  assert.deepEqual(plain((await api.toggleFavorite(id)).favorites), [id]);
  assert.ok((await api.markOpened(id)).lastOpened[id]);
});

test('bounded local audio tag parser reads ID3v2 and rejects oversized frames', () => {
  const { window } = setup();
  const payload = Buffer.from([3, ...Buffer.from('Été', 'utf8')]);
  const frame = Buffer.concat([Buffer.from('TIT2'), Buffer.from([0, 0, 0, payload.length, 0, 0]), payload]);
  const tag = Buffer.concat([Buffer.from([73, 68, 51, 3, 0, 0, 0, 0, 0, frame.length]), frame]);
  assert.equal(window.MediaMetadata.parseAudioTags(tag).title, 'Été');
  assert.equal(window.MediaMetadata.parseAudioTags(tag.subarray(0, 12)).title, '');
  assert.equal(window.MediaMetadata.search, undefined);
});

test('legacy import requires explicit authorized source mapping and never trusts old grants', async () => {
  const env = setup();
  const old = {
    grantIds: ['old'], scannedAt: 123,
    items: [{ id: 'old:Film.mp4', grantId: 'old', relativePath: 'Film.mp4', mediaPath: 'Film.mp4', type: 'movie', title: 'Film' }],
    favorites: ['old:Film.mp4'], lastOpened: { 'old:Film.mp4': 123 }
  };
  await assert.rejects(env.api.importCopy(old));
  await assert.rejects(env.api.importCopy(old, { old: '/other/private' }));
  assert.equal(env.getWrites(), 0);
  const migrated = await env.api.importCopy(old, { old: '/alice/B' });
  assert.equal(migrated.items[0].grantId, 'two');
  assert.equal(migrated.items[0].sourcePath, '/alice/B');
  assert.equal(migrated.favorites[0], migrated.items[0].id);
  assert.equal(migrated.lastOpened[migrated.items[0].id], 123);
  const broken = plain(old);
  broken.items[0].grantId = 'unknown';
  await assert.rejects(env.api.importCopy(broken, { old: '/alice/B' }));
  assert.equal(env.getWrites(), 1);
});

test('missing files retain favorites until they return to an authorized source', async () => {
  const env = setup();
  const first = await env.api.scan();
  const id = first.items[0].id;
  await env.api.toggleFavorite(id);
  env.folders.one[''].files = [];
  const missing = await env.api.scan();
  assert.equal(missing.items.length, 1);
  assert.deepEqual(plain(missing.favorites), [id]);
  env.folders.one[''].files = ['Film.mp4'];
  const returned = await env.api.scan();
  assert.equal(returned.items[0].id, id);
  assert.deepEqual(plain(returned.favorites), [id]);
});

test('local FLAC Vorbis comments are bounded and extracted', () => {
  const { window } = setup();
  const le = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const entry = Buffer.from('TITLE=Écoute', 'utf8');
  const comment = Buffer.concat([le(0), le(1), le(entry.length), entry]);
  const header = Buffer.from([0x84, 0, 0, comment.length]);
  const flac = Buffer.concat([Buffer.from('fLaC'), header, comment]);
  assert.equal(window.MediaMetadata.parseAudioTags(flac).title, 'Écoute');
  assert.equal(window.MediaMetadata.parseAudioTags(flac.subarray(0, flac.length - 1)).title, '');
});
