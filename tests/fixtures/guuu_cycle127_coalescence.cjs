'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {createHarness} = require('./guuu_cycle127_harness.cjs');

test('concurrent requests share one reconnect and resume with the registered host', async () => {
    const harness = createHarness();
    const messages = [];
    harness.context.self.clients.matchAll = async () => [{
        postMessage: message => messages.push({type: message.type, id: message.id})
    }];

    const first = harness.run('reconnectInstance("alpha")');
    const second = harness.run('reconnectInstance("alpha")');
    assert.strictEqual(first, second, 'concurrent requests must share the same promise');
    await harness.flush();
    assert.deepEqual(messages, [{type: 'need-port', id: 'alpha'}]);
    assert.equal(harness.timers.size, 1);

    const host = {id: 'alpha', port: {}};
    harness.context.registeredHost = host;
    harness.run('setupNewApp(registeredHost)');
    assert.strictEqual(await first, host);
    assert.strictEqual(await second, host);
    assert.equal(harness.timers.size, 0, 'successful registration cancels the timeout');
    assert.equal(harness.run('reconnectingInstances.size'), 0);
    assert.equal(typeof host.port.onmessage, 'function');
});

test('an already registered host is returned without requesting another port', async () => {
    const harness = createHarness();
    const host = {id: 'alpha', port: {}};
    harness.context.registeredHost = host;
    harness.run('setupNewApp(registeredHost)');
    await harness.flush(); // Let setupNewApp's independent pruning finish.
    let lookups = 0;
    harness.context.self.clients.matchAll = async () => { lookups++; return []; };
    assert.strictEqual(await harness.run('reconnectInstance("alpha")'), host);
    await harness.flush();
    assert.equal(lookups, 0);
    assert.equal(harness.timers.size, 0);
    assert.equal(harness.run('reconnectingInstances.size'), 0);
});
