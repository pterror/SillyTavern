import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

import { chatLibrary, says } from './chat-test-library.js';

const library = await chatLibrary('chat-recent-test-');
afterAll(() => library.close());
const { chats } = library;
const cara = await library.character('Cara');
const a = { user: 'tester', session: '0190a1b2-0000-7000-8000-0000000000c1' };

test('a bookmark at the end of a line follows replies, and the line stays listed when its tab starts over', async () => {
    const { t, id, send } = await library.chat([cara], mes => says(cara, 'Cara', mes), a);
    await send(null, ['one']);
    const made = /** @type {any} */ (await chats.createBookmark({ tree: t, node_id: id.one, name: 'Mark', actor: a }));
    await send('one', ['one-reply']);
    const list = async () => (await chats.chatList({ tree: t, limit: 10 })).rows.map(r => [r.kind, r.last_mes, r.name, r.at]);
    assert.deepEqual(await list(), [['at', 'one-reply', 'Mark', id['one-reply']]]);
    await chats.goTo({ tree: t, node_id: null, actor: a });
    assert.deepEqual(await list(), [['group', 'one-reply', 'Mark', id['one-reply']]]);
    assert.deepEqual(await chats.changeBookmark({ tree: t, bookmark: String(made.bookmark), change: { delete: true } }), { ok: true });
    assert.deepEqual((await chats.bookmarks({ tree: t, limit: 10 })).rows, []);
});

test('a message without a key throws, an unknown one has none', async () => {
    assert.throws(() => chats.externalId({ id: 7n, oldKey: null }), /no key/);
    assert.equal(chats.externalId({ id: 7n, oldKey: 'abc' }), 'abc');
    assert.deepEqual(await chats.externalIds([123456n]), [null]);
});
