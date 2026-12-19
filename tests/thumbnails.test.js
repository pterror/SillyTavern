import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { testTmpdir } from './util/temp-run-root.js';

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;
/** @type {import('node:http').Server} */
let server;
let baseUrl;
/** @type {typeof import('../src/image-identity.js')} */
let identity;
/** @type {typeof import('../src/thumbnail-urls.js')} */
let urls;
/** @type {typeof import('../src/image-entities.js')} */
let images;
/** @type {typeof import('../src/library-codes.js')} */
let codes;
/** @type {typeof import('../src/endpoints/thumbnails.js')} */
let thumbnails;
/** @type {typeof import('../src/persona-ports.js').savePersonaImage} */
let savePersonaImage;
/** @type {typeof import('../src/avatar-refs.js')} */
let refs;
/** @type {Buffer} */
let png;

const originalCwd = process.cwd();

/**
 * @param {number} r
 * @param {number} g
 * @param {number} b
 * @param {number} [w]
 * @param {number} [h]
 */
async function solidPng(r, g, b, w = 300, h = 300) {
    const { Jimp } = await import('../src/jimp.js');
    const image = new Jimp({ width: w, height: h, color: ((r << 24) | (g << 16) | (b << 8) | 0xff) >>> 0 });
    return Buffer.from(await image.getBuffer('image/png'));
}

/**
 * @param {Buffer} still
 * @param {number} secondFrame
 */
async function apng(still, secondFrame) {
    const extract = (await import('png-chunks-extract')).default;
    const encode = (await import('../src/png/encode.js')).default;
    const chunks = extract(new Uint8Array(still));
    const be = (/** @type {number[]} */ ...values) => {
        const out = Buffer.alloc(values.length * 4);
        values.forEach((v, i) => out.writeUInt32BE(v, i * 4));
        return out;
    };
    const fctl = (/** @type {number} */ seq) => ({ name: 'fcTL', data: new Uint8Array(Buffer.concat([be(seq, 300, 300, 0, 0), Buffer.from([0, 1, 0, 10, 0, 0])])) });
    const ihdr = chunks.findIndex(c => c.name === 'IHDR');
    const idat = chunks.findIndex(c => c.name === 'IDAT');
    const frames = [
        ...chunks.slice(0, ihdr + 1),
        { name: 'acTL', data: new Uint8Array(be(2, 0)) },
        ...chunks.slice(ihdr + 1, idat),
        fctl(0),
        ...chunks.filter(c => c.name === 'IDAT'),
        fctl(1),
        { name: 'fdAT', data: new Uint8Array(Buffer.concat([be(2), zlib.deflateSync(Buffer.alloc(16, secondFrame))])) },
        ...chunks.filter(c => c.name === 'IEND'),
    ];
    return Buffer.from(encode(frames));
}

/**
 * @param {number} w
 * @param {number} h
 * @param {[number, number, number][]} colors
 */
async function realApng(w, h, colors) {
    const UPNG = (await import('upng-js')).default;
    const frames = colors.map(([r, g, b]) => {
        const px = new Uint8Array(w * h * 4);
        for (let i = 0; i < w * h; i++) px.set([r, g, b, 255], i * 4);
        return px.buffer;
    });
    return Buffer.from(UPNG.encode(frames, w, h, 0, colors.map(() => 100)));
}

/**
 * @param {Buffer} webp
 */
async function webpFrames(webp) {
    const WebP = (await import('node-webpmux')).default;
    await WebP.Image.initLib();
    const image = new WebP.Image();
    await image.load(webp);
    return { animated: image.hasAnim, frames: image.hasAnim ? image.frames.length : 1, width: image.width, height: image.height };
}

/**
 * @param {string} url
 */
async function get(url) {
    const response = await fetch(`${baseUrl}${url}`, { redirect: 'manual' });
    return { status: response.status, type: response.headers.get('content-type'), cache: response.headers.get('cache-control'), bytes: Buffer.from(await response.arrayBuffer()) };
}

/**
 * @param {string} url
 * @param {object} [body]
 */
