import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

import { chatLibrary, says } from './chat-test-library.js';

const library = await chatLibrary('chat-people-test-');
afterAll(library.close);
const { lib, chats } = library;

test('messages have the name their speaker has now, and keep the last one of a deleted speaker', async () => {
    const cara = await library.character('Cara');
    const tree = await library.history([cara]);
    const { node_ids: [at] } = await chats.appendMessages({ tree, after: null, contents: [says(cara, 'Cara', 'Hi.')], actor: { user: 'tester', session: '0190a1b2-0000-7000-8000-0000000000aa' } });
    const nameNow = async () => /** @type {any} */ (await chats.load({ tree, at })).messages[0].name;
    await lib.writeCard(cara, JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Cara Prime', extensions: {} } }));
    assert.equal(await nameNow(), 'Cara Prime');
    await lib.store.commit([{ kind: 'entityDelete', entity: cara }]);
    assert.deepEqual([(await chats.people.speakers([cara])).get(cara)?.name, await chats.people.greeters(tree)], ['Cara Prime', []]);
});
