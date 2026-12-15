import { describe, test, expect, jest, beforeAll, afterAll, beforeEach, afterEach, mock } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const originalCwd = process.cwd();
const USER_HANDLE = 'sort-fallback-test-user';
const noop = () => {};

function createFakeLocalforageInstance() {
    const records = new Map();
    return {
        getItem: async key => (records.has(key) ? structuredClone(records.get(key)) : null),
        setItem: async (key, value) => { records.set(key, structuredClone(value)); return value; },
        removeItem: async key => { records.delete(key); },
        clear: async () => { records.clear(); },
        keys: async () => [...records.keys()],
        iterate: async () => {},
    };
}

const powerUser = { fuzzy_search: false };
/** The view settings the list reads, by whole name. */
const viewSettings = new Map();
const sortView = { set sort_field(value) { viewSettings.set('character_list/sort_field', value); }, set sort_order(value) { viewSettings.set('character_list/sort_order', value); } };

mock.module('../public/lib.js', () => ({
    localforage: { createInstance: createFakeLocalforageInstance },
}));
mock.module('../public/scripts/user.js', () => ({ getCurrentUserHandle: () => USER_HANDLE }));
mock.module('../public/scripts/request-headers.js', () => ({
    getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
}));
mock.module('../public/scripts/RossAscends-mods.js', () => ({ showHotswapFavs: noop, renderHotswap: noop }));
mock.module('../public/scripts/character-store.js', () => ({
    characters: [],
    charactersStore: { get: () => undefined, has: () => false, onChange: () => noop, reindex: noop, reset: noop },
    resolveCharacterRef: () => undefined,
    this_avatar: undefined,
}));
mock.module('../public/scripts/group-chats.js', () => ({ getGroupAvatarView: () => ({ images: [], custom: false }), applyCachedGroupChanges: async () => {}, openGroupById: async () => {}, selected_group: null }));
mock.module('../public/scripts/power-user.js', () => ({
    power_user: powerUser,
    sortEntitiesList: () => { throw new Error('the list is never sorted in the browser'); },
    fuzzySearchCharacters: () => { throw new Error('the list is never searched in the browser'); },
    fuzzySearchGroups: () => { throw new Error('the list is never searched in the browser'); },
    fuzzySearchWorldInfo: () => [],
    fuzzySearchTags: () => [],
    showsAvatarFilenames: () => false,
    auxiliaryField: () => 'character_version',
}));
mock.module('../public/scripts/utils.js', () => ({
    debounce: fn => fn,
    delay: async () => {},
    PAGINATION_TEMPLATE: '',
    localizePagination: noop,
    includesIgnoreCaseAndAccents: (text, term) => String(text ?? '').toLowerCase().includes(String(term).toLowerCase()),
}));
mock.module('../public/scripts/tags.js', () => ({
    characterTagFilterUi: () => ({}),
    printListTagFilters: noop,
    watchTagFilterBar: () => noop,
    tagQuerySortField: () => 'manual',
    takeInExtensionTagWrites: noop,
    searchTagsByName: async () => ({ rows: [], cursor: null }),
    readTagsForIds: async () => ({ tags: new Map(), gone: new Set() }),
    tags: [],
    filterByTagState: noop,
    isBogusFolder: () => false,
    isBogusFolderOpen: noop,
    getTagBlock: noop,
    printTagFilters: noop,
    inlineTagView: () => [],
    tag_filter_type: {},
    compareTagsForSort: () => 0,
    applyTagsOnCharacterSelect: noop,
    applyTagsOnGroupSelect: noop,
    tagsStore: {},
    cachedTagsForIds: () => [],
    isTagAssignedToKey: () => { throw new Error('the list never reads tag assignments in the browser'); },
}));
mock.module('../public/scripts/view-state.js', () => {
    const get = (name, fallback) => (viewSettings.has(name) ? viewSettings.get(name) : fallback);
    const set = (name, value) => (value === undefined ? viewSettings.delete(name) : viewSettings.set(name, value));
    const handle = (family) => {
        const name = key => `${family}/${key}`;
        return { family, name, get: (key, fallback) => get(name(key), fallback), set: (key, value) => set(name(key), value),
            watch: () => noop, refresh: async () => {}, store: { get: key => get(name(key)), set: (key, value) => set(name(key), value) } };
    };
    return { viewState: get, setViewState: set, viewStore: { get: name => get(name), set }, watchViewState: () => noop, viewHandle: handle };
});
mock.module('../public/scripts/random-sort.js', () => ({ getRandomSortSeed: () => 42, rerollRandomSortSeed: () => 43 }));
mock.module('../public/scripts/i18n.js', () => ({ t: (strings, ...values) => String.raw(strings, ...values) }));
mock.module('../public/scripts/personas.js', () => ({ updatePersonaConnectionsAvatarList: noop, takePersonaChanges: async () => {} }));
mock.module('../public/scripts/popup.js', () => ({ Popup: { show: { text: async () => {} } } }));
mock.module('../public/scripts/templates.js', () => ({ renderTemplateAsync: async () => '' }));
mock.module('../public/scripts/util/AccountStorage.js', () => ({ accountStorage: {} }));
mock.module('../public/scripts/events.js', () => ({ event_types: {}, eventSource: { on: noop, emit: async () => {} } }));
mock.module('../public/script.js', () => ({
    saveSettingsDebounced: noop,
    default_avatar: '',
    getCurrentCharacter: noop,
    characterThumbnail: () => '',
    per_page_default: 50,
    selectCharacterByAvatar: async () => {},
    characterGroupOverlay: {},
    unshallowCharacter: async () => {},
}));

