#!/usr/bin/env node
// Run a synthetic private cast in two isolated Chromium browser contexts.
// Set GUUU_NATIVE_JAR to exercise the packaged service worker and receiver.
// Requires playwright-core, Chromium, ffmpeg with libvpx/libopus, and unzip for a JAR.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { chromium } = require('playwright-core');

const root = path.resolve(__dirname, '..');
const assets = path.join(root, 'peergos-mediacenter/assets');
const jar = process.env.GUUU_NATIVE_JAR;
const receiverFiles = {
  'index.html': 'cast-receiver.html',
  'js/cast-session.js': 'js/cast-session.js',
  'js/cast-receiver.js': 'js/cast-receiver.js',
  'css/app.css': 'css/app.css',
};
const cacheFiles = new Set([
  '/sandbox.html', '/sandbox.js', '/print-preview.html', '/print-preview.js',
  '/purify.min.js', '/purify.min.js.map', '/StreamSaver-sandbox.js',
  '/worker-sandbox.html', '/init-sw-sandbox.js',
]);
const receiverPolicy = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'",
  "img-src 'self' data:", 'media-src blob:', "connect-src 'self'",
  "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'", "object-src 'none'",
].join('; ') + ';';

function readJar(name) {
  const result = spawnSync('unzip', ['-p', jar, name], { maxBuffer: 10 * 1024 * 1024 });
  if (result.status !== 0) throw new Error('Cannot read JAR entry ' + name);
  return result.stdout;
}

function readReceiver(name) {
  return jar ? readJar('webroot/guuu-cast/' + name) : fs.readFileSync(path.join(assets, receiverFiles[name]));
}

function makeVideo(directory) {
  const file = path.join(directory, 'synthetic.webm');
  const result = spawnSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=15',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '15',
    '-c:v', 'libvpx', '-b:v', '250k', '-c:a', 'libopus', '-y', file,
  ]);
  if (result.status !== 0) throw new Error('Synthetic video generation failed: ' + result.stderr);
  return fs.readFileSync(file);
}

function sourceDocument(core, video) {
  const safeCore = core.replace(/<\/script/gi, '<\\/script');
  return `<!doctype html><meta charset="utf-8"><title>Synthetic source</title>
    <video id="source-video" muted playsinline loop></video>
    <script>${safeCore}</script>
    <script>
      const raw = atob('${video.toString('base64')}');
      const bytes = Uint8Array.from(raw, c => c.charCodeAt(0));
      document.querySelector('video').src = URL.createObjectURL(new Blob([bytes], {type: 'video/webm'}));
    </script>`;
}

// This host emulates Peergos's private message port, while the actual SW serves
// the source document and applies its navigation policy. No real grant is used.
const nativeHost = `<!doctype html><meta charset="utf-8"><title>Synthetic Peergos host</title>
<script>
(async () => {
  const registration = await navigator.serviceWorker.register('/guuu-sw-sandbox.js', {scope: '/'});
  await navigator.serviceWorker.ready;
  if (!navigator.serviceWorker.controller) {
    await new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve, {once: true}));
  }
  const channel = new MessageChannel();
  const id = '0123456789abcdef0123456789abcdef';
  const encoder = new TextEncoder();
  channel.port1.onmessage = ({data}) => {
    if (!data || !data.filePath) return;
    const name = encoder.encode(data.filePath + data.requestId);
    const mime = encoder.encode('text/html');
    const body = encoder.encode(window.sourceDocument);
    const response = new Uint8Array(1 + 1 + name.length + 1 + mime.length + 1 + body.length);
    let offset = 0;
    response[offset++] = 0;
    response[offset++] = name.length;
    response.set(name, offset); offset += name.length;
    response[offset++] = mime.length;
    response.set(mime, offset); offset += mime.length;
    response[offset++] = 0;
    response.set(body, offset);
    channel.port1.postMessage(response);
  };
  registration.active.postMessage({
    headers: {'Content-Disposition': "attachment; filename*=UTF-8''peergos_guuu"},
    instance: {id, tile: false}
  }, [channel.port2]);
  const frame = document.createElement('iframe');
  frame.src = '/modules/peergos-mediacenter/assets/index.html?pgi=' + id;
  document.body.append(frame);
})();
</script>`;

