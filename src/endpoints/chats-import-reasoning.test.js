import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, test } from 'bun:test';

import archiver from 'archiver';
import express from 'express';

import { write as writeCard } from '../character-card-parser.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const { router: chatsRouter } = await import('./chats.js');
const { router: charactersRouter } = await import('./characters.js');
const { writeAllSettings } = await import('../settings-store.js');
const { importUpstreamData } = await import('../upstream-import.js');
const { reasoningOf } = await import('../../public/scripts/reasoning-block.js');
const { convertedUser, emptyUser, writeLibraryCard, treeOf } = await import('../../tests/converted-user.fixture.js');

const user = await convertedUser('st-chats-import-reasoning-test-');
const { directories } = user;
globalThis.DATA_ROOT = user.dataRoot;
directories.uploads = path.join(user.root, 'uploads');
fs.mkdirSync(directories.uploads, { recursive: true });
afterAll(() => user.close());

const REASONING_SETTINGS = { power_user: { reasoning: { auto_parse: true, prefix: '<think>', suffix: '</think>' } } };
writeAllSettings(directories, REASONING_SETTINGS);

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
    req.user = /** @type {any} */ ({ directories, profile: { handle: 'u' } });
    const upload = req.get('X-Test-Upload');
    if (upload) req.file = /** @type {any} */ ({ destination: directories.uploads, filename: upload, originalname: upload });
    next();
});
app.use('/api/chats', chatsRouter);
app.use('/api/characters', charactersRouter);

/**
 * @param {string} urlPath
 * @param {object} body
 * @param {Buffer|string} file
 * @returns {Promise<any>}
 */
// The session of the page's tab the requests stand in for.
const TAB = crypto.randomUUID();

async function postUpload(urlPath, body, file) {
    const name = `upload-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    fs.writeFileSync(path.join(directories.uploads, name), file);
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    try {
        const res = await fetch(`http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}${urlPath}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-ST-Session': TAB, 'X-Test-Upload': name },
            body: JSON.stringify(body),
        });
        const text = await res.text();
        try { return JSON.parse(text); } catch { return text; }
    } finally {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
    }
}

const baseImage = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'img', 'ai4.png'));

/**
 * @param {{directories: any, store: any}} owner
 * @param {string} avatar
 * @param {string} name
 */
async function writeCharacter(owner, avatar, name) {
    const card = {
        spec: 'chara_card_v2', spec_version: '2.0', name, description: '', personality: '', scenario: '', first_mes: 'Hi.', mes_example: '', avatar,
        data: { name, description: '', personality: '', scenario: '', first_mes: 'Hi.', mes_example: '', system_prompt: '', post_history_instructions: '', character_version: '', creator_notes: '', alternate_greetings: [], extensions: {} },
    };
    const cardJson = JSON.stringify(card);
    await writeLibraryCard(owner, avatar, cardJson, writeCard(baseImage, cardJson));
}

/**
 * @param {any} store
 * @param {{ avatar?: string, group?: string }} owner
 * @returns {Promise<Record<string, any>[][]>}
 */
async function chatsOf(store, owner) {
    const tree = await treeOf(store, owner);
    const [page, marks] = [await store.chats.chatList({ tree, limit: 500 }), await store.chats.bookmarks({ tree, limit: 500 })];
    const ends = [...page.rows.map((/** @type {any} */ r) => r.at), ...marks.rows.map((/** @type {any} */ b) => b.at)];
    return Promise.all([...new Set(ends)].map(async at => (await store.chats.load({ tree, at }))?.messages ?? []));
}

/**
 * @param {Record<string, any>} message
 */
function split(message) {
    return { mes: message.mes, reasoning: reasoningOf(message.extra), type: message.extra?.reasoning_type };
}

const jsonl = (/** @type {object[]} */ lines) => lines.map(l => JSON.stringify(l)).join('\n');

test('an imported chat is stored with its replies\' and swipes\' reasoning split off', async () => {
    await writeCharacter(user, 'nia.png', 'Nia');
    const data = await postUpload('/api/chats/import', { avatar_url: 'nia.png', file_type: 'jsonl', character_name: 'Nia', user_name: 'User' }, jsonl([
        { user_name: 'User', character_name: 'Nia', chat_metadata: {} },
        { name: 'User', is_user: true, mes: '<think>left as typed</think>How far is it?', send_date: 1, extra: {} },
        { name: 'Nia', is_user: false, mes: '<think>b</think>Two days.', send_date: 2, extra: {}, swipe_id: 1, swipes: ['<think>a</think>One day.', '<think>b</think>Two days.'], swipe_info: [{ send_date: 2, extra: {} }, { send_date: 2, extra: {} }] },
    ]));
    assert.equal(data.res, true);
    const [chat] = await chatsOf(user.store, { avatar: 'nia.png' });
    assert.deepEqual(split(chat[0]), { mes: '<think>left as typed</think>How far is it?', reasoning: null, type: undefined }, 'a user\'s message is not a reply');
    assert.deepEqual(split(chat[1]), { mes: 'Two days.', reasoning: 'b', type: 'parsed' });
    const swipes = await user.store.chats.swipes({ node_id: chat[1].node_id });
    assert.deepEqual(swipes.swipes.map(split).sort((x, y) => x.mes.localeCompare(y.mes)), [
        { mes: 'One day.', reasoning: 'a', type: 'parsed' },
        { mes: 'Two days.', reasoning: 'b', type: 'parsed' },
    ]);
});

