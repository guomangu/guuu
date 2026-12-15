const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const { TextDecoder } = require('node:util');

const root = path.resolve(__dirname, '..', 'peergos-mediacenter', 'assets', 'js');
const source = fs.readFileSync(path.join(root, 'media-metadata.js'), 'utf8');
const page = 'https://guuu.test/modules/peergos-mediacenter/assets/index.html?pgi=' + 'a'.repeat(32);
const token = 'secret_read_token_123456789';
function load({ fetch = () => { throw Error('unexpected fetch'); }, href = page,
  scriptURL = 'https://guuu.test/guuu-sw-sandbox.js', timers = { setTimeout, clearTimeout } } = {}) {
  const window = {
    location: new URL(href),
    navigator: { serviceWorker: { controller: scriptURL ? { scriptURL } : null } },
    TextDecoder, AbortController, fetch,
  };
  vm.runInNewContext(source, { window, URL, TextDecoder, ...timers });
  return window.MediaMetadata;
}
function synchsafe(n) {
  return Buffer.from([(n >>> 21) & 127, (n >>> 14) & 127, (n >>> 7) & 127, n & 127]);
}
function be32(n) { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; }
function le32(n) { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; }
function id3(version, fields) {
  const frames = fields.map(([id, value]) => {
    const data = Buffer.concat([Buffer.from([3]), Buffer.from(value)]);
    return Buffer.concat([Buffer.from(id), version === 4 ? synchsafe(data.length) : be32(data.length), Buffer.alloc(2), data]);
  });
  const body = Buffer.concat(frames);
  return Buffer.concat([Buffer.from('ID3'), Buffer.from([version, 0, 0]), synchsafe(body.length), body]);
}
function flac(fields) {
  const vendor = Buffer.from('fixture');
  const comments = fields.map(s => { const b = Buffer.from(s); return Buffer.concat([le32(b.length), b]); });
  const body = Buffer.concat([le32(vendor.length), vendor, le32(comments.length), ...comments]);
  return Buffer.concat([Buffer.from('fLaC'), Buffer.from([0x84, (body.length >>> 16) & 255, (body.length >>> 8) & 255, body.length & 255]), body]);
}
const plain = value => JSON.parse(JSON.stringify(value));

test('ID3v2.3/2.4 and FLAC tags decode Unicode and bounded track numbers', () => {
  const api = load();
  for (const version of [3, 4]) {
    const tags = api.parseAudioTags(id3(version, [['TIT2', 'Été'], ['TPE1', 'Björk'], ['TALB', 'Album'], ['TRCK', '03/12'], ['TPOS', '2/2']]));
    assert.deepEqual(plain(tags), { title: 'Été', artist: 'Björk', album: 'Album', trackNumber: 3, discNumber: 2 });
  }
  assert.deepEqual(plain(api.parseAudioTags(flac(['title=Été', 'ARTIST=Zoë', 'ALBUM=Disque', 'TRACKNUMBER=12/20', 'DISCNUMBER=1']))),
    { title: 'Été', artist: 'Zoë', album: 'Disque', trackNumber: 12, discNumber: 1 });
  assert.equal(api.PREFIX_BYTES, 65536);
});

test('malformed, truncated, unsupported and oversized tag data remains safe', () => {
  const api = load();
  const empty = { title: '', artist: '', album: '', trackNumber: null, discNumber: null };
  for (const input of [null, 'not bytes', Buffer.from('ID3'), id3(2, [['TIT2', 'ignored']]),
    id3(4, [['TIT2', 'truncated']]).subarray(0, 15), Buffer.from('fLaC\x84\xff\xff\xff'), id3(4, [['TIT2', 'x'.repeat(4097)]])]) {
    assert.deepEqual(plain(api.parseAudioTags(input)), empty);
  }
  const bad = id3(4, [['TIT2', 'ignored']]); bad[6] = 0xff;
  assert.deepEqual(plain(api.parseAudioTags(bad)), empty);
  const unsync = id3(3, [['TIT2', 'ignored']]); unsync[5] = 0x80;
  assert.deepEqual(plain(api.parseAudioTags(unsync)), empty);
  const huge = Buffer.concat([Buffer.alloc(65536), id3(4, [['TIT2', 'outside']])]);
  assert.deepEqual(plain(api.parseAudioTags(huge)), empty);
  assert.equal(api.parseAudioTags(flac(['TRACKNUMBER=1000000', 'DISCNUMBER=0'])).trackNumber, null);
});