globalThis.toastr = { error: noop, warning: noop, info: noop, success: noop };
let searchOptionSelected = false;
globalThis.$ = () => ({ is: () => searchOptionSelected });

const realFetch = globalThis.fetch;

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;
/** @type {typeof import('../src/character-card-parser.js')} */
let cardParser;
/** @type {typeof import('../public/scripts/character-list.js')} */
let characterList;
/** @type {typeof import('../public/scripts/character-repository.js')} */
let repository;
/** @type {typeof import('../public/scripts/filters.js')} */
let filters;
/** @type {import('node:http').Server} */
let server;
let baseUrl;
/** @type {any} */
let directories;
let queryRequests;
let warnings;

beforeAll(async () => {

    fixture = await import('./converted-user.fixture.js');
    cardParser = await import('../src/character-card-parser.js');
    const { router } = await import('../src/endpoints/characters.js');
    const groupsModule = await import('../src/endpoints/groups.js');
    characterList = await import('../public/scripts/character-list.js');
    repository = await import('../public/scripts/character-repository.js');
    filters = await import('../public/scripts/filters.js');

    const express = (await import('express')).default;
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        req.user = user.user;
        next();
    });
    app.use('/api/characters', router);
    app.use('/api/groups', groupsModule.router);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
});

afterAll(() => new Promise(resolve => server.close(resolve)));

beforeEach(async () => {
    user = await fixture.emptyUser('st-character-list-sort-fallback-test-');
    directories = user.directories;
    globalThis.DATA_ROOT = user.dataRoot;
    sortView.sort_field = 'name';
    sortView.sort_order = 'asc';
    searchOptionSelected = false;
    const { FILTER_TYPES } = filters;
    const filter = characterList.entitiesFilter;
    filter.setFilterData(FILTER_TYPES.SEARCH, '', true);
    filter.setFilterData(FILTER_TYPES.FAV, false, true);
    filter.setFilterData(FILTER_TYPES.GROUP, false, true);
    filter.setFilterData(FILTER_TYPES.TAG, { excluded: [], selected: [] }, true);

    queryRequests = [];
    warnings = [];
    globalThis.toastr.warning = (message, title) => { warnings.push([title, message]); };
    globalThis.fetch = jest.fn(async (url, init) => {
        if (url === '/api/characters/query') queryRequests.push(JSON.parse(String(init?.body)));
        return realFetch(String(url).startsWith('/') ? `${baseUrl}${url}` : url, init);
    });
});

afterEach(async () => {
    globalThis.fetch = realFetch;
    globalThis.toastr.warning = noop;
    jest.restoreAllMocks();
    await user.close();
});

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
    await user.store.lib.writeCard(directories, avatar, card);
}

/**
 * @param {string} id
 * @param {string} name
 */
async function seedGroup(id, name) {
    const group = { id, name, members: [], chats: [], fav: false };
    await user.store.lib.writeGroup(group);
}

const NAME_ASC = { field: 'name', order: 'asc' };

/** @param {any} row */
const rowKey = row => {
    const { type, item } = repository.normalizeQueryRow(row);
    return type === 'group' ? `group:${item.id}` : item.avatar;
};

/**
 * @param {object} filter
 * @param {object|undefined} sort
 */
function queryPage(filter, sort, pageSize = 10) {
    return characterList.queryWithSortFallback(filter, sort,
        trySort => repository.characterRepository.query(filter, trySort, 1, pageSize, ['rows', 'total']));
}

