const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const repoRoot = path.resolve(__dirname, '..');
const moduleMap = require(path.join(repoRoot, 'peergos-guuu-suite/assets/js/modules.js'));
const MEDIA_CENTER = 'peergos-mediacenter';
const PDF_STUDIO = 'peergos-pdf-studio';
const KANBAN = 'peergos-kanban';
const CLIP_STUDIO = 'peergos-clip-studio';
const AGENDA = 'peergos-calendar-view';
const PODCASTER = 'peergos-podcaster';
const COMIC_READER = 'peergos-comic-reader';
const WIKI = 'peergos-wiki';

test('suite module map lists all eight modules once and routes ordinary contexts', () => {
  const expected = [MEDIA_CENTER, PDF_STUDIO, KANBAN, CLIP_STUDIO, AGENDA, PODCASTER, COMIC_READER, WIKI];
  assert.deepEqual([...moduleMap.modules].map((entry) => entry.id).sort(), [...expected].sort());

  const landing = moduleMap.routeContext('');
  assert.equal(landing.kind, 'landing');
  assert.equal(landing.modules.length, 0);

  for (const [file, moduleId] of [
    ['/alice/docs/report.pdf', PDF_STUDIO],
    ['/alice/notes/today.ics', AGENDA],
    ['/alice/projects/board.kanban', KANBAN],
    ['/alice/notes/readme.MD', WIKI],
    ['/alice/comics/issue.cbz', COMIC_READER],
    ['/alice/audio/book.m4b', PODCASTER],
    ['/alice/video/source.avi', CLIP_STUDIO],
  ]) {
    const context = moduleMap.routeContext(`?path=${encodeURIComponent(file)}`);
    assert.equal(context.kind, 'direct', file);
    assert.deepEqual(context.modules, [moduleId], file);
    assert.equal(context.path, file, 'Peergos path is preserved as context, not used as a URL path');
  }
});

test('landing shell renders all eight tool cards to match navigation and count', () => {
  class FakeElement {
    constructor(tag = 'div') {
      this.tagName = tag;
      this.children = [];
      this.dataset = {};
      this.attributes = new Map();
      this.listeners = new Map();
      this.classList = { toggle() {}, add() {}, remove() {} };
      this.textContent = '';
      this.hidden = false;
    }
    addEventListener(type, handler) { this.listeners.set(type, handler); }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = [...children]; }
    setAttribute(name, value) { this.attributes.set(name, value); }
    removeAttribute(name) { this.attributes.delete(name); }
    querySelectorAll() { return []; }
  }

  const elements = new Map();
  const document = {
    baseURI: 'https://suite.example.test/',
    querySelector(selector) {
      if (!elements.has(selector)) elements.set(selector, new FakeElement());
      return elements.get(selector);
    },
    createElement(tag) { return new FakeElement(tag); },
  };
  const window = { GUUUModules: moduleMap, location: { search: '' }, confirm: () => false };
  const source = fs.readFileSync(path.join(repoRoot, 'peergos-guuu-suite/assets/js/app.js'), 'utf8');
  vm.runInNewContext(source, { window, document, URL, URLSearchParams });

  const cards = elements.get('#module-cards').children;
  assert.equal(cards.length, 8);
  assert.deepEqual(cards.map((card) => card.dataset.moduleId).sort(), moduleMap.modules.map((entry) => entry.id).sort());
  assert.equal(elements.get('#tool-count').textContent, '8 outils');
  assert.equal(elements.get('#module-nav').children.length, 8);
});

test('file extensions shared by modules present an explicit chooser', () => {
  for (const file of ['/alice/video/movie.mp4', '/alice/video/movie.mkv']) {
    const context = moduleMap.routeContext(`?path=${encodeURIComponent(file)}`);
    assert.equal(context.kind, 'choice', file);
    assert.deepEqual(new Set(context.modules), new Set([MEDIA_CENTER, CLIP_STUDIO]));
  }

  for (const file of ['/alice/audio/track.mp3', '/alice/audio/track.m4a', '/alice/audio/track.ogg']) {
    const context = moduleMap.routeContext(`?path=${encodeURIComponent(file)}`);
    assert.equal(context.kind, 'choice', file);
    assert.deepEqual(new Set(context.modules), new Set([MEDIA_CENTER, PODCASTER]));
  }
});

