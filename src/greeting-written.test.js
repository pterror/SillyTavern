import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, test } from 'bun:test';

import { fakeOwners } from './chat-test-people.js';
import { storeCardGreetings, storedGreetingModel, storedGreetingTimes } from './chat-test-cards.js';
import { cardGreetingListOf } from './first-message-state.js';
import { FIELD } from './library-codes.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';
import { testEngines } from '../tests/util/test-engines.js';

const { ChatEngine } = await import('./chat-engine.js');

const root = fs.mkdtempSync(path.join(testTmpdir(), 'greeting-written-test-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const ivy = { id: 2n, name: 'Ivy', avatar: 'ivy.png' };
const people = {
    speakers: async (/** @type {bigint[]} */ ids) => new Map(ids.includes(ivy.id) ? [[ivy.id, ivy]] : []),
    byAvatar: async (/** @type {string[]} */ avatars) => new Map(avatars.includes(ivy.avatar) ? [[ivy.avatar, ivy]] : []),
};
/** @type {any} */ (people).owners = fakeOwners(people);
const a = { user: 'tester', session: '0190a1b2-0000-7000-8000-0000000000d1' };

for (const [kind, engine] of Object.entries(testEngines())) {
    test(`${kind}: a greeting is dated by when its text was written, through default changes`, async () => {
        const store = await engine.Store.open(path.join(root, `${kind}-card`));
        const written = async () => cardGreetingListOf((await store.libraryEntities([ivy.id]))[0]).written;
        await storeCardGreetings(store, ivy, { greetings: [{ id: 0, text: 'G0' }, { id: 1, text: 'G1' }], defaultId: 0 }, 1000);
        assert.deepEqual(await written(), [1000, 1000]);
        await storeCardGreetings(store, ivy, { greetings: [{ id: 0, text: 'G0' }, { id: 1, text: 'G1, edited' }], defaultId: 0 }, 2000);
        assert.deepEqual(await written(), [1000, 2000], 'only the greeting whose text changed gets a new time');
        await storeCardGreetings(store, ivy, { greetings: [{ id: 0, text: 'G0' }, { id: 1, text: 'G1, edited' }], defaultId: 1 }, 3000);
        assert.deepEqual(await written(), [1000, 2000], 'a text moved into or out of the default keeps its time');
        await storeCardGreetings(store, ivy, { greetings: [{ id: 1, text: 'G1, edited' }, { id: 2, text: 'G2' }], defaultId: 1 }, 4000);
        assert.deepEqual(await written(), [2000, 4000]);

        await store.commit([{ kind: 'valueDelete', entity: ivy.id, field: FIELD.greeting_written }]);
        await storeCardGreetings(store, ivy, { greetings: [{ id: 1, text: 'G1, edited' }, { id: 2, text: 'G2, edited' }], defaultId: 1 }, 5000);
        assert.deepEqual(await written(), [null, 5000], 'a greeting written before times were kept has none until its text is written');
        await store.close();
    });

    test(`${kind}: the openings date a card greeting, and the opening holding it, by when the card wrote its text`, async () => {
        const store = await engine.Store.open(path.join(root, `${kind}-openings`));
        await storeCardGreetings(store, ivy, { greetings: [{ id: 0, text: 'G0' }, { id: 1, text: 'G1' }], defaultId: 0 }, 1000);
        const chats = await ChatEngine.open(store, /** @type {any} */ ({ ...people, greetingModel: storedGreetingModel(store), greetingTimes: storedGreetingTimes(store) }));
        const t = ivy.id;
        const by = (/** @type {string} */ mes, /** @type {number} */ id) => ({ name: 'Ivy', is_user: false, is_system: false, send_date: 9999, mes, extra: { greeting_id: id } });
        await chats.addFirstMessages({ tree: t, treeSpeaker: ivy, contents: [by('G1', 1), by('G0, edited', 0)], actor: a });
        await storeCardGreetings(store, ivy, { greetings: [{ id: 0, text: 'G0' }, { id: 1, text: 'G1' }], defaultId: 1 }, 2000);
        const dated = async () => (await chats.firstMessageSwipes({ tree: t, actor: a, range: { offset: 0, limit: 10 } })).swipes.map((/** @type {any} */ s) => [s.mes, s.written]);
        assert.deepEqual(await dated(), [['G0, edited', undefined], ['G0', 1000], ['G1', 1000]], 'the stored copy of an unchanged greeting is dated by the card');
        await storeCardGreetings(store, ivy, { greetings: [{ id: 0, text: 'G0' }, { id: 1, text: 'G1, new' }], defaultId: 1 }, 3000);
        assert.deepEqual(await dated(), [['G0, edited', undefined], ['G0', 1000], ['G1', undefined], ['G1, new', 3000]], 'the old copy is an opening of its own');
        const sent = (await chats.firstMessageSwipes({ tree: t, actor: a, range: { offset: 0, limit: 10 } })).swipes.map((/** @type {any} */ s) => [s.mes, s.send_date]);
        assert.deepEqual(sent.filter((/** @type {any} */ [mes]) => mes !== 'G1, new' && mes !== 'G0'), [['G0, edited', 9999], ['G1', new Date(1000).toISOString()]],
            'the copy stored of an unchanged greeting keeps when the card wrote its text');
        await store.close();
    });
}
