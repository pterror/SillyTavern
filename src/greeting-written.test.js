import assert from 'node:assert/strict';
import { afterAll, setSystemTime, test } from 'bun:test';

import { chatLibrary, says } from './chat-test-library.js';
import { cardGreetingListOf } from './first-message-state.js';
import { FIELD } from './library-codes.js';

const library = await chatLibrary('greeting-written-test-');
afterAll(async () => {
    setSystemTime();
    await library.close();
});
const { store, chats } = library;
const a = { user: 'tester', session: '0190a1b2-0000-7000-8000-0000000000d1' };

/** @param {...string} texts by greeting id; empty for none */
const greetings = (...texts) => texts.flatMap((text, id) => (text ? [{ id, text }] : []));

/** A character whose card is written at `time`, in ms. */
async function characterAt(/** @type {number} */ time, /** @type {string} */ name, /** @type {string[]} */ ...texts) {
    setSystemTime(new Date(time));
    const id = await library.character(name, greetings(...texts), 0);
    return {
        id,
        write: (/** @type {number} */ at, /** @type {number} */ defaultId, /** @type {string[]} */ ...given) => {
            setSystemTime(new Date(at));
            return library.setGreetings(id, greetings(...given), defaultId);
        },
    };
}

test('a greeting keeps the time its text was written', async () => {
    const { id, write } = await characterAt(1000, 'Ivy', 'G0', 'G1');
    const written = async () => cardGreetingListOf((await store.libraryEntities([id]))[0]).written;
    assert.deepEqual(await written(), [1000, 1000]);
    await write(2000, 0, 'G0', 'G1, edited');
    assert.deepEqual(await written(), [1000, 2000]);
    await write(3000, 1, 'G0', 'G1, edited');
    assert.deepEqual(await written(), [1000, 2000], 'another default is no new text');
    await write(4000, 1, '', 'G1, edited', 'G2');
    assert.deepEqual(await written(), [2000, 4000]);

    await store.commit([{ kind: 'valueDelete', entity: id, field: FIELD.greeting_written }]);
    await write(5000, 1, '', 'G1, edited', 'G2, edited');
    assert.deepEqual(await written(), [null, 5000], 'an unknown time stays unknown until the text changes');
});

test('greetings among the first messages have the time their text was written', async () => {
    const { id, write } = await characterAt(1000, 'Rowan', 'G0', 'G1');
    const t = await library.history([id]);
    const by = (/** @type {string} */ mes, /** @type {number} */ greeting) => ({ ...says(id, 'Rowan', mes, { greeting_id: greeting }), send_date: 9999 });
    await chats.addFirstMessages({ tree: t, contents: [by('G1', 1), by('G0, edited', 0)], actor: a });
    const swipes = async () => (await chats.firstMessageSwipes({ tree: t, actor: a, range: { offset: 0, limit: 10 } })).swipes;
    const dated = async () => (await swipes()).map(s => [s.mes, s.written]);
    await write(2000, 1, 'G0', 'G1');
    assert.deepEqual(await dated(), [['G0, edited', undefined], ['G0', 1000], ['G1', 1000]]);
    await write(3000, 1, 'G0', 'G1, new');
    assert.deepEqual(await dated(), [['G0, edited', undefined], ['G0', 1000], ['G1', undefined], ['G1, new', 3000]]);
    const sent = (await swipes()).filter(s => s.node_id !== null).map(s => [s.mes, s.send_date]);
    assert.deepEqual(sent, [['G0, edited', 9999], ['G1', new Date(1000).toISOString()]], 'an unedited one was sent when it was written');
});