test('folder, unknown-file, and launch query contexts are explicit and safely forwarded', () => {
  const folder = moduleMap.routeContext('?path=%2Falice%2FMedia%2F&theme=light&lang=fr-CA');
  assert.equal(folder.kind, 'choice');
  assert.equal(folder.path, '/alice/Media/');
  assert.equal(folder.theme, 'light');
  assert.equal(folder.lang, 'fr-CA');
  assert.ok(folder.modules.includes(MEDIA_CENTER));
  assert.ok(folder.modules.includes(CLIP_STUDIO));
  assert.ok(folder.modules.includes(WIKI));
  assert.ok(!folder.modules.includes(PDF_STUDIO));
  assert.ok(!folder.modules.includes(KANBAN));

  const unknown = moduleMap.routeContext('?path=%2Falice%2Ffile.unknown');
  assert.equal(unknown.kind, 'unsupported');
  assert.deepEqual(unknown.modules, []);
  const genericText = moduleMap.routeContext('?path=%2Falice%2Fnotes%2Fplain.txt');
  assert.equal(genericText.kind, 'unsupported', 'generic Peergos text association does not guess the Markdown editor');
  assert.deepEqual(genericText.modules, []);

  const context = moduleMap.routeContext(
    `?path=${encodeURIComponent('/alice/Media/a b#1.mp4')}&theme=dark&lang=fr&returnTo=https%3A%2F%2Fattacker.invalid%2F`
  );
  const url = new URL(moduleMap.moduleUrl(MEDIA_CENTER, context, 'https://suite.example.test/'));
  assert.equal(url.origin, 'https://suite.example.test');
  assert.equal(url.pathname, `/modules/${MEDIA_CENTER}/assets/index.html`);
  assert.equal(url.searchParams.get('path'), '/alice/Media/a b#1.mp4');
  assert.equal(url.searchParams.get('theme'), 'dark');
  assert.equal(url.searchParams.get('lang'), 'fr');
  assert.equal(url.searchParams.has('returnTo'), false, 'unrecognized launch parameters are not propagated');

  const previewUrl = new URL(moduleMap.moduleUrl(MEDIA_CENTER, context, 'http://127.0.0.1:18889/suite/'));
  assert.equal(previewUrl.origin, 'http://127.0.0.1:18889');
  assert.equal(previewUrl.pathname, `/suite/modules/${MEDIA_CENTER}/assets/index.html`);

  const mediaContext = moduleMap.routeContext(`?path=${encodeURIComponent('/alice/Media/clip.mp4')}`);
  const unrelatedContext = moduleMap.contextForModule(KANBAN, mediaContext);
  assert.equal(unrelatedContext.path, null);
  const unrelatedModuleUrl = new URL(moduleMap.moduleUrl(KANBAN, unrelatedContext, 'https://suite.example.test/'));
  assert.equal(unrelatedModuleUrl.searchParams.has('path'), false, 'a context path is sent only to its matching tools');
  const protectedModuleUrl = new URL(moduleMap.moduleUrl(KANBAN, mediaContext, 'https://suite.example.test/'));
  assert.equal(protectedModuleUrl.searchParams.has('path'), false, 'moduleUrl independently filters an unrelated route object');
  const folderContext = moduleMap.contextForModule(KANBAN, folder);
  assert.equal(folderContext.path, null);
  const folderModuleUrl = new URL(moduleMap.moduleUrl(KANBAN, folderContext, 'https://suite.example.test/'));
  assert.equal(folderModuleUrl.searchParams.has('path'), false, 'non-folder actions never receive a folder context');
  const protectedFolderUrl = new URL(moduleMap.moduleUrl(KANBAN, folder, 'https://suite.example.test/'));
  assert.equal(protectedFolderUrl.searchParams.has('path'), false);
  const fallbackContext = moduleMap.contextForModule(MEDIA_CENTER, unknown);
  assert.equal(fallbackContext.path, null);
  const fallbackUrl = new URL(moduleMap.moduleUrl(MEDIA_CENTER, fallbackContext, 'https://suite.example.test/'));
  assert.equal(fallbackUrl.searchParams.has('path'), false, 'unknown files cannot be opened through a guessed path');
  const protectedFallbackUrl = new URL(moduleMap.moduleUrl(MEDIA_CENTER, unknown, 'https://suite.example.test/'));
  assert.equal(protectedFallbackUrl.searchParams.has('path'), false);
  const plainTextFallback = new URL(moduleMap.moduleUrl(MEDIA_CENTER, genericText, 'https://suite.example.test/'));
  assert.equal(plainTextFallback.searchParams.has('path'), false, 'unknown text files are not leaked as an editor path');
});

