// Test the actual added SW policy in the reviewed patch, without a JAR or a browser.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const patch = fs.readFileSync(path.join(__dirname, '../integrations/peergos-web-ui/cycle130-sw.patch'), 'utf8');
const newLines = patch.split('\n').filter(line => !line.startsWith('+++') && !line.startsWith('---')
  && !line.startsWith('@@') && !line.startsWith('-'))
  .map(line => line.startsWith('+') || line.startsWith(' ') ? line.slice(1) : line).join('\n');
const start = newLines.indexOf('function isGuuuCastSource(');
const end = newLines.indexOf('function appFetch(');
assert.ok(start >= 0 && end > start, 'The native policy must be present in the patch');

function policy() {
  const clientInstances = new Map([['document', 'instance']]);
  const instances = new Map([['instance', {id: 'instance', appName: 'peergos_guuu', tile: false}]]);
  const context = vm.createContext({URL, Headers, Response, clientInstances, instances,
    self: {location: {origin: 'https://sandbox.example'}}});
  vm.runInContext(newLines.slice(start, end), context);
  return {context, clientInstances, instances};
}

function event(url = 'https://sandbox.example/modules/peergos-mediacenter/assets/index.html?pgi=instance') {
  return {request: {mode: 'navigate', method: 'GET', url}, resultingClientId: 'document'};
}

function response(status = 200, type = 'text/html') {
  return new Response('synthetic', {status, headers: {'Content-Type': type}});
}

test('only the registered full Media Center navigation enables WebRTC', () => {
  const {context} = policy();
  const result = context.withConnectionAllowlist(response(), event());
  assert.equal(result.headers.get('Connection-Allowlist'), '(response-origin); webrtc=allow');
});

test('other requests preserve the default connection policy', () => {
  const cases = [
    e => { e.request.mode = 'cors'; },
    e => { e.request.method = 'POST'; },
    e => { e.resultingClientId = ''; },
    e => { e.request.url = 'https://sandbox.example/modules/peergos-mediacenter/assets/cast-receiver.html?pgi=instance'; },
    e => { e.request.url = 'https://sandbox.example/modules/peergos-wiki/assets/index.html?pgi=instance'; },
    e => { e.request.url = 'https://other.example/modules/peergos-mediacenter/assets/index.html?pgi=instance'; },
    e => { e.request.url = 'https://sandbox.example/modules/peergos-mediacenter/assets/index.html'; },
    e => { e.request.url += '&pgi=instance'; },
    e => { e.request.url = e.request.url.replace('pgi=instance', 'pgi=other'); },
  ];
  for (const change of cases) {
    const {context} = policy();
    const e = event(); change(e);
    assert.equal(context.withConnectionAllowlist(response(), e).headers.get('Connection-Allowlist'), '(response-origin)');
  }
  for (const res of [response(403), response(200, 'application/json')]) {
    const {context} = policy();
    assert.equal(context.withConnectionAllowlist(res, event()).headers.get('Connection-Allowlist'), '(response-origin)');
  }
});

test('tiles, other apps and unregistered clients cannot enable WebRTC', () => {
  for (const change of [
    p => { p.instances.get('instance').tile = true; },
    p => { p.instances.get('instance').appName = 'another_app'; },
    p => { p.instances.delete('instance'); },
    p => { p.clientInstances.delete('document'); },
    p => { p.instances.get('instance').id = 'other'; },
  ]) {
    const p = policy(); change(p);
    assert.equal(p.context.withConnectionAllowlist(response(), event()).headers.get('Connection-Allowlist'), '(response-origin)');
  }
});
