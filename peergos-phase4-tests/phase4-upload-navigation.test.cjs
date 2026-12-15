const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const repoRoot = path.resolve(__dirname, '..');
const navPath = path.join(repoRoot, 'peergos-mediacenter/assets/js/global-nav.js');

function read(relativePath) {
  return fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');
}

function loadGuardFactory() {
  const window = { addEventListener() {} };
  const document = { querySelector() { return null; } };
  vm.runInNewContext(fs.readFileSync(navPath, 'utf8'), { window, document, URL }, { filename: navPath });
  assert.equal(typeof window.MediaCenterNavigationGuard?.createUploadNavigationGuard, 'function');
  return window.MediaCenterNavigationGuard.createUploadNavigationGuard;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function makeQueue({ running = false, items = [], stopPromise = Promise.resolve() } = {}) {
  const state = { running };
  const queue = {
    items,
    state,
    stopCalls: 0,
    markCalls: 0,
    markMessage: '',
    getItems() { return this.items; },
    getState() { return { ...this.state }; },
    stopAfterCurrentFile() {
      this.stopCalls += 1;
      return stopPromise.then(() => { this.state.running = false; });
    },
    markPartialForReview(message) {
      this.markCalls += 1;
      this.markMessage = message;
      this.items = this.items.map((item) => item.offset > 0 && item.status !== 'done'
        ? { ...item, status: 'needs-review', error: message }
        : item);
      return this.markCalls > 0;
    },
  };
  return queue;
}

function makeGuard(queue, answers = []) {
  const messages = [];
  const errors = [];
  const factory = loadGuardFactory();
  const guard = factory({
    getQueue: () => queue,
    confirm(message) {
      messages.push(message);
      return answers.length ? answers.shift() : false;
    },
    onError(message) { errors.push(message); },
  });
  return { guard, messages, errors };
}

function createControl() {
  const listeners = new Map();
  return {
    disabled: false,
    dataset: {},
    removed: false,
    remove() { this.removed = true; },
    addEventListener(type, listener) { listeners.set(type, listener); },
    dispatch(type, event) { return listeners.get(type)?.(event); },
    hasAttribute(name) { return name === 'download' ? false : false; },
  };
}

function makeNavigationHarness(guard, { referrer = 'https://guuu.fr/apps/comic-reader/', historyLength = 2,
  linkKey = 'comic-reader', linkHref = 'https://guuu.fr/apps/comic-reader/' } = {}) {
  const events = new Map();
  const attributes = new Map();
  const assignments = [];
  const historyCalls = [];
  const appLink = createControl();
  Object.assign(appLink, { href: linkHref, target: '', dataset: { appLink: linkKey } });
  const backButton = createControl();
  const menu = createControl();
  const nav = {
    getBoundingClientRect() { return { height: 48 }; },
    getAttribute(name) { return attributes.has(name) ? attributes.get(name) : null; },
    setAttribute(name, value) { attributes.set(name, value); },
    removeAttribute(name) { attributes.delete(name); },
    querySelector(selector) {
      if (selector === '.global-app-menu') return menu;
      if (selector === '[data-global-back]') return backButton;
      return null;
    },
    querySelectorAll(selector) { return selector === 'a[data-app-link]' ? [appLink] : []; },
  };
  const location = {
    origin: 'https://guuu.fr',
    href: 'https://guuu.fr/apps/media-center/',
    assign(value) {
      assignments.push(value);
      this.href = value;
    },
  };
  const window = {
    MediaCenterUploadNavigation: guard,
    location,
    setTimeout() { return {}; },
    clearTimeout() {},
    history: {
      length: historyLength,
      back() { historyCalls.push('back'); },
    },
    addEventListener(type, listener) { events.set(type, listener); },
  };
  const document = {
    referrer,
    documentElement: { style: { setProperty() {} } },
    querySelector(selector) { return selector === '[data-global-nav]' ? nav : null; },
  };
  vm.runInNewContext(fs.readFileSync(navPath, 'utf8'), { window, document, URL }, { filename: navPath });

  function click(target) {
    const event = {
      button: 0,
      defaultPrevented: false,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      preventDefault() { this.defaultPrevented = true; },
    };
    target.dispatch('click', event);
    return event;
  }

  return {
    assignments,
    appLink,
    backButton,
    clickAppLink() { return click(appLink); },
    clickBack() { return click(backButton); },
    dispatchBeforeUnload() {
      const event = { defaultPrevented: false, returnValue: undefined, preventDefault() { this.defaultPrevented = true; } };
      events.get('beforeunload')?.(event);
      return event;
    },
    historyCalls,
    location,
    nav,
  };
}

async function waitForNavigationIdle(nav) {
  for (let attempt = 0; attempt < 30 && nav.getAttribute('aria-busy') === 'true'; attempt += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.notEqual(nav.getAttribute('aria-busy'), 'true', 'the guarded navigation handler must settle');
}

test('global app links wait for the active file and cancellation keeps the current page', async () => {
  const stopped = deferred();
  const queue = makeQueue({
    running: true,
    items: [
      { relativePath: 'Season/episode.mkv', size: 12, offset: 4, status: 'uploading' },
      { relativePath: 'Season/next.mp4', size: 9, offset: 0, status: 'queued' },
    ],
    stopPromise: stopped.promise,
  });
  const { guard, messages } = makeGuard(queue, [true]);
  const navigation = makeNavigationHarness(guard);
  const event = navigation.clickAppLink();

  assert.equal(event.defaultPrevented, true);
  assert.equal(queue.stopCalls, 1);
  assert.equal(navigation.location.href, 'https://guuu.fr/apps/media-center/');
  assert.deepEqual(navigation.assignments, [], 'the route must not change before the file-stop promise settles');
  assert.match(messages[0], /terminera le fichier actif/i);

  queue.items[0] = { ...queue.items[0], offset: 12, status: 'done' };
  stopped.resolve();
  await waitForNavigationIdle(navigation.nav);
  assert.deepEqual(navigation.assignments, ['https://guuu.fr/apps/comic-reader/']);
  assert.equal(queue.items[1].status, 'queued', 'following files are not started during departure');

  const declinedQueue = makeQueue({ running: true, items: [{ relativePath: 'active.mp4', size: 5, offset: 1, status: 'uploading' }] });
  const declined = makeGuard(declinedQueue, [false]);
  const stayed = makeNavigationHarness(declined.guard);
  stayed.clickAppLink();
  await waitForNavigationIdle(stayed.nav);
  assert.equal(declinedQueue.stopCalls, 0, 'declining navigation leaves the active transfer untouched');
  assert.deepEqual(stayed.assignments, []);
  assert.equal(stayed.location.href, 'https://guuu.fr/apps/media-center/');
});

test('stale or external menu links are removed before navigation handlers are installed', () => {
  const { guard } = makeGuard(makeQueue());
  for (const options of [
    { linkKey: 'wiki', linkHref: 'https://guuu.fr/apps/wiki/' },
    { linkKey: 'comic-reader', linkHref: 'https://evil.example/apps/comic-reader/' },
    { linkKey: 'comic-reader', linkHref: 'https://guuu.fr/apps/wiki/' },
  ]) {
    const navigation = makeNavigationHarness(guard, options);
    assert.equal(navigation.appLink.removed, true);
    navigation.clickAppLink();
    assert.deepEqual(navigation.assignments, []);
  }
});

test('global Back waits for the active file stop before using same-origin history', async () => {
  const stopped = deferred();
  const queue = makeQueue({
    running: true,
    items: [{ relativePath: 'film.mp4', size: 10, offset: 5, status: 'uploading' }],
    stopPromise: stopped.promise,
  });
  const { guard } = makeGuard(queue, [true]);
  const navigation = makeNavigationHarness(guard, { referrer: 'https://guuu.fr/apps/kanban/', historyLength: 4 });

  navigation.clickBack();
  assert.equal(queue.stopCalls, 1);
  assert.deepEqual(navigation.historyCalls, []);
  assert.deepEqual(navigation.assignments, []);

  queue.items[0] = { ...queue.items[0], offset: 10, status: 'done' };
  stopped.resolve();
  await waitForNavigationIdle(navigation.nav);
  assert.deepEqual(navigation.historyCalls, ['back']);
  assert.deepEqual(navigation.assignments, []);
});

test('partial and uncertain uploads require manual-review consent before leaving', async () => {
  const uncertainQueue = makeQueue({
    items: [{ relativePath: 'uncertain.mkv', size: 20, offset: 0, status: 'needs-review' }],
  });
  const { guard: declinedGuard } = makeGuard(uncertainQueue, [false]);
  assert.equal(await declinedGuard.requestLeave(), false, 'declining the manual-review prompt keeps the current page');
  assert.equal(uncertainQueue.markCalls, 0);

  const partialQueue = makeQueue({
    items: [{ relativePath: 'partial.mkv', size: 20, offset: 7, status: 'paused' }],
  });
  const { guard, messages } = makeGuard(partialQueue, [true]);
  assert.equal(await guard.requestLeave(), true);
  assert.match(messages[0], /ne pourra pas être repris automatiquement/i);
  assert.equal(partialQueue.markCalls, 1);
  assert.equal(partialQueue.items[0].status, 'needs-review');
  assert.match(partialQueue.markMessage, /vérifiez le fichier dans Peergos/i);
});

test('beforeunload requests a browser warning while recovery stays manual and tab-scoped', () => {
  const queue = makeQueue({ items: [{ relativePath: 'pending.mp4', size: 8, offset: 0, status: 'queued' }] });
  const { guard } = makeGuard(queue);
  const navigation = makeNavigationHarness(guard);
  const event = navigation.dispatchBeforeUnload();

  assert.equal(event.defaultPrevented, true);
  assert.equal(event.returnValue, '', 'the app requests the native browser warning without promising resumability');
  // The upload warning is populated by renderUploadQueue(), not static HTML.
  const app = read('peergos-mediacenter/assets/js/app.js');
  assert.match(app, /function renderUploadQueue\(/);
  assert.match(app, /liste limitée de métadonnées peut être restaurée après rechargement dans le même onglet/i);
  assert.match(app, /resélection des sources et la réautorisation de la destination restent obligatoires/i);
  assert.match(app, /aucun transfert ne reprend automatiquement/i);
  assert.match(app, /La fermeture de l’onglet efface cet état/i);
  assert.match(app, /queueNote\.textContent\s*=\s*note/);
  assert.doesNotMatch(app, /\b(?:reprendra|repartira) automatiquement\b/i);
});