test('shell asks the Media Center guard before changing its active module', async () => {
  const actions = [];
  const allow = await moduleMap.requestModuleChange(
    MEDIA_CENTER,
    { MediaCenterUploadNavigation: { navigateFromShell: async (action) => { actions.push('guard'); action(); return true; } } },
    () => actions.push('change'),
  );
  assert.equal(allow, true);
  assert.deepEqual(actions, ['guard', 'change']);

  const canceledActions = [];
  const canceled = await moduleMap.requestModuleChange(
    MEDIA_CENTER,
    { MediaCenterUploadNavigation: { navigateFromShell: async () => false } },
    () => canceledActions.push('change'),
  );
  assert.equal(canceled, false);
  assert.deepEqual(canceledActions, []);

  const missingGuardActions = [];
  assert.equal(await moduleMap.requestModuleChange(MEDIA_CENTER, {}, () => missingGuardActions.push('change')), false);
  assert.deepEqual(missingGuardActions, [], 'a missing transfer guard fails closed');
});

test('shell guards Wiki edits and temporary PDF/Clip results before switching', async () => {
  const wikiActions = [];
  assert.equal(await moduleMap.requestModuleChange(
    WIKI,
    { GUUUModuleLifecycle: { navigateFromShell: async (action) => { wikiActions.push('guard'); action(); return true; } } },
    () => wikiActions.push('change'),
  ), true);
  assert.deepEqual(wikiActions, ['guard', 'change']);

  for (const moduleId of [PDF_STUDIO, CLIP_STUDIO]) {
    const canceledActions = [];
    assert.equal(await moduleMap.requestModuleChange(moduleId, {}, () => canceledActions.push('change'), () => false), false);
    assert.deepEqual(canceledActions, [], `${moduleId} can cancel before transient results are discarded`);

    const approvedActions = [];
    assert.equal(await moduleMap.requestModuleChange(moduleId, {}, () => approvedActions.push('change'), () => true), true);
    assert.deepEqual(approvedActions, ['change'], `${moduleId} changes module only once after approval`);
  }
});

