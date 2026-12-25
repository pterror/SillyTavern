/* global BigInt */
import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { testTmpdir } from './util/temp-run-root.js';

/** @type {typeof import('../src/character-card-parser.js')} */
let cardParser;
/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('../src/character-avatars.js')} */
let avatars;
/** @type {import('express').Router} */
let router;
/** @type {import('node:http').Server} */
let server;
let baseUrl;

/** @type {import('../src/users.js').UserDirectoryList} */
let directories;

const originalCwd = process.cwd();

beforeAll(async () => {

    ({ router } = await import('../src/endpoints/characters.js'));
    cardParser = await import('../src/character-card-parser.js');
    avatars = await import('../src/character-avatars.js');

    process.chdir(path.resolve(originalCwd, '..'));

    const express = (await import('express')).default;
    const multer = (await import('multer')).default;
    const app = express();
    app.use(multer({ dest: fs.mkdtempSync(path.join(testTmpdir(), 'st-residency-test-uploads-')) }).single('avatar'));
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
    user = await (await import('./converted-user.fixture.js')).emptyUser('st-residency-test-');
    ({ directories } = user);
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(() => user.close());

const post = (route, body) => fetch(`${baseUrl}/api/characters/${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
});

/**
 * @param {Record<string, string>} fields
 * @returns {Promise<{ character: string, avatar: string }>}
 */
async function createWithImage(fields) {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    form.set('avatar', new Blob([fs.readFileSync('public/img/ai4.png')], { type: 'image/png' }), 'avatar.png');
    return (await fetch(`${baseUrl}/api/characters/create`, { method: 'POST', body: form })).json();
}

const create = async (/** @type {Record<string, string>} */ fields) => (await post('create', fields)).json();

async function imageFile(avatar) {
    const file = avatars.avatarFile(directories, avatar);
    return fs.existsSync(file) ? file : null;
}

/** @returns {Promise<{ mtimeMs: number, size: number }>} */
async function fileStamp(avatar) {
    const s = fs.statSync(/** @type {string} */ (await imageFile(avatar)));
    return { mtimeMs: s.mtimeMs, size: s.size };
}

async function chunkOnDisk(avatar) {
    return JSON.parse(await cardParser.parse(/** @type {string} */ (await imageFile(avatar)), 'png'));
}

/** @param {string} character id */
async function cardJsonOf(character) {
    const [card] = await user.store.lib.cards([BigInt(character)]);
    return card === null || card === undefined ? null : JSON.stringify(card);
}

describe('/merge-attributes and /rename metadata-only edits', () => {
    test('stores a text-only /merge-attributes in the db and keeps the file unchanged', async () => {
        const { character: alice, avatar } = await createWithImage({ ch_name: 'Alice', description: 'original' });

        expect(JSON.parse(await cardJsonOf(alice)).data.description).toBe('original');
        const before = await fileStamp(avatar);

        expect((await post('merge-attributes', { character: alice, data: { description: 'EDITED' } })).status).toBe(200);

        expect(await fileStamp(avatar)).toEqual(before);

        await expect(chunkOnDisk(avatar)).rejects.toThrow('PNG metadata does not contain any');
        const parked = await cardJsonOf(alice);
        expect(parked).not.toBeNull();
        expect(JSON.parse(parked).data.description).toBe('EDITED');
    });

    test('/get returns the edited content, not the stale chunk', async () => {
        const { character: alice } = await create({ ch_name: 'Alice', description: 'original' });
        await post('merge-attributes', { character: alice, data: { description: 'EDITED' } });

        const got = await (await post('get', { character: alice })).json();
        expect(got.data.description).toBe('EDITED');

        const [listRow] = await user.store.lib.cards([BigInt(alice)]);
        expect(listRow.name).toBe('Alice');
    });

    test('replaces the stored copy on each edit', async () => {
        const { character: alice, avatar } = await createWithImage({ ch_name: 'Alice', description: 'v1' });
        const before = await fileStamp(avatar);

        await post('merge-attributes', { character: alice, data: { description: 'v2' } });
        await post('merge-attributes', { character: alice, data: { description: 'v3' } });

        expect(await fileStamp(avatar)).toEqual(before);
        const parked = JSON.parse(await cardJsonOf(alice));
        expect(parked.data.description).toBe('v3');
    });

    test('treats a rename as a metadata-only edit', async () => {
        const { character: alice, avatar } = await createWithImage({ ch_name: 'Alice', description: 'desc' });
        const before = await fileStamp(avatar);

        expect((await post('rename', { character: alice, new_name: 'Alicia' })).status).toBe(204);

        expect(await fileStamp(avatar)).toEqual(before);
        expect(JSON.parse(await cardJsonOf(alice)).name).toBe('Alicia');
        const [row] = await user.store.lib.cards([BigInt(alice)]);
        expect(row.name).toBe('Alicia');
    });
});

describe('POST /api/characters/export after /merge-attributes', () => {
    test('exports a PNG with the edited content', async () => {
        const { character: alice, avatar } = await createWithImage({ ch_name: 'Alice', description: 'original' });
        await post('merge-attributes', { character: alice, data: { description: 'EDITED' } });

        await expect(chunkOnDisk(avatar)).rejects.toThrow('PNG metadata does not contain any');

        const response = await post('export', { character: alice, format: 'png' });
        expect(response.status).toBe(200);
        const exported = Buffer.from(await response.arrayBuffer());

        const embedded = JSON.parse(cardParser.read(exported));
        expect(embedded.data.description).toBe('EDITED');
    });

    test('does not change the stored file', async () => {
        const { character: alice, avatar } = await createWithImage({ ch_name: 'Alice', description: 'original' });
        await post('merge-attributes', { character: alice, data: { description: 'EDITED' } });
        const before = await fileStamp(avatar);

        await post('export', { character: alice, format: 'png' });
        await post('export', { character: alice, format: 'png' });

        expect(await fileStamp(avatar)).toEqual(before);
        expect(await cardJsonOf(alice)).not.toBeNull();
    });

    test('exports JSON with the edited content', async () => {
        const { character: alice } = await create({ ch_name: 'Alice', description: 'original' });
        await post('merge-attributes', { character: alice, data: { description: 'EDITED' } });

        const response = await post('export', { character: alice, format: 'json' });
        expect(response.status).toBe(200);
        expect((await response.json()).data.description).toBe('EDITED');
    });
});

describe('POST /api/characters/duplicate after /merge-attributes', () => {
    test('copies the image and stores the edited content in the row', async () => {
        const { character: alice } = await createWithImage({ ch_name: 'Alice', description: 'original' });
        await post('merge-attributes', { character: alice, data: { description: 'EDITED' } });

        const response = await post('duplicate', { character: alice });
        expect(response.status).toBe(200);
        const { character } = await response.json();
        const [newAvatar] = await user.store.lib.avatars([BigInt(character)]);

        await expect(chunkOnDisk(newAvatar)).rejects.toThrow('PNG metadata does not contain any');
        expect(JSON.parse(await cardJsonOf(character)).data.description).toBe('EDITED');
    });
});

describe('POST /api/characters/batch without a PNG file', () => {
    test('returns the stored card from /batch without reading the PNG', async () => {
        const { character: alice, avatar } = await createWithImage({ ch_name: 'Alice', description: 'from-db' });
        fs.rmSync(/** @type {string} */ (await imageFile(avatar)), { force: true });

        const batch = await (await post('batch', { ids: [alice], full: true })).json();
        expect(batch).toHaveLength(1);
        expect(batch[0].data.description).toBe('from-db');
    });

});

describe('POST /api/characters/batch', () => {
    test('returns db content for edited and file content for untouched characters', async () => {
        const { character: alice } = await create({ ch_name: 'Alice', description: 'a' });
        const { character: bob } = await create({ ch_name: 'Bob', description: 'b' });
        await post('merge-attributes', { character: alice, data: { description: 'a2' } });

        const all = await (await post('batch', { ids: [alice, bob], full: true })).json();
        expect(all.map(c => [c.id, c.data.description])).toEqual([[alice, 'a2'], [bob, 'b']]);
    });

    test('rejects more than 200 whole characters', async () => {
        const ids = Array.from({ length: 201 }, (_, i) => String(i + 1));
        expect((await post('batch', { ids, full: true })).status).toBe(400);
    });
});
