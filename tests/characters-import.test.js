import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import { nativeCard } from './native-card.fixture.js';
import path from 'node:path';
import process from 'node:process';
import { Buffer } from 'node:buffer';
import { testTmpdir } from './util/temp-run-root.js';

const originalCwd = process.cwd();
afterAll(() => process.chdir(originalCwd));

/** @type {import('express').Router} */
let router;
/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('../src/character-avatars.js')} */
let avatars;
let TYPE;
let HASH;

async function characterCount() {
    const res = await fetch(`${baseUrl}/api/characters/query`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ include: ['total'] }) });
    return (await res.json()).total;
}
/** @type {import('node:http').Server} */
let server;
let baseUrl;

/** @type {import('../src/users.js').UserDirectoryList} */
let directories;

beforeAll(async () => {

    ({ router } = await import('../src/endpoints/characters.js'));
    avatars = await import('../src/character-avatars.js');
    ({ TYPE } = await import('../src/library-codes.js'));
    ({ HASH } = await import('../src/library-engine.js'));

    process.chdir(path.resolve(originalCwd, '..'));

    const express = (await import('express')).default;
    const multer = (await import('multer')).default;
    const app = express();

    const uploadsDir = fs.mkdtempSync(path.join(testTmpdir(), 'st-characters-import-test-uploads-'));
    app.use(multer({ dest: uploadsDir }).single('avatar'));
    app.use(express.json());
    app.use((req, res, next) => {
        req.user = user.user;
        next();
    });
    app.use('/api/characters', router);
    const { sendPngWithoutText } = await import('../src/png-text-strip.js');
    app.get('/avatar/:avatar', async (req, res) => sendPngWithoutText(req, res, /** @type {string} */ (await avatars.avatarPathOf(user.store.lib, directories, req.params.avatar))));
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(() => new Promise(resolve => server.close(resolve)));

beforeEach(async () => {
    user = await (await import('./converted-user.fixture.js')).emptyUser('st-characters-import-test-');
    ({ directories } = user);
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(() => user.close());

/**
 * @param {object} [overrides]
 * @returns {Promise<Response>}
 */
async function importJsonCharacter(overrides = {}) {
    const body = JSON.stringify({ name: 'Ghost', description: 'A test character', ...overrides });
    const formData = new FormData();
    formData.append('avatar', new Blob([body], { type: 'application/json' }), 'ghost.json');
    formData.append('file_type', 'json');

    return fetch(`${baseUrl}/api/characters/import`, {
        method: 'POST',
        body: formData,
    });
}

describe('POST /api/characters/import', () => {
    test('returns the character payload with file_name', async () => {
        const response = await importJsonCharacter();
        expect(response.status).toBe(200);
        const data = await response.json();

        expect(typeof data.file_name).toBe('string');
        expect(data.duplicate).toBeUndefined();
        expect(data.character).toBeDefined();
        expect(data.character.avatar).toBe(`${data.file_name}.png`);
        expect(data.character.name).toBe('Ghost');
    });

    test('skips a second import of identical bytes', async () => {
        const first = await importJsonCharacter();
        const firstData = await first.json();
        expect(firstData.duplicate).toBeUndefined();

        const second = await importJsonCharacter();
        const secondData = await second.json();

        expect(secondData.duplicate).toBe(true);
        expect(secondData.duplicate_of).toBe(`${firstData.file_name}.png`);
        expect(secondData.file_name).toBeUndefined();

        expect(await characterCount()).toBe(1);
    });

    test('does not treat different content as a duplicate', async () => {
        const first = await importJsonCharacter({ name: 'Ghost' });
        const firstData = await first.json();
        expect(firstData.duplicate).toBeUndefined();

        const second = await importJsonCharacter({ name: 'Different Ghost' });
        const secondData = await second.json();

        expect(secondData.duplicate).toBeUndefined();
        expect(secondData.file_name).not.toBe(firstData.file_name);

        expect(await characterCount()).toBe(2);
    });

    test('dedupes identical files within a batch import', async () => {
        const beginResponse = await fetch(`${baseUrl}/api/characters/metadata/batch-import/begin`, { method: 'POST' });
        expect(beginResponse.status).toBe(204);

        try {
            const first = await importJsonCharacter();
            const firstData = await first.json();
            expect(firstData.duplicate).toBeUndefined();

            const second = await importJsonCharacter();
            const secondData = await second.json();
            expect(secondData.duplicate).toBe(true);
            expect(secondData.duplicate_of).toBe(`${firstData.file_name}.png`);
        } finally {
            const endResponse = await fetch(`${baseUrl}/api/characters/metadata/batch-import/end`, { method: 'POST' });
            expect(endResponse.status).toBe(204);
        }

        expect(await characterCount()).toBe(1);
    });

    test('skips dedup for a preserved_name replace', async () => {
        const first = await importJsonCharacter();
        const firstData = await first.json();

        const second = await importJsonCharacter({ name: 'Replace Target' });
        const secondData = await second.json();
        expect(secondData.file_name).not.toBe(firstData.file_name);

        const body = JSON.stringify({ name: 'Ghost', description: 'A test character' });
        const formData = new FormData();
        formData.append('avatar', new Blob([body], { type: 'application/json' }), 'ghost.json');
        formData.append('file_type', 'json');
        formData.append('preserved_name', `${secondData.file_name}.png`);

        const replaceResponse = await fetch(`${baseUrl}/api/characters/import`, { method: 'POST', body: formData });
        const replaceData = await replaceResponse.json();

        expect(replaceData.duplicate).toBeUndefined();
        expect(replaceData.file_name).toBe(secondData.file_name);
        expect(replaceData.character.name).toBe('Ghost');
    });

    test('records the new content_hash on a preserved_name replace', async () => {
        const first = await importJsonCharacter({ name: 'Original' });
        const firstData = await first.json();

        const body = JSON.stringify({ name: 'Replaced', description: 'new bytes' });
        const formData = new FormData();
        formData.append('avatar', new Blob([body], { type: 'application/json' }), 'ghost.json');
        formData.append('file_type', 'json');
        formData.append('preserved_name', `${firstData.file_name}.png`);
        await fetch(`${baseUrl}/api/characters/import`, { method: 'POST', body: formData });

        const e = await user.store.lib.entity(TYPE.character, `${firstData.file_name}.png`);
        const originalRow = await user.store.lib.findByHash(HASH.content, e.hashes.find(h => h.which === HASH.content)?.hash.toString('hex') ?? null);
        expect(originalRow).toBe(`${firstData.file_name}.png`);

        const duplicateCheck = await importJsonCharacter({ name: 'Replaced', description: 'new bytes' });
        const duplicateCheckData = await duplicateCheck.json();
        expect(duplicateCheckData.duplicate).toBe(true);
        expect(duplicateCheckData.duplicate_of).toBe(`${firstData.file_name}.png`);
    });
});

describe('POST /api/characters/import - duplicate greetings', () => {
    test('keeps the first of each repeated greeting and reports the copies', async () => {
        const response = await importJsonCharacter({
            spec: 'chara_card_v2',
            spec_version: '2.0',
            data: { name: 'Ghost', first_mes: 'Hello there', alternate_greetings: ['Same', 'Same', 'Other', 'Same'] },
        });
        const data = await response.json();

        expect(data.dropped_greetings).toEqual(['Same', 'Same']);
        expect(data.character.data.first_mes).toBe('Hello there');
        const [card] = await user.store.lib.cards([`${data.file_name}.png`]);
        expect(card.data.alternate_greetings).toEqual(['Same', 'Other']);
    });

    test('shortens a long greeting in the report', async () => {
        const long = 'A long greeting that goes on and on and on, well past the excerpt';
        const data = await (await importJsonCharacter({
            spec: 'chara_card_v2',
            spec_version: '2.0',
            data: { name: 'Ghost', first_mes: long, alternate_greetings: [long] },
        })).json();

        expect(data.dropped_greetings).toEqual(['A long greeting that goes on and on and…']);
    });

    test('reports nothing without repeated greetings', async () => {
        const data = await (await importJsonCharacter({
            spec: 'chara_card_v2',
            spec_version: '2.0',
            data: { name: 'Ghost', first_mes: 'Hi', alternate_greetings: ['Hey'] },
        })).json();

        expect(data.dropped_greetings).toBeUndefined();
    });
});

describe('POST /api/characters/import - fav and chat', () => {
    test('does not store fav or chat from a v2 JSON card', async () => {
        const body = JSON.stringify({
            spec: 'chara_card_v2', spec_version: '2.0', name: 'Ghost',
            fav: true, chat: 'some incoming chat pointer',
            data: { name: 'Ghost', extensions: { fav: true } },
        });
        const formData = new FormData();
        formData.append('avatar', new Blob([body], { type: 'application/json' }), 'ghost.json');
        formData.append('file_type', 'json');
        const response = await fetch(`${baseUrl}/api/characters/import`, { method: 'POST', body: formData });
        const data = await response.json();

        const storedJson = (await user.store.lib.cards([`${data.file_name}.png`]))[0];

        expect('fav' in storedJson).toBe(false);
        expect('chat' in storedJson).toBe(false);
        expect(storedJson.data && 'fav' in storedJson.data.extensions).toBe(false);
    });

    test('does not store fav or chat from a v1 JSON card', async () => {
        const response = await importJsonCharacter({ name: 'V1 Ghost', fav: true });
        const data = await response.json();

        const storedJson = (await user.store.lib.cards([`${data.file_name}.png`]))[0];

        expect('fav' in storedJson).toBe(false);
        expect('chat' in storedJson).toBe(false);
        expect('fav' in storedJson.data.extensions).toBe(false);
    });
});

describe('POST /api/characters/import - PNG avatar', () => {
    /** @type {typeof import('../src/character-card-parser.js').write} */
    let writeCard;

    const BLANK_PNG = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
    );

    beforeAll(async () => {
        ({ write: writeCard } = await import('../src/character-card-parser.js'));
    });

    test.each(['webp', 'jpeg'])('stores the original %s and serves its image without card metadata', async format => {
        const { image, card } = nativeCard(format);
        const form = new FormData();
        form.append('avatar', new Blob([card]), `ghost.${format}`);
        form.append('file_type', format);
        const imported = await fetch(`${baseUrl}/api/characters/import`, { method: 'POST', body: form });
        expect(imported.status).toBe(200);
        const avatar = (await imported.json()).avatar;
        expect(path.extname(avatar)).toBe(`.${format}`);
        expect(fs.readFileSync(path.join(directories.characters, avatar)).equals(card)).toBe(true);
        const response = await fetch(`${baseUrl}/avatar/${avatar}`);
        expect(response.headers.get('content-type')).toBe(`image/${format}`);
        expect(Buffer.from(await response.arrayBuffer()).equals(image)).toBe(true);
    });

    test('replaces a WebP avatar with JPEG while keeping its chat reference', async () => {
        async function upload(format, preserved) {
            const form = new FormData();
            form.append('avatar', new Blob([nativeCard(format).card]), `ghost.${format}`);
            form.append('file_type', format);
            if (preserved) form.append('preserved_name', preserved);
            const response = await fetch(`${baseUrl}/api/characters/import`, { method: 'POST', body: form });
            expect(response.status).toBe(200);
            return (await response.json()).avatar;
        }
        const avatar = await upload('webp', undefined);
        expect(await upload('jpeg', avatar)).toBe(avatar);
        const stored = await avatars.avatarPathOf(user.store.lib, directories, avatar);
        expect(path.extname(stored)).toBe('.jpeg');
        expect(fs.readFileSync(stored).equals(nativeCard('jpeg').card)).toBe(true);
        expect(fs.existsSync(path.join(directories.characters, avatar))).toBe(false);
        const response = await fetch(`${baseUrl}/avatar/${avatar}`);
        expect(response.headers.get('content-type')).toBe('image/jpeg');
        expect(Buffer.from(await response.arrayBuffer()).equals(nativeCard('jpeg').image)).toBe(true);
    });

    const EXPORT_FORMATS = ['png', 'webp', 'jpeg'];

    async function importCard(bytes, format) {
        const form = new FormData();
        form.append('avatar', new Blob([bytes]), `ghost.${format}`);
        form.append('file_type', format);
        const response = await fetch(`${baseUrl}/api/characters/import`, { method: 'POST', body: form });
        expect(response.status).toBe(200);
        const { avatar, duplicate } = await response.json();
        expect(duplicate).toBeUndefined();
        return avatar;
    }

    async function exportCard(avatar, format) {
        const response = await fetch(`${baseUrl}/api/characters/export`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ format, avatar_url: avatar }) });
        expect(response.status).toBe(200);
        return { response, bytes: Buffer.from(await response.arrayBuffer()) };
    }

    async function storedCard(avatar) {
        const [card] = await user.store.lib.cards([avatar]);
        delete card.create_date;
        return card;
    }

    async function shownImage(avatar) {
        const { Jimp } = await import('../src/jimp.js');
        const { bitmap } = await Jimp.fromBuffer(Buffer.from(await (await fetch(`${baseUrl}/avatar/${avatar}`)).arrayBuffer()));
        return { width: bitmap.width, height: bitmap.height, pixels: Buffer.from(bitmap.data).toString('base64') };
    }

    test.each(EXPORT_FORMATS)('exports a %s card in every format, each named as what it is and imported as the same card', async from => {
        const { cardImage } = await import('../src/card-image.js');
        const { writeInFormat, nativeCardMime } = await import('../src/character-card-parser.js');
        const { Jimp } = await import('../src/jimp.js');
        const picture = Buffer.from(await new Jimp({ width: 41, height: 30, color: 0xff8800ff }).getBuffer('image/png'));
        const name = 'Zoë 😀';
        const data = { name, description: 'é'.repeat(70_000), first_mes: 'Hi', tags: ['ghost'], extensions: { own: { kept: true } } };
        const avatar = await importCard(writeInFormat(await cardImage(picture, from), JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', name, data })), from);
        const card = await storedCard(avatar);
        expect(card.data).toMatchObject({ name, description: data.description });

        for (const format of EXPORT_FORMATS) {
            const { response, bytes } = await exportCard(avatar, format);
            expect(response.headers.get('content-type')).toBe(`image/${format}`);
            expect(response.headers.get('content-disposition')).toBe(`attachment; filename="${path.parse(avatar).name}.${format}"`);
            expect(nativeCardMime(bytes) ?? 'image/png').toBe(`image/${format}`);

            const again = await importCard(bytes, format);
            expect(path.extname(again)).toBe(`.${format}`);
            expect(await storedCard(again)).toEqual(card);
            if (format === from) expect(await shownImage(again)).toEqual(await shownImage(avatar));
        }
    });

    test('exports an animated card as an animated WebP', async () => {
        const { encodeApng, decodeFrames } = await import('../src/image-frames.js');
        const frames = [0, 255].map(shade => ({ rgba: new Uint8Array(20 * 20 * 4).fill(255).map((v, i) => (i % 4 === 0 ? shade : v)), delay: 80 }));
        const avatar = await importCard(writeCard(encodeApng({ width: 20, height: 20, frames }), JSON.stringify({ name: 'Ghost' })), 'png');
        const exported = await decodeFrames((await exportCard(avatar, 'webp')).bytes);
        expect(exported.frames.map(f => f.delay)).toEqual([80, 80]);
    });

    test('keeps an uncropped PNG upload byte for byte', async () => {
        const { default: extract } = await import('png-chunks-extract');
        const sourceCard = writeCard(BLANK_PNG, JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', name: 'Ghost', data: { name: 'Ghost' } }));

        const formData = new FormData();
        formData.append('avatar', new Blob([sourceCard], { type: 'image/png' }), 'ghost.png');
        formData.append('file_type', 'png');
        const response = await fetch(`${baseUrl}/api/characters/import`, { method: 'POST', body: formData });
        const data = await response.json();
        expect(data.file_name).toEqual(expect.any(String));

        const stored = fs.readFileSync(/** @type {string} */ (await avatars.avatarPathOf(user.store.lib, directories, `${data.file_name}.png`)));

        expect(stored.equals(sourceCard)).toBe(true);

        const avatarResponse = await fetch(`${baseUrl}/avatar/${data.file_name}.png`);
        expect(avatarResponse.headers.get('content-type')).toBe('image/png');
        const sent = Buffer.from(await avatarResponse.arrayBuffer());
        const sentChunks = extract(new Uint8Array(sent));
        expect(sentChunks.map(c => c.name)).not.toContain('tEXt');
        const imageChunks = extract(new Uint8Array(sourceCard)).filter(c => c.name !== 'tEXt');
        expect(sentChunks.map(c => c.name)).toEqual(imageChunks.map(c => c.name));
        const again = await fetch(`${baseUrl}/avatar/${data.file_name}.png`, { headers: { 'If-None-Match': String(avatarResponse.headers.get('etag')), 'Cache-Control': 'max-age=0' } });
        expect(again.status).toBe(304);
    });
});

describe('POST /api/characters/import - errors', () => {
    const BLANK_PNG = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
    );

    /**
     * @param {Record<string, string>} [fields]
     * @returns {Promise<Response>}
     */
    function importBlankPng(fields = {}) {
        const formData = new FormData();
        formData.append('avatar', new Blob([BLANK_PNG], { type: 'image/png' }), 'not-a-card.png');
        formData.append('file_type', 'png');
        for (const [key, value] of Object.entries(fields)) formData.append(key, value);
        return fetch(`${baseUrl}/api/characters/import`, { method: 'POST', body: formData });
    }

    test('returns 400 naming the file for a PNG without a card', async () => {
        const response = await importBlankPng();
        expect(response.status).toBe(400);
        const data = await response.json();
        expect(data.error).toBe('Failed to import "not-a-card.png": PNG metadata does not contain any text chunks.');
    });

    test('names the URL and the file for a downloaded upload', async () => {
        const response = await importBlankPng({ source_url: 'https://example.com/cards/42' });
        expect(response.status).toBe(400);
        const data = await response.json();
        expect(data.error).toBe('Failed to import "https://example.com/cards/42 (not-a-card.png)": PNG metadata does not contain any text chunks.');
    });

    test('names the file for an unrecognized JSON shape', async () => {
        const formData = new FormData();
        formData.append('avatar', new Blob(['{"entries":{}}'], { type: 'application/json' }), 'lorebook.json');
        formData.append('file_type', 'json');
        const response = await fetch(`${baseUrl}/api/characters/import`, { method: 'POST', body: formData });
        expect(response.status).toBe(400);
        const data = await response.json();
        expect(data.error).toBe('Failed to import "lorebook.json": not a recognized character card format');
    });
});

describe('unsetPrivateFields on import and export routes', () => {

    test('clears fav and chat on a JSON export without changing the stored file', async () => {
        const importResponse = await importJsonCharacter({ name: 'Specter', fav: true });
        const importData = await importResponse.json();
        const avatarUrl = `${importData.file_name}.png`;

        const exportResponse = await fetch(`${baseUrl}/api/characters/export`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ format: 'json', avatar_url: avatarUrl }),
        });
        expect(exportResponse.status).toBe(200);
        const exported = await exportResponse.json();

        expect(exported.fav).toBe(false);
        expect(exported.data.extensions.fav).toBe(false);
        expect(exported.chat).toBeUndefined();
    });
});

