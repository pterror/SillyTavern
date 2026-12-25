/* global BigInt */
import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach, jest } from 'bun:test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { charaFormatData } from '../src/character-card-normalize.js';
import { characterIn } from './converted-user.fixture.js';
import { testTmpdir } from './util/temp-run-root.js';

/** @type {typeof import('../src/character-card-parser.js')} */
let cardParser;
/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('../src/character-avatars.js')} */
let avatars;
let TYPE;
/** @type {typeof import('../src/endpoints/characters.js')} */
let characters;
/** @type {import('node:http').Server} */
let server;
let baseUrl;
/** @type {string} */
let defaultAvatarPath;

/** @type {import('../src/users.js').UserDirectoryList} */
let directories;

const originalCwd = process.cwd();

beforeAll(async () => {

    characters = await import('../src/endpoints/characters.js');
    cardParser = await import('../src/character-card-parser.js');
    avatars = await import('../src/character-avatars.js');
    ({ TYPE } = await import('../src/library-codes.js'));
    const { DEFAULT_AVATAR_PATH } = await import('../src/constants.js');

    process.chdir(path.resolve(originalCwd, '..'));
    defaultAvatarPath = path.resolve(DEFAULT_AVATAR_PATH);

    const express = (await import('express')).default;
    const multer = (await import('multer')).default;
    const app = express();
    const uploadsDir = fs.mkdtempSync(path.join(testTmpdir(), 'st-png-less-test-uploads-'));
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
    process.chdir(originalCwd);
});

beforeEach(async () => {
    user = await (await import('./converted-user.fixture.js')).emptyUser('st-png-less-test-');
    ({ directories } = user);
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(() => user.close());

const post = (route, body) => fetch(`${baseUrl}/api/characters/${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
});

async function imageFile(avatar) {
    const file = avatars.avatarFile(directories, avatar);
    return fs.existsSync(file) ? file : null;
}

async function hasImageFile(avatar) {
    const file = await imageFile(avatar);
    return file !== null && fs.existsSync(file);
}

/** @returns {Promise<string>} her id */
async function createPngLessAlice() {
    await user.store.lib.writeCard({ avatar: 'Alice.png' }, JSON.stringify(charaFormatData({ ch_name: 'Alice', description: 'original' })));
    expect(await hasImageFile('Alice.png')).toBe(false);
    return characterIn(user.store, 'Alice.png');
}

/** @returns {Promise<string>} the copy's avatar */
async function duplicated(character) {
    const res = await post('duplicate', { character });
    expect(res.status).toBe(200);
    const [row] = await user.store.lib.rows([BigInt((await res.json()).character)]);
    return row.item.avatar;
}

async function storedCard(avatar) {
    return (await user.store.lib.cards(await user.store.lib.ids(TYPE.character, [avatar])))[0];
}

describe('PNG-less character metadata edits', () => {
    test('keeps /rename DB-only', async () => {
        const character = await createPngLessAlice();
        const res = await post('rename', { character, new_name: 'Alicia' });
        expect(res.status).toBe(204);
        expect((await storedCard('Alice.png')).data.name).toBe('Alicia');
        expect(await hasImageFile('Alice.png')).toBe(false);
    });

    test('keeps a greeting op DB-only', async () => {
        const character = BigInt(await createPngLessAlice());
        const added = await characters.changeGreetings({ directories, store: user.store, character, change: { op: 'add', text: 'Hello there' } });
        expect(added.ok).toBe(true);
        expect((await storedCard('Alice.png')).data.first_mes).toBe('Hello there');
        expect(await hasImageFile('Alice.png')).toBe(false);
    });

    test('keeps /merge-attributes without an upload DB-only', async () => {
        const character = await createPngLessAlice();
        const res = await post('merge-attributes', { character, data: { description: 'MERGED' } });
        expect(res.status).toBe(200);
        expect((await storedCard('Alice.png')).data.description).toBe('MERGED');
        expect(await hasImageFile('Alice.png')).toBe(false);
    });
});

describe('image routes on a PNG-less character', () => {
    test('writes the uploaded image on /edit-avatar', async () => {
        const character = await createPngLessAlice();
        const uploadPath = path.resolve('public/img/user-default.png');

        const formData = new FormData();
        formData.append('avatar', new Blob([fs.readFileSync(uploadPath)], { type: 'image/png' }), 'new.png');
        formData.append('character', character);
        const res = await fetch(`${baseUrl}/api/characters/edit-avatar`, { method: 'POST', body: formData });
        expect(res.status).toBe(200);

        expect(await hasImageFile('Alice.png')).toBe(true);
        const written = cardParser.computeAvatarIdentityHashFromImageBuffer(fs.readFileSync(/** @type {string} */ (await imageFile('Alice.png'))));
        const uploaded = cardParser.computeAvatarIdentityHashFromImageBuffer(fs.readFileSync(uploadPath));
        expect(written).toBe(uploaded);
    });

    test('copies the default avatar\'s bytes on /duplicate', async () => {
        const newAvatar = await duplicated(await createPngLessAlice());

        expect(fs.readFileSync(/** @type {string} */ (await avatars.avatarPathOf(user.store.lib, directories, newAvatar))).equals(fs.readFileSync(defaultAvatarPath))).toBe(true);
        expect((await storedCard(newAvatar)).data.name).toBe('Alice');
    });

    test('skips a suffix whose row has no file on /duplicate', async () => {
        const character = await createPngLessAlice();
        await user.store.lib.writeCard({ avatar: 'Alice_1.png' }, JSON.stringify({ name: 'Bob', data: { name: 'Bob' } }));

        expect(await duplicated(character)).toBe('Alice_2.png');
        expect((await storedCard('Alice_1.png')).data.name).toBe('Bob');
    });

    test('exports the default avatar with the current card as PNG', async () => {
        const character = await createPngLessAlice();
        await post('merge-attributes', { character, data: { description: 'CURRENT' } });

        const res = await post('export', { character, format: 'png' });
        expect(res.status).toBe(200);
        const buffer = Buffer.from(await res.arrayBuffer());

        const exportedPath = path.join(directories.root, 'exported.png');
        fs.writeFileSync(exportedPath, buffer);
        expect(JSON.parse(await cardParser.parse(exportedPath, 'png')).data.description).toBe('CURRENT');
        expect(cardParser.computeAvatarIdentityHashFromImageBuffer(buffer))
            .toBe(cardParser.computeAvatarIdentityHashFromImageBuffer(fs.readFileSync(defaultAvatarPath)));
    });
});

describe('PNG-less character existence', () => {
    test('includes the character in /get', async () => {
        const character = await createPngLessAlice();
        const res = await post('get', { character });
        expect(res.status).toBe(200);
        expect((await res.json()).name).toBe('Alice');
    });

    describe('mintCharacterId', () => {
        function replayableIds() {
            let n = 0;
            jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
            jest.spyOn(crypto, 'randomBytes').mockImplementation(() => Buffer.alloc(16, ++n));
            return () => { n = 0; };
        }

        afterEach(() => jest.restoreAllMocks());

        test('skips an id whose row exists without a file', async () => {
            const replay = replayableIds();
            const first = await characters.mintCharacterId(directories);
            const second = await characters.mintCharacterId(directories);
            replay();

            await user.store.lib.writeCard({ avatar: `${first}.png` }, JSON.stringify({ name: 'Ghost', spec: 'chara_card_v2', data: { name: 'Ghost' } }));
            expect(await hasImageFile(`${first}.png`)).toBe(false);

            expect(await characters.mintCharacterId(directories)).toBe(second);
        });
    });
});
