const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const modulePath = process.env.GUUU_COMIC_WINDOW_MODULE
  || path.join(__dirname, '..', 'peergos-comic-reader', 'assets', 'js', 'page-resource-window.js');
const appPath = process.env.GUUU_COMIC_APP_SOURCE
  || path.join(__dirname, '..', 'peergos-comic-reader', 'assets', 'js', 'app.js');
const exported = require(modulePath);
const ComicReaderPageWindow = exported.ComicReaderPageWindow || exported;
const resourceBudgetPath = process.env.GUUU_COMIC_RESOURCE_BUDGET_MODULE
  || path.join(__dirname, '..', 'peergos-comic-reader', 'assets', 'js', 'resource-budget.js');
const ComicReaderResourceBudget = require(resourceBudgetPath);

assert.equal(typeof ComicReaderPageWindow, 'function', 'page resource window is exported for deterministic tests');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function createHarness({ maxInflight = 2, maxResident = 3 } = {}) {
  const requests = [];
  const live = new Map();
  const released = [];
  const ready = [];
  const errors = [];
  let inflight = 0;
  let maxObservedInflight = 0;
  let nextResourceId = 0;

  const manager = new ComicReaderPageWindow({
    maxInflight,
    maxResident,
    load(key) {
      const request = { key, gate: deferred(), resource: null, settled: false };
      requests.push(request);
      inflight += 1;
      maxObservedInflight = Math.max(maxObservedInflight, inflight);
      return request.gate.promise.finally(() => { inflight -= 1; });
    },
    release(resource) {
      released.push(resource);
      live.delete(resource.id);
    },
    onReady(key, resource) {
      ready.push({ key, resource });
      live.set(resource.id, resource);
    },
    onError(key, error) {
      errors.push({ key, error });
    },
  });

  return {
    manager,
    requests,
    live,
    released,
    ready,
    errors,
    maxInflight,
    maxResident,
    get inflight() { return inflight; },
    get maxObservedInflight() { return maxObservedInflight; },
    findRequest(key) { return requests.find((request) => request.key === key && !request.settled); },
    async resolve(key) {
      const request = requests.find((candidate) => candidate.key === key && !candidate.settled);
      assert.ok(request, `expected an outstanding request for ${key}`);
      request.settled = true;
      request.resource = { id: ++nextResourceId, key };
      request.gate.resolve(request.resource);
      await flushPromises();
      return request.resource;
    },
    async reject(key, error = new Error(`synthetic ${key} failure`)) {
      const request = requests.find((candidate) => candidate.key === key && !candidate.settled);
      assert.ok(request, `expected an outstanding request for ${key}`);
      request.settled = true;
      request.gate.reject(error);
      await flushPromises();
    },
  };
}

async function flushPromises() {
  await new Promise((resolve) => setImmediate(resolve));
}

function assertWithinBounds(harness) {
  assert.ok(harness.inflight <= harness.maxInflight, `inflight decompressions: ${harness.inflight}`);
  assert.ok(harness.live.size <= harness.maxResident, `resident image resources: ${harness.live.size}`);
}

test('only activated pages inflate, repeated activation is deduplicated, and resource limits hold', async () => {
  const harness = createHarness();
  const keys = ['page-1', 'page-2', 'page-3', 'page-4', 'page-5'];

  assert.deepEqual(harness.requests, [], 'constructing the window does not inflate anything');
  harness.manager.activate(keys[0]);
  harness.manager.activate(keys[0]);
  keys.slice(1).forEach((key) => harness.manager.activate(key));
  harness.manager.activate(keys[1]);
  await flushPromises();

  assert.equal(harness.requests.filter((request) => request.key === keys[0]).length, 1);
  assert.equal(harness.requests.filter((request) => request.key === keys[1]).length, 1);
  assert.ok(harness.requests.length <= 2, 'at most two decompressions begin before a completion');
  assertWithinBounds(harness);

  while (harness.live.size < 3) {
    const request = harness.requests.find((candidate) => !candidate.settled);
    assert.ok(request, 'active pages should continue loading until the resident limit is reached');
    await harness.resolve(request.key);
    assertWithinBounds(harness);
  }

  const callsAtResidentLimit = harness.requests.length;
  await flushPromises();
  assert.equal(harness.live.size, 3);
  assert.equal(harness.requests.length, callsAtResidentLimit, 'no additional page inflates while three resources are resident');
  assert.ok(harness.maxObservedInflight <= 2);

  const evictedKey = harness.live.values().next().value.key;
  harness.manager.deactivate(evictedKey);
  await flushPromises();
  assert.equal(harness.live.size, 2, 'leaving the viewport releases the resident resource');
  assert.ok(harness.requests.length > callsAtResidentLimit, 'a queued visible page may start after a resource is released');
  assertWithinBounds(harness);

  for (const key of keys) harness.manager.deactivate(key);
  await flushPromises();
  for (const request of harness.requests.filter((candidate) => !candidate.settled)) {
    await harness.resolve(request.key);
  }
  await flushPromises();
  assert.equal(harness.live.size, 0, 'all offscreen resources are released');
  assert.equal(harness.released.length, harness.requests.length, 'loaded and stale async resources are all released');
});