test('search and detail use explicit local GETs with bearer only in header and normalize results', async () => {
  const calls = [];
  const api = load({ fetch: async (url, options) => {
    calls.push({ url, options });
    const data = url.includes('/search/tv') ? { results: [
      { id: 12, name: 'Série', first_air_date: '2021-02-28', vote_average: 8.5 },
      { id: -1, name: 'invalid' }, { id: 13, name: '' }
    ] } : { id: 12, name: 'Série', first_air_date: '2021-02-28', genres: [{ name: 'Drame' }],
      credits: { cast: [{ name: 'Actrice' }] }, episode_run_time: [45] };
    return new Response(JSON.stringify(data), { status: 200 });
  } });
  assert.equal(api.sandboxAvailable(), true);
  assert.equal(calls.length, 0);
  const results = await api.search({ type: 'series', query: 'Série & suite', token });
  assert.equal(results.length, 1);
  assert.equal(results[0].type, 'series');
  assert.equal(results[0].year, 2021);
  const result = await api.details({ type: 'series', id: 12, token });
  assert.deepEqual(plain(result.cast), ['Actrice']);
  assert.equal(result.source.url, 'https://www.themoviedb.org/tv/12');
  assert.equal(result.durationMinutes, 45);
  assert.equal(calls.length, 2);
  assert.equal(new URL(calls[0].url).searchParams.get('query'), 'Série & suite');
  assert.equal(new URL(calls[1].url).searchParams.get('append_to_response'), 'credits');
  for (const { url, options } of calls) {
    assert.equal(new URL(url).origin, 'https://guuu.test');
    assert.ok(new URL(url).pathname.startsWith('/guuu-tmdb/3/'));
    assert.ok(!url.includes(token));
    assert.equal(options.headers.Authorization, 'Bearer ' + token);
    assert.equal(options.method, 'GET');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.equal(options.cache, 'no-store');
  }
});

test('sandbox identity and inputs gate requests before network access', async () => {
  let calls = 0;
  const fetch = async () => { calls++; return new Response('{}'); };
  for (const config of [{ scriptURL: null }, { scriptURL: 'https://evil.test/guuu-sw-sandbox.js' },
    { scriptURL: 'https://guuu.test/sw-sandbox.js' }, { href: 'https://guuu.test/other?pgi=' + 'a'.repeat(32) },
    { href: page.replace('a'.repeat(32), 'invalid') }]) {
    const api = load({ ...config, fetch });
    assert.equal(api.sandboxAvailable(), false);
    await assert.rejects(api.search({ type: 'movie', query: 'Film', token }), /bac à sable/);
  }
  const api = load({ fetch });
  for (const params of [{ type: 'other', query: 'Film', token }, { type: 'movie', query: '', token },
    { type: 'movie', query: 'x'.repeat(161), token }, { type: 'movie', query: 'Film', token: 'bad?token' },
    { type: 'movie', query: 'Film', token, language: '../../' }]) await assert.rejects(api.search(params));
  await assert.rejects(api.details({ type: 'movie', id: '../1', token }));
  assert.equal(calls, 0);
});

