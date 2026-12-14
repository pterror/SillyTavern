import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, test } from 'bun:test';

import express from 'express';

import { write as writeCard } from '../character-card-parser.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const { router: chatsRouter } = await import('./chats.js');
const { newSessionKey } = await import('../chat-engine.js');
const { SESSION_HEADER } = await import('../request-session.js');
const { convertedUser, writeLibraryCard, sessionPath, treeOf, namedChat } = await import('../../tests/converted-user.fixture.js');

const user = await convertedUser('st-chats-bookmark-test-');
const { directories } = user;
globalThis.DATA_ROOT = user.dataRoot;

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
    req.user = { directories, profile: { handle: 'u' } };
    next();
});
app.use('/api/chats', chatsRouter);

// The session of the page's tab the requests stand in for.
const TAB = crypto.randomUUID();

/** @returns {Promise<{status: number, data: any}>} */
async function postJson(urlPath, body, headers = {}) {
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    try {
        const res = await fetch(`http://127.0.0.1:${server.address().port}${urlPath}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-ST-Session': TAB, ...headers },
            body: JSON.stringify(body),
        });
        return { status: res.status, data: await res.json().catch(() => ({})) };
    } finally {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
    }
}

const baseImage = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'img', 'ai4.png'));

async function writeCharacter(avatar, name) {
    const card = {
        spec: 'chara_card_v2', spec_version: '2.0', name, description: '', personality: '', scenario: '', first_mes: 'Hi.', mes_example: '', avatar,
        data: { name, description: '', personality: '', scenario: '', first_mes: 'Hi.', mes_example: '', system_prompt: '', post_history_instructions: '', character_version: '', creator_notes: '', alternate_greetings: [], extensions: {} },
    };
    const cardJson = JSON.stringify(card);
    await writeLibraryCard(user, avatar, cardJson, writeCard(baseImage, cardJson));
}

/**
 * @param {{ avatar?: string, group?: string }} owner
 * @param {string} name
 */
async function bookmarkNamed(owner, name) {
    const tree = await treeOf(user.store, owner);
    /** @type {string | undefined} */
    let after;
    for (;;) {
        const page = await user.store.chats.bookmarks({ tree, after, limit: 500 });
        const found = page.rows.find(b => b.name === name);
        if (found) return { ...found, metadata: (await user.store.chats.load({ tree, at: found.at }))?.metadata ?? {} };
        if (!page.more) return undefined;
        after = page.rows[page.rows.length - 1].id;
    }
}

async function bookmarkAt(owner, nodeId, name) {
    const found = await bookmarkNamed(owner, name);
    return found?.at === nodeId ? found : undefined;
}

async function chatWith(avatar, name) {
    const tab = newSessionKey();
    await namedChat(user.store, { avatar }, name, [
        { name: 'Dee', is_user: false, mes: 'One.', send_date: 'x', extra: {} },
        { name: 'User', is_user: true, mes: 'Two.', send_date: 'x', extra: {} },
        { name: 'Dee', is_user: false, mes: 'Three.', send_date: 'x', extra: {} },
    ], { session: tab, metadata: { note_prompt: 'Keep it short.' } });
    return Object.assign(await sessionPath(user.store, { avatar }, tab), { tab });
}

test('creates a bookmark naming the message with the chat\'s metadata', async () => {
    const avatar = 'dee.png';
    await writeCharacter(avatar, 'Dee');
    const messages = await chatWith(avatar, 'Main');
    const { status, data } = await postJson('/api/chats/bookmark', {
        avatar_url: avatar, node_id: messages[2].node_id, label: 'Before the storm',
    });
    assert.equal(status, 200);
    assert.equal(data.label, 'Before the storm');
    const bookmark = await bookmarkAt({ avatar }, messages[2].node_id, 'Before the storm');
    assert.ok(bookmark, 'the bookmark is at the message');
    assert.equal(bookmark.metadata.note_prompt, 'Keep it short.');
});

test('opens a branch under a free name in the same response', async () => {
    const avatar = 'eve.png';
    await writeCharacter(avatar, 'Eve');
    const messages = await chatWith(avatar, 'Story');
    const first = await postJson('/api/chats/bookmark', {
        avatar_url: avatar, node_id: messages[1].node_id, label: 'Story', unique: true, open: true,
    }, { [SESSION_HEADER]: messages.tab });
    assert.equal(first.status, 200);
    assert.equal(first.data.label, 'Story (2)');
    assert.ok(await bookmarkAt({ avatar }, messages[1].node_id, first.data.label));
    assert.deepEqual(first.data.opened.messages.map(m => m.mes), ['One.', 'Two.', 'Three.'], 'the tab went to the message, and shows the line under it');

    const forked = await postJson('/api/chats/bookmark', {
        avatar_url: avatar, node_id: messages[2].node_id, label: 'Story', unique: true, also_node_id: messages[0].node_id,
    }, { [SESSION_HEADER]: messages.tab });
    assert.equal(forked.data.label, 'Story (3)');
    assert.equal((await bookmarkAt({ avatar }, messages[2].node_id, forked.data.label))?.name, 'Story (3)');
});

test('names an unlabelled branch after the character, never an id', async () => {
    const avatar = 'eli.png';
    await writeCharacter(avatar, 'Eli');
    const messages = await chatWith(avatar, 'Saga');
    const headers = { [SESSION_HEADER]: messages.tab };
    const first = await postJson('/api/chats/bookmark', { avatar_url: avatar, node_id: messages[1].node_id, open: true }, headers);
    assert.equal(first.status, 200);
    assert.equal(first.data.label, 'Eli - Branch #1');
    const second = await postJson('/api/chats/bookmark', { avatar_url: avatar, node_id: messages[2].node_id }, headers);
    assert.equal(second.data.label, 'Eli - Branch #2');
});

test('keeps a message\'s own metadata', async () => {
    const avatar = 'fay.png';
    await writeCharacter(avatar, 'Fay');
    const messages = await chatWith(avatar, 'Main');
    await postJson('/api/chats/bookmark', { avatar_url: avatar, node_id: messages[2].node_id, label: 'Mine' });
    await user.store.chats.goTo({ tree: await treeOf(user.store, { avatar }), node_id: messages[2].node_id, actor: { user: 'u', session: messages.tab } });
    await postJson('/api/chats/metadata', { avatar_url: avatar, set: { note_prompt: 'Its own.' } }, { [SESSION_HEADER]: messages.tab });
    await postJson('/api/chats/bookmark', { avatar_url: avatar, node_id: messages[2].node_id, label: 'Renamed' });
    assert.equal((await bookmarkAt({ avatar }, messages[2].node_id, 'Renamed'))?.metadata.note_prompt, 'Its own.');
});

test('names a row by its bookmark, or bookmarks its message', async () => {
    const avatar = 'hal.png';
    await writeCharacter(avatar, 'Hal');
    const messages = await chatWith(avatar, 'Main');
    const one = (await postJson('/api/chats/bookmark', { avatar_url: avatar, node_id: messages[1].node_id, label: 'Twice' })).data;
    const two = await postJson('/api/chats/bookmark', { avatar_url: avatar, node_id: messages[2].node_id, label: 'Twice' });
    assert.deepEqual([two.status, two.data], [409, { ok: false, reason: 'name taken' }]);
    assert.equal(one.label, 'Twice');

    assert.equal((await postJson('/api/chats/rename', { avatar_url: avatar, bookmark: one.bookmark, name: 'Main' })).status, 409, 'the tree has a bookmark named so');
    const renamed = await postJson('/api/chats/rename', { avatar_url: avatar, bookmark: one.bookmark, name: 'Once' });
    assert.deepEqual(renamed.data, { ok: true, label: 'Once' });
    assert.ok(await bookmarkAt({ avatar }, messages[1].node_id, 'Once'));
    const again = await postJson('/api/chats/rename', { avatar_url: avatar, node_id: messages[1].node_id, name: 'Still once' });
    assert.deepEqual(again.data, { ok: true, label: 'Still once' }, 'a message with a bookmark keeps it');
    const tree = await treeOf(user.store, { avatar });
    const before = (await user.store.chats.bookmarks({ tree, limit: 500 })).rows.length;
    const named = await postJson('/api/chats/rename', { avatar_url: avatar, node_id: messages[0].node_id, name: 'First' });
    assert.equal(named.data.ok, true);
    assert.equal((await user.store.chats.bookmarks({ tree, limit: 500 })).rows.length, before + 1, 'naming a message with none bookmarks it');
});

test('stores and bookmarks an unstored greeting in one request', async () => {
    const avatar = 'gus.png';
    await writeCharacter(avatar, 'Gus');
    const { status, data } = await postJson('/api/chats/bookmark', {
        avatar_url: avatar, label: 'Start', first_message: { refs: ['o'], messages: [{ name: 'Gus', is_user: false, mes: 'Hi.', extra: {} }] },
    });
    assert.equal(status, 200);
    assert.equal(data.stored[0].ref, 'o');
    assert.equal((await bookmarkAt({ avatar }, data.node_id, 'Start'))?.name, 'Start');
});

afterAll(async () => {
    await user.close();
});
