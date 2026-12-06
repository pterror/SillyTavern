import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, test } from 'bun:test';

import { loadEngine } from '../engine/load.js';
import { fakeOwners } from './chat-test-people.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';

const { ChatEngine, MODE } = await import('./chat-engine.js');

const root = fs.mkdtempSync(path.join(testTmpdir(), 'chat-search-test-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const cara = { id: 1n, name: 'Cara', avatar: 'cara.png' };
const people = {
    speakers: async (/** @type {bigint[]} */ ids) => new Map(ids.filter(id => id === cara.id).map(id => [id, cara])),
    byAvatar: async (/** @type {string[]} */ avatars) => new Map(avatars.filter(a => a === cara.avatar).map(a => [a, cara])),
};
people.owners = fakeOwners(people);
const one = { user: 'tester', session: '0190a1b2-0000-7000-8000-0000000000a1' };
const two = { user: 'tester', session: '0190a1b2-0000-7000-8000-0000000000a2' };
const three = { user: 'tester', session: '0190a1b2-0000-7000-8000-0000000000a3' };
const msg = (/** @type {boolean} */ isUser, /** @type {string} */ mes) => ({ name: isUser ? 'You' : 'Cara', is_user: isUser, is_system: false, mes, extra: {} });

for (const [kind, engine] of Object.entries({ native: loadEngine().binding, wasm: loadEngine({ platform: null }).binding })) {
    test(`${kind}: lists, searches and names chats`, async () => {
        const store = await engine.Store.open(path.join(root, kind));
        const chats = await ChatEngine.open(store, people);
        const t = cara.id;
        const [greeting] = (await chats.appendMessages({ tree: t, treeSpeaker: cara, after: null, contents: [msg(false, 'Hello there!')], actor: { user: one.user } })).node_ids;
        await chats.goTo({ tree: t, node_id: greeting, actor: one });
        const [u1, b1] = (await chats.appendMessages({ tree: t, treeSpeaker: cara, after: greeting, contents: [msg(true, 'Hi Cara.'), msg(false, 'How are you?')], actor: one })).node_ids;
        const [b1b] = (await chats.appendMessages({ tree: t, treeSpeaker: cara, after: u1, contents: [msg(false, 'What brings you here?')], actor: one })).node_ids;
        await chats.goTo({ tree: t, node_id: b1b, actor: one });
        const [u2] = (await chats.appendMessages({ tree: t, treeSpeaker: cara, after: b1b, contents: [msg(true, 'Just visiting.')], actor: one })).node_ids;
        await chats.goTo({ tree: t, node_id: b1, actor: two });
        await chats.goTo({ tree: t, node_id: u1, actor: three });
        const morning = await chats.createBookmark({ tree: t, node_id: u2, name: 'Morning visit', mode: MODE.pinned, actor: one });
        await chats.createBookmark({ tree: t, node_id: b1, name: 'Evening walk', mode: MODE.pinned, actor: two });

        assert.ok(morning.ok);
        const names = async (/** @type {any} */ p) => (await chats.searchChatList({ tree: t, limit: 10, search: '', ...p })).rows.map(r => r.name);
        const rows = (await chats.chatList({ tree: t, limit: 10 })).rows;
        assert.deepEqual(rows.map(r => [r.kind, r.name, r.at]), [['at', 'Evening walk', b1], ['at', 'Morning visit', u2]], 'each place tabs are at, named by the bookmark there; the third tab followed the user\'s latest choice');
        assert.equal(rows[1].last_mes, 'Just visiting.');
        const paged = [];
        let listAfter;
        for (;;) {
            const page = await chats.chatList({ tree: t, limit: 1, after: listAfter });
            paged.push(...page.rows.map(r => r.name));
            if (!page.more) break;
            listAfter = page.next;
        }
        assert.deepEqual(paged, ['Evening walk', 'Morning visit']);

        const found = (/** @type {string} */ search) => names({ search });
        assert.deepEqual(await found('visiting'), ['Morning visit']);
        assert.deepEqual(await found('how'), ['Evening walk']);
        assert.deepEqual(await found('hello'), ['Evening walk', 'Morning visit']);
        assert.deepEqual(await found('ORNING'), ['Morning visit'], 'a name holds a part of a word');
        assert.deepEqual(await found('"how are"'), ['Evening walk']);
        assert.deepEqual(await found('"are how"'), []);
        assert.deepEqual(await found('brings how'), [], 'every word on one path');
        const first = await chats.searchChatList({ tree: t, search: 'hello', limit: 1 });
        assert.equal(first.more, true);
        assert.equal(first.exact, true);
        const rest = await chats.searchChatList({ tree: t, search: 'hello', limit: 1, after: first.next });
        assert.deepEqual([...first.rows, ...rest.rows].map(r => r.name), ['Evening walk', 'Morning visit']);

        await chats.editMessages({ tree: t, treeSpeaker: cara, edits: [{ node_id: u2, content: msg(true, 'Just wandering.') }], actor: one });
        assert.deepEqual(await found('wandering'), ['Morning visit']);
        assert.deepEqual(await found('visiting'), []);

        assert.deepEqual(await found('wande'), ['Morning visit'], 'a part of a word, by the scan');
        assert.deepEqual(await found('WANDE'), ['Morning visit']);
        assert.deepEqual(await found('ello'), ['Evening walk', 'Morning visit'], 'a message on both paths');
        assert.deepEqual(await found('wande x'), [], 'the whole query is one substring');
        assert.deepEqual(await found('just wande'), ['Morning visit'], 'a substring across words');
        assert.deepEqual(await found('"just wande"'), ['Morning visit'], 'a closed phrase without its quotes');
        assert.deepEqual(await found('"just wande'), ['Morning visit'], 'an open phrase without its quote');
        assert.deepEqual(await found('-wande'), ['Morning visit'], 'a leading dash dropped');
        assert.deepEqual(await found('wandering'), ['Morning visit']);
        assert.deepEqual(await found('walk'), ['Evening walk'], 'a name match');
        const mixed = await names({ search: 'o' });
        assert.equal(new Set(mixed).size, mixed.length, 'index, name and scan matches of one item are listed once');
        const firstPage = await chats.searchChatList({ tree: t, search: 'ello', limit: 1 });
        assert.deepEqual(firstPage.rows.map(r => r.name), ['Evening walk', 'Morning visit']);
        const laterPage = await chats.searchChatList({ tree: t, search: 'ello', limit: 10, after: '1:0:0' });
        assert.deepEqual(laterPage.rows, []);
        const cappedList = await chats.searchChatList({ tree: t, search: 'wande', limit: 10, scanBytes: 0 });
        assert.equal(cappedList.exact, false);
        assert.ok(cappedList.scanCursor);
        const listed = cappedList.rows.map(r => r.name);
        let listCursor = cappedList.scanCursor;
        for (let i = 0; listCursor && i < 20; i++) {
            const next = await chats.searchChatList({ tree: t, search: 'wande', limit: 10, scanBytes: 0, scanCursor: listCursor });
            listed.push(...next.rows.map(r => r.name));
            listCursor = next.scanCursor;
            assert.equal(next.exact, listCursor === undefined);
        }
        assert.equal(listCursor, undefined);
        assert.deepEqual([...new Set(listed)], ['Morning visit']);
        await assert.rejects(chats.searchChatList({ tree: t, search: 'x', limit: 1, scanCursor: 'nope' }), /invalid scan cursor/);

        await chats.goTo({ tree: t, node_id: null, actor: one });
        const fresh = (await chats.chatList({ tree: t, limit: 10 })).rows;
        assert.deepEqual(fresh.map(r => [r.kind, r.name, r.at]), [['group', 'Morning visit', u2], ['at', 'Evening walk', b1]], 'the line the tab left is listed');
        await chats.createBookmark({ tree: t, node_id: null, name: 'Blank', actor: two });
        const withBlank = (await chats.chatList({ tree: t, limit: 10 })).rows.map(r => [r.kind, r.name, r.at]);
        assert.deepEqual(withBlank, [['bookmark', 'Blank', null], ['group', 'Morning visit', u2], ['at', 'Evening walk', b1]]);
        await store.close();
    });
}

for (const [kind, engine] of Object.entries({ native: loadEngine().binding, wasm: loadEngine({ platform: null }).binding })) {
    test(`${kind}: keeps a root bookmark on the first stored greeting`, async () => {
        const store = await engine.Store.open(path.join(root, `${kind}-root`));
        const chats = await ChatEngine.open(store, people);
        const t = cara.id;
        const empty = await chats.createBookmark({ tree: t, node_id: null, name: 'Empty chat', actor: one });
        const pinned = await chats.createBookmark({ tree: t, node_id: null, name: 'Empty chat', suggested: true, mode: MODE.pinned, actor: one });
        assert.deepEqual([empty.ok, empty.name, pinned.name], [true, 'Empty chat', 'Empty chat (2)']);
        const rows = (await chats.bookmarks({ tree: t, limit: 10 })).rows;
        assert.deepEqual(rows.map(r => [r.id, r.name, r.at, r.created_at]), [[String(empty.bookmark), 'Empty chat', null, null], [String(pinned.bookmark), 'Empty chat (2)', null, null]]);
        const listed = (await chats.chatList({ tree: t, limit: 10 })).rows;
        assert.deepEqual(listed.map(r => [r.bookmark, r.name, r.at, r.message_count]), [[String(pinned.bookmark), 'Empty chat (2)', null, 0], [String(empty.bookmark), 'Empty chat', null, 0]]);
        assert.deepEqual(await chats.changeBookmark({ tree: t, bookmark: String(pinned.ok && pinned.bookmark), change: { name: 'Kept' } }), { ok: true, name: 'Kept' });
        assert.deepEqual((await chats.changeBookmark({ tree: 99n, bookmark: String(pinned.ok && pinned.bookmark), change: { name: 'x' } })).ok, false);
        const [greeting] = (await chats.appendMessages({ tree: t, treeSpeaker: cara, after: null, contents: [msg(false, 'Hello!')], actor: { user: one.user } })).node_ids;
        const after = (await chats.bookmarks({ tree: t, limit: 10 })).rows;
        assert.deepEqual(after.map(r => [r.name, r.at]), [['Empty chat', greeting], ['Kept', null]]);
        await store.close();
    });
}
