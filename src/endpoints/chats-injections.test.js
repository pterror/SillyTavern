import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, test } from 'bun:test';

import express from 'express';

const { router: chatsRouter } = await import('./chats.js');
const { newSessionKey } = await import('../chat-engine.js');
const { SESSION_HEADER } = await import('../request-session.js');
const { write: writeCard } = await import('../character-card-parser.js');
const { chatInjections } = await import('../chat-injections.js');
const { convertedUser, writeLibraryCard, namedChat, treeOf } = await import('../../tests/converted-user.fixture.js');

const user = await convertedUser('st-chats-injections-test-');
const { directories } = user;
globalThis.DATA_ROOT = user.dataRoot;

const baseImage = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'img', 'ai4.png'));
const cardJson = JSON.stringify({ name: 'Ivy', spec: 'chara_card_v2', data: { name: 'Ivy' } });
await writeLibraryCard(user, 'ivy.png', cardJson, writeCard(baseImage, cardJson));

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
await namedChat(user.store, { avatar: 'ivy.png' }, 'Main', [
    { name: 'Ivy', is_user: false, mes: 'Hello.', send_date: 'x', extra: {} },
], {
    session: tab,
    metadata: { script_injects: { old: { value: 'Kept from before.', position: 1, depth: 2, scan: false, role: 0, filter: null } } },
});

async function metadataNow() {
    const tree = await treeOf(user.store, { avatar: 'ivy.png' });
    const p = await user.store.chats.pointer(tab);
    const loaded = p === null ? null : await user.store.chats.load({ tree, at: p.at, session: tab });
    assert.ok(loaded);
    return loaded.metadata;
}

test('sets, lists and removes a chat\'s injections in its metadata, beside the ones it had', async () => {
    const set = await postJson('/api/chats/injections/set', { avatar_url: 'ivy.png', id: 'mood', text: 'Ivy is cheerful.', position: 'chat', depth: 1, role: 'assistant', scan: true }, tab);
    assert.equal(set.status, 200);
    assert.deepEqual(set.data, { ok: true, script_injects: (await metadataNow()).script_injects }, 'it answers with what it stored');
    assert.deepEqual((await metadataNow()).script_injects, {
        old: { value: 'Kept from before.', position: 1, depth: 2, scan: false, role: 0, filter: null },
        mood: { value: 'Ivy is cheerful.', position: 1, depth: 1, scan: true, role: 2, filter: null },
    });
    assert.deepEqual(Object.keys(chatInjections(await metadataNow())), ['script_inject_old', 'script_inject_mood']);

    const defaults = await postJson('/api/chats/injections/set', { avatar_url: 'ivy.png', id: 'plain', text: 'Plain.' }, tab);
    assert.equal(defaults.status, 200);
    const listed = await postJson('/api/chats/injections/list', { avatar_url: 'ivy.png' }, tab);
    assert.deepEqual(listed.data.injections, {
        old: { text: 'Kept from before.', position: 'chat', depth: 2, role: 'system', scan: false, filter: null },
        mood: { text: 'Ivy is cheerful.', position: 'chat', depth: 1, role: 'assistant', scan: true, filter: null },
        plain: { text: 'Plain.', position: 'after', depth: 4, role: 'system', scan: false, filter: null },
    });

    const one = await postJson('/api/chats/injections/remove', { avatar_url: 'ivy.png', id: 'mood' }, tab);
    assert.deepEqual(one.data, { ok: true, removed: ['mood'], script_injects: (await metadataNow()).script_injects });
    assert.deepEqual(Object.keys(/** @type {object} */ ((await metadataNow()).script_injects)), ['old', 'plain']);
    const none = await postJson('/api/chats/injections/remove', { avatar_url: 'ivy.png', id: 'mood' }, tab);
    assert.deepEqual(none.data, { ok: true, removed: [] });
    const all = await postJson('/api/chats/injections/remove', { avatar_url: 'ivy.png', all: true }, tab);
    assert.deepEqual(all.data, { ok: true, removed: ['old', 'plain'], script_injects: {} });
    assert.deepEqual((await metadataNow()).script_injects, {});
});

test('refuses an injection it can\'t store', async () => {
    for (const body of [
        { text: 'No id.' },
        { id: 'x', text: '' },
        { id: 'x', text: 'Where?', position: 'middle' },
        { id: 'x', text: 'Who?', role: 'narrator' },
        { id: 'x', text: 'How deep?', depth: -1 },
    ]) {
        const { status } = await postJson('/api/chats/injections/set', { avatar_url: 'ivy.png', ...body }, tab);
        assert.equal(status, 400, JSON.stringify(body));
    }
    assert.equal((await postJson('/api/chats/injections/remove', { avatar_url: 'ivy.png' }, tab)).status, 400);
    assert.equal((await postJson('/api/chats/injections/list', { avatar_url: 'nobody.png' }, tab)).status, 404);
});

test('a stored injection with a filter goes into no prompt', () => {
    const injections = chatInjections({
        script_injects: {
            open: { value: 'Open.', position: 0, depth: 0, scan: false, role: 0 },
            gated: { value: 'Gated.', position: 0, depth: 0, scan: false, role: 0, filter: '{: /pass true :}' },
            depthless: { value: 'In chat with no depth.', position: 1, scan: false, role: 0 },
        },
    });
    assert.deepEqual(injections, { script_inject_open: { value: 'Open.', position: 0, depth: 0, scan: false, role: 0 } });
});

afterAll(() => user.close());
