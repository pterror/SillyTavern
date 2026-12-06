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
const { convertedUser, writeLibraryCard, namedChat, treeOf } = await import('../../tests/converted-user.fixture.js');

const user = await convertedUser('st-chats-send-as-test-');
const { directories } = user;
globalThis.DATA_ROOT = user.dataRoot;

const baseImage = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'img', 'ai4.png'));
for (const [avatar, name] of [['ivy.png', 'Ivy'], ['bram.png', 'Bram'], ['cyra.png', 'Cyra']]) {
    const cardJson = JSON.stringify({ name, spec: 'chara_card_v2', data: { name } });
    await writeLibraryCard(user, avatar, cardJson, writeCard(baseImage, cardJson));
}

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

/**
 * @param {{ avatar?: string, group?: string }} owner
 * @param {string} nodeId
 */
async function lineTo(owner, nodeId) {
    const tree = await treeOf(user.store, owner);
    const loaded = await user.store.chats.load({ tree, at: nodeId });
    assert.ok(loaded);
    return loaded.messages;
}

const ivy = { avatar: 'ivy.png' };
const tab = newSessionKey();
const [first] = await namedChat(user.store, ivy, 'Main', [
    { name: 'Ivy', is_user: false, mes: 'Hello.', send_date: 'x', extra: {} },
], { session: tab, metadata: { narrator_name: 'Storyteller' } });

/**
 * @param {string} route
 * @param {Record<string, unknown>} body
 * @returns {Promise<Record<string, any>>} the message stored, as the chat has it
 */
async function sent(route, body) {
    const { status, data } = await postJson(`/api/chats/message/${route}`, { avatar_url: 'ivy.png', after_node_id: first, ...body }, tab);
    assert.equal(status, 200, JSON.stringify(data));
    assert.equal(data.ok, true);
    assert.equal(data.node_ids.length, 1);
    assert.ok('authorship' in data && 'links' in data, 'it answers as the append route does');
    assert.deepEqual([data.shown.below, data.shown.messages.map((/** @type {any} */ m) => m.node_id)], [first, data.node_ids], 'with the line the tab shows below where it went');
    const message = (await lineTo(ivy, data.node_ids[0])).at(-1);
    assert.ok(message);
    return message;
}

test('sends as the chat\'s own character with its own avatar, and as another with theirs', async () => {
    const own = await sent('send-as', { name: 'ivy', text: '  Hi there.  ' });
    assert.deepEqual([own.name, own.mes, own.is_user, own.is_system, own.force_avatar, own.original_avatar], ['Ivy', 'Hi there.', false, false, undefined, undefined]);
    assert.equal(own.extra.api, 'manual');
    assert.equal(own.extra.model, undefined);
    assert.equal(own.extra.isSmallSys, false);

    const bob = await sent('send-as', { name: 'Bram', text: 'Hey.', compact: true });
    assert.deepEqual([bob.name, bob.original_avatar, bob.force_avatar, bob.extra.isSmallSys], ['Bram', 'bram.png', '/thumbnail?type=avatar&file=bram.png', true]);

    const masked = await sent('send-as', { name: 'Ivy', avatar: 'Cyra', text: 'Guess who.' });
    assert.deepEqual([masked.name, masked.original_avatar], ['Ivy', 'cyra.png']);

    const stranger = await sent('send-as', { name: 'Stranger', text: 'Who am I?' });
    assert.deepEqual([stranger.name, stranger.force_avatar, stranger.original_avatar], ['Stranger', 'img/ai4.png', 'img/ai4.png']);

    const bias = await sent('send-as', { name: 'Ivy', text: '{{bias "Be kind."}}' });
    assert.equal(bias.is_system, true, 'a text that is only a bias goes into no prompt');
});

test('sends a narrator message under the chat\'s narrator name, or the one given', async () => {
    const named = await sent('narrator', { text: 'Night falls.' });
    assert.deepEqual([named.name, named.force_avatar, named.extra.type, named.is_system], ['Storyteller', 'img/five.png', 'narrator', false]);
    const given = await sent('narrator', { text: 'Dawn.', name: 'Chorus' });
    assert.equal(given.name, 'Chorus');
});

test('sends a comment', async () => {
    const comment = await sent('comment', { text: 'Remember the key.', compact: true });
    assert.deepEqual([comment.name, comment.is_system, comment.force_avatar, comment.extra.type, comment.extra.isSmallSys], ['Note', true, 'img/quill.png', 'comment', true]);
});

