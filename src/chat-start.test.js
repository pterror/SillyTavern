import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, test } from 'bun:test';

import { loadEngine } from '../engine/load.js';
import { fakeOwners } from './chat-test-people.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';

const { ChatEngine } = await import('./chat-engine.js');

const root = fs.mkdtempSync(path.join(testTmpdir(), 'chat-start-test-'));
/** @type {any[]} */
const stores = [];
afterAll(async () => {
    for (const store of stores) await store.close();
    fs.rmSync(root, { recursive: true, force: true });
});

const cara = { id: 1n, name: 'Cara', avatar: 'cara.png' };
const people = {
    speakers: async (/** @type {bigint[]} */ ids) => new Map(ids.filter(id => id === cara.id).map(id => [id, cara])),
    byAvatar: async (/** @type {string[]} */ avatars) => new Map(avatars.filter(a => a === cara.avatar).map(a => [a, cara])),
};
people.owners = fakeOwners(people);
const msg = (/** @type {boolean} */ isUser, /** @type {string} */ mes) => ({ name: isUser ? 'You' : 'Cara', is_user: isUser, is_system: false, mes, extra: {} });

const engine = loadEngine().binding;
let n = 0;

async function chatWithReply() {
    const store = await engine.Store.open(path.join(root, String(n++)));
    stores.push(store);
    const chats = await ChatEngine.open(store, people);
    const t = cara.id;
    const actor = { user: 'tester', session: `0190a1b2-0000-7000-8000-0000000000${String(n).padStart(2, '0')}` };
    const [greeting] = (await chats.appendMessages({ tree: t, treeSpeaker: cara, after: null, contents: [msg(false, 'Hello there!')], actor: { user: actor.user } })).node_ids;
    await chats.goTo({ tree: t, node_id: greeting, actor });
    const [, reply] = (await chats.appendMessages({ tree: t, treeSpeaker: cara, after: greeting, contents: [msg(true, 'Hi Cara.'), msg(false, 'How are you?')], actor })).node_ids;
    const list = async () => (await chats.chatList({ tree: t, limit: 10 })).rows;
    return { chats, t, actor, greeting, reply, list };
}

test('creates no bookmark and keeps the previous line listed on a new chat', async () => {
    const { chats, t, actor, reply, list } = await chatWithReply();
    assert.deepEqual((await list()).map(r => r.at), [reply]);
    assert.deepEqual(await chats.goTo({ tree: t, node_id: null, actor }), { ok: true });
    assert.deepEqual((await list()).map(r => r.at), [reply], 'the line it left is listed');
    assert.deepEqual((await chats.bookmarks({ tree: t, limit: 10 })).rows, []);
    assert.equal((await chats.pointer(actor.session)).at, null);
    assert.equal((await chats.load({ tree: t, at: reply })).messages.at(-1).mes, 'How are you?');
});

test('keeps a manually saved bookmark on a new chat', async () => {
    const { chats, t, actor, reply } = await chatWithReply();
    const made = await chats.createBookmark({ tree: t, node_id: reply, name: 'Saved by me', actor });
    assert.ok(made.ok);
    assert.ok((await chats.goTo({ tree: t, node_id: null, actor })).ok);
    const rows = (await chats.bookmarks({ tree: t, limit: 10 })).rows;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].name, 'Saved by me');
    assert.equal(rows[0].at, reply);
    assert.equal((await chats.pointer(actor.session)).at, null);
});

test('going to a message shows the line under it that the tab showed', async () => {
    const { chats, t, actor, greeting, reply } = await chatWithReply();
    assert.ok((await chats.goTo({ tree: t, node_id: null, actor })).ok);
    assert.ok((await chats.goTo({ tree: t, node_id: greeting, actor })).ok);
    assert.equal((await chats.pointer(actor.session)).at, reply);
});
