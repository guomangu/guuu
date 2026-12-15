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
