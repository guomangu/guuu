#!/usr/bin/env node
'use strict';
// Optional browser smoke test against an already-built standalone app folder.
// Usage: NODE_PATH=/path/to/node_modules CHROMIUM_PATH=/path/to/chrome \
 //   CHROMIUM_NO_SANDBOX=1 node ui-smoke.cjs /path/to/guuu-media-center-version
// Requires Playwright (playwright-core). The mock binds to loopback only.
// No Peergos account, user media, external service, or production URL is used.
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

if (!process.argv[2]) throw Error('Provide the built Media Center folder containing peergos-app.json.');
const packageDir = path.resolve(process.argv[2]);
assert.ok(fs.statSync(path.join(packageDir, 'peergos-app.json')).isFile());
const assetDir = path.join(packageDir, 'assets');
const assets = new Map([
  ['/assets/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/assets/css/app.css', ['css/app.css', 'text/css; charset=utf-8']],
  ...['app.js', 'catalog.js', 'audio-tags.js', 'peergos-client.js', 'scanner.js'].map(
    name => ['/assets/js/' + name, ['js/' + name, 'text/javascript; charset=utf-8']])
]);
const grants = [
  { grantId: 'grant-a', path: '/test/Films A', write: false, persist: true, granted: 1, stale: false },
  { grantId: 'grant-b', path: '/test/Films B', write: false, persist: true, granted: 2, stale: false }
];
const listings = {
  'grant-a': { files: ['Été.mp4'], subFolders: [] },
  'grant-b': { files: ['Autre.mp4'], subFolders: [] }
};
let authorized = [], picker = [], saved = null, writes = 0, failWrites = false;
let gate = null, notifyListing = null;
const requests = [];
const json = (res, code, body) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    const pathname = url.pathname;
    requests.push({ method: req.method, pathname });
    if (req.method === 'GET' && assets.has(pathname)) {
      const [file, type] = assets.get(pathname);
      res.writeHead(200, {
        'Content-Type': type,
        'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'",
        'Cache-Control': 'no-store'
      });
      return fs.createReadStream(path.join(assetDir, file)).pipe(res);
    }
    const api = '/peergos-api/v0';
    if (req.method === 'GET' && pathname === api + '/grants/') return json(res, 200, authorized);
    if (req.method === 'GET' && pathname === api + '/folders/' && url.searchParams.get('persist') === 'true') {
      const grant = picker.shift();
      if (!grant) return json(res, 200, []);
      if (!authorized.some(g => g.grantId === grant.grantId)) authorized.push(grant);
      return json(res, 200, [grant]);
    }
    if (pathname === api + '/data/catalog.json') {
      if (req.method === 'GET') return json(res, saved === null ? 404 : 200, saved);
      if (req.method === 'PUT') {
        if (failWrites) return json(res, 503, { error: 'synthetic write failure' });
        const chunks = [];
        let bytes = 0;
        for await (const chunk of req) {
          bytes += chunk.length;
          if (bytes > 32 * 1024 * 1024) return json(res, 413, {});
          chunks.push(chunk);
        }
        saved = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        writes++;
        return json(res, 200, {});
      }
    }
    const match = pathname.match(/^\/peergos-api\/v0\/folder\/(grant-[ab])\/(.*)$/);
    if (req.method === 'GET' && match && authorized.some(g => g.grantId === match[1])) {
      if (match[2]) return json(res, 404, {});
      if (notifyListing) { notifyListing(); notifyListing = null; }
      if (gate) await gate;
      return json(res, 200, listings[match[1]]);
    }
    return json(res, 404, {});
  } catch {
    if (!res.headersSent) json(res, 500, {});
    else res.end();
  }
});

