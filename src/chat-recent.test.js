import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, test } from 'bun:test';

import { loadEngine } from '../engine/load.js';
import { fakeOwners } from './chat-test-people.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';

const { ChatEngine } = await import('./chat-engine.js');

const root = fs.mkdtempSync(path.join(testTmpdir(), 'chat-recent-test-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const cast = [1n, 2n, 3n].map(id => ({ id, name: `Char${id}`, avatar: `char${id}.png` }));
const people = {
    speakers: async (/** @type {bigint[]} */ ids) => new Map(cast.filter(c => ids.includes(c.id)).map(c => [c.id, c])),
    byAvatar: async (/** @type {string[]} */ avatars) => new Map(cast.filter(c => avatars.includes(c.avatar)).map(c => [c.avatar, c])),
};
people.owners = fakeOwners(people);
const a = { user: 'tester', session: '0190a1b2-0000-7000-8000-0000000000c1' };
const b = { user: 'tester', session: '0190a1b2-0000-7000-8000-0000000000c2' };
const msg = (/** @type {string} */ mes) => ({ name: 'Someone', is_user: false, is_system: false, mes, extra: {} });

let n = 0;
for (const [kind, engine] of Object.entries({ native: loadEngine().binding, wasm: loadEngine({ platform: null }).binding })) {
    test(`${kind}: lists every tree's tips and its tree's bookmarks, the latest first`, async () => {
        const store = await engine.Store.open(path.join(root, `s${n++}`));
        const chats = await ChatEngine.open(store, people);
        let clock = 1_760_090_000_000;
        chats.now = () => (clock += 1000);
        const send = async (/** @type {bigint} */ tree, /** @type {string | null} */ after, /** @type {string} */ text, actor = a) =>
            (await chats.appendMessages({ tree, treeSpeaker: cast[Number(tree) - 1], after, contents: [msg(text)], actor })).node_ids[0];
        const recent = async (/** @type {any} */ page) => (await chats.recentRows(page)).rows.map(r => [r.tree, r.last_mes, r.name]);

        assert.deepEqual(await recent({ limit: 10 }), []);

        const one = await send(1n, null, 'one');
        const two = await send(2n, null, 'two', b);
        await send(3n, null, 'three');
        assert.deepEqual(await recent({ limit: 10 }), [[3n, 'three', null], [2n, 'two', null], [1n, 'one', null]]);

        const first = await chats.recentRows({ limit: 2 });
        const rest = await chats.recentRows({ limit: 2, before: first.next });
        assert.deepEqual([...first.rows, ...rest.rows].map(r => r.last_mes), ['three', 'two', 'one']);
        assert.equal(rest.next, null);

        await send(2n, two, 'two-reply', a);
        assert.deepEqual(await recent({ limit: 10 }), [[2n, 'two-reply', null], [3n, 'three', null], [2n, 'two', null], [1n, 'one', null]], 'another tab\'s place in a tree stays listed at its own activity');

        const made = /** @type {any} */ (await chats.createBookmark({ tree: 1n, node_id: one, name: 'Mark', actor: a }));
        assert.deepEqual((await chats.recentRows({ limit: 10 })).rows.find(r => r.tree === 1n)?.name, 'Mark', 'a tip shows the bookmark at its message');
        const reply = await send(1n, one, 'one-reply');
        const list = (await chats.chatList({ tree: 1n, limit: 10 })).rows;
        assert.deepEqual(list.map(r => [r.kind, r.last_mes, r.name]), [['at', 'one-reply', 'Mark']], 'the bookmark followed the reply; a bookmark a tip shows is that tip');
        assert.equal(list[0].at, reply);

        await chats.goTo({ tree: 1n, node_id: null, actor: a });
        assert.deepEqual((await chats.chatList({ tree: 1n, limit: 10 })).rows.map(r => [r.kind, r.last_mes]), [['group', 'one-reply']], 'starting over keeps the line listed');
        assert.deepEqual(await chats.changeBookmark({ tree: 1n, bookmark: String(made.bookmark), change: { delete: true } }), { ok: true });
        await store.close();
    });

    test(`${kind}: throws on a keyless message and returns null for a deleted one`, async () => {
        const store = await engine.Store.open(path.join(root, `s${n++}`));
        const chats = await ChatEngine.open(store, people);
        assert.throws(() => chats.externalId({ id: 7n, oldKey: null }), /no key/);
        assert.equal(chats.externalId({ id: 7n, oldKey: 'abc' }), 'abc');
        assert.deepEqual(await chats.externalIds([123456n]), [null]);
        await store.close();
    });
}
