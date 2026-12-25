/* global BigInt */
import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

import { deserializeQueryHashesBinary } from '../public/scripts/query-hashes-binary.js';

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

/** @type {import('../src/users.js').UserDirectoryList} */
let directories;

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

/** @type {Map<string, bigint>} the current user's characters, by image name, and histories, by what the test calls them */
let ids = new Map();

/** @param {string} label */
function idOf(label) {
    const id = ids.get(label);
    if (id === undefined) throw new Error(`nothing seeded as ${label}`);
    return id;
}

/** @param {{ item: { id: string } }} row */
const labelOf = row => [...ids].find(([, id]) => String(id) === row.item.id)?.[0];

async function makeUser() {
    ids = new Map();
    user = await fixture.emptyUser('st-characters-query-test-');
    directories = user.directories;
    globalThis.DATA_ROOT = user.dataRoot;
    return user;
}

const otherUsers = [];

beforeEach(async () => {
    await makeUser();
});

afterEach(async () => {
    await user.close();
    for (const other of otherUsers.splice(0)) await other.close();
});

async function postJson(urlPath, body) {
    const response = await fetch(`${baseUrl}${urlPath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    return response;
}

/**
 * @param {number} seq
 */
async function characterChangesSince(seq) {
    return (await (await postJson('/api/characters/changes', { sinceSeq: seq })).json()).changes.filter(change => change.type === 'character');
}

/**
 * @param {string} avatar
 * @param {object} overrides
 */
async function seedCharacter(avatar, overrides = {}) {
    const card = {
        name: avatar.replace(/\.png$/, ''),
        fav: false,
        data: {
            name: avatar.replace(/\.png$/, ''),
            tags: [],
            creator: '',
            character_version: '',
            creator_notes: '',
            extensions: { fav: false, world: '' },
        },
        ...overrides,
    };
    ids.set(avatar, (await user.store.lib.writeCard({ avatar }, JSON.stringify(card))).id);
}

/**
 * @param {string} avatar
 * @param {object} data
 */
async function seedStoredCharacter(avatar, data = {}) {
    const name = avatar.replace(/\.png$/, '');
    const cardData = {
        name, description: '', personality: '', scenario: '', first_mes: '', mes_example: '',
        tags: [], creator: '', character_version: '', creator_notes: '',
        extensions: { world: '' },
        ...data,
    };
    const card = {
        name: cardData.name,
        description: cardData.description,
        personality: cardData.personality,
        scenario: cardData.scenario,
        first_mes: cardData.first_mes,
        mes_example: cardData.mes_example,
        tags: cardData.tags,
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: cardData,
    };
    ids.set(avatar, (await user.store.lib.writeCard({ avatar }, JSON.stringify(card))).id);
}

/**
 * @param {string} avatar
 * @param {object} overrides
 */
async function seedCharacterWithFile(avatar, overrides = {}) {
    const baseImage = await fs.promises.readFile(path.join(process.cwd(), '..', 'public', 'img', 'ai4.png'));
    const name = avatar.replace(/\.png$/, '');
    const card = {
        name,
        fav: false,
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: {
            name,
            description: '', personality: '', scenario: '', first_mes: '', mes_example: '',
            tags: [], creator: '', character_version: '', creator_notes: '',
            extensions: { fav: false, world: '' },
        },
        ...overrides,
    };
    const buffer = cardParser.write(baseImage, JSON.stringify(card));
    await fixture.writeCardWithImage(user, avatar, JSON.stringify(card), buffer);
    ids.set(avatar, BigInt(await fixture.characterIn(user.store, avatar)));
}

/**
 * @param {string} label
 * @param {string[]} tagIds
 */
async function assignTags(label, tagIds) {
    const { tags } = user.store.lib;
    for (const tagId of tagIds) {
        await tags.create({ id: tagId, name: tagId });
        expect((await tags.assign(idOf(label), tagId)).result).toBe('ok');
    }
}

/**
 * @param {string} label
 * @param {{ name?: string, fav?: boolean }} [overrides]
 */
async function seedHistory(label, overrides = {}) {
    ids.set(label, BigInt(await fixture.writeHistory(user.store.lib, { name: label, ...overrides })));
}

/** @param {string} label */
const bin = label => user.store.lib.store.commit([{ kind: 'binned', entity: idOf(label), time: Date.now() }]);

describe('POST /api/characters/query - filter.lists', () => {
    test('lists only characters without filter.lists', async () => {
        await seedCharacter('Alice.png');
        await seedHistory('g1');

        const response = await postJson('/api/characters/query', { page: 1, pageSize: 10 });
        const body = await response.json();
        expect(body.total).toBe(1);
        expect(body.rows).toEqual([{ type: 'character', item: expect.objectContaining({ id: String(idOf('Alice.png')), avatar: 'Alice.png' }) }]);
    });

    test('merges characters and histories into one {type, item}[] page, sorted by name together', async () => {
        await seedCharacter('Zebra.png', { name: 'Zebra', data: { name: 'Zebra', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        await seedHistory('g1', { name: 'Middle History' });
        await seedCharacter('Apple.png', { name: 'Apple', data: { name: 'Apple', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });

        const response = await postJson('/api/characters/query', { filter: { lists: ['characters', 'histories'] }, sort: { field: 'name', order: 'asc' }, page: 1, pageSize: 10 });
        expect(response.status).toBe(200);
        const body = await response.json();
        expect(body.total).toBe(3);
        expect(body.rows.map(r => [r.type, r.item.name])).toEqual([
            ['character', 'Apple'],
            ['history', 'Middle History'],
            ['character', 'Zebra'],
        ]);
        expect(labelOf(body.rows[1])).toBe('g1');
        expect(typeof body.rows[1].item.date_added).toBe('number');
    });

    test('orders characters and histories together by seeded random', async () => {
        for (let i = 0; i < 4; i++) {
            await seedCharacter(`Char${i}.png`, { name: `Char${i}`, data: { name: `Char${i}`, tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        }
        for (let i = 0; i < 4; i++) {
            await seedHistory(`History${i}`, { name: `History${i}` });
        }

        const first = await (await postJson('/api/characters/query', { filter: { lists: ['characters', 'histories'] }, sort: { field: 'random', seed: 99 }, page: 1, pageSize: 8 })).json();
        const second = await (await postJson('/api/characters/query', { filter: { lists: ['characters', 'histories'] }, sort: { field: 'random', seed: 99 }, page: 1, pageSize: 8 })).json();

        expect(first.total).toBe(8);
        expect(first.rows.map(labelOf)).toEqual(second.rows.map(labelOf));
        const typeSequence = first.rows.map(r => r.type);
        expect(new Set(typeSequence)).toEqual(new Set(['character', 'history']));
    });

    test('includes matching histories in relevance-ordered search results', async () => {
        await seedCharacterWithFile('Vampire.png', { name: 'Vampire Lord', data: { name: 'Vampire Lord', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        await seedHistory('vampire-history', { name: 'Vampire History' });
        await seedCharacterWithFile('Unrelated.png', { name: 'Someone Else', data: { name: 'Someone Else', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        await seedHistory('other-history', { name: 'Other History' });

        const response = await postJson('/api/characters/query', { filter: { lists: ['characters', 'histories'], search: 'vampire' }, sort: { field: 'search' }, page: 1, pageSize: 10 });
        expect(response.status).toBe(200);
        const body = await response.json();
        expect(body.total).toBe(2);
        expect(body.rows.map(labelOf).sort()).toEqual(['Vampire.png', 'vampire-history']);
    });

    test('places a history by create_date among searched characters', async () => {
        await seedHistory('vampire-history', { name: 'Vampire History' });
        const historyDate = (await user.store.lib.entities([idOf('vampire-history')]))[0].added;
        const cardFor = (name, createDate) => ({ name, create_date: new Date(createDate).toISOString(), data: { name, description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        await seedCharacterWithFile('VampireOlder.png', cardFor('Vampire Older', historyDate - 5000));
        await seedCharacterWithFile('VampireNewer.png', cardFor('Vampire Newer', historyDate + 5000));

        const idsFor = async (order) => {
            const response = await postJson('/api/characters/query', { filter: { lists: ['characters', 'histories'], search: 'vampire' }, sort: { field: 'create_date', order }, page: 1, pageSize: 10 });
            expect(response.status).toBe(200);
            return (await response.json()).rows.map(labelOf);
        };
        expect(await idsFor('asc')).toEqual(['VampireOlder.png', 'vampire-history', 'VampireNewer.png']);
        expect(await idsFor('desc')).toEqual(['VampireNewer.png', 'vampire-history', 'VampireOlder.png']);
    });

    test('orders searched characters and a history 2 ms apart by create_date', async () => {
        await seedHistory('vampire-history', { name: 'Vampire History' });
        const historyDate = (await user.store.lib.entities([idOf('vampire-history')]))[0].added;
        const cardFor = (name, createDate) => ({ name, create_date: new Date(createDate).toISOString(), data: { name, description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        await seedCharacterWithFile('VampireOlder.png', cardFor('Vampire Older', historyDate - 2));
        await seedCharacterWithFile('VampireNewer.png', cardFor('Vampire Newer', historyDate + 2));

        const response = await postJson('/api/characters/query', { filter: { lists: ['characters', 'histories'], search: 'vampire' }, sort: { field: 'create_date', order: 'asc' }, page: 1, pageSize: 10 });
        expect(response.status).toBe(200);
        expect((await response.json()).rows.map(labelOf)).toEqual(['VampireOlder.png', 'vampire-history', 'VampireNewer.png']);
    });

    test.each([
        ['asc', ['Alexanda.png', 'Alexander.png', 'Alexandra.png', 'Alexandre', 'Same.png', 'Same']],
        ['desc', ['Same', 'Same.png', 'Alexandre', 'Alexandra.png', 'Alexander.png', 'Alexanda.png']],
    ])('sorts searched characters and histories by name %s', async (order, expected) => {
        const cardFor = name => ({ name, data: { name, description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        for (const name of ['Alexandra', 'Alexander', 'Alexanda']) await seedCharacterWithFile(`${name}.png`, cardFor(`Vampire ${name}`));
        await seedCharacterWithFile('Same.png', cardFor('Vampire same'));
        await seedHistory('Alexandre', { name: 'Vampire Alexandre' });
        await seedHistory('Same', { name: 'Vampire same' });

        const response = await postJson('/api/characters/query', { filter: { lists: ['characters', 'histories'], search: 'vampire' }, sort: { field: 'name', order }, page: 1, pageSize: 10 });
        expect(response.status).toBe(200);
        expect((await response.json()).rows.map(labelOf)).toEqual(expected);
    });

});

describe('POST /api/characters/query - random sort per user', () => {
    /**
     * @param {string} prefix
     */
    async function seedUser(prefix) {
        for (const n of [1, 2]) {
            const name = `${prefix} Vampire ${n}`;
            await seedCharacterWithFile(`${prefix}${n}.png`, { name, data: { name, description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        }
        await seedHistory(`${prefix}History`, { name: `${prefix} History` });
    }

    /** @param {any} body */
    const namesOf = body => body.rows.map(r => r.item.name).sort();

    test.each([
        ['without a search', {}],
        ['with a search', { search: 'vampire' }],
    ])('returns only each user\'s own rows for one seed (%s)', async (_label, extraFilter) => {
        const request = { filter: { lists: ['characters', 'histories'], ...extraFilter }, sort: { field: 'random', seed: 7 }, page: 1, pageSize: 10 };
        const expectA = extraFilter.search ? ['Alpha Vampire 1', 'Alpha Vampire 2'] : ['Alpha History', 'Alpha Vampire 1', 'Alpha Vampire 2'];
        const expectB = extraFilter.search ? ['Beta Vampire 1', 'Beta Vampire 2'] : ['Beta History', 'Beta Vampire 1', 'Beta Vampire 2'];

        await seedUser('Alpha');
        const a = await postJson('/api/characters/query', request);
        expect(a.status).toBe(200);
        expect(namesOf(await a.json())).toEqual(expectA);

        const userA = user;
        otherUsers.push(await makeUser());
        await seedUser('Beta');
        const b = await postJson('/api/characters/query', request);
        expect(b.status).toBe(200);
        expect(namesOf(await b.json())).toEqual(expectB);

        user = userA;
        directories = user.directories;
        const again = await postJson('/api/characters/query', request);
        expect(again.status).toBe(200);
        expect(namesOf(await again.json())).toEqual(expectA);
    });
});

describe('POST /api/characters/query', () => {
    test('returns empty rows and a zero total with no characters', async () => {
        const response = await postJson('/api/characters/query', { page: 1, pageSize: 10 });
        expect(response.status).toBe(200);
        const body = await response.json();
        expect(body.rows).toEqual([]);
        expect(body.total).toBe(0);
        expect(typeof body.seq).toBe('number');
    });

    test('omits characters not yet indexed instead of reading files', async () => {
        fs.writeFileSync(path.join(directories.characters, 'Ghost.png'), 'not a real card');
        const response = await postJson('/api/characters/query', { page: 1, pageSize: 10 });
        const body = await response.json();
        expect(body.rows).toEqual([]);
        expect(body.total).toBe(0);
    });

    test('returns shallow rows sorted by name ascending', async () => {
        await seedCharacter('Bob.png');
        await seedCharacter('Alice.png');
        await seedCharacter('carol.png', { name: 'carol' });

        const response = await postJson('/api/characters/query', { sort: { field: 'name', order: 'asc' }, page: 1, pageSize: 10 });
        expect(response.status).toBe(200);
        const body = await response.json();
        expect(body.total).toBe(3);
        expect(body.rows.map(r => r.item.name)).toEqual(['Alice', 'Bob', 'carol']);
        expect(body.rows[0].item.shallow).toBe(true);
    });

    test('narrows to favorites with filter.fav', async () => {
        await seedCharacter('Fav.png', { fav: true, data: { name: 'Fav', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: true, world: '' } } });
        await seedCharacter('NotFav.png', { fav: false, data: { name: 'NotFav', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });

        const response = await postJson('/api/characters/query', { filter: { fav: true }, page: 1, pageSize: 10 });
        const body = await response.json();
        expect(body.total).toBe(1);
        expect(body.rows[0].item.name).toBe('Fav');
    });

    test('narrows to a lorebook with filter.world', async () => {
        const { books } = user.store.lib;
        for (const name of ['Wonderland', 'Oz']) await books.create(name, { name, entries: {} });
        await seedStoredCharacter('A.png', { extensions: { world: 'Wonderland' } });
        await seedStoredCharacter('B.png', { extensions: { world: 'Oz' } });

        const response = await postJson('/api/characters/query', { filter: { world: String((await books.find('Wonderland')).id) }, page: 1, pageSize: 10 });
        const body = await response.json();
        expect(body.total).toBe(1);
        expect(body.rows[0].item.name).toBe('A');
    });

    test('requires every tag in "and" mode', async () => {
        await seedCharacter('Both.png');
        await seedCharacter('OneOnly.png', { name: 'OneOnly', data: { name: 'OneOnly', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        await assignTags('Both.png', ['tag-a', 'tag-b']);
        await assignTags('OneOnly.png', ['tag-a']);

        const response = await postJson('/api/characters/query', { filter: { tags: { include: ['tag-a', 'tag-b'], mode: 'and' } }, page: 1, pageSize: 10 });
        const body = await response.json();
        expect(body.total).toBe(1);
        expect(body.rows[0].item.name).toBe('Both');
    });

    test('requires any tag in "or" mode', async () => {
        await seedCharacter('HasA.png', { name: 'HasA', data: { name: 'HasA', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        await seedCharacter('HasB.png', { name: 'HasB', data: { name: 'HasB', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        await seedCharacter('HasNeither.png', { name: 'HasNeither', data: { name: 'HasNeither', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        await assignTags('HasA.png', ['tag-a']);
        await assignTags('HasB.png', ['tag-b']);

        const response = await postJson('/api/characters/query', { filter: { tags: { include: ['tag-a', 'tag-b'], mode: 'or' } }, sort: { field: 'name' }, page: 1, pageSize: 10 });
        const body = await response.json();
        expect(body.total).toBe(2);
        expect(body.rows.map(r => r.item.name).sort()).toEqual(['HasA', 'HasB']);
    });

    test('removes characters with an excluded tag', async () => {
        await seedCharacter('Tagged.png');
        await seedCharacter('Untagged.png', { name: 'Untagged', data: { name: 'Untagged', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        await assignTags('Tagged.png', ['tag-x']);

        const response = await postJson('/api/characters/query', { filter: { tags: { exclude: ['tag-x'] } }, page: 1, pageSize: 10 });
        const body = await response.json();
        expect(body.total).toBe(1);
        expect(body.rows[0].item.name).toBe('Untagged');
    });

    test('resolves a batch by filter.ids', async () => {
        await seedCharacter('A.png');
        await seedCharacter('B.png', { name: 'B', data: { name: 'B', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        await seedCharacter('C.png', { name: 'C', data: { name: 'C', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });

        const response = await postJson('/api/characters/query', { filter: { ids: [String(idOf('A.png')), String(idOf('C.png'))] }, sort: { field: 'name' }, page: 1, pageSize: 10 });
        const body = await response.json();
        expect(body.total).toBe(2);
        expect(body.rows.map(labelOf).sort()).toEqual(['A.png', 'C.png']);
    });

    test('resolves an empty filter.ids to nothing', async () => {
        await seedCharacter('A.png');
        const response = await postJson('/api/characters/query', { filter: { ids: [] }, page: 1, pageSize: 10 });
        const body = await response.json();
        expect(body.total).toBe(0);
        expect(body.rows).toEqual([]);
    });

    test('removes filter.excludeIds from the candidates', async () => {
        await seedCharacter('Member.png');
        await seedCharacter('NonMember.png', { name: 'NonMember', data: { name: 'NonMember', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });

        const response = await postJson('/api/characters/query', { filter: { excludeIds: [String(idOf('Member.png'))] }, page: 1, pageSize: 10 });
        const body = await response.json();
        expect(body.total).toBe(1);
        expect(body.rows[0].item.name).toBe('NonMember');
    });

    test('omits rows for include: ["total"]', async () => {
        await seedCharacter('A.png');
        const response = await postJson('/api/characters/query', { include: ['total'], page: 1, pageSize: 10 });
        const body = await response.json();
        expect(body.total).toBe(1);
        expect(body.rows).toBeUndefined();
    });

    test('omits total for include: ["rows"]', async () => {
        await seedCharacter('A.png');
        const response = await postJson('/api/characters/query', { include: ['rows'], page: 1, pageSize: 10 });
        const body = await response.json();
        expect(body.rows.length).toBe(1);
        expect(body.total).toBeUndefined();
    });

    test('rejects random sort without a seed with 400', async () => {
        const response = await postJson('/api/characters/query', { sort: { field: 'random' } });
        expect(response.status).toBe(400);
        expect((await response.json()).reason).toBe('random-seed-required');
    });

    test('rejects search sort without filter.search with 400', async () => {
        const response = await postJson('/api/characters/query', { sort: { field: 'search' } });
        expect(response.status).toBe(400);
        expect((await response.json()).reason).toBe('search-sort-requires-search');
    });

    test('rejects an unknown sort field with 400', async () => {
        const response = await postJson('/api/characters/query', { sort: { field: 'bogus' } });
        expect(response.status).toBe(400);
    });

    test('rejects include: ["facets"] with 400', async () => {
        const response = await postJson('/api/characters/query', { include: ['facets'] });
        expect(response.status).toBe(400);
    });

    test('keeps date_added and advances seq on a rename', async () => {
        await seedCharacter('Old.png', {});
        const before = await (await postJson('/api/characters/query', { filter: { ids: [String(idOf('Old.png'))] } })).json();

        await user.store.lib.updateCharacter(idOf('Old.png'), { avatar: 'New.png' });

        const after = await (await postJson('/api/characters/query', { filter: { ids: [String(idOf('Old.png'))] } })).json();
        expect(after.rows[0].item.date_added).toBe(before.rows[0].item.date_added);
        expect(after.seq).toBeGreaterThan(before.seq);
    });
});

describe('POST /api/characters/query - freshness token', () => {
    /** @param {string} name */
    const cardFor = (name) => ({ name, data: { name, description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });

    test('returns unchanged for the same token until a write', async () => {
        await seedCharacter('Alice.png');
        const request = { page: 1, pageSize: 10 };

        const first = await (await postJson('/api/characters/query', request)).json();
        expect(typeof first.token).toBe('string');
        expect(typeof first.seq).toBe('number');

        const again = await (await postJson('/api/characters/query', { ...request, ifToken: first.token })).json();
        expect(again).toEqual({ seq: first.seq, token: first.token, unchanged: true });

        await seedCharacter('Bob.png');
        const afterWrite = await (await postJson('/api/characters/query', { ...request, ifToken: first.token })).json();
        expect(afterWrite.unchanged).toBeUndefined();
        expect(afterWrite.token).not.toBe(first.token);
        expect(afterWrite.rows.map(labelOf).sort()).toEqual(['Alice.png', 'Bob.png']);
    });


    /**
     * @param {object} request
     */
    async function settledQuery(request) {
        let previous = await (await postJson('/api/characters/query', request)).json();
        const deadline = Date.now() + 10000;
        for (;;) {
            await new Promise(resolve => setTimeout(resolve, 50));
            const next = await (await postJson('/api/characters/query', request)).json();
            if (next.token === previous.token || Date.now() > deadline) return next;
            previous = next;
        }
    }

    const listRequests = {
        'the SQL path': { filter: { lists: ['characters', 'histories'] }, sort: { field: 'name', order: 'asc' }, page: 1, pageSize: 10 },
        'the search path, tantivy sorted': { filter: { lists: ['characters', 'histories'], search: 'vampire' }, sort: { field: 'name', order: 'asc' }, page: 1, pageSize: 10 },
        'the search path, SQL sorted': { filter: { lists: ['characters', 'histories'], search: 'vampire' }, sort: { field: 'search' }, page: 1, pageSize: 10 },
    };
    const typedIds = (body) => body.rows.map(r => `${r.type}:${labelOf(r)}`).sort();

    test.each(Object.keys(listRequests))('detects writes to histories alone on %s with histories in filter.lists', async (path) => {
        const request = listRequests[path];
        await seedCharacterWithFile('Vampire.png', cardFor('Vampire Lord'));
        await seedHistory('g1', { name: 'Vampire Coven' });

        const first = await settledQuery(request);
        expect(typeof first.token).toBe('string');
        expect(typedIds(first)).toEqual(['character:Vampire.png', 'history:g1']);
        const again = await (await postJson('/api/characters/query', { ...request, ifToken: first.token })).json();
        expect(again).toEqual({ seq: first.seq, token: first.token, unchanged: true });

        await assignTags('g1', ['folder-1']);
        const afterWrite = await (await postJson('/api/characters/query', { ...request, ifToken: first.token })).json();
        expect(afterWrite.unchanged).toBeUndefined();
        expect(await characterChangesSince(first.seq)).toEqual([]);
        expect(afterWrite.token).not.toBe(first.token);
        expect(typedIds(afterWrite)).toEqual(['character:Vampire.png', 'history:g1']);
    }, 30000);


    test('carries the token in hash mode with histories in filter.lists', async () => {
        await seedCharacterWithFile('Vampire.png', cardFor('Vampire Lord'));
        await seedHistory('g1', { name: 'Vampire Coven' });
        for (const request of Object.values(listRequests)) {
            const json = await settledQuery(request);
            const response = await postJson('/api/characters/query', { ...request, include: ['hashes', 'total'] });
            const token = deserializeQueryHashesBinary(await response.arrayBuffer()).token;
            expect(token).toBe(json.token);
            const again = await postJson('/api/characters/query', { ...request, include: ['hashes', 'total'], ifToken: token });
            expect(await again.json()).toEqual({ seq: json.seq, token, unchanged: true });
        }
    }, 30000);

    test('carries the token in the hash trailer', async () => {
        await seedCharacterWithFile('Vampire.png', cardFor('Vampire Lord'));
        for (const filter of [{}, { search: 'vampire' }]) {
            const request = { filter, page: 1, pageSize: 10, include: ['hashes', 'total'] };
            const json = await (await postJson('/api/characters/query', { ...request, include: ['rows', 'total'] })).json();
            const response = await postJson('/api/characters/query', request);
            expect(response.headers.get('content-type')).toContain('application/octet-stream');
            const token = deserializeQueryHashesBinary(await response.arrayBuffer()).token;
            expect(token).toBe(json.token);

            const again = await postJson('/api/characters/query', { ...request, ifToken: token });
            expect(await again.json()).toEqual({ seq: json.seq, token, unchanged: true });
        }
    }, 20000);
});

describe('POST /api/characters/query - sort.field "random"', () => {
    test('orders deterministically for a seed', async () => {
        for (let i = 0; i < 8; i++) {
            await seedCharacter(`Char${i}.png`, { name: `Char${i}`, data: { name: `Char${i}`, tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        }

        const first = await (await postJson('/api/characters/query', { sort: { field: 'random', seed: 42 }, page: 1, pageSize: 8 })).json();
        const second = await (await postJson('/api/characters/query', { sort: { field: 'random', seed: 42 }, page: 1, pageSize: 8 })).json();

        expect(first.total).toBe(8);
        expect(first.rows.map(labelOf)).toEqual(second.rows.map(labelOf));
    });

    test('can order differently for a different seed', async () => {
        for (let i = 0; i < 8; i++) {
            await seedCharacter(`Char${i}.png`, { name: `Char${i}`, data: { name: `Char${i}`, tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        }

        const seedA = await (await postJson('/api/characters/query', { sort: { field: 'random', seed: 1 }, page: 1, pageSize: 8 })).json();
        const seedB = await (await postJson('/api/characters/query', { sort: { field: 'random', seed: 2 }, page: 1, pageSize: 8 })).json();

        expect(seedA.rows.map(labelOf)).not.toEqual(seedB.rows.map(labelOf));
    });

    test('paginates without duplicates or gaps for one seed', async () => {
        for (let i = 0; i < 9; i++) {
            await seedCharacter(`Char${i}.png`, { name: `Char${i}`, data: { name: `Char${i}`, tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        }

        const page1 = await (await postJson('/api/characters/query', { sort: { field: 'random', seed: 7 }, page: 1, pageSize: 3 })).json();
        const page2 = await (await postJson('/api/characters/query', { sort: { field: 'random', seed: 7 }, page: 2, pageSize: 3 })).json();
        const page3 = await (await postJson('/api/characters/query', { sort: { field: 'random', seed: 7 }, page: 3, pageSize: 3 })).json();

        const allAvatars = [...page1.rows, ...page2.rows, ...page3.rows].map(labelOf);
        expect(new Set(allAvatars).size).toBe(9);
    });

    test('shows a changed history on the next page with histories in filter.lists', async () => {
        for (let i = 0; i < 4; i++) {
            await seedCharacter(`Char${i}.png`);
        }
        await seedHistory('g1');
        const request = { filter: { lists: ['characters', 'histories'] }, sort: { field: 'random', seed: 918273 }, page: 1, pageSize: 20 };
        const ids = (body) => body.rows.map(labelOf).sort();

        const first = await (await postJson('/api/characters/query', request)).json();
        expect(ids(first)).toEqual(['Char0.png', 'Char1.png', 'Char2.png', 'Char3.png', 'g1']);

        await seedHistory('g2');
        const added = await (await postJson('/api/characters/query', { ...request, ifToken: first.token })).json();
        expect(added.unchanged).toBeUndefined();
        expect(await characterChangesSince(first.seq)).toEqual([]);
        expect(ids(added)).toEqual(['Char0.png', 'Char1.png', 'Char2.png', 'Char3.png', 'g1', 'g2']);

        const gone = labelOf(added.rows.find(r => r.type === 'history'));
        const kept = gone === 'g1' ? 'g2' : 'g1';
        await bin(gone);
        const removed = await (await postJson('/api/characters/query', { ...request, pageSize: 5, ifToken: added.token })).json();
        expect(removed.unchanged).toBeUndefined();
        expect(await characterChangesSince(first.seq)).toEqual([]);
        expect(ids(removed)).toEqual(['Char0.png', 'Char1.png', 'Char2.png', 'Char3.png', kept]);
    });

    test('rejects a non-finite seed with 400', async () => {
        const response = await postJson('/api/characters/query', { sort: { field: 'random', seed: 'not-a-number' } });
        expect(response.status).toBe(400);
    });
});

describe('POST /api/characters/query - filter.search', () => {
    test('finds a character by name and returns its shallow row', async () => {
        await seedCharacterWithFile('Vampire.png', { name: 'Vampire Lord', data: { name: 'Vampire Lord', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        await seedCharacterWithFile('Werewolf.png', { name: 'Werewolf', data: { name: 'Werewolf', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });

        const response = await postJson('/api/characters/query', { filter: { search: 'vampire' }, sort: { field: 'search' }, page: 1, pageSize: 10 });
        expect(response.status).toBe(200);
        const body = await response.json();
        expect(body.rows.map(labelOf)).toEqual(['Vampire.png']);
        expect(body.total).toBe(1);
    });

    test('reflects a setCharacterFav() toggle in favorites-only search', async () => {
        await seedCharacterWithFile('Vampire.png', { name: 'Vampire Lord', data: { name: 'Vampire Lord', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        await seedCharacterWithFile('Werewolf.png', { name: 'Werewolf', data: { name: 'Werewolf', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });

        await postJson('/api/characters/query', { filter: { search: 'vampire' }, page: 1, pageSize: 10 });

        const updated = await user.store.lib.setFav(idOf('Vampire.png'), true);
        expect(updated).toBe(true);

        let body;
        const deadline = Date.now() + 5000;
        do {
            const response = await postJson('/api/characters/query', { filter: { search: 'vampire', fav: true }, page: 1, pageSize: 10 });
            expect(response.status).toBe(200);
            body = await response.json();
            if (body.rows.length > 0) break;
            await new Promise(resolve => setTimeout(resolve, 50));
        } while (Date.now() < deadline);
        expect(body.rows.map(labelOf)).toEqual(['Vampire.png']);
        expect(body.total).toBe(1);
    }, 20000);

    test('combines a search term with a column sort', async () => {
        await seedCharacterWithFile('AVampire.png', { name: 'A Vampire', data: { name: 'A Vampire', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        await seedCharacterWithFile('ZVampire.png', { name: 'Z Vampire', data: { name: 'Z Vampire', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });

        const response = await postJson('/api/characters/query', { filter: { search: 'vampire' }, sort: { field: 'name', order: 'desc' }, page: 1, pageSize: 10 });
        const body = await response.json();
        expect(body.rows.map(r => r.item.name)).toEqual(['Z Vampire', 'A Vampire']);
    });

    test('lists random-sorted matches in the seed\'s order', async () => {
        const card = name => ({ name, data: { name, description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        for (let i = 0; i < 12; i++) {
            await seedCharacterWithFile(`Vamp${i}.png`, card(i % 3 === 0 ? `Vampire ${i}` : `Werewolf ${i}`));
        }
        for (const order of ['asc', 'desc']) {
            const sort = { field: 'random', seed: 31, order };
            const all = await (await postJson('/api/characters/query', { sort, page: 1, pageSize: 50 })).json();
            const vampires = all.rows.map(labelOf).filter(avatar => ['Vamp0.png', 'Vamp3.png', 'Vamp6.png', 'Vamp9.png'].includes(avatar));
            const body = await (await postJson('/api/characters/query', { filter: { search: 'vampire' }, sort, page: 1, pageSize: 50, include: ['rows', 'total'] })).json();
            expect({ order, rows: body.rows.map(labelOf), total: body.total, more: body.more }).toEqual({ order, rows: vampires, total: 4, more: undefined });
        }
    });

    test('returns an empty page for no matches', async () => {
        await seedCharacterWithFile('Vampire.png', { name: 'Vampire Lord', data: { name: 'Vampire Lord', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });

        const response = await postJson('/api/characters/query', { filter: { search: 'nonexistentterm' }, page: 1, pageSize: 10 });
        expect(response.status).toBe(200);
        const body = await response.json();
        expect(body.rows).toEqual([]);
        expect(body.total).toBe(0);
    });

});

describe('POST /api/characters/query - filter.search with a fast-field sort', () => {
    /** @param {string} name */
    const cardFor = (name, extra = {}) => ({ name, data: { name, description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } }, ...extra });

    async function seedMixed() {
        await seedCharacterWithFile('a.png', cardFor('Alpha vampire'));
        await seedCharacterWithFile('c.png', cardFor('Charlie vampire'));
        await seedCharacterWithFile('e.png', cardFor('Echo vampire'));
        await seedCharacterWithFile('g.png', cardFor('Golf vampire'));
        await seedCharacterWithFile('x.png', cardFor('Xray werewolf'));
        await seedHistory('history-b', { name: 'Bravo vampire' });
        await seedHistory('history-f', { name: 'Foxtrot vampire' });
        await seedHistory('history-z', { name: 'Zulu vampire' });
        await seedHistory('history-w', { name: 'Whiskey werewolf' });
    }

    const byNameAsc = ['a.png', 'history-b', 'c.png', 'e.png', 'history-f', 'g.png', 'history-z'];

    test('merges characters and histories on every name-sorted search page', async () => {
        await seedMixed();
        for (const [order, expected] of [['asc', byNameAsc], ['desc', [...byNameAsc].reverse()]]) {
            for (const pageSize of [1, 2, 3, 10]) {
                const ids = [];
                for (let page = 1; page <= Math.ceil(expected.length / pageSize) + 1; page++) {
                    const response = await postJson('/api/characters/query', { filter: { lists: ['characters', 'histories'], search: 'vampire' }, sort: { field: 'name', order }, page, pageSize });
                    expect(response.status).toBe(200);
                    const body = await response.json();
                    expect(body.total).toBe(expected.length);
                    ids.push(...body.rows.map(labelOf));
                }
                expect(ids).toEqual(expected);
            }
        }
    });

    test('keeps only non-favorites on both sides for fav false', async () => {
        await seedMixed();
        await seedCharacterWithFile('d.png', cardFor('Delta vampire'));
        await user.store.lib.setFav(idOf('d.png'), true);
        await seedHistory('history-h', { name: 'Hotel vampire', fav: true });

        let body;
        for (let attempt = 0; attempt < 20; attempt++) {
            body = await (await postJson('/api/characters/query', { filter: { lists: ['characters', 'histories'], search: 'vampire', fav: false }, sort: { field: 'name', order: 'asc' }, page: 1, pageSize: 10 })).json();
            if (!body.rows.some(r => labelOf(r) === 'd.png')) break;
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        expect(body.rows.map(labelOf)).toEqual(byNameAsc);
        expect(body.total).toBe(byNameAsc.length);
    });

});

describe('POST /api/characters/query - filters in search sort', () => {
    const cardFor = (name, description = '') => ({ name, data: { name, description, personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });

    const aboveCharacterIds = ['above0.png', 'above1.png', 'above2.png', 'above3.png', 'above4.png', 'above5.png'];
    const aboveHistories = ['history-above0', 'history-above1', 'history-above2', 'history-above3', 'history-above4', 'history-above5'];

    async function seedCharacters() {
        for (const id of aboveCharacterIds) {
            await seedCharacterWithFile(id, cardFor('Zephyr'));
        }
        await seedCharacterWithFile('kept.png', cardFor('Plain', 'zephyr'));
    }

    async function seedHistories(aboveOverrides = {}) {
        for (const id of aboveHistories) {
            await seedHistory(id, { name: 'Zephyr', ...aboveOverrides });
        }
        await seedHistory('history-kept', { name: 'Plain old zephyr of the far north' });
    }

    test('fills the page with fav false', async () => {
        await seedCharacters();
        for (const id of aboveCharacterIds) {
            await user.store.lib.setFav(idOf(id), true);
        }

        const response = await postJson('/api/characters/query', { filter: { search: 'zephyr', fav: false }, sort: { field: 'search' }, page: 1, pageSize: 1 });
        expect(response.status).toBe(200);
        expect((await response.json()).rows.map(labelOf)).toEqual(['kept.png']);
    });

    test('fills the page with fav false and histories in filter.lists', async () => {
        await seedHistories({ fav: true });

        const response = await postJson('/api/characters/query', { filter: { lists: ['characters', 'histories'], search: 'zephyr', fav: false }, sort: { field: 'search' }, page: 1, pageSize: 1 });
        expect(response.status).toBe(200);
        expect((await response.json()).rows.map(labelOf)).toEqual(['history-kept']);
    });

    test('fills the page with included tags and histories in filter.lists', async () => {
        await seedHistories();
        await assignTags('history-kept', ['tag-kept']);

        const response = await postJson('/api/characters/query', { filter: { lists: ['characters', 'histories'], search: 'zephyr', tags: { include: ['tag-kept'] } }, sort: { field: 'search' }, page: 1, pageSize: 1 });
        expect(response.status).toBe(200);
        expect((await response.json()).rows.map(labelOf)).toEqual(['history-kept']);
    });

    test('fills the page with filter.ids', async () => {
        await seedCharacters();

        const response = await postJson('/api/characters/query', { filter: { search: 'zephyr', ids: [String(idOf('kept.png'))] }, sort: { field: 'search' }, page: 1, pageSize: 1 });
        expect(response.status).toBe(200);
        expect((await response.json()).rows.map(labelOf)).toEqual(['kept.png']);
    });

    test('fills the page with filter.excludeIds', async () => {
        await seedCharacters();

        const response = await postJson('/api/characters/query', { filter: { search: 'zephyr', excludeIds: aboveCharacterIds.map(label => String(idOf(label))) }, sort: { field: 'search' }, page: 1, pageSize: 1 });
        expect(response.status).toBe(200);
        expect((await response.json()).rows.map(labelOf)).toEqual(['kept.png']);
    });
});

describe('POST /api/characters/query - exclude-only tag filter', () => {
    const cardFor = (name) => ({ name, data: { name, description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });

    async function seedCharacters() {
        await seedCharacterWithFile('a-tagged.png', cardFor('A zephyr'));
        await seedCharacterWithFile('b-kept.png', cardFor('B zephyr'));
        await seedCharacterWithFile('c-tagged.png', cardFor('C zephyr'));
        await seedCharacterWithFile('d-kept.png', cardFor('D zephyr'));
        await assignTags('a-tagged.png', ['tag-x']);
        await assignTags('c-tagged.png', ['tag-x']);
    }

    async function seedHistories() {
        await seedHistory('history-a-tagged', { name: 'A zephyr' });
        await seedHistory('history-b-kept', { name: 'B zephyr' });
        await seedHistory('history-c-tagged', { name: 'C zephyr' });
        await seedHistory('history-d-kept', { name: 'D zephyr' });
        await assignTags('history-a-tagged', ['tag-x']);
        await assignTags('history-c-tagged', ['tag-x']);
    }

    test('returns characters without the excluded tag in search sort', async () => {
        await seedCharacters();

        const response = await postJson('/api/characters/query', { filter: { search: 'zephyr', tags: { exclude: ['tag-x'] } }, sort: { field: 'search' }, page: 1, pageSize: 10 });
        expect(response.status).toBe(200);
        expect((await response.json()).rows.map(labelOf).sort()).toEqual(['b-kept.png', 'd-kept.png']);
    });

    test('returns histories without the excluded tag in search sort', async () => {
        await seedHistories();

        const response = await postJson('/api/characters/query', { filter: { lists: ['characters', 'histories'], search: 'zephyr', tags: { exclude: ['tag-x'] } }, sort: { field: 'search' }, page: 1, pageSize: 10 });
        expect(response.status).toBe(200);
        expect((await response.json()).rows.map(labelOf).sort()).toEqual(['history-b-kept', 'history-d-kept']);
    });

    test('returns characters without the excluded tag in name sort', async () => {
        await seedCharacters();

        const response = await postJson('/api/characters/query', { filter: { search: 'zephyr', tags: { exclude: ['tag-x'] } }, sort: { field: 'name', order: 'asc' }, page: 1, pageSize: 10 });
        expect(response.status).toBe(200);
        expect((await response.json()).rows.map(labelOf)).toEqual(['b-kept.png', 'd-kept.png']);
    });

    test('returns histories without the excluded tag in name sort', async () => {
        await seedHistories();

        const response = await postJson('/api/characters/query', { filter: { lists: ['characters', 'histories'], search: 'zephyr', tags: { exclude: ['tag-x'] } }, sort: { field: 'name', order: 'asc' }, page: 1, pageSize: 10 });
        expect(response.status).toBe(200);
        expect((await response.json()).rows.map(labelOf)).toEqual(['history-b-kept', 'history-d-kept']);
    });
});

describe('POST /api/characters/exists', () => {
    test('returns true or false for every requested id', async () => {
        await seedCharacter('Real.png');

        const response = await postJson('/api/characters/exists', { ids: [String(idOf('Real.png')), '999999'] });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ [String(idOf('Real.png'))]: true, 999999: false });
    });

    test('returns false for a character in the bin', async () => {
        await seedCharacter('Churn.png');
        await bin('Churn.png');

        const response = await postJson('/api/characters/exists', { ids: [String(idOf('Churn.png'))] });
        expect(await response.json()).toEqual({ [String(idOf('Churn.png'))]: false });
    });

    test('rejects a non-array ids field with 400', async () => {
        const response = await postJson('/api/characters/exists', { ids: 'not-an-array' });
        expect(response.status).toBe(400);
    });

    test('rejects an entry that is no id in ids with 400', async () => {
        const response = await postJson('/api/characters/exists', { ids: ['Real.png'] });
        expect(response.status).toBe(400);
    });

    test('an empty ids array returns an empty object', async () => {
        const response = await postJson('/api/characters/exists', { ids: [] });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({});
    });
});

describe('/query relevance paging', () => {
    test('follows cursors through the ranking with exact totals', async () => {
        const card = name => ({ name, data: { name, description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        for (let i = 0; i < 9; i++) await seedCharacterWithFile(`Zeta${i}.png`, card(i % 3 === 0 ? `Zeta Zeta ${i}` : `Zeta ${i}`));
        await seedHistory('zeta-history', { name: 'Zeta History' });
        await seedHistory('other-history', { name: 'Other History' });
        const request = { filter: { lists: ['characters', 'histories'], search: 'zeta' }, sort: { field: 'search' }, include: ['rows', 'total'] };

        const whole = await (await postJson('/api/characters/query', { ...request, page: 1, pageSize: 20 })).json();
        expect(whole.total).toBe(10);
        expect(whole.rows).toHaveLength(10);

        const followed = [];
        let cursor;
        for (let page = 1; page <= 4; page++) {
            const reply = await (await postJson('/api/characters/query', { ...request, page, pageSize: 3, ...(cursor ? { cursor } : {}) })).json();
            expect(reply.total).toBe(10);
            followed.push(...reply.rows.map(labelOf));
            cursor = reply.cursor;
        }
        expect(followed).toEqual(whole.rows.map(labelOf));

        const third = await (await postJson('/api/characters/query', { ...request, page: 3, pageSize: 3 })).json();
        expect(third.rows.map(labelOf)).toEqual(whole.rows.map(labelOf).slice(6, 9));
    });

    test('carries page 1\'s idfs in multi-word cursors', async () => {
        const card = name => ({ name, data: { name, description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        for (let i = 0; i < 9; i++) await seedCharacterWithFile(`Eta${i}.png`, card(i % 3 === 0 ? `Eta Theta Theta ${i}` : `Eta Theta ${i}`));
        const request = { filter: { lists: ['characters', 'histories'], search: 'eta theta' }, sort: { field: 'search' }, include: ['rows', 'total'] };
        const whole = await (await postJson('/api/characters/query', { ...request, page: 1, pageSize: 20 })).json();
        const followed = [];
        let cursor;
        let firstCursor;
        for (let page = 1; page <= 4; page++) {
            const reply = await (await postJson('/api/characters/query', { ...request, page, pageSize: 3, ...(cursor ? { cursor } : {}) })).json();
            followed.push(...reply.rows.map(labelOf));
            cursor = reply.cursor;
            firstCursor ??= cursor;
        }
        expect(followed).toEqual(whole.rows.map(labelOf));
        expect(firstCursor).toMatch(/^s[^:]+:\d+:[^:,]+,[^:,]+$/);
        const [s, doc, weights] = firstCursor.split(':');
        const wrong = await postJson('/api/characters/query', { ...request, page: 2, pageSize: 3, cursor: `${s}:${doc}:${weights.split(',')[0]}` });
        expect(wrong.status).toBe(400);
        expect((await wrong.json()).reason).toBe('invalid-cursor');
        const oneWord = await postJson('/api/characters/query', { ...request, filter: { lists: ['characters', 'histories'], search: 'theta' }, page: 2, pageSize: 3, cursor: firstCursor });
        expect(oneWord.status).toBe(400);
        expect((await oneWord.json()).reason).toBe('invalid-cursor');
    });
});

