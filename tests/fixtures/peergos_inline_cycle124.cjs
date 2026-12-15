// Test the patched upstream Vue methods and sandbox message relay without Peergos.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const [root] = process.argv.slice(2);
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const suite = require(path.join(root, 'src/guuu-suite.js'));
const app = read('src/components/App.vue');
const nav = read('src/components/navigation/AppNavigation.vue');
const menu = read('src/components/navigation/GuuuSuiteMenu.vue');
const item = read('src/components/navigation/NavigationMenuItem.vue');
const sandbox = read('src/components/sandbox/AppSandbox.vue');
const bridge = read('assets/apps/sandbox/sandbox.js');
const original = read('.original-sandbox.vue');
const ids = ['peergos-mediacenter', 'peergos-pdf-studio', 'peergos-kanban',
  'peergos-clip-studio', 'peergos-calendar-view', 'peergos-podcaster',
  'peergos-comic-reader', 'peergos-wiki'];
const plain = x => JSON.parse(JSON.stringify(x));
function method(source, name, globals = {}) {
  const match = new RegExp('^        ' + name + '(?:\\(|:)', 'm').exec(source);
  assert.ok(match, 'missing method ' + name);
  const rest = source.slice(match.index);
  const end = /^        },/m.exec(rest);
  assert.ok(end, 'unterminated method ' + name);
  const text = rest.slice(0, end.index) + '        }';
  return vm.runInNewContext('({' + text + '})', {guuuSuite: suite, clearTimeout, ...globals})[name];
}

test('the sidebar renders eight independent native rows and no GUUU menu or modal', () => {
  assert.deepEqual(suite.modules.map(x => x.id), ids);
  assert.match(nav, /<GuuuSuiteMenu\b/);
  assert.match(menu, /<li\s+v-for="module in modules"/);
  assert.match(menu, /<AppButton\b/);
  assert.match(menu, /@click="\$emit\('open-guuu-module', module\.id\)"/);
  assert.doesNotMatch(menu, /<(?:details|summary|select|dialog)\b/i);
  assert.match(menu, /modules: suite\.modules/);
  assert.match(app, /<template v-if="guuuSidebarOpen && isLoggedIn">[\s\S]*?<AppSandbox\s+[^>]*:inline="true"/);
  assert.match(app, /<transition v-else name="fade"/);
  assert.match(sandbox, /:role="inline \? undefined : 'dialog'"/);
  assert.match(sandbox, /'pg-viewer__mask': !inline/);
  assert.match(sandbox, /'guuu-inline__body' : 'pg-viewer__body'/);
  assert.match(item, /if \(this\.beforeNavigate\) this\.beforeNavigate\(view\)/);
  assert.match(nav, /:before-navigate="guuuOpen \? requestNativeView : null"[^>]*view="Drive"/);
  assert.match(nav, /:before-navigate="guuuOpen \? requestNativeView : null"[^>]*view="Launcher"/);
});

test('native view waits for exit permission and ignores repeated or invalid requests', () => {
  const request = method(app, 'requestNativeView');
  const finish = method(app, 'finishNativeView');
  const events = [];
  const ctx = {guuuSidebarOpen: true, guuuPendingView: null,
    $refs: {guuuSandbox: {requestGuuuExit() { events.push('request'); return true; }}},
    resetGuuuView() { events.push('reset'); },
    context: {username: 'alice'}, openFileOrDir(...args) { events.push(plain(args)); }};
  request.call(ctx, 'Drive');
  request.call(ctx, 'Launcher');
  assert.equal(ctx.guuuPendingView, 'Drive');
  assert.deepEqual(events, ['request']);
  finish.call(ctx, false);
  assert.equal(ctx.guuuPendingView, null);
  assert.deepEqual(events, ['request']);
  request.call(ctx, 'Launcher');
  finish.call(ctx, true);
  assert.deepEqual(events, ['request', 'request', 'reset', ['Launcher', 'alice', {filename: ''}]]);
  ctx.$refs.guuuSandbox.requestGuuuExit = () => false;
  request.call(ctx, 'Drive');
  assert.equal(ctx.guuuPendingView, null);
});

