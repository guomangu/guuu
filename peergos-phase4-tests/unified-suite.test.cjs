const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const repoRoot = path.resolve(__dirname, '..');
const moduleMap = require(path.join(repoRoot, 'peergos-guuu-suite/assets/js/modules.js'));
const MEDIA_CENTER = 'peergos-mediacenter';
const COMIC_READER = 'peergos-comic-reader';
const RETIRED = ['peergos-pdf-studio', 'peergos-kanban', 'peergos-clip-studio',
  'peergos-calendar-view', 'peergos-podcaster', 'peergos-wiki'];

test('native menu accepts only one exact allowlisted module ID', () => {
  for (const { id } of moduleMap.modules) {
    assert.equal(moduleMap.requestedModule(`?module=${id}&theme=&lang=fr`), id);
  }
  for (const query of ['', '?module=', '?module=unknown', '?module=PEERGOS-WIKI',
    '?module=peergos-wiki&module=peergos-wiki', '?module=https%3A%2F%2Fexample.test', '?module=..%2Fpeergos-wiki']) {
    assert.equal(moduleMap.requestedModule(query), null, query);
  }
});

test('native menu selection preserves safe context without forwarding arbitrary parameters', () => {
  const pgi = '0123456789abcdef0123456789abcdef';
  const search = `?module=${MEDIA_CENTER}&path=${encodeURIComponent('/alice/movie.mp4')}&theme=&lang=fr&pgi=${pgi}&redirect=https%3A%2F%2Fother.test`;
  const id = moduleMap.requestedModule(search);
  const route = moduleMap.routeContext(search);
  const url = new URL(moduleMap.moduleUrl(id, route, `https://suite.example.test/index.html${search}`));
  assert.equal(url.origin, 'https://suite.example.test');
  assert.equal(url.searchParams.get('path'), '/alice/movie.mp4');
  assert.equal(url.searchParams.get('theme'), '');
  assert.equal(url.searchParams.get('lang'), 'fr');
  assert.equal(url.searchParams.get('pgi'), pgi);
  assert.equal(url.searchParams.has('module'), false);
  assert.equal(url.searchParams.has('redirect'), false);
  const other = new URL(moduleMap.moduleUrl(COMIC_READER, route, `https://suite.example.test/index.html${search}`));
  assert.equal(other.searchParams.has('path'), false, 'unrelated modules never receive the path');
});

test('suite themes honor Peergos settings and system preference', () => {
  assert.equal(moduleMap.resolveTheme('dark-mode', false), 'dark');
  assert.equal(moduleMap.resolveTheme('', true), 'light');
  assert.equal(moduleMap.resolveTheme('light-mode', true), 'light');
  assert.equal(moduleMap.resolveTheme(null, true), 'dark');
  assert.equal(moduleMap.resolveTheme(null, false), 'light');
  const lightRoute = moduleMap.routeContext('?theme=');
  const lightUrl = new URL(moduleMap.moduleUrl(MEDIA_CENTER, moduleMap.contextForModule(MEDIA_CENTER, lightRoute), 'https://suite.example.test/'));
  assert.equal(lightUrl.searchParams.has('theme'), true);
  assert.equal(lightUrl.searchParams.get('theme'), '');
});

