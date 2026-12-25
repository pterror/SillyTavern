import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import express from 'express';

import { convertedUser, treeOf, writeLibraryCard } from '../../tests/converted-user.fixture.js';
import { write } from '../character-card-parser.js';
import { TYPE } from '../library-codes.js';
import { router } from './chats.js';

const user = await convertedUser('st-chats-import-test-');
const { directories, store } = user;
directories.uploads = path.join(user.root, 'uploads');
fs.mkdirSync(directories.uploads, { recursive: true });

const app = express();
app.use(express.json());
app.use((/** @type {any} */ request, _response, next) => {
    request.user = user.user;
    const upload = request.get('X-Test-Upload');
    if (upload) request.file = { destination: directories.uploads, filename: upload };
    next();
});
app.use('/api/chats', router);
const server = app.listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
afterAll(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await user.close();
});

const session = crypto.randomUUID();
/**
 * @param {string} text
 * @param {object} body
 */
async function importChat(text, body) {
    const upload = crypto.randomUUID();
    fs.writeFileSync(path.join(directories.uploads, upload), text);
    const response = await fetch(`http://127.0.0.1:${/** @type {any} */ (server.address()).port}/api/chats/import`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ST-Session': session, 'X-Test-Upload': upload }, body: JSON.stringify(body),
    });
    assert.equal(fs.existsSync(path.join(directories.uploads, upload)), false, 'the upload is removed');
    return { status: response.status, body: await response.json() };
}

const card = JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Nia', description: '', first_mes: 'Hi.', extensions: {} } });
await writeLibraryCard(user, 'nia.png', card, write(fs.readFileSync(path.join(import.meta.dirname, '../../public/img/ai4.png')), card));
const tree = await treeOf(store, { avatar: 'nia.png' });
const history = String(tree);
const jsonl = [
    { user_name: 'User', character_name: 'Nia', chat_metadata: {} },
    { name: 'Nia', is_user: false, mes: 'Imported hello.', send_date: 'x', extra: {} },
].map(line => JSON.stringify(line)).join('\n');

test('a chat file becomes a line of the history', async () => {
    const { status, body } = await importChat(jsonl, { history, file_type: 'jsonl' });
    assert.equal(status, 200);
    assert.deepEqual([body.ends.length, body.failed], [1, []]);
    const { rows } = await store.chats.ends({ of: { tree }, limit: 5 });
    assert.deepEqual(
        rows.map((row) => ({ history: String(row.tree), message: row.message?.node_id })),
        body.ends,
    );
    assert.equal(rows[0].message?.mes, 'Imported hello.');
    assert.deepEqual((await store.chats.bookmarks({ tree, limit: 5 })).rows, [], 'without a bookmark');
});

test('a chat file becomes a line with a character', async () => {
    const [id] = await store.lib.ids(TYPE.character, ['nia.png']);
    const { status, body } = await importChat(jsonl.replace('Imported hello.', 'With her.'), { character: String(id), file_type: 'jsonl' });
    assert.equal(status, 200);
    const [end] = body.ends;
    const loaded = await store.chats.load({ tree: BigInt(end.history), at: end.message });
    assert.deepEqual(loaded?.messages.map(({ mes, speaker }) => [mes, speaker]), [['With her.', String(id)]]);
    assert.equal((await importChat(jsonl, { character: '999999', file_type: 'jsonl' })).status, 404);
});

test('what isn\'t a chat file, or names no history, is refused', async () => {
    assert.equal((await importChat('not json', { history, file_type: 'jsonl' })).status, 400);
    assert.equal((await importChat(jsonl, { history, file_type: 'txt' })).status, 400);
    assert.equal((await importChat(jsonl, { history: '999999', file_type: 'jsonl' })).status, 404);
});