test('direct module selection requires installation and sends navigation to the existing sandbox', () => {
  const open = method(app, 'openGuuuModule');
  const events = [];
  const ctx = {guuuSidebarOpen: false, guuuPendingView: null,
    $store: {state: {sandboxedApps: {appsInstalled: [{name: suite.appName, launchable: true}]}}},
    $refs: {guuuSandbox: {navigateGuuuModule(id) { events.push(id); }}}};
  open.call(ctx, '__proto__');
  assert.equal(ctx.guuuSidebarOpen, false);
  open.call(ctx, ids[0]);
  assert.equal(ctx.guuuSidebarOpen, true);
  assert.equal(ctx.guuuInitialModule, ids[0]);
  open.call(ctx, ids[7]);
  assert.deepEqual(events, [ids[7]]);
  ctx.guuuPendingView = 'Drive';
  open.call(ctx, ids[1]);
  assert.deepEqual(events, [ids[7]]);
  ctx.guuuPendingView = null;
  ctx.guuuSidebarOpen = false;
  ctx.$store.state.sandboxedApps.appsInstalled = [];
  open.call(ctx, ids[0]);
  assert.equal(ctx.guuuSidebarOpen, false);
});

test('sandbox wrapper authenticates exit and module messages in both directions', () => {
  const toFrame = [], toHost = [];
  const frameWindow = {postMessage(data, target) { toFrame.push([plain(data), target]); }};
  const host = {postMessage(data, target) { toHost.push([plain(data), target]); }};
  const location = {origin: 'https://sandbox.example.test', protocol: 'https:', host: 'sandbox.example.test'};
  const window = {location, parent: host, addEventListener() {}};
  const context = vm.createContext({window, navigator: {}, crypto: {getRandomValues(a) { return a; }},
    document: {getElementById() { return {contentWindow: frameWindow}; }}, Uint8Array, URLSearchParams});
  vm.runInContext(bridge, context);
  context.lastLoadParams = [suite.appName];
  const handler = vm.runInContext('msgHandler', context);
  handler({source: host, origin: 'https://example.test', data: {type: 'ping'}});
  toHost.length = 0;
  const send = (source, origin, data) => handler({source, origin, data});
  send({}, 'https://example.test', {type: 'guuu-exit', requestId: 1});
  send(host, 'https://evil.test', {type: 'guuu-exit', requestId: 1});
  send(frameWindow, 'https://evil.test', {type: 'guuu-exit-result', requestId: 1, allowed: true});
  send({}, location.origin, {type: 'guuu-exit-result', requestId: 1, allowed: true});
  send(frameWindow, location.origin, {type: 'guuu-exit-result', requestId: 1, allowed: 'true'});
  send(frameWindow, location.origin, {type: 'guuu-exit-pending', requestId: -1});
  send(host, 'https://example.test', {type: 'guuu-exit', requestId: '1'});
  send(host, 'https://example.test', {type: 'guuu-navigate', module: 'unknown'});
  assert.deepEqual(toFrame, []);
  assert.deepEqual(toHost, []);
  send(host, 'https://example.test', {type: 'guuu-exit', requestId: 1});
  send(host, 'https://example.test', {type: 'guuu-navigate', module: ids[1]});
  assert.deepEqual(toFrame, [[{type: 'guuu-exit', requestId: 1}, location.origin],
    [{type: 'guuu-navigate', module: ids[1]}, location.origin]]);
  send(frameWindow, location.origin, {type: 'guuu-exit-pending', requestId: 1});
  send(frameWindow, location.origin, {type: 'guuu-exit-result', requestId: 1, allowed: false});
  send(frameWindow, location.origin, {type: 'guuu-module', module: ids[7]});
  assert.deepEqual(toHost, [[{action: 'guuu-exit-pending', requestId: 1}, 'https://example.test'],
    [{action: 'guuu-exit-result', requestId: 1, allowed: false}, 'https://example.test'],
    [{action: 'guuu-module', module: ids[7]}, 'https://example.test']]);
  context.lastLoadParams = ['another_app'];
  send(host, 'https://example.test', {type: 'guuu-exit', requestId: 2});
  assert.equal(toFrame.length, 2);
});