async function untilText(page, selector, text) {
  await page.waitForFunction(({ selector, text }) =>
    document.querySelector(selector)?.textContent.includes(text), { selector, text }, { timeout: 10000 });
}
async function setCopy(page, data) {
  await page.locator('#import-file').setInputFiles({
    name: 'catalogue.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data))
  });
}
async function restored(page) {
  await page.locator('#copy-confirm').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => !document.querySelector('#add-folder').disabled);
  await untilText(page, '#status', 'Copie restaurée');
}
async function main() {
  let browser, context, releaseGate;
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROMIUM_PATH || undefined,
      args: process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : []
    });
    context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: true });
    const external = [], errors = [];
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) { external.push(url.origin); return route.abort(); }
      return route.continue();
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin + '/assets/index.html', { waitUntil: 'domcontentloaded' });
    await untilText(page, '#status', 'Bibliothèque prête');
    assert.equal(await page.locator('.media-card').count(), 0);
    assert.equal(requests.filter(r => r.pathname.includes('/folder/')).length, 0);
    assert.equal(await page.locator('#scan').isDisabled(), true);

    // Cancel the host picker, then authorize two distinct folders.
    picker = [null, ...grants];
    await page.locator('#add-folder').click();
    await untilText(page, '#status', 'Sélection du dossier annulée');
    await page.locator('#add-folder').click();
    await untilText(page, '#status', 'Dossier autorisé');
    await page.locator('#add-folder').click();
    await page.waitForFunction(() => document.querySelectorAll('#sources li').length === 2);
    await page.locator('#scan').click();
    await untilText(page, '#status', 'Scan terminé');
    assert.equal(await page.locator('.media-card').count(), 2);

    await page.locator('#search').fill('ete');
    assert.equal(await page.locator('.media-card').count(), 1);
    const card = page.locator('.media-card').filter({ has: page.getByRole('button', { name: 'Été', exact: true }) });
    await card.locator('.card-favorite').click();
    await untilText(page, '#status', 'Favoris enregistrés');
    await page.locator('#search').fill('');
    await page.locator('[data-filter="favorite"]').click();
    assert.equal(await page.locator('.media-card').count(), 1);
    await page.getByRole('button', { name: 'Été', exact: true }).click();
    await page.locator('#detail-opened').click();
    await untilText(page, '#status', 'Dernière ouverture enregistrée');
    assert.match(await page.locator('#detail-last-opened').innerText(), /Marqué ouvert/);
    await page.locator('#detail-back').click();
    await page.locator('[data-filter="recent"]').click();
    assert.equal(await page.locator('.media-card').count(), 1);
    await page.locator('[data-filter="all"]').click();

    // Export through the UI and restore the resulting copy from memory.
    await page.locator('#export').click();
    const downloadPromise = page.waitForEvent('download');
    await page.locator('#copy-accept').click();
    const download = await downloadPromise;
    const stream = await download.createReadStream();
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    const copy = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    assert.equal(copy.schemaVersion, 1);
    assert.equal(copy.items[0].grantId, undefined);
    await setCopy(page, copy);
    await page.locator('#copy-confirm').waitFor({ state: 'visible' });
    await page.locator('#copy-accept').click();
    await restored(page);

    // A legacy copy requires an explicit mapping to a currently authorized folder.
    const legacy = {
      grantIds: ['old-a'], scannedAt: 123,
      items: [{ id: 'old-a:Été.mp4', grantId: 'old-a', relativePath: 'Été.mp4',
        mediaPath: 'Été.mp4', type: 'movie', title: 'Été' }]
    };
    await setCopy(page, legacy);
    await page.locator('#legacy-map').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#copy-accept').isDisabled(), true);
    await page.locator('#legacy-old-source').selectOption('old-a');
    await page.locator('#legacy-new-source').selectOption('/test/Films A');
    await page.locator('#legacy-assign').click();
    await page.locator('#copy-accept').click();
    await restored(page);
    await setCopy(page, copy);
    await page.locator('#copy-confirm').waitFor({ state: 'visible' });
    await page.locator('#copy-accept').click();
    await restored(page);

    const beforeInvalid = writes;
    const invalid = JSON.parse(JSON.stringify(copy));
    invalid.items[0].sourcePath = '/other/private';
    await setCopy(page, invalid);
    await page.locator('#copy-confirm').waitFor({ state: 'visible' });
    await page.locator('#copy-accept').click();
    await page.locator('#retry').waitFor({ state: 'visible' });
    assert.equal(writes, beforeInvalid);
    await page.locator('#retry').click();
    await untilText(page, '#status', 'Catalogue et autorisations actualisés');

    // Hold a folder response until cancellation has been observed.
    gate = new Promise(resolve => { releaseGate = resolve; });
    const listingStarted = new Promise(resolve => { notifyListing = resolve; });
    const beforeCancel = writes;
    await page.locator('#scan').click();
    let listingTimer;
    try {
      await Promise.race([listingStarted, new Promise((_, reject) => {
        listingTimer = setTimeout(() => reject(Error('Folder request did not start.')), 10000);
      })]);
    } finally { clearTimeout(listingTimer); }
    await page.locator('#cancel-scan').click();
    await untilText(page, '#status', 'Scan annulé');
    assert.equal(writes, beforeCancel);
    releaseGate(); releaseGate = null; gate = null;

    // A storage error must leave the saved copy intact.
    const beforeFailure = JSON.stringify(saved);
    failWrites = true;
    await page.locator('.media-card').first().locator('.card-favorite').click();
    await page.locator('#retry').waitFor({ state: 'visible' });
    assert.equal(JSON.stringify(saved), beforeFailure);
    failWrites = false;
    await page.locator('#retry').click();
    await untilText(page, '#status', 'Catalogue et autorisations actualisés');

    // Revocation removes titles and preferences from the view and storage.
    authorized = [grants[1]];
    await page.locator('#refresh').click();
    await untilText(page, '#status', 'Catalogue et autorisations actualisés');
    assert.equal(await page.locator('.media-card').count(), 1);
    assert.equal(await page.getByRole('button', { name: 'Été', exact: true }).count(), 0);
    assert.ok(!JSON.stringify(saved).includes('Été'));
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ result: 'PASS', scenarios: [
      'first launch', 'picker cancellation', 'two sources', 'search', 'favorites',
      'last opened', 'export/import', 'legacy mapping', 'invalid import', 'scan cancellation',
      'save failure', 'revocation'
    ], externalRequests: external.length, pageErrors: errors.length }));
  } finally {
    if (releaseGate) releaseGate();
    if (context) await context.close();
    if (browser) await browser.close();
    server.close();
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
