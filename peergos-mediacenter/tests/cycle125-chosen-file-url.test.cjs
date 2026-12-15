const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../assets/js/peergos-client.js'), 'utf8');

function clientWithFetch(fetch) {
  const window = {
    location: { href: 'https://sandbox.guuu.fr/index.html?pgi=123' },
    fetch,
    setTimeout,
    clearTimeout,
    AbortController,
  };
  vm.runInNewContext(source, { window, URL, TextEncoder, TextDecoder, Uint8Array });
  return window.PeergosClient;
}

test('chosen files use the workspace path, not an API or app asset path', () => {
  const client = clientWithFetch(() => {});
  assert.equal(
    client.chosenFileUrl('/alice/Films/Été #1?.mp4', 'https://sandbox.guuu.fr/index.html?pgi=123'),
    'https://sandbox.guuu.fr/alice/Films/%C3%89t%C3%A9%20%231%3F.mp4',
  );
  for (const unsafe of ['//evil.example/file.mp4', '/alice/../file.mp4', '/alice/.hidden/file.mp4',
    '/alice//file.mp4', '/alice/file.mp4/', '/alice/a\\b.mp4', '/alice/a\u0000b.mp4']) {
    assert.throws(() => client.chosenFileUrl(unsafe, 'https://sandbox.guuu.fr/index.html'));
  }
  assert.throws(() => client.chosenFileUrl('/alice/file.mp4', 'file:///index.html'));
  assert.throws(() => client.chosenFileUrl('/alice/file.mp4', 'https://user:pass@sandbox.guuu.fr/'));
});

test('failed playback probes only an allowed origin with HEAD', async () => {
  const calls = [];
  const client = clientWithFetch(async (url, options) => {
    calls.push({ url, options });
    return { status: 404 };
  });
  assert.equal(await client.probeFile('/peergos-api/v0/folder/grant/movie.mp4'), 404);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.method, 'HEAD');
  assert.equal(calls[0].options.credentials, 'same-origin');
  assert.equal(await client.probeFile('https://elsewhere.example/movie.mp4'), 0);
  assert.equal(await client.probeFile('https://user:pass@sandbox.guuu.fr/movie.mp4'), 0);
  assert.equal(calls.length, 1);
});

test('failed playback probe handles network failure without propagating it', async () => {
  const client = clientWithFetch(async () => { throw new Error('offline'); });
  assert.equal(await client.probeFile('/alice/movie.mp4'), 0);
});