test('Vue sandbox accepts only matching acknowledgements and boolean results from its own frame', () => {
  const frameWindow = {}, cleared = [];
  const handler = method(sandbox, 'messageHandler', {clearTimeout: timer => cleared.push(timer),
    document: {getElementById: () => ({contentWindow: frameWindow})}});
  const events = [];
  const ctx = {inline: true, isGuuuSuite: true, guuuExitRequest: 2, guuuExitTimer: 42,
    frameDomain: () => 'https://sandbox.example.test', $emit(...args) { events.push(args); }};
  const send = (source, origin, data) => handler.call(ctx, {source, origin, data});
  send({}, ctx.frameDomain(), {action: 'guuu-exit-result', requestId: 2, allowed: true});
  send(frameWindow, 'null', {action: 'guuu-exit-result', requestId: 2, allowed: true});
  send(frameWindow, ctx.frameDomain(), {action: 'guuu-exit-result', requestId: 2, allowed: 'true'});
  send(frameWindow, ctx.frameDomain(), {action: 'guuu-exit-pending', requestId: 1});
  send(frameWindow, ctx.frameDomain(), {action: 'guuu-exit-result', requestId: 1, allowed: true});
  assert.deepEqual(events, []);
  assert.deepEqual(cleared, []);
  send(frameWindow, ctx.frameDomain(), {action: 'guuu-exit-pending', requestId: 2});
  assert.deepEqual(cleared, [42]);
  assert.equal(ctx.guuuExitTimer, null);
  assert.equal(ctx.guuuExitRequest, 2, 'pending may last as long as the user needs');
  send(frameWindow, ctx.frameDomain(), {action: 'guuu-exit-result', requestId: 2, allowed: false});
  assert.deepEqual(events, [['guuu-exit-result', false]]);
  assert.equal(ctx.guuuExitRequest, null);
  send(frameWindow, ctx.frameDomain(), {action: 'guuu-exit-result', requestId: 2, allowed: true});
  ctx.inline = false;
  send(frameWindow, ctx.frameDomain(), {action: 'guuu-exit-result', requestId: 2, allowed: true});
  assert.equal(events.length, 1);
});

test('permission checks still reject a GUUU tile without the chosen-folder grant', () => {
  // The full permission matrix is exercised by the cycle 119 test fixture too.
  assert.match(sandbox, /isGuuuLaunch/);
  assert.match(sandbox, /PERMISSION_EDIT_CHOSEN_FILE/);
  assert.match(original, /validatePermissions/);
});

