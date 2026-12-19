import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, test } from 'bun:test';

import { write as writeCard } from './character-card-parser.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const { newSessionKey } = await import('./chat-engine.js');
const { convertedUser, writeLibraryCard, seedMessages, treeOf } = await import('../tests/converted-user.fixture.js');

const user = await convertedUser('st-chat-identity-test-');
const { store } = user;
const { lib, chats } = store;
afterAll(() => user.close());

{
    const cardJson = JSON.stringify({ name: 'Alice', spec: 'chara_card_v2', data: { name: 'Alice' } });
    await writeLibraryCard(user, 'alice.png', cardJson, writeCard(fs.readFileSync(path.join(__dirname, '..', 'public', 'img', 'ai4.png')), cardJson));
}
const owner = { avatar: 'alice.png' };
const tree = await treeOf(store, owner);
const treeSpeaker = (await store.people.byAvatar([owner.avatar])).get(owner.avatar) ?? null;
const actor = { user: 'u', session: newSessionKey() };
const [opening] = await seedMessages(store, owner, null, [{ name: 'Alice', is_user: false, mes: 'Hello.', extra: {} }], { session: actor.session });

/**
 * @param {string} name
 */
async function writeBook(name) {
    await lib.books.write(name, { entries: {} });
    return (await lib.books.find(name))?.id;
}

/**
 * A reply under the opening whose chat state selects book `book`
 * @param {string} mes
 * @param {string} book
 * @returns {Promise<string>}
 */
async function reply(mes, book) {
    const made = await chats.appendMessages({ tree, treeSpeaker, after: opening, contents: [{ name: 'Alice', is_user: false, mes, extra: {} }], changes: [[{ key: 'world_info', value: book }]], actor });
    return made.node_ids[0];
}

/**
 * @param {string} node
 */
async function identityOf(node) {
    const [id] = await chats.messageIds([node]);
    return (await chats.identities([/** @type {bigint} */(id)]))[0];
}

/**
 * @param {string} node
 * @returns {Promise<string[]>} messages under the opening with the same identity as `node`
 */
async function sameAs(node) {
    const [parent] = await chats.messageIds([opening]);
    return chats.externalIds(await chats.sameMessages(tree, parent, await identityOf(node)));
}

test('a link is its book, whatever name the message gave it', async () => {
    await writeBook('Harbour');
    const first = await reply('One.', 'Harbour');
    assert.equal(await reply('One.', 'Harbour?'), first, 'another name of the same book is the same message');
    assert.notEqual(await reply('One.', 'Elsewhere'), first);
});

test('a renamed book keeps the messages linking it the same', async () => {
    await writeBook('Tide');
    const first = await reply('Two.', 'Tide');
    const before = await identityOf(first);
    assert.equal(await lib.books.rename('Tide', 'Current'), 'ok');
    assert.equal(await identityOf(first), before);
    assert.equal(await reply('Two.', 'Current'), first);
});

test('a book renamed over a placeholder makes the placeholder\'s links its own', async () => {
    const ghost = await reply('Three.', 'Ghost');
    await writeBook('Real');
    const real = await reply('Three.', 'Real');
    assert.notEqual(real, ghost);
    assert.equal(await lib.books.rename('Real', 'Ghost'), 'ok');
    assert.equal(await identityOf(ghost), await identityOf(real));
    assert.deepEqual((await sameAs(ghost)).sort(), [ghost, real].sort(), 'the index finds both');
    assert.ok([ghost, real].includes(await reply('Three.', 'Ghost')), 'a new one is the same message as them');
});

test('deleting a book unsets its links in the messages', async () => {
    await writeBook('Brief');
    const linked = await reply('Four.', 'Brief');
    const before = await identityOf(linked);
    assert.ok(await lib.books.delete('Brief'));
    const after = await identityOf(linked);
    assert.notEqual(after, before);
    assert.deepEqual(await sameAs(linked), [linked]);
});