test('puts a message between two as the graft route does', async () => {
    const chatTab = newSessionKey();
    const [one, two] = await namedChat(user.store, { avatar: 'bram.png' }, 'Graft', [
        { name: 'Bram', is_user: false, mes: 'One.', send_date: 'x', extra: {} },
        { name: 'User', is_user: true, mes: 'Two.', send_date: 'x', extra: {} },
    ], { session: chatTab });
    const { status, data } = await postJson('/api/chats/message/comment', { avatar_url: 'bram.png', after_node_id: one, before_node_id: two, text: 'Between.' }, chatTab);
    assert.equal(status, 200);
    assert.equal(data.ok, true);
    assert.ok(data.shown, 'it answers as the graft route does');
    assert.deepEqual((await lineTo({ avatar: 'bram.png' }, two)).map(m => m.mes), ['One.', 'Between.', 'Two.']);
});

test('sends as a member of a group chat with their avatar', async () => {
    const groupId = `g${Date.now()}`;
    await user.store.lib.writeGroup({ id: groupId, name: 'Crew', members: ['ivy.png', 'bram.png'] });
    const groupTab = newSessionKey();
    const [opening] = await namedChat(user.store, { group: groupId }, 'Crew chat', [
        { name: 'Ivy', is_user: false, mes: 'Ahoy.', send_date: 'x', extra: {}, original_avatar: 'ivy.png' },
    ], { session: groupTab });
    const { status, data } = await postJson('/api/chats/message/send-as', { group_id: groupId, after_node_id: opening, name: 'IVY', text: 'Aye.' }, groupTab);
    assert.equal(status, 200);
    const message = (await lineTo({ group: groupId }, data.node_ids[0])).at(-1);
    assert.deepEqual([message?.name, message?.original_avatar], ['Ivy', 'ivy.png']);
});

test('sends into a chat with no stored message: as its opening, or under the opening the page shows', async () => {
    const emptyTab = newSessionKey();
    const opened = await postJson('/api/chats/message/narrator', { avatar_url: 'cyra.png', text: 'Once upon a time.', send_key: 'k1' }, emptyTab);
    assert.equal(opened.status, 200, JSON.stringify(opened.data));
    assert.equal(opened.data.node_ids.length, 1);
    assert.deepEqual(opened.data.shown.messages.map((/** @type {any} */ m) => m.mes), ['Once upon a time.']);
    const again = await postJson('/api/chats/message/comment', { avatar_url: 'cyra.png', text: 'No place.' }, emptyTab);
    assert.equal(again.status, 400, 'a chat with messages needs a place');

    const greetedTab = newSessionKey();
    const under = await postJson('/api/chats/message/comment', {
        avatar_url: 'bram.png', text: 'Under the greeting.', send_key: 'k2',
        first_message: { refs: ['g'], messages: [{ name: 'Bram', is_user: false, mes: 'Welcome.', extra: {} }] },
    }, greetedTab);
    assert.equal(under.status, 200, JSON.stringify(under.data));
    assert.deepEqual((await lineTo({ avatar: 'bram.png' }, under.data.node_ids[0])).map(m => m.mes), ['Welcome.', 'Under the greeting.']);
    assert.deepEqual(under.data.stored.map((/** @type {any} */ s) => s.ref), ['g', 'k2']);
});

test('refuses a message it can\'t place or name', async () => {
    assert.equal((await postJson('/api/chats/message/comment', { avatar_url: 'ivy.png', text: 'Where?' }, tab)).status, 400);
    assert.equal((await postJson('/api/chats/message/comment', { avatar_url: 'ivy.png', before_node_id: first, text: 'Where?' }, tab)).status, 400);
    assert.equal((await postJson('/api/chats/message/send-as', { avatar_url: 'ivy.png', after_node_id: first, text: 'Who?' }, tab)).status, 400);
    assert.equal((await postJson('/api/chats/message/narrator', { avatar_url: 'ivy.png', after_node_id: first }, tab)).status, 400);
    const noAvatar = await postJson('/api/chats/message/send-as', { avatar_url: 'ivy.png', after_node_id: first, name: 'Ivy', avatar: 'Nobody', text: 'Hm.' }, tab);
    assert.deepEqual([noAvatar.status, noAvatar.data], [409, { ok: false, reason: 'unknown avatar character' }]);
    const unknown = await postJson('/api/chats/message/comment', { avatar_url: 'ivy.png', after_node_id: '01a1e3e2-0000-7000-8000-000000000000', text: 'Lost.' }, tab);
    assert.equal(unknown.status, 409);
});

afterAll(() => user.close());
