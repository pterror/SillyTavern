import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

import { chatLibrary } from './chat-test-library.js';
import { presentIds } from './present.js';
import { importUpstreamChat, upstreamChat } from './upstream-chat.js';

const library = await chatLibrary('upstream-chat-test-');
afterAll(library.close);
const { lib, chats } = library;
const store = /** @type {any} */ ({ lib, chats, people: chats.people });
const actor = { user: 'u', session: '0190a1b2-0000-7000-8000-0000000000d1' };

const ann = await library.character('Ann');
const bob = await library.character('Bob');
const me = await library.persona('Me');

/** @param {string} name @param {string} mes @param {object} [more] */
const says = (name, mes, more = {}) => ({ name, is_user: false, is_system: false, send_date: '2024-05-01T10:00:00.000Z', mes, extra: {}, ...more });

/**
 * @param {bigint[]} people present from its start
 * @param {Record<string, any>[]} messages
 * @param {Record<string, any>} [metadata]
 */
async function imported(people, messages, metadata = {}) {
    const start = people.length === 1 ? { character: people[0] } : { tree: await library.history(people) };
    const made = await importUpstreamChat(store, {
        ...start,
        header: { chat_metadata: metadata },
        messages,
        name: null,
        actor,
    });
    if (!made.ok) throw new Error(made.reason);
    const at = made.node_ids.at(-1) ?? null;
    return { ...made, at, ...(await chats.load({ tree: made.tree, at })) };
}

test('messages without a picture are the only character\'s; pictures name anyone else', async () => {
    const { messages } = await imported([ann], [
        says('Annie, as she was called', 'a'), says('Bob', 'b', { force_avatar: '/thumbnail?type=avatar&file=bob.png' }), says('Gone', 'c', { original_avatar: 'gone.png' }),
        says('System', 'd', { extra: { type: 'narrator' } }), says('Me', 'e', { is_user: true, force_avatar: 'User Avatars/me.png' }), says('Whoever', 'f', { is_user: true }),
    ]);
    assert.deepEqual(messages?.map(m => m.speaker), [String(ann), String(bob), 'unknown', 'nobody', String(me), 'nobody']);
    assert.equal(messages?.[0].name, 'Annie, as she was called');
    assert.equal('force_avatar' in (messages?.[1] ?? {}), false);
});

test('among several, a message without a picture is of who has the name', async () => {
    const { messages } = await imported([ann, bob], [says('Bob', 'a'), says('Someone', 'b')]);
    assert.deepEqual(messages?.map(m => m.speaker), [String(bob), 'unknown']);
});

test('who speaks in a file is there from their first message to their last, and it goes to a start that fits', async () => {
    const present = async (/** @type {bigint} */ tree, /** @type {(string | null)[]} */ at) =>
        Promise.all(
            at.map(async (one) =>
                (
                    await presentIds(lib.store, { tree, at: one === null ? null : (await chats.messageIds([one]))[0] })
                ).map(({ id }) => id),
            ),
        );
    const bobs = says('Bob', 'I pass by.', { original_avatar: 'bob.png' });
    const { tree, node_ids: ids } = await imported([ann], [says('Ann', '1'), bobs, says('Ann', '3')]);
    assert.deepEqual(await present(tree, [null, ...ids]), [[ann], [ann], [ann, bob], [ann]]);

    const { tree: annsStart } = await chats.start({ people: [{ character: ann }], actor });
    const onlyBob = await importUpstreamChat(store, {
        near: annsStart,
        header: null,
        messages: [bobs],
        name: null,
        actor,
    });
    assert.ok(onlyBob.ok);
    assert.deepEqual(await present(onlyBob.tree, [null]), [[bob]]);
});

test('what the metadata says is held at the end', async () => {
    const { book: first } = await lib.books.create('Lore', { entries: {} });
    const { book } = await lib.books.create('Lore', { entries: {} });
    await lib.linkBook(ann, book);
    const { metadata: ofBob } = await imported([bob], [says('Me', 'a', { is_user: true })], { world_info: 'Lore' });
    assert.ok(`lorebook:${first}` in (ofBob ?? {}), 'the first made, as Bob has none of that name');
    const { metadata, messages, tree } = await imported([ann], [says('Me', 'a', { is_user: true })], {
        note_prompt: 'Rain.', world_info: 'Lore', persona: 'me.png', custom_background: 'url("backgrounds/a%20b.png")', scenario: 'A ship', variables: { x: 1 }, integrity: 'x',
    });
    assert.equal(messages?.[0].speaker, String(me));
    assert.deepEqual(Object.keys(metadata ?? {}).sort(), [`lorebook:${book}`, 'note:author', `present:${ann}`, 'scenario', 'stmt:value:background/name', 'stmt:value:persona']);
    assert.deepEqual(Object.keys(await chats.held(tree, null)), [`present:${ann}`]);
});

test('a chat exported and imported again is the same', async () => {
    const swipes = { swipe_id: 1, swipes: ['one', 'two'], swipe_info: [{ send_date: '2024-05-01T10:00:01.000Z', extra: { api: 'a' } }, { send_date: '2024-05-01T10:00:02.000Z', extra: { api: 'b' } }] };
    const first = await imported([ann, bob], [says('Bob', 'two', { original_avatar: 'bob.png', ...swipes }), says('Me', 'hm', { is_user: true, force_avatar: 'User Avatars/me.png' })], { note_prompt: 'Rain.', persona: 'me.png' });
    const [at] = await chats.messageIds([first.at]);
    const lines = await upstreamChat(store, { tree: first.tree, at });
    const [header, one, two] = lines ?? [];
    assert.deepEqual(header, {
        user_name: 'Me',
        character_name: 'Ann, Bob',
        chat_metadata: { note_prompt: 'Rain.', persona: 'me.png' },
    });
    assert.deepEqual([one.original_avatar, one.swipe_id, one.swipes], ['bob.png', 1, ['one', 'two']]);
    assert.deepEqual([two.is_user, two.force_avatar], [true, '/thumbnail?type=persona&file=me.png']);
    const again = await importUpstreamChat(store, { tree: first.tree, header, messages: [one, two], name: null, actor });
    assert.deepEqual(again.ok && again.node_ids, first.node_ids, 'equal messages are found again');
});
