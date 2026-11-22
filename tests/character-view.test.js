import { describe, test, expect } from '@jest/globals';
import { canonicalSearchField, parseSearchText, sameView, serializeSearchText, viewToQueryState } from '../public/scripts/character-view.js';

/** @returns {import('../public/scripts/character-view.js').CharacterView} */
function view(overrides = {}) {
    return {
        text: '',
        conditions: [],
        tags: { include: [], exclude: [] },
        fav: undefined,
        group: undefined,
        sort: { field: 'name', order: 'asc' },
        folderCase: 'none',
        ...overrides,
    };
}

describe('character view', () => {
    test('maps aliases to their canonical field', () => {
        expect(canonicalSearchField('by')).toBe('creator');
        expect(canonicalSearchField('Author')).toBe('creator');
        expect(canonicalSearchField('desc')).toBe('description');
        expect(canonicalSearchField('members')).toBe('member');
        expect(canonicalSearchField('http')).toBeNull();
    });

    test('splits a search string into conditions and free text', () => {
        expect(parseSearchText('vampire by:alice -tag:"slow burn" http://x.y castle')).toEqual({
            text: 'vampire http://x.y castle',
            conditions: [
                { field: 'creator', op: 'contains', value: 'alice' },
                { field: 'tag', op: 'not_contains', value: '"slow burn"' },
            ],
        });
        expect(parseSearchText('   ')).toEqual({ text: '', conditions: [] });
    });

    test('round-trips a view through its serialized form', () => {
        const written = serializeSearchText({
            text: 'castle',
            conditions: [{ field: 'creator', op: 'contains', value: 'alice' }, { field: 'name', op: 'not_contains', value: 'bob' }],
        });
        expect(written).toBe('creator:alice -name:bob castle');
        expect(parseSearchText(written)).toEqual({
            text: 'castle',
            conditions: [{ field: 'creator', op: 'contains', value: 'alice' }, { field: 'name', op: 'not_contains', value: 'bob' }],
        });
    });

    test('sends nothing for an empty condition', () => {
        expect(serializeSearchText({ text: '', conditions: [{ field: 'name', op: 'contains', value: '  ' }] })).toBe('');
    });

    test('builds the request with the seed only for random sort', () => {
        const state = viewToQueryState(view({
            text: 'castle',
            conditions: [{ field: 'creator', op: 'contains', value: 'alice' }],
            tags: { include: ['t1'], exclude: ['t2'] },
            fav: true,
            group: false,
            sort: { field: 'date_added', order: 'desc' },
        }), { includeGroups: true });
        expect(state).toEqual({
            searchTerm: 'creator:alice castle',
            tagsInclude: ['t1'],
            tagsExclude: ['t2'],
            tagsMode: 'and',
            ranges: undefined,
            fav: true,
            sortField: 'date_added',
            sortOrder: 'desc',
            randomSeed: undefined,
            includeGroups: true,
            group: false,
            folder: 'none',
        });
        expect(viewToQueryState(view({ sort: { field: 'random', order: 'asc', seed: 42 } })).randomSeed).toBe(42);
    });

    test('treats differently spelled views as equal', () => {
        const a = view({ text: 'castle', conditions: [{ field: 'creator', op: 'contains', value: 'alice' }], tags: { include: ['b', 'a'], exclude: [] } });
        const b = view({ ...parseSearchText('creator:alice castle'), tags: { include: ['a', 'b'], exclude: [] } });
        expect(sameView(a, b)).toBe(true);
        expect(sameView(a, view({ ...a, fav: true }))).toBe(false);
    });

    test('sends ranges without empty bounds or unknown fields', () => {
        const state = viewToQueryState(view({ ranges: { chat_size: { min: 10 }, data_size: {}, bogus: { min: 1 } } }));
        expect(state.ranges).toEqual({ chat_size: { min: 10 } });
        expect(viewToQueryState(view({ ranges: { data_size: {} } })).ranges).toBeUndefined();
        expect(sameView(view({ ranges: { chat_size: { min: 10 } } }), view({}))).toBe(false);
        expect(sameView(view({ ranges: { data_size: {} } }), view({}))).toBe(true);
    });

    test('combines included tags with "or" only for two or more', () => {
        expect(viewToQueryState(view({ tags: { include: ['a', 'b'], exclude: [], mode: 'or' } })).tagsMode).toBe('or');
        expect(viewToQueryState(view({ tags: { include: ['a'], exclude: [], mode: 'or' } })).tagsMode).toBe('and');
        const and = view({ tags: { include: ['a', 'b'], exclude: [], mode: 'and' } });
        expect(sameView(and, view({ tags: { include: ['a', 'b'], exclude: [], mode: 'or' } }))).toBe(false);
        expect(sameView(view({ tags: { include: ['a'], exclude: [] } }), view({ tags: { include: ['a'], exclude: [], mode: 'or' } }))).toBe(true);
    });
});