function makeUploadGuardHarness({ confirm = true } = {}) {
  const listeners = new Map();
  const timers = new Map();
  const actions = { confirms: 0, stops: 0, switched: 0 };
  const items = [
    { status: 'uploading', offset: 1024, relativePath: 'Films/current.mkv' },
    { status: 'queued', offset: 0, relativePath: 'Films/next.mkv' },
  ];
  const state = { running: true };
  let nextTimer = 1;

  const menu = { addEventListener() {} };
  const backButton = { addEventListener() {} };
  const nav = {
    attributes: new Map(),
    querySelector(selector) {
      if (selector === '.global-app-menu') return menu;
      if (selector === '[data-global-back]') return backButton;
      return null;
    },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { height: 48 }; },
    getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; },
    setAttribute(name, value) { this.attributes.set(name, value); },
    removeAttribute(name) { this.attributes.delete(name); },
  };
  const document = {
    referrer: '',
    documentElement: { style: { setProperty() {} } },
    querySelector(selector) { return selector === '[data-global-nav]' ? nav : null; },
  };
  const window = {
    location: { origin: 'https://suite.example.test', href: 'https://suite.example.test/' },
    history: { length: 1, back() {} },
    addEventListener(type, callback) { listeners.set(type, callback); },
    setTimeout(callback) { const id = nextTimer++; timers.set(id, callback); return id; },
    clearTimeout(id) { timers.delete(id); },
    confirm() { actions.confirms += 1; return confirm; },
  };
  const source = fs.readFileSync(path.join(repoRoot, 'peergos-mediacenter/assets/js/global-nav.js'), 'utf8');
  vm.runInNewContext(source, { window, document, URL, setTimeout: window.setTimeout, clearTimeout: window.clearTimeout });
  const guard = window.MediaCenterNavigationGuard.createUploadNavigationGuard({
    getQueue: () => ({
      getItems: () => items,
      getState: () => state,
      async stopAfterCurrentFile() {
        actions.stops += 1;
        state.running = false;
        items[0].status = 'done';
      },
    }),
    confirm: () => window.confirm(),
  });
  window.MediaCenterUploadNavigation = guard;
  return { actions, listeners, timers, window, guard };
}

test('Media Center shell navigation waits for the current file and arms one beforeunload bypass', async () => {
  const harness = makeUploadGuardHarness();
  const changed = await moduleMap.requestModuleChange(
    MEDIA_CENTER,
    harness.window,
    () => { harness.actions.switched += 1; },
  );
  assert.equal(changed, true);
  assert.equal(harness.actions.stops, 1);
  assert.equal(harness.actions.switched, 1);
  assert.equal(harness.actions.confirms, 1, 'leaving the active upload requires one explicit confirmation');

  const beforeunload = harness.listeners.get('beforeunload');
  assert.equal(typeof beforeunload, 'function');
  let prevented = false;
  beforeunload({ preventDefault() { prevented = true; }, returnValue: undefined });
  assert.equal(prevented, false, 'the approved shell switch does not show a second browser confirmation');
  assert.equal(harness.actions.confirms, 1);

  const expiryHarness = makeUploadGuardHarness();
  assert.equal(await moduleMap.requestModuleChange(
    MEDIA_CENTER,
    expiryHarness.window,
    () => { expiryHarness.actions.switched += 1; },
  ), true);
  const expireApproval = [...expiryHarness.timers.values()].at(-1);
  assert.equal(typeof expireApproval, 'function', 'the approval token has a bounded lifetime');
  expireApproval();
  let expiredPrevented = false;
  expiryHarness.listeners.get('beforeunload')({
    preventDefault() { expiredPrevented = true; },
    returnValue: undefined,
  });
  assert.equal(expiredPrevented, true, 'an expired bypass restores warnings for queued files');
});

test('canceling a Media Center shell change leaves the upload and active module untouched', async () => {
  const harness = makeUploadGuardHarness({ confirm: false });
  const changed = await moduleMap.requestModuleChange(
    MEDIA_CENTER,
    harness.window,
    () => { harness.actions.switched += 1; },
  );
  assert.equal(changed, false);
  assert.equal(harness.actions.stops, 0);
  assert.equal(harness.actions.switched, 0);
  assert.equal(harness.actions.confirms, 1);
});

