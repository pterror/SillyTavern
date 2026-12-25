import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

import { chatLibrary, says } from './chat-test-library.js';
import { TYPE } from './library-codes.js';

const library = await chatLibrary('prompt-settings-test-');
afterAll(library.close);
const { store, chats } = library;
const actor = { user: 'u', session: '0190a1b2-0000-7000-8000-0000000000d1' };

test('replies with the same settings share them until all breakdowns are cleared', async () => {
    const id = await library.character('Ann');
    const { node_ids: [a, b, c] } = /** @type {any} */ (await chats.appendMessages({ tree: await library.history([id]), after: null, contents: ['a', 'b', 'c'].map(text => says(id, 'Ann', text)), sendKeys: [null, null, null], actor }));
    const entry = (/** @type {string} */ rawPrompt, temperature = 1) => ({ rawPrompt, sampler_config: { temperature }, tokenizer: { name: 'llama' } });
    await chats.recordItemization({ node_id: a, entry: entry('one') });
    await chats.recordItemization({ node_id: b, entry: entry('two') });
    await chats.recordItemization({ node_id: c, entry: entry('three', 2) });
    const stored = async () => (await store.libraryOfType(TYPE.promptSettings, null, 10)).entities.length;
    assert.equal(await stored(), 2);
    assert.deepEqual((await chats.readItemization({ node_id: b }))?.entry, entry('two'));
    assert.equal(await chats.recordItemization({ node_id: b, entry: entry('two') }), 'unchanged');
    assert.equal(await chats.clearItemizations(), 3);
    assert.equal(await stored(), 0);
});
