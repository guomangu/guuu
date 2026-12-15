// Run the real suite shell in a minimal DOM. No network, browser profile or user data.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const [root] = process.argv.slice(2);
const assets = path.join(root, 'peergos-guuu-suite/assets/js');
const api = require(path.join(assets, 'modules.js'));
const script = fs.readFileSync(path.join(assets, 'app.js'), 'utf8');
const ids = ['peergos-mediacenter', 'peergos-pdf-studio', 'peergos-kanban',
  'peergos-clip-studio', 'peergos-calendar-view', 'peergos-podcaster',
  'peergos-comic-reader', 'peergos-wiki'];
const origin = 'https://sandbox.example.test';

class Element {
  constructor() {
    this.dataset = {}; this.attributes = {}; this.events = {}; this.children = [];
    this.classList = {toggle() {}, remove() {}};
    this.hidden = false; this.open = false; this.isConnected = true;
  }
  setAttribute(k, v) { this.attributes[k] = v; }
  removeAttribute(k) { delete this.attributes[k]; if (k === 'src') delete this.src; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  querySelectorAll() { return this.children; }
  addEventListener(type, cb) { (this.events[type] ||= []).push(cb); }
  async dispatch(type, event = {}) { return Promise.all((this.events[type] || []).map(cb => cb(event))); }
  showModal() { this.open = true; }
  close() { this.open = false; }
  focus() {}
}

function shell(search = '?native=1&module=peergos-mediacenter') {
  const elements = new Map(), events = {}, sent = [];
  const get = selector => {
    if (!elements.has(selector)) elements.set(selector, new Element());
    return elements.get(selector);
  };
  const parent = {postMessage(data, target) { sent.push({data: JSON.parse(JSON.stringify(data)), target}); }};
  const win = {GUUUModules: api, parent, location: {origin, search},
    addEventListener(type, cb) { (events[type] ||= []).push(cb); }};
  const doc = {baseURI: origin + '/index.html' + search, documentElement: {dataset: {}},
    activeElement: new Element(), querySelector: get, createElement: () => new Element()};
  vm.runInNewContext(script, {window: win, document: doc, URL, URLSearchParams, console, Promise});
  const message = (data, source = parent, eventOrigin = origin) =>
    Promise.all((events.message || []).map(cb => cb({data, source, origin: eventOrigin})));
  return {get, parent, sent, win, message};
}

test('the suite exposes eight distinct native module IDs and rejects invalid requests', () => {
  assert.deepEqual(api.modules.map(m => m.id), ids);
  for (const id of ids) assert.equal(api.requestedModule('?module=' + id), id);
  for (const query of ['?module=unknown', '?module=peergos-wiki&module=peergos-wiki', '?module=__proto__', ''])
    assert.equal(api.requestedModule(query), null);
  const s = shell('?native=1&module=unknown');
  assert.equal(s.get('#module-frame').src, undefined);
});

test('native navigation accepts only its exact parent and origin and valid IDs', async () => {
  const s = shell();
  const first = s.get('#module-frame').src;
  assert.match(first, /peergos-mediacenter/);
  const guard = {navigateFromShell(action) { action(); return true; }};
  s.get('#module-frame').contentWindow = {MediaCenterUploadNavigation: guard};
  for (const [source, eventOrigin, id] of [[{}, origin, ids[1]], [s.parent, 'https://evil.test', ids[1]],
    [s.parent, 'null', ids[1]], [s.parent, origin, 'unknown']]) {
    await s.message({type: 'guuu-navigate', module: id}, source, eventOrigin);
    assert.equal(s.get('#module-frame').src, first);
  }
  await s.message({type: 'guuu-navigate', module: ids[1]});
  assert.match(s.get('#module-frame').src, /peergos-pdf-studio/);
});

test('cancelled upload navigation retains the current module and restores native selection', async () => {
  const s = shell();
  const first = s.get('#module-frame').src;
  s.get('#module-frame').contentWindow = {MediaCenterUploadNavigation: {
    async navigateFromShell() { return false; }
  }};
  await s.message({type: 'guuu-navigate', module: ids[2]});
  assert.equal(s.get('#module-frame').src, first);
  assert.deepEqual(s.sent.at(-1), {data: {type: 'guuu-module', module: ids[0]}, target: origin});
});

test('exit is authenticated, waits for upload guard, and never destroys the module before acknowledgement', async () => {
  const s = shell();
  const frame = s.get('#module-frame'), first = frame.src;
  let resolveGuard;
  frame.contentWindow = {MediaCenterUploadNavigation: {navigateFromShell() {
    return new Promise(resolve => { resolveGuard = resolve; });
  }}};
  const before = s.sent.length;
  for (const [source, eventOrigin, requestId] of [[{}, origin, 1], [s.parent, 'https://evil.test', 1],
    [s.parent, origin, -1], [s.parent, origin, '1'], [s.parent, origin, undefined]])
    await s.message({type: 'guuu-exit', requestId}, source, eventOrigin);
  assert.equal(s.sent.length, before);
  const pending = s.message({type: 'guuu-exit', requestId: 1});
  assert.equal(typeof resolveGuard, 'function');
  assert.deepEqual(s.sent.at(-1), {data: {type: 'guuu-exit-pending', requestId: 1}, target: origin});
  assert.equal(s.sent.length, before + 1);
  assert.equal(frame.src, first);
  resolveGuard(false);
  await pending;
  assert.deepEqual(s.sent.at(-1), {data: {type: 'guuu-exit-result', requestId: 1, allowed: false}, target: origin});
  assert.equal(frame.src, first);
});

test('exit of dirty Wiki honors cancellation and fails closed if its guard is missing', async () => {
  const s = shell('?native=1&module=peergos-wiki');
  const frame = s.get('#module-frame'), first = frame.src;
  frame.contentWindow = {};
  await s.message({type: 'guuu-exit', requestId: 1});
  assert.equal(s.sent.at(-1).data.allowed, false);
  frame.contentWindow = {GUUUModuleLifecycle: {async navigateFromShell() { return false; }}};
  await s.message({type: 'guuu-exit', requestId: 2});
  assert.equal(s.sent.at(-1).data.allowed, false);
  assert.equal(frame.src, first);
  frame.contentWindow = {GUUUModuleLifecycle: {async navigateFromShell(action) { action(); return true; }}};
  await s.message({type: 'guuu-exit', requestId: 3});
  assert.deepEqual(s.sent.at(-1), {data: {type: 'guuu-exit-result', requestId: 3, allowed: true}, target: origin});
  assert.equal(frame.src, first);
});

test('guard rejection and concurrent exits cannot authorize a transition', async () => {
  const s = shell();
  const frame = s.get('#module-frame'), first = frame.src;
  let rejectGuard;
  frame.contentWindow = {MediaCenterUploadNavigation: {navigateFromShell() {
    return new Promise((_, reject) => { rejectGuard = reject; });
  }}};
  const pending = s.message({type: 'guuu-exit', requestId: 1});
  await s.message({type: 'guuu-exit', requestId: 2});
  assert.deepEqual(s.sent.at(-1).data, {type: 'guuu-exit-result', requestId: 2, allowed: false});
  rejectGuard(new Error('upload guard failed'));
  await pending;
  assert.deepEqual(s.sent.at(-1).data, {type: 'guuu-exit-result', requestId: 1, allowed: false});
  assert.equal(frame.src, first);
});

test('native exit requires confirmation for transient tools; cancellation retains the tool', async () => {
  for (const id of [ids[1], ids[3]]) {
    const s = shell('?native=1&module=' + id);
    const frame = s.get('#module-frame'), first = frame.src;
    const pending = s.message({type: 'guuu-exit', requestId: 1});
    assert.equal(s.get('#navigation-confirm').open, true);
    await s.get('#navigation-cancel').dispatch('click');
    await pending;
    assert.deepEqual(s.sent.at(-1), {data: {type: 'guuu-exit-result', requestId: 1, allowed: false}, target: origin});
    assert.equal(frame.src, first);
    const accepted = s.message({type: 'guuu-exit', requestId: 2});
    await s.get('#navigation-accept').dispatch('click');
    await accepted;
    assert.equal(s.sent.at(-1).data.allowed, true);
    assert.equal(frame.src, first);
  }
});

test('standalone shell does not acknowledge native exit requests', async () => {
  const s = shell('?module=peergos-wiki');
  const before = s.sent.length;
  await s.message({type: 'guuu-exit', requestId: 1});
  assert.equal(s.sent.length, before);
});
