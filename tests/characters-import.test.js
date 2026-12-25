/* global BigInt */
import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import { nativeCard } from './native-card.fixture.js';
import path from 'node:path';
import process from 'node:process';
import { Buffer } from 'node:buffer';
import archiver from 'archiver';
import extract from 'png-chunks-extract';

import { cardImage } from '../src/card-image.js';
import { nativeCardMime, write as writeCard, writeInFormat } from '../src/character-card-parser.js';
import { decodeFrames, encodeApng } from '../src/image-frames.js';
import { Jimp } from '../src/jimp.js';
import { HASH, listsOf } from '../src/library-engine.js';
import { testTmpdir } from './util/temp-run-root.js';

const originalCwd = process.cwd();
afterAll(() => process.chdir(originalCwd));

/** @type {import('express').Router} */
let router;
/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('../src/character-avatars.js')} */
let avatars;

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
 * @param {Buffer | string} file
 * @param {string} type
 * @param {Record<string, string>} [fields] with `name`, the file's name
 * @returns {Promise<{ status: number, data: any, id: string, avatar: string }>} `id` and `avatar`: of the character made or replaced
 */
async function importFile(file, type, { name = `ghost.${type}`, ...fields } = {}) {
    const form = new FormData();
    form.append('avatar', new Blob([file]), name);
    form.append('file_type', type);
    for (const [key, value] of Object.entries(fields)) form.append(key, value);
    // A BYAF import saves its chats through this X-ST-Session.
    const response = await fetch(`${baseUrl}/api/characters/import`, { method: 'POST', headers: { 'X-ST-Session': crypto.randomUUID() }, body: form });
    const data = await response.json().catch(() => null);
    return { status: response.status, data, id: data?.character, avatar: data?.card?.avatar };
}

/**
 * @param {string | Buffer} file
 * @param {string} type
 * @param {Record<string, string>} [fields]
 */
async function imported(file, type, fields) {
    const result = await importFile(file, type, fields);
    expect(result.status).toBe(200);
    expect(result.data.duplicate).toBeUndefined();
    return result;
}

const jsonCard = (overrides = {}) => JSON.stringify({ name: 'Ghost', description: 'A test character', ...overrides });
const v2Card = (/** @type {Record<string, any>} */ data) => JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', name: data.name, data });

async function storedCard(/** @type {string} */ id) {
    const [card] = await user.store.lib.cards([BigInt(id)]);
    return card;
}

const pictureOf = async (/** @type {string} */ avatar) => fs.readFileSync(/** @type {string} */ (await avatars.avatarPathOf(user.store.lib, directories, avatar)));

const BLANK_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
);

describe('POST /api/characters/import', () => {
    test('returns the character and its card', async () => {
        const { id, data } = await imported(jsonCard(), 'json');
        expect(id).toMatch(/^\d+$/);
        expect(data.card).toMatchObject({ id, name: 'Ghost' });
    });

    test('puts the character in the list named', async () => {
        const { id } = await imported(jsonCard(), 'json', { list: 'personas' });
        const [listed] = await user.store.lib.entities([BigInt(id)]);
        expect(listsOf(listed)).toEqual(['personas']);
        expect((await importFile(jsonCard({ name: 'Other' }), 'json', { list: 'nowhere' })).status).toBe(400);
    });

    test('skips a second import of identical bytes', async () => {
        const first = await imported(jsonCard(), 'json');
        const second = await importFile(jsonCard(), 'json');
        expect(second.status).toBe(200);
        expect(second.data).toEqual({ duplicate: true, duplicate_of: first.id });
        expect(await characterCount()).toBe(1);
    });

    test('does not treat different content as a duplicate', async () => {
        const first = await imported(jsonCard(), 'json');
        const second = await imported(jsonCard({ name: 'Different Ghost' }), 'json');
        expect(second.id).not.toBe(first.id);
        expect(await characterCount()).toBe(2);
    });

    test('dedupes identical files within a batch import', async () => {
        const batch = async (/** @type {string} */ step) => expect((await fetch(`${baseUrl}/api/characters/metadata/batch-import/${step}`, { method: 'POST' })).status).toBe(204);
        await batch('begin');
        try {
            const first = await imported(jsonCard(), 'json');
            expect((await importFile(jsonCard(), 'json')).data.duplicate_of).toBe(first.id);
        } finally {
            await batch('end');
        }
        expect(await characterCount()).toBe(1);
    });

    test('replaces a character with a card another one has', async () => {
        await imported(jsonCard(), 'json');
        const second = await imported(jsonCard({ name: 'Replace Target' }), 'json');
        const replaced = await imported(jsonCard(), 'json', { over: second.id });
        expect(replaced.id).toBe(second.id);
        expect(replaced.data.card.name).toBe('Ghost');
    });

    test('finds duplicates of the card a character was replaced with', async () => {
        const first = await imported(jsonCard({ name: 'Original' }), 'json');
        await imported(jsonCard({ name: 'Replaced' }), 'json', { over: first.id });
        expect((await importFile(jsonCard({ name: 'Replaced' }), 'json')).data.duplicate_of).toBe(first.id);
    });
});

