#!/usr/bin/env node
'use strict';

// Création de comptes synthétiques via l'interface Peergos stock locale.
// Sources consultées le 2026-12-15
// https://github.com/Peergos/web-ui/blob/d240ea420338713aa8ac6c4c1b2bba08aaf79dd5/src/components/Signup.vue
// https://github.com/Peergos/web-ui/blob/d240ea420338713aa8ac6c4c1b2bba08aaf79dd5/src/components/App.vue
//
// STOCK_ACCOUNTS_LOCAL_TEST_ONLY=1 STOCK_ACCOUNTS_ACCEPT_LOCAL_TERMS=1
// PEERGOS_A_ACCOUNTS='[{"username":"...","password":"..."}]'
// PEERGOS_B_ACCOUNTS='[{"username":"...","password":"..."}]'
// node stock-accounts.cjs
//
// Exporter les variables dans l'environnement du processus sans les écrire
// dans un fichier suivi par Git. Une liste peut contenir plusieurs comptes
// sur la même instance. À défaut, PEERGOS_A_USERNAME / PEERGOS_A_PASSWORD
// et leurs équivalents B définissent un compte par instance.
// --check-config vérifie uniquement la configuration, sans navigateur.
// --verify vérifie les connexions existantes sans créer de compte.
// Playwright via NODE_PATH ou PLAYWRIGHT_CORE. CHROMIUM_PATH et
// CHROMIUM_NO_SANDBOX=1 sont facultatifs. Aucun compte n'est supprimé.
// Le consentement aux conditions ne concerne que ces instances de test.

const origins = Object.freeze({ A: 'http://localhost:18991', B: 'http://localhost:18992' });
const USERNAME = /^[a-z0-9](?:[a-z0-9]|[-](?=[a-z0-9])){0,31}$/;
const TIMEOUT = 180000;
let stage = 'configuration';

function accountsFor(id, env) {
  let accounts;
  const raw = env['PEERGOS_' + id + '_ACCOUNTS'];
  if (raw !== undefined) {
    try { accounts = JSON.parse(raw); } catch { throw Error('Invalid accounts'); }
  } else {
    accounts = [{ username: env['PEERGOS_' + id + '_USERNAME'], password: env['PEERGOS_' + id + '_PASSWORD'] }];
  }
  if (!Array.isArray(accounts) || !accounts.length || accounts.length > 10) throw Error('Invalid accounts');
  const seen = new Set();
  for (const account of accounts) {
    if (!account || typeof account.username !== 'string' || !USERNAME.test(account.username) ||
        typeof account.password !== 'string' || account.password.length < 12 ||
        account.password.length > 512 || seen.has(account.username)) throw Error('Invalid accounts');
    seen.add(account.username);
  }
  return accounts;
}

function localRequest(value, origin) {
  try {
    const url = new URL(value);
    if (['about:', 'blob:', 'data:'].includes(url.protocol)) return true;
    return url.origin === origin || url.origin === origin.replace(/^http:/, 'ws:');
  } catch { return false; }
}

function log(id, index, result) {
  process.stdout.write(JSON.stringify({ instance: id, account: index + 1, result }) + '\n');
}

async function createAccount(page, origin, account, verifyOnly) {
  stage = verifyOnly ? 'verify-login' : 'signup';
  await page.goto(origin + (verifyOnly ? '/' : '/?signup=true'), { waitUntil: 'domcontentloaded' });
  if (verifyOnly) {
    const form = page.locator('.app-login');
    await form.locator('input[name="username"]').waitFor({ state: 'visible', timeout: TIMEOUT });
    await form.locator('input[name="username"]').fill(account.username);
    await form.locator('input[name="password"]').fill(account.password);
    const stay = form.locator('input[name="stayLoggedIn"]');
    if (await stay.count()) await stay.uncheck();
    await form.getByRole('button', { name: /^(sign in|log in|login)$/i }).click();
  } else {
    const form = page.locator('.app-signup');
    await form.locator('input[name="username"]').waitFor({ state: 'visible', timeout: TIMEOUT });
    const passwords = form.locator('input[name="password"]');
    if (await passwords.count() !== 2) throw Error('Unexpected signup form');
    await form.locator('input[name="username"]').fill(account.username);
    await passwords.nth(0).fill(account.password);
    await passwords.nth(1).fill(account.password);
    await form.locator('input[name="safePassword"]').check();
    await form.locator('input[name="tosAccepted"]').check();
    await form.locator('button.signup').click();
  }
  // La barre de navigation apparaît après l'ouverture effective du compte.
  await page.locator('nav.app-navigation').waitFor({ state: 'visible', timeout: TIMEOUT });
}

async function run() {
  const option = process.argv[2] || '';
  if (option === '--help' || option === '-h') {
    console.log('Usage: stock-accounts.cjs [--check-config|--verify]\n' +
      'Origines fixes http://localhost:18991 et :18992.\n' +
      'Configurer PEERGOS_A_ACCOUNTS / PEERGOS_B_ACCOUNTS en JSON et les deux consentements documentés dans le fichier.');
    return;
  }
  if (!['', '--check-config', '--verify'].includes(option)) throw Error('Unknown option');
  const accounts = Object.fromEntries(Object.keys(origins).map(id => [id, accountsFor(id, process.env)]));
  // Refuser toute redirection de configuration vers une autre instance.
  for (const id of Object.keys(origins)) {
    const supplied = process.env['PEERGOS_' + id + '_URL'];
    if (supplied && supplied.replace(/\/$/, '') !== origins[id]) throw Error('Unexpected origin');
  }
  if (option === '--check-config') {
    console.log(JSON.stringify({ result: 'PASS', counts: { A: accounts.A.length, B: accounts.B.length } }));
    return;
  }
  if (process.env.STOCK_ACCOUNTS_LOCAL_TEST_ONLY !== '1' ||
      (option !== '--verify' && process.env.STOCK_ACCOUNTS_ACCEPT_LOCAL_TERMS !== '1'))
    throw Error('Explicit local test consent required');
  const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
  const browser = await chromium.launch({
    headless: true, executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ['--no-proxy-server', '--host-resolver-rules=EXCLUDE localhost, MAP * ~NOTFOUND',
      ...(process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : [])]
  });
  try {
    for (const [id, origin] of Object.entries(origins)) {
      for (let index = 0; index < accounts[id].length; index++) {
        const context = await browser.newContext({ locale: 'en-US' });
        try {
          // Les ressources des service workers peuvent échapper au routage
          // Playwright. La résolution Chromium bloque aussi les hôtes externes.
          await context.route('**/*', route =>
            localRequest(route.request().url(), origin) ? route.continue() : route.abort());
          if (typeof context.routeWebSocket === 'function')
            await context.routeWebSocket('**/*', ws =>
              localRequest(ws.url(), origin) ? ws.connectToServer() : ws.close());
          const page = await context.newPage();
          await createAccount(page, origin, accounts[id][index], option === '--verify');
          log(id, index, option === '--verify' ? 'VERIFIED' : 'CREATED');
        } finally { await context.close().catch(() => {}); }
      }
    }
  } finally { await browser.close().catch(() => {}); }
}

if (require.main === module) run().catch(() => {
  // Les erreurs Playwright peuvent contenir les valeurs des formulaires.
  process.stderr.write(JSON.stringify({ step: stage, result: 'NOT_VERIFIED' }) + '\n');
  process.exitCode = 1;
});

module.exports = { accountsFor, localRequest };
