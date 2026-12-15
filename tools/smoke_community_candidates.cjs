#!/usr/bin/env node
// Optional Chromium smoke test. Uses synthetic fixtures and a loopback mock.
// Install playwright-core separately and set PLAYWRIGHT_CORE to its module path.
'use strict';
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const checkout = path.resolve(process.argv[2] || '');
const revision = '0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7';
assert.equal(execFileSync('git', ['-C', checkout, 'rev-parse', 'HEAD'], {encoding:'utf8'}).trim(), revision);
assert.equal(execFileSync('git', ['-C', checkout, 'status', '--porcelain', '--untracked-files=no'], {encoding:'utf8'}).trim(), '');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'guuu-community-smoke-'));
const fixtures = `
import sys, struct, zlib
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED, ZIP_STORED
p=Path(sys.argv[1])
def chunk(t,d): return struct.pack('>I',len(d))+t+d+struct.pack('>I',zlib.crc32(t+d)&0xffffffff)
w,h=32,24
raw=b''.join(b'\\0'+bytes([35,120,190])*w for _ in range(h))
(p/'synthetic.png').write_bytes(b'\\x89PNG\\r\\n\\x1a\\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',w,h,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(raw))+chunk(b'IEND',b''))
(p/'synthetic.drawio').write_text('<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel>')
with ZipFile(p/'synthetic.epub','w') as z:
 z.writestr('mimetype','application/epub+zip',compress_type=ZIP_STORED)
 for name, data in {
 'META-INF/container.xml':'<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
 'OEBPS/content.opf':'<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:synthetic</dc:identifier><dc:title>Test</dc:title><dc:language>fr</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="ch" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="ch"/></spine></package>',
 'OEBPS/nav.xhtml':'<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Test</title></head><body><nav epub:type="toc"><ol><li><a href="chapter.xhtml">Chapitre</a></li></ol></nav></body></html>',
 'OEBPS/chapter.xhtml':'<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Test</title></head><body><p>Texte synthétique de validation.</p></body></html>'
 }.items(): z.writestr(name,data,compress_type=ZIP_DEFLATED)
`;
execFileSync('python3', ['-c', fixtures, temp]);
execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','sine=frequency=440:sample_rate=44100','-t','3','-c:a','libmp3lame','-y',path.join(temp,'synthetic.mp3')]);
const types={'.html':'text/html','.js':'application/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.svg':'image/svg+xml','.epub':'application/epub+zip','.mp3':'audio/mpeg','.drawio':'application/xml'};
const names=['drawio','ebookreader','webamp','mini-photo-editor'];
const server=http.createServer((req,res)=>{
  const u=new URL(req.url,'http://127.0.0.1');
  if(req.method!=='GET'){res.writeHead(405);return res.end();}
  if(u.pathname==='/fixtures'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({files:['synthetic.mp3'],subFolders:[]}));}
  let file; const parts=u.pathname.split('/').filter(Boolean);
  if(parts[0]==='fixtures' && parts.length===2 && /^synthetic\.(png|mp3|epub|drawio)$/.test(parts[1])) file=path.join(temp,parts[1]);
  else if(names.includes(parts[0])) {
    const root=path.join(checkout,parts[0],'assets');
    file=path.resolve(root,...parts.slice(1));
    if(!file.startsWith(root+path.sep)){res.writeHead(400);return res.end();}
  }
  if(!file || !fs.existsSync(file) || !fs.statSync(file).isFile()){res.writeHead(404);return res.end();}
  res.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream');
  // Simulate the documented stock sandbox policy, without granting unsafe-eval.
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline' data:; img-src 'self' data: blob:; connect-src 'self' data:; media-src 'self' data: blob:; font-src 'self' data:; frame-src 'self' blob: data:;");
  fs.createReadStream(file).pipe(res);
});
(async()=>{
 let browser;
 try {
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,headless:true,
    args:process.env.CHROMIUM_NO_SANDBOX==='1'?['--no-sandbox']:[]});
  for(const [name,query] of [
    ['drawio','?path=/fixtures/synthetic.drawio&isPathWritable=false'],
    ['ebookreader','?path=/fixtures/synthetic.epub'],
    ['webamp','?path=/fixtures'],
    ['mini-photo-editor','?path=/fixtures/synthetic.png&isPathWritable=true'],
  ]){
   const context=await browser.newContext({serviceWorkers:'block'}), page=await context.newPage();
   const errors=[], external=[];
   await context.route('**/*',route=>{
     const url=new URL(route.request().url());
     if(url.origin!==origin){external.push(url.hostname);return route.abort();}
     return route.continue();
   });
   page.on('pageerror',e=>errors.push(e.message));
   try{
    await page.goto(origin+'/'+name+'/index.html'+query,{waitUntil:'domcontentloaded'});
    if(name==='drawio') await page.frameLocator('iframe').locator('svg').first().waitFor({timeout:15000});
    if(name==='ebookreader') await page.frameLocator('iframe').getByText('Texte synthétique de validation.').waitFor({timeout:15000});
    if(name==='webamp') await page.getByText('0:03',{exact:false}).first().waitFor({timeout:15000});
    if(name==='mini-photo-editor') await page.locator('canvas#canvas').waitFor({timeout:15000});
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({candidate:name,ui:'observed',externalRequestsBlocked:[...new Set(external)],pageErrors:errors}));
   } finally {await context.close();}
  }
 } finally {
  if(browser) await browser.close();
  server.close();
  fs.rmSync(temp,{recursive:true,force:true});
 }
})().catch(e=>{console.error(e.message);process.exitCode=1;});