function createServer(core, video, publicFiles, nativeSW) {
  const source = sourceDocument(core, video);
  return http.createServer((request, response) => {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
    const send = (body, type, headers = {}) => {
      response.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store', ...headers });
      response.end(body);
    };
    if (pathname === '/guuu-sw-sandbox.js' && nativeSW) {
      return send(nativeSW, 'text/javascript', {
        'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; connect-src 'self' https://api.themoviedb.org",
        'Connection-Allowlist': '("https://api.themoviedb.org/*" response-origin)',
      });
    }
    if (pathname === '/setup' && nativeSW) {
      const encoded = JSON.stringify(source).replace(/</g, '\\u003c');
      return send('<script>window.sourceDocument=' + encoded + '</script>' + nativeHost,
        'text/html', { 'Connection-Allowlist': '(response-origin)' });
    }
    if (pathname === '/source') {
      return send(source, 'text/html', { 'Connection-Allowlist': '(response-origin); webrtc=allow' });
    }
    if (pathname === '/blocked') {
      return send('<!doctype html><title>Restricted policy</title>', 'text/html',
        { 'Connection-Allowlist': '(response-origin)' });
    }
    if (pathname === '/guuu-cast/') {
      return send(publicFiles['index.html'], 'text/html', {
        'Content-Security-Policy': receiverPolicy,
        'Connection-Allowlist': '(response-origin); webrtc=allow',
      });
    }
    const name = pathname.startsWith('/guuu-cast/') ? pathname.slice('/guuu-cast/'.length) : '';
    if (Object.hasOwn(publicFiles, name)) {
      return send(publicFiles[name], name.endsWith('.css') ? 'text/css' : 'text/javascript');
    }
    if (cacheFiles.has(pathname)) return send('/* synthetic cache asset */', 'text/javascript');
    response.writeHead(404);
    response.end();
  });
}

async function probeRestrictedPolicy(context, origin) {
  const page = await context.newPage();
  try {
    await page.goto(origin + '/blocked');
    return await page.evaluate(async () => {
      let peer;
      try {
        peer = new RTCPeerConnection({ iceServers: [] });
        peer.createDataChannel('probe');
        await peer.setLocalDescription(await peer.createOffer());
        if (peer.iceGatheringState !== 'complete') {
          await new Promise(resolve => {
            const timer = setTimeout(resolve, 3000);
            peer.onicegatheringstatechange = () => {
              if (peer.iceGatheringState === 'complete') { clearTimeout(timer); resolve(); }
            };
          });
        }
        return { candidates: (peer.localDescription.sdp.match(/^a=candidate:/gm) || []).length };
      } catch (error) {
        return { error: error.name };
      } finally {
        peer?.close();
      }
    });
  } finally {
    await page.close();
  }
}

