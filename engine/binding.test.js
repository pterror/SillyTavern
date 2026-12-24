import assert from 'node:assert/strict';
import fs from 'node:fs';
import { gc } from 'bun';
import path from 'node:path';
import process from 'node:process';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { afterAll, test } from 'bun:test';

import { openBinding } from './binding.js';
import { nameRecord } from './binding-child.js';
import { loadEngine } from './load.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';

const tmp = fs.mkdtempSync(path.join(testTmpdir(), 'st-engine-binding-test-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const { file } = loadEngine();
const childFile = path.join(import.meta.dirname, 'binding-child.js');
const wakes = process.platform === 'win32' ? ['callback'] : ['socket', 'callback'];

/**
 * @param {string[]} args
 */
function start(...args) {
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ST_ENGINE_PATH: file } });
    let out = '';
    let errors = '';
    child.stdout.on('data', data => {
        out += data;
    });
    child.stderr.on('data', data => {
        errors += data;
    });
    const ended = once(child, 'close').then(([code, signal]) => ({ code, signal, out, errors }));
    return { child, ended };
}

/**
 * @param {string[]} args
 */
async function runs(...args) {
    const { code, signal, out, errors } = await start(...args).ended;
    assert.deepEqual({ code, signal }, { code: 0, signal: null }, errors);
    return { out, errors };
}

/**
 * The text of a field, by the position that a commit answered.
 * @param {any} store
 * @param {any} positions
 */
const textAt = async (store, positions) => (await store.read(positions[0])).text;

for (const wake of wakes) {
    const callback = wake === 'callback';

    test(`${wake}: watchers are told of a write before it is answered`, async () => {
        const binding = openBinding(file, { callback });
        const store = await binding.Store.open(path.join(tmp, `${wake}-notices`));
        const snapshot = store.snapshot({ watched: true });
        await snapshot.libraryKeys([1n]);
        let told = 0;
        store.watch(changes => {
            assert.ok(changes.seq > 0);
            told += changes.keys;
        });
        for (let n = 1; n <= 200; n++) {
            told = 0;
            await store.commit([nameRecord(`n ${n}`)]);
            assert.ok(told > 0, `write ${n} was answered before its notice`);
        }
        told = 0;
        await Promise.all(Array.from({ length: 200 }, (_, n) => store.commit([nameRecord(`at once ${n}`, BigInt(n + 1))])));
        assert.ok(told >= 200);
        snapshot.release();
        await store.close();
        binding.drop();
    });

    test(`${wake}: what is outstanding is answered before closing is, and the directory opens again at once`, async () => {
        const binding = openBinding(file, { callback });
        const dir = path.join(tmp, `${wake}-closing`);
        for (let round = 0; round < 10; round++) {
            const store = await binding.Store.open(dir);
            const answered = [];
            const writes = Array.from({ length: 50 }, (_, n) => store.commit([nameRecord(`${round} ${n}`)]).then(at => {
                answered.push(n);
                return at;
            }));
            const closes = [store.close(), store.close()];
            await Promise.all(closes);
            assert.equal(answered.length, 50);
            const again = await binding.Store.open(dir);
            assert.equal(await textAt(again, await writes[49]), `${round} 49`);
            await again.close();
            await assert.rejects(again.commit([nameRecord('late')]), /closed/);
        }
        binding.drop();
    }, 30_000);

    test(`${wake}: dropping the port rejects what is due and can be repeated`, async () => {
        const dir = path.join(tmp, `${wake}-dropping`);
        for (let round = 0; round < 10; round++) {
            const binding = openBinding(file, { callback });
            const store = await binding.Store.open(dir);
            const writes = Array.from({ length: 50 }, (_, n) => store.commit([nameRecord(`${round} ${n}`)]));
            binding.drop();
            binding.drop();
            const ends = await Promise.allSettled(writes);
            assert.ok(ends.every(end => end.status === 'fulfilled' || /closed/.test(end.reason.message)));
            await assert.rejects(async () => store.commit([nameRecord('late')]), /closed/);
        }
    }, 30_000);

    test(`${wake}: a process killed while writing loses no answered write`, async () => {
        await Promise.all([150, 300, 450].map(async ms => {
            const dir = path.join(tmp, `${wake}-killed-${ms}`);
            const { child, ended } = start(childFile, 'write', dir, wake);
            await once(child.stdout, 'data');
            await delay(ms);
            child.kill('SIGKILL');
            const { out } = await ended;
            /** @type {number[]} */
            const answered = [];
            for (const [, writer, count] of out.matchAll(/^(\d+) (\d+)$/gm)) answered[Number(writer)] = Number(count);
            assert.ok(answered.length > 0);

            const binding = openBinding(file, { callback });
            const store = await binding.Store.open(dir);
            const counts = answered.map(() => 0);
            for (let from = 0n; ;) {
                const { records, next } = await store.feed(from, 1000);
                if (records.length === 0) break;
                for (const { entity, text } of records) counts[Number(entity) - 1] = Math.max(counts[Number(entity) - 1], parseInt(text));
                from = next;
            }
            answered.forEach((count, writer) => assert.ok(counts[writer] >= count, `writer ${writer}: ${counts[writer]} of ${count}`));
            await store.close();
            binding.drop();
        }));
    }, 30_000);

    test(`${wake}: a process exits cleanly while the engine works, and waits for answers that are due`, async () => {
        const [, due] = await Promise.all([
            runs(childFile, 'exit', path.join(tmp, `${wake}-exit`), wake),
            runs(childFile, 'due', path.join(tmp, `${wake}-due`), wake),
        ]);
        assert.equal(due.out, 'answered');
    }, 30_000);
}