test('a queued page deactivated before loading never inflates', async () => {
  const harness = createHarness();
  harness.manager.activate('first');
  harness.manager.activate('second');
  harness.manager.activate('queued-offscreen');
  await flushPromises();
  assert.equal(harness.requests.length, 2);

  harness.manager.deactivate('queued-offscreen');
  await harness.resolve('first');
  await harness.resolve('second');
  await flushPromises();

  assert.equal(harness.requests.some((request) => request.key === 'queued-offscreen'), false);
  assertWithinBounds(harness);
  harness.manager.dispose();
  assert.equal(harness.live.size, 0, 'test cleanup releases the remaining resident resources');
});

test('a late decompression after deactivation is released without mounting', async () => {
  const harness = createHarness();
  harness.manager.activate('slow-page');
  await flushPromises();
  harness.manager.deactivate('slow-page');

  const stale = await harness.resolve('slow-page');
  assert.equal(harness.ready.length, 0);
  assert.deepEqual(harness.released, [stale]);
  assert.equal(harness.live.size, 0);
  assertWithinBounds(harness);
});

test('dispose releases resident resources and rejects late results idempotently', async () => {
  const harness = createHarness();
  harness.manager.activate('resident-page');
  await flushPromises();
  const resident = await harness.resolve('resident-page');
  assert.equal(harness.live.size, 1);

  harness.manager.activate('pending-page');
  await flushPromises();
  assert.ok(harness.findRequest('pending-page'));
  harness.manager.dispose();
  harness.manager.dispose();
  assert.equal(harness.live.size, 0);
  assert.ok(harness.released.includes(resident));

  const late = await harness.resolve('pending-page');
  assert.equal(harness.ready.length, 1, 'a disposed window does not publish late resources');
  assert.ok(harness.released.includes(late));
  harness.manager.activate('after-dispose');
  await flushPromises();
  assert.equal(harness.requests.some((request) => request.key === 'after-dispose'), false);
  assert.equal(harness.live.size, 0);
  assertWithinBounds(harness);
});

test('failed page inflation reports the error and does not occupy a resource slot', async () => {
  const harness = createHarness();
  harness.manager.activate('broken-page');
  await flushPromises();
  const expected = new Error('synthetic broken-page failure');
  await harness.reject('broken-page', expected);

  assert.equal(harness.errors.length, 1);
  assert.equal(harness.errors[0].key, 'broken-page');
  assert.equal(harness.live.size, 0);
  assert.equal(harness.inflight, 0);
  assertWithinBounds(harness);
});

test('a failed image decode releases a resident slot and does not retry while the page remains active', async () => {
  const harness = createHarness({ maxInflight: 1, maxResident: 1 });
  harness.manager.activate('undecodable-page');
  harness.manager.activate('next-good-page');
  await flushPromises();
  const broken = await harness.resolve('undecodable-page');

  assert.equal(harness.live.size, 1);
  assert.equal(harness.findRequest('next-good-page'), undefined, 'the resident ceiling queues the next page');
  assert.equal(harness.manager.fail('undecodable-page'), true);
  await flushPromises();

  assert.ok(harness.released.includes(broken), 'decode failure releases the object URL immediately');
  assert.equal(harness.live.has(broken.id), false);
  assert.ok(harness.findRequest('next-good-page'), 'the queue advances after the failed image frees its slot');
  const requestsAfterFailure = harness.requests.length;
  harness.manager.activate('undecodable-page');
  await flushPromises();
  assert.equal(harness.requests.length, requestsAfterFailure, 'a visible failed page does not trigger an automatic retry loop');

  await harness.resolve('next-good-page');
  harness.manager.deactivate('next-good-page');
  await flushPromises();
  harness.manager.deactivate('undecodable-page');
  harness.manager.activate('undecodable-page');
  await flushPromises();
  assert.equal(harness.requests.filter((request) => request.key === 'undecodable-page').length, 2,
    'leaving and re-entering the window permits a deliberate retry');
  await harness.reject('undecodable-page');
  harness.manager.deactivate('undecodable-page');
  harness.manager.dispose();
  assert.equal(harness.live.size, 0);
  assertWithinBounds(harness);
});

