import { describe, test, expect, beforeAll, afterAll } from '@jest/globals';

import express from 'express';


/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').convertedUser>>} */
let user;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;
/** @type {import('node:http').Server} */
let server;
let base = '';
const SESSION = '0190a1b2-0000-7000-8000-00000000c0de';

beforeAll(async () => {
    fixture = await import('./converted-user.fixture.js');
    user = await fixture.convertedUser('chats-cut-');
    const { router } = await import('../src/endpoints/chats.js');
    const app = express();
    app.use(express.json());
    app.use((/** @type {any} */ req, _res, next) => {
        req.user = user.user;
        next();
    });
    app.use('/api/chats', router);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
});

afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    await user.close();
});

/**
 * @param {string} url
 * @param {object} body
 */
async function post(url, body) {
    const res = await fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ST-Session': SESSION }, body: JSON.stringify({ avatar_url: 'Bob.png', ...body }) });
    return { status: res.status, data: await res.json() };
}

const msg = (/** @type {string} */ mes) => ({ name: mes.startsWith('u') ? 'You' : 'Bob', is_user: mes.startsWith('u'), is_system: false, mes, extra: {} });

async function sessionMessages() {
    const tree = await fixture.treeOf(user.store, { avatar: 'Bob.png' });
    const at = (await user.store.chats.pointer(SESSION))?.at ?? null;
    const loaded = await user.store.chats.load({ tree, at });
    return { texts: loaded?.messages.map(m => m.mes), ids: loaded?.messages.map(m => m.node_id) };
}

describe('POST /api/chats/message/cut', () => {
    test('cuts from the session path, answers with the line below the message named, and asks before dropping a bookmark', async () => {
        const [g, u1, b1, u2, b2] = await fixture.seedMessages(user.store, { avatar: 'Bob.png' }, null, ['g', 'u1', 'b1', 'u2', 'b2'].map(msg), { session: SESSION });
        await fixture.seedMessages(user.store, { avatar: 'Bob.png' }, u2, [msg('b2x')], { session: '0190a1b2-0000-7000-8000-00000000beef' });
        const cut = await post('/api/chats/message/cut', { first_node_id: b1, last_node_id: b1, below: u1 });
        expect(cut.status).toBe(200);
        expect(Object.keys(cut.data.copied)).toEqual([u2]);
        const after = await sessionMessages();
        expect(after.texts).toEqual(['g', 'u1', 'u2', 'b2']);
        expect(after.ids).toEqual([g, u1, cut.data.copied[u2], b2]);
        expect(cut.data.shown.below).toBe(u1);
        expect(cut.data.shown.messages.map((/** @type {any} */ m) => [m.node_id, m.mes])).toEqual([[cut.data.copied[u2], 'u2'], [b2, 'b2']]);

        const tree = await fixture.treeOf(user.store, { avatar: 'Bob.png' });
        const made = /** @type {any} */ (await user.store.chats.createBookmark({ tree, node_id: b2, name: 'At b2', actor: { user: 'u', session: SESSION } }));
        await user.store.chats.changeBookmark({ tree, bookmark: String(made.bookmark), change: { mode: 2 } });
        const preview = await post('/api/chats/message/cut', { first_node_id: b2, last_node_id: b2, preview: true });
        expect(preview.status).toBe(200);
        expect(preview.data.drops.bookmarks.map((/** @type {any} */ b) => b.name)).toEqual(['At b2']);
        const rejected = await post('/api/chats/message/cut', { first_node_id: b2, last_node_id: b2 });
        expect(rejected.status).toBe(409);
        expect(rejected.data.reason).toBe('confirm');
        expect((await sessionMessages()).texts).toEqual(['g', 'u1', 'u2', 'b2']);
        const confirm = { bookmarks: preview.data.drops.bookmarks.map((/** @type {any} */ b) => b.id), changes: [] };
        const confirmed = await post('/api/chats/message/cut', { first_node_id: b2, last_node_id: b2, confirm, below: 'a message the line no longer has' });
        expect(confirmed.status).toBe(200);
        expect((await sessionMessages()).texts).toEqual(['g', 'u1', 'u2']);
        expect(confirmed.data.shown.below).toBe(null);
        expect(confirmed.data.shown.messages.map((/** @type {any} */ m) => m.mes)).toEqual(['g', 'u1', 'u2']);
    });
});
