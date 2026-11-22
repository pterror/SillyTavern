import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';

import express from 'express';

import { write as writeCard } from '../character-card-parser.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const { router: chatsRouter } = await import('./chats.js');
const { newSessionKey, MODE, chatNameAt, sessionTime } = await import('../chat-engine.js');
const { SESSION_HEADER } = await import('../request-session.js');
const { convertedUser, writeLibraryCard, treeOf, seedMessages, chatNamed } = await import('../../tests/converted-user.fixture.js');

const user = await convertedUser('st-chats-compat-id-test-');
const { directories } = user;
globalThis.DATA_ROOT = user.dataRoot;

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
    req.user = { directories, profile: { handle: 'u' } };
    next();
});
app.use('/api/chats', chatsRouter);

/** @returns {Promise<{status: number, data: any}>} */
async function postJson(urlPath, body, tab) {
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    try {
        const res = await fetch(`http://127.0.0.1:${server.address().port}${urlPath}`, {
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

const baseImage = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'img', 'ai4.png'));

async function writeCharacter(avatar, name) {
    const card = {
        spec: 'chara_card_v2', spec_version: '2.0', name, description: '', personality: '', scenario: '', first_mes: 'Hi.', mes_example: '', avatar,
        data: { name, description: '', personality: '', scenario: '', first_mes: 'Hi.', mes_example: '', system_prompt: '', post_history_instructions: '', character_version: '', creator_notes: '', alternate_greetings: [], extensions: {} },
    };
    const cardJson = JSON.stringify(card);
    await writeLibraryCard(user, avatar, cardJson, writeCard(baseImage, cardJson));
}

const message = (/** @type {boolean} */ isUser, /** @type {string} */ mes) => ({ name: isUser ? 'You' : 'Char', is_user: isUser, mes, send_date: 'x', extra: {} });

const conversationOf = (/** @type {string} */ name, /** @type {string} */ tab) => chatNameAt({ group: false, name }, /** @type {number} */ (sessionTime(tab)));

const openedId = async (/** @type {string} */ avatar, /** @type {string} */ tab) => (await postJson('/api/chats/open', { avatar_url: avatar }, tab)).data.chat;

const messagesOf = async (/** @type {string} */ avatar, /** @type {string} */ name, /** @type {string} */ tab) => (await chatNamed(user.store, { avatar }, name, tab))?.map(m => m.mes);

test('gives two characters in one tab separate ids', async () => {
    await writeCharacter('ann.png', 'Ann');
    await writeCharacter('ben.png', 'Ben');
    const tab = newSessionKey();

    const ann = await openedId('ann.png', tab);
    assert.equal(ann, conversationOf('Ann', tab));
    await seedMessages(user.store, { avatar: 'ann.png' }, null, [message(false, 'Hi.'), message(true, 'Hello Ann.')], { session: tab });
    /** @type {Map<string, string>} */
    const perChat = new Map([[ann, 'Ann\'s memories']]);

    const ben = await openedId('ben.png', tab);
    assert.equal(ben, conversationOf('Ben', tab));
    assert.notEqual(ben, ann, 'the same tab names each character\'s conversation apart');
    assert.equal(perChat.get(ben), undefined, 'Ben sees none of Ann\'s data');
    perChat.set(ben, 'Ben\'s memories');

    const annAgain = await openedId('ann.png', tab);
    assert.equal(annAgain, ann);
    assert.equal(perChat.get(annAgain), 'Ann\'s memories');
    assert.equal(perChat.get(await openedId('ben.png', tab)), 'Ben\'s memories');
    assert.deepEqual(await messagesOf('ann.png', ann, tab), ['Hi.', 'Hello Ann.']);
    assert.deepEqual(await messagesOf('ben.png', ben, tab), []);

    const other = newSessionKey();
    assert.notEqual(await openedId('ann.png', other), ann);
});

test('keeps the id through appends and bookmarks at the pointer', async () => {
    await writeCharacter('cal.png', 'Cal');
    const tab = newSessionKey();
    const id = await openedId('cal.png', tab);
    const last = (await seedMessages(user.store, { avatar: 'cal.png' }, null, [message(false, 'Hi.'), message(true, 'One.')], { session: tab })).at(-1);
    assert.equal(await openedId('cal.png', tab), id);

    const made = await postJson('/api/chats/bookmark', { avatar_url: 'cal.png', node_id: last, label: 'Here' }, tab);
    assert.equal(made.status, 200);
    assert.equal(await openedId('cal.png', tab), id);

    await seedMessages(user.store, { avatar: 'cal.png' }, last, [message(false, 'Two.')], { session: tab });
    assert.equal(await openedId('cal.png', tab), id);

    const opened = await postJson('/api/chats/open', { avatar_url: 'cal.png', chat: made.data.id, make_current: true }, tab);
    assert.equal(opened.data.chat, 'Here');
    const fresh = await postJson('/api/chats/new', { avatar_url: 'cal.png', chat: '' }, tab);
    assert.match(fresh.data.chat, /^Cal - \d{4}-/);
    assert.notEqual(fresh.data.chat, id);
    assert.equal(await openedId('cal.png', tab), fresh.data.chat);
});

test('keeps the id and draft after a reply on a pinned bookmark', async () => {
    await writeCharacter('dot.png', 'Dot');
    const tab = newSessionKey();
    const own = await openedId('dot.png', tab);
    assert.match(own, /^Dot - /);
    const pinnedAt = (await seedMessages(user.store, { avatar: 'dot.png' }, null, [message(false, 'Hi.'), message(true, 'One.')], { session: tab })).at(-1);
    const made = await postJson('/api/chats/bookmark', { avatar_url: 'dot.png', node_id: pinnedAt, label: 'Pinned', open: true }, tab);
    const id = made.data.opened.chat;
    assert.equal(id, made.data.id);
    const tree = await treeOf(user.store, { avatar: 'dot.png' });
    const [pinned] = (await user.store.chats.bookmarks({ tree, limit: 500 })).rows.filter(r => r.name === id);
    assert.ok((await user.store.chats.changeBookmark({ tree, bookmark: pinned.id, change: { mode: MODE.pinned } })).ok);

    const replied = await postJson('/api/chats/message/append', { avatar_url: 'dot.png', after_node_id: pinnedAt, messages: [message(false, 'Two.')] }, tab);
    assert.equal(replied.status, 200);
    assert.equal(await openedId('dot.png', tab), id);
    assert.deepEqual(await messagesOf('dot.png', id, tab), ['Hi.', 'One.', 'Two.']);
    assert.deepEqual(await messagesOf('dot.png', id, newSessionKey()), ['Hi.', 'One.']);
});

test('moves the tab to another tab\'s conversation without taking it over', async () => {
    await writeCharacter('eva.png', 'Eva');
    const first = newSessionKey();
    const second = newSessionKey();
    const firstId = await openedId('eva.png', first);
    await seedMessages(user.store, { avatar: 'eva.png' }, null, [message(false, 'Hi.'), message(true, 'From the first tab.')], { session: first });
    assert.deepEqual(await messagesOf('eva.png', first, second), ['Hi.', 'From the first tab.']);

    const opened = await postJson('/api/chats/open', { avatar_url: 'eva.png', chat: firstId, make_current: true }, second);
    assert.deepEqual(opened.data.messages.map(m => m.mes), ['Hi.', 'From the first tab.']);
    assert.match(opened.data.chat, /^Eva - \d{4}-/);
    assert.notEqual(opened.data.chat, firstId);
    const tree = await treeOf(user.store, { avatar: 'eva.png' });
    assert.equal(await messagesOf('eva.png', `s${first}.${tree}`, second), undefined);
});

after(async () => {
    await user.close();
    setImmediate(() => process.exit(0));
});