function makeWikiLifecycleHarness({ confirm = true } = {}) {
  const listeners = new Map();
  const timers = new Map();
  const elements = new Map();
  const actions = { confirms: 0 };
  let nextTimer = 1;

  class FakeNode {
    constructor(name = 'node') {
      this.name = name;
      this.attributes = new Map();
      this.listeners = new Map();
      this.dataset = {};
      this.children = [];
      this.disabled = false;
      this.value = '';
      this.textContent = '';
      this.className = '';
    }
    addEventListener(type, callback) { this.listeners.set(type, callback); }
    setAttribute(name, value) { this.attributes.set(name, value); }
    removeAttribute(name) { this.attributes.delete(name); }
    append(node) { this.children.push(node); }
    replaceChildren(...nodes) { this.children = [...nodes]; }
  }

  const document = {
    documentElement: { lang: '' },
    querySelector(selector) {
      if (!elements.has(selector)) elements.set(selector, new FakeNode(selector));
      return elements.get(selector);
    },
    createElement(tag) { return new FakeNode(tag); },
    createTextNode(value) { const node = new FakeNode('#text'); node.textContent = String(value); return node; },
    addEventListener(type, callback) { listeners.set(`document:${type}`, callback); },
  };
  const window = {
    confirm() { actions.confirms += 1; return confirm; },
    addEventListener(type, callback) { listeners.set(type, callback); },
    setTimeout(callback) { const id = nextTimer++; timers.set(id, callback); return id; },
    clearTimeout(id) { timers.delete(id); },
  };
  const sandbox = {
    window,
    document,
    navigator: { language: 'fr', deviceMemory: 8 },
    location: { search: '' },
    URLSearchParams,
    AbortController,
    fetch: () => new Promise(() => {}),
    setTimeout: window.setTimeout,
    clearTimeout: window.clearTimeout,
  };
  const source = fs.readFileSync(path.join(repoRoot, 'peergos-wiki/assets/js/app.js'), 'utf8');
  vm.runInNewContext(source, sandbox);
  assert.equal(typeof window.GUUUModuleLifecycleFactory, 'function', 'the real Wiki app exposes its lifecycle factory');
  const ready = listeners.get('document:DOMContentLoaded');
  assert.equal(typeof ready, 'function');
  ready(); // the synthetic grants request stays pending; no real API/network is used
  const markdown = document.querySelector('#markdown');
  markdown.value = '# Unsaved draft';
  const onInput = markdown.listeners.get('input');
  assert.equal(typeof onInput, 'function');
  onInput({});
  return { actions, document, listeners, timers, window };
}

test('Wiki shell lifecycle protects dirty edits and consumes exactly one approved beforeunload', async () => {
  const canceledHarness = makeWikiLifecycleHarness({ confirm: false });
  const canceledActions = [];
  const canceled = await moduleMap.requestModuleChange(
    WIKI,
    canceledHarness.window,
    () => canceledActions.push('change'),
  );
  assert.equal(canceled, false);
  assert.deepEqual(canceledActions, []);
  assert.equal(canceledHarness.actions.confirms, 1);

  const canceledUnload = { prevented: false, preventDefault() { this.prevented = true; }, returnValue: undefined };
  canceledHarness.listeners.get('beforeunload')(canceledUnload);
  assert.equal(canceledUnload.prevented, true, 'canceling module navigation keeps the dirty-document warning armed');

  const allowedHarness = makeWikiLifecycleHarness({ confirm: true });
  const allowedActions = [];
  const allowed = await moduleMap.requestModuleChange(
    WIKI,
    allowedHarness.window,
    () => allowedActions.push('change'),
  );
  assert.equal(allowed, true);
  assert.deepEqual(allowedActions, ['change']);
  assert.equal(allowedHarness.actions.confirms, 1, 'dirty edits require one confirmation');

  const beforeunload = allowedHarness.listeners.get('beforeunload');
  const approvedUnload = { prevented: false, preventDefault() { this.prevented = true; }, returnValue: undefined };
  beforeunload(approvedUnload);
  assert.equal(approvedUnload.prevented, false, 'the approved shell switch suppresses the immediate unload prompt');
  assert.equal(allowedHarness.actions.confirms, 1, 'the one-shot bypass prevents a second prompt');

  const expiredHarness = makeWikiLifecycleHarness({ confirm: true });
  assert.equal(await moduleMap.requestModuleChange(
    WIKI,
    expiredHarness.window,
    () => {},
  ), true);
  const expireApproval = [...expiredHarness.timers.values()].at(-1);
  assert.equal(typeof expireApproval, 'function');
  expireApproval();
  const laterUnload = { prevented: false, preventDefault() { this.prevented = true; }, returnValue: undefined };
  expiredHarness.listeners.get('beforeunload')(laterUnload);
  assert.equal(laterUnload.prevented, true, 'the bypass expires and cannot hide later dirty state');
});

