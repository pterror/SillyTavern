import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeEach, test } from 'bun:test';

import { openReading } from '../engine/reads.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';
import { testEngine } from '../tests/util/test-engines.js';
import { ReadCache } from './read-cache.js';

const tmp = fs.mkdtempSync(path.join(testTmpdir(), 'st-read-cache-test-'));
afterAll(async () => {
    await store.close();
    fs.rmSync(tmp, { recursive: true, force: true });
});

const engine = testEngine();
const fav = (/** @type {bigint} */ entity, /** @type {boolean} */ on) => ({ kind: 'fav', entity, fav: on });

/** @type {any} */
let store;
/** @type {ReadCache} */
let cache;
let loads = 0;
const favOf = (/** @type {bigint} */ id) => cache.get(String(id), async () => {
    loads++;
    return store.fav(id);
});

let n = 0;
beforeEach(async () => {
    await store?.close();
    store = await engine.Store.open(path.join(tmp, `s${n++}`));
    await store.commit([fav(1n, false), fav(2n, false), fav(3n, false)]);
    cache = new ReadCache(store, 2);
    loads = 0;
});

test('a result is read again only after what it read changed', async () => {
    assert.deepEqual([await favOf(1n), await favOf(1n), loads], [false, false, 1]);
    await store.commit([fav(2n, true)]);
    assert.deepEqual([await favOf(1n), loads], [false, 1]);
    await store.commit([fav(1n, true)]);
    assert.deepEqual([await favOf(1n), await favOf(1n), loads], [true, true, 2]);
    // More changes than are held.
    for (let i = 0; i < 300; i++) await store.commit([fav(2n, i % 2 === 0)]);
    assert.deepEqual([await favOf(1n), loads], [true, 2]);
    await store.commit([fav(1n, false)]);
    for (let i = 0; i < 300; i++) await store.commit([fav(2n, i % 2 === 0)]);
    assert.deepEqual([await favOf(1n), loads], [false, 3]);
});

test('a change while a result is read counts', async () => {
    const early = await cache.get('1', async () => {
        const value = await store.fav(1n);
        await store.commit([fav(1n, true)]);
        return value;
    });
    assert.equal(early, false);
    assert.equal(await favOf(1n), true);
});

test('the least lately used result goes first, and a forgotten one is read again', async () => {
    await favOf(1n);
    await favOf(2n);
    await favOf(1n);
    await favOf(3n);
    assert.equal(loads, 3);
    await favOf(1n);
    assert.equal(loads, 3);
    await favOf(2n);
    assert.equal(loads, 4);
    cache.forget('2');
    await favOf(2n);
    assert.equal(loads, 5);
});

test('a kept result counts as read by whoever asks for it', async () => {
    await favOf(1n);
    /** @type {unknown[]} */
    const told = [];
    store.watch((/** @type {unknown} */ changes) => told.push(changes));
    const reading = openReading();
    await reading.run(() => favOf(1n));
    const visited = reading.visited();
    reading.end();
    await store.commit([fav(2n, true)]);
    await store.commit([fav(1n, true)]);
    assert.deepEqual(told.map(changes => visited.meets(changes)), [false, true]);
});
