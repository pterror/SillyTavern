import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

import { emptyUser } from '../tests/converted-user.fixture.js';
import { newSessionKey } from './chat-engine.js';
import { says, userSays } from './chat-test-library.js';
import { hashGreetingText } from './greeting-ops.js';

const user = await emptyUser('relink-card-first-messages-');
const { directories, store } = user;
const { lib, chats } = store;
const { changeGreetings } = await import('./endpoints/characters.js');
afterAll(() => user.close());

const actor = { user: 'u', session: newSessionKey() };
const card = (/** @type {string} */ name, /** @type {string} */ first) => JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name, first_mes: first, extensions: {} } });
const make = async (/** @type {string} */ name, /** @type {string} */ first) => (await lib.writeCard({ avatar: `${name}.png` }, card(name, first))).id;

test('a greeting given the text of an edited opening becomes that opening', async () => {
    const cara = await make('Cara', 'Hello');
    const { tree } = await chats.start({ people: [{ character: cara }], actor });
    const sent = await chats.appendMessages({ tree, after: null, actor, contents: [says(cara, 'Cara', 'Hello', { greeting_id: 0 }), userSays('nobody', 'You', 'Reply')] });
    const [opening, reply] = sent.node_ids;
    await chats.editMessages({ tree, actor, edits: [{ node_id: opening, patch: { mes: 'Edited hello' }, finished: true }] });
    assert.equal((await chats.firstMessageSwipes({ tree, actor })).total, 2);

    const changed = await changeGreetings({ directories, store, character: cara, change: { op: 'edit', id: 0, hash: hashGreetingText('Hello'), text: 'Edited hello' } });
    assert.equal(changed.ok, true);
    const { total, swipes } = await chats.firstMessageSwipes({ tree, actor });
    assert.deepEqual([total, swipes[0].node_id], [1, opening]);
    assert.deepEqual((await chats.load({ tree, at: reply }))?.messages.map((/** @type {any} */ m) => m.mes), ['Edited hello', 'Reply']);
});

test('an opening another character spoke isn\'t taken', async () => {
    const [ivy, rowan] = [await make('Ivy', 'Hi'), await make('Rowan', 'Different')];
    const { tree } = await chats.start({ people: [{ character: ivy }, { character: rowan }], actor });
    /** @type {string[]} */
    const openings = [];
    for (const [id, name] of /** @type {const} */ ([[ivy, 'Ivy'], [rowan, 'Rowan']])) {
        openings.push((await chats.appendMessages({ tree, after: null, actor, contents: [says(id, name, 'Wanted')] })).node_ids[0]);
    }
    await changeGreetings({ directories, store, character: ivy, change: { op: 'edit', id: 0, hash: hashGreetingText('Hi'), text: 'Wanted' } });
    const greetingOf = async (/** @type {string} */ at) => (await chats.load({ tree, at }))?.messages[0].extra.greeting_id;
    assert.deepEqual([await greetingOf(openings[0]), await greetingOf(openings[1])], [0, undefined]);
});