describe('queryWithSortFallback', () => {
    test('falls back to name order for a rejected sort with one warning per sort', async () => {
        await seedCharacter('Cara.png');
        await seedCharacter('Abe.png');
        await seedGroup('g1', 'Bea');

        const filter = { includeGroups: true };
        const first = await queryPage(filter, { field: 'nonsense-a', order: 'desc' });
        expect(first.sort).toEqual(NAME_ASC);
        expect(first.result.rows.map(rowKey)).toEqual(['Abe.png', 'group:g1', 'Cara.png']);
        expect(queryRequests.map(body => body.sort)).toEqual([{ field: 'nonsense-a', order: 'desc' }, NAME_ASC]);
        expect(warnings).toHaveLength(1);
        expect(warnings[0][1]).toContain('"nonsense-a"');

        queryRequests.length = 0;
        const again = await queryPage(filter, { field: 'nonsense-a', order: 'asc' });
        expect(again.sort).toEqual(NAME_ASC);
        expect(queryRequests.map(body => body.sort)).toEqual([{ field: 'nonsense-a', order: 'asc' }, NAME_ASC]);
        expect(warnings).toHaveLength(1);

        await queryPage(filter, { field: 'nonsense-b', order: 'asc' });
        expect(warnings).toHaveLength(2);
        expect(warnings[1][1]).toContain('"nonsense-b"');
    }, 30000);

    test('uses a known sort without a warning', async () => {
        await seedCharacter('Abe.png');
        await seedCharacter('Cara.png');

        const sort = { field: 'name', order: 'desc' };
        const sortedPage = await queryPage({}, sort);
        expect(sortedPage.sort).toBe(sort);
        expect(sortedPage.result.rows.map(rowKey)).toEqual(['Cara.png', 'Abe.png']);
        expect(queryRequests.map(body => body.sort)).toEqual([sort]);
        expect(warnings).toEqual([]);
    }, 30000);

    test('uses name order for relevance without a search term', async () => {
        await seedCharacter('Cara.png');
        await seedCharacter('Abe.png');

        const sortedPage = await queryPage({}, { field: 'search', order: 'asc' });
        expect(sortedPage.sort).toEqual(NAME_ASC);
        expect(sortedPage.result.rows.map(rowKey)).toEqual(['Abe.png', 'Cara.png']);
        expect(queryRequests.map(body => body.sort)).toEqual([NAME_ASC]);
        expect(warnings).toHaveLength(1);
        expect(warnings[0][1]).toContain('"search"');
    }, 30000);

    test('passes other failures to the caller without a warning', async () => {
        await seedCharacter('Abe.png');

        const failing = characterList.queryWithSortFallback({}, { field: 'random', order: 'asc' },
            trySort => repository.characterRepository.query({}, trySort, 1, 10, ['rows']));
        await expect(failing).rejects.toMatchObject({ reason: 'random-seed-required' });
        expect(queryRequests).toHaveLength(1);
        expect(warnings).toEqual([]);
    }, 30000);

    test('falls back to relevance order for a rejected sort with a search term', async () => {
        await seedCharacter('Vlad.png', { name: 'Vlad the Vampire', file: true });
        await seedCharacter('Human.png', { name: 'Human', file: true });

        const filter = { search: 'vampire', includeGroups: true };
        let sortedPage;
        const deadline = Date.now() + 10000;
        do {
            await new Promise(resolve => setTimeout(resolve, 100));
            sortedPage = await queryPage(filter, { field: 'nonsense-search', order: 'asc' });
        } while (sortedPage.result.rows.length === 0 && Date.now() < deadline);

        expect(sortedPage.sort).toEqual({ field: 'search', order: 'asc' });
        expect(sortedPage.result.rows.map(rowKey)).toEqual(['Vlad.png']);
        expect(queryRequests.slice(0, 2).map(body => body.sort)).toEqual([{ field: 'nonsense-search', order: 'asc' }, { field: 'search', order: 'asc' }]);
        expect(warnings).toHaveLength(1);
        expect(warnings[0][1]).toContain('"nonsense-search"');
    }, 30000);
});