async function post(url, body = {}) {
    return fetch(`${baseUrl}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

beforeAll(async () => {
    await import('../src/fetch-patch.js');
    process.chdir(path.resolve(originalCwd, '..'));
    fixture = await import('./converted-user.fixture.js');
    identity = await import('../src/image-identity.js');
    urls = await import('../src/thumbnail-urls.js');
    images = await import('../src/image-entities.js');
    codes = await import('../src/library-codes.js');
    thumbnails = await import('../src/endpoints/thumbnails.js');
    refs = await import('../src/avatar-refs.js');
    ({ savePersonaImage } = await import('../src/persona-ports.js'));
    png = await solidPng(200, 40, 40);

    const express = (await import('express')).default;
    const app = express();
    app.use(express.json({ limit: '50mb' }));
    const multer = (await import('multer')).default;
    app.use(multer({ dest: fs.mkdtempSync(path.join(testTmpdir(), 'st-thumbnail-uploads-')) }).single('avatar'));
    app.use((req, res, next) => {
        req.user = user.user;
        next();
    });
    app.use('/api/chats', (await import('../src/endpoints/chats.js')).router);
    app.use('/thumbnail', thumbnails.router);
    app.use('/api/avatars', (await import('../src/endpoints/avatars.js')).router);
    app.use('/api/characters', (await import('../src/endpoints/characters.js')).router);
    app.use('/api/images', (await import('../src/endpoints/images.js')).router);
    app.use('/user/images', (req, res, next) => express.static(user.directories.userImages)(req, res, next));
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
    process.chdir(originalCwd);
});

beforeEach(async () => {
    user = await fixture.emptyUser('st-thumbnails-test-');
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(() => user.close());

/**
 * @param {string} avatar
 * @param {Buffer} image
 */
async function seedCharacter(avatar, image) {
    const name = avatar.replace(/\.png$/, '');
    fs.writeFileSync(path.join(user.directories.characters, avatar), image);
    await user.store.lib.writeCard(user.directories, avatar, JSON.stringify({ name, data: { name, extensions: {} } }), { avatarIdentityHash: identity.stillHash(image), animatedHash: identity.animatedHash(image) });
}

/**
 * @param {string} name
 * @param {Buffer} image
 * @param {object | null} [crop]
 */
async function createCharacter(name, image, crop = null) {
    const form = new FormData();
    form.set('ch_name', name);
    form.set('avatar', new Blob([image]), 'upload');
    const query = crop ? `?crop=${encodeURIComponent(JSON.stringify(crop))}` : '';
    const response = await fetch(`${baseUrl}/api/characters/create${query}`, { method: 'POST', body: form });
    expect(response.status).toBe(200);
    return (await response.text()).trim();
}

describe('image-identity, thumbnail-urls', () => {
    test('stillHash matches for APNGs sharing a first frame; animatedHash differs', async () => {
        const a = await apng(png, 1);
        const b = await apng(png, 2);
        expect(identity.isAnimatedImage(a)).toBe(true);
        expect(identity.stillHash(a)).toBe(identity.stillHash(b));
        expect(identity.stillHash(a)).toBe(identity.stillHash(png));
        expect(identity.animatedHash(a)).not.toBe(identity.animatedHash(b));
        expect(identity.animatedHash(png)).toBeNull();
    });

    test('stillHash ignores PNG card text', async () => {
        const { write } = await import('../src/character-card-parser.js');
        expect(identity.stillHash(write(png, JSON.stringify({ name: 'x' })))).toBe(identity.stillHash(png));
    });

    test('parseThumbnailUrl inverts stillUrl and animatedUrl; parseThumbnailName rejects bad names', () => {
        const hex = 'a'.repeat(64);
        const crop = { x: 1, y: 2, width: 30, height: 40 };
        expect(urls.parseThumbnailUrl(urls.stillUrl(hex, 'avatar'))).toEqual({ hex, which: codes.HASH.avatarIdentity, spec: urls.THUMBNAIL_SPECS.avatar, crop: null, animate: false });
        expect(urls.parseThumbnailUrl(urls.animatedUrl(hex, 'avatar', crop))).toEqual({ hex, which: codes.HASH.animated, spec: urls.THUMBNAIL_SPECS.avatar, crop, animate: true });
        expect(urls.stillUrl(hex, 'avatar', crop)).not.toBe(urls.stillUrl(hex, 'avatar'));
        expect(urls.parseThumbnailName(`s${hex}.c1x1.full.webp`)).toBeNull();
        expect(urls.parseThumbnailName(`s${hex}.c120x180.0-0-0-5.webp`)).toBeNull();
        expect(urls.parseThumbnailName('../x.webp')).toBeNull();
    });
});

describe('GET /thumbnail/<hash>.<spec>.webp', () => {
    test('serves a character avatar as an immutable WebP', async () => {
        await seedCharacter('Alice.png', png);
        const character = await (await post('/api/characters/get', { avatar_url: 'Alice.png' })).json();
        expect(character.thumbnail).toBe(urls.stillUrl(identity.stillHash(png), 'avatar'));

        const first = await get(character.thumbnail);
        expect(first.status).toBe(200);
        expect(first.type).toBe('image/webp');
        expect(first.cache).toBe('public, max-age=31536000, immutable');
        const { Jimp } = await import('../src/jimp.js');
        const thumbnailImage = await Jimp.read(first.bytes);
        expect([thumbnailImage.bitmap.width, thumbnailImage.bitmap.height]).toEqual([120, 180]);
        const name = path.basename(character.thumbnail);
        expect(fs.existsSync(path.join(user.directories.thumbnails, name))).toBe(true);
        expect((await get(character.thumbnail)).bytes.equals(first.bytes)).toBe(true);
    });

    test('serves an animated WebP for an APNG avatar and a still at thumbnail_still', async () => {
        const moving = await realApng(60, 90, [[200, 0, 0], [0, 200, 0], [0, 0, 200]]);
        await seedCharacter('Moving.png', moving);
        const character = await (await post('/api/characters/get', { avatar_url: 'Moving.png' })).json();
        expect(character.thumbnail).toBe(urls.animatedUrl(/** @type {string} */ (identity.animatedHash(moving)), 'avatar'));
        expect(character.thumbnail_still).toBe(urls.stillUrl(identity.stillHash(moving), 'avatar'));
        const animated = await get(character.thumbnail);
        expect([animated.status, animated.type]).toEqual([200, 'image/webp']);
        expect(await webpFrames(animated.bytes)).toEqual({ animated: true, frames: 3, width: 120, height: 180 });
        const still = await get(character.thumbnail_still);
        expect(await webpFrames(still.bytes)).toEqual({ animated: false, frames: 1, width: 120, height: 180 });
    });

    test('converts an uploaded GIF avatar to an APNG card', async () => {
        const UPNG = (await import('upng-js')).default;
        const omggif = (await import('omggif')).default;
        const w = 20, h = 30;
        const out = Buffer.alloc(4096);
        const writer = new omggif.GifWriter(out, w, h, { loop: 0, palette: [0xff0000, 0x00ff00] });
        writer.addFrame(0, 0, w, h, new Array(w * h).fill(0), { delay: 10 });
        writer.addFrame(0, 0, w, h, new Array(w * h).fill(1), { delay: 10 });
        const gif = out.subarray(0, writer.end());
        const avatar = await createCharacter('Gif', gif);
        const stored = fs.readFileSync(path.join(user.directories.characters, avatar));
        expect(UPNG.decode(stored).frames.length).toBe(2);
        const character = await (await post('/api/characters/get', { avatar_url: avatar })).json();
        expect(character.thumbnail.startsWith('/thumbnail/a')).toBe(true);
        expect((await webpFrames((await get(character.thumbnail)).bytes)).frames).toBe(2);
    });

    test('covers a background thumbnail at 480x270 for any aspect ratio', async () => {
        const tall = await solidPng(10, 10, 200, 900, 1600);
        fs.writeFileSync(path.join(user.directories.backgrounds, 'tall.png'), tall);
        await images.writeBackground(user.store.lib, 'tall.png', tall);
        const [bg] = (await images.imagesOf(user.store.lib, codes.TYPE.background)).map(images.backgroundOf);
        expect(bg.aspect).toBeCloseTo(9 / 16, 3);
        const { Jimp } = await import('../src/jimp.js');
        const thumbnailImage = await Jimp.read((await get(/** @type {string} */ (bg.thumbnail))).bytes);
        expect([thumbnailImage.bitmap.width, thumbnailImage.bitmap.height]).toEqual([480, 270]);
    });

    test('returns 404 for an unknown hash without caching', async () => {
        await seedCharacter('Alice.png', png);
        const changed = await solidPng(1, 2, 3);
        fs.writeFileSync(path.join(user.directories.characters, 'Alice.png'), changed);
        const url = urls.stillUrl(identity.stillHash(png), 'avatar');
        expect((await get(url)).status).toBe(404);
        expect(fs.existsSync(path.join(user.directories.thumbnails, path.basename(url)))).toBe(false);
        expect((await get('/thumbnail?type=avatar&file=Alice.png')).status).toBe(404);
    });

    test('shares thumbnail_still between APNG backgrounds with the same first frame', async () => {
        const a = await apng(png, 1);
        const b = await apng(png, 2);
        for (const [file, image] of /** @type {[string, Buffer][]} */ ([['a.png', a], ['b.png', b]])) {
            fs.writeFileSync(path.join(user.directories.backgrounds, file), image);
            await images.writeBackground(user.store.lib, file, image);
        }
        const [bgA, bgB] = (await images.imagesOf(user.store.lib, codes.TYPE.background)).map(images.backgroundOf);
        expect(bgA.animated && bgB.animated).toBe(true);
        expect(bgA.thumbnail_still).toBe(bgB.thumbnail_still);
        expect(bgA.thumbnail).not.toBe(bgB.thumbnail);
        expect((await get(/** @type {string} */ (bgA.thumbnail_still))).type).toBe('image/webp');
        expect('original' in bgA).toBe(false);
    });
});

describe('accountCache', () => {
    test('evicts the oldest-mtime files past the size limit', async () => {
        const dir = fs.mkdtempSync(path.join(testTmpdir(), 'st-thumbnail-cache-'));
        try {
            const at = Date.now() / 1000;
            for (const [i, name] of ['old', 'mid', 'new'].entries()) {
                fs.writeFileSync(path.join(dir, name), Buffer.alloc(100));
                fs.utimesSync(path.join(dir, name), at + i, at + i);
            }
            expect(await thumbnails.accountCache(dir, 100, 250)).toBe(200);
            expect(fs.readdirSync(dir).sort()).toEqual(['mid', 'new']);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('POST /api/avatars/get', () => {
    test('lists persona images with thumbnails until removeImage', async () => {
        fs.writeFileSync(path.join(user.directories.avatars, 'me.png'), png);
        await images.writePersonaImage(user.store.lib, 'me.png', png);
        const listed = await (await post('/api/avatars/get')).json();
        expect(listed).toEqual({ avatars: ['me.png'], thumbnails: { 'me.png': urls.stillUrl(identity.stillHash(png), 'avatar') }, thumbnails_still: {}, crops: {}, refs: { 'me.png': '/thumbnail?type=persona&file=me.png' }, nameStyles: { styles: {}, things: {} }, things: {} });
        expect((await get(listed.thumbnails['me.png'])).status).toBe(200);
        expect(await images.removeImage(user.store.lib, codes.TYPE.personaImage, 'me.png')).toBe(true);
        expect(await (await post('/api/avatars/get')).json()).toEqual({ avatars: [], thumbnails: {}, thumbnails_still: {}, crops: {}, refs: {}, nameStyles: { styles: {}, things: {} }, things: {} });
    });
});

describe('importImageFiles', () => {
    test('imports backgrounds and persona images with folderIds; a second run imports nothing', async () => {
        fs.writeFileSync(path.join(user.directories.backgrounds, 'room.png'), png);
        fs.writeFileSync(path.join(user.directories.avatars, 'user-default.png'), png);
        fs.writeFileSync(path.join(user.directories.backgrounds, 'notes.txt'), 'not an image');
        const meta = path.join(user.root, 'image-metadata', 'images', 'backgrounds');
        fs.mkdirSync(meta, { recursive: true });
        fs.writeFileSync(path.join(meta, 'room.png.json'), JSON.stringify({ folderIds: ['f1'] }));

        const report = await images.importImageFiles(user.store.lib, user.directories);
        expect(report).toEqual({ backgrounds: 1, personas: 1, userImages: 0, failed: [] });
        const [room] = (await images.imagesOf(user.store.lib, codes.TYPE.background)).map(images.backgroundOf);
        expect(room).toMatchObject({ file: 'room.png', folders: ['f1'], animated: false, thumbnail: urls.stillUrl(identity.stillHash(png), 'bg') });
        expect(await images.importImageFiles(user.store.lib, user.directories)).toEqual({ backgrounds: 0, personas: 0, userImages: 0, failed: [] });
    });
});

describe('force_avatar', () => {
    const ref = '/thumbnail?type=avatar&file=Bob%20B.png';

    /** @param {Record<string, any>} message */
    async function importOne(message) {
        await seedCharacter('Alice.png', png);
        const [tree] = await user.store.people.trees([{ avatar: 'Alice.png' }]);
        const speaker = (await user.store.people.byAvatar(['Alice.png'])).get('Alice.png') ?? null;
        const imported = await user.store.chats.importChat({
            tree, treeSpeaker: speaker, name: 'upstream', messages: [message],
            actor: { user: 'u', session: (await import('../src/chat-engine.js')).newSessionKey() },
        });
        expect(imported.ok).toBe(true);
        const raw = async () => [...(await user.store.chats.stored(await user.store.chats.messageIds(imported.node_ids))).values()];
        const readBack = async () => {
            const [stored] = await raw();
            const [message] = await user.store.chats.decoded([stored]);
            return { ...message, node_id: (await user.store.chats.externalIds([stored.id]))[0] };
        };
        const rawText = async () => JSON.stringify(await raw(), (_k, v) => (typeof v === 'bigint' ? String(v) : v));
        return { tree, speaker, readBack, rawText };
    }

    test('keeps the stored ref and resolves force_avatar_url to the current thumbnail', async () => {
        await seedCharacter('Bob B.png', png);
        const { readBack } = await importOne({ name: 'Bob', is_user: false, mes: 'hi', send_date: 1, force_avatar: ref, extra: {} });
        expect(await readBack()).toMatchObject({ force_avatar: ref, force_avatar_url: urls.stillUrl(identity.stillHash(png), 'avatar') });
        const next = await solidPng(5, 200, 5);
        await seedCharacter('Bob B.png', next);
        expect(await readBack()).toMatchObject({ force_avatar: ref, force_avatar_url: urls.stillUrl(identity.stillHash(next), 'avatar') });
    });

    test('resolveAvatars falls back to default images for missing refs', async () => {
        const resolvedMessages = await refs.resolveAvatars(user.store.lib.store, [{ force_avatar: '/thumbnail?type=avatar&file=Gone.png' }, { force_avatar: '/thumbnail?type=persona&file=gone.png' }, { force_avatar: 'img/five.png' }]);
        expect(resolvedMessages.map(m => [m.force_avatar, m.force_avatar_url])).toEqual([
            ['/thumbnail?type=avatar&file=Gone.png', 'img/ai4.png'],
            ['/thumbnail?type=persona&file=gone.png', 'img/user-default.png'],
            ['img/five.png', undefined],
        ]);
    });

    test('editMessages keeps the stored ref byte for byte', async () => {
        await seedCharacter('Bob B.png', png);
        const { tree, speaker, readBack, rawText } = await importOne({ name: 'Bob', is_user: false, mes: 'hi', send_date: 1, force_avatar: ref, extra: {} });
        const storedMessage = await readBack();
        const edited = await user.store.chats.editMessages({
            tree, treeSpeaker: speaker, edits: [{ node_id: storedMessage.node_id, content: { ...storedMessage, mes: 'hello' } }],
            actor: { user: 'u', session: (await import('../src/chat-engine.js')).newSessionKey() },
        });
        expect(edited).toMatchObject({ ok: true, applied: 1, rejected: [] });
        const after = await readBack();
        expect(after.mes).toBe('hello');
        expect(after.force_avatar).toBe(ref);
        const stored = await rawText();
        expect(stored.includes(ref)).toBe(true);
        expect(stored.includes('force_avatar_url')).toBe(false);
        expect(stored.includes('/thumbnail/')).toBe(false);
    });

    test('rejects a thumbnail URL sent as force_avatar', async () => {
        await seedCharacter('Bob B.png', png);
        const { readBack, rawText } = await importOne({ name: 'Bob', is_user: false, mes: 'hi', send_date: 1, force_avatar: ref, extra: {} });
        const storedMessage = await readBack();
        const edit = (/** @type {Record<string, any>} */ content) => post('/api/chats/message/edit', { avatar_url: 'Alice.png', node_id: storedMessage.node_id, content });
        expect((await edit({ ...storedMessage, mes: 'changed', force_avatar: storedMessage.force_avatar_url })).ok).toBe(false);
        expect((await edit({ ...storedMessage, mes: 'changed', force_avatar: urls.animatedUrl('b'.repeat(64), 'avatar') })).ok).toBe(false);
        expect((await readBack()).mes).toBe('hi');
        expect((await edit({ ...storedMessage, mes: 'changed' })).status).toBe(200);
        expect(await readBack()).toMatchObject({ mes: 'changed', force_avatar: ref });
        expect((await rawText()).includes('/thumbnail/')).toBe(false);
        expect(() => refs.withoutResolvedAvatar({ force_avatar: storedMessage.force_avatar_url })).toThrow(refs.ResolvedAvatarError);
    });
});

describe('avatar crops', () => {
    test('create stores the image unchanged with avatar_crop; the thumbnail URL carries the crop', async () => {
        const image = await solidPng(10, 120, 200, 400, 600);
        const crop = { x: 100, y: 150, width: 200, height: 300 };
        const avatar = await createCharacter('Framed', image, crop);
        const exported = Buffer.from(await (await post('/api/characters/export', { format: 'png', avatar_url: avatar })).arrayBuffer());
        const { parse } = await import('../src/character-card-parser.js');
        const { default: extract } = await import('png-chunks-extract');
        const imageChunks = (/** @type {Buffer} */ png) => extract(new Uint8Array(png)).filter(c => c.name !== 'tEXt');
        expect(imageChunks(exported)).toEqual(imageChunks(image));
        const file = path.join(testTmpdir(), `st-export-${Date.now()}.png`);
        fs.writeFileSync(file, exported);
        try {
            expect(JSON.parse(await parse(file, 'png')).data.extensions.avatar_crop).toEqual(crop);
        } finally {
            fs.rmSync(file, { force: true });
        }
        const character = await (await post('/api/characters/get', { avatar_url: avatar })).json();
        expect(character.thumbnail).toBe(urls.stillUrl(identity.stillHash(image), 'avatar', crop));
        expect((await get(character.thumbnail)).status).toBe(200);
    });

    test('edit-avatar with a new crop changes the thumbnail URL', async () => {
        const image = await solidPng(10, 120, 200, 400, 600);
        const first = { x: 0, y: 0, width: 200, height: 300 };
        const avatar = await createCharacter('Recrop', image, first);
        const before = (await (await post('/api/characters/get', { avatar_url: avatar })).json()).thumbnail;
        const form = new FormData();
        form.set('avatar_url', avatar);
        form.set('avatar', new Blob([image]), 'upload');
        const second = { x: 200, y: 300, width: 200, height: 300 };
        expect((await fetch(`${baseUrl}/api/characters/edit-avatar?crop=${encodeURIComponent(JSON.stringify(second))}`, { method: 'POST', body: form })).status).toBe(200);
        const after = (await (await post('/api/characters/get', { avatar_url: avatar })).json()).thumbnail;
        expect(after).toBe(urls.stillUrl(identity.stillHash(image), 'avatar', second));
        expect(after).not.toBe(before);
        expect((await post('/api/characters/merge-attributes', { avatar, data: { description: 'changed' } })).status).toBe(200);
        expect((await (await post('/api/characters/get', { avatar_url: avatar })).json()).thumbnail).toBe(after);
    });

    test('savePersonaImage stores the image unchanged with its crop', async () => {
        const image = await realApng(40, 60, [[9, 9, 9], [90, 90, 90]]);
        const crop = { x: 0, y: 0, width: 20, height: 30 };
        await savePersonaImage(user.directories, user.store.lib, 'moving.png', image, crop);
        expect(fs.readFileSync(path.join(user.directories.avatars, 'moving.png')).equals(image)).toBe(true);
        const listed = await (await post('/api/avatars/get')).json();
        expect(listed.thumbnails['moving.png']).toBe(urls.animatedUrl(/** @type {string} */ (identity.animatedHash(image)), 'avatar', crop));
        expect(listed.thumbnails_still['moving.png']).toBe(urls.stillUrl(identity.stillHash(image), 'avatar', crop));
    });

    test('POST /api/characters/crop sets and clears avatar_crop', async () => {
        const image = await solidPng(10, 120, 200, 400, 600);
        const avatar = await createCharacter('Adjusted', image);
        const thumbnail = async () => (await (await post('/api/characters/get', { avatar_url: avatar })).json()).thumbnail;
        expect(await thumbnail()).toBe(urls.stillUrl(identity.stillHash(image), 'avatar'));
        const crop = { x: 40, y: 60, width: 200, height: 300 };
        expect((await post('/api/characters/crop', { avatar_url: avatar, crop })).status).toBe(200);
        expect(await thumbnail()).toBe(urls.stillUrl(identity.stillHash(image), 'avatar', crop));
        expect((await post('/api/characters/get', { avatar_url: avatar }).then(r => r.json())).data.extensions.avatar_crop).toEqual(crop);
        expect((await post('/api/characters/crop', { avatar_url: avatar, crop: null })).status).toBe(200);
        expect(await thumbnail()).toBe(urls.stillUrl(identity.stillHash(image), 'avatar'));
        expect((await post('/api/characters/crop', { avatar_url: 'Missing.png', crop })).status).toBe(404);
    });

    test('setImageCrop sets a persona image crop', async () => {
        const image = await solidPng(9, 9, 9, 40, 60);
        await savePersonaImage(user.directories, user.store.lib, 'still.png', image, null);
        const crop = { x: 0, y: 0, width: 20, height: 30 };
        expect(await images.setImageCrop(user.store.lib, codes.TYPE.personaImage, 'still.png', crop)).toBe(true);
        const listed = await (await post('/api/avatars/get')).json();
        expect(listed.crops['still.png']).toEqual(crop);
        expect(listed.thumbnails['still.png']).toBe(urls.stillUrl(identity.stillHash(image), 'avatar', crop));
        expect(fs.readFileSync(path.join(user.directories.avatars, 'still.png')).equals(image)).toBe(true);
        expect(await images.setImageCrop(user.store.lib, codes.TYPE.personaImage, 'missing.png', crop)).toBe(false);
    });
});

describe('characters without an avatar', () => {
    const DEFAULT_IMAGE = 'public/img/ai4.png';

    /** @param {string} avatar */
    async function exportedImage(avatar) {
        const { default: extract } = await import('png-chunks-extract');
        const exported = Buffer.from(await (await post('/api/characters/export', { format: 'png', avatar_url: avatar })).arrayBuffer());
        return extract(new Uint8Array(exported)).filter(c => c.name !== 'tEXt');
    }

    test('remove-avatar drops the image, avatar hashes and avatar_crop, keeping card data', async () => {
        const { default: extract } = await import('png-chunks-extract');
        const moving = await realApng(60, 90, [[200, 0, 0], [0, 200, 0]]);
        const avatar = await createCharacter('Bare', moving, { x: 0, y: 0, width: 40, height: 60 });
        expect((await post('/api/characters/merge-attributes', { avatar, data: { description: 'kept' } })).status).toBe(200);
        const before = await (await post('/api/characters/get', { avatar_url: avatar })).json();
        expect(before.thumbnail_still).toBeTruthy();

        expect((await post('/api/characters/remove-avatar', { avatar_url: avatar })).status).toBe(200);

        const after = await (await post('/api/characters/get', { avatar_url: avatar })).json();
        expect(after.thumbnail).toBeNull();
        expect(after.thumbnail_still).toBeUndefined();
        expect(after.data.extensions.avatar_crop).toBeUndefined();
        expect(after.data.description).toBe('kept');
        expect(after.data.name).toBe('Bare');
        const entity = await user.store.lib.entity(codes.TYPE.character, avatar);
        expect(entity?.hashes.map(h => h.which).filter(w => w === codes.HASH.avatarIdentity || w === codes.HASH.animated)).toEqual([]);
        const { avatarFile } = await import('../src/character-avatars.js');
        expect(fs.existsSync(avatarFile(user.directories, avatar))).toBe(false);
        expect(await exportedImage(avatar)).toEqual(extract(new Uint8Array(fs.readFileSync(DEFAULT_IMAGE))));
        expect((await post('/api/characters/remove-avatar', { avatar_url: avatar })).status).toBe(200);
        expect((await post('/api/characters/remove-avatar', { avatar_url: 'Missing.png' })).status).toBe(404);
    });

    test('create without an upload writes no avatar file', async () => {
        const form = new FormData();
        form.set('ch_name', 'Blank');
        const avatar = (await (await fetch(`${baseUrl}/api/characters/create`, { method: 'POST', body: form })).text()).trim();
        const character = await (await post('/api/characters/get', { avatar_url: avatar })).json();
        expect(character.thumbnail).toBeNull();
        const { avatarFile } = await import('../src/character-avatars.js');
        expect(fs.existsSync(avatarFile(user.directories, avatar))).toBe(false);

        const form2 = new FormData();
        form2.set('avatar_url', avatar);
        form2.set('avatar', new Blob([png]), 'upload');
        expect((await fetch(`${baseUrl}/api/characters/edit-avatar`, { method: 'POST', body: form2 })).status).toBe(200);
        expect((await (await post('/api/characters/get', { avatar_url: avatar })).json()).thumbnail).toBe(urls.stillUrl(identity.stillHash(png), 'avatar'));
    });
});

describe('/api/images', () => {
    test.each(['Alice #1', '100%23 # literal', 'spaces and ünicode'])('upload and delete round-trip folder name %s', async folder => {
        const saved = await (await post('/api/images/upload', { image: png.toString('base64'), format: 'png', ch_name: folder, filename: 'bg%23#1' })).json();
        const rawKey = `user/images/${folder}/bg%23#1.png`;
        expect(saved.path).toBe('/' + rawKey.split('/').map(encodeURIComponent).join('/'));
        expect((await get(saved.path)).bytes.equals(png)).toBe(true);
        expect((await user.store.lib.ids(codes.TYPE.userImage, [rawKey]))[0]).not.toBeNull();
        const { DataMaidService } = await import('../src/endpoints/data-maid.js');
        fs.writeFileSync(path.join(user.directories.groupChats, 'image-reference.jsonl'), JSON.stringify({ extra: { media: [{ url: saved.path }] } }));
        expect((await new DataMaidService('u', user.directories).generateReport()).images).not.toContain(path.join(user.root, rawKey));
        expect((await post('/api/images/delete', { path: saved.path })).status).toBe(200);
        expect(fs.existsSync(path.join(user.root, rawKey))).toBe(false);
        expect((await user.store.lib.ids(codes.TYPE.userImage, [rawKey]))[0]).toBeNull();
    });

    test('upload creates a userImage entity; delete removes it', async () => {
        const saved = await (await post('/api/images/upload', { image: png.toString('base64'), format: 'png', ch_name: 'Alice', filename: 'bg' })).json();
        expect(saved.path).toBe('/user/images/Alice/bg.png');
        expect(saved.thumbnail).toBe(urls.stillUrl(identity.stillHash(png), 'avatar'));
        const bgThumbnails = await images.imageThumbnails(user.store.lib, codes.TYPE.userImage, [images.userImageKey(saved.path)], 'bg');
        const tile = /** @type {string} */ (bgThumbnails.get('user/images/Alice/bg.png')?.thumbnail);
        expect(tile).toBe(urls.stillUrl(identity.stillHash(png), 'bg'));
        expect((await get(tile)).status).toBe(200);
        expect((await post('/api/images/delete', { path: saved.path })).status).toBe(200);
        expect((await user.store.lib.ids(codes.TYPE.userImage, ['user/images/Alice/bg.png']))[0]).toBeNull();
    });

    test('crop and get-crop set and read an upload crop', async () => {
        const saved = await (await post('/api/images/upload', { image: png.toString('base64'), format: 'png', ch_name: '7', filename: 'group' })).json();
        expect(await (await post('/api/images/get-crop', { path: saved.path })).json()).toEqual({ crop: null });
        const crop = { x: 10, y: 10, width: 100, height: 150 };
        const cropped = await (await post('/api/images/crop', { path: saved.path, crop })).json();
        expect(cropped.thumbnail).toBe(urls.stillUrl(identity.stillHash(png), 'avatar', crop));
        expect(await (await post('/api/images/get-crop', { path: saved.path })).json()).toEqual({ crop });
        expect((await get(cropped.thumbnail)).status).toBe(200);
        expect((await post('/api/images/crop', { path: '../escape.png', crop })).status).toBe(400);
    });
});
