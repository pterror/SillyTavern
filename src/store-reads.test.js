import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, test } from 'bun:test';

import express from 'express';

import { loadEngine } from '../engine/load.js';
import { reading } from '../engine/reads.js';
import { fakeOwners } from './chat-test-people.js';
import { readingPerRequest } from './user-stores.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';

const { ChatEngine } = await import('./chat-engine.js');

const root = fs.mkdtempSync(path.join(testTmpdir(), 'store-reads-test-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const cara = { id: 1n, name: 'Cara', avatar: 'cara.png' };
const people = {
    speakers: async (/** @type {bigint[]} */ ids) => new Map(ids.filter(id => id === cara.id).map(id => [id, cara])),
    byAvatar: async (/** @type {string[]} */ avatars) => new Map(avatars.filter(a => a === cara.avatar).map(a => [a, cara])),
};
/** @type {any} */ (people).owners = fakeOwners(people);
const a = { user: 'tester', session: '0190a1b2-0000-7000-8000-0000000000c1' };
const b = { user: 'tester', session: '0190a1b2-0000-7000-8000-0000000000c2' };
const msg = (/** @type {string} */ mes) => ({ name: 'Cara', is_user: false, is_system: false, mes, extra: {} });

/**
 * A commit made apart from the reading under test: started now, outside it, and run when `go` is awaited.
 * @param {() => Promise<unknown>} write
 */
function heldWrite(write) {
    /** @type {() => void} */
    let release = () => {};
    const gate = new Promise(resolve => { release = () => resolve(undefined); });
    const done = (async () => {
        await gate;
        return write();
    })();
    return async () => {
        release();
        await done;
    };
}

let n = 0;

for (const [kind, engine] of Object.entries({ native: loadEngine().binding, wasm: loadEngine({ platform: null }).binding })) {
    test(`${kind}: listing openings while one of them is deleted between its reads answers as before the delete`, async () => {
        const store = await engine.Store.open(path.join(root, `s${n++}`));
        const chats = await ChatEngine.open(store, /** @type {any} */ (people));
        const t = cara.id;
        const [g1] = (await chats.appendMessages({ tree: t, treeSpeaker: cara, after: null, contents: [msg('g1')], actor: a })).node_ids;
        const [g2] = (await chats.appendMessages({ tree: t, treeSpeaker: cara, after: null, contents: [msg('g2')], actor: b })).node_ids;
        const [g3] = (await chats.appendMessages({ tree: t, treeSpeaker: cara, after: null, contents: [msg('g3')], actor: a })).node_ids;
        const list = () => chats.firstMessageSwipes({ tree: t, actor: a, range: { limit: 50 } });
        const before = await list();
        assert.deepEqual(before.swipes.map((/** @type {any} */ s) => s.node_id), [g1, g2, g3]);

        const deleting = heldWrite(async () => assert.deepEqual(await chats.deletePath({ tree: t, node_id: g2, actor: b }), { ok: true }));
        const chatQuery = store.chatQuery;
        let previous = '';
        // Between the page of openings and the read of their messages.
        store.chatQuery = async (/** @type {string} */ op, /** @type {object} */ args) => {
            if (op === 'messages' && previous === 'openings') {
                store.chatQuery = chatQuery;
                await deleting();
            }
            previous = op;
            return chatQuery(op, args);
        };
        const during = await reading(list);
        assert.equal(store.chatQuery, chatQuery, 'the delete landed between two of the listing\'s reads');
        assert.deepEqual(during, before);

        const later = await list();
        assert.deepEqual(later.swipes.map((/** @type {any} */ s) => s.node_id), [g1, g3]);
        await store.close();
    });

    test(`${kind}: a request's reads all see one state of the store, and its own writes`, async () => {
        const store = await engine.Store.open(path.join(root, `s${n++}`));
        await store.commit([{ kind: 'fav', entity: 5n, fav: false }]);
        const elsewhere = heldWrite(() => store.commit([{ kind: 'fav', entity: 5n, fav: true }]));
        const app = express();
        app.use(readingPerRequest);
        app.get('/', async (_request, response) => {
            const first = await store.fav(5n);
            await elsewhere();
            const second = await store.fav(5n);
            await store.commit([{ kind: 'fav', entity: 6n, fav: true }]);
            const own = await store.fav(6n);
            const third = await store.fav(5n);
            response.send({ first, second, own, third });
        });
        const server = app.listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        try {
            const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
            const res = await fetch(`http://127.0.0.1:${port}/`);
            assert.deepEqual(await res.json(), { first: false, second: false, own: true, third: true });
        } finally {
            server.closeAllConnections?.();
            await new Promise(resolve => server.close(resolve));
        }
        assert.equal(await store.fav(5n), true);
        await store.close();
    });
}
