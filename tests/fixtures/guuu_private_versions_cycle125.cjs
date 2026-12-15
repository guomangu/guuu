// Run the actual private-storage functions against deterministic HTTP responses.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const root = path.resolve(process.argv[2] || path.join(__dirname, '../..'));
const modules = ['calendar-view', 'kanban', 'podcaster'];

function extract(source, name) {
  const match = new RegExp('^  (?:async )?function ' + name + '\\(', 'm').exec(source);
  assert.ok(match, 'missing ' + name);
  const rest = source.slice(match.index);
  const end = /^  }/m.exec(rest);
  assert.ok(end, 'unterminated ' + name);
  return rest.slice(0, end.index) + '  }';
}

function response(status, body = '', etag = null) {
  return {status, ok: status >= 200 && status < 300,
    headers: {get: name => name.toLowerCase() === 'etag' ? etag : null},
    text: async () => body, json: async () => JSON.parse(body)};
}

function harness(module, replies) {
  const source = fs.readFileSync(path.join(root, 'peergos-' + module, 'assets/js/app.js'), 'utf8');
  const calls = [], messages = [];
  const state = {board: null, boardPath: null, busy: false, loadFailed: false,
    savedReady: false, saved: {items: {}}};
  const ctx = vm.createContext({state, URLSearchParams, Date, Promise, JSON, Math,
    API: '/api', API_BASE: '/api', DATA_URL: '/data', MAX_STORE_BYTES: 1048576, MIB: 1048576,
    location: {search: ''}, window: {confirm: () => true},
    $: () => ({textContent: '', disabled: false}),
    fetch: async (url, opts = {}) => {
      calls.push({url, ...opts});
      assert.ok(replies.length, 'unexpected request: ' + (opts.method || 'GET') + ' ' + url);
      return replies.shift();
    },
    fetchChecked: async (url, opts) => ctx.fetch(url, opts),
    status: (...args) => messages.push(args), refreshCalendar() {}, render() {},
    prepareEventList: x => x, prepareTimezoneList: x => x, canonicalTimezones: () => [],
    utf8ByteLength: x => Buffer.byteLength(x), readBoundedResponse: r => r.text(),
    parseBoundedJSON: JSON.parse, readBoardResponse: r => r.json(),
    validateBoard: x => x, emptyBoard: () => ({title: 'Empty', columns: []}),
    cancelResponseBody() {}, serializeBoardWithinBudget: JSON.stringify,
    validateSavedState: x => x, byteBudget: () => 1048576, estimateSavedStateBytes: () => 0,
    readBoundedJson: async r => ({body: await r.json()}), readBoundedText: async r => ({text: await r.text()}),
    clearSavedStateWarning() {}, showSavedStateWarning() {},
  });
  const spec = {
    'calendar-view': {
      setup: 'let calendarDataReady=false, calendarEtag=null, calendarWrittenBody=null, calendarSaving=false, events=[], timezoneDefinitions=[];',
      functions: ['load', 'persist'], load: 'load()', save: 'persist([{id:"event"}], [])',
    },
    kanban: {
      setup: 'let privateEtag=null, privateWrittenBody=null, privateBlocked=false;',
      functions: ['loadBoard', 'saveBoard'], load: 'loadBoard()', save: 'saveBoard()',
    },
    podcaster: {
      setup: 'let savedEtag=null, savedWrittenBody=null, pendingSaveBody=null, savePump=null;',
      functions: ['loadState', 'saveState'], load: 'loadState()', save: 'saveState()',
    },
  }[module];
  vm.runInContext(spec.setup + spec.functions.map(n => extract(source, n)).join('\n'), ctx);
  return {calls, messages, state, run: expr => vm.runInContext(expr, ctx),
    load: () => vm.runInContext(spec.load, ctx), save: () => vm.runInContext(spec.save, ctx)};
}

function initial(module) {
  return JSON.stringify(module === 'calendar-view' ? {events: [], timezones: []}
    : module === 'kanban' ? {board: {title: 'Board', columns: []}} : {items: {}});
}

for (const module of modules) {
  test(module + ' uses the loaded ETag and reads back before the next conditional write', async () => {
    const replies = [response(200, initial(module), '"v1"'), response(200)];
    const h = harness(module, replies);
    await h.load(); await h.save();
    assert.equal(h.calls[1].method, 'PUT');
    assert.equal(h.calls[1].headers['If-Match'], '"v1"');
    replies.push(response(200, h.calls[1].body, '"v2"'), response(200));
    await h.save();
    assert.equal(h.calls[2].method || 'GET', 'GET');
    assert.equal(h.calls[3].method, 'PUT');
    assert.equal(h.calls[3].headers['If-Match'], '"v2"');
  });

  test(module + ' refuses missing versions and conflicts', async () => {
    const noVersion = harness(module, [response(200, initial(module))]);
    await noVersion.load(); await noVersion.save();
    assert.equal(noVersion.calls.length, 1, 'no PUT without a version');
    const conflict = harness(module, [response(200, initial(module), '"v1"'), response(412)]);
    await conflict.load(); await conflict.save(); await conflict.save();
    assert.equal(conflict.calls.length, 2, 'conflict blocks subsequent writes');
    assert.ok(conflict.messages.length > 0);
  });

  test(module + ' refuses an overwritten read-back before sending another PUT', async () => {
    const replies = [response(200, initial(module), '"v1"'), response(200)];
    const h = harness(module, replies);
    await h.load(); await h.save();
    replies.push(response(200, '{"changed":true}', '"other"'));
    await h.save(); await h.save();
    assert.equal(h.calls.length, 3, 'only a read-back is allowed after a conflicting change');
    assert.equal(h.calls[2].method || 'GET', 'GET');
  });

  test(module + ' creates after 404 and requires a version on read-back', async () => {
    const replies = [response(404), response(200)];
    const h = harness(module, replies);
    await h.load(); await h.save();
    assert.equal(h.calls[1].method, 'PUT');
    assert.equal(h.calls[1].headers['If-Match'], undefined);
    replies.push(response(200, h.calls[1].body));
    await h.save(); await h.save();
    assert.equal(h.calls.length, 3, 'missing read-back version blocks future writes');
  });
}
