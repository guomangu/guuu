// Exercise the patched Peergos sandbox and Vue methods without a live account.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const [root] = process.argv.slice(2);
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const sandbox = read('assets/apps/sandbox/sandbox.js');
const worker = read('assets/apps/sandbox/sw-sandbox.js');
const saver = read('assets/apps/sandbox/StreamSaver-sandbox.js');
const vue = read('src/components/sandbox/AppSandbox.vue');
const suite = require(path.join(root, 'src/guuu-suite.js'));
const ids = suite.modules.map(x => x.id);
const plain = x => JSON.parse(JSON.stringify(x));

function method(name, globals) {
  const match = new RegExp('^        ' + name + '(?:\\(|:)', 'm').exec(vue);
  assert.ok(match, 'missing ' + name);
  const rest = vue.slice(match.index);
  const end = /^        },/m.exec(rest);
  assert.ok(end, 'unterminated ' + name);
  return vm.runInNewContext('({' + rest.slice(0, end.index) + '        }})', {guuuSuite: suite, ...globals})[name];
}

test('inline GUUU loads the requested module directly with encoded context and no ping URL', () => {
  const messages = [], frames = [], registrations = [];
  const host = {postMessage: (...args) => messages.push(args)};
  const frame = {style: {}, contentDocument: null, contentWindow: {focus() {}, postMessage() {}}};
  const window = {parent: host, innerHeight: 700, location: {origin: 'https://sandbox.guuu.fr',
    protocol: 'https:', host: 'sandbox.guuu.fr'}, addEventListener() {}};
  const context = vm.createContext({window, navigator: {}, URLSearchParams, Uint8Array,
    crypto: {getRandomValues(a) { return a.fill(1); }},
    document: {getElementById() { frames.push(1); return frame; }},
    streamSaver: {createWriteStream(_name, _type, callback, _seek, _size, _data, instance) {
      registrations.push(plain(instance)); callback(null); return {getWriter() { return {}; }};
    }}});
  vm.runInContext(sandbox, context);
  context.mainWindow = host;
  context.origin = 'https://guuu.fr';
  const load = vm.runInContext('load', context);
  for (const id of ids) {
    load.call({startPing() { assert.fail('inline app must not ping an absent URL'); }},
      suite.appName, '/alice/Été #1?.mp4', false, 'dark-mode', '', 'alice',
      {guuuInline: true, guuuModule: id, htmlAnchor: '', isPathWritable: true}, 'fr');
    const url = new URL(frame.src, window.location.origin);
    assert.equal(url.pathname, '/modules/' + id + '/assets/index.html');
    assert.equal(url.searchParams.get('module'), id);
    assert.equal(url.searchParams.get('native'), '1');
    assert.equal(url.searchParams.get('path'), '/alice/Été #1?.mp4');
    assert.match(url.searchParams.get('pgi'), /^[a-f0-9]{32}$/);
    assert.equal(registrations.at(-1).registerOnly, true);
  }
  load.call({startPing() {}}, 'other_app', '', false, 'light', '', 'alice',
    {htmlAnchor: ''}, 'fr');
  assert.match(frame.src, /^index\.html\?/);
  assert.equal(registrations.at(-1).registerOnly, false);
  assert.ok(messages.length > 0 && frames.length > 0);
});

test('service worker registers inline ports without creating synthetic downloads and keeps legacy downloads', async () => {
  const self = {registration: {scope: 'https://sandbox.guuu.fr/'},
    addEventListener() {}, clients: {matchAll: async () => []}};
  const ctx = vm.createContext({self, Headers, Response, URL, Uint8Array, TextDecoder, TextEncoder});
  vm.runInContext(worker, ctx);
  const send = instance => {
    const replies = [];
    self.onmessage({data: {instance, headers: {'Content-Disposition': "attachment; filename*=UTF-8''peergos_guuu"}},
      ports: [{postMessage: data => replies.push(plain(data))}], source: {id: 'worker'}});
    return replies;
  };
  assert.deepEqual(send({id: 'inline', registerOnly: true}), [{registered: true}]);
  assert.equal(vm.runInContext('downloadUrls.size', ctx), 0);
  assert.equal(vm.runInContext("instances.has('inline')", ctx), true);
  const legacy = send({id: 'legacy'});
  assert.match(legacy[0].download, /^https:\/\/sandbox\.guuu\.fr\/intercept-me-nr/);
  assert.equal(vm.runInContext('downloadUrls.size', ctx), 1);
  await Promise.resolve();
  const decode = vm.runInContext('decodeSegments', ctx);
  assert.equal(decode('/alice/%C3%89t%C3%A9%20%231%3F%25.mp4'), '/alice/Été #1?%.mp4');
  for (const bad of ['/alice/a%2Fb', '/alice/a%5Cb', '/alice/a%00b', '/alice/%zz'])
    assert.equal(decode(bad), null, bad);
});

