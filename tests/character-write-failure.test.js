import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach, jest } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { testTmpdir } from './util/temp-run-root.js';

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('../src/endpoints/characters.js')} */
let characters;
/** @type {import('node:http').Server} */
let server;
let baseUrl;
/** @type {import('../src/users.js').UserDirectoryList} */
let directories;
let uploadsDir;
/** @type {string} */
let alice;

const originalCwd = process.cwd();

beforeAll(async () => {
    await import('../src/fetch-patch.js');

    characters = await import('../src/endpoints/characters.js');

    process.chdir(path.resolve(originalCwd, '..'));

    const express = (await import('express')).default;
    const multer = (await import('multer')).default;
    const app = express();
    uploadsDir = fs.mkdtempSync(path.join(testTmpdir(), 'st-write-failure-test-uploads-'));
    app.use(multer({ dest: uploadsDir }).single('avatar'));
    app.use(express.json());
    app.use((req, res, next) => {
        req.user = user.user;
        next();
    });
    app.use('/api/characters', characters.router);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(uploadsDir, { recursive: true, force: true });
    process.chdir(originalCwd);
});

beforeEach(async () => {
    user = await (await import('./converted-user.fixture.js')).emptyUser('st-write-failure-test-');
    ({ directories } = user);
    globalThis.DATA_ROOT = user.dataRoot;
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await post('create', { ch_name: 'Alice', description: 'stored' });
    if (res.status !== 200) throw new Error(`create failed: ${res.status}`);
    alice = (await res.json()).character;
});

afterEach(async () => {
    jest.restoreAllMocks();
    await user.close();
});

const post = (route, body) => fetch(`${baseUrl}/api/characters/${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
});

let commit = null;
function breakCharacterWrites() {
    const store = user.store.lib.store;
    commit = store.commit;
    store.commit = async () => { throw new Error('injected write failure'); };
}

function repairCharacterWrites() {
    if (commit !== null) user.store.lib.store.commit = commit;
    commit = null;
}

function imageFiles() {
    const dir = directories.characters;
    return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
}

async function storedCard() {
    repairCharacterWrites();
    const res = await post('get', { character: alice });
    return await res.json();
}

describe('/api/characters with store.commit failing', () => {
    test('fails /merge-attributes', async () => {
        breakCharacterWrites();
        const res = await post('merge-attributes', { character: alice, description: 'edited', data: { description: 'edited' } });
        expect(res.ok).toBe(false);
        expect((await storedCard()).description).toBe('stored');
    });

    test('fails /rename', async () => {
        breakCharacterWrites();
        const res = await post('rename', { character: alice, new_name: 'Bob' });
        expect(res.ok).toBe(false);
        expect((await storedCard()).name).toBe('Alice');
    });

    test('fails /create without leaving an image', async () => {
        const before = imageFiles();
        breakCharacterWrites();
        const res = await post('create', { ch_name: 'Carol', description: 'new' });
        expect(res.ok).toBe(false);
        expect(imageFiles()).toEqual(before);
    });

    test('fails /duplicate without leaving a copy', async () => {
        const before = imageFiles();
        breakCharacterWrites();
        const res = await post('duplicate', { character: alice });
        expect(res.ok).toBe(false);
        expect(imageFiles()).toEqual(before);
    });
});