test('a throwing watcher holds up neither answers nor other watchers', async () => {
    const script = path.join(tmp, 'throwing.mjs');
    fs.writeFileSync(script, `
        import { openBinding } from ${JSON.stringify(path.join(import.meta.dirname, 'binding.js'))};
        let uncaught = 0;
        process.on('uncaughtException', () => { uncaught++; });
        const store = await openBinding(${JSON.stringify(file)}).Store.open(${JSON.stringify(path.join(tmp, 'throwing'))});
        store.watch(() => { throw new Error('watcher'); });
        await store.commit([{ kind: 'fav', entity: 1n, fav: true }]);
        await store.close();
        console.log(uncaught > 0);
    `);
    assert.equal((await runs(script)).out, 'true\n');
});

test('a worker that is ended while the engine works for it leaves its stores free to open', async () => {
    const script = path.join(tmp, 'worker.mjs');
    fs.writeFileSync(script, `
        import { parentPort } from 'node:worker_threads';
        import { leaveWorking } from ${JSON.stringify(childFile)};
        await leaveWorking(process.env.DIR);
        parentPort.postMessage('working');
    `);
    const binding = openBinding(file);
    await Promise.all([0, 1, 2].map(async lane => {
        const dir = path.join(tmp, `worker-${lane}`);
        for (let round = 0; round < 5; round++) {
            const worker = new Worker(script, { env: { ...process.env, ST_ENGINE_PATH: file, DIR: dir } });
            await once(worker, 'message');
            await delay(lane * 7 + round * 5);
            await worker.terminate();
        }
        // Once the last worker's port is gone, the store is closed, and another process can have it.
        const deadline = Date.now() + 10_000;
        for (;;) {
            const { code, errors } = await start(childFile, 'open', dir).ended;
            if (code === 0) break;
            if (Date.now() > deadline) assert.fail(errors);
        }
    }));
    binding.drop();
}, 60_000);

test('waking by callback is refused in a worker', async () => {
    const script = path.join(tmp, 'callback-worker.mjs');
    fs.writeFileSync(script, `
        import { openBinding } from ${JSON.stringify(path.join(import.meta.dirname, 'binding.js'))};
        import { parentPort } from 'node:worker_threads';
        try { openBinding(${JSON.stringify(file)}, { callback: true }); parentPort.postMessage('opened'); } catch (error) { parentPort.postMessage(error.message); }
    `);
    const worker = new Worker(script);
    const [said] = await once(worker, 'message');
    await worker.terminate();
    assert.match(said, /doesn't run in a worker/);
});

test('test files that leave the engine working end cleanly under --isolate', async () => {
    const dir = path.join(tmp, 'isolate');
    fs.mkdirSync(dir);
    for (let n = 0; n < 8; n++) {
        fs.writeFileSync(path.join(dir, `f${n}.test.mjs`), `
            import { test } from 'bun:test';
            import { leaveWorking } from ${JSON.stringify(childFile)};
            test('leaves the engine working', async () => {
                await leaveWorking(${JSON.stringify(path.join(dir, `store-${n}`))});
                await Bun.sleep(${n * 5});
            });
        `);
    }
    const { errors } = await runs('test', '--isolate', dir);
    assert.match(errors, /8 pass/);
}, 60_000);

test('a store nobody holds anymore is closed', async () => {
    const binding = openBinding(file);
    const dir = path.join(tmp, 'collected');
    await (async () => {
        const store = await binding.Store.open(dir);
        store.watch(() => {});
        await store.commit([nameRecord('collected')]);
        const snapshot = store.snapshot({ watched: true });
        await snapshot.libraryKeys([1n]);
    })();
    const deadline = Date.now() + 10_000;
    for (;;) {
        gc(true);
        const { code, errors } = await start(childFile, 'open', dir).ended;
        if (code === 0) break;
        if (Date.now() > deadline) assert.fail(errors);
    }
    binding.drop();
}, 30_000);

test('memory stays level over many writes, reads and snapshots that are never released', async () => {
    const binding = openBinding(file);
    const store = await binding.Store.open(path.join(tmp, 'memory'));
    /** @type {any} */
    let last;
    store.watch(changes => {
        last = changes;
    });
    const round = async (/** @type {number} */ from) => {
        for (let n = from; n < from + 2000; n++) {
            const snapshot = store.snapshot({ watched: true });
            await snapshot.libraryKeys([1n, 2n, 3n]);
            if (n % 10 === 0) {
                await store.commit([nameRecord(`m ${n}`, BigInt(n % 50 + 1))]);
                snapshot.visited().meets(last);
            }
        }
        gc(true);
        await delay(20);
        gc(true);
        await delay(20);
        return binding.memoryCommitted();
    };
    await round(0);
    const before = await round(2000);
    for (let n = 2; n < 6; n++) await round(n * 2000);
    const after = await round(12_000);
    // A kept snapshot or notice would cost some 200 bytes at the least, 2 MB for these 10,000.
    assert.ok(after - before < 1_000_000, `${before} to ${after} bytes`);
    await store.close();
    binding.drop();
}, 30_000);
