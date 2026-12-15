const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const root = path.resolve(__dirname, '../peergos-mediacenter/assets');
const mockClient = `
window.__writes = [];
window.PeergosClient = {
  async init() { return {grants:[{grantId:'test-grant',path:'/test',persist:true}]}; },
  async listGrants() { return [{grantId:'test-grant',path:'/test',persist:true}]; },
  async readData() { return null; },
  async writeData(name, value) { window.__writes.push({name,value}); }
};`;
const mockScanner = `window.MediaScanner = {async scan() {return {items:[
 {id:'one',grantId:'test-grant',type:'movie',title:'Été',year:2020,mediaPath:'Films/Été.mp4'}
]};}};`;
const server = http.createServer((req, res) => {
 const url = new URL(req.url, 'http://localhost');
 const prefix = '/modules/peergos-mediacenter/assets/';
 if (url.pathname === '/guuu-tmdb/3/search/movie') {
   assert.equal(url.searchParams.get('query'), 'Été');
   assert.equal(req.headers.authorization, 'Bearer synthetic_token_123');
   res.writeHead(200, {'Content-Type':'application/json'}); return res.end(JSON.stringify({results:[{id:10,title:'Été',release_date:'2020-06-01'}]}));
 }
 if (url.pathname === '/guuu-tmdb/3/movie/10') {
   res.writeHead(200, {'Content-Type':'application/json'}); return res.end(JSON.stringify({id:10,title:'Été',release_date:'2020-06-01',overview:'Synopsis'}));
 }
 if (!url.pathname.startsWith(prefix)) { res.writeHead(404); return res.end(); }
 const relative = url.pathname.slice(prefix.length);
 if (relative === 'js/peergos-client.js' || relative === 'js/scanner.js') {
   res.writeHead(200, {'Content-Type':'text/javascript'}); return res.end(relative.includes('client') ? mockClient : mockScanner);
 }
 const file = path.resolve(root, relative);
 if (!file.startsWith(root + '/') || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end(); }
 res.writeHead(200, {'Content-Type':file.endsWith('.html')?'text/html':file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'application/octet-stream'});
 fs.createReadStream(file).pipe(res);
});
(async () => {
 await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
 const origin = 'http://127.0.0.1:' + server.address().port;
 const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true,args:process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : []});
 try {
  const page = await browser.newPage({serviceWorkers:'block'});
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => Object.defineProperty(navigator,'serviceWorker',{value:{controller:{scriptURL:location.origin + '/guuu-sw-sandbox.js'}}}));
  await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
  await page.goto(origin + '/modules/peergos-mediacenter/assets/index.html?pgi=' + 'a'.repeat(32));
  await page.locator('#metadata-batch summary').click();
  await page.locator('#batch-token').fill('synthetic_token_123');
  await page.locator('#batch-search').click();
  await page.locator('#batch-results input').waitFor({timeout:15000});
  assert.equal(await page.locator('#batch-token').inputValue(), '');
  await page.locator('#batch-results input').check();
  await page.locator('#batch-apply').click();
  await page.waitForFunction(() => window.__writes.some(x => x.name === 'catalog.json' && x.value.items.some(i => i.metadataOverride?.id === 10)));
  assert.deepEqual(errors, []);
  console.log('PASS recherche, consentement, effacement du jeton et sauvegarde synthétiques');
 } finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); server.close(); process.exitCode = 1; });
