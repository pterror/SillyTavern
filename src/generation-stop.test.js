import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import {
    closeGenerationStop, discardGenerationById, onGenerationStop, onGenerationStopFlush, openGenerationStop,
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

test('a discard of a generation not known to the user finds nothing', async () => {
    const { id } = openEntry('alice');
    assert.deepEqual(await discardGenerationById(randomUUID(), 'alice'), { state: 'unknown' });
    assert.deepEqual(await discardGenerationById(id, 'mallory'), { state: 'unknown' });
});

test('a discard aborts the generation without flushing it, and answers once it has ended', async () => {
    const { id, entry, response } = openEntry();
    const calls = [];
    onGenerationStopFlush(response, () => calls.push('flush'));
    onGenerationStop(response, () => {
        calls.push('abort');
        setTimeout(() => closeGenerationStop(entry), 20);
    });
    const discard = await discardGenerationById(id, 'u');
    assert.deepEqual(discard, { state: 'discarded' });
    assert.deepEqual(calls, ['abort']);
    assert.equal(entry.done, true);
});

test('a discard removes a reply stored before it, once', async () => {
    const { id, entry } = openEntry();
    let removed = 0;
    recordGenerationPersisted(entry, { mes: 'Hi', node_id: 'n1' }, async () => { removed++; });
    closeGenerationStop(entry);
    assert.deepEqual(await discardGenerationById(id, 'u'), { state: 'discarded' });
    assert.deepEqual(await discardGenerationById(id, 'u'), { state: 'discarded' });
    assert.equal(removed, 1);
    assert.equal(entry.persisted, null);
});

test('a discard answers only after a storing under way has ended', async () => {
    const { id, entry } = openEntry();
    /** @type {() => void} */
    let finishStoring = () => {};
    const order = [];
    const storing = trackGenerationPersist(entry, () => new Promise(resolve => {
        finishStoring = () => { order.push('stored'); resolve(undefined); };
    }));
    closeGenerationStop(entry);
    const discarding = discardGenerationById(id, 'u').then(result => { order.push('discarded'); return result; });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(order, []);
    finishStoring();
    await storing;
    assert.deepEqual(await discarding, { state: 'discarded' });
    assert.deepEqual(order, ['stored', 'discarded']);
});

test('a stop racing a discard answers with no stored reply, whichever comes first', async () => {
    for (const first of ['stop', 'discard']) {
        const { id, entry, response } = openEntry();
        onGenerationStop(response, () => {
            recordGenerationPersisted(entry, { mes: 'Part', node_id: 'n2' }, async () => {});
            setTimeout(() => closeGenerationStop(entry), 10);
        });
        const [a, b] = first === 'stop'
            ? [stopGenerationById(id, 'u'), discardGenerationById(id, 'u')]
            : [discardGenerationById(id, 'u'), stopGenerationById(id, 'u')];
        const [stop, discard] = first === 'stop' ? [await a, await b] : [await b, await a];
        assert.deepEqual(stop, { state: 'discarded', mes: null, node_id: null, extra: null }, `${first} first: the stop`);
        assert.deepEqual(discard, { state: 'discarded' }, `${first} first: the discard`);
    }
});

test('a reply that failed to be stored is not stored again once its generation is discarded', async () => {
    const { retryGenerationStore } = await import('./endpoints/generation.js');
    const { id, entry } = openEntry();
    let retried = false;
    entry.unsaved = /** @type {any} */ ({ pending: { get chat() { retried = true; return null; } }, text: 'Hi', reason: 'x', warning: {} });
    closeGenerationStop(entry);
    assert.deepEqual(await discardGenerationById(id, 'u'), { state: 'discarded' });
    assert.deepEqual(await retryGenerationStore(id, 'u'), { state: 'unknown' });
    assert.equal(retried, false);
});

test('a discard reports a stored reply it could not remove', async () => {
    const { id, entry } = openEntry();
    recordGenerationPersisted(entry, { mes: 'Hi', node_id: 'n3' }, async () => { throw new Error('store is closed'); });
    closeGenerationStop(entry);
    const errors = console.error;
    console.error = () => {};
    try {
        assert.deepEqual(await discardGenerationById(id, 'u'), { state: 'failed' });
    } finally {
        console.error = errors;
    }
});
