#!/usr/bin/env node
'use strict';

// Recette facultative sur DEUX instances Peergos locales et jetables.
// Sources des sélecteurs consultées le 2026-12-15
// https://github.com/Peergos/web-ui/tree/d240ea420338713aa8ac6c4c1b2bba08aaf79dd5
// https://playwright.dev/docs/locators
//
// Usage
//   node stock-ui.cjs --help
//   STOCK_UI_ZIP=/path/package.zip node stock-ui.cjs --check-zip
//   STOCK_UI_LOCAL_TEST_ONLY=1 STOCK_UI_ZIP=/path/package.zip \
//   PEERGOS_A_URL=http://localhost:18081 PEERGOS_B_URL=http://localhost:18082 \
//   PEERGOS_A_USERNAME=... PEERGOS_A_PASSWORD=... \
//   PEERGOS_B_USERNAME=... PEERGOS_B_PASSWORD=... node stock-ui.cjs
//
// Fournir Playwright via NODE_PATH ou PLAYWRIGHT_CORE. CHROMIUM_PATH et
// CHROMIUM_NO_SANDBOX=1 sont facultatifs. STOCK_UI_IGNORE_TLS_ERRORS=1
// autorise les certificats locaux de test. L'interface attendue est en anglais.
// Les comptes doivent être précréés, vierges et réservés à cette recette.
// Le script téléverse le ZIP, son dossier extrait et des sons synthétiques.
// Il ne crée ni compte ni serveur et ne supprime pas les données des comptes.
// Aucun mot de passe, chemin de compte, trace ou capture n'est écrit dans les
// rapports. Les contextes navigateur et les fichiers temporaires sont supprimés.
//
// La lecture déléguée dépend du lecteur natif offert par la version Peergos.
// Si le menu View ou un élément audio/vidéo n'est pas disponible, la recette
// signale l'étape non vérifiée. Le choix de lecteur externe, la position réelle
// de lecture et les variantes zéro/deux lecteurs nécessitent une recette manuelle.

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const HELP = `Recette UI Peergos stock sur deux instances locales de test.
  node stock-ui.cjs --help
  STOCK_UI_ZIP=/path/package.zip node stock-ui.cjs --check-zip
  STOCK_UI_LOCAL_TEST_ONLY=1 STOCK_UI_ZIP=/path/package.zip \\
  PEERGOS_A_URL=http://localhost:18081 PEERGOS_B_URL=http://localhost:18082 \\
  PEERGOS_A_USERNAME=... PEERGOS_A_PASSWORD=... \\
  PEERGOS_B_USERNAME=... PEERGOS_B_PASSWORD=... node stock-ui.cjs
Playwright doit être disponible via NODE_PATH ou PLAYWRIGHT_CORE.
Options CHROMIUM_PATH, CHROMIUM_NO_SANDBOX=1, STOCK_UI_IGNORE_TLS_ERRORS=1.
Comptes de test précréés et vierges uniquement. Aucun nettoyage des comptes.`;

function localUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw Error('Invalid local URL'); }
  if (!['http:', 'https:'].includes(url.protocol) || !['localhost', '127.0.0.1'].includes(url.hostname)
      || !url.port || Number(url.port) < 1024 || url.username || url.password
      || url.pathname !== '/' || url.search || url.hash) throw Error('Invalid local URL');
  return url;
}

function permittedUrl(value, base) {
  try {
    const url = new URL(value);
    if (['about:', 'blob:', 'data:'].includes(url.protocol)) return true;
    const host = url.hostname;
    const localHost = host === base.hostname ||
      (base.hostname === 'localhost' && host.endsWith('.localhost') && /^[a-z0-9.-]+$/.test(host));
    const protocol = url.protocol === base.protocol ||
      (base.protocol === 'http:' && url.protocol === 'ws:') ||
      (base.protocol === 'https:' && url.protocol === 'wss:');
    return localHost && protocol && url.port === base.port && !url.username && !url.password;
  } catch { return false; }
}