describe('POST /api/characters/import - empty sanitized name', () => {
    /** @type {typeof import('../src/character-card-parser.js').write} */
    let writeCard;

    const BLANK_PNG = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
    );

    beforeAll(async () => {
        ({ write: writeCard } = await import('../src/character-card-parser.js'));
    });

    test('imports a v2 PNG card whose data.name is "."', async () => {
        const sourceCard = writeCard(BLANK_PNG, JSON.stringify({
            spec: 'chara_card_v2', spec_version: '2.0',
            data: { name: '.', description: 'A test character' },
        }));

        const formData = new FormData();
        formData.append('avatar', new Blob([sourceCard], { type: 'image/png' }), 'main_-1990c43d7a8e_spec_v2.png');
        formData.append('file_type', 'png');
        const response = await fetch(`${baseUrl}/api/characters/import`, { method: 'POST', body: formData });

        expect(response.status).toBe(200);
        const data = await response.json();
        expect(data.error).toBeUndefined();
        expect(data.file_name).toEqual(expect.any(String));
        expect(data.character.name).toBe('');
    });

    test('imports a v2 JSON card whose data.name is "."', async () => {
        const body = JSON.stringify({
            spec: 'chara_card_v2', spec_version: '2.0',
            data: { name: '.', description: 'A test character' },
        });
        const formData = new FormData();
        formData.append('avatar', new Blob([body], { type: 'application/json' }), 'dotname.json');
        formData.append('file_type', 'json');
        const response = await fetch(`${baseUrl}/api/characters/import`, { method: 'POST', body: formData });

        expect(response.status).toBe(200);
        const data = await response.json();
        expect(data.error).toBeUndefined();
        expect(data.file_name).toEqual(expect.any(String));
        expect(data.character.name).toBe('');
    });

    test('imports a v2 card without any name field', async () => {
        const body = JSON.stringify({
            spec: 'chara_card_v2', spec_version: '2.0',
            data: { description: 'No name field at all' },
        });
        const formData = new FormData();
        formData.append('avatar', new Blob([body], { type: 'application/json' }), 'noname.json');
        formData.append('file_type', 'json');
        const response = await fetch(`${baseUrl}/api/characters/import`, { method: 'POST', body: formData });

        expect(response.status).toBe(200);
        const data = await response.json();
        expect(data.error).toBeUndefined();
        expect(data.file_name).toEqual(expect.any(String));
        expect(data.character.name).toBe('');
    });
});