test('a chat converted from another format is stored with its reasoning split off', async () => {
    await writeCharacter(user, 'ola.png', 'Ola');
    const data = await postUpload('/api/chats/import', { avatar_url: 'ola.png', file_type: 'json', character_name: 'Ola', user_name: 'User' }, JSON.stringify({
        data_visible: [['How far is it?', '<think>Weighing the road.</think>Two days.']],
    }));
    assert.equal(data.res, true);
    const [chat] = await chatsOf(user.store, { avatar: 'ola.png' });
    assert.deepEqual(split(chat[chat.length - 1]), { mes: 'Two days.', reasoning: 'Weighing the road.', type: 'parsed' });
});

test('an imported group chat is stored with its reasoning split off', async () => {
    await writeCharacter(user, 'kai.png', 'Kai');
    await user.store.lib.writeGroup({ id: 'party', name: 'Party', members: ['kai.png'] });
    const data = await postUpload('/api/chats/group/import', { group_id: 'party' }, jsonl([
        { chat_metadata: {} },
        { name: 'Kai', is_user: false, mes: '<think>Plan.</think>Hey all.', original_avatar: 'kai.png', send_date: 1, extra: {} },
    ]));
    assert.equal(typeof data.node_id, 'string');
    const [chat] = await chatsOf(user.store, { group: 'party' });
    assert.deepEqual(split(chat[0]), { mes: 'Hey all.', reasoning: 'Plan.', type: 'parsed' });
});

test('a BYAF character\'s chats are stored with their reasoning split off', async () => {
    const byaf = await new Promise((resolve, reject) => {
        const archive = archiver('zip');
        /** @type {Buffer[]} */
        const chunks = [];
        archive.on('data', chunk => chunks.push(chunk));
        archive.on('error', reject);
        archive.on('end', () => resolve(Buffer.concat(chunks)));
        archive.append(JSON.stringify({ characters: ['characters/character.json'], scenarios: ['scenarios/scenario.json'] }), { name: 'manifest.json' });
        archive.append(JSON.stringify({ name: 'Byaf Reasoner', persona: '', images: [{ path: 'images/icon.png', label: '' }] }), { name: 'characters/character.json' });
        archive.append(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'), { name: 'characters/images/icon.png' });
        archive.append(JSON.stringify({
            title: 'Road',
            messages: [
                { type: 'human', text: 'How far is it?', createdAt: '2024-01-01T00:00:00Z' },
                { type: 'ai', outputs: [{ text: '<think>Weighing the road.</think>Two days.', createdAt: '2024-01-01T00:00:01Z', activeTimestamp: '2024-01-01T00:00:01Z' }] },
            ],
        }), { name: 'scenarios/scenario.json' });
        archive.finalize();
    });
    const avatar = await postUpload('/api/characters/import', { file_type: 'byaf', user_name: 'User' }, /** @type {Buffer} */ (byaf));
    assert.equal(typeof avatar?.file_name, 'string', JSON.stringify(avatar));
    const [chat] = await chatsOf(user.store, { avatar: `${avatar.file_name}.png` });
    assert.deepEqual(split(chat[chat.length - 1]), { mes: 'Two days.', reasoning: 'Weighing the road.', type: 'parsed' });
});

test('with auto-parse off an imported chat is stored as it is', async () => {
    writeAllSettings(directories, { power_user: { reasoning: { auto_parse: false, prefix: '<think>', suffix: '</think>' } } });
    try {
        await writeCharacter(user, 'uma.png', 'Uma');
        const data = await postUpload('/api/chats/import', { avatar_url: 'uma.png', file_type: 'jsonl', character_name: 'Uma', user_name: 'User' }, jsonl([
            { user_name: 'User', character_name: 'Uma', chat_metadata: {} },
            { name: 'Uma', is_user: false, mes: '<think>Plan.</think>Hello.', send_date: 1, extra: {} },
        ]));
        assert.equal(data.res, true);
        const [chat] = await chatsOf(user.store, { avatar: 'uma.png' });
        assert.deepEqual(split(chat[0]), { mes: '<think>Plan.</think>Hello.', reasoning: null, type: undefined });
    } finally {
        writeAllSettings(directories, REASONING_SETTINGS);
    }
});

test('an upstream data import stores its chats with their reasoning split off', async () => {
    const upstream = await emptyUser('st-upstream-import-reasoning-test-');
    try {
        writeAllSettings(upstream.directories, REASONING_SETTINGS);
        await writeCharacter(upstream, 'nia.png', 'Nia');
        const file = path.join(upstream.directories.root, 'chats', 'nia', 'Nia - 2024-01-01@10h00m00s.jsonl');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, jsonl([
            { user_name: 'User', character_name: 'Nia', chat_metadata: {} },
            { name: 'Nia', is_user: false, mes: '<think>Plan.</think>Hello.', send_date: 'x', extra: {} },
        ]));
        const report = await importUpstreamData(upstream.store, upstream.directories);
        assert.equal(report.imported.chats, 1, JSON.stringify(report.notImported));
        const [chat] = await chatsOf(upstream.store, { avatar: 'nia.png' });
        assert.deepEqual(split(chat[0]), { mes: 'Hello.', reasoning: 'Plan.', type: 'parsed' });
    } finally {
        await upstream.close();
    }
});