test('errors, cancellation and response limits never leak credentials or server text', async () => {
  for (const [status, message] of [[401, /Accès/], [403, /Accès/], [429, /Limite/], [500, /indisponible/]]) {
    const api = load({ fetch: async () => new Response(token, { status }) });
    await assert.rejects(api.search({ type: 'movie', query: 'Film', token }), e => message.test(e.message) && !e.message.includes(token));
  }
  const failing = load({ fetch: async () => { throw Error('network ' + token); } });
  await assert.rejects(failing.search({ type: 'movie', query: 'Film', token }), e => !e.message.includes(token));
  const oversized = load({ fetch: async () => new Response('x'.repeat(512 * 1024 + 1)) });
  await assert.rejects(oversized.search({ type: 'movie', query: 'Film', token }), /volumineuse/);
  const invalid = load({ fetch: async () => new Response('not json') });
  await assert.rejects(invalid.search({ type: 'movie', query: 'Film', token }), /Impossible/);
  const mismatch = load({ fetch: async () => new Response(JSON.stringify({ id: 7, title: 'Wrong' })) });
  await assert.rejects(mismatch.details({ type: 'movie', id: 8, token }), /invalide/);
  let calls = 0;
  const already = new AbortController(); already.abort();
  const api = load({ fetch: async (_, { signal }) => {
    calls++;
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(Error(token)), { once: true }));
  } });
  await assert.rejects(api.search({ type: 'movie', query: 'Film', token, signal: already.signal }), { name: 'AbortError' });
  assert.equal(calls, 0);
  const active = new AbortController();
  const pending = api.search({ type: 'movie', query: 'Film', token, signal: active.signal });
  active.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(calls, 1);
});

test('scanner prefers sidecars, fills missing audio tags and falls back to filenames on errors', async () => {
  const window = { MediaMetadata: load() };
  const scannerSource = fs.readFileSync(path.join(root, 'scanner.js'), 'utf8');
  vm.runInNewContext(scannerSource, { window });
  const calls = [];
  const fixture = id3(4, [['TIT2', 'Titre embarqué'], ['TPE1', 'Artiste embarqué'], ['TALB', 'Album embarqué'], ['TRCK', '2/9']]);
  const client = {
    async listFolder() { return { files: ['metadata.json', 'one.mp3', 'two.flac', 'broken.mp3', 'film.mp4'], subFolders: [] }; },
    async readFile() { return JSON.stringify({ type: 'music', title: 'Album sidecar', album: 'Album sidecar', artist: 'Artiste sidecar',
      audioFile: 'one.mp3', tracks: [{ audioFile: 'one.mp3', title: 'Titre sidecar', trackNumber: 7 }] }); },
    async readFilePrefix(grant, name, limit) {
      calls.push({ grant, name, limit });
      if (name === 'broken.mp3') throw Error('unreadable');
      return name === 'one.mp3' ? fixture : flac(['TITLE=Titre FLAC', 'ARTIST=Autre', 'ALBUM=Autre album']);
    }
  };
  const records = await window.MediaScanner.scan(client, [{ grantId: 'grant', stale: false }]);
  const byPath = Object.fromEntries(records.map(record => [record.mediaPath, record]));
  assert.equal(byPath['one.mp3'].title, 'Titre sidecar');
  assert.equal(byPath['one.mp3'].artist, 'Artiste sidecar');
  assert.equal(byPath['one.mp3'].album, 'Album sidecar');
  assert.equal(byPath['one.mp3'].trackNumber, 7);
  assert.equal(byPath['two.flac'].title, 'Titre FLAC');
  assert.equal(byPath['broken.mp3'].title, 'broken');
  assert.equal(byPath['film.mp4'].title, 'film');
  assert.equal(calls.length, 3);
  assert.ok(calls.every(call => call.grant === 'grant' && call.limit === 65536));
});

test('scanner reserves the audio prefix budget even when reads fail', async () => {
  const window = { MediaMetadata: load() };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'scanner.js'), 'utf8'), { window });
  const files = Array.from({ length: 520 }, (_, i) => 'track-' + i + '.mp3');
  let reads = 0;
  const records = await window.MediaScanner.scan({
    async listFolder() { return { files, subFolders: [] }; },
    async readFile() { throw Error('unexpected'); },
    async readFilePrefix(_grant, _path, limit) { assert.equal(limit, 65536); reads++; throw Error('offline'); }
  }, [{ grantId: 'grant' }]);
  assert.equal(reads, 512);
  assert.equal(records.length, files.length);
  assert.equal(records[519].title, 'track-519');
});

