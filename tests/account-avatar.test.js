import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

import express from 'express';
import storage from 'node-persist';
import { testTmpdir } from './util/temp-run-root.js';

/** @type {string} */
let dataRoot;
/** @type {import('node:http').Server} */
let server;
let base = '';
/** @type {typeof import('../src/user-stores.js')} */
let stores;
/** @type {typeof import('../src/users.js')} */
let users;
/** @type {typeof import('../src/image-identity.js')} */
let identity;

/**
 * @param {number} w
 * @param {number} h
 */
async function png(w, h) {
    const { Jimp } = await import('../src/jimp.js');
    return Buffer.from(await new Jimp({ width: w, height: h, color: 0x3366ccff }).getBuffer('image/png'));
}

/**
 * @param {Buffer} image
 */
const dataUrl = image => `data:image/png;base64,${image.toString('base64')}`;

/**
 * @param {string} handle
 * @param {{ admin?: boolean }} [options]
 */
async function account(handle, { admin = false } = {}) {
    await storage.setItem(users.toKey(handle), { handle, name: handle, created: Date.now(), password: '', salt: '', enabled: true, admin });
    for (const dir of Object.values(users.getUserDirectories(handle))) fs.mkdirSync(dir, { recursive: true });
}

/**
 * @param {string} as
 * @param {string} url
 * @param {object} [body]
 */
const post = (as, url, body = {}) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-as': as }, body: JSON.stringify(body) });

/**
 * @param {string} as
 * @param {string} url
 */
async function get(as, url) {
    const response = await fetch(base + url, { headers: as ? { 'x-as': as } : {} });
    return { status: response.status, type: response.headers.get('content-type'), bytes: Buffer.from(await response.arrayBuffer()) };
}

/**
 * @param {string} as
 */
async function me(as) {
    return /** @type {import('../src/users.js').UserViewModel} */ (await (await fetch(`${base}/api/users/me`, { headers: { 'x-as': as } })).json());
}

beforeAll(async () => {
    stores = await import('../src/user-stores.js');
    const engine = (await import('../engine/load.js')).loadEngine().binding;
    stores.setStoreEngine(() => engine);
    dataRoot = fs.mkdtempSync(path.join(testTmpdir(), 'account-avatar-'));
    globalThis.DATA_ROOT = dataRoot;
    await storage.init({ dir: path.join(dataRoot, '_storage'), ttl: false, expiredInterval: 0 });
    users = await import('../src/users.js');
    identity = await import('../src/image-identity.js');
    const app = express();
    app.use(express.json({ limit: '50mb' }));
    app.use(async (/** @type {any} */ req, _res, next) => {
        const handle = req.headers['x-as'];
        const profile = typeof handle === 'string' ? await storage.getItem(users.toKey(handle)) : null;
        if (profile) req.user = { profile, directories: users.getUserDirectories(handle) };
        next();
    });
    app.use('/api/users', (await import('../src/endpoints/users-public.js')).router);
    app.use('/api/users', (/** @type {any} */ req, res, next) => (req.user ? next() : res.sendStatus(403)));
    app.use('/api/users', (await import('../src/endpoints/users-private.js')).router);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
    await account('alice');
    await account('bob');
    await account('root', { admin: true });
});

afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    await stores.closeUserStores();
    fs.rmSync(dataRoot, { recursive: true, force: true });
});

