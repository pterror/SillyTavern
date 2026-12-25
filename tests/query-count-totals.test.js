/* global BigInt */
import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

/** @type {import('express').Router} */
let router;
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

    ({ router } = await import('../src/endpoints/characters.js'));
    fixture = await import('./converted-user.fixture.js');
    cardParser = await import('../src/character-card-parser.js');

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
    user = await fixture.emptyUser('st-query-count-totals-test-');
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(() => user.close());

/**
 * @param {string} name
 * @param {boolean} fav
 */
function cardFor(name, fav) {
    return {
        name, fav, spec: 'chara_card_v2', spec_version: '2.0',
        data: { name, description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav, world: '' } },
    };
}

/** @type {Map<string, string>} what a test calls a character, history or lorebook: its id */
const IDS = new Map();
const namesOf = (/** @type {string[]} */ ids) => ids.map(id => [...IDS].find(([, known]) => known === id)?.[0]);

/** `filter` with ids in place of names. */
const byId = filter => ({
    ...filter,
    ...(filter.ids ? { ids: filter.ids.map(name => IDS.get(name)) } : {}),
    ...(filter.excludeIds ? { excludeIds: filter.excludeIds.map(name => IDS.get(name) ?? '99999') } : {}),
    ...(filter.world ? { world: IDS.get(filter.world) } : {}),
});

async function seedCharacter(id, fav = false, world = '') {
    const card = cardFor(id.replace(/\.png$/, ''), fav);
    card.data.extensions.world = world;
    IDS.set(id, String((await user.store.lib.writeCard({ avatar: id }, JSON.stringify(card), { fav })).id));
}

async function seedCharacterWithFile(id, name) {
    const baseImage = await fs.promises.readFile(path.join(process.cwd(), '..', 'public', 'img', 'ai4.png'));
    const card = JSON.stringify(cardFor(name, false));
    await fixture.writeCardWithImage(user, id, card, cardParser.write(baseImage, card));
}

async function seedHistory(name, fav = false) {
    IDS.set(name, await fixture.writeHistory(user.store.lib, { name, fav }));
}

/** @param {string[]} ids */
async function saveTags(ids) {
    for (const id of ids) await user.store.lib.tags.create({ id, name: `name-${id}` });
}

async function assign(id, tagId) {
    expect((await user.store.lib.tags.assign(BigInt(IDS.get(id)), tagId)).result).toBe('ok');
}

const LIBRARY = [
    { id: 'a.png', history: false, fav: true, tags: ['t1', 't2'] },
    { id: 'b.png', history: false, fav: false, tags: ['t1'] },
    { id: 'c.png', history: false, fav: true, tags: [] },
    { id: 'd.png', history: false, fav: false, tags: ['t2'] },
    { id: 'e.png', history: false, fav: false, tags: ['t1'] },
    { id: 'w.png', history: false, fav: false, tags: ['t1'], world: 'lore' },
    { id: 'ga', history: true, fav: true, tags: ['t1'] },
    { id: 'gb', history: true, fav: false, tags: ['t2'] },
    { id: 'gc', history: true, fav: false, tags: [] },
];

async function seedLibrary() {
    await saveTags(['t1', 't2', 't3']);
    await seedCharacter('a.png', true);
    await seedCharacter('b.png');
    await seedCharacter('c.png', true);
    await seedCharacter('d.png');
    await seedCharacter('e.png');
    await user.store.lib.books.write('lore', { name: 'lore', entries: {} });
    IDS.set('lore', String((await user.store.lib.books.find('lore')).id));
    await seedCharacter('w.png', false, 'lore');
    await seedHistory('ga', true);
    await seedHistory('gb');
    await seedHistory('gc');
    for (const id of ['a.png', 'b.png', 'e.png', 'w.png', 'ga']) await assign(id, 't1');
    for (const id of ['a.png', 'd.png', 'gb']) await assign(id, 't2');
}