function zipCommand(args, limit) {
  // unzip lit les entrées comme des octets, sans extraire de lien symbolique.
  try { return execFileSync('unzip', args, { maxBuffer: limit, stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch { throw Error('Cannot read ZIP'); }
}

function inspectZip(filename) {
  if (!filename) throw Error('ZIP required');
  const zip = path.resolve(filename);
  if (!fs.statSync(zip).isFile() || fs.statSync(zip).size > 64 * 1024 * 1024) throw Error('Invalid ZIP');
  const checksumFile = zip + '.sha256';
  const expected = process.env.STOCK_UI_SHA256 ||
    (fs.existsSync(checksumFile) ? fs.readFileSync(checksumFile, 'utf8').trim().split(/\s+/)[0] : '');
  if (expected && (!/^[a-f0-9]{64}$/i.test(expected) ||
      crypto.createHash('sha256').update(fs.readFileSync(zip)).digest('hex') !== expected.toLowerCase()))
    throw Error('ZIP checksum mismatch');
  const names = zipCommand(['-Z1', zip], 128 * 1024).toString('utf8').trimEnd().split('\n');
  if (!names.length || names.length > 200 || new Set(names).size !== names.length ||
      names.some(name => !/^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+$/.test(name) ||
        name.split('/').some(part => part === '.' || part === '..')) ||
      !names.includes('peergos-app.json') || !names.includes('assets/index.html')) throw Error('Invalid ZIP layout');
  const manifest = JSON.parse(zipCommand(['-p', zip, 'peergos-app.json'], 64 * 1024).toString('utf8'));
  if (manifest.displayName !== 'GUUU_Media_Center' || !manifest.launchable ||
      !Array.isArray(manifest.permissions) || manifest.permissions.length !== 2 ||
      !['STORE_APP_DATA', 'READ_CHOSEN_FOLDER'].every(p => manifest.permissions.includes(p)))
    throw Error('Unexpected app manifest');
  return { zip, names };
}

function stageFiles(root, archive) {
  const app = path.join(root, 'GUUU-Media-Center');
  fs.mkdirSync(app);
  let total = 0;
  for (const name of archive.names) {
    const bytes = zipCommand(['-p', archive.zip, name], 32 * 1024 * 1024);
    total += bytes.length;
    if (total > 64 * 1024 * 1024) throw Error('ZIP too large');
    const out = path.join(app, ...name.split('/'));
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, bytes, { flag: 'wx' });
  }
  // Un fichier WAV PCM synthétique de deux secondes, sans métadonnées privées.
  const rate = 16000, samples = rate * 2, audio = Buffer.alloc(44 + samples * 2);
  audio.write('RIFF', 0); audio.writeUInt32LE(audio.length - 8, 4); audio.write('WAVEfmt ', 8);
  audio.writeUInt32LE(16, 16); audio.writeUInt16LE(1, 20); audio.writeUInt16LE(1, 22);
  audio.writeUInt32LE(rate, 24); audio.writeUInt32LE(rate * 2, 28);
  audio.writeUInt16LE(2, 32); audio.writeUInt16LE(16, 34);
  audio.write('data', 36); audio.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) audio.writeInt16LE(Math.round(4000 * Math.sin(2 * Math.PI * 440 * i / rate)), 44 + 2 * i);
  for (const dir of ['Media-A', 'Media-B']) {
    fs.mkdirSync(path.join(root, dir, 'Saison'), { recursive: true });
    fs.writeFileSync(path.join(root, dir, 'Été.wav'), audio);
    fs.writeFileSync(path.join(root, dir, 'Saison', 'Épisode.wav'), audio);
  }
  return app;
}

const TIMEOUT = 90000;
const APP = 'GUUU_Media_Center';
let stage = 'configuration';
let incomplete = false;
function step(name) { stage = name; }
function report(name, result = 'PASS') {
  if (result === 'NOT_VERIFIED') incomplete = true;
  process.stdout.write(JSON.stringify({ step: name, result }) + '\n');
}

async function login(page, base, credentials) {
  step('login');
  await page.goto(base.href, { waitUntil: 'domcontentloaded' });
  const username = page.locator('input[name="username"]');
  const password = page.locator('input[name="password"]');
  await username.waitFor({ state: 'visible', timeout: TIMEOUT });
  await username.fill(credentials.username);
  await password.fill(credentials.password);
  const stay = page.locator('input[name="stayLoggedIn"]');
  if (await stay.count()) await stay.uncheck();
  await page.locator('.app-login').getByRole('button', { name: /^(log ?in|sign ?in)$/i }).click();
  await page.locator('nav.app-navigation').waitFor({ state: 'visible', timeout: TIMEOUT });
  report('login');
}

async function navigateView(page, label) {
  const nav = page.locator('nav.app-navigation');
  // Le libellé existe aussi dans une infobulle. Le bouton de la ligne est ciblé.
  const row = nav.locator('.menu-item').filter({ has: page.locator('.menu__name', { hasText: new RegExp('^' + label + '\\s*$') }) });
  await row.getByRole('button').click();
}

async function drive(page) {
  await navigateView(page, 'Drive');
  await page.locator('#dnd').waitFor({ state: 'visible', timeout: TIMEOUT });
}

function entry(page, name) {
  const text = page.getByText(name, { exact: true });
  return page.locator('article.grid-card, tr.table__item').filter({ has: text });
}

async function openEntry(page, name) {
  const row = entry(page, name);
  await row.waitFor({ state: 'visible', timeout: TIMEOUT });
  const grid = row.locator('figure');
  if (await grid.count()) await grid.click();
  else await row.locator('td.file').click();
}

async function entryMenu(page, name) {
  const row = entry(page, name);
  await row.waitFor({ state: 'visible', timeout: TIMEOUT });
  await row.getByRole('button', { name: 'menu', exact: true }).click();
}

async function upload(page, file, name, directory = false) {
  const input = page.locator(directory ? '#uploadDirectoriesInput' : '#uploadFileInput');
  await input.setInputFiles(file);
  await entry(page, name).waitFor({ state: 'visible', timeout: TIMEOUT });
}

async function installationDialog(page) {
  const dialog = page.getByRole('dialog', { name: 'App Installation' });
  await dialog.waitFor({ state: 'visible', timeout: TIMEOUT });
  const details = await dialog.innerText();
  if (!details.includes(APP) || !/folder/i.test(details) || !/data/i.test(details))
    throw Error('Unexpected installation permissions');
  return dialog;
}

async function install(page, app, zip, zipName) {
  step('drive-upload');
  await drive(page);
  await upload(page, zip, zipName);
  // Peergos peut parcourir un ZIP comme un dossier. L'installation depuis
  // l'archive dépend de la version. Le dossier extrait reste le parcours garanti.
  step('zip-browse');
  try {
    await openEntry(page, zipName);
    await entry(page, 'peergos-app.json').waitFor({ state: 'visible', timeout: 15000 });
    report('zip-browse');
    // Certaines versions permettent de préparer l'installation depuis le ZIP.
    // Annuler l'aperçu évite de remplacer l'app lors du parcours par dossier.
    await entryMenu(page, 'peergos-app.json');
    const installAction = page.locator('#app-install');
    if (!await installAction.count()) throw Error('ZIP install action unavailable');
    await installAction.click();
    const preview = await installationDialog(page);
    await preview.getByRole('button', { name: 'Cancel', exact: true }).click();
    await preview.waitFor({ state: 'hidden', timeout: TIMEOUT });
    report('zip-install-preview');
  } catch {
    const cancel = page.getByRole('dialog', { name: 'App Installation' })
      .getByRole('button', { name: 'Cancel', exact: true });
    if (await cancel.isVisible()) await cancel.click();
    await page.keyboard.press('Escape');
    report('zip-browse-or-install-preview', 'NOT_VERIFIED');
  }
  await drive(page);
  step('folder-upload');
  await upload(page, app, path.basename(app), true);
  await openEntry(page, path.basename(app));
  await entry(page, 'assets').waitFor({ state: 'visible', timeout: TIMEOUT });
  await entry(page, 'peergos-app.json').waitFor({ state: 'visible', timeout: TIMEOUT });
  step('install');
  await entryMenu(page, 'peergos-app.json');
  await page.locator('#app-install').click();
  const dialog = await installationDialog(page);
  await dialog.getByRole('button', { name: 'Install', exact: true }).click();
  await dialog.waitFor({ state: 'hidden', timeout: TIMEOUT });
  report('install');
}

async function launch(page) {
  step('launch');
  await navigateView(page, 'Launcher');
  const tile = page.getByRole('button', { name: APP, exact: true });
  await tile.waitFor({ state: 'visible', timeout: TIMEOUT });
  await tile.click();
  // AppSandbox crée sandboxId, puis sandbox.js crée appSandboxId.
  const frame = page.frameLocator('#sandboxId').frameLocator('#appSandboxId');
  await frame.getByRole('heading', { name: 'Media Center', exact: true }).waitFor({ state: 'visible', timeout: TIMEOUT });
  await frame.locator('#add-folder:not([disabled])').waitFor({ state: 'visible', timeout: TIMEOUT });
  return frame;
}

async function pickFolder(page, frame, name) {
  await frame.getByRole('button', { name: 'Choisir un dossier', exact: true }).click();
  const picker = page.locator('.fp-picker[role="dialog"]');
  await picker.waitFor({ state: 'visible', timeout: TIMEOUT });
  // Le sélecteur affiche l'arbre de l'utilisateur. Déplier la racine si nécessaire.
  const label = picker.getByText(name, { exact: true });
  if (!await label.isVisible()) {
    const root = picker.locator('[role="tree"] > [role="treeitem"]').first();
    if (await root.getAttribute('aria-expanded') === 'false') await root.locator('.fp-row__twisty').click();
    await label.waitFor({ state: 'visible', timeout: TIMEOUT });
  }
  const row = picker.locator('.fp-row').filter({ has: page.getByText(name, { exact: true }) });
  await row.waitFor({ state: 'visible', timeout: TIMEOUT });
  await row.locator('.fp-row__name').click();
  if (!await row.locator('input[type="checkbox"]').isChecked()) throw Error('Folder not selected');
  // Ne jamais approuver une demande d'écriture.
  const write = picker.getByRole('checkbox', { name: /write|change files/i });
  if (await write.count() && await write.isChecked()) throw Error('Unexpected write permission');
  const persist = picker.getByRole('checkbox', { name: /persist|remember|revoke/i });
  if (await persist.count() !== 1) throw Error('Persistence control unavailable');
  if (!await persist.isChecked()) await persist.check();
  await picker.getByRole('button', { name: /^(select|choose|allow)$/i }).click();
  await picker.waitFor({ state: 'hidden', timeout: TIMEOUT });
  await frame.getByText(name, { exact: false }).first().waitFor({ state: 'visible', timeout: TIMEOUT });
}

async function catalogue(page, frame) {
  step('first-launch');
  await frame.getByText('Votre bibliothèque est vide', { exact: true }).waitFor({ state: 'visible', timeout: TIMEOUT });
  step('picker-cancel');
  await frame.getByRole('button', { name: 'Choisir un dossier', exact: true }).click();
  const picker = page.locator('.fp-picker[role="dialog"]');
  await picker.waitFor({ state: 'visible', timeout: TIMEOUT });
  await picker.getByRole('button', { name: 'Cancel', exact: true }).click();
  await picker.waitFor({ state: 'hidden', timeout: TIMEOUT });
  step('select-folders');
  await pickFolder(page, frame, 'Media-A');
  await pickFolder(page, frame, 'Media-B');
  step('scan');
  await frame.getByRole('button', { name: 'Scanner les dossiers', exact: true }).click();
  await frame.locator('#scan:not([disabled])').waitFor({ state: 'visible', timeout: TIMEOUT });
  await frame.getByText('Scan terminé. Catalogue enregistré.', { exact: true }).waitFor({ state: 'visible', timeout: TIMEOUT });
  assert.equal(await frame.locator('.media-card').count(), 4);
  await frame.getByRole('button', { name: 'Scanner les dossiers', exact: true }).click();
  await frame.locator('#scan:not([disabled])').waitFor({ state: 'visible', timeout: TIMEOUT });
  await frame.getByText('Scan terminé. Catalogue enregistré.', { exact: true }).waitFor({ state: 'visible', timeout: TIMEOUT });
  assert.equal(await frame.locator('.media-card').count(), 4);
  step('search-favorite');
  await frame.getByRole('searchbox', { name: 'Rechercher un média' }).fill('ete');
  assert.equal(await frame.locator('.media-card').count(), 2);
  await frame.locator('.media-card').first().getByRole('button', { name: 'Ajouter aux favoris' }).click();
  await frame.getByRole('button', { name: 'Favoris', exact: true }).click();
  assert.equal(await frame.locator('.media-card').count(), 1);
  await frame.locator('.media-card .card-title').click();
  await frame.getByRole('button', { name: 'Marquer comme ouvert' }).click();
  await frame.getByText('Dernière ouverture enregistrée.', { exact: true }).waitFor({ state: 'visible', timeout: TIMEOUT });
  await frame.getByRole('button', { name: 'Retour à la bibliothèque' }).click();
  report('catalogue-search-favorite-last-opened');
}

async function delegatedPlayback(page) {
  step('delegated-playback');
  await drive(page);
  await openEntry(page, 'Media-A');
  await entry(page, 'Été.wav').waitFor({ state: 'visible', timeout: TIMEOUT });
  await entryMenu(page, 'Été.wav');
  // Le lecteur natif est sélectionné depuis le Drive. Ne pas sélectionner
  // GUUU Media Center dans Open with, ce qui rouvrirait la bibliothèque.
  const view = page.locator('#gallery, #view-markup, #view-html').first();
  if (!await view.count()) { await page.keyboard.press('Escape'); report('delegated-playback', 'NOT_VERIFIED'); return; }
  await view.click();
  try {
    const media = page.locator('audio, video').first();
    await media.waitFor({ state: 'attached', timeout: 15000 });
    const playing = await media.evaluate(async element => {
      await element.play();
      return !element.paused;
    });
    if (!playing) throw Error('Playback not started');
    report('delegated-playback');
  } catch { report('delegated-playback', 'NOT_VERIFIED'); }
}

async function run() {
  const arg = process.argv[2];
  if (arg === '--help' || arg === '-h') { console.log(HELP); return; }
  if (arg && arg !== '--check-zip') throw Error('Unknown option');
  const archive = inspectZip(process.env.STOCK_UI_ZIP);
  if (arg === '--check-zip') { report('zip-check'); return; }
  if (process.env.STOCK_UI_LOCAL_TEST_ONLY !== '1') throw Error('Local test consent required');
  const bases = ['A', 'B'].map(id => localUrl(process.env['PEERGOS_' + id + '_URL']));
  if (bases[0].port === bases[1].port) throw Error('Two distinct local ports required');
  // Peergos construit le domaine du bac à sable à partir de location.host.
  if (bases.some(base => base.hostname !== 'localhost')) throw Error('Use localhost for Peergos sandbox subdomains');
  const credentials = ['A', 'B'].map(id => ({
    username: process.env['PEERGOS_' + id + '_USERNAME'],
    password: process.env['PEERGOS_' + id + '_PASSWORD']
  }));
  if (credentials.some(c => !c.username || !c.password)) throw Error('Test credentials required');
  const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'guuu-stock-ui-'));
  let browser;
  const contexts = [];
  try {
    const app = stageFiles(temp, archive);
    browser = await chromium.launch({
      headless: true, executablePath: process.env.CHROMIUM_PATH || undefined,
      args: ['--no-proxy-server', '--host-resolver-rules=MAP *.localhost 127.0.0.1, EXCLUDE localhost, EXCLUDE 127.0.0.1, MAP * ~NOTFOUND',
        ...(process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : [])]
    });
    const pages = [];
    for (let i = 0; i < bases.length; i++) {
      const base = bases[i];
      const context = await browser.newContext({ locale: 'en-US',
        ignoreHTTPSErrors: process.env.STOCK_UI_IGNORE_TLS_ERRORS === '1' });
      contexts.push(context);
      // Service workers restent actifs, car le bac à sable Peergos en dépend.
      // Les routes et la résolution Chromium limitent les connexions au port local.
      await context.route('**/*', route => permittedUrl(route.request().url(), base) ? route.continue() : route.abort());
      if (typeof context.routeWebSocket === 'function')
        await context.routeWebSocket('**/*', ws => permittedUrl(ws.url(), base) ? ws.connectToServer() : ws.close());
      const page = await context.newPage();
      pages.push(page);
      await login(page, base, credentials[i]);
      await install(page, app, archive.zip, path.basename(archive.zip));
      if (i === 0) {
        step('fixture-upload');
        await drive(page);
        for (const name of ['Media-A', 'Media-B']) await upload(page, path.join(temp, name), name, true);
      }
    }
    const a = await launch(pages[0]);
    await catalogue(pages[0], a);
    const b = await launch(pages[1]);
    step('account-isolation');
    await b.getByText('Votre bibliothèque est vide', { exact: true }).waitFor({ state: 'visible', timeout: TIMEOUT });
    assert.equal(await b.locator('.media-card').count(), 0);
    assert.equal(await b.getByText('Été', { exact: true }).count(), 0);
    report('account-isolation');
    await delegatedPlayback(pages[0]);
    report('recette', incomplete ? 'PARTIAL' : 'COMPLETE');
    if (incomplete) process.exitCode = 2;
  } finally {
    for (const context of contexts) await context.close().catch(() => {});
    if (browser) await browser.close().catch(() => {});
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

if (require.main === module) run().catch(() => {
  // Les erreurs Playwright peuvent inclure des valeurs saisies ou des URL.
  process.stderr.write(JSON.stringify({ step: stage, result: 'NOT_VERIFIED' }) + '\n');
  process.exitCode = 1;
});

module.exports = { localUrl, permittedUrl, inspectZip };
