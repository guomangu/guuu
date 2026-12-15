'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const source = fs.readFileSync(process.env.GUUU_SCANNER_SOURCE || path.join(__dirname, '../assets/js/scanner.js'), 'utf8');

function scanner() {
  const window = {};
  vm.runInNewContext(source, {window, console}, {filename: 'scanner.js'});
  return window.MediaScanner;
}

// Map each grant to a physical tree. Paths sent to listFolder are always
// relative to that grant, just as with the Peergos client.
function library(roots, tree) {
  const calls = [];
  const absolute = (id, relative) => {
    assert.ok(Object.hasOwn(roots, id), 'unknown grant: ' + id);
    return roots[id] + (relative ? '/' + relative : '');
  };
  return {
    calls,
    async listFolder(id, relative) {
      const location = absolute(id, relative);
      calls.push(location);
      const entry = tree[location];
      assert.ok(entry, 'unknown directory: ' + location);
      return {files: entry.files || [], subFolders: entry.folders || []};
    },
    async readFile(id, relative) {
      const location = absolute(id, relative);
      assert.ok(location.endsWith('/metadata.json'));
      const entry = tree[location.slice(0, -'/metadata.json'.length)];
      return JSON.stringify(entry.metadata || {});
    },
  };
}

const grant = (grantId, path) => ({grantId, ...(path === undefined ? {} : {path}), stale: false});
const tree = {
  '/alice/Media': {folders: ['Films', 'Series']},
  '/alice/Media/Films': {files: ['Film #1.mp4']},
  '/alice/Media/Series': {files: ['metadata.json'], folders: ['Season 1'],
    metadata: {type: 'series', title: 'A series'}},
  '/alice/Media/Series/Season 1': {files: ['metadata.json', 'Episode 1.mkv'],
    metadata: {type: 'episode', title: 'Episode 1', seasonNumber: 1, episodeNumber: 1}},
  '/alice/Other': {files: ['Film #1.mp4']},
  '/alice/media': {files: ['Film #1.mp4']},
  '/alice/Été': {files: ['Film #1.mp4']},
  '/alice/Été': {files: ['Film #1.mp4']},
};

test('repeated grants and overlapping roots yield a single movie in either order', async () => {
  for (const grants of [
    [grant('child', '/alice/Media/Films'), grant('parent', '/alice/Media'), grant('repeat', '/alice/Media/')],
    [grant('parent', '/alice/Media'), grant('child', '/alice/Media/Films'), grant('parent', '/alice/Media')],
  ]) {
    const client = library({parent: '/alice/Media', repeat: '/alice/Media', child: '/alice/Media/Films'}, tree);
    const records = await scanner().scan(client, grants);
    assert.equal(records.filter(r => r.type === 'movie').length, 1);
    assert.equal(records.filter(r => r.type === 'series').length, 1);
    assert.equal(records.find(r => r.type === 'series').children.length, 1);
  }
});

test('overlapping series retain episodes under the series regardless of grant order', async () => {
  for (const grants of [
    [grant('season', '/alice/Media/Series/Season 1'), grant('series', '/alice/Media/Series')],
    [grant('series', '/alice/Media/Series'), grant('season', '/alice/Media/Series/Season 1')],
  ]) {
    const client = library({series: '/alice/Media/Series', season: '/alice/Media/Series/Season 1'}, tree);
    const records = await scanner().scan(client, grants);
    assert.equal(records.length, 1, 'no duplicate standalone episode');
    assert.equal(records[0].type, 'series');
    assert.equal(records[0].children.length, 1);
    assert.equal(records[0].children[0].type, 'episode');
    assert.equal(records[0].children[0].title, 'Episode 1');
  }
});

test('identical filenames at distinct case-sensitive and Unicode paths remain distinct', async () => {
  const roots = {one: '/alice/Media/Films', two: '/alice/Other', three: '/alice/media',
    four: '/alice/Été', five: '/alice/Été'};
  const records = await scanner().scan(library(roots, tree),
    Object.entries(roots).map(([id, absolute]) => grant(id, absolute)));
  assert.equal(records.length, 5);
  assert.equal(new Set(records.map(r => r.grantId)).size, 5);
});

test('missing or unsafe grant paths never merge unrelated grants', async () => {
  const bad = [undefined, '', 'relative', '/alice/../Media', '/alice//Media',
    '/alice/.hidden', '/alice\\Media', '/alice/Media\u0000', '/' + 'x'.repeat(8193)];
  const roots = {}, grants = [], entries = {};
  for (const [index, invalid] of bad.entries()) {
    const id = 'grant-' + index;
    roots[id] = '/synthetic/' + index;
    entries[roots[id]] = {files: ['Film #1.mp4']};
    grants.push(grant(id, invalid));
  }
  const records = await scanner().scan(library(roots, entries), grants);
  assert.equal(records.length, bad.length);
  assert.equal(new Set(records.map(r => r.grantId)).size, bad.length);
});

test('stale grants remain excluded even when their paths match active grants', async () => {
  const client = library({active: '/alice/Other'}, tree);
  const records = await scanner().scan(client, [
    {...grant('stale', '/alice/Other'), stale: true}, grant('active', '/alice/Other'),
  ]);
  assert.equal(records.length, 1);
  assert.equal(records[0].grantId, 'active');
});
