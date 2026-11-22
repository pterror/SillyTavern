import { describe, test, expect, jest, beforeAll, beforeEach } from '@jest/globals';

const powerUser = { fuzzy_search: true };
const fuzzyCalls = [];
let residentCharacters = [];
let residentGroups = [];

function fuzzyMatch(items, term) {
    return items
        .filter(item => item.name.toLowerCase().includes(term.toLowerCase()))
        .map((item, index) => ({ item, score: index / 10 }));
}

jest.unstable_mockModule('../public/scripts/power-user.js', () => ({
    power_user: powerUser,
    fuzzySearchCharacters: (term) => { fuzzyCalls.push(['characters', term]); return fuzzyMatch(residentCharacters, term); },
    fuzzySearchGroups: (term) => { fuzzyCalls.push(['groups', term]); return fuzzyMatch(residentGroups, term); },
    fuzzySearchTags: () => [],
    fuzzySearchPersonas: () => [],
    fuzzySearchWorldInfo: () => [],
}));
jest.unstable_mockModule('../public/scripts/tags.js', () => ({ isTagAssignedToKey: () => false }));
jest.unstable_mockModule('../public/scripts/utils.js', () => ({
    includesIgnoreCaseAndAccents: (text, term) => String(text ?? '').toLowerCase().includes(String(term).toLowerCase()),
}));

/** @type {typeof import('../public/scripts/filters.js')} */
let filters;

beforeAll(async () => {
    filters = await import('../public/scripts/filters.js');
});

const anna = { avatar: 'anna.png', name: 'Anna' };
const annabel = { avatar: 'annabel.png', name: 'Annabel' };
const bo = { avatar: 'bo.png', name: 'Bo' };
const annaGroup = { id: 'g-anna', name: 'Anna Group' };
const boGroup = { id: 'g-bo', name: 'Bo Group' };

const page = [
    { type: 'character', id: anna.avatar, item: anna },
    { type: 'character', id: bo.avatar, item: bo },
    { type: 'group', id: annaGroup.id, item: annaGroup },
    { type: 'group', id: boGroup.id, item: boGroup },
];

beforeEach(() => {
    fuzzyCalls.length = 0;
    powerUser.fuzzy_search = true;
    residentCharacters = [anna, annabel, bo];
    residentGroups = [annaGroup, boGroup];
});

describe('FilterHelper.searchFilter', () => {
    test('has no server rank map to take matches from', () => {
        const helper = new filters.FilterHelper(() => {});
        expect(helper).not.toHaveProperty('serverSearchResults');
        expect(helper).not.toHaveProperty('setServerSearchResults');
        expect(helper).not.toHaveProperty('usesServerSearchResults');
    });

    test('keeps fuzzy matches in their order when fuzzy search is on', () => {
        const helper = new filters.FilterHelper(() => {});
        helper.setFilterData(filters.FILTER_TYPES.SEARCH, 'anna', true);

        const result = helper.searchFilter(page);

        expect(result.map(entity => `${entity.type}.${entity.id}`)).toEqual(['character.anna.png', 'group.g-anna']);
        expect(fuzzyCalls).toEqual([['characters', 'anna'], ['groups', 'anna']]);
    });

    test('runs fuzzy search with the fav filter selected', () => {
        const helper = new filters.FilterHelper(() => {});
        helper.setFilterData(filters.FILTER_TYPES.FAV, filters.FILTER_STATES.SELECTED.key, true);
        helper.setFilterData(filters.FILTER_TYPES.SEARCH, 'bo', true);

        const result = helper.searchFilter(page);

        expect(result.map(entity => `${entity.type}.${entity.id}`)).toEqual(['character.bo.png', 'group.g-bo']);
        expect(fuzzyCalls).toEqual([['characters', 'bo'], ['groups', 'bo']]);
    });

    test('adds no fuzzy match missing from the given rows', () => {
        const helper = new filters.FilterHelper(() => {});
        helper.setFilterData(filters.FILTER_TYPES.SEARCH, 'annabel', true);

        expect(helper.searchFilter(page)).toEqual([]);
    });

    test('matches names by substring when fuzzy search is off', () => {
        powerUser.fuzzy_search = false;
        const helper = new filters.FilterHelper(() => {});
        helper.setFilterData(filters.FILTER_TYPES.SEARCH, 'group', true);

        const result = helper.searchFilter(page);

        expect(result.map(entity => `${entity.type}.${entity.id}`)).toEqual(['group.g-anna', 'group.g-bo']);
        expect(fuzzyCalls).toEqual([]);
    });

    test('returns the rows unchanged without a search term', () => {
        const helper = new filters.FilterHelper(() => {});
        expect(helper.searchFilter(page)).toBe(page);
        expect(fuzzyCalls).toEqual([]);
    });
});
