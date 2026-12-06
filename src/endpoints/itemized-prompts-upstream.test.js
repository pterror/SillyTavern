import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, test } from 'bun:test';

import express from 'express';

import { write as writeCard } from '../character-card-parser.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const { router } = await import('./itemized-prompts.js');
const { expectUpstreamImport, importUpstreamData } = await import('../upstream-import.js');
const { emptyUser, writeLibraryCard } = await import('../../tests/converted-user.fixture.js');

const user = await emptyUser('st-itemized-upstream-test-');
const { directories, store } = user;

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
    req.user = { directories, profile: { handle: 'u' } };
    next();
});
app.use('/api/itemized-prompts', router);
const server = app.listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
const base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    await user.close();
});

const CHAT = 'Nia - 2024-01-01@10h00m00s';

test('matches upstream itemized prompts once the account\'s upstream chats are imported', async () => {
    const card = JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', name: 'Nia', first_mes: 'Hi.', data: { name: 'Nia', first_mes: 'Hi.', extensions: {} } });
    await writeLibraryCard(user, 'nia.png', card, writeCard(fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'img', 'ai4.png')), card));
    const file = path.join(directories.chats, 'nia', `${CHAT}.jsonl`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, [{ chat_metadata: {} }, { name: 'Nia', is_user: false, mes: 'Hello.', extra: {} }].map(l => JSON.stringify(l)).join('\n'));
    /** @type {(done: Promise<unknown>) => void} */
    let importing = () => {};
    expectUpstreamImport(directories.root, new Promise(resolve => { importing = resolve; }));

    const answered = fetch(`${base}/api/itemized-prompts/import-upstream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state: { api: 'textgenerationwebui' }, chats: [{ chat_id: CHAT, entries: [{ mesId: 0, rawPrompt: 'p0' }] }] }),
    }).then(response => response.json());
    assert.equal(await Promise.race([answered, new Promise(resolve => setTimeout(() => resolve('waiting'), 200))]), 'waiting');

    importing(importUpstreamData(store, directories));
    const { results: [result] } = await answered;
    assert.deepEqual([result.status, result.stored], ['stored', 1]);
});