describe('POST /api/characters/import - preserved_name replace', () => {
    /** @type {(image: Buffer, data: string) => Buffer} */
    let writeCard;

    beforeAll(async () => {
        ({ write: writeCard } = await import('../src/character-card-parser.js'));
    });

    /**
     * @param {number} red
     * @returns {Promise<Buffer>} a 1 by 1 PNG of that red
     */
    async function tinyPng(red) {
        const { deflateSync, crc32 } = await import('node:zlib');
        const chunk = (/** @type {string} */ type, /** @type {Buffer} */ data) => {
            const head = Buffer.alloc(4);
            head.writeUInt32BE(data.length);
            const body = Buffer.concat([Buffer.from(type), data]);
            const tail = Buffer.alloc(4);
            tail.writeUInt32BE(crc32(body));
            return Buffer.concat([head, body, tail]);
        };
        const header = Buffer.alloc(13);
        header.writeUInt32BE(1, 0);
        header.writeUInt32BE(1, 4);
        header.set([8, 2, 0, 0, 0], 8);
        return Buffer.concat([
            Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
            chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.from([0, red, 0, 0]))), chunk('IEND', Buffer.alloc(0)),
        ]);
    }

    /**
     * @param {string[]} greetings the first is the default
     * @returns {string}
     */
    function cardWith(greetings) {
        return JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', name: 'Ghost', data: { name: 'Ghost', first_mes: greetings[0] ?? '', alternate_greetings: greetings.slice(1) } });
    }

    /**
     * @param {{ file: Buffer | string, type: 'png' | 'json', name: string }} upload
     * @param {string | null} preserved
     * @returns {Promise<any>}
     */
    async function importCard({ file, type, name }, preserved) {
        const formData = new FormData();
        formData.append('avatar', new Blob([file], { type: type === 'png' ? 'image/png' : 'application/json' }), name);
        formData.append('file_type', type);
        if (preserved !== null) formData.append('preserved_name', preserved);
        const response = await fetch(`${baseUrl}/api/characters/import`, { method: 'POST', body: formData });
        expect(response.status).toBe(200);
        return response.json();
    }

    /** @param {string} avatar */
    const greetingsStored = async avatar => {
        const [card] = await user.store.lib.cards([avatar]);
        return [card.data.first_mes, ...card.data.alternate_greetings].filter(text => text !== '');
    };

    test.each([
        ['more', ['a', 'b', 'c', 'd', 'e']],
        ['different', ['x', 'y', 'z']],
        ['fewer', ['b']],
        ['none', []],
    ])('replaces stored greetings with %s greetings and keeps the character', async (_, greetings) => {
        const first = await importCard({ file: cardWith(['a', 'b', 'c']), type: 'json', name: 'first.json' }, null);
        const avatar = `${first.file_name}.png`;
        const was = await user.store.lib.entity(TYPE.character, avatar);

        const replaced = await importCard({ file: cardWith(greetings), type: 'json', name: 'second.json' }, avatar);

        expect(replaced.file_name).toBe(first.file_name);
        expect(await greetingsStored(avatar)).toEqual(greetings);
        expect(replaced.character.data.alternate_greetings).toEqual(greetings.slice(1));
        expect((await user.store.lib.entity(TYPE.character, avatar))?.id).toBe(was?.id);
        expect(await characterCount()).toBe(1);
    });

    test('keeps the picture for a JSON card and replaces it for a PNG card', async () => {
        const original = writeCard(await tinyPng(10), cardWith(['a']));
        const first = await importCard({ file: original, type: 'png', name: 'first.png' }, null);
        const avatar = `${first.file_name}.png`;
        const pictureOf = async () => fs.readFileSync(/** @type {string} */ (await avatars.avatarPathOf(user.store.lib, directories, avatar)));
        expect((await pictureOf()).equals(original)).toBe(true);

        await importCard({ file: cardWith(['b']), type: 'json', name: 'second.json' }, avatar);
        expect((await pictureOf()).equals(original)).toBe(true);
        expect(await greetingsStored(avatar)).toEqual(['b']);

        const next = writeCard(await tinyPng(200), cardWith(['c']));
        await importCard({ file: next, type: 'png', name: 'third.png' }, avatar);
        expect((await pictureOf()).equals(next)).toBe(true);
        expect(await greetingsStored(avatar)).toEqual(['c']);
    });

    test('stores a JSON card of an unknown character with no image', async () => {
        const made = await importCard({ file: cardWith(['a']), type: 'json', name: 'new.json' }, 'Missing.png');
        expect(await ownImage(`${made.file_name}.png`)).toEqual({ hashes: [], file: false });
    });
});

