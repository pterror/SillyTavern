/* global BigInt */
import { describe, test, expect, beforeAll, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

import { listPage } from './list-page.fixture.js';

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;
/** @type {typeof import('../src/character-card-parser.js')} */
let cardParser;

/** @type {import('../src/users.js').UserDirectoryList} */
let directories;

beforeAll(async () => {
    fixture = await import('./converted-user.fixture.js');
    cardParser = await import('../src/character-card-parser.js');
});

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

const list = (/** @type {Parameters<typeof listPage>[1]} */ asked) => listPage(user.store.lib, asked);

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

describe('the list - filter.lists', () => {
    test('lists only characters without filter.lists', async () => {
        await seedCharacter('Alice.png');
        await seedHistory('g1');

        const body = await list({ page: 1, pageSize: 10 });
        expect(body.total).toBe(1);
        expect(body.rows).toHaveLength(1);
        expect(body.rows[0]).toMatchObject({ type: 'character', item: { id: String(idOf('Alice.png')), avatar: 'Alice.png' } });
    });

    test('merges characters and histories into one {type, item}[] page, sorted by name together', async () => {
        await seedCharacter('Zebra.png', { name: 'Zebra', data: { name: 'Zebra', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        await seedHistory('g1', { name: 'Middle History' });
        await seedCharacter('Apple.png', { name: 'Apple', data: { name: 'Apple', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });

        const body = await list({ filter: { lists: ['characters', 'histories'] }, sort: { field: 'name', order: 'asc' }, page: 1, pageSize: 10 });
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

        const first = await list({ filter: { lists: ['characters', 'histories'] }, sort: { field: 'random', seed: 99 }, page: 1, pageSize: 8 });
        const second = await list({ filter: { lists: ['characters', 'histories'] }, sort: { field: 'random', seed: 99 }, page: 1, pageSize: 8 });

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

        const body = await list({ filter: { lists: ['characters', 'histories'], search: 'vampire' }, sort: { field: 'search' }, page: 1, pageSize: 10 });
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
            const body = await list({ filter: { lists: ['characters', 'histories'], search: 'vampire' }, sort: { field: 'create_date', order }, page: 1, pageSize: 10 });
            return body.rows.map(labelOf);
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

        const body = await list({ filter: { lists: ['characters', 'histories'], search: 'vampire' }, sort: { field: 'create_date', order: 'asc' }, page: 1, pageSize: 10 });
        expect(body.rows.map(labelOf)).toEqual(['VampireOlder.png', 'vampire-history', 'VampireNewer.png']);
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

        const body = await list({ filter: { lists: ['characters', 'histories'], search: 'vampire' }, sort: { field: 'name', order }, page: 1, pageSize: 10 });
        expect(body.rows.map(labelOf)).toEqual(expected);
    });
});

describe('the list - random sort per user', () => {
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
        expect(namesOf(await list(request))).toEqual(expectA);

        const userA = user;
        otherUsers.push(await makeUser());
        await seedUser('Beta');
        expect(namesOf(await list(request))).toEqual(expectB);

        user = userA;
        directories = user.directories;
        expect(namesOf(await list(request))).toEqual(expectA);
    });
});

describe('the list', () => {
    test('returns empty rows and a zero total with no characters', async () => {
        const body = await list({ page: 1, pageSize: 10 });
        expect(body.rows).toEqual([]);
        expect(body.total).toBe(0);
    });

    test('omits characters not yet indexed instead of reading files', async () => {
        fs.writeFileSync(path.join(directories.characters, 'Ghost.png'), 'not a real card');
        const body = await list({ page: 1, pageSize: 10 });
        expect(body.rows).toEqual([]);
        expect(body.total).toBe(0);
    });

    test('returns shallow rows sorted by name ascending', async () => {
        await seedCharacter('Bob.png');
        await seedCharacter('Alice.png');
        await seedCharacter('carol.png', { name: 'carol' });

        const body = await list({ sort: { field: 'name', order: 'asc' }, page: 1, pageSize: 10 });
        expect(body.total).toBe(3);
        expect(body.rows.map(r => r.item.name)).toEqual(['Alice', 'Bob', 'carol']);
        expect(body.rows[0].item.shallow).toBe(true);
    });

    test('narrows to favorites with filter.fav', async () => {
        await seedCharacter('Fav.png', { fav: true, data: { name: 'Fav', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: true, world: '' } } });
        await seedCharacter('NotFav.png', { fav: false, data: { name: 'NotFav', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });

        const body = await list({ filter: { fav: true }, page: 1, pageSize: 10 });
        expect(body.total).toBe(1);
        expect(body.rows[0].item.name).toBe('Fav');
    });

    test('narrows to a lorebook with filter.world', async () => {
        const { books } = user.store.lib;
        for (const name of ['Wonderland', 'Oz']) await books.create(name, { name, entries: {} });
        await seedStoredCharacter('A.png', { extensions: { world: 'Wonderland' } });
        await seedStoredCharacter('B.png', { extensions: { world: 'Oz' } });

        const body = await list({ filter: { world: String((await books.find('Wonderland')).id) }, page: 1, pageSize: 10 });
        expect(body.total).toBe(1);
        expect(body.rows[0].item.name).toBe('A');
    });

    test('requires every tag in "and" mode', async () => {
        await seedCharacter('Both.png');
        await seedCharacter('OneOnly.png', { name: 'OneOnly', data: { name: 'OneOnly', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        await assignTags('Both.png', ['tag-a', 'tag-b']);
        await assignTags('OneOnly.png', ['tag-a']);

        const body = await list({ filter: { tags: { include: ['tag-a', 'tag-b'], mode: 'and' } }, page: 1, pageSize: 10 });
        expect(body.total).toBe(1);
        expect(body.rows[0].item.name).toBe('Both');
    });

    test('requires any tag in "or" mode', async () => {
        await seedCharacter('HasA.png', { name: 'HasA', data: { name: 'HasA', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        await seedCharacter('HasB.png', { name: 'HasB', data: { name: 'HasB', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        await seedCharacter('HasNeither.png', { name: 'HasNeither', data: { name: 'HasNeither', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        await assignTags('HasA.png', ['tag-a']);
        await assignTags('HasB.png', ['tag-b']);

        const body = await list({ filter: { tags: { include: ['tag-a', 'tag-b'], mode: 'or' } }, sort: { field: 'name' }, page: 1, pageSize: 10 });
        expect(body.total).toBe(2);
        expect(body.rows.map(r => r.item.name).sort()).toEqual(['HasA', 'HasB']);
    });

    test('removes characters with an excluded tag', async () => {
        await seedCharacter('Tagged.png');
        await seedCharacter('Untagged.png', { name: 'Untagged', data: { name: 'Untagged', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        await assignTags('Tagged.png', ['tag-x']);

        const body = await list({ filter: { tags: { exclude: ['tag-x'] } }, page: 1, pageSize: 10 });
        expect(body.total).toBe(1);
        expect(body.rows[0].item.name).toBe('Untagged');
    });

    test('resolves a batch by filter.ids', async () => {
        await seedCharacter('A.png');
        await seedCharacter('B.png', { name: 'B', data: { name: 'B', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        await seedCharacter('C.png', { name: 'C', data: { name: 'C', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });

        const body = await list({ filter: { ids: [String(idOf('A.png')), String(idOf('C.png'))] }, sort: { field: 'name' }, page: 1, pageSize: 10 });
        expect(body.total).toBe(2);
        expect(body.rows.map(labelOf).sort()).toEqual(['A.png', 'C.png']);
    });

    test('resolves an empty filter.ids to nothing', async () => {
        await seedCharacter('A.png');
        const body = await list({ filter: { ids: [] }, page: 1, pageSize: 10 });
        expect(body.total).toBe(0);
        expect(body.rows).toEqual([]);
    });

    test('removes filter.excludeIds from the candidates', async () => {
        await seedCharacter('Member.png');
        await seedCharacter('NonMember.png', { name: 'NonMember', data: { name: 'NonMember', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });

        const body = await list({ filter: { excludeIds: [String(idOf('Member.png'))] }, page: 1, pageSize: 10 });
        expect(body.total).toBe(1);
        expect(body.rows[0].item.name).toBe('NonMember');
    });

    test('keeps date_added on a rename', async () => {
        await seedCharacter('Old.png', {});
        const before = await list({ filter: { ids: [String(idOf('Old.png'))] } });

        await user.store.lib.updateCharacter(idOf('Old.png'), { avatar: 'New.png' });

        const after = await list({ filter: { ids: [String(idOf('Old.png'))] } });
        expect(after.rows[0].item.date_added).toBe(before.rows[0].item.date_added);
    });
});

describe('the list - sort.field "random"', () => {
    test('orders deterministically for a seed', async () => {
        for (let i = 0; i < 8; i++) {
            await seedCharacter(`Char${i}.png`, { name: `Char${i}`, data: { name: `Char${i}`, tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        }

        const first = await list({ sort: { field: 'random', seed: 42 }, page: 1, pageSize: 8 });
        const second = await list({ sort: { field: 'random', seed: 42 }, page: 1, pageSize: 8 });

        expect(first.total).toBe(8);
        expect(first.rows.map(labelOf)).toEqual(second.rows.map(labelOf));
    });

    test('can order differently for a different seed', async () => {
        for (let i = 0; i < 8; i++) {
            await seedCharacter(`Char${i}.png`, { name: `Char${i}`, data: { name: `Char${i}`, tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        }

        const seedA = await list({ sort: { field: 'random', seed: 1 }, page: 1, pageSize: 8 });
        const seedB = await list({ sort: { field: 'random', seed: 2 }, page: 1, pageSize: 8 });

        expect(seedA.rows.map(labelOf)).not.toEqual(seedB.rows.map(labelOf));
    });

    test('paginates without duplicates or gaps for one seed', async () => {
        for (let i = 0; i < 9; i++) {
            await seedCharacter(`Char${i}.png`, { name: `Char${i}`, data: { name: `Char${i}`, tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        }

        const page1 = await list({ sort: { field: 'random', seed: 7 }, page: 1, pageSize: 3 });
        const page2 = await list({ sort: { field: 'random', seed: 7 }, page: 2, pageSize: 3 });
        const page3 = await list({ sort: { field: 'random', seed: 7 }, page: 3, pageSize: 3 });

        const allAvatars = [...page1.rows, ...page2.rows, ...page3.rows].map(labelOf);
        expect(new Set(allAvatars).size).toBe(9);
    });

    test('shows a changed history at once with histories in filter.lists', async () => {
        for (let i = 0; i < 4; i++) {
            await seedCharacter(`Char${i}.png`);
        }
        await seedHistory('g1');
        const request = { filter: { lists: ['characters', 'histories'] }, sort: { field: 'random', seed: 918273 }, page: 1, pageSize: 20 };
        const ids = (body) => body.rows.map(labelOf).sort();

        const first = await list(request);
        expect(ids(first)).toEqual(['Char0.png', 'Char1.png', 'Char2.png', 'Char3.png', 'g1']);

        await seedHistory('g2');
        const added = await list({ ...request });
        expect(ids(added)).toEqual(['Char0.png', 'Char1.png', 'Char2.png', 'Char3.png', 'g1', 'g2']);

        const gone = labelOf(added.rows.find(r => r.type === 'history'));
        const kept = gone === 'g1' ? 'g2' : 'g1';
        await bin(gone);
        const removed = await list({ ...request, pageSize: 5 });
        expect(ids(removed)).toEqual(['Char0.png', 'Char1.png', 'Char2.png', 'Char3.png', kept]);
    });
});

describe('the list - filter.search', () => {
    test('finds a character by name and returns its shallow row', async () => {
        await seedCharacterWithFile('Vampire.png', { name: 'Vampire Lord', data: { name: 'Vampire Lord', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        await seedCharacterWithFile('Werewolf.png', { name: 'Werewolf', data: { name: 'Werewolf', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });

        const body = await list({ filter: { search: 'vampire' }, sort: { field: 'search' }, page: 1, pageSize: 10 });
        expect(body.rows.map(labelOf)).toEqual(['Vampire.png']);
        expect(body.total).toBe(1);
    });

    test('reflects a setCharacterFav() toggle in favorites-only search', async () => {
        await seedCharacterWithFile('Vampire.png', { name: 'Vampire Lord', data: { name: 'Vampire Lord', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        await seedCharacterWithFile('Werewolf.png', { name: 'Werewolf', data: { name: 'Werewolf', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });

        const updated = await user.store.lib.setFav(idOf('Vampire.png'), true);
        expect(updated).toBe(true);

        let body;
        const deadline = Date.now() + 5000;
        do {
            body = await list({ filter: { search: 'vampire', fav: true }, page: 1, pageSize: 10 });
            if (body.rows.length > 0) break;
            await new Promise(resolve => setTimeout(resolve, 50));
        } while (Date.now() < deadline);
        expect(body.rows.map(labelOf)).toEqual(['Vampire.png']);
        expect(body.total).toBe(1);
    }, 20000);

    test('combines a search term with a column sort', async () => {
        await seedCharacterWithFile('AVampire.png', { name: 'A Vampire', data: { name: 'A Vampire', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        await seedCharacterWithFile('ZVampire.png', { name: 'Z Vampire', data: { name: 'Z Vampire', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });

        const body = await list({ filter: { search: 'vampire' }, sort: { field: 'name', order: 'desc' }, page: 1, pageSize: 10 });
        expect(body.rows.map(r => r.item.name)).toEqual(['Z Vampire', 'A Vampire']);
    });

    test('lists random-sorted matches in the seed\'s order', async () => {
        const card = name => ({ name, data: { name, description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        for (let i = 0; i < 12; i++) {
            await seedCharacterWithFile(`Vamp${i}.png`, card(i % 3 === 0 ? `Vampire ${i}` : `Werewolf ${i}`));
        }
        for (const order of ['asc', 'desc']) {
            const sort = { field: 'random', seed: 31, order };
            const all = await list({ sort, page: 1, pageSize: 50 });
            const vampires = all.rows.map(labelOf).filter(avatar => ['Vamp0.png', 'Vamp3.png', 'Vamp6.png', 'Vamp9.png'].includes(avatar));
            const body = await list({ filter: { search: 'vampire' }, sort, page: 1, pageSize: 50 });
            expect({ order, rows: body.rows.map(labelOf), total: body.total, more: body.more }).toEqual({ order, rows: vampires, total: 4, more: undefined });
        }
    });

    test('returns an empty page for no matches', async () => {
        await seedCharacterWithFile('Vampire.png', { name: 'Vampire Lord', data: { name: 'Vampire Lord', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });

        const body = await list({ filter: { search: 'nonexistentterm' }, page: 1, pageSize: 10 });
        expect(body.rows).toEqual([]);
        expect(body.total).toBe(0);
    });
});

describe('the list - filter.search with a fast-field sort', () => {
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
                    const body = await list({ filter: { lists: ['characters', 'histories'], search: 'vampire' }, sort: { field: 'name', order }, page, pageSize });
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
            body = await list({ filter: { lists: ['characters', 'histories'], search: 'vampire', fav: false }, sort: { field: 'name', order: 'asc' }, page: 1, pageSize: 10 });
            if (!body.rows.some(r => labelOf(r) === 'd.png')) break;
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        expect(body.rows.map(labelOf)).toEqual(byNameAsc);
        expect(body.total).toBe(byNameAsc.length);
    });
});

describe('the list - filters in search sort', () => {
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

        const body = await list({ filter: { search: 'zephyr', fav: false }, sort: { field: 'search' }, page: 1, pageSize: 1 });
        expect(body.rows.map(labelOf)).toEqual(['kept.png']);
    });

    test('fills the page with fav false and histories in filter.lists', async () => {
        await seedHistories({ fav: true });

        const body = await list({ filter: { lists: ['characters', 'histories'], search: 'zephyr', fav: false }, sort: { field: 'search' }, page: 1, pageSize: 1 });
        expect(body.rows.map(labelOf)).toEqual(['history-kept']);
    });

    test('fills the page with included tags and histories in filter.lists', async () => {
        await seedHistories();
        await assignTags('history-kept', ['tag-kept']);

        const body = await list({ filter: { lists: ['characters', 'histories'], search: 'zephyr', tags: { include: ['tag-kept'] } }, sort: { field: 'search' }, page: 1, pageSize: 1 });
        expect(body.rows.map(labelOf)).toEqual(['history-kept']);
    });

    test('fills the page with filter.ids', async () => {
        await seedCharacters();

        const body = await list({ filter: { search: 'zephyr', ids: [String(idOf('kept.png'))] }, sort: { field: 'search' }, page: 1, pageSize: 1 });
        expect(body.rows.map(labelOf)).toEqual(['kept.png']);
    });

    test('fills the page with filter.excludeIds', async () => {
        await seedCharacters();

        const body = await list({ filter: { search: 'zephyr', excludeIds: aboveCharacterIds.map(label => String(idOf(label))) }, sort: { field: 'search' }, page: 1, pageSize: 1 });
        expect(body.rows.map(labelOf)).toEqual(['kept.png']);
    });
});

describe('the list - exclude-only tag filter', () => {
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

        const body = await list({ filter: { search: 'zephyr', tags: { exclude: ['tag-x'] } }, sort: { field: 'search' }, page: 1, pageSize: 10 });
        expect(body.rows.map(labelOf).sort()).toEqual(['b-kept.png', 'd-kept.png']);
    });

    test('returns histories without the excluded tag in search sort', async () => {
        await seedHistories();

        const body = await list({ filter: { lists: ['characters', 'histories'], search: 'zephyr', tags: { exclude: ['tag-x'] } }, sort: { field: 'search' }, page: 1, pageSize: 10 });
        expect(body.rows.map(labelOf).sort()).toEqual(['history-b-kept', 'history-d-kept']);
    });

    test('returns characters without the excluded tag in name sort', async () => {
        await seedCharacters();

        const body = await list({ filter: { search: 'zephyr', tags: { exclude: ['tag-x'] } }, sort: { field: 'name', order: 'asc' }, page: 1, pageSize: 10 });
        expect(body.rows.map(labelOf)).toEqual(['b-kept.png', 'd-kept.png']);
    });

    test('returns histories without the excluded tag in name sort', async () => {
        await seedHistories();

        const body = await list({ filter: { lists: ['characters', 'histories'], search: 'zephyr', tags: { exclude: ['tag-x'] } }, sort: { field: 'name', order: 'asc' }, page: 1, pageSize: 10 });
        expect(body.rows.map(labelOf)).toEqual(['history-b-kept', 'history-d-kept']);
    });
});

describe('relevance paging', () => {
    test('follows cursors through the ranking with exact totals', async () => {
        const card = name => ({ name, data: { name, description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        for (let i = 0; i < 9; i++) await seedCharacterWithFile(`Zeta${i}.png`, card(i % 3 === 0 ? `Zeta Zeta ${i}` : `Zeta ${i}`));
        await seedHistory('zeta-history', { name: 'Zeta History' });
        await seedHistory('other-history', { name: 'Other History' });
        const request = { filter: { lists: ['characters', 'histories'], search: 'zeta' }, sort: { field: 'search' } };

        const whole = await list({ ...request, page: 1, pageSize: 20 });
        expect(whole.total).toBe(10);
        expect(whole.rows).toHaveLength(10);

        const followed = [];
        let cursor;
        for (let page = 1; page <= 4; page++) {
            const reply = await list({ ...request, page, pageSize: 3, ...(cursor ? { cursor } : {}) });
            expect(reply.total).toBe(10);
            followed.push(...reply.rows.map(labelOf));
            cursor = reply.cursor;
        }
        expect(followed).toEqual(whole.rows.map(labelOf));

        const third = await list({ ...request, page: 3, pageSize: 3 });
        expect(third.rows.map(labelOf)).toEqual(whole.rows.map(labelOf).slice(6, 9));
    });

    test('carries page 1\'s idfs in multi-word cursors', async () => {
        const card = name => ({ name, data: { name, description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        for (let i = 0; i < 9; i++) await seedCharacterWithFile(`Eta${i}.png`, card(i % 3 === 0 ? `Eta Theta Theta ${i}` : `Eta Theta ${i}`));
        const request = { filter: { lists: ['characters', 'histories'], search: 'eta theta' }, sort: { field: 'search' } };
        const whole = await list({ ...request, page: 1, pageSize: 20 });
        const followed = [];
        let cursor;
        let firstCursor;
        for (let page = 1; page <= 4; page++) {
            const reply = await list({ ...request, page, pageSize: 3, ...(cursor ? { cursor } : {}) });
            followed.push(...reply.rows.map(labelOf));
            cursor = reply.cursor;
            firstCursor ??= cursor;
        }
        expect(followed).toEqual(whole.rows.map(labelOf));
        expect(firstCursor).toMatch(/^s[^:]+:\d+:[^:,]+,[^:,]+$/);
        const [s, doc, weights] = firstCursor.split(':');
        expect(await list({ ...request, page: 2, pageSize: 3, cursor: `${s}:${doc}:${weights.split(',')[0]}` })).toBe('invalid-cursor');
        expect(await list({ ...request, filter: { lists: ['characters', 'histories'], search: 'theta' }, page: 2, pageSize: 3, cursor: firstCursor })).toBe('invalid-cursor');
    });
});

