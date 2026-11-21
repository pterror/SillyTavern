import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from './util.js';

const here = path.dirname(fileURLToPath(import.meta.url));
setConfigFilePath(path.join(here, '..', 'default', 'config.yaml'));
const { LocalImportWorkerPool } = await import('./local-import-worker-pool.js');

const workerPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'import-pool-')), 'worker.mjs');
fs.writeFileSync(workerPath, `
import { parentPort } from 'node:worker_threads';
parentPort.on('message', async ({ id, sourcePath }) => {
    await new Promise(resolve => setTimeout(resolve, Number(sourcePath)));
    parentPort.postMessage({ id, phase: 'done', ok: true, contentHash: 'h' + id, jsonClassification: null, identityHash: null, avatarIdentityHash: null });
});
`);

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

test('a pool starts no worker until a task needs one', async () => {
    const pool = new LocalImportWorkerPool(4, { workerPath });
    try {
        await sleep(100);
        assert.equal(pool.slots.length, 0);
    } finally {
        await pool.dispose();
    }
});

test('tasks start workers up to the size, and the rest wait for a free one', async () => {
    const pool = new LocalImportWorkerPool(2, { workerPath });
    try {
        const runs = [0, 1, 2, 3, 4].map(() => pool.runPipeline('50', 'png', false));
        assert.equal(pool.slots.length, 2);
        const results = await Promise.all(runs);
        assert.deepEqual(results.map(r => r.contentHash), ['h0', 'h1', 'h2', 'h3', 'h4']);
        assert.equal(pool.slots.length, 2);
    } finally {
        await pool.dispose();
    }
});

test('a worker stops once it has been idle for the idle time', async () => {
    const pool = new LocalImportWorkerPool(2, { workerPath, idleMs: 100 });
    try {
        await pool.runPipeline('0', 'png', false);
        assert.equal(pool.slots.length, 1);
        await sleep(300);
        assert.equal(pool.slots.length, 0);
        const again = await pool.runPipeline('0', 'png', false);
        assert.equal(again.contentHash, 'h1');
    } finally {
        await pool.dispose();
    }
});

test('a pool of workers adds no listener to the process\'s output', async () => {
    const before = [process.stdout.listenerCount('error'), process.stderr.listenerCount('error')];
    const pool = new LocalImportWorkerPool(12, { workerPath });
    try {
        await Promise.all(Array.from({ length: 12 }, () => pool.runPipeline('0', 'png', false)));
        assert.deepEqual([process.stdout.listenerCount('error'), process.stderr.listenerCount('error')], before);
    } finally {
        await pool.dispose();
    }
});
