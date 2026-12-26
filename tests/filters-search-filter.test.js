import { describe, test, expect, jest, beforeAll, beforeEach, mock } from 'bun:test';

const powerUser = { fuzzy_search: true };
const fuzzyCalls = [];
let residentCharacters = [];

function fuzzyMatch(items, term) {
    return items
        .filter(item => item.name.toLowerCase().includes(term.toLowerCase()))
        .map((item, index) => ({ item, score: index / 10 }));
}

mock.module('../public/scripts/power-user.js', () => ({
    power_user: powerUser,
    fuzzySearchCharacters: (term) => { fuzzyCalls.push(['characters', term]); return fuzzyMatch(residentCharacters, term); },
    fuzzySearchTags: () => [],
    fuzzySearchWorldInfo: () => [],
}));
mock.module('../public/scripts/tags.js', () => ({ isTagAssignedToKey: () => false }));
mock.module('../public/scripts/utils.js', () => ({
    includesIgnoreCaseAndAccents: (text, term) => String(text ?? '').toLowerCase().includes(String(term).toLowerCase()),
}));

/** @type {typeof import('../public/scripts/filters.js')} */
let filters;

beforeAll(async () => {
    filters = await import('../public/scripts/filters.js');
});

const anna = { id: '1', name: 'Anna' };
const annabel = { id: '2', name: 'Annabel' };
const bo = { id: '3', name: 'Bo' };

const page = [
    { type: 'character', id: anna.id, item: anna },
    { type: 'character', id: bo.id, item: bo },
];

beforeEach(() => {
    fuzzyCalls.length = 0;
    powerUser.fuzzy_search = true;
    residentCharacters = [anna, annabel, bo];
});

describe('FilterHelper.searchFilter', () => {

    test('keeps fuzzy matches in their order when fuzzy search is on', () => {
        const helper = new filters.FilterHelper(() => {});
        helper.setFilterData(filters.FILTER_TYPES.SEARCH, 'anna', true);

        const result = helper.searchFilter(page);

        expect(result.map(entity => `${entity.type}.${entity.id}`)).toEqual(['character.1']);
        expect(fuzzyCalls).toEqual([['characters', 'anna']]);
    });

    test('adds no fuzzy match missing from the given rows', () => {
        const helper = new filters.FilterHelper(() => {});
        helper.setFilterData(filters.FILTER_TYPES.SEARCH, 'annabel', true);

        expect(helper.searchFilter(page)).toEqual([]);
    });

    test('matches names by substring when fuzzy search is off', () => {
        powerUser.fuzzy_search = false;
        const helper = new filters.FilterHelper(() => {});
        helper.setFilterData(filters.FILTER_TYPES.SEARCH, 'an', true);

        const result = helper.searchFilter(page);

        expect(result.map(entity => `${entity.type}.${entity.id}`)).toEqual(['character.1']);
        expect(fuzzyCalls).toEqual([]);
    });

    test('returns the rows unchanged without a search term', () => {
        const helper = new filters.FilterHelper(() => {});
        expect(helper.searchFilter(page)).toBe(page);
        expect(fuzzyCalls).toEqual([]);
    });
});
