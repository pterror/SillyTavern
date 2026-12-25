/* global BigInt */
import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { newSessionKey } from '../src/chat-engine.js';
import { SESSION_HEADER } from '../src/request-session.js';
import { testTmpdir } from './util/temp-run-root.js';

const originalCwd = process.cwd();

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;
/** @type {import('node:http').Server} */
let server;
let baseUrl;


const MISSING = Symbol('missing');

const FAV_CASES = [
    ['true', true, true],
    ['false', false, false],
    ['"true"', 'true', true],
    ['"false"', 'false', false],
    ['1', 1, true],
    ['0', 0, false],
    ['null', null, false],
    ['missing', MISSING, false],
    ['"yes"', 'yes', false],
];
const PRESENT_FAV_CASES = FAV_CASES.filter(([, value]) => value !== MISSING);

/**
 * @param {object} target
 * @param {unknown} value
 * @returns {object}
 */
function withFav(target, value) {
    if (value !== MISSING) target.fav = value;
    return target;
}

beforeAll(async () => {

    fixture = await import('./converted-user.fixture.js');
    const { router } = await import('../src/endpoints/characters.js');

    process.chdir(path.resolve(originalCwd, '..'));

    const express = (await import('express')).default;
    const multer = (await import('multer')).default;
    const app = express();
    const uploadsDir = fs.mkdtempSync(path.join(testTmpdir(), 'st-fav-normalize-characters-uploads-'));
    app.use(multer({ dest: uploadsDir }).single('avatar'));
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
    user = await fixture.emptyUser('st-fav-normalize-characters-test-');
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(() => user.close());

async function postJson(urlPath, body) {
    return fetch(`${baseUrl}${urlPath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
}

/**
 * @param {string} id
 * @returns {Promise<{ fav: number, shallow: any, card: any }>}
 */
async function readCharacterRow(id) {
    const { lib } = user.store;
    const character = BigInt(id);
    const [row] = await lib.rows([character]);
    const [card] = await lib.cards([character]);
    return { fav: (await lib.character(character))?.fav ? 1 : 0, shallow: row?.item, card };
}

/** @param {string} id */
async function storedFav(id) {
    const row = await readCharacterRow(id);
    return { fav: row.fav, shallowFav: row.shallow.fav, shallowExtensionsFav: row.shallow.data.extensions.fav };
}

/**
 * @param {boolean} expected
 * @returns {Awaited<ReturnType<typeof storedFav>>}
 */
function storedFavFor(expected) {
    return { fav: expected ? 1 : 0, shallowFav: expected, shallowExtensionsFav: expected };
}

/** @param {string} id */
async function cardJsonFavKeys(id) {
    const { card } = await readCharacterRow(id);
    return {
        topLevel: Object.prototype.hasOwnProperty.call(card, 'fav'),
        extensions: Object.prototype.hasOwnProperty.call(card.data?.extensions ?? {}, 'fav'),
    };
}

/** @param {object} overrides */
function cardJson(overrides = {}) {
    return JSON.stringify({
        name: 'Bob',
        create_date: '2024-01-01T00:00:00.000Z',
        data: { name: 'Bob', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { world: '' } },
        ...overrides,
    });
}

/** @param {unknown} value */
function cardWithFav(value) {
    const card = JSON.parse(cardJson());
    if (value !== MISSING) {
        card.fav = value;
        card.data.extensions.fav = value;
    }
    return JSON.stringify(card);
}

/**
 * @param {unknown} value
 * @returns {Promise<string>}
 */
async function createCharacter(value) {
    const response = await postJson('/api/characters/create', withFav({ ch_name: 'Zorkmid', file_name: 'Zorkmid', description: 'd' }, value));
    expect(response.status).toBe(200);
    return (await response.json()).character;
}

/**
 * @param {unknown} value
 * @returns {Promise<string>}
 */
async function writeBob(value) {
    return String((await user.store.lib.writeCard({ avatar: 'Bob.png' }, cardWithFav(value))).id);
}

describe('character fav writers', () => {
    test.each(FAV_CASES)('writeCard, new row: %s', async (_label, value, expected) => {
        const id = await writeBob(value);
        expect(await storedFav(id)).toEqual(storedFavFor(expected));
    });

    test.each([[true, 'false'], [false, 'true']])('writeCard keeps an existing row\'s column (%p) over the card (%p)', async (existing, cardValue) => {
        const id = await writeBob(existing);
        await user.store.lib.writeCard(BigInt(id), cardWithFav(cardValue));
        expect(await storedFav(id)).toEqual(storedFavFor(existing));
    });

    test.each(FAV_CASES)('POST /fav: %s', async (_label, value, expected) => {
        const id = await writeBob(!expected);
        const response = await postJson('/api/characters/fav', withFav({ id }, value));
        expect(response.status).toBe(200);
        expect(await storedFav(id)).toEqual(storedFavFor(expected));
    });

    test.each(FAV_CASES)('POST /create: %s', async (_label, value, expected) => {
        const id = await createCharacter(value);
        expect(await storedFav(id)).toEqual(storedFavFor(expected));
    });

    test.each(PRESENT_FAV_CASES)('POST /merge-attributes: %s', async (_label, value, expected) => {
        const id = await createCharacter(!expected);
        const response = await postJson('/api/characters/merge-attributes', { character: id, fav: value });
        expect(response.status).toBe(200);
        expect(await storedFav(id)).toEqual(storedFavFor(expected));
    });

    test('POST /create stores the row and fav before an open batch import ends', async () => {
        expect((await postJson('/api/characters/metadata/batch-import/begin', {})).status).toBe(204);
        /** @type {string} */
        let id;
        try {
            id = await createCharacter(true);
            expect(await storedFav(id)).toEqual(storedFavFor(true));
        } finally {
            await postJson('/api/characters/metadata/batch-import/end', {});
        }
        expect(await storedFav(id)).toEqual(storedFavFor(true));
    });
});

describe('stored card', () => {
    test.each(FAV_CASES)('omits fav after POST /create: %s', async (_label, value) => {
        const id = await createCharacter(value);
        expect(await cardJsonFavKeys(id)).toEqual({ topLevel: false, extensions: false });
    });

    test.each(PRESENT_FAV_CASES)('omits fav after POST /merge-attributes: %s', async (_label, value) => {
        const id = await createCharacter(false);
        const response = await postJson('/api/characters/merge-attributes', { character: id, fav: value, data: { extensions: { fav: value } } });
        expect(response.status).toBe(200);
        expect(await cardJsonFavKeys(id)).toEqual({ topLevel: false, extensions: false });
    });

    test.each(FAV_CASES)('omits fav after POST /fav: %s', async (_label, value) => {
        const id = await createCharacter(false);
        const response = await postJson('/api/characters/fav', withFav({ id }, value));
        expect(response.status).toBe(200);
        expect(await cardJsonFavKeys(id)).toEqual({ topLevel: false, extensions: false });
    });
});

describe('card-sending routes', () => {
    test.each(FAV_CASES)('send both fav fields as the column boolean for %s', async (_label, value, expected) => {
        const id = await createCharacter(value);

        /** @type {[string, any][]} */
        const sent = [];

        for (const filter of [{}, { search: 'zorkmid' }]) {
            const { rows } = await (await postJson('/api/characters/query', { filter, page: 1, pageSize: 10 })).json();
            sent.push([`/query ${JSON.stringify(filter)}`, rows.find(r => r.item.id === id)?.item]);
        }
        sent.push(['/batch', (await (await postJson('/api/characters/batch', { ids: [id] })).json())[0].item]);
        sent.push(['/batch full', (await (await postJson('/api/characters/batch', { ids: [id], full: true })).json())[0]]);
        sent.push(['/get', await (await postJson('/api/characters/get', { character: id })).json()]);

        const formData = new FormData();
        formData.append('avatar', new Blob([JSON.stringify({ name: 'Zorkmid', description: 'reimported' })], { type: 'application/json' }), 'zorkmid.json');
        formData.append('file_type', 'json');
        formData.append('over', id);
        const imported = await (await fetch(`${baseUrl}/api/characters/import`, { method: 'POST', headers: { [SESSION_HEADER]: newSessionKey() }, body: formData })).json();
        sent.push(['/import', imported.card]);

        expect(sent.map(([route, record]) => [route, record?.fav, record?.data?.extensions?.fav]))
            .toEqual(sent.map(([route]) => [route, expected, expected]));
    }, 30000);
});