async function exerciseCast(browser, origin, native) {
  const sourceContext = await browser.newContext();
  const receiverContext = await browser.newContext();
  const source = await sourceContext.newPage();
  const receiver = await receiverContext.newPage();
  await receiver.addInitScript(() => {
    const Native = window.RTCPeerConnection;
    window.testPeers = [];
    window.RTCPeerConnection = class extends Native {
      constructor(...args) { super(...args); window.testPeers.push(this); }
    };
  });
  await Promise.all([source.goto(origin + (native ? '/setup' : '/source')), receiver.goto(origin + '/guuu-cast/')]);
  if (native) {
    await source.waitForFunction(() => document.querySelector('iframe')?.contentDocument?.querySelector('video'),
      null, { timeout: 15000 });
  }
  const frame = native
    ? source.frames().find(item => item.url().includes('/modules/peergos-mediacenter/'))
    : source.mainFrame();
  assert.ok(frame, 'source frame must load');
  await frame.waitForFunction(() => window.GuuuCast && document.querySelector('video')?.readyState >= 2);
  await receiver.waitForFunction(() => window.GuuuCast);

  const offer = await frame.evaluate(async () => {
    window.captureCalls = 0;
    const video = document.querySelector('video');
    await video.play();
    const capture = video.captureStream.bind(video);
    video.captureStream = () => { window.captureCalls++; return capture(); };
    window.sourceSession = new GuuuCast.Source();
    return await sourceSession.createOffer();
  });
  assert.ok(!offer.includes('peergos-api') && !offer.includes('blob:'));
  assert.ok(!/ typ (srflx|relay|prflx)/.test(offer), 'only host candidates are allowed');
  await receiver.locator('#receiver-offer').fill(offer);
  assert.equal(await receiver.locator('#receiver-accept').isDisabled(), true);
  await receiver.locator('#receiver-consent').check();
  await receiver.locator('#receiver-accept').click();
  await receiver.waitForFunction(() => document.querySelector('#receiver-fingerprint').textContent.length === 64);
  const answer = await receiver.locator('#receiver-answer').inputValue();
  const receiverFingerprint = await receiver.locator('#receiver-fingerprint').textContent();
  assert.ok(!/ typ (srflx|relay|prflx)/.test(answer), 'only host candidates are allowed');
  const fingerprint = await frame.evaluate(text => sourceSession.acceptAnswer(text), answer);
  assert.equal(fingerprint, receiverFingerprint);
  assert.match(fingerprint, /^[0-9a-f]{64}$/);

  await frame.evaluate(value => {
    window.startResult = sourceSession.start(document.querySelector('video'), value).then(() => true, () => false);
  }, fingerprint);
  // Give the connected channel time to open before checking the consent gate.
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal(await frame.evaluate(() => captureCalls), 0);
  assert.equal(await receiver.evaluate(() => Boolean(document.querySelector('#receiver-video').srcObject)), false);
  assert.equal(await receiver.locator('#receiver-confirm').isDisabled(), true);
  await receiver.locator('#receiver-verified').check();
  await receiver.locator('#receiver-confirm').click();
  assert.equal(await frame.evaluate(() => startResult), true);
  await receiver.waitForFunction(() => document.querySelector('#receiver-video')?.videoWidth > 0,
    null, { timeout: 15000 });
  await new Promise(resolve => setTimeout(resolve, 1500));
  const stats = await receiver.evaluate(async () => {
    const video = document.querySelector('#receiver-video');
    const report = await window.testPeers[0].getStats();
    const inbound = [...report.values()].filter(item => item.type === 'inbound-rtp');
    return {
      width: video.videoWidth, height: video.videoHeight,
      tracks: video.srcObject.getTracks().map(track => track.kind).sort(),
      inbound: inbound.map(item => ({ kind: item.kind, bytes: item.bytesReceived, frames: item.framesDecoded || 0 })),
    };
  });
  assert.deepEqual(stats.tracks, ['audio', 'video']);
  assert.ok(stats.width > 0 && stats.height > 0);
  for (const kind of ['audio', 'video']) {
    assert.ok(stats.inbound.some(item => item.kind === kind && item.bytes > 0), 'received ' + kind + ' bytes');
  }
  assert.equal(await frame.evaluate(() => captureCalls), 1);
  await receiver.locator('#receiver-stop').click();
  await frame.evaluate(() => sourceSession.stop());
  assert.equal(await frame.evaluate(() => document.querySelector('video').paused), false);

  const secondOffer = await frame.evaluate(async () => {
    window.secondSource = new GuuuCast.Source();
    return await secondSource.createOffer();
  });
  const secondAnswer = await receiver.evaluate(async text => {
    window.secondReceiver = new GuuuCast.Receiver();
    return await secondReceiver.acceptOffer(text);
  }, secondOffer);
  await frame.evaluate(text => secondSource.acceptAnswer(text), secondAnswer.answer);
  await assert.rejects(receiver.evaluate(() => secondReceiver.confirm('0'.repeat(64))));
  assert.equal(await receiver.evaluate(() => secondReceiver.closed), true);
  await frame.evaluate(() => secondSource.stop());
  assert.equal(await frame.evaluate(() => captureCalls), 1);
  const badOffer = JSON.parse(secondOffer);
  badOffer.sdp += 'a=candidate:1 1 udp 1 127.0.0.1 1234 typ relay\r\n';
  await assert.rejects(receiver.evaluate(async text => new GuuuCast.Receiver().acceptOffer(text), JSON.stringify(badOffer)));
  const restrictedPolicy = await probeRestrictedPolicy(receiverContext, origin);
  assert.ok(restrictedPolicy.error || restrictedPolicy.candidates === 0, 'restricted document must not gather candidates');
  return { nativeSandbox: native, fingerprintVerified: true, noCaptureBeforeConsent: true,
    ...stats, stopped: true, mismatchRejected: true, relayRejected: true, restrictedPolicy };
}

async function main() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'guuu-cast-test-'));
  let server, browser;
  try {
    const publicFiles = Object.fromEntries(Object.keys(receiverFiles).map(name => [name, readReceiver(name)]));
    const nativeSW = jar ? readJar('webroot/apps/sandbox/guuu-sw-sandbox.js') : null;
    server = createServer(publicFiles['js/cast-session.js'].toString('utf8'), makeVideo(directory), publicFiles, nativeSW);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_EXECUTABLE, headless: true,
      args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
    });
    console.log(JSON.stringify(await exerciseCast(browser, origin, Boolean(nativeSW))));
  } finally {
    if (browser) await browser.close();
    if (server) await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
