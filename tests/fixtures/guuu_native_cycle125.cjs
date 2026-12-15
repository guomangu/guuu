'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const root = path.resolve(process.argv[2] || path.join(__dirname, '../..'));
const api = require(path.join(root, 'peergos-guuu-suite/assets/js/native-navigation.js'));

const pgi = '0123456789abcdef0123456789abcdef';
const ids = api.moduleIds;
const href = (id, query = '') =>
  `https://sandbox.guuu.fr/modules/${id}/assets/index.html?native=1&module=${id}&pgi=${pgi}${query}`;

function environment(id, options = {}) {
  const events = [], messages = [], replacements = [], elements = [];
  class Element {
    constructor(tag) { this.tag = tag; this.listeners = {}; this.children = []; this.open = false; this.style = {}; }
    setAttribute() {}
    append(...children) { this.children.push(...children); }
    addEventListener(type, cb) { this.listeners[type] = cb; }
    showModal() { this.open = true; }
    close() { this.open = false; if (this.listeners.close) this.listeners.close(); }
    remove() { this.removed = true; }
    focus() { this.focused = true; }
    fire(type, event = {}) { return this.listeners[type]?.(event); }
  }
  const doc = {
    readyState: options.loading ? 'loading' : 'complete',
    documentElement: { dataset: {}, style: { setProperty(k, v) { this[k] = v; } } },
    body: { append(e) { elements.push(e); } },
    querySelector() { return { remove() { events.push('nav removed'); } }; },
    createElement(tag) { return new Element(tag); },
    addEventListener(type, cb) { events.push(type); this.ready = cb; },
  };
  const parent = { postMessage(message, origin) { messages.push([message, origin]); } };
  const win = {
    document: doc,
    location: { href: href(id, '&theme=dark-mode&username=alice&lang=fr&path=%2Falice%2Fsecret&write=1'),
      origin: 'https://sandbox.guuu.fr', replace(url) { replacements.push(url); } },
    parent, addEventListener(type, cb) { events.push(type); this[type] = cb; },
    matchMedia() { return { matches: false }; },
    ...options.window,
  };
  return { win, parent, doc, events, messages, replacements, elements };
}

test('exactly eight native module routes, strict context and safe URL propagation', () => {
  assert.equal(new Set(ids).size, 8);
  for (const id of ids) {
    const context = api.nativeContext(href(id, '&theme=dark-mode&username=alice&lang=fr&path=%2Falice%2Fsecret&write=1'));
    assert.equal(context.module, id);
    for (const target of ids) {
      const url = new URL(api.moduleUrl(context, target));
      assert.equal(url.origin, 'https://sandbox.guuu.fr');
      assert.equal(url.pathname, `/modules/${target}/assets/index.html`);
      assert.equal(url.searchParams.get('module'), target);
      assert.equal(url.searchParams.get('pgi'), pgi);
      assert.equal(url.searchParams.get('theme'), 'dark-mode');
      assert.equal(url.searchParams.get('lang'), 'fr');
      assert.equal(url.searchParams.get('username'), 'alice');
      assert.equal(url.searchParams.has('path'), false);
      assert.equal(url.searchParams.has('write'), false);
    }
  }
  for (const url of ['not a URL', href('unknown'), href(ids[0], '&pgi=' + pgi),
    href(ids[0], '&native=1'), href(ids[0]).replace('module=' + ids[0], 'module=' + ids[1]),
    href(ids[0]).replace(pgi, 'invalid')]) assert.equal(api.nativeContext(url), null);
  assert.throws(() => api.moduleUrl(api.nativeContext(href(ids[0])), '__proto__'));
  assert.equal(api.isRequestId(-1), false);
  assert.equal(api.isRequestId(1.5), false);
  assert.equal(api.isRequestId(Number.MAX_SAFE_INTEGER + 1), false);
});

test('native mode waits for DOM, removes duplicate navigation, and announces the active module', () => {
  const e = environment(ids[0], { loading: true });
  assert.equal(api.install(e.win), true);
  assert.deepEqual(e.messages, []);
  e.doc.ready();
  assert.equal(e.doc.documentElement.dataset.nativeSuite, 'true');
  assert.equal(e.doc.documentElement.dataset.guuuTheme, 'dark');
  assert.equal(e.doc.documentElement.style['--global-nav-height'], '0px');
  assert.ok(e.events.includes('nav removed'));
  assert.deepEqual(e.messages, [[{ type: 'guuu-module', module: ids[0] }, e.win.location.origin]]);
  const standalone = environment(ids[0]);
  standalone.win.parent = standalone.win;
  assert.equal(api.install(standalone.win), false);
});

