import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

import express from 'express';

import { reading } from '../engine/reads.js';
import { chatLibrary, says } from './chat-test-library.js';
import { readingPerRequest } from './user-stores.js';

const library = await chatLibrary('store-reads-test-');
afterAll(() => library.close());
const { store, chats, under } = library;
const cara = await library.character('Cara');
const a = { user: 'tester', session: '0190a1b2-0000-7000-8000-0000000000c1' };
const b = { user: 'tester', session: '0190a1b2-0000-7000-8000-0000000000c2' };

/**
 * Commit outside the reading under test: created now, run when `go` is awaited.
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

test('listing openings during a delete answers as before the delete', async () => {
    const { t, id, send } = await library.chat([cara], mes => says(cara, 'Cara', mes), a);
    await send(null, ['g1']);
    await send(null, ['g2'], b);
    await send(null, ['g3']);
    const list = () => chats.firstMessageSwipes({ tree: t, actor: a, range: { limit: 50 } });
    const before = await list();
    assert.deepEqual(before.swipes.map(s => s.node_id), [id.g1, id.g2, id.g3]);

    const deleting = heldWrite(async () => assert.deepEqual(await chats.deletePath({ tree: t, node_id: id.g2, actor: b }), { ok: true, item: { message: id.g2 } }));
    const chatQuery = store.chatQuery;
    let previous = '';
    // Runs between reading the openings page and reading their messages.
    store.chatQuery = async (/** @type {string} */ op, /** @type {object} */ args) => {
        if (op === 'messages' && previous === 'openings') {
            store.chatQuery = chatQuery;
            await deleting();
        }
        previous = op;
        return chatQuery(op, args);
    };
    const during = await reading(list);
    assert.equal(store.chatQuery, chatQuery, 'delete ran between listing reads');
    assert.deepEqual(during, before);
    assert.deepEqual(await under(t, null), [id.g1, id.g3]);
});

test('request reads see one store snapshot plus own writes', async () => {
    const [one, other] = [await library.character('One'), await library.character('Other')];
    await store.commit([{ kind: 'fav', entity: one, fav: false }]);
    const elsewhere = heldWrite(() => store.commit([{ kind: 'fav', entity: one, fav: true }]));
    const app = express();
    app.use(readingPerRequest);
    app.get('/', async (_request, response) => {
        const first = await store.fav(one);
        await elsewhere();
        const second = await store.fav(one);
        await store.commit([{ kind: 'fav', entity: other, fav: true }]);
        const own = await store.fav(other);
        const third = await store.fav(one);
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
    assert.equal(await store.fav(one), true);
});