test('shell theme tokens provide accessible text and focus contrast', () => {
  const css = fs.readFileSync(path.join(repoRoot, 'peergos-guuu-suite/assets/css/app.css'), 'utf8');
  const tokens = (rule) => Object.fromEntries([...rule.matchAll(/--([\w-]+):\s*(#[\da-f]{6});/gi)].map((match) => [match[1], match[2]]));
  const dark = tokens(css.match(/:root\s*\{([^}]+)\}/)[1]);
  const light = tokens(css.match(/:root\[data-theme="light"\]\s*\{([^}]+)\}/)[1]);
  const luminance = (hex) => {
    const rgb = hex.slice(1).match(/../g).map((part) => parseInt(part, 16) / 255)
      .map((value) => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
    return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
  };
  const contrast = (a, b) => {
    const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (values[0] + .05) / (values[1] + .05);
  };
  for (const theme of [dark, light]) {
    for (const foreground of ['text', 'muted', 'accent', 'focus']) {
      assert.ok(contrast(theme[foreground], theme.surface) >= 4.5, `${foreground} on ${theme.surface}`);
    }
  }
  assert.match(css, /button:focus-visible, a:focus-visible, iframe:focus-visible/);
  assert.match(css, /\[data-theme="light"\] \.navigation-confirm/);
});

test('browser factory resolves its own base and rejects external module origins', () => {
  const sandbox = {
    URL, URLSearchParams,
    document: { baseURI: 'https://suite.example.test/assets/index.html' },
    location: { origin: 'https://suite.example.test' },
  };
  const source = fs.readFileSync(path.join(repoRoot, 'peergos-guuu-suite/assets/js/modules.js'), 'utf8');
  vm.runInNewContext(source, sandbox);
  const api = sandbox.GUUUModules;
  assert.equal(new URL(api.moduleUrl(MEDIA_CENTER)).pathname, `/assets/modules/${MEDIA_CENTER}/assets/index.html`);
  assert.throws(() => api.moduleUrl(MEDIA_CENTER, {}, 'https://other.example.test/'), /suite origin/);
});

test('module load verification rejects error pages, unexpected paths and other origins', () => {
  const origin = 'https://suite.example.test';
  const expected = `${origin}/assets/modules/${MEDIA_CENTER}/assets/index.html`;
  assert.equal(moduleMap.isExpectedModuleDocument(`${expected}?theme=dark`, expected, true, origin), true);
  assert.equal(moduleMap.isExpectedModuleDocument(expected, expected, false, origin), false, 'a 404 can retain the requested URL');
  assert.equal(moduleMap.isExpectedModuleDocument(`${origin}/404.html`, expected, true, origin), false);
  assert.equal(moduleMap.isExpectedModuleDocument(expected.replace('suite.example.test', 'other.example.test'), expected, true, origin), false);
  assert.equal(moduleMap.isExpectedModuleDocument('about:blank', expected, true, origin), false);
});

test('module URLs resolve from root, index and preview directories', () => {
  for (const [base, prefix] of [
    ['https://suite.example.test/', '/'],
    ['https://suite.example.test/index.html?theme=dark', '/'],
    ['https://suite.example.test/suite/', '/suite/'],
    ['https://suite.example.test/suite/index.html#home', '/suite/'],
  ]) {
    assert.equal(new URL(moduleMap.moduleUrl(MEDIA_CENTER, {}, base)).pathname, `${prefix}modules/${MEDIA_CENTER}/assets/index.html`);
  }
  const ambiguous = moduleMap.routeContext('?path=%2Falice%2Fnotes%2FREADME');
  assert.equal(ambiguous.contextKind, 'launch');
  assert.equal(moduleMap.contextForModule(COMIC_READER, ambiguous).path, null, 'an extensionless file is never assumed to be a writable folder');
});

test('launcher paths require an explicit file or folder choice, including dotted folders', () => {
  for (const path of ['/alice/Mon dossier', '/alice/Photos.2025', '/alice/notes.md']) {
    const launch = moduleMap.routeContext(`?path=${encodeURIComponent(path)}&theme=&lang=fr`);
    assert.equal(launch.kind, 'choice');
    assert.equal(launch.contextKind, 'launch');
    assert.equal(moduleMap.contextForModule(MEDIA_CENTER, launch).path, null);
    const folder = moduleMap.folderContext(launch);
    assert.deepEqual(folder.modules, [MEDIA_CENTER]);
    assert.equal(moduleMap.contextForModule(MEDIA_CENTER, folder).path, `${path}/`);
    assert.equal(moduleMap.contextForModule(COMIC_READER, folder).path, null);
    assert.equal(folder.theme, '');
    assert.equal(folder.lang, 'fr');
  }
  for (const path of ['/alice/../secret', '//other/path', '/alice//file', '/alice/evil\\file']) {
    const launch = moduleMap.routeContext(`?path=${encodeURIComponent(path)}`);
    assert.equal(launch.contextKind, 'invalid');
    assert.equal(launch.path, null);
    assert.throws(() => moduleMap.folderContext(launch), /Invalid/);
  }
});

test('shell never opens a launch path before a user selects an tool or folder', () => {
  const source = fs.readFileSync(path.join(repoRoot, 'peergos-guuu-suite/assets/js/app.js'), 'utf8');
  for (const path of ['/alice/Mon dossier', '/alice/Photos.2025', '/alice/notes.md']) {
    const elements = new Map();
    class Element {
      constructor() { this.children = []; this.dataset = {}; this.listeners = new Map(); this.classList = { toggle() {}, add() {}, remove() {} }; }
      addEventListener(type, callback) { this.listeners.set(type, callback); }
      emit(type) { this.listeners.get(type)?.({ preventDefault() {} }); }
      append(...nodes) { this.children.push(...nodes); }
      replaceChildren(...nodes) { this.children = nodes; }
      querySelectorAll() { return this.children; }
      setAttribute() {}
      removeAttribute() {}
      focus() {}
    }
    const document = {
      baseURI: 'https://suite.example.test/index.html?pgi=0123456789abcdef0123456789abcdef',
      documentElement: { dataset: {} },
      querySelector(selector) { if (!elements.has(selector)) elements.set(selector, new Element()); return elements.get(selector); },
      createElement() { return new Element(); },
    };
    const window = { GUUUModules: moduleMap, location: { origin: 'https://suite.example.test', search: `?path=${encodeURIComponent(path)}&theme=&lang=fr` } };
    vm.runInNewContext(source, { window, document, URL, URLSearchParams });
    const get = (selector) => document.querySelector(selector);
    const frame = get('#module-frame');
    assert.equal(frame.src, undefined, 'no automatic file read or navigation');
    get('#use-folder').emit('click');
    assert.equal(frame.src, undefined, 'choosing folder mode does not open a module');
    const cards = get('#module-cards').children;
    assert.deepEqual(cards.map((card) => card.dataset.moduleId).sort(), [MEDIA_CENTER]);
    cards.find((card) => card.dataset.moduleId === MEDIA_CENTER).emit('click');
    const url = new URL(frame.src);
    assert.equal(url.searchParams.get('path'), `${path}/`);
    assert.equal(url.searchParams.get('theme'), '');
    assert.equal(url.searchParams.get('pgi'), '0123456789abcdef0123456789abcdef');
  }
});

test('only a valid Peergos sandbox identifier is forwarded to a same-origin module', () => {
  const pgi = 'aB0123456789abcdef0123456789ABCD';
  const url = new URL(moduleMap.moduleUrl(MEDIA_CENTER, { path: '/notes/a.pdf', pgi: 'ignored' },
    `https://suite.example.test/index.html?pgi=${pgi}&other=private`));
  assert.equal(url.searchParams.get('pgi'), pgi);
  assert.equal(url.searchParams.has('other'), false);
  assert.equal(url.searchParams.get('path'), '/notes/a.pdf');
  for (const query of ['pgi=invalid', `pgi=${pgi}&pgi=${pgi}`, 'pgi=']) {
    assert.throws(() => moduleMap.moduleUrl(MEDIA_CENTER, {}, `https://suite.example.test/index.html?${query}`), /sandbox identifier/);
  }
});

test('shell dialog cancels, restores focus, prevents concurrent changes and retries missing modules', async () => {
  const elements = new Map();
  let document;
  class Element {
    constructor() {
      this.children = [];
      this.dataset = {};
      this.listeners = new Map();
      this.attributes = new Map();
      this.classList = { toggle() {}, add() {}, remove() {} };
      this.isConnected = true;
      this.open = false;
    }
    addEventListener(type, callback) { this.listeners.set(type, callback); }
    emit(type, event = {}) { this.listeners.get(type)?.(event); }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes; }
    querySelectorAll() { return this.children; }
    setAttribute(name, value) { this.attributes.set(name, value); }
    removeAttribute(name) { this.attributes.delete(name); }
    focus() { document.activeElement = this; }
    showModal() { this.open = true; }
    close() { this.open = false; }
  }
  document = {
    baseURI: 'https://suite.example.test/index.html?module=peergos-mediacenter',
    querySelector(selector) {
      if (!elements.has(selector)) elements.set(selector, new Element());
      return elements.get(selector);
    },
    createElement() { return new Element(); },
  };
  const messages = [];
  const windowEvents = new Map();
  const parent = { postMessage(message, origin) { messages.push({ message, origin }); } };
  const window = {
    GUUUModules: moduleMap, location: { search: '?module=peergos-mediacenter', origin: 'https://suite.example.test' }, parent,
    addEventListener(type, callback) { windowEvents.set(type, callback); },
  };
  const source = fs.readFileSync(path.join(repoRoot, 'peergos-guuu-suite/assets/js/app.js'), 'utf8');
  vm.runInNewContext(source, { window, document, URL, URLSearchParams });
  const get = (selector) => document.querySelector(selector);
  const nav = get('#module-nav').children;
  const button = (id) => nav.find((item) => item.dataset.moduleId === id);
  const frame = get('#module-frame');
  const doc = (marker) => ({
    location: { href: frame.src },
    querySelector() { return marker ? { remove() {} } : null; },
    documentElement: { style: { setProperty() {} } },
  });
  button(MEDIA_CENTER).focus();
  assert.ok(frame.src.includes(MEDIA_CENTER), 'native menu opens the requested module');
  frame.contentWindow = { MediaCenterUploadNavigation: { async navigateFromShell(action, ask) {
    if (!await ask('Un transfert est en cours. Continuer ?')) return false;
    action();
    return true;
  } } };
  frame.contentDocument = doc(true);
  frame.emit('load');
  assert.equal(messages.at(-1).message.module, MEDIA_CENTER);
  assert.equal(messages.at(-1).origin, 'https://suite.example.test');
  const receive = windowEvents.get('message');
  await receive({ source: {}, origin: 'https://suite.example.test', data: { type: 'guuu-navigate', module: COMIC_READER } });
  await receive({ source: parent, origin: 'https://evil.example.test', data: { type: 'guuu-navigate', module: COMIC_READER } });
  await receive({ source: parent, origin: 'https://suite.example.test', data: { type: 'guuu-navigate', module: 'https://evil.example.test' } });
  assert.ok(frame.src.includes(MEDIA_CENTER), 'untrusted native messages are ignored');
  button(COMIC_READER).focus();
  const canceledNativeChange = receive({ source: parent, origin: 'https://suite.example.test', data: { type: 'guuu-navigate', module: COMIC_READER } });
  const dialog = get('#navigation-confirm');
  assert.equal(dialog.open, true);
  assert.equal(document.activeElement, get('#navigation-cancel'));
  button(MEDIA_CENTER).emit('click');
  let prevented = false;
  dialog.emit('cancel', { preventDefault() { prevented = true; } });
  await canceledNativeChange;
  assert.equal(prevented, true);
  assert.equal(document.activeElement, button(COMIC_READER));
  assert.ok(frame.src.includes(MEDIA_CENTER));
  assert.equal(messages.at(-1).message.module, MEDIA_CENTER, 'cancellation restores the native selection');
  const nativeChange = receive({ source: parent, origin: 'https://suite.example.test', data: { type: 'guuu-navigate', module: COMIC_READER } });
  get('#navigation-accept').emit('click');
  await nativeChange;
  assert.ok(frame.src.includes(COMIC_READER));
  assert.equal(messages.at(-1).message.module, MEDIA_CENTER, 'acknowledge only after the new module loads');
  frame.contentDocument = doc(false);
  frame.emit('load');
  assert.equal(get('#module-error').hidden, false, 'a loaded error page offers retry');
  get('#retry-module').emit('click');
  frame.contentDocument = doc(true);
  frame.emit('load');
  assert.equal(get('#module-error').hidden, true);
  assert.equal(messages.at(-1).message.module, COMIC_READER);
});

test('suite lists only active modules and rejects retired associations and routes', () => {
  assert.deepEqual(moduleMap.modules.map(entry => entry.id), [MEDIA_CENTER, COMIC_READER]);
  const landing = moduleMap.routeContext('');
  assert.equal(landing.kind, 'landing');
  assert.equal(landing.modules.length, 0);
  for (const [file, moduleId] of [
    ['/alice/video/movie.mp4', MEDIA_CENTER], ['/alice/audio/track.mp3', MEDIA_CENTER],
    ['/alice/comics/issue.cbz', COMIC_READER], ['/alice/comics/issue.ZIP', COMIC_READER],
  ]) {
    const context = moduleMap.routeContext(`?path=${encodeURIComponent(file)}`);
    assert.equal(context.kind, 'choice', file);
    assert.deepEqual(context.modules, [moduleId], file);
    assert.equal(context.path, file);
  }
  for (const extension of ['pdf', 'ics', 'kanban', 'md', 'markdown']) {
    assert.deepEqual(moduleMap.modulesForPath('/alice/file.' + extension), []);
  }
  for (const id of RETIRED) {
    assert.equal(moduleMap.requestedModule('?module=' + id), null);
    assert.throws(() => moduleMap.moduleUrl(id, {}, 'https://suite.example.test/'), /Unknown/);
  }
});

test('landing shell renders both active tool cards to match navigation and count', () => {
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
  let onPreferenceChange;
  const preference = { matches: false, addEventListener(type, callback) { if (type === 'change') onPreferenceChange = callback; } };
  const document = {
    baseURI: 'https://suite.example.test/',
    documentElement: { dataset: {} },
    querySelector(selector) {
      if (!elements.has(selector)) elements.set(selector, new FakeElement());
      return elements.get(selector);
    },
    createElement(tag) { return new FakeElement(tag); },
  };
  const window = { GUUUModules: moduleMap, location: { search: '' }, confirm: () => false, matchMedia: () => preference };
  const source = fs.readFileSync(path.join(repoRoot, 'peergos-guuu-suite/assets/js/app.js'), 'utf8');
  vm.runInNewContext(source, { window, document, URL, URLSearchParams });

  const cards = elements.get('#module-cards').children;
  assert.equal(cards.length, 2);
  assert.deepEqual(cards.map((card) => card.dataset.moduleId).sort(), moduleMap.modules.map((entry) => entry.id).sort());
  assert.equal(elements.get('#tool-count').textContent, '2 outils');
  assert.equal(elements.get('#module-nav').children.length, 2);
  assert.equal(document.documentElement.dataset.theme, 'light');
  preference.matches = true;
  onPreferenceChange();
  assert.equal(document.documentElement.dataset.theme, 'dark');
});

test('media and comic file associations do not overlap retired tools', () => {
  for (const file of ['/alice/video/movie.mp4', '/alice/video/movie.mkv',
    '/alice/audio/track.mp3', '/alice/audio/track.m4a', '/alice/audio/track.ogg']) {
    assert.deepEqual(moduleMap.routeContext(`?path=${encodeURIComponent(file)}`).modules, [MEDIA_CENTER]);
  }
  assert.deepEqual(moduleMap.modulesForPath('/alice/comics/book.cbz'), [COMIC_READER]);
});

test('Media Center associations match the scanner formats', () => {
  const scanner = fs.readFileSync(path.join(repoRoot, 'peergos-mediacenter/assets/js/scanner.js'), 'utf8');
  const formats = ['VIDEO', 'AUDIO'].flatMap(kind => {
    const match = scanner.match(new RegExp(`const ${kind} = new Set\\((\\[[^\\]]+\\])\\)`));
    assert.ok(match, `scanner declares ${kind} formats`);
    return JSON.parse(match[1]);
  });
  const media = moduleMap.modules.find(entry => entry.id === MEDIA_CENTER);
  assert.deepEqual([...media.extensions].sort(), formats.sort());
  for (const extension of formats) assert.deepEqual(moduleMap.modulesForPath('/media/file.' + extension), [MEDIA_CENTER]);
});

test('folder, unknown-file, and launch query contexts are explicit and safely forwarded', () => {
  const launch = moduleMap.routeContext('?path=%2Falice%2FMedia%2F&theme=light&lang=fr-CA');
  const folder = moduleMap.folderContext(launch);
  assert.equal(folder.kind, 'choice');
  assert.equal(folder.path, '/alice/Media/');
  assert.equal(folder.theme, 'light');
  assert.equal(folder.lang, 'fr-CA');
  assert.deepEqual(folder.modules, [MEDIA_CENTER]);
  assert.equal(moduleMap.contextForModule(MEDIA_CENTER, folder).path, '/alice/Media/');
  assert.equal(moduleMap.contextForModule(COMIC_READER, folder).path, null);
  const unknown = moduleMap.routeContext('?path=%2Falice%2Ffile.unknown');
  assert.equal(unknown.kind, 'choice');
  assert.deepEqual(unknown.modules, []);
  const context = moduleMap.routeContext(
    `?path=${encodeURIComponent('/alice/Media/a b#1.mp4')}&theme=dark&lang=fr&returnTo=https%3A%2F%2Fattacker.invalid%2F`
  );
  const url = new URL(moduleMap.moduleUrl(MEDIA_CENTER, context, 'https://suite.example.test/'));
  assert.equal(url.origin, 'https://suite.example.test');
  assert.equal(url.pathname, `/modules/${MEDIA_CENTER}/assets/index.html`);
  assert.equal(url.searchParams.get('path'), '/alice/Media/a b#1.mp4');
  assert.equal(url.searchParams.get('theme'), 'dark');
  assert.equal(url.searchParams.get('lang'), 'fr');
  assert.equal(url.searchParams.has('returnTo'), false);
  const previewUrl = new URL(moduleMap.moduleUrl(MEDIA_CENTER, context, 'http://127.0.0.1:18889/suite/'));
  assert.equal(previewUrl.origin, 'http://127.0.0.1:18889');
  assert.equal(previewUrl.pathname, `/suite/modules/${MEDIA_CENTER}/assets/index.html`);
  for (const route of [context, folder, unknown]) {
    const unrelated = new URL(moduleMap.moduleUrl(COMIC_READER, route, 'https://suite.example.test/'));
    assert.equal(unrelated.searchParams.has('path'), false);
  }
  assert.equal(moduleMap.contextForModule(MEDIA_CENTER, unknown).path, null);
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

test('Comic Reader changes without a media guard and retired modules cannot be routed', async () => {
  const actions = [];
  assert.equal(await moduleMap.requestModuleChange(COMIC_READER, {}, () => actions.push('change')), true);
  assert.deepEqual(actions, ['change']);
  for (const id of RETIRED) assert.equal(moduleMap.requestedModule('?module=' + id), null);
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

test('shell confirmation overrides native prompts and waits before stopping Media Center', async () => {
  const harness = makeUploadGuardHarness();
  let decide;
  const decision = new Promise((resolve) => { decide = resolve; });
  const change = moduleMap.requestModuleChange(MEDIA_CENTER, harness.window,
    () => { harness.actions.switched += 1; }, () => decision);
  assert.equal(harness.actions.stops, 0);
  assert.equal(harness.actions.confirms, 0, 'the shell uses its in-page confirmation');
  decide(false);
  assert.equal(await change, false);
  assert.equal(harness.actions.switched, 0);
  assert.equal(harness.actions.stops, 0);
  assert.equal(await moduleMap.requestModuleChange(MEDIA_CENTER, harness.window,
    () => { harness.actions.switched += 1; }, async () => true), true);
  assert.equal(harness.actions.stops, 1);
  assert.equal(harness.actions.switched, 1);
  assert.equal(harness.actions.confirms, 0);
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

test('Historical Wiki lifecycle protects dirty edits and consumes exactly one approved beforeunload', async () => {
  const canceledHarness = makeWikiLifecycleHarness({ confirm: false });
  const canceledActions = [];
  const canceled = await canceledHarness.window.GUUUModuleLifecycle.navigateFromShell(() => canceledActions.push('change'),
  );
  assert.equal(canceled, false);
  assert.deepEqual(canceledActions, []);
  assert.equal(canceledHarness.actions.confirms, 1);

  const canceledUnload = { prevented: false, preventDefault() { this.prevented = true; }, returnValue: undefined };
  canceledHarness.listeners.get('beforeunload')(canceledUnload);
  assert.equal(canceledUnload.prevented, true, 'canceling module navigation keeps the dirty-document warning armed');

  const allowedHarness = makeWikiLifecycleHarness({ confirm: true });
  const allowedActions = [];
  const allowed = await allowedHarness.window.GUUUModuleLifecycle.navigateFromShell(() => allowedActions.push('change'),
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
  assert.equal(await expiredHarness.window.GUUUModuleLifecycle.navigateFromShell(() => {},
  ), true);
  const expireApproval = [...expiredHarness.timers.values()].at(-1);
  assert.equal(typeof expireApproval, 'function');
  expireApproval();
  const laterUnload = { prevented: false, preventDefault() { this.prevented = true; }, returnValue: undefined };
  expiredHarness.listeners.get('beforeunload')(laterUnload);
  assert.equal(laterUnload.prevented, true, 'the bypass expires and cannot hide later dirty state');
});

test('Historical Wiki uses asynchronous confirmation and preserves dirty state on cancellation', async () => {
  const harness = makeWikiLifecycleHarness();
  let changes = 0;
  assert.equal(await harness.window.GUUUModuleLifecycle.navigateFromShell(() => { changes += 1; }, async () => false), false);
  assert.equal(changes, 0);
  assert.equal(harness.actions.confirms, 0);
  assert.equal(await harness.window.GUUUModuleLifecycle.navigateFromShell(() => { changes += 1; }, async () => true), true);
  assert.equal(changes, 1);
  assert.equal(harness.actions.confirms, 0);
  const event = { prevented: false, preventDefault() { this.prevented = true; }, returnValue: undefined };
  harness.listeners.get('beforeunload')(event);
  assert.equal(event.prevented, false);
});
