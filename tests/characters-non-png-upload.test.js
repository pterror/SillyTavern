/* global BigInt */
import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach, jest } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { testTmpdir } from './util/temp-run-root.js';

/** @type {typeof import('../src/character-card-parser.js')} */
let cardParser;
/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('../src/character-avatars.js')} */
let avatars;
/** @type {typeof import('../src/endpoints/characters.js')} */
let characters;
/** @type {import('node:http').Server} */
let server;
let baseUrl;
/** @type {import('../src/users.js').UserDirectoryList} */
let directories;
let uploadsDir;
/** @type {{ character: string, avatar: string }} */
let alice;

const originalCwd = process.cwd();

beforeAll(async () => {
    await import('../src/fetch-patch.js');

    characters = await import('../src/endpoints/characters.js');
    cardParser = await import('../src/character-card-parser.js');
    avatars = await import('../src/character-avatars.js');

    process.chdir(path.resolve(originalCwd, '..'));

    const express = (await import('express')).default;
    const multer = (await import('multer')).default;
    const app = express();
    uploadsDir = fs.mkdtempSync(path.join(testTmpdir(), 'st-non-png-upload-test-uploads-'));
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
    user = await (await import('./converted-user.fixture.js')).emptyUser('st-non-png-upload-test-');
    ({ directories } = user);
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(async () => {
    jest.restoreAllMocks();
    await user.close();
});

async function storedAlice() {
    const image = fs.readFileSync(/** @type {string} */ (await avatars.avatarPathOf(user.store.lib, directories, alice.avatar)));
    const [card] = await user.store.lib.cards([BigInt(alice.character)]);
    return { image, card };
}

const post = (route, body) => fetch(`${baseUrl}/api/characters/${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
});

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);

const WEBP_1X1 = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64');

/**
 * @param {string} mime
 * @returns {Buffer}
 */
function sampleImage(mime) {
    return mime === 'image/webp' ? WEBP_1X1 : fs.readFileSync(path.resolve('default/content/backgrounds/_black.jpg'));
}

/**
 * @param {Buffer} bytes
 * @param {string} type
 * @param {string} name
 */
async function editWithUpload(bytes, type, name) {
    const formData = new FormData();
    formData.append('avatar', new Blob([bytes], { type }), name);
    formData.append('character', alice.character);
    return await fetch(`${baseUrl}/api/characters/edit-avatar`, { method: 'POST', body: formData });
}

function fastPathFailureLogged(warnSpy) {
    return warnSpy.mock.calls.some(args => String(args[0]).includes('writeCardToFile failed'));
}

describe('avatar uploads through /edit-avatar', () => {
    beforeEach(async () => {
        const res = await post('create', { ch_name: 'Alice', description: 'before' });
        if (res.status !== 200) throw new Error(`create failed: ${res.status}`);
        alice = await res.json();
    });

    for (const [label, mime, name] of [['jpg', 'image/jpeg', 'new.jpg'], ['webp', 'image/webp', 'new.webp']]) {
        test(`keeps a ${label} upload byte for byte`, async () => {
            const warnSpy = jest.spyOn(console, 'warn');
            const bytes = sampleImage(mime);
            expect(bytes.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(false);

            const res = await editWithUpload(bytes, mime, name);
            expect(res.status).toBe(200);

            const { image: written, card } = await storedAlice();
            expect(written.equals(bytes)).toBe(true);
            expect(card.data.description).toBe('before');
            expect(fastPathFailureLogged(warnSpy)).toBe(false);
        });
    }

    test('uses the fast path for a png upload', async () => {
        const warnSpy = jest.spyOn(console, 'warn');
        const bytes = fs.readFileSync(path.resolve('public/img/user-default.png'));

        const res = await editWithUpload(bytes, 'image/png', 'new.png');
        expect(res.status).toBe(200);

        const { image: written, card } = await storedAlice();
        expect(cardParser.computeAvatarIdentityHashFromImageBuffer(written)).toBe(cardParser.computeAvatarIdentityHashFromImageBuffer(bytes));
        expect(card.data.description).toBe('before');
        expect(fastPathFailureLogged(warnSpy)).toBe(false);
    });
});