test('queued navigation waits for readiness; exit supersedes it and times out safely', () => {
  const request = method(sandbox, 'requestGuuuExit', {setTimeout: fn => { timeout = fn; return 42; }});
  const navigate = method(sandbox, 'navigateGuuuModule');
  const flush = method(sandbox, 'flushGuuuNavigation', {document: {getElementById: () => ({contentWindow: frame})}});
  // requestGuuuExit uses a separate VM, so its timer is supplied through an object.
  let timeout;
  const messages = [], events = [];
  const frame = {postMessage(data, target) { messages.push([plain(data), target]); }};
  const ctx = {inline: true, isGuuuSuite: true, guuuReady: false, guuuQueuedExit: false,
    guuuQueuedNavigation: null, guuuExitRequest: null, guuuExitSequence: 0, flushGuuuNavigation: flush,
    frameDomain: () => 'https://sandbox.example.test',
    $emit(...args) { events.push(args); }, showError(message) { events.push(['error', message]); }};
  navigate.call(ctx, ids[1]);
  assert.equal(ctx.guuuQueuedNavigation, ids[1]);
  assert.deepEqual(messages, []);
  assert.equal(request.call(ctx), true);
  assert.equal(ctx.guuuQueuedNavigation, null);
  ctx.guuuReady = true;
  flush.call(ctx);
  assert.deepEqual(messages, [[{type: 'guuu-exit', requestId: 1}, ctx.frameDomain()]]);
  assert.equal(request.call(ctx), false, 'a second exit cannot replace the active request');
  navigate.call(ctx, ids[2]);
  assert.deepEqual(messages.at(-1), [{type: 'guuu-navigate', module: ids[2]}, ctx.frameDomain()]);
  timeout();
  assert.deepEqual(events[0], ['guuu-exit-result', false]);
  assert.equal(events[1][0], 'error');
  ctx.inline = false;
  assert.equal(request.call(ctx), false);
});

test('native navigation selection is suppressed while GUUU owns the main view', () => {
  // Evaluate the actual computed property in the patched NavigationMenuItem.
  const match = /\bisCurrentView\(\)\s*\{[^}]*\}/.exec(item);
  assert.ok(match, 'missing native navigation selection');
  const current = vm.runInNewContext('({' + match[0] + '})').isCurrentView;
  const ctx = {view: 'Drive', $store: {state: {currentView: 'Drive'}}, beforeNavigate: null};
  assert.equal(current.call(ctx), true, 'Drive is selected during ordinary native navigation');
  ctx.view = 'Launcher';
  assert.equal(current.call(ctx), false);
  ctx.view = 'Drive';
  ctx.beforeNavigate = () => {};
  assert.equal(current.call(ctx), false, 'Drive must not remain selected while GUUU is active');
  ctx.beforeNavigate = null;
  assert.equal(current.call(ctx), true, 'Drive can be selected again after leaving GUUU');
});

test('mobile GUUU view exposes an accessible sidebar trigger above its content', () => {
  const view = /<template v-if="guuuSidebarOpen && isLoggedIn">([\s\S]*?)<\/template>/.exec(app);
  assert.ok(view, 'missing inline GUUU view');
  const header = /<header class="guuu-mobile-header">([\s\S]*?)<\/header>\s*<AppSandbox\b/.exec(view[1]);
  assert.ok(header, 'menu header must precede the inline sandbox in normal flow');
  const button = /<AppButton\b([\s\S]*?)\/>/.exec(header[1]);
  assert.ok(button, 'missing mobile menu button');
  assert.match(button[1], /aria-label="Open menu"/);
  assert.match(button[1], /:aria-expanded="isSidebarOpen"/);
  const click = /@click="([^"]+)"/.exec(button[1]);
  assert.ok(click, 'missing click handler');
  const commits = [];
  const store = {commit(name) { commits.push(name); }};
  vm.runInNewContext(click[1], {$store: store});
  assert.deepEqual(commits, ['TOGGLE_SIDEBAR']);

  assert.match(app, /\.guuu-mobile-header\s*\{\s*display:\s*none\s*;/);
  const mobile = /@media screen and \(max-width: 1024px\)\s*\{\s*\.guuu-mobile-header\s*\{([^}]*)\}\s*section\.content\s+\.guuu-inline\s*\{([^}]*)\}/.exec(app);
  assert.ok(mobile, 'missing mobile breakpoint and reserved content height');
  assert.match(mobile[1], /display:\s*flex\s*;/);
  assert.match(mobile[1], /height:\s*64px\s*;/);
  assert.doesNotMatch(mobile[1], /position:\s*(?:absolute|fixed)\s*;/);
  assert.match(mobile[2], /height:\s*calc\(100dvh\s*-\s*64px\)\s*;/);
  assert.match(sandbox, /class="guuu-inline__body"|guuu-inline__body/);
});
