import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';

import express from 'express';

import { write as writeCard } from '../character-card-parser.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const { router: chatsRouter } = await import('./chats.js');
const { router: charactersRouter } = await import('./characters.js');
const { router: groupsRouter } = await import('./groups.js');
const { newSessionKey } = await import('../chat-engine.js');
const { SESSION_HEADER } = await import('../request-session.js');
const { convertedUser, writeLibraryCard, sessionPath, treeOf } = await import('../../tests/converted-user.fixture.js');

const user = await convertedUser('st-chats-delete-new-test-');
const { directories } = user;
globalThis.DATA_ROOT = user.dataRoot;

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
    req.user = { directories, profile: { handle: 'u' } };
    next();
});
app.use('/api/chats', chatsRouter);
app.use('/api/characters', charactersRouter);
app.use('/api/groups', groupsRouter);

/** @returns {Promise<{status: number, data: any}>} */
async function postJson(urlPath, body, headers = {}) {
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    try {
        const res = await fetch(`http://127.0.0.1:${server.address().port}${urlPath}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-ST-Session': 'none', ...headers },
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
 * Two lines under one opening, the tab at the end of the second: g, then a1, a2 and b1, b2 under g.
 * @param {{ avatar?: string, group?: string }} owner
 */
async function twoLines(owner) {
    const tab = newSessionKey();
    const tree = await treeOf(user.store, owner);
    const actor = { user: 'u', session: tab };
    const say = (/** @type {string} */ mes) => ({ name: 'Ida', is_user: false, mes, send_date: 'x', extra: {} });
    const [g] = (await user.store.chats.appendMessages({ tree, treeSpeaker: null, after: null, contents: [say('g')], actor })).node_ids;
    const [a1, a2] = (await user.store.chats.appendMessages({ tree, treeSpeaker: null, after: g, contents: [say('a1'), say('a2')], actor })).node_ids;
    const [b1, b2] = (await user.store.chats.appendMessages({ tree, treeSpeaker: null, after: g, contents: [say('b1'), say('b2')], actor })).node_ids;
    return { tab, tree, g, a1, a2, b1, b2 };
}

async function listed(owner) {
    return (await user.store.chats.chatList({ tree: await treeOf(user.store, owner), limit: 500 })).rows.map(r => [r.kind, r.last_mes, r.name]);
}

test('deletes what only a line holds, from where it splits off', async () => {
    const avatar = 'ida.png';
    await writeCharacter(avatar, 'Ida');
    const l = await twoLines({ avatar });
    assert.deepEqual(await listed({ avatar }), [['at', 'b2', null], ['group', 'a2', null]]);
    const { status } = await postJson('/api/chats/delete', { avatar_url: avatar, node_id: l.a2 }, { [SESSION_HEADER]: l.tab });
    assert.equal(status, 200);
    assert.deepEqual(await listed({ avatar }), [['at', 'b2', null]]);
    assert.deepEqual((await sessionPath(user.store, { avatar }, l.tab)).map(m => m.mes), ['g', 'b1', 'b2'], 'the tab stays where it is');
    assert.deepEqual((await user.store.chats.children(l.tree, (await user.store.chats.messageIds([l.g]))[0])).length, 1);
});

test('opens the tab where it lands when the line it is on goes', async () => {
    const avatar = 'jo.png';
    await writeCharacter(avatar, 'Jo');
    const l = await twoLines({ avatar });
    const { status, data } = await postJson('/api/chats/delete', { avatar_url: avatar, node_id: l.b2, open: true }, { [SESSION_HEADER]: l.tab });
    assert.equal(status, 200);
    assert.deepEqual(data.opened.messages.map(m => m.mes), ['g']);
    assert.deepEqual(await listed({ avatar }), [['at', 'g', null], ['group', 'a2', null]]);
});

test('deletes a bookmark at a message no tip shows, and only it', async () => {
    const avatar = 'kai.png';
    await writeCharacter(avatar, 'Kai');
    const l = await twoLines({ avatar });
    const made = await user.store.chats.createBookmark({ tree: l.tree, node_id: l.b1, name: 'Midway', actor: { user: 'u', session: l.tab } });
    assert.ok(made.ok);
    assert.deepEqual(await listed({ avatar }), [['bookmark', 'b1', 'Midway'], ['at', 'b2', null], ['group', 'a2', null]]);
    const { status } = await postJson('/api/chats/delete', { avatar_url: avatar, kind: 'bookmark', bookmark: String(made.bookmark), node_id: l.b1 }, { [SESSION_HEADER]: l.tab });
    assert.equal(status, 200);
    assert.deepEqual(await listed({ avatar }), [['at', 'b2', null], ['group', 'a2', null]]);
});

test('starts over from the opening, deleting the line it leaves when asked', async () => {
    const avatar = 'lea.png';
    await writeCharacter(avatar, 'Lea');
    const l = await twoLines({ avatar });
    const kept = await postJson('/api/chats/new', { avatar_url: avatar }, { [SESSION_HEADER]: l.tab });
    assert.equal(kept.status, 200);
    assert.deepEqual(await sessionPath(user.store, { avatar }, l.tab), []);
    assert.deepEqual(kept.data.opened.messages, []);
    assert.deepEqual((await listed({ avatar })).map(r => r[1]).sort(), ['a2', 'b2'], 'the line it left is listed');
    await user.store.chats.goTo({ tree: l.tree, node_id: l.b2, actor: { user: 'u', session: l.tab } });
    const { status } = await postJson('/api/chats/new', { avatar_url: avatar, delete_line: l.b2 }, { [SESSION_HEADER]: l.tab });
    assert.equal(status, 200);
    assert.deepEqual((await listed({ avatar })).map(r => r[1]), ['a2']);
});

test('lists the other lines a folded row holds', async () => {
    const avatar = 'mia.png';
    await writeCharacter(avatar, 'Mia');
    const l = await twoLines({ avatar });
    const say = (/** @type {string} */ mes) => ({ name: 'Mia', is_user: false, mes, send_date: 'x', extra: {} });
    await user.store.chats.appendMessages({ tree: l.tree, treeSpeaker: null, after: l.g, contents: [say('c1'), say('c2')], actor: { user: 'u', session: l.tab } });
    const [, folded] = (await user.store.chats.chatList({ tree: l.tree, limit: 10 })).rows;
    assert.deepEqual([folded.kind, folded.last_mes, folded.others], ['group', 'b2', 1]);
    const { status, data } = await postJson('/api/chats/leaves', { avatar_url: avatar, group: folded.group, shown: folded.at }, { [SESSION_HEADER]: l.tab });
    assert.equal(status, 200);
    assert.deepEqual(data.results.map(r => [r.node_id, r.preview_message]), [[l.a2, 'a2']]);
    assert.equal(data.cursor, null);
});

test('starts a group chat over from its opening', async () => {
    const groupId = String(Date.now());
    await user.store.lib.writeGroup({ id: groupId, name: 'Crew', members: [] });
    const l = await twoLines({ group: groupId });
    const { status, data } = await postJson('/api/chats/new', { group_id: groupId }, { [SESSION_HEADER]: l.tab });
    assert.equal(status, 200);
    assert.deepEqual(data.opened.messages, []);
    const group = (await postJson('/api/groups/batch', { ids: [groupId] }, { [SESSION_HEADER]: l.tab })).data;
    assert.equal(group[0].chat_id, undefined);
});

after(async () => {
    await user.close();
    setImmediate(() => process.exit(0));
});
