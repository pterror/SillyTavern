import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const originalCwd = process.cwd();
/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;
/** @type {typeof import('../src/character-card-parser.js')} */
let cardParser;
/** @type {import('node:http').Server} */
let server;
let baseUrl;

beforeAll(async () => {

    fixture = await import('./converted-user.fixture.js');
    cardParser = await import('../src/character-card-parser.js');
    const { router } = await import('../src/endpoints/characters.js');

    const express = (await import('express')).default;
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        req.user = user.user;
        next();
    });
    app.use('/api/characters', router);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
});

afterAll(() => new Promise(resolve => server.close(resolve)));

beforeEach(async () => {
    user = await fixture.emptyUser('st-query-hidden-count-test-');
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(() => user.close());

/**
 * @param {string} avatar
 * @param {{ name?: string, fav?: boolean, file?: boolean }} [options]
 */
async function seedCharacter(avatar, { name = avatar.replace(/\.png$/, ''), fav = false, file = false } = {}) {
    const card = JSON.stringify({
        name, fav, spec: 'chara_card_v2', spec_version: '2.0',
        data: {
            name, description: '', personality: '', scenario: '', first_mes: '', mes_example: '',
            tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav, world: '' },
        },
    });
    if (file) {
        const image = await fs.promises.readFile(path.join(originalCwd, '..', 'public', 'img', 'ai4.png'));
        await fixture.writeCardWithImage(user, avatar, card, cardParser.write(image, card));
        return;
    }
    await user.store.lib.writeCard({ avatar }, card);
}

/** @param {object} body */
async function queryJson(body) {
    const response = await fetch(`${baseUrl}/api/characters/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
    return response.json();
}

async function seedLibrary() {
    for (const [avatar, fav] of [['A.png', true], ['B.png', true], ['C.png', false], ['D.png', false], ['E.png', false]]) {
        await seedCharacter(avatar, { fav });
    }
    await fixture.writeHistory(user.store.lib, { name: 'h1', fav: true });
    await fixture.writeHistory(user.store.lib, { name: 'h2' });
}

const NAME_ASC = { field: 'name', order: 'asc' };

describe('POST /api/characters/query include: [\'hidden\']', () => {
    test('counts all entities minus the page rows in JSON', async () => {
        await seedLibrary();
        for (const [page, rows, hidden] of [[1, 2, 5], [2, 1, 6], [3, 0, 7]]) {
            const withHistories = await queryJson({ filter: { fav: true, lists: ['characters', 'histories'] }, sort: NAME_ASC, page, pageSize: 2, include: ['rows', 'hidden'] });
            expect(withHistories.rows).toHaveLength(rows);
            expect(withHistories).toMatchObject({ hidden });
            expect(withHistories.total).toBeUndefined();
        }
        for (const [page, hidden] of [[1, 4], [2, 4]]) {
            const charactersOnly = await queryJson({ filter: { fav: true }, sort: NAME_ASC, page, pageSize: 1, include: ['rows', 'total', 'hidden'] });
            expect(charactersOnly).toMatchObject({ total: 2, hidden });
        }
        const unfiltered = await queryJson({ filter: { lists: ['characters', 'histories'] }, sort: NAME_ASC, page: 1, pageSize: 2, include: ['rows', 'total', 'hidden'] });
        expect(unfiltered).toMatchObject({ total: 7, hidden: 5 });
        const noRows = await queryJson({ filter: { fav: true, lists: ['characters', 'histories'] }, sort: NAME_ASC, page: 1, pageSize: 2, include: ['total', 'hidden'] });
        expect(noRows).toMatchObject({ total: 3, hidden: 7 });

        const without = await queryJson({ filter: { fav: true, lists: ['characters', 'histories'] }, sort: NAME_ASC, page: 1, pageSize: 1, include: ['rows', 'total'] });
        expect(without).not.toHaveProperty('hidden');
    }, 30000);

    test('is exact on a search-sorted page', async () => {
        for (let i = 0; i < 20; i++) {
            await seedCharacter(`v${String(i).padStart(2, '0')}.png`, { name: `Vampire ${i}`, file: true });
        }
        await seedCharacter('Human.png', { name: 'Human', file: true });
        const body = { filter: { search: 'vampire', lists: ['characters', 'histories'] }, sort: { field: 'search' }, page: 1, pageSize: 2, include: ['rows', 'total', 'hidden'] };

        const queryPage = await queryJson(body);

        expect(queryPage.total).toBe(20);
        expect(queryPage.rows).toHaveLength(2);
        expect(queryPage.hidden).toBe(19);
    }, 30000);
});