describe('POST /api/characters/import - duplicate greetings', () => {
    test('keeps the first of each repeated greeting and reports the copies', async () => {
        const { id, data } = await imported(v2Card({ name: 'Ghost', first_mes: 'Hello there', alternate_greetings: ['Same', 'Same', 'Other', 'Same'] }), 'json');
        expect(data.dropped_greetings).toEqual(['Same', 'Same']);
        expect(data.card.data.first_mes).toBe('Hello there');
        expect((await storedCard(id)).data.alternate_greetings).toEqual(['Same', 'Other']);
    });

    test('shortens a long greeting in the report', async () => {
        const long = 'A long greeting that goes on and on and on, well past the excerpt';
        const { data } = await imported(v2Card({ name: 'Ghost', first_mes: long, alternate_greetings: [long] }), 'json');
        expect(data.dropped_greetings).toEqual(['A long greeting that goes on and on and…']);
    });

    test('reports nothing without repeated greetings', async () => {
        const { data } = await imported(v2Card({ name: 'Ghost', first_mes: 'Hi', alternate_greetings: ['Hey'] }), 'json');
        expect(data.dropped_greetings).toBeUndefined();
    });
});

describe('POST /api/characters/import - fav and chat', () => {
    test.each([
        ['v2', JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', name: 'Ghost', fav: true, chat: 'some incoming chat pointer', data: { name: 'Ghost', extensions: { fav: true } } })],
        ['v1', jsonCard({ fav: true })],
    ])('does not store fav or chat from a %s JSON card', async (_, file) => {
        const card = await storedCard((await imported(file, 'json')).id);
        expect('fav' in card).toBe(false);
        expect('chat' in card).toBe(false);
        expect('fav' in card.data.extensions).toBe(false);
    });

    test('a JSON export has none either', async () => {
        const { id } = await imported(jsonCard({ name: 'Specter', fav: true }), 'json');
        const exported = JSON.parse((await exportCard(id, 'json')).bytes.toString());
        expect(exported.fav).toBe(false);
        expect(exported.data.extensions.fav).toBe(false);
        expect(exported.chat).toBeUndefined();
    });
});

async function exportCard(/** @type {string} */ character, /** @type {string} */ format) {
    const response = await fetch(`${baseUrl}/api/characters/export`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ format, character }) });
    expect(response.status).toBe(200);
    return { response, bytes: Buffer.from(await response.arrayBuffer()) };
}

