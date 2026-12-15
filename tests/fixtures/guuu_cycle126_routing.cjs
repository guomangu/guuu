'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const patch = fs.readFileSync(process.argv[2], 'utf8');
const marker = '+++ b/src/guuu-suite-assets.js\n';
assert.equal(patch.split(marker).length, 2, 'Expected exactly one asset module');
const added = patch.split(marker)[1];
const lines = added.split('\n');
assert.match(lines.shift(), /^@@ -0,0 \+1,\d+ @@/);
const source = lines.filter(line => line.startsWith('+')).map(line => line.slice(1)).join('\n');
const context = vm.createContext({module: {exports: {}}});
vm.runInContext(source, context, {filename: 'guuu-suite-assets.js', timeout: 1000});
const {resource} = context.module.exports;
const paths = Array.from(vm.runInContext('paths', context));
const prefix = '/apps/guuu-suite-126/assets';
const mime = {
    html: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript',
    wasm: 'application/wasm', json: 'application/json', md: 'text/plain',
    txt: 'text/plain', kanban: 'application/octet-stream'
};

test('every inventoried resource resolves to the fixed same-origin asset URL and MIME', () => {
    assert.ok(paths.length > 0);
    for (const path of paths) {
        const result = resource(path);
        assert.ok(result, path);
        assert.equal(result.url, prefix + path, path);
        const url = new URL(result.url, 'https://guuu.fr');
        assert.equal(url.origin, 'https://guuu.fr', path);
        assert.equal(url.pathname, prefix + path, path);
        assert.equal(url.search, '', path);
        assert.equal(url.hash, '', path);
        const extension = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
        assert.equal(result.mime, mime[extension] || 'application/octet-stream', path);
    }
});

test('missing, rewritten and externally addressed paths are rejected', () => {
    const invalid = [
        '', '/', '/assets', '/unknown.js', '/css/../index.html',
        '/css/./app.css', '/css//app.css', '/css\\app.css', '/css/%61pp.css',
        '/css/%2e%2e/index.html', '/css/%252e%252e/index.html',
        '/css/app.css?x=1', '/css/app.css#fragment', '/css/app.css\0',
        '/CSS/app.css', ' /css/app.css', '/css/app.css ', '/css/app.css\n',
        'https://example.org/css/app.css', '//example.org/css/app.css',
        '/\\example.org/css/app.css', '/css/аpp.css', '../css/app.css',
        null, undefined, 0, {}, Symbol('path')
    ];
    for (const path of invalid) assert.equal(resource(path), null, String(path));
});

test('suffixes and query strings cannot turn an inventory entry into another request', () => {
    for (const path of paths) {
        for (const suffix of ['?download=1', '#fragment', '/../index.html', '%00', '/']) {
            assert.equal(resource(path + suffix), null, path + suffix);
        }
    }
});

test('the inventory covers scripts, styles, documents and media runtime assets', () => {
    for (const extension of ['html', 'css', 'js', 'mjs', 'wasm', 'md', 'txt', 'kanban']) {
        assert.ok(paths.some(path => path.endsWith('.' + extension)), extension);
    }
});