/**
 * @param {string} avatar
 * @returns {Promise<{ hashes: number[], file: boolean }>} the image hashes the character has, and whether its image file exists
 */
async function ownImage(avatar) {
    const e = await user.store.lib.entity(TYPE.character, avatar);
    return {
        hashes: e.hashes.map(h => h.which).filter(which => which === HASH.avatarIdentity || which === HASH.animated),
        file: fs.existsSync(avatars.avatarFile(directories, avatar)),
    };
}

describe('POST /api/characters/import - a source with no image', () => {
    /**
     * @param {Record<string, Buffer | string>} entries
     * @returns {Promise<Buffer>}
     */
    async function zip(entries) {
        const archiver = (await import('archiver')).default;
        const archive = archiver('zip');
        const chunks = [];
        archive.on('data', chunk => chunks.push(chunk));
        const done = new Promise((resolve, reject) => {
            archive.on('end', resolve);
            archive.on('error', reject);
        });
        for (const [name, data] of Object.entries(entries)) archive.append(data, { name });
        await archive.finalize();
        await done;
        return Buffer.concat(chunks);
    }

    /**
     * @param {Buffer | string} file
     * @param {string} type
     * @returns {Promise<string>} the new character's avatar
     */
    async function importFile(file, type) {
        const form = new FormData();
        form.append('avatar', new Blob([file]), `ghost.${type}`);
        form.append('file_type', type);
        // A BYAF import saves its chats through this X-ST-Session.
        const headers = { 'X-ST-Session': crypto.randomUUID() };
        const response = await fetch(`${baseUrl}/api/characters/import`, { method: 'POST', headers, body: form });
        expect(response.status).toBe(200);
        return (await response.json()).avatar;
    }

    test.each(/** @type {[string, () => Promise<Buffer | string>][]} */ ([
        ['json', async () => JSON.stringify({ name: 'Ghost', description: 'd' })],
        ['charx', () => zip({ 'card.json': JSON.stringify({ spec: 'chara_card_v3', spec_version: '3.0', data: { name: 'Ghost', description: 'd' } }) })],
        ['byaf', () => zip({
            'manifest.json': JSON.stringify({ characters: ['characters/character.json'], scenarios: ['scenarios/scenario.json'] }),
            'characters/character.json': JSON.stringify({ name: 'Ghost', persona: 'd', images: [] }),
            'scenarios/scenario.json': JSON.stringify({ messages: [] }),
        })],
    ]))('stores a %s character with no image of its own', async (type, file) => {
        const avatar = await importFile(await file(), type);
        expect(path.extname(avatar)).toBe('.png');
        expect(await ownImage(avatar)).toEqual({ hashes: [], file: false });
    });
});