describe('POST /api/characters/import - picture', () => {
    test.each(['webp', 'jpeg'])('stores the original %s and serves its image without card metadata', async format => {
        const { image, card } = nativeCard(format);
        const { avatar } = await imported(card, format);
        expect(path.extname(avatar)).toBe(`.${format}`);
        expect(fs.readFileSync(path.join(directories.characters, avatar)).equals(card)).toBe(true);
        const response = await fetch(`${baseUrl}/avatar/${avatar}`);
        expect(response.headers.get('content-type')).toBe(`image/${format}`);
        expect(Buffer.from(await response.arrayBuffer()).equals(image)).toBe(true);
    });

    test('replaces a WebP picture with a JPEG one', async () => {
        const { id, avatar } = await imported(nativeCard('webp').card, 'webp');
        expect((await imported(nativeCard('jpeg').card, 'jpeg', { over: id })).avatar).toBe(avatar);
        const stored = await avatars.avatarPathOf(user.store.lib, directories, avatar);
        expect(path.extname(stored)).toBe('.jpeg');
        expect(fs.readFileSync(stored).equals(nativeCard('jpeg').card)).toBe(true);
        expect(fs.existsSync(path.join(directories.characters, avatar))).toBe(false);
        const response = await fetch(`${baseUrl}/avatar/${avatar}`);
        expect(response.headers.get('content-type')).toBe('image/jpeg');
        expect(Buffer.from(await response.arrayBuffer()).equals(nativeCard('jpeg').image)).toBe(true);
    });

    const EXPORT_FORMATS = ['png', 'webp', 'jpeg'];

    async function shownImage(/** @type {string} */ avatar) {
        const { bitmap } = await Jimp.fromBuffer(Buffer.from(await (await fetch(`${baseUrl}/avatar/${avatar}`)).arrayBuffer()));
        return { width: bitmap.width, height: bitmap.height, pixels: Buffer.from(bitmap.data).toString('base64') };
    }

    test.each(EXPORT_FORMATS)('exports a %s card in every format, each named as what it is and imported as the same card', async from => {
        const picture = Buffer.from(await new Jimp({ width: 41, height: 30, color: 0xff8800ff }).getBuffer('image/png'));
        const name = 'Zoë 😀';
        const undated = async (/** @type {string} */ id) => ({ ...await storedCard(id), create_date: undefined });
        const sent = { name, description: 'é'.repeat(70_000), first_mes: 'Hi', tags: ['ghost'], extensions: { own: { kept: true } } };
        const { id, avatar } = await imported(writeInFormat(await cardImage(picture, from), v2Card(sent)), from);
        const card = await undated(id);
        expect(card.data).toMatchObject({ name, description: sent.description });

        for (const format of EXPORT_FORMATS) {
            const { response, bytes } = await exportCard(id, format);
            expect(response.headers.get('content-type')).toBe(`image/${format}`);
            expect(response.headers.get('content-disposition')).toBe(`attachment; filename="${path.parse(avatar).name}.${format}"`);
            expect(nativeCardMime(bytes) ?? 'image/png').toBe(`image/${format}`);

            const again = await imported(bytes, format);
            expect(path.extname(again.avatar)).toBe(`.${format}`);
            expect(await undated(again.id)).toEqual(card);
            if (format === from) expect(await shownImage(again.avatar)).toEqual(await shownImage(avatar));
        }
    });

    test('exports an animated card as an animated WebP', async () => {
        const frames = [0, 255].map(shade => ({ rgba: new Uint8Array(20 * 20 * 4).fill(255).map((v, i) => (i % 4 === 0 ? shade : v)), delay: 80 }));
        const { id } = await imported(writeCard(encodeApng({ width: 20, height: 20, frames }), jsonCard()), 'png');
        const exported = await decodeFrames((await exportCard(id, 'webp')).bytes);
        expect(exported.frames.map(f => f.delay)).toEqual([80, 80]);
    });

    test('keeps an uncropped PNG upload byte for byte', async () => {
        const sourceCard = writeCard(BLANK_PNG, v2Card({ name: 'Ghost' }));
        const { avatar } = await imported(sourceCard, 'png');
        expect((await pictureOf(avatar)).equals(sourceCard)).toBe(true);

        const response = await fetch(`${baseUrl}/avatar/${avatar}`);
        expect(response.headers.get('content-type')).toBe('image/png');
        const chunkNames = (/** @type {Buffer} */ png) => extract(new Uint8Array(png)).map(c => c.name);
        expect(chunkNames(Buffer.from(await response.arrayBuffer()))).toEqual(chunkNames(sourceCard).filter(name => name !== 'tEXt'));
        const again = await fetch(`${baseUrl}/avatar/${avatar}`, { headers: { 'If-None-Match': String(response.headers.get('etag')), 'Cache-Control': 'max-age=0' } });
        expect(again.status).toBe(304);
    });
});

describe('POST /api/characters/import - errors', () => {
    test.each([
        ['naming the file for a PNG without a card', BLANK_PNG, 'png', {}, 'not-a-card.png', 'PNG metadata does not contain any text chunks.'],
        ['naming the URL and the file for a downloaded upload', BLANK_PNG, 'png', { source_url: 'https://example.com/cards/42' }, 'https://example.com/cards/42 (not-a-card.png)', 'PNG metadata does not contain any text chunks.'],
        ['naming the file for an unrecognized JSON shape', '{"entries":{}}', 'json', {}, 'not-a-card.png', 'not a recognized character card format'],
    ])('returns 400 %s', async (_, file, type, fields, source, reason) => {
        const { status, data } = await importFile(file, type, { name: 'not-a-card.png', ...fields });
        expect(status).toBe(400);
        expect(data.error).toBe(`Failed to import "${source}": ${reason}`);
    });
});

