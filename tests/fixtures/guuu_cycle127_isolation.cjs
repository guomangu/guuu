'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {createHarness} = require('./guuu_cycle127_harness.cjs');

test('restoring one instance does not settle another instance', async () => {
    const h = createHarness();
    const alpha = h.run("reconnectInstance('alpha')");
    const beta = h.run("reconnectInstance('beta')");
    let alphaSettled = false;
    alpha.then(() => { alphaSettled = true; });
    h.run("setupNewApp({id: 'beta', port: {}})");
    assert.equal((await beta).id, 'beta');
    await h.flush();
    assert.equal(alphaSettled, false);
    assert.equal(h.run("reconnectingInstances.has('alpha')"), true);
    assert.equal(h.run("reconnectingInstances.has('beta')"), false);
    h.run("setupNewApp({id: 'alpha', port: {}})");
    assert.equal((await alpha).id, 'alpha');
    assert.equal(h.run('reconnectingInstances.size'), 0);
});

test('the pending instance limit is bounded and does not displace existing requests', async () => {
    const h = createHarness();
    const first = h.run("reconnectInstance('id-0')");
    for (let i = 1; i < 64; i++) h.run(`reconnectInstance('id-${i}')`);
    assert.equal(h.run('reconnectingInstances.size'), 64);
    assert.equal(await h.run("reconnectInstance('overflow')"), null);
    assert.equal(h.run('reconnectingInstances.size'), 64);
    assert.equal(h.run("reconnectInstance('id-0')"), first);
    h.run("setupNewApp({id: 'id-0', port: {}})");
    assert.equal((await first).id, 'id-0');
    assert.equal(h.run('reconnectingInstances.size'), 63);
    const next = h.run("reconnectInstance('overflow')");
    assert.equal(h.run('reconnectingInstances.size'), 64);
    h.run("setupNewApp({id: 'overflow', port: {}})");
    assert.equal((await next).id, 'overflow');
});

test('need-port messages identify the requested instance even if a client is closed', async () => {
    const h = createHarness();
    const messages = [];
    let options;
    h.context.self.clients.matchAll = async (value) => {
        options = value;
        return [
            {postMessage() { throw new Error('closed client'); }},
            {postMessage(message) { messages.push(JSON.parse(JSON.stringify(message))); }}
        ];
    };
    h.run("reconnectInstance('alpha')");
    h.run("reconnectInstance('beta')");
    h.run("reconnectInstance('alpha')");
    await h.flush();
    assert.deepEqual(JSON.parse(JSON.stringify(options)), {includeUncontrolled: true, type: 'all'});
    assert.deepEqual(messages, [{type: 'need-port', id: 'alpha'}, {type: 'need-port', id: 'beta'}]);
});

test('sandbox ignores another instance and retries its own port after a failed registration', () => {
    const {sandboxSource} = createHarness();
    const start = sandboxSource.indexOf("if ('serviceWorker' in navigator)");
    const end = sandboxSource.indexOf('\n}\n', start);
    assert.ok(start >= 0 && end > start, 'service worker message handler exists');
    const handlerSource = sandboxSource.slice(start, end + 2);
    const vm = require('node:vm');
    const loads = [];
    const timers = new Map();
    let handler;
    let nextTimer = 1;
    const context = vm.createContext({
        navigator: {serviceWorker: {addEventListener(type, callback) {
            assert.equal(type, 'message');
            handler = callback;
        }}},
        load(...args) { loads.push(args); },
        setTimeout(callback, delay) {
            const id = nextTimer++;
            timers.set(id, {callback, delay});
            return id;
        }
    });
    vm.runInContext(
        "var instanceId = 'alpha', lastLoadParams = ['media'], " +
        'portReinitPending = false, reinitializingPort = false, portReinitTimer = null;\n' +
        handlerSource, context, {timeout: 1000}
    );
    assert.equal(typeof handler, 'function');
    handler({data: {type: 'need-port', id: 'beta'}});
    handler({data: {type: 'unrelated', id: 'alpha'}});
    assert.equal(loads.length, 0);
    assert.equal(timers.size, 0);
    handler({data: {type: 'need-port', id: 'alpha'}});
    handler({data: {type: 'need-port', id: 'alpha'}});
    assert.deepEqual(loads, [['media']]);
    assert.equal(timers.size, 1);
    const timer = timers.values().next().value;
    assert.equal(timer.delay, 6000);
    timer.callback();
    assert.equal(vm.runInContext('portReinitPending || reinitializingPort', context), false);
    handler({data: {type: 'need-port', id: 'alpha'}});
    assert.equal(loads.length, 2);
});

test('a subresource cannot select another host by supplying its id in the URL', async () => {
    const h = createHarness();
    h.run("setupNewApp({id: 'beta', port: {}})");
    h.context.self.clients.get = async id => id === 'alpha-client'
        ? {url: 'https://app.example/index.html?pgi=alpha'} : null;
    const event = {
        clientId: 'alpha-client',
        request: {mode: 'cors', destination: 'script', url: 'https://app.example/file.js?pgi=beta'}
    };
    const resolution = h.run('resolveInstance')(event);
    await h.flush();
    assert.equal(h.run("reconnectingInstances.has('alpha')"), true);
    assert.equal(h.run("reconnectingInstances.has('beta')"), false);
    const [timerId] = h.timers.keys();
    h.fireTimer(timerId);
    const result = await resolution;
    assert.equal(result.inst, undefined);
    assert.equal(result.response.status, 503);
});

test('a restored client receives only its own host after a worker restart', async () => {
    const h = createHarness();
    h.run("setupNewApp({id: 'beta', port: {}})");
    h.context.self.clients.get = async () => ({url: 'https://app.example/index.html?pgi=alpha'});
    const event = {
        clientId: 'alpha-client',
        request: {mode: 'cors', destination: 'script', url: 'https://app.example/file.js?pgi=beta'}
    };
    const resolution = h.run('resolveInstance')(event);
    await h.flush();
    h.run("setupNewApp({id: 'beta', port: {}})");
    assert.equal(h.run("reconnectingInstances.has('alpha')"), true);
    h.run("setupNewApp({id: 'alpha', port: {}})");
    const result = await resolution;
    assert.equal(result.inst.id, 'alpha');
    assert.equal(result.response, undefined);
});