describe('findCharacterListPage', () => {
    const byAvatar = avatar => entity => entity.type === 'character' && entity.item.avatar === avatar;

    test('returns the page of an entity in list order, or -1', async () => {
        for (let i = 0; i < 25; i++) await seedCharacter(`c${String(i).padStart(2, '0')}.png`);
        await seedGroup('g1', 'c12x');

        expect(await characterList.findCharacterListPage(byAvatar('c00.png'), 10)).toBe(1);
        expect(await characterList.findCharacterListPage(byAvatar('c09.png'), 10)).toBe(1);
        expect(await characterList.findCharacterListPage(byAvatar('c10.png'), 10)).toBe(2);
        expect(await characterList.findCharacterListPage(entity => entity.type === 'group' && entity.item.id === 'g1', 10)).toBe(2);
        expect(await characterList.findCharacterListPage(byAvatar('c19.png'), 10)).toBe(3);
        expect(await characterList.findCharacterListPage(byAvatar('nobody.png'), 10)).toBe(-1);
        expect(queryRequests.every(body => body.sort?.field === 'name' && body.sort.order === 'asc' && body.filter.includeGroups === true)).toBe(true);

        sortView.sort_order = 'desc';
        expect(await characterList.findCharacterListPage(byAvatar('c24.png'), 10)).toBe(1);
        expect(await characterList.findCharacterListPage(byAvatar('c00.png'), 10)).toBe(3);
        expect(warnings).toEqual([]);
    }, 60000);

    test('does not find an entity the filters exclude', async () => {
        for (let i = 0; i < 6; i++) await seedCharacter(`c${i}.png`, { fav: i % 2 === 1 });

        const { FILTER_TYPES, FILTER_STATES } = filters;
        characterList.entitiesFilter.setFilterData(FILTER_TYPES.FAV, FILTER_STATES.SELECTED.key, true);
        expect(await characterList.findCharacterListPage(byAvatar('c0.png'), 1)).toBe(-1);
        expect(await characterList.findCharacterListPage(byAvatar('c1.png'), 1)).toBe(1);
        expect(await characterList.findCharacterListPage(byAvatar('c5.png'), 1)).toBe(3);
        expect(queryRequests.every(body => body.filter.fav === true)).toBe(true);
    }, 30000);

    test('applies the Groups filter', async () => {
        for (let i = 0; i < 3; i++) await seedCharacter(`c${i}.png`);
        await seedGroup('g1', 'c0x');
        await seedGroup('g2', 'c1x');
        const isGroup = id => entity => entity.type === 'group' && entity.item.id === id;

        const { FILTER_TYPES, FILTER_STATES } = filters;
        characterList.entitiesFilter.setFilterData(FILTER_TYPES.GROUP, FILTER_STATES.SELECTED.key, true);
        expect(await characterList.findCharacterListPage(byAvatar('c0.png'), 1)).toBe(-1);
        expect(await characterList.findCharacterListPage(isGroup('g2'), 1)).toBe(2);
        expect(queryRequests.every(body => body.filter.group === true)).toBe(true);

        queryRequests.length = 0;
        characterList.entitiesFilter.setFilterData(FILTER_TYPES.GROUP, FILTER_STATES.EXCLUDED.key, true);
        expect(await characterList.findCharacterListPage(isGroup('g1'), 1)).toBe(-1);
        expect(await characterList.findCharacterListPage(byAvatar('c2.png'), 1)).toBe(3);
        expect(queryRequests.every(body => body.filter.group === false)).toBe(true);
    }, 30000);

    test('uses name order with a warning for a rejected saved sort', async () => {
        for (let i = 0; i < 5; i++) await seedCharacter(`c${i}.png`);
        sortView.sort_field = 'nonsense-find';
        sortView.sort_order = 'desc';

        expect(await characterList.findCharacterListPage(byAvatar('c3.png'), 2)).toBe(2);
        expect(queryRequests.map(body => body.sort)).toEqual([{ field: 'nonsense-find', order: 'desc' }, NAME_ASC]);
        expect(warnings).toHaveLength(1);
        expect(warnings[0][1]).toContain('"nonsense-find"');
    }, 30000);

    test('uses the saved sort for "Search" without a term', async () => {
        for (let i = 0; i < 3; i++) await seedCharacter(`c${i}.png`);
        searchOptionSelected = true;
        sortView.sort_order = 'desc';

        expect(await characterList.findCharacterListPage(byAvatar('c2.png'), 1)).toBe(1);
        expect(queryRequests.map(body => body.sort)).toEqual([{ field: 'name', order: 'desc' }]);
        expect(warnings).toEqual([]);
    }, 30000);

    test('reads the list in chunks past the first', async () => {
        const count = 1003;
        for (let i = 0; i < count; i++) await seedCharacter(`c${String(i).padStart(4, '0')}.png`);

        expect(await characterList.findCharacterListPage(byAvatar('c0999.png'), 7)).toBe(Math.floor(999 / 7) + 1);
        expect(queryRequests.map(body => [body.page, body.pageSize])).toEqual([[1, 1000]]);

        queryRequests.length = 0;
        expect(await characterList.findCharacterListPage(byAvatar('c1002.png'), 7)).toBe(Math.floor(1002 / 7) + 1);
        expect(queryRequests.map(body => [body.page, body.pageSize])).toEqual([[1, 1000], [2, 1000]]);

        queryRequests.length = 0;
        expect(await characterList.findCharacterListPage(byAvatar('nobody.png'), 7)).toBe(-1);
        expect(queryRequests.map(body => body.page)).toEqual([1, 2]);
    }, 120000);
});
