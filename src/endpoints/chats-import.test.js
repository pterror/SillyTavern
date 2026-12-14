import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, test } from 'bun:test';

import express from 'express';

import { write as writeCard } from '../character-card-parser.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const { router: chatsRouter } = await import('./chats.js');
const { router: charactersRouter } = await import('./characters.js');
const { convertedUser, writeLibraryCard, treeOf } = await import('../../tests/converted-user.fixture.js');

const user = await convertedUser('st-chats-import-test-');
const { directories } = user;
globalThis.DATA_ROOT = user.dataRoot;
directories.uploads = path.join(user.root, 'uploads');
fs.mkdirSync(directories.uploads, { recursive: true });

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
    req.user = { directories, profile: { handle: 'u' } };
    next();
});
app.use((req, _res, next) => {
    const upload = req.get('X-Test-Upload');
    if (upload) req.file = /** @type {any} */ ({ destination: directories.uploads, filename: upload });
    next();
});
app.use('/api/chats', chatsRouter);
app.use('/api/characters', charactersRouter);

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
        const text = await res.text();
        let data;
        try { data = JSON.parse(text); } catch { data = text; }
        return { status: res.status, data };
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
 */
async function bookmarksOf(owner) {
    const tree = await treeOf(user.store, owner);
    const out = [];
    for (let after; ;) {
        const page = await user.store.chats.bookmarks({ tree, after, limit: 500 });
        for (const b of page.rows) out.push({ name: b.name, at: b.at });
        if (!page.more) return out;
        after = page.rows[page.rows.length - 1].id;
    }
}

/**
 * @param {{ avatar?: string, group?: string }} owner
 */
async function linesOf(owner) {
    const tree = await treeOf(user.store, owner);
    const rows = (await user.store.chats.chatList({ tree, limit: 500 })).rows;
    return Promise.all(rows.map(async r => ({ at: r.at, messages: (await user.store.chats.load({ tree, at: r.at }))?.messages ?? [] })));
}

function upload(text) {
    const name = `upload-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    fs.writeFileSync(path.join(directories.uploads, name), text);
    return { 'X-Test-Upload': name, name };
}

const jsonl = [
    JSON.stringify({ user_name: 'User', character_name: 'Nia', chat_metadata: {} }),
    JSON.stringify({ name: 'Nia', is_user: false, mes: 'Imported hello.', send_date: 'x', extra: {} }),
].join('\n');

test('stores an imported chat in the tree without a chat file', async () => {
    await writeCharacter('nia.png', 'Nia');
    const file = upload(jsonl);
    const { status, data } = await postJson('/api/chats/import', { avatar_url: 'nia.png', file_type: 'jsonl', character_name: 'Nia', user_name: 'User' }, { 'X-Test-Upload': file['X-Test-Upload'] });
    assert.equal(status, 200);
    assert.equal(data.res, true);
    const [end] = data.node_ids;
    assert.deepEqual((await linesOf({ avatar: 'nia.png' })).find(l => l.at === end)?.messages.map(m => m.mes), ['Imported hello.'], 'its line is listed');
    assert.deepEqual(await bookmarksOf({ avatar: 'nia.png' }), [], 'no bookmark is made');
    assert.equal(fs.existsSync(path.join(directories.chats, 'nia')), false, 'no chat folder or file');
    assert.equal(fs.existsSync(path.join(directories.uploads, file.name)), false, 'the upload is removed');
});

test('rejects a group chat import without a group', async () => {
    const before = fs.readdirSync(directories.groupChats);
    const file = upload(jsonl);
    const { data } = await postJson('/api/chats/group/import', {}, { 'X-Test-Upload': file['X-Test-Upload'] });
    assert.equal(data.error, true);
    assert.equal(fs.existsSync(path.join(directories.uploads, file.name)), false);
    assert.deepEqual(fs.readdirSync(directories.groupChats), before);
});

test('mints no chat name for a new character', async () => {
    const created = await postJson('/api/characters/create', { ch_name: 'Ola', first_mes: 'Hi.' });
    assert.equal(created.status, 200);
    const avatar = String(created.data);
    assert.match(avatar, /\.png$/);
    assert.deepEqual(await bookmarksOf({ avatar }), []);
});

afterAll(async () => {
    await user.close();
});
