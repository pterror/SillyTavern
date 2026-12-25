import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

import { resolvedActivations } from './activation-references.js';
import { lorebookLibrary } from './test-lorebooks.js';

const { lib, lorebook, close } = await lorebookLibrary('st-activation-references-');
afterAll(close);

test('a recorded entry opens where it was read from, else in another lorebook that has it, else nowhere', async () => {
    const first = await lorebook('First', [{ key: ['lamp'], content: 'A lamp.' }, { key: ['door'], content: 'A door.' }]);
    const second = await lorebook('Second', [first.entries[0]]);
    const [lamp, door] = first.entries.map(entry => ({ book: String(first.book), entry: String(entry) }));
    const record = /** @type {any} */ ({
        entries: [{ ref: door, keys: [], via: [] }, { ref: lamp, keys: [{ key: 'lamp', in: [] }], via: [0] }],
        cut: [{ ref: { ...lamp, book: String(second.book) }, reason: 'budget' }],
    });
    const at = (/** @type {{ book: bigint, places: bigint[] }} */ { book, places }, /** @type {number} */ i) => ({ book: String(book), entry: String(places[i]) });

    const before = await resolvedActivations(lib.store, record);
    assert.deepEqual([...before.entries, ...before.cut].map(e => e.ref), [at(first, 1), at(first, 0), at(second, 0)]);

    const stamp = await lib.stamper(null, []);
    await lib.store.commit([{ kind: 'histEntityDelete', entity: first.places[0], ...stamp() }]);
    await lib.store.commit([{ kind: 'binned', entity: first.entries[1], time: 1 }]);
    const after = await resolvedActivations(lib.store, record);
    assert.deepEqual(after.entries.map(e => e.ref), [null, at(second, 0)]);
    assert.deepEqual(after.entries[1].via, [0]);
});
