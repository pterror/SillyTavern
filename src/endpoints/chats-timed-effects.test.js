import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, test } from 'bun:test';

import express from 'express';

const { router: chatsRouter } = await import('./chats.js');
const { importWorldInfoFromRaw } = await import('./worldinfo.js');
const { newSessionKey } = await import('../chat-engine.js');
const { SESSION_HEADER } = await import('../request-session.js');
const { write: writeCard } = await import('../character-card-parser.js');
const { timedEffectHash } = await import('../world-info/candidate-resolution.js');
const { convertedUser, writeLibraryCard, namedChat, treeOf } = await import('../../tests/converted-user.fixture.js');

const user = await convertedUser('st-chats-timed-effects-test-');
const { directories } = user;
globalThis.DATA_ROOT = user.dataRoot;

const baseImage = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'img', 'ai4.png'));
const cardJson = JSON.stringify({ name: 'Wren', spec: 'chara_card_v2', data: { name: 'Wren' } });
await writeLibraryCard(user, 'wren.png', cardJson, writeCard(baseImage, cardJson));

const entries = {
    1: { uid: 1, key: ['tower'], content: 'The tower.', sticky: 3, cooldown: 0 },
    2: { uid: 2, key: ['gate'], content: 'The gate.' },
};
await importWorldInfoFromRaw(directories, 'Timed Lore', JSON.stringify({ entries }));

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
    req.user = /** @type {any} */ ({ directories, profile: { handle: 'u' } });
    next();
});
app.use('/api/chats', chatsRouter);

/**
 * @param {string} urlPath
 * @param {Record<string, unknown>} body
 * @param {string} [tab]
 * @returns {Promise<{status: number, data: any}>}
 */
async function postJson(urlPath, body, tab) {
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    try {
        const res = await fetch(`http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}${urlPath}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...(tab ? { [SESSION_HEADER]: tab } : {}) },
            body: JSON.stringify(body),
        });
        return { status: res.status, data: await res.json().catch(() => ({})) };
    } finally {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
    }
}

const tab = newSessionKey();
await namedChat(user.store, { avatar: 'wren.png' }, 'Main', [
    { name: 'Wren', is_user: false, mes: 'Hello.', send_date: 'x', extra: {} },
    { name: 'Note', is_user: false, is_system: true, mes: 'A comment.', send_date: 'x', extra: { type: 'comment' } },
    { name: 'User', is_user: true, mes: 'The tower?', send_date: 'x', extra: {} },
], { session: tab });

async function metadataNow() {
    const tree = await treeOf(user.store, { avatar: 'wren.png' });
    const p = await user.store.chats.pointer(tab);
    const loaded = p === null ? null : await user.store.chats.load({ tree, at: p.at, session: tab });
    assert.ok(loaded);
    return loaded.metadata;
}

const owner = { avatar_url: 'wren.png', book: 'Timed Lore' };

test('sets an entry\'s timed effect from the messages activation counts, reads it, and clears it', async () => {
    const before = await postJson('/api/chats/timed-effect/get', { ...owner, uid: 1, effect: 'sticky' }, tab);
    assert.deepEqual([before.status, before.data], [200, { active: false, remaining: 0 }]);

    const set = await postJson('/api/chats/timed-effect/set', { ...owner, uid: 1, effect: 'sticky', active: true }, tab);
    assert.equal(set.status, 200);
    assert.deepEqual(set.data, { ok: true, timedWorldInfo: (await metadataNow()).timedWorldInfo });
    const hash = timedEffectHash('Timed Lore', entries[1]);
    assert.deepEqual((await metadataNow()).timedWorldInfo, { sticky: { 'Timed Lore.1': { hash, start: 2, end: 5, protected: false } } }, 'the system message is not counted');

    const now = await postJson('/api/chats/timed-effect/get', { ...owner, uid: 1, effect: 'sticky' }, tab);
    assert.deepEqual(now.data, { active: true, remaining: 3 });

    const cleared = await postJson('/api/chats/timed-effect/set', { ...owner, uid: 1, effect: 'sticky', active: false }, tab);
    assert.equal(cleared.status, 200);
    assert.deepEqual((await metadataNow()).timedWorldInfo, { sticky: {} });
});

test('refuses an effect the entry doesn\'t have, and entries or books there aren\'t', async () => {
    const none = await postJson('/api/chats/timed-effect/set', { ...owner, uid: 1, effect: 'cooldown', active: true }, tab);
    assert.deepEqual([none.status, none.data], [409, { ok: false, reason: 'the entry has no cooldown' }]);
    assert.equal((await postJson('/api/chats/timed-effect/set', { ...owner, uid: 2, effect: 'sticky', active: true }, tab)).status, 409);
    assert.equal((await postJson('/api/chats/timed-effect/get', { ...owner, uid: 9, effect: 'sticky' }, tab)).status, 404);
    assert.equal((await postJson('/api/chats/timed-effect/get', { ...owner, book: 'Nowhere', uid: 1, effect: 'sticky' }, tab)).status, 404);
    assert.equal((await postJson('/api/chats/timed-effect/get', { ...owner, uid: 1, effect: 'delay' }, tab)).status, 400);
    assert.equal((await postJson('/api/chats/timed-effect/set', { ...owner, uid: 1, effect: 'sticky' }, tab)).status, 400);
});

afterAll(() => user.close());
