#!/usr/bin/env node
'use strict';

// Deterministic simulation of queue pacing. No media bytes, real sleeps, or
// network requests are created. The baseline must exist in the local Git repo.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const queuePath = 'peergos-mediacenter/assets/js/upload-queue.js';
const base = process.argv[2] || 'a0f2567';
const size = 2_100_000_000;
const latenciesMs = [10, 100, 500];

if (base === '--help') {
  process.stdout.write('Usage: node tools/benchmark_upload_pacing.cjs [baseline-git-ref]\n');
  process.exit(0);
}
if (!/^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/.test(base) || base.includes('..')) {
  throw new Error('Invalid baseline Git ref.');
}

function baselineSource() {
  try {
    return execFileSync('git', ['-C', root, 'show', `${base}:${queuePath}`], {
      encoding: 'utf8',
      maxBuffer: 2 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    throw new Error(`Cannot read ${queuePath} at local Git ref ${base}.`);
  }
}

async function simulate(source, latencyMs) {
  const window = { navigator: { deviceMemory: 8, hardwareConcurrency: 8 } };
  // UI progress timers are irrelevant to this simulation; the injected sleep
  // below advances the virtual clock used for pacing.
  vm.runInNewContext(source, {
    window, Promise, Set, Map, Error, TypeError, Number, String, Math,
    encodeURIComponent, decodeURIComponent, setTimeout: () => 1, clearTimeout: () => {},
  }, { filename: queuePath });
  let elapsedMs = 0;
  let requests = 0;
  let sleepCount = 0;
  let sleepMs = 0;
  const file = {
    name: 'sample.mp4',
    type: 'video/mp4',
    size,
    webkitRelativePath: 'Films/sample.mp4',
    slice(start, end) { return { size: end - start }; },
  };
  const queue = window.MediaUploadQueue.createQueue({
    now: () => elapsedMs,
    sleep: async (durationMs) => {
      const rounded = Math.ceil(durationMs);
      elapsedMs += rounded;
      sleepMs += rounded;
      sleepCount += 1;
    },
    locks: { request: (_name, _options, callback) => Promise.resolve().then(() => callback({})) },
    client: {
      uploadFileUrl: () => '/synthetic',
      listUploadFolder: async () => ({ files: [], subFolders: [] }),
    },
    checkRemote: async () => false,
    fetchImpl: async (_url, request) => {
      elapsedMs += latencyMs;
      requests += 1;
      return { status: request.method === 'PUT' ? 201 : 204, ok: true, headers: { get: () => null } };
    },
  });
  queue.enqueue([file]);
  await queue.start({ grantId: 'test', write: true, persist: false, granted: 1, stale: false });
  const status = queue.getItems()[0]?.status;
  if (status !== 'done') throw new Error(`Simulation failed: ${status}`);
  return {
    latencyMs, requests, sleepCount, sleepMs, elapsedMs,
    simulatedMiBPerSecond: Number((size / (1024 * 1024) / (elapsedMs / 1000)).toFixed(2)),
    status,
  };
}

async function main() {
  const sources = [
    ['baseline', baselineSource()],
    ['working-tree', fs.readFileSync(path.join(root, queuePath), 'utf8')],
  ];
  process.stdout.write(`Virtual time only. File: ${size} bytes. Baseline: ${base}.\n`);
  process.stdout.write('Assumptions: 8 GiB / 8 cores hints, zero synchronous preparation cost, fixed request latency, immediate acknowledgments, no encryption or storage costs. Results are not network measurements.\n');
  for (const latencyMs of latenciesMs) {
    for (const [label, source] of sources) {
      process.stdout.write(`${label} ${JSON.stringify(await simulate(source, latencyMs))}\n`);
    }
  }
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