async function postJson(body) {
    return fetch(`${baseUrl}/api/characters/query`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

async function jsonTotal(filter) {
    const response = await postJson({ filter: byId(filter), sort: { field: 'name', order: 'asc' }, page: 1, pageSize: 2, include: ['rows', 'total'] });
    expect(response.status).toBe(200);
    return (await response.json()).total;
}

async function binaryTotal(filter) {
    const response = await postJson({ filter: byId(filter), sort: { field: 'name', order: 'asc' }, page: 1, pageSize: 2, include: ['hashes', 'total'] });
    expect(response.status).toBe(200);
    const view = new DataView(await response.arrayBuffer());
    const flags = view.getUint8(0);
    expect(flags & 0b01).toBe(0b01);
    return { total: view.getFloat64(1 + 8, true), approx: (flags & 0b10) !== 0 };
}

/**
 * @param {{ tags?: { include?: string[], exclude?: string[], mode?: string }, fav?: boolean, lists?: string[], world?: string, excludeIds?: string[] }} filter
 */
function modelTotal(filter) {
    const include = (filter.tags?.include ?? []).filter(Boolean);
    const exclude = (filter.tags?.exclude ?? []).filter(Boolean);
    return LIBRARY.filter(e => (filter.lists?.includes('histories') || !e.history)
        && (filter.fav === undefined || e.fav === filter.fav)
        && (include.length === 0 || (filter.tags?.mode === 'or' ? include.some(t => e.tags.includes(t)) : include.every(t => e.tags.includes(t))))
        && !exclude.some(t => e.tags.includes(t))
        && (filter.world === undefined || (!e.history && e.world === filter.world))
        && !(filter.excludeIds ?? []).includes(e.id)).length;
}

const COUNT_TAG_SHAPES = [
    ['no tag filter', undefined],
    ['one included tag', { include: ['t1'] }],
    ['one included tag, or mode', { include: ['t2'], mode: 'or' }],
    ['one excluded tag', { exclude: ['t1'] }],
    ['empty include and exclude lists', { include: [], exclude: [''] }],
];
const FAV_VALUES = [undefined, true, false];
const COUNT_CASES = COUNT_TAG_SHAPES.flatMap(([label, tags]) => FAV_VALUES.flatMap(fav => [undefined, ['characters', 'histories']].map(lists => ({
    label: `${label}, fav ${fav}, lists ${lists}`,
    filter: { ...(tags ? { tags } : {}), ...(fav === undefined ? {} : { fav }), ...(lists ? { lists } : {}) },
}))));

describe('POST /api/characters/query total', () => {
    test('matches modelTotal for every COUNT_CASES filter, in JSON and binary', async () => {
        await seedLibrary();
        for (const { label, filter } of COUNT_CASES) {
            const want = modelTotal(filter);
            expect({ label, total: await jsonTotal(filter) }).toEqual({ label, total: want });
            expect({ label, ...await binaryTotal(filter) }).toEqual({ label, total: want, approx: false });
        }
    });

    test('matches modelTotal after card, fav, history and tag writes', async () => {
        await seedLibrary();
        await seedCharacter('f.png', true);
        LIBRARY.push({ id: 'f.png', history: false, fav: true, tags: ['t2'] });
        await assign('f.png', 't2');
        await user.store.lib.setFav(BigInt(IDS.get('b.png')), true);
        LIBRARY.find(e => e.id === 'b.png').fav = true;
        await seedHistory('gd', true);
        LIBRARY.push({ id: 'gd', history: true, fav: true, tags: ['t1'] });
        await assign('gd', 't1');
        expect((await user.store.lib.tags.unassign(BigInt(IDS.get('e.png')), 't1'))).toBe('ok');
        LIBRARY.find(e => e.id === 'e.png').tags = [];
        try {
            for (const { label, filter } of COUNT_CASES) {
                expect({ label, total: await jsonTotal(filter) }).toEqual({ label, total: modelTotal(filter) });
            }
        } finally {
            LIBRARY.splice(LIBRARY.findIndex(e => e.id === 'f.png'), 1);
            LIBRARY.splice(LIBRARY.findIndex(e => e.id === 'gd'), 1);
            LIBRARY.find(e => e.id === 'b.png').fav = false;
            LIBRARY.find(e => e.id === 'e.png').tags = ['t1'];
        }
    });

    test.each([
        ['two included tags', { tags: { include: ['t1', 't2'] } }, 1, 1],
        ['a repeated included tag', { tags: { include: ['t1', 't1'] } }, 4, 5],
        ['an included and an excluded tag', { tags: { include: ['t1'], exclude: ['t2'] } }, 3, 4],
        ['two excluded tags', { tags: { exclude: ['t1', 't2'] } }, 1, 2],
        ['excludeIds', { excludeIds: ['a.png', 'ga', 'missing.png'] }, 5, 7],
        ['excludeIds with fav and one included tag', { excludeIds: ['a.png', 'ga', 'b.png'], fav: true, tags: { include: ['t1'] } }, 0, 0],
        ['world', { world: 'lore' }, 1, 4],
    ])('is exact for %s', async (_label, filter, charactersTotal, entitiesTotal) => {
        await seedLibrary();
        expect(await jsonTotal(filter)).toBe(charactersTotal);
        expect(await binaryTotal({ ...filter, lists: ['characters', 'histories'] })).toEqual({ total: entitiesTotal, approx: false });
    });

    test('sets the approx flag for or-mode tags unless every match is read', async () => {
        await seedLibrary();
        const filter = { tags: { include: ['t1', 't2'], mode: 'or' } };
        expect(await jsonTotal(filter)).toBe(modelTotal(filter));
        const binary = await binaryTotal({ ...filter, lists: ['characters', 'histories'] });
        expect(binary.approx || binary.total === modelTotal({ ...filter, lists: ['characters', 'histories'] })).toBe(true);
    });

    test('counts the existing ids of filter.ids', async () => {
        await seedLibrary();
        expect(await jsonTotal({ ids: ['a.png', 'b.png', 'ga'] })).toBe(2);
        expect(await jsonTotal({ ids: ['a.png', 'b.png', 'ga'], lists: ['characters', 'histories'] })).toBe(3);
    });
});

describe('POST /api/characters/query search total on a small set', () => {
    async function searchTotal(body, binary) {
        const response = await postJson({ ...body, include: [binary ? 'hashes' : 'rows', 'total'] });
        expect(response.status).toBe(200);
        if (!binary) return (await response.json()).total;
        const view = new DataView(await response.arrayBuffer());
        const flags = view.getUint8(0);
        const total = view.getFloat64(1 + 8, true);
        return (flags & 0b10) !== 0 ? `~${total}` : total;
    }

    test('is exact on every page and sort', async () => {
        for (let i = 0; i < 12; i++) await seedCharacterWithFile(`zephyr${i}.png`, `Zephyr ${i}`);
        for (let i = 0; i < 3; i++) await seedCharacterWithFile(`other${i}.png`, `Other ${i}`);
        const sorts = [{ field: 'search' }, { field: 'name', order: 'asc' }, { field: 'date_added', order: 'desc' }];
        for (const sort of sorts) {
            for (const lists of [['characters'], ['characters', 'histories']]) {
                for (const binary of [false, true]) {
                    for (const page of [1, 2, 3]) {
                        const total = await searchTotal({ filter: { search: 'zephyr', lists }, sort, page, pageSize: 5 }, binary);
                        expect({ sort: sort.field, lists, binary, page, total }).toEqual({ sort: sort.field, lists, binary, page, total: 12 });
                    }
                }
            }
        }
    }, 60000);
});

describe('POST /api/characters/query with filter.ids and tags.exclude', () => {
    async function query(filter) {
        const response = await postJson({ filter: byId(filter), sort: { field: 'name', order: 'asc' }, page: 1, pageSize: 50, include: ['rows', 'total'] });
        expect(response.status).toBe(200);
        const body = await response.json();
        return { total: body.total, rows: namesOf(body.rows.map(row => row.item.id)) };
    }

    test('filters ids by tags, with histories and after a tag merge', async () => {
        await seedLibrary();
        const ids = ['a.png', 'b.png', 'c.png', 'd.png', 'ga', 'gb', 'gc'];
        expect(await query({ ids, tags: { exclude: ['t2'] } })).toEqual({ total: 2, rows: ['b.png', 'c.png'] });
        expect(await query({ ids, tags: { exclude: ['t1', 't2'] } })).toEqual({ total: 1, rows: ['c.png'] });
        expect(await query({ ids, tags: { include: ['t1'], exclude: ['t2'] }, lists: ['characters', 'histories'] })).toEqual({ total: 2, rows: ['b.png', 'ga'] });
        expect(await query({ ids, tags: { exclude: ['t2'] }, lists: ['characters', 'histories'] })).toEqual({ total: 4, rows: ['b.png', 'c.png', 'ga', 'gc'] });

        expect(await user.store.lib.tags.delete('t2', 't1')).toMatchObject({ rejected: [] });
        expect(await query({ ids, tags: { exclude: ['t1'] }, lists: ['characters', 'histories'] })).toEqual({ total: 2, rows: ['c.png', 'gc'] });
        expect(await query({ ids, tags: { exclude: ['t2'] } })).toEqual({ total: 1, rows: ['c.png'] });
    });
});
