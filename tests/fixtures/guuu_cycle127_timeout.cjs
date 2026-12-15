'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {createHarness} = require('./guuu_cycle127_harness.cjs');

test('an absent host expires and a later request can reconnect again', async () => {
    const h = createHarness();
    const first = h.run("reconnectInstance('missing')");
    assert.equal(h.run('RECONNECT_TIMEOUT_MS'), 5000);
    assert.equal(h.run('reconnectingInstances.size'), 1);
    assert.equal(h.timers.size, 1);
    const firstTimer = [...h.timers.keys()][0];
    assert.equal(h.timers.get(firstTimer).delay, 5000);
    h.fireTimer(firstTimer);
    assert.equal(await first, null);
    assert.equal(h.run('reconnectingInstances.size'), 0);
    assert.equal(h.timers.size, 0);

    const retry = h.run("reconnectInstance('missing')");
    assert.notEqual(retry, first);
    assert.equal(h.run('reconnectingInstances.size'), 1);
    assert.equal(h.timers.size, 1);
    assert.notEqual([...h.timers.keys()][0], firstTimer);
    h.run("setupNewApp({id: 'missing', port: {}})");
    assert.equal((await retry).id, 'missing');
    assert.equal(h.run('reconnectingInstances.size'), 0);
    assert.equal(h.timers.size, 0);
    await h.flush();
});

test('a rejected client lookup still expires and does not strand a pending request', async () => {
    const h = createHarness();
    h.context.self.clients.matchAll = () => Promise.reject(new Error('worker stopped'));
    const pending = h.run("reconnectInstance('missing')");
    await h.flush();
    h.fireTimer([...h.timers.keys()][0]);
    assert.equal(await pending, null);
    assert.equal(h.run('reconnectingInstances.size'), 0);
    assert.equal(h.timers.size, 0);
});

test('a closed client does not prevent other clients from receiving the targeted request', async () => {
    const h = createHarness();
    const messages = [];
    h.context.self.clients.matchAll = () => Promise.resolve([
        {postMessage() { throw new Error('client closed'); }},
        {postMessage(message) { messages.push(message); }}
    ]);
    const pending = h.run("reconnectInstance('target')");
    await h.flush();
    assert.equal(messages.length, 1);
    assert.equal(messages[0].type, 'need-port');
    assert.equal(messages[0].id, 'target');
    h.fireTimer([...h.timers.keys()][0]);
    assert.equal(await pending, null);
});