test('sandbox relay checks source, origin, module and request identifiers', () => {
  const toFrame = [], toHost = [];
  const host = {postMessage: (...args) => toHost.push(plain(args))};
  const frameWindow = {postMessage: (...args) => toFrame.push(plain(args))};
  const window = {parent: host, location: {origin: 'https://sandbox.guuu.fr',
    protocol: 'https:', host: 'sandbox.guuu.fr'}, addEventListener() {}};
  const ctx = vm.createContext({window, navigator: {}, URLSearchParams, Uint8Array,
    crypto: {getRandomValues: a => a}, document: {getElementById: () => ({contentWindow: frameWindow})}});
  vm.runInContext(sandbox, ctx);
  ctx.lastLoadParams = [suite.appName];
  const handler = vm.runInContext('msgHandler', ctx);
  handler({source: host, origin: 'https://guuu.fr', data: {type: 'ping'}});
  toHost.length = 0;
  const send = (source, origin, data) => handler({source, origin, data});
  send({}, 'https://guuu.fr', {type: 'guuu-navigate', requestId: 1, module: ids[1]});
  send(host, 'https://evil.example', {type: 'guuu-exit', requestId: 1});
  send(host, 'https://guuu.fr', {type: 'guuu-navigate', requestId: 0, module: ids[1]});
  send(host, 'https://guuu.fr', {type: 'guuu-navigate', requestId: 1, module: '__proto__'});
  send(frameWindow, 'https://evil.example', {type: 'guuu-navigate-result', requestId: 1, module: ids[1], allowed: true});
  send(frameWindow, window.location.origin, {type: 'guuu-navigate-result', requestId: 1, module: ids[1], allowed: 'true'});
  send(frameWindow, window.location.origin, {type: 'guuu-exit-result', requestId: -1, allowed: true});
  assert.deepEqual(toFrame, []); assert.deepEqual(toHost, []);
  send(host, 'https://guuu.fr', {type: 'guuu-navigate', requestId: 7, module: ids[1]});
  send(host, 'https://guuu.fr', {type: 'guuu-exit', requestId: 8});
  assert.deepEqual(toFrame, [[{type: 'guuu-navigate', requestId: 7, module: ids[1]}, window.location.origin],
    [{type: 'guuu-exit', requestId: 8}, window.location.origin]]);
  send(frameWindow, window.location.origin, {type: 'guuu-navigate-pending', requestId: 7, module: ids[1]});
  send(frameWindow, window.location.origin, {type: 'guuu-navigate-result', requestId: 7, module: ids[1], allowed: false});
  send(frameWindow, window.location.origin, {type: 'guuu-exit-pending', requestId: 8});
  send(frameWindow, window.location.origin, {type: 'guuu-exit-result', requestId: 8, allowed: true});
  assert.equal(toHost.length, 4);
  assert.deepEqual(toHost.map(x => x[0].action), ['guuu-navigate-pending', 'guuu-navigate-result', 'guuu-exit-pending', 'guuu-exit-result']);
  assert.ok(toHost.every(x => x[1] === 'https://guuu.fr'));
});

test('native Vue view correlates navigation and exit results and releases only acknowledgement timers', () => {
  const frame = {}, cleared = [], emitted = [];
  const handler = method('messageHandler', {clearTimeout: t => cleared.push(t),
    document: {getElementById: () => ({contentWindow: frame})}});
  const ctx = {inline: true, isGuuuSuite: true, guuuNavigationRequest: 7, guuuNavigationTimer: 70,
    guuuExitRequest: 8, guuuExitTimer: 80, guuuCurrentModule: ids[0],
    frameDomain: () => 'https://sandbox.guuu.fr', $emit: (...args) => emitted.push(args)};
  const send = (source, origin, data) => handler.call(ctx, {source, origin, data});
  send({}, ctx.frameDomain(), {action: 'guuu-exit-result', requestId: 8, allowed: true});
  send(frame, 'null', {action: 'guuu-exit-result', requestId: 8, allowed: true});
  send(frame, ctx.frameDomain(), {action: 'guuu-navigate-result', requestId: 6, module: ids[1], allowed: true});
  send(frame, ctx.frameDomain(), {action: 'guuu-exit-result', requestId: 8, allowed: 'true'});
  assert.deepEqual(cleared, []); assert.deepEqual(emitted, []);
  send(frame, ctx.frameDomain(), {action: 'guuu-navigate-pending', requestId: 7, module: ids[1]});
  assert.equal(ctx.guuuNavigationRequest, 7);
  assert.equal(ctx.guuuNavigationTimer, null);
  send(frame, ctx.frameDomain(), {action: 'guuu-navigate-result', requestId: 7, module: ids[1], allowed: true});
  assert.equal(ctx.guuuNavigationRequest, null); assert.equal(ctx.guuuReady, false);
  send(frame, ctx.frameDomain(), {action: 'guuu-exit-pending', requestId: 8});
  assert.equal(ctx.guuuExitRequest, 8); assert.equal(ctx.guuuExitTimer, null);
  send(frame, ctx.frameDomain(), {action: 'guuu-exit-result', requestId: 8, allowed: false});
  assert.equal(ctx.guuuExitRequest, null);
  assert.deepEqual(emitted, [['guuu-exit-result', false]]);
  send(frame, ctx.frameDomain(), {action: 'guuu-exit-result', requestId: 8, allowed: true});
  assert.equal(emitted.length, 1);
  assert.deepEqual(cleared, [70, null, 80, null]);
});

test('patched StreamSaver does not open a download iframe for registration acknowledgements', () => {
  assert.match(saver, /evt\.data\.registered === true/);
  // A registered acknowledgement and a download must be mutually exclusive.
  assert.match(saver, /if \(evt\.data\.registered === true\)[\s\S]*?urlCallback\(null\)[\s\S]*?else if \(evt\.data\.download\)/);
});
