/* global BigInt */
import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { testTmpdir } from './util/temp-run-root.js';

const originalCwd = process.cwd();

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;
/** @type {import('node:http').Server} */
let server;
let baseUrl;

/** @type {import('../src/users.js').UserDirectoryList} */
let directories;

beforeAll(async () => {

    fixture = await import('./converted-user.fixture.js');
    const { router } = await import('../src/endpoints/characters.js');

    process.chdir(path.resolve(originalCwd, '..'));

    const express = (await import('express')).default;
    const multer = (await import('multer')).default;
    const app = express();
    const uploadsDir = fs.mkdtempSync(path.join(testTmpdir(), 'st-chat-stats-from-row-uploads-'));
    app.use(multer({ dest: uploadsDir }).single('avatar'));
    app.use(express.json());
    app.use((req, res, next) => {
        req.user = user.user;
        next();
    });
    app.use('/api/characters', router);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
    process.chdir(originalCwd);
});

beforeEach(async () => {
    user = await fixture.emptyUser('st-chat-stats-from-row-test-');
    ({ directories } = user);
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(() => user.close());

async function postJson(urlPath, body) {
    return fetch(`${baseUrl}${urlPath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
}

describe('/api/characters chat stats', () => {
    test('/batch, /get and /import return chat_size and date_last_chat from chatStats(), not the chats folder', async () => {
        const { character, avatar } = await (await postJson('/api/characters/create', { ch_name: 'Zorkmid', description: 'd' })).json();
        await fixture.saveBranch(user.store, { avatar }, 'Zorkmid chat', [{}, { name: 'Zorkmid', is_user: false, mes: 'hello there', send_date: 5678, extra: {} }]);
        const stats = (await user.store.lib.chatStats([BigInt(character)])).get(BigInt(character));
        const expected = [stats?.chat_size, stats?.date_last_chat];
        expect(expected[0]).toBeGreaterThan(0);
        expect(expected[0]).not.toBe(4321);
        expect(expected[1]).toBeGreaterThan(0);
        fs.mkdirSync(path.join(directories.chats, 'Zorkmid'), { recursive: true });
        fs.writeFileSync(path.join(directories.chats, 'Zorkmid', 'chat.jsonl'), 'x'.repeat(4321));

        /** @type {[string, any][]} */
        const sent = [];

        sent.push(['/batch', (await (await postJson('/api/characters/batch', { ids: [character], full: true })).json())[0]]);
        sent.push(['/batch row', (await (await postJson('/api/characters/batch', { ids: [character] })).json())[0].item]);
        sent.push(['/get', await (await postJson('/api/characters/get', { character })).json()]);

        const formData = new FormData();
        formData.append('avatar', new Blob([JSON.stringify({ name: 'Zorkmid', description: 'reimported' })], { type: 'application/json' }), 'zorkmid.json');
        formData.append('file_type', 'json');
        formData.append('over', character);
        const imported = await (await fetch(`${baseUrl}/api/characters/import`, { method: 'POST', body: formData })).json();
        sent.push(['/import', imported.card]);

        expect(sent.map(([route, record]) => [route, record?.chat_size, record?.date_last_chat]))
            .toEqual(sent.map(([route]) => [route, expected[0], expected[1]]));
    }, 30000);
});
