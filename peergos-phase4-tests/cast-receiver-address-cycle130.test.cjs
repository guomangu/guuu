const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../peergos-mediacenter/assets/js/app.js'), 'utf8');
const start = source.indexOf('  function receiverAddress()');
const end = source.indexOf('  function castMediaElement()', start);
assert.ok(start >= 0 && end > start);

function address(href, worker) {
  const window = {
    location: {href},
    navigator: {serviceWorker: {controller: worker ? {scriptURL: worker} : null}},
  };
  return vm.runInNewContext(source.slice(start, end) + '\nreceiverAddress()', {window, URL});
}

test('the native sandbox links to the public receiver on its parent host', () => {
  for (const [origin, expected] of [
    ['https://suite.guuu.fr', 'https://guuu.fr/guuu-cast/'],
    ['https://suite.example.co.uk:8443', 'https://example.co.uk:8443/guuu-cast/'],
    ['http://suite.localhost:8080', 'http://localhost:8080/guuu-cast/'],
  ]) {
    const page = origin + '/modules/peergos-mediacenter/assets/index.html?pgi=' + 'a'.repeat(32);
    assert.equal(address(page, origin + '/guuu-sw-sandbox.js'), expected);
  }
});

test('standalone previews and unrelated workers retain a local receiver address', () => {
  assert.equal(address('http://127.0.0.1:8080/apps/mediacenter/index.html', 'http://127.0.0.1:8080/guuu-sw-sandbox.js'),
    'http://127.0.0.1:8080/apps/mediacenter/cast-receiver.html');
  assert.equal(address('https://suite.example.test/modules/peergos-mediacenter/assets/index.html',
    'https://suite.example.test/other-worker.js'),
    'https://suite.example.test/modules/peergos-mediacenter/assets/cast-receiver.html');
  assert.equal(address('https://suite.example.test/modules/peergos-mediacenter/assets/index.html',
    'https://other.example.test/guuu-sw-sandbox.js'),
    'https://suite.example.test/modules/peergos-mediacenter/assets/cast-receiver.html');
});