test('page inflation concurrency and resident resources adapt to every selected reader profile', async () => {
  const profiles = [
    ComicReaderResourceBudget.resolveProfile({}),
    ComicReaderResourceBudget.resolveProfile({ deviceMemory: 1, hardwareConcurrency: 2 }),
    ComicReaderResourceBudget.resolveProfile({ deviceMemory: 4, hardwareConcurrency: 4 }),
    ComicReaderResourceBudget.resolveProfile({ deviceMemory: 8, hardwareConcurrency: 6 }),
  ];

  for (const profile of profiles) {
    const harness = createHarness({ maxInflight: profile.maxInflight, maxResident: profile.maxResident });
    const keys = Array.from({ length: profile.maxResident + 3 }, (_, index) => `${profile.id}-page-${index}`);
    keys.forEach((key) => harness.manager.activate(key));
    await flushPromises();
    assert.ok(harness.requests.length <= profile.maxInflight,
      `${profile.id} starts no more than ${profile.maxInflight} simultaneous inflations`);

    while (harness.live.size < profile.maxResident) {
      const request = harness.requests.find((candidate) => !candidate.settled);
      assert.ok(request, `${profile.id} makes progress until its resident bound is reached`);
      await harness.resolve(request.key);
      assertWithinBounds(harness);
    }
    const requestCountAtCap = harness.requests.length;
    await flushPromises();
    assert.equal(harness.live.size, profile.maxResident, `${profile.id} stays at its resident limit`);
    assert.equal(harness.requests.length, requestCountAtCap, `${profile.id} queues additional visible pages at the resident limit`);
    assert.ok(harness.maxObservedInflight <= profile.maxInflight);

    harness.manager.dispose();
    assert.equal(harness.live.size, 0, `${profile.id} disposal releases all resident resources`);
    assertWithinBounds(harness);
  }
});

test('decode-failure handlers are attached to simple, double, and vertical page images', () => {
  const source = fs.readFileSync(appPath, 'utf8');
  const verticalStart = source.indexOf('function renderVertical(');
  const renderStart = source.indexOf('async function render()', verticalStart);
  const controlsStart = source.indexOf('function updateControls()', renderStart);
  const verticalBody = source.slice(verticalStart, renderStart);
  const pageBody = source.slice(renderStart, controlsStart);

  assert.ok(verticalStart >= 0 && renderStart > verticalStart && controlsStart > renderStart,
    'render mode boundaries remain available for focused source checks');
  assert.match(source, /function unreadablePageStatus\(index\)/,
    'decode failures use one user-facing explanation');
  assert.match(source, /image corrompue ou format non pris en charge/,
    'the explanation identifies corrupt or unsupported image data');
  assert.match(source, /status\(unreadablePageStatus\(index\),\s*['"]error['"]\)/,
    'decode failures are announced in the accessible status region');
  assert.match(verticalBody, /addEventListener\(['"]error['"]/,
    'vertical images handle native decode errors');
  assert.match(verticalBody, /windowed\.fail\(index\)/,
    'vertical decode errors release the current resident resource');
  assert.match(verticalBody, /status\(unreadablePageStatus\(index\),\s*['"]error['"]\)/,
    'vertical decode errors are announced through the status region');
  assert.match(pageBody, /addEventListener\(['"]error['"]/,
    'simple and double page images handle native decode errors');
  assert.match(pageBody, /addEventListener\(['"]error['"],[\s\S]{0,600}?releaseUrl\(url\)/,
    'simple/double decode errors revoke the object URL');
  assert.match(pageBody, /addEventListener\(['"]error['"],[\s\S]{0,600}?image\.remove\(\)/,
    'simple/double decode errors remove the failed image element');
  assert.match(pageBody, /status\(unreadablePageStatus\(index\),\s*['"]error['"]\)/,
    'simple/double decode errors are announced through the status region');
});

test('unsupported vertical mode falls back to one page and scroll tracking measures only nearby candidates', () => {
  const source = fs.readFileSync(appPath, 'utf8');
  const modeStart = source.indexOf('function changeMode()');
  const bindStart = source.indexOf('function bind()', modeStart);
  const modeBody = source.slice(modeStart, bindStart);
  const indexStart = source.indexOf('function updateVerticalIndex(stage)');
  const trackStart = source.indexOf('function trackVerticalIndex(stage)', indexStart);
  const indexBody = source.slice(indexStart, trackStart);
  const renderStart = source.indexOf('async function render()');
  const controlsStart = source.indexOf('function updateControls()', renderStart);
  const renderBody = source.slice(renderStart, controlsStart);

  assert.match(source, /function supportsVertical\(\)\s*\{\s*return typeof window\.IntersectionObserver === 'function'/);
  assert.match(modeBody, /requested === 'vertical' && !supportsVertical\(\)/);
  assert.match(modeBody, /state\.mode = 'single';/);
  assert.match(modeBody, /\$\('#mode'\)\.value = 'single';/);
  assert.match(renderBody, /if \(!supportsVertical\(\)\)\s*\{\s*state\.mode = 'single';\s*\$\('#mode'\)\.value = 'single';/);
  assert.match(indexBody, /for \(const \[index, slot\] of state\.verticalCandidates\)/);
  assert.doesNotMatch(indexBody, /querySelectorAll\(|state\.verticalSlots\.forEach|state\.pages\.forEach/);
});
