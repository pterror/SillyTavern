import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

import { chatLibrary, says, userSays } from './chat-test-library.js';
import { TYPE } from './library-codes.js';
import { lorebookKey, lorebookValue, presentKey } from './held.js';
import { presentIds } from './present.js';

const library = await chatLibrary('chat-start-test-');
afterAll(() => library.close());
const { lib, store, chats, character, persona } = library;
const [cara, ivy, you] = [await character('Cara'), await character('Ivy'), await persona('You')];
const actor = { user: 'tester', session: '0190a1b2-0000-7000-8000-000000000001' };
let marks = 0;
/** What makes a start unlike those of the other tests. */
const own = () => ({ 'note:test': { n: marks++ } });
const start = (/** @type {{ character: bigint, muted?: boolean }[]} */ people, /** @type {Record<string, unknown>} */ set = {}) => chats.start({ people, set, actor });

test('a chat begins at the start that holds the same, or a new one', async () => {
    const set = own();
    const first = await start([{ character: cara }, { character: ivy }], set);
    assert.equal(first.made, true);
    assert.deepEqual(await start([{ character: cara }, { character: ivy }], set), { tree: first.tree, made: false });
    const others = [
        await start([{ character: ivy }, { character: cara }], set),
        await start([{ character: cara }, { character: ivy, muted: true }], set),
        await start([{ character: cara }], set),
        await start([{ character: cara }, { character: ivy }], own()),
        await start([{ character: cara }, { character: ivy }], { ...set, scenario: 'At sea.' }),
    ];
    assert.deepEqual(others.map(o => o.made), others.map(() => true), 'order, muting, who is there and everything else count');
    assert.equal(new Set([first, ...others].map(o => o.tree)).size, 6);
    const [entity] = await lib.entities([first.tree]);
    assert.equal(entity?.type, TYPE.history);
    assert.deepEqual(await presentIds(store, { tree: first.tree, at: null }), [{ id: cara, order: 0, muted: false }, { id: ivy, order: 1, muted: false }]);
});

test('the same chat begun twice at once is one history', async () => {
    const set = own();
    const [one, two] = await Promise.all([start([{ character: cara }], set), start([{ character: cara }], set)]);
    assert.equal(one.tree, two.tree);
    assert.deepEqual([one.made, two.made].sort(), [false, true]);
});

test('a start holds lorebooks and settings, and a lorebook counts for whether it is equal', async () => {
    const [book, other] = [lib.nextId++, lib.nextId++];
    await store.commit([book, other].map(entity => ({ kind: 'entityCreate', entity, type: TYPE.book, key: `book-${entity}`, added: 0 })));
    const mark = own();
    const withBook = (/** @type {bigint} */ id) => ({ ...mark, [lorebookKey('main')]: lorebookValue(id), scenario: undefined });
    const { tree } = await start([{ character: cara }], withBook(book));
    assert.deepEqual(await start([{ character: cara }], withBook(book)), { tree, made: false });
    assert.equal((await start([{ character: cara }], withBook(other))).made, true);
    assert.deepEqual(await chats.held(tree, null), { ...mark, [lorebookKey('main')]: lorebookValue(book), [presentKey(cara)]: { order: 0 } });
});

test('a start that changed or is in the recycle bin isn\'t used for what it held', async () => {
    const set = own();
    const { tree } = await start([{ character: cara }], set);
    await chats.hold({ tree, at: null, set: { scenario: 'At sea.' }, actor });
    const second = await start([{ character: cara }], set);
    assert.equal(second.made, true);
    assert.deepEqual(await start([{ character: cara }], { ...set, scenario: 'At sea.' }), { tree, made: false });

    assert.deepEqual(await chats.deleteTree({ tree: second.tree, actor }), { ok: true, item: { entity: String(second.tree) } });
    const third = await start([{ character: cara }], set);
    assert.equal(third.made, true);
    assert.notEqual(third.tree, second.tree);
});

/** A chat with a greeting and a reply, the tab at its end. */
async function chatWithReply() {
    const { tree } = await start([{ character: cara }], own());
    const tab = { user: actor.user, session: `0190a1b2-0000-7000-8000-0000000001${String(marks).padStart(2, '0')}` };
    const [greeting] = (await chats.appendMessages({ tree, after: null, contents: [says(cara, 'Cara', 'Hello there!')], actor: { user: actor.user } })).node_ids;
    await chats.goTo({ tree, node_id: greeting, actor: tab });
    const [, reply] = (await chats.appendMessages({ tree, after: greeting, contents: [userSays(you, 'You', 'Hi Cara.'), says(cara, 'Cara', 'How are you?')], actor: tab })).node_ids;
    const listed = async () => (await chats.chatList({ tree, limit: 10 })).rows.map(row => row.at);
    return { tree, tab, greeting, reply, listed };
}

test('starting over makes no bookmark and keeps the line that was left in the list', async () => {
    const { tree, tab, reply, listed } = await chatWithReply();
    assert.deepEqual(await listed(), [reply]);
    assert.deepEqual(await chats.goTo({ tree, node_id: null, actor: tab }), { ok: true });
    assert.deepEqual(await listed(), [reply]);
    assert.deepEqual((await chats.bookmarks({ tree, limit: 10 })).rows, []);
    assert.deepEqual(await chats.pointer(tab.session), { tree, at: null });
});

test('starting over keeps a bookmark where it was made', async () => {
    const { tree, tab, reply } = await chatWithReply();
    assert.ok((await chats.createBookmark({ tree, node_id: reply, name: 'Saved by me', actor: tab })).ok);
    assert.ok((await chats.goTo({ tree, node_id: null, actor: tab })).ok);
    assert.deepEqual((await chats.bookmarks({ tree, limit: 10 })).rows.map(({ name, at }) => [name, at]), [['Saved by me', reply]]);
});

test('going to a message shows the line the tab had below it', async () => {
    const { tree, tab, greeting, reply } = await chatWithReply();
    assert.ok((await chats.goTo({ tree, node_id: null, actor: tab })).ok);
    assert.ok((await chats.goTo({ tree, node_id: greeting, actor: tab })).ok);
    assert.equal((await chats.pointer(tab.session))?.at, reply);
});