describe('/api/users avatar', () => {
    test('change-avatar keeps the original; change-avatar-crop sets the 120x120 thumbnail crop', async () => {
        const image = await png(300, 200);
        expect((await post('alice', '/api/users/change-avatar', { handle: 'alice', avatar: dataUrl(image) })).status).toBe(204);

        const uploaded = await me('alice');
        const hex = identity.stillHash(image);
        expect(uploaded.avatar).toBe(`/api/users/avatar/alice/s${hex}.c120x120.full.webp`);
        expect(uploaded.avatar_custom).toBe(true);
        expect(uploaded.avatar_crop).toBeNull();
        expect(fs.readFileSync(path.join(users.getUserDirectories('alice').user, 'account-avatar.png')).equals(image)).toBe(true);

        const shown = await get('', uploaded.avatar);
        expect(shown.status).toBe(200);
        expect(shown.type).toBe('image/webp');
        const { Jimp } = await import('../src/jimp.js');
        const decoded = await Jimp.read(shown.bytes);
        expect([decoded.bitmap.width, decoded.bitmap.height]).toEqual([120, 120]);

        const crop = { x: 10, y: 20, width: 100, height: 100 };
        const cropped = await post('alice', '/api/users/change-avatar-crop', { handle: 'alice', crop });
        expect(cropped.status).toBe(200);
        const view = await cropped.json();
        expect(view.avatar).toBe(`/api/users/avatar/alice/s${hex}.c120x120.10-20-100-100.webp`);
        expect(view.avatar_crop).toEqual(crop);
        expect((await me('alice')).avatar).toBe(view.avatar);
        expect((await get('', view.avatar)).status).toBe(200);
        expect((await get('', uploaded.avatar)).status).toBe(404);
        expect((await get('', `/api/users/avatar/alice/s${hex}.c120x180.full.webp`)).status).toBe(404);

        const cleared = await (await post('alice', '/api/users/change-avatar-crop', { handle: 'alice', crop: null })).json();
        expect(cleared.avatar).toBe(uploaded.avatar);
        expect(cleared.avatar_crop).toBeNull();
    });

    test('avatar-original: 403 except for the account and admins', async () => {
        const image = await png(64, 64);
        await post('bob', '/api/users/change-avatar', { handle: 'bob', avatar: dataUrl(image) });
        expect((await get('bob', '/api/users/avatar-original/bob')).bytes.equals(image)).toBe(true);
        expect((await get('root', '/api/users/avatar-original/bob')).status).toBe(200);
        expect((await get('alice', '/api/users/avatar-original/bob')).status).toBe(403);
        expect((await post('alice', '/api/users/change-avatar-crop', { handle: 'bob', crop: null })).status).toBe(403);
    });

    test('change-avatar: a new upload clears avatar_crop, an empty avatar removes account-avatar.png', async () => {
        await post('alice', '/api/users/change-avatar', { handle: 'alice', avatar: dataUrl(await png(300, 200)) });
        await post('alice', '/api/users/change-avatar-crop', { handle: 'alice', crop: { x: 0, y: 0, width: 50, height: 50 } });
        await post('alice', '/api/users/change-avatar', { handle: 'alice', avatar: dataUrl(await png(80, 80)) });
        expect((await me('alice')).avatar_crop).toBeNull();

        expect((await post('alice', '/api/users/change-avatar', { handle: 'alice', avatar: '' })).status).toBe(204);
        const removed = await me('alice');
        expect(removed.avatar_custom).toBe(false);
        expect(removed.avatar).toBe('/img/default-user.png');
        expect(fs.existsSync(path.join(users.getUserDirectories('alice').user, 'account-avatar.png'))).toBe(false);
        expect((await post('alice', '/api/users/change-avatar-crop', { handle: 'alice', crop: null })).status).toBe(404);
    });

    test('list: moves a data URL avatar from storage to the account image, uncropped', async () => {
        await account('carol');
        const image = await png(90, 90);
        await storage.setItem(users.toAvatarKey('carol'), dataUrl(image));

        const listed = /** @type {import('../src/users.js').UserViewModel[]} */ (await (await post('', '/api/users/list')).json()).find(u => u.handle === 'carol');
        expect(listed?.avatar).toBe(`/api/users/avatar/carol/s${identity.stillHash(image)}.c120x120.full.webp`);
        expect(listed?.avatar_custom).toBe(true);
        expect(await storage.getItem(users.toAvatarKey('carol'))).toBeUndefined();
        expect((await get('', String(listed?.avatar))).status).toBe(200);
    });

    test('me: shows whom the user plays, uncropped, without an account avatar', async () => {
        await account('dave');
        const directories = users.getUserDirectories('dave');
        const image = await png(40, 60);
        const store = await stores.userStore(directories, 'dave');
        const { characterIn, writeCardWithImage } = await import('./converted-user.fixture.js');
        await writeCardWithImage({ directories, store }, 'face.png', JSON.stringify({ name: 'Face', data: { name: 'Face' } }), image);
        const { openSettingsDocument } = await import('../src/settings-document.js');
        const { settingsDocumentOf } = await import('../src/settings-documents.js');
        await openSettingsDocument(directories, 'dave');
        await settingsDocumentOf(directories).statePlace({ level: 'user' }, { set: { persona: await characterIn(store, 'face.png') } }, { actor: null });

        const shown = await me('dave');
        expect(shown.avatar).toBe(`/api/users/avatar/dave/s${identity.stillHash(image)}.c120x120.full.webp`);
        expect(shown.avatar_custom).toBe(false);
        expect(shown.avatar_crop).toBeNull();
        expect((await get('', shown.avatar)).status).toBe(200);
    });

    test('avatar: 404 for an unknown account', async () => {
        expect((await get('', '/api/users/avatar/nobody/s0000000000000000000000000000000000000000000000000000000000000000.c120x120.full.webp')).status).toBe(404);
    });
});
