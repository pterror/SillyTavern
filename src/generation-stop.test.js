import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'bun:test';

import {
    closeGenerationStop, dropGeneration, onGenerationStop, onGenerationStopFlush, openGenerationStop,
    recordGenerationPersisted, stopGenerationById, trackGenerationPersist,
} from './generation-stop.js';

/**
 * @param {string} [handle]
 */
function openEntry(handle = 'u') {
    const id = randomUUID();
    const request = /** @type {any} */ ({ get: () => id, user: { profile: { handle } } });
    const response = /** @type {any} */ ({ locals: {}, headersSent: false, setHeader() {} });
    const entry = openGenerationStop(request, response);
    return { id, entry, response };
}

test('stop: finds only the user\'s own generations', async () => {
    const { id } = openEntry('alice');
    assert.deepEqual(await stopGenerationById(randomUUID(), 'alice'), { state: 'unknown' });
    assert.deepEqual(await stopGenerationById(id, 'mallory'), { state: 'unknown' });
});

test('drop: aborts without flush', async () => {
    const { entry, response } = openEntry();
    const calls = [];
    onGenerationStopFlush(response, () => { calls.push('flush'); });
    onGenerationStop(response, () => { calls.push('abort'); });
    await dropGeneration(entry).halted;
    assert.deepEqual(calls, ['abort']);
});

test('drop: removes an already stored reply once', async () => {
    const { entry } = openEntry();
    let removed = 0;
    recordGenerationPersisted(entry, { mes: 'Hi', node_id: 'n1' }, async () => { removed++; });
    closeGenerationStop(entry);
    await dropGeneration(entry).gone;
    await dropGeneration(entry).gone;
    assert.equal(removed, 1);
    assert.equal(entry.persisted, null);
});

test('drop: waits for an in-flight store', async () => {
    const { entry } = openEntry();
    /** @type {() => void} */
    let finishStoring = () => {};
    const order = [];
    const storing = trackGenerationPersist(entry, () => new Promise(resolve => {
        finishStoring = () => { order.push('stored'); resolve(undefined); };
    }));
    closeGenerationStop(entry);
    const dropping = dropGeneration(entry).gone.then(() => order.push('dropped'));
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(order, []);
    finishStoring();
    await storing;
    await dropping;
    assert.deepEqual(order, ['stored', 'dropped']);
});

test('stop racing drop: no stored reply in either order', async () => {
    for (const first of ['stop', 'drop']) {
        const { id, entry, response } = openEntry();
        onGenerationStop(response, () => {
            recordGenerationPersisted(entry, { mes: 'Part', node_id: 'n2' }, async () => {});
            setTimeout(() => closeGenerationStop(entry), 10);
        });
        const early = first === 'stop' ? stopGenerationById(id, 'u') : null;
        const { gone } = dropGeneration(entry);
        const stop = await (early ?? stopGenerationById(id, 'u'));
        await gone;
        assert.deepEqual(stop, { state: 'discarded', reply: null }, `${first} first`);
    }
});

test('drop: reports a stored reply it cannot remove', async () => {
    const { entry } = openEntry();
    recordGenerationPersisted(entry, { mes: 'Hi', node_id: 'n3' }, async () => { throw new Error('store is closed'); });
    closeGenerationStop(entry);
    const errors = console.error;
    console.error = () => {};
    try {
        assert.equal(await dropGeneration(entry).gone, false);
    } finally {
        console.error = errors;
    }
});
