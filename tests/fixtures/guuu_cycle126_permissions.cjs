'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const patchPath = process.env.GUUU_CYCLE126_PATCH ||
    path.resolve(__dirname, '../../integrations/peergos-web-ui/cycle126.patch');
const patch = fs.readFileSync(patchPath, 'utf8');
const sandbox = patch.split('--- a/src/components/sandbox/AppSandbox.vue\n')[1]
    ?.split('--- /dev/null\n')[0];
const assets = patch.split('+++ b/src/guuu-suite-assets.js\n')[1];
assert.ok(sandbox && assets, 'Expected both sandbox and asset inventory in patch');

const added = text => text.split('\n').filter(line => line.startsWith('+') && !line.startsWith('+++'))
    .map(line => line.slice(1)).join('\n');
const sandboxAdded = added(sandbox).split('\n');
const start = sandboxAdded.findIndex(line => line.includes("GUUU's reviewed code"));
const end = sandboxAdded.findIndex((line, index) => index > start && line === '            }');
assert.ok(start >= 0 && end > start, 'Embedded asset guard must be present');
const guard = sandboxAdded.slice(start, end + 1).join('\n');

const moduleStub = {exports: {}};
new Function('module', added(assets))(moduleStub);
const inventory = moduleStub.exports;
const runGuard = new Function('ctx', 'api', 'apiMethod', 'requestId', 'path', 'that',
    'headerFunc', 'guuuAssets', 'fetch',
    'return (function() {\n' + guard + '\nreturn "fallback";\n}).call(ctx);');

const known = '/modules/peergos-mediacenter/assets/js/app.js';

function scenario(overrides = {}, fetchImpl) {
    const calls = [];
    const responses = [];
    const state = {
        ctx: {isGuuuSuite: true, browserMode: false, assetsPrefix: () => '/assets'},
        api: '', method: 'GET', id: 'GET-123', path: known, ...overrides
    };
    const that = {
        GET_SUCCESS: 'success', FILE_NOT_FOUND: 'missing',
        buildResponse: (...args) => responses.push(args)
    };
    const header = mime => ({mime, head: state.id.startsWith('HEAD-')});
    const fetch = (...args) => {
        calls.push(args);
        return fetchImpl ? fetchImpl(...args) : Promise.resolve({
            ok: true, arrayBuffer: async () => Uint8Array.from([1, 2, 3]).buffer
        });
    };
    const result = runGuard(state.ctx, state.api, state.method, state.id, state.path,
        that, header, inventory, fetch);
    return {calls, responses, result};
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test('inventoried GET and upstream-mapped HEAD serve only same-origin bundled bytes', async () => {
    for (const id of ['GET-123', 'HEAD-123']) {
        const run = scenario({id});
        assert.equal(run.result, undefined);
        assert.deepEqual(run.calls, [[
            '/apps/guuu-suite-126/assets' + known, {credentials: 'same-origin'}
        ]]);
        await settle();
        assert.equal(run.responses.length, 1);
        assert.deepEqual(run.responses[0][0], {mime: 'text/javascript', head: id.startsWith('HEAD-')});
        assert.deepEqual(Array.from(run.responses[0][1]), [1, 2, 3]);
        assert.equal(run.responses[0][2], 'success');
    }
});

test('data APIs and non-GET operations always fall through to normal permission handling', async () => {
    const apis = ['/peergos-api/v0/data/', '/peergos-api/v0/folder/',
        '/peergos-api/v0/save/', '/peergos-api/v0/grant-read/', '/peergos-api/v0/install-app/'];
    const cases = [
        ...apis.flatMap(api => ['GET', 'POST'].map(method => ({api, method}))),
        ...['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'].map(method => ({method})),
        ...['POST-123', 'GET', 'HEAD', 'DELETE-123', ''].map(id => ({id})),
        {ctx: {isGuuuSuite: false, browserMode: false, assetsPrefix: () => '/assets'}},
        {ctx: {isGuuuSuite: true, browserMode: true, assetsPrefix: () => '/assets'}},
        {ctx: {isGuuuSuite: true, browserMode: false, assetsPrefix: () => '/data'}},
        {path: '/private/file'}, {path: known + '?token=x'}, {path: '/../private'}
    ];
    for (const item of cases) {
        const run = scenario(item);
        assert.equal(run.result, 'fallback', JSON.stringify(item));
        assert.equal(run.calls.length, 0, JSON.stringify(item));
        assert.equal(run.responses.length, 0, JSON.stringify(item));
    }
    await settle();
});

test('failed bundle fetch returns file not found and never falls back to private data', async () => {
    for (const fetchImpl of [
        () => Promise.resolve({ok: false}),
        () => Promise.reject(new Error('network failure')),
        () => Promise.resolve({ok: true, arrayBuffer: async () => { throw new Error('read failure'); }})
    ]) {
        const run = scenario({}, fetchImpl);
        await settle();
        assert.equal(run.result, undefined);
        assert.equal(run.calls.length, 1);
        assert.deepEqual(run.responses, [[{mime: 'text/javascript', head: false}, null, 'missing']]);
    }
});
