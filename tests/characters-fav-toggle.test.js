/* global BigInt */
import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {import('node:http').Server} */
let server;
let baseUrl;

beforeAll(async () => {
    const { router } = await import('../src/endpoints/characters.js');

    const express = (await import('express')).default;
    const app = express();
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

afterAll(() => new Promise(resolve => server.close(resolve)));

beforeEach(async () => {
    user = await (await import('./converted-user.fixture.js')).emptyUser('st-characters-fav-toggle-test-');
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(() => user.close());

/** @returns {Promise<{ status: number, body: any }>} */
async function fav(body) {
    const response = await fetch(`${baseUrl}/api/characters/fav`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    const text = await response.text();
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { /* not JSON */ }
    return { status: response.status, body: parsed };
}

/**
 * @param {string} avatar
 * @param {boolean} isFav
 */
async function seedCharacter(avatar, isFav) {
    const name = avatar.replace(/\.png$/, '');
    const cardJson = JSON.stringify({
        name,
        fav: isFav,
        data: { name, tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: isFav, world: '' } },
    });
    return String((await user.store.lib.writeCard({ avatar }, cardJson)).id);
}

/** @param {string} avatar */
const storedFav = async id => (await user.store.lib.character(BigInt(id)))?.fav;

describe('POST /api/characters/fav toggle', () => {
    test('toggles the stored value and returns it', async () => {
        const id = await seedCharacter('A.png', false);

        const first = await fav({ id, toggle: true });
        expect(first).toEqual({ status: 200, body: { fav: true } });
        expect(await storedFav(id)).toBeTruthy();

        const second = await fav({ id, toggle: true });
        expect(second).toEqual({ status: 200, body: { fav: false } });
        expect(await storedFav(id)).toBeFalsy();
    });

    test('returns 404 for an id without a character', async () => {
        const result = await fav({ id: '99999', toggle: true });
        expect(result.status).toBe(404);
    });

});
