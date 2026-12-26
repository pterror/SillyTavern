/* global BigInt */
import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { testTmpdir } from './util/temp-run-root.js';

const HIGH_BMP = 'tag\uE000';
const ASTRAL = 'tag\u{10000}';
const JS_SORTED = [ASTRAL, HIGH_BMP];

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;
/** @type {import('node:http').Server} */
let server;
let baseUrl;
const originalCwd = process.cwd();

/** @type {import('../src/users.js').UserDirectoryList} */
let directories;

beforeAll(async () => {

    fixture = await import('./converted-user.fixture.js');
    const { router: charactersRouter } = await import('../src/endpoints/characters.js');

    process.chdir(path.resolve(originalCwd, '..'));

    const express = (await import('express')).default;
    const multer = (await import('multer')).default;
    const app = express();
    app.use(multer({ dest: fs.mkdtempSync(path.join(testTmpdir(), 'st-tag-ids-normalize-uploads-')) }).single('avatar'));
    app.use(express.json());
    app.use((req, res, next) => {
        req.user = { directories, profile: { handle: `test-user-${path.basename(directories.root)}` } };
        next();
    });
    app.use('/api/characters', charactersRouter);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
    process.chdir(originalCwd);
});

beforeEach(async () => {
    user = await fixture.emptyUser('st-tag-ids-normalize-test-');
    directories = user.directories;
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(() => user.close());

async function postJson(urlPath, body) {
    const response = await fetch(`${baseUrl}${urlPath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
    return response.json();
}

/** @param {string} name */
function card(name) {
    return JSON.stringify({ name, data: { name, tags: [], creator: '', character_version: '', creator_notes: '', extensions: { world: '' } } });
}

/** @param {bigint} id */
async function readListRow(id) {
    return (await user.store.lib.rows([id]))[0].item;
}

const writeBob = async () => (await user.store.lib.writeCard({ avatar: 'Bob.png' }, card('Bob'))).id;

/**
 * @param {bigint} id
 * @param {string[]} tagIds
 */
async function assignTags(id, tagIds) {
    for (const tagId of tagIds) expect((await user.store.lib.tags.assign(id, tagId)).result).toBe('ok');
}

describe('list row tag_ids', () => {
    test('sorts tags assigned in any order', async () => {
        const bob = await writeBob();
        await assignTags(bob, ['tb', 'ta', 'tc']);
        expect((await readListRow(bob)).tag_ids).toEqual(['ta', 'tb', 'tc']);
    });

    test('sorts the tags of a batch-imported character', async () => {
        user.store.lib.beginBatch();
        /** @type {bigint} */
        let bob;
        try {
            bob = await writeBob();
            await assignTags(bob, ['tb', 'ta']);
        } finally {
            user.store.lib.endBatch();
        }
        expect((await readListRow(bob)).tag_ids).toEqual(['ta', 'tb']);
    });

    test('stores ids in JS order where SQLite orders them differently', async () => {
        const bob = await writeBob();
        await assignTags(bob, [HIGH_BMP, ASTRAL]);
        expect((await readListRow(bob)).tag_ids).toEqual(JS_SORTED);
    });
});

describe('a whole character', () => {
    test('sorts tag_ids from /get', async () => {
        const created = await fetch(`${baseUrl}/api/characters/create`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ch_name: 'Zorkmid', file_name: 'Zorkmid', description: 'd' }),
        });
        const { character } = await created.json();
        await assignTags(BigInt(character), [HIGH_BMP, ASTRAL]);

        const got = await postJson('/api/characters/get', { character });
        expect(got.tag_ids).toEqual(JS_SORTED);
    });
});
