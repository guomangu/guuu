// Exercise the patched upstream sandbox in a VM without a browser or account.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const [checkout, suiteRoot] = process.argv.slice(2);
const suite = require(path.join(checkout, 'src/guuu-suite.js'));
const shell = require(path.join(suiteRoot, 'peergos-guuu-suite/assets/js/modules.js'));
const manifest = JSON.parse(fs.readFileSync(path.join(suiteRoot, 'peergos-guuu-suite/peergos-app.json')));
const ids = shell.modules.map((m) => m.id);
const historicalIds = ['peergos-mediacenter', 'peergos-pdf-studio', 'peergos-kanban',
  'peergos-clip-studio', 'peergos-calendar-view', 'peergos-podcaster', 'peergos-comic-reader', 'peergos-wiki'];
assert.equal(suite.appName, manifest.displayName.toLowerCase());
assert.deepEqual(suite.modules.map((m) => m.id), historicalIds, 'the pinned patch retains its historical routes');
assert.deepEqual(ids, ['peergos-mediacenter', 'peergos-comic-reader'], 'the current shell exposes only active modules');
for (const id of ids) assert.ok(historicalIds.includes(id), 'active routes are supported by the historical bridge');
for (const id of historicalIds.filter(id => !ids.includes(id))) {
  assert.equal(shell.requestedModule('?module=' + id), null, 'retired routes are rejected by the current shell');
}
for (const apps of [null, [], [{name: 'Peergos_GUUU', launchable: true}],
  [{name: 'peergos_guuu', launchable: false}], [{name: 'peergos_guuu', launchable: true, template: true}],
  [{name: 'peergos_guuu_extra', launchable: true}]]) assert.equal(suite.installed(apps), false);
assert.equal(suite.installed([{name: 'peergos_guuu', launchable: true, template: false}]), true);
for (const id of historicalIds) assert.equal(suite.isModule(id), true);
for (const id of ['', null, {}, 'https://other.invalid/', 'peergos-wiki ']) assert.equal(suite.isModule(id), false);

const sentHost = [];
const sentFrame = [];
const host = {postMessage: (data, origin) => sentHost.push({data, origin})};
const frameWindow = {postMessage: (data, origin) => sentFrame.push({data, origin}), focus() {}};
let navigations = 0;
let src = '';
const frame = {style: {}, contentWindow: frameWindow, contentDocument: {URL: 'ready', readyState: 'complete'},
  set src(value) { src = value; navigations++; }, get src() { return src; }};
const window = {parent: host, innerHeight: 800, location: {
  origin: 'https://sandbox.example.test', host: 'sandbox.example.test', protocol: 'https:',
}, addEventListener() {}};
const context = vm.createContext({window, URLSearchParams, Uint8Array, navigator: {},
  crypto: {getRandomValues: (array) => array.fill(17)},
  document: {getElementById: () => frame, body: {style: {}}},
  streamSaver: {createWriteStream(_name, _type, ready) {
    ready('https://sandbox.example.test/stream'); return {getWriter: () => ({})};
  }},
});
vm.runInContext(fs.readFileSync(path.join(checkout, 'assets/apps/sandbox/sandbox.js'), 'utf8'), context);
context.startPing = () => {};
const handleMessage = vm.runInContext('msgHandler', context);
const hostOrigin = 'https://example.test';
const frameOrigin = window.location.origin;
const init = (module, appName = suite.appName) => handleMessage({source: host, origin: hostOrigin, data: {
  type: 'init', appName, appPath: '/alice/Notes & ideas#1.md', allowBrowsing: false,
  theme: 'dark-mode', chatId: '', username: 'alice', lang: 'fr',
  props: {htmlAnchor: '', guuuModule: module, isPathWritable: true},
}});
init(ids[1]);
const query = new URL(src, frameOrigin).searchParams;
assert.equal(query.get('module'), ids[1]);
assert.equal(query.get('path'), '/alice/Notes & ideas#1.md');
assert.equal(query.get('theme'), 'dark-mode');
assert.equal(query.get('lang'), 'fr');
assert.match(query.get('pgi'), /^[0-9a-f]{32}$/);
assert.equal(query.get('isPathWritable'), 'true');
const initialNavigations = navigations;
sentHost.length = 0; // Ignore the upstream pageShown notification from init.
const navigate = (source, origin, module) => handleMessage({source, origin, data: {type: 'guuu-navigate', module}});
navigate({}, hostOrigin, ids[0]);
navigate(host, 'https://evil.invalid', ids[0]);
navigate(host, hostOrigin, 'https://evil.invalid');
assert.equal(sentFrame.length, 0);
navigate(host, hostOrigin, ids[0]);
assert.equal(sentFrame.length, 1);
assert.equal(sentFrame[0].origin, frameOrigin);
assert.equal(sentFrame[0].data.module, ids[0]);
assert.equal(navigations, initialNavigations, 'navigation must be handled by the existing guarded shell');
const ack = (source, origin, module) => handleMessage({source, origin, data: {type: 'guuu-module', module}});
ack({}, frameOrigin, ids[0]);
ack(frameWindow, 'https://evil.invalid', ids[0]);
ack(frameWindow, frameOrigin, 'unknown');
assert.equal(sentHost.length, 0);
ack(frameWindow, frameOrigin, ids[0]);
assert.equal(sentHost.length, 1);
assert.equal(sentHost[0].origin, hostOrigin);
assert.equal(sentHost[0].data.module, ids[0]);
ack(frameWindow, frameOrigin, '');
assert.equal(sentHost.at(-1).data.module, '');
init('https://evil.invalid');
assert.equal(new URL(src, frameOrigin).searchParams.has('module'), false);
init(ids[0], 'another_app');
navigate(host, hostOrigin, ids[0]);
assert.equal(sentFrame.length, 1, 'other installed apps must not accept GUUU navigation');