test('untrusted messages and malformed requests cannot navigate or invoke guards', async () => {
  const e = environment(ids[0]);
  let called = 0;
  e.win.MediaCenterUploadNavigation = { async navigateFromShell() { called++; return true; } };
  api.install(e.win); e.messages.length = 0;
  for (const event of [
    { source: {}, origin: e.win.location.origin, data: { type: 'guuu-navigate', requestId: 1, module: ids[1] } },
    { source: e.parent, origin: 'https://evil.example', data: { type: 'guuu-exit', requestId: 1 } },
    ...[0, -1, '1', 1.1].map(requestId => ({ source: e.parent, origin: e.win.location.origin,
      data: { type: 'guuu-navigate', requestId, module: ids[1] } })),
    { source: e.parent, origin: e.win.location.origin, data: { type: 'guuu-navigate', requestId: 2, module: '__proto__' } },
  ]) await e.win.message(event);
  assert.equal(called, 0); assert.deepEqual(e.messages, []); assert.deepEqual(e.replacements, []);
});

test('active upload guard serializes requests, denies cancellation and preserves correlation', async () => {
  const e = environment(ids[0]);
  let resolveGuard;
  e.win.MediaCenterUploadNavigation = { navigateFromShell(action, ask) {
    assert.equal(typeof action, 'function'); assert.equal(typeof ask, 'function');
    return new Promise(resolve => { resolveGuard = resolve; });
  } };
  api.install(e.win); e.messages.length = 0;
  const send = data => e.win.message({ source: e.parent, origin: e.win.location.origin, data });
  const first = send({ type: 'guuu-navigate', requestId: 5, module: ids[1] });
  await send({ type: 'guuu-exit', requestId: 6 });
  resolveGuard(false); await first;
  assert.deepEqual(e.messages.map(([m]) => m), [
    { type: 'guuu-navigate-pending', requestId: 5, module: ids[1] },
    { type: 'guuu-exit-result', requestId: 6, allowed: false },
    { type: 'guuu-navigate-result', requestId: 5, module: ids[1], allowed: false },
  ]);
  assert.deepEqual(e.replacements, []);
});

test('allowed navigation replaces the same document, exit never navigates, errors fail closed', async () => {
  const e = environment(ids[0]);
  e.win.MediaCenterUploadNavigation = { async navigateFromShell() { return true; } };
  api.install(e.win); e.messages.length = 0;
  const send = data => e.win.message({ source: e.parent, origin: e.win.location.origin, data });
  await send({ type: 'guuu-exit', requestId: 1 });
  assert.deepEqual(e.messages.at(-1)[0], { type: 'guuu-exit-result', requestId: 1, allowed: true });
  assert.deepEqual(e.replacements, []);
  e.win.MediaCenterUploadNavigation.navigateFromShell = async () => { throw Error('unavailable'); };
  await send({ type: 'guuu-navigate', requestId: 2, module: ids[1] });
  assert.deepEqual(e.messages.at(-1)[0], { type: 'guuu-navigate-result', requestId: 2, module: ids[1], allowed: false });
  assert.deepEqual(e.replacements, []);
  e.win.MediaCenterUploadNavigation.navigateFromShell = async () => true;
  await send({ type: 'guuu-navigate', requestId: 3, module: ids[1] });
  assert.equal(e.replacements.length, 1);
  assert.equal(new URL(e.replacements[0]).searchParams.get('module'), ids[1]);
  assert.equal(new URL(e.replacements[0]).searchParams.has('path'), false);
});

test('transient tools require explicit confirmation and missing lifecycle guards fail closed', async () => {
  const e = environment('peergos-pdf-studio');
  api.install(e.win); e.messages.length = 0;
  const request = e.win.message({ source: e.parent, origin: e.win.location.origin,
    data: { type: 'guuu-exit', requestId: 7 } });
  assert.equal(e.elements.length, 1);
  const dialog = e.elements[0];
  assert.equal(dialog.open, true);
  dialog.children[2].children[0].fire('click');
  await request;
  assert.equal(dialog.removed, true);
  assert.deepEqual(e.messages.at(-1)[0], { type: 'guuu-exit-result', requestId: 7, allowed: false });
  for (const id of ['peergos-mediacenter', 'peergos-wiki']) {
    const missing = environment(id);
    api.install(missing.win);
    await missing.win.message({ source: missing.parent, origin: missing.win.location.origin,
      data: { type: 'guuu-exit', requestId: 8 } });
    assert.equal(missing.messages.at(-1)[0].allowed, false);
  }
});