test('Peergos prefix reads request a range and cancel excess stream bytes', async () => {
  const clientSource = fs.readFileSync(path.join(root, 'peergos-client.js'), 'utf8');
  let range, cancelled = false;
  const window = { fetch: async (_url, options) => {
    range = options.headers.Range;
    return { ok: true, status: 206, headers: new Headers({ 'content-range': 'bytes 0-999/10000' }),
      body: { getReader() { return {
        async read() { return { done: false, value: Uint8Array.from([1, 2, 3, 4, 5]) }; },
        async cancel() { cancelled = true; }
      }; } } };
  } };
  vm.runInNewContext(clientSource, { window, URL, URLSearchParams, TextDecoder, TextEncoder, encodeURIComponent, decodeURIComponent });
  const bytes = await window.PeergosClient.readFilePrefix('grant', 'file.mp3', 3);
  assert.equal(range, 'bytes=0-2');
  assert.deepEqual(Array.from(bytes), [1, 2, 3]);
  assert.equal(cancelled, true);
  await assert.rejects(window.PeergosClient.readFilePrefix('grant', 'file.mp3', 65537));
  window.fetch = async () => ({ ok: true, status: 206, headers: new Headers({ 'content-range': 'bytes 5-9/10' }),
    body: { cancel() { cancelled = true; } } });
  cancelled = false;
  await assert.rejects(window.PeergosClient.readFilePrefix('grant', 'file.mp3', 3), /range/);
  assert.equal(cancelled, true);
});

test('batch metadata proposes unique exact matches with bounded sequential requests', async () => {
  const api = load();
  const calls = [];
  let waits = 0;
  const provider = {
    async search({ type, query, token: received }) {
      assert.equal(received, token);
      calls.push(['search', type, query]);
      if (query === 'Été') return [{ id: 1, type, title: 'Ete', year: 2020 }];
      if (query === 'Ambigu') return [{ id: 2, type, title: query }, { id: 3, type, title: query }];
      return [{ id: 4, type, title: query, year: 2019 }];
    },
    async details({ type, id }) { calls.push(['details', type, id]); return { type, id, title: 'Été' }; }
  };
  const result = await api.enrichBatch({ token, provider, pause: async () => { waits++; }, entries: [
    { key: 'a', type: 'movie', title: 'Été', year: 2020 },
    { key: 'b', type: 'series', title: 'Ambigu' },
    { key: 'c', type: 'movie', title: 'Autre', year: 2021 },
    { key: 'd', type: 'movie', title: '/private/file' }
  ] });
  assert.equal(result.proposals.length, 1);
  assert.equal(result.proposals[0].key, 'a');
  assert.equal(result.skipped, 3);
  assert.equal(waits, 3);
  assert.equal(calls.length, 4);
  assert.equal(result.stopped, '');
  await assert.rejects(api.enrichBatch({ entries: Array(21).fill({}) }), /Lot/);
});

