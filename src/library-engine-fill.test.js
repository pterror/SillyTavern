import { afterAll, test } from 'bun:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { loadEngine } from '../engine/load.js';
import { LibraryEngine } from './library-engine.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';

const root = fs.mkdtempSync(path.join(testTmpdir(), 'library-fill-test-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

/**
 * The engine, its stores' openings fill held at each step until the test lets it go, and reporting `steps` steps to
 * do whatever the store's own fill answers.
 * @param {number} steps
 */
function heldFill(steps) {
    const binding = loadEngine().binding;
    /** @type {(() => void)[]} */
    const waiting = [];
    const fill = { started: 0, finished: 0, waiting };
    const engine = {
        Store: {
            open: async (/** @type {string} */ dir) => {
                const store = await binding.Store.open(dir);
                return new Proxy(store, {
                    get(target, name) {
                        if (name !== 'openingIndexStep') {
                            const value = Reflect.get(target, name, target);
                            return typeof value === 'function' ? value.bind(target) : value;
                        }
                        return async (/** @type {number} */ batch) => {
                            const n = ++fill.started;
                            await new Promise(resolve => waiting.push(() => resolve(undefined)));
                            const more = await target.openingIndexStep(batch);
                            fill.finished++;
                            return more || n < steps;
                        };
                    },
                });
            },
        },
    };
    return { engine, fill };
}

/**
 * @param {{ waiting: (() => void)[] }} fill
 */
async function nextStepHeld(fill) {
    while (fill.waiting.length === 0) await new Promise(resolve => setImmediate(resolve));
    return /** @type {() => void} */ (fill.waiting.shift());
}

test('a library serves reads and writes while its openings fill is between steps, and the fill goes on to its end', async () => {
    const { engine, fill } = heldFill(3);
    const lib = await LibraryEngine.open(engine, path.join(root, 'serving'));
    const first = await nextStepHeld(fill);
    assert.equal(fill.finished, 0, 'the library opened with the fill still on its first step');
    await lib.keepPairs();
    assert.equal(await lib.pairsBuilt(), true, 'a write and a read went through meanwhile');
    first();
    (await nextStepHeld(fill))();
    (await nextStepHeld(fill))();
    await lib.openingFill;
    assert.deepEqual({ started: fill.started, finished: fill.finished }, { started: 3, finished: 3 });
    await lib.close();
});

test('closing a library ends its openings fill after the step it is on', async () => {
    const { engine, fill } = heldFill(10);
    const lib = await LibraryEngine.open(engine, path.join(root, 'closing'));
    const first = await nextStepHeld(fill);
    const closed = lib.close();
    first();
    await closed;
    assert.deepEqual({ started: fill.started, finished: fill.finished }, { started: 1, finished: 1 });
});