describe('POST /api/characters/import - empty sanitized name', () => {
    const nameless = { description: 'A test character' };
    test.each([
        ['a PNG card named "."', () => writeCard(BLANK_PNG, v2Card({ name: '.', ...nameless })), 'png'],
        ['a JSON card named "."', () => v2Card({ name: '.', ...nameless }), 'json'],
        ['a card without any name field', () => v2Card(nameless), 'json'],
    ])('imports %s', async (_, file, type) => {
        const { data } = await imported(file(), type);
        expect(data.error).toBeUndefined();
        expect(data.card.name).toBe('');
    });
});

describe('POST /api/characters/import - over a character', () => {
    /** @returns {Promise<Buffer>} a 1 by 1 PNG */
    const tinyPng = (/** @type {number} */ color) => new Jimp({ width: 1, height: 1, color }).getBuffer('image/png');
    const cardWith = (/** @type {string[]} */ greetings) => v2Card({ name: 'Ghost', first_mes: greetings[0] ?? '', alternate_greetings: greetings.slice(1) });
    const greetingsStored = async (/** @type {string} */ id) => {
        const { data } = await storedCard(id);
        return [data.first_mes, ...data.alternate_greetings].filter(text => text !== '');
    };

    test.each([
        ['more', ['a', 'b', 'c', 'd', 'e']],
        ['different', ['x', 'y', 'z']],
        ['fewer', ['b']],
        ['none', []],
    ])('replaces stored greetings with %s greetings and keeps the character', async (_, greetings) => {
        const { id, avatar } = await imported(cardWith(['a', 'b', 'c']), 'json');
        const replaced = await imported(cardWith(greetings), 'json', { over: id });
        expect([replaced.id, replaced.avatar]).toEqual([id, avatar]);
        expect(await greetingsStored(id)).toEqual(greetings);
        expect(replaced.data.card.data.alternate_greetings).toEqual(greetings.slice(1));
        expect(await characterCount()).toBe(1);
    });

    test('keeps the picture for a JSON card and replaces it for a PNG card', async () => {
        const original = writeCard(await tinyPng(0x0a0000ff), cardWith(['a']));
        const { id, avatar } = await imported(original, 'png');
        expect((await pictureOf(avatar)).equals(original)).toBe(true);

        await imported(cardWith(['b']), 'json', { over: id });
        expect((await pictureOf(avatar)).equals(original)).toBe(true);
        expect(await greetingsStored(id)).toEqual(['b']);

        const next = writeCard(await tinyPng(0xc80000ff), cardWith(['c']));
        await imported(next, 'png', { over: id });
        expect((await pictureOf(avatar)).equals(next)).toBe(true);
        expect(await greetingsStored(id)).toEqual(['c']);
    });

    test('is refused when the character isn\'t there', async () => {
        expect((await importFile(cardWith(['a']), 'json', { over: '99999' })).status).toBe(404);
        expect(await characterCount()).toBe(0);
    });
});

describe('POST /api/characters/import - a source with no image', () => {
    /**
     * @param {Record<string, string>} entries
     * @returns {Promise<Buffer>}
     */
    async function zip(entries) {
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

    test.each(/** @type {[string, () => Promise<Buffer | string>][]} */ ([
        ['json', async () => jsonCard()],
        ['charx', () => zip({ 'card.json': JSON.stringify({ spec: 'chara_card_v3', spec_version: '3.0', data: { name: 'Ghost', description: 'd' } }) })],
        ['byaf', () => zip({
            'manifest.json': JSON.stringify({ characters: ['characters/character.json'], scenarios: ['scenarios/scenario.json'] }),
            'characters/character.json': JSON.stringify({ name: 'Ghost', persona: 'd', images: [] }),
            'scenarios/scenario.json': JSON.stringify({ messages: [] }),
        })],
    ]))('stores a %s character with no image of its own', async (type, file) => {
        const { id, avatar } = await imported(await file(), type);
        expect(path.extname(avatar)).toBe('.png');
        const stored = await user.store.lib.character(BigInt(id));
        expect(stored.hashes.filter(({ which }) => which === HASH.avatarIdentity || which === HASH.animated)).toEqual([]);
        expect(fs.existsSync(avatars.avatarFile(directories, avatar))).toBe(false);
    });
});