test('batch metadata stops on service errors and honors cancellation', async () => {
  const api = load();
  const entries = [{ key: 'a', type: 'movie', title: 'Film' }, { key: 'b', type: 'movie', title: 'Autre' }];
  let calls = 0;
  const result = await api.enrichBatch({ entries, token, provider: {
    async search() { calls++; throw Error('Limite de requêtes TMDb atteinte.'); }
  } });
  assert.equal(calls, 1);
  assert.match(result.stopped, /Limite/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(api.enrichBatch({ entries, token, signal: controller.signal }), { name: 'AbortError' });
});

function mp4Box(type, payload) {
  const size = Buffer.alloc(4);
  size.writeUInt32BE(payload.length + 8);
  return Buffer.concat([size, Buffer.from(type, 'latin1'), payload]);
}
function mp4Tag(type, value) {
  return mp4Box(type, mp4Box('data', Buffer.concat([Buffer.alloc(8), Buffer.from(value)])));
}
function oggPage(packets) {
  const segments = [];
  for (const packet of packets) {
    let n = packet.length;
    while (n >= 255) { segments.push(255); n -= 255; }
    segments.push(n);
  }
  const header = Buffer.alloc(27);
  header.write('OggS');
  header[26] = segments.length;
  return Buffer.concat([header, Buffer.from(segments), ...packets]);
}

test('MP4 and Ogg comments expose bounded embedded audio tags', () => {
  const api = load();
  const number = Buffer.from([0, 0, 0, 3, 0, 9, 0, 0]);
  const track = mp4Box('trkn', mp4Box('data', Buffer.concat([Buffer.alloc(8), number])));
  const ilst = mp4Box('ilst', Buffer.concat([
    mp4Tag('©nam', 'Été'), mp4Tag('©ART', 'Artiste'), mp4Tag('©alb', 'Album'), track
  ]));
  const mp4 = Buffer.concat([mp4Box('ftyp', Buffer.from('M4A ')),
    mp4Box('moov', mp4Box('udta', mp4Box('meta', Buffer.concat([Buffer.alloc(4), ilst]))))]);
  const comments = ['TITLE=Été', 'ARTIST=Artiste', 'ALBUM=Album', 'TRACKNUMBER=3/9', 'DISCNUMBER=2'];
  const commentBody = Buffer.concat([le32(0), le32(comments.length), ...comments.flatMap(value => {
    const bytes = Buffer.from(value); return [le32(bytes.length), bytes];
  })]);
  const opus = oggPage([Buffer.from('OpusHead'), Buffer.concat([Buffer.from('OpusTags'), commentBody])]);
  const vorbis = oggPage([Buffer.from([1, 118, 111, 114, 98, 105, 115]),
    Buffer.concat([Buffer.from([3, 118, 111, 114, 98, 105, 115]), commentBody])]);
  assert.deepEqual(plain(api.parseAudioTags(mp4)), {title:'Été', artist:'Artiste', album:'Album', trackNumber:3, discNumber:null});
  for (const bytes of [opus, vorbis]) {
    assert.deepEqual(plain(api.parseAudioTags(bytes)), {title:'Été', artist:'Artiste', album:'Album', trackNumber:3, discNumber:2});
  }
  for (const bytes of [mp4.subarray(0, 20), opus.subarray(0, 28), Buffer.from('OggS')]) {
    assert.deepEqual(plain(api.parseAudioTags(bytes)), {title:'', artist:'', album:'', trackNumber:null, discNumber:null});
  }
});

test('scanner reads Ogg and M4A prefixes while preserving fallback and budget', async () => {
  const window = { MediaMetadata: load() };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'scanner.js'), 'utf8'), { window });
  const title = Buffer.from('TITLE=Été');
  const comments = Buffer.concat([le32(0), le32(1), le32(title.length), title]);
  const ogg = oggPage([Buffer.from('OpusHead'), Buffer.concat([Buffer.from('OpusTags'), comments])]);
  const mp4 = Buffer.concat([mp4Box('ftyp', Buffer.from('M4A ')),
    mp4Box('moov', mp4Box('udta', mp4Box('meta', Buffer.concat([Buffer.alloc(4),
      mp4Box('ilst', mp4Tag('©nam', 'Été'))]))))]);
  const calls = [];
  const records = await window.MediaScanner.scan({
    async listFolder() { return {files:['a.opus', 'b.m4a', 'c.ogg'], subFolders:[]}; },
    async readFile() { throw Error('unexpected'); },
    async readFilePrefix(_grant, name, limit) {
      calls.push([name, limit]);
      if (name === 'c.ogg') throw Error('offline');
      return name === 'a.opus' ? ogg : mp4;
    }
  }, [{grantId:'grant'}]);
  assert.deepEqual(Array.from(records, x => x.title).sort(), ['Été', 'Été', 'c'].sort());
  assert.equal(calls.length, 3);
  assert.ok(calls.every(([, limit]) => limit === 65536));
});
