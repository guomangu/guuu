'use strict';

const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../..');
let sources;
function loadSources() {
    if (sources) return sources;
    const patch = process.env.GUUU_CYCLE127_PATCH ||
        path.join(root, 'integrations/peergos-web-ui/cycle127.patch');
    // Use the same hash-checked upstream snapshots as the native integration
    // tests. The patches are applied only in a temporary directory.
    const script = [
        'import json, pathlib, subprocess, sys, tempfile',
        'from tests.test_peergos_native_cycle125 import unpack_snapshot, PATCH',
        'with tempfile.TemporaryDirectory() as temporary:',
        '    root = pathlib.Path(temporary)',
        '    unpack_snapshot(root, "peergos_web_ui_5fe0c23")',
        '    unpack_snapshot(root, "peergos_web_ui_5fe0c23_cycle125")',
        '    subprocess.run(["git", "apply", str(PATCH)], cwd=root, check=True, capture_output=True)',
        '    applied = subprocess.run(["git", "apply", "--directory=assets", str(pathlib.Path(sys.argv[1]).resolve())],',
        '                             cwd=root, capture_output=True, text=True)',
        '    if applied.returncode: raise RuntimeError(applied.stderr)',
        '    base = root / "assets/apps/sandbox"',
        '    print(json.dumps({"workerSource": (base / "sw-sandbox.js").read_text(),',
        '                      "sandboxSource": (base / "sandbox.js").read_text()}))'
    ].join('\n');
    sources = JSON.parse(execFileSync('python3', ['-B', '-c', script, patch], {
        cwd: root, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024
    }));
    return sources;
}

function createHarness() {
    const {workerSource, sandboxSource} = loadSources();
    const timers = new Map();
    let nextTimer = 1;
    const context = vm.createContext({
        self: {
            clients: {matchAll: async () => [], get: async () => null},
            addEventListener() {}
        },
        URL, Response, Headers, TextEncoder, TextDecoder, Uint8Array,
        setTimeout(callback, delay) {
            const id = nextTimer++;
            timers.set(id, {callback, delay});
            return id;
        },
        clearTimeout(id) { timers.delete(id); }
    });
    vm.runInContext(workerSource, context, {filename: 'sw-sandbox.js', timeout: 1000});
    return {
        context, timers, sandboxSource,
        run(expression) { return vm.runInContext(expression, context, {timeout: 1000}); },
        fireTimer(id) {
            const timer = timers.get(id);
            if (!timer) throw new Error('Unknown timer: ' + id);
            timers.delete(id);
            timer.callback();
        },
        flush() { return new Promise(resolve => setImmediate(resolve)); }
    };
}

module.exports = {createHarness};
