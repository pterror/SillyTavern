import { describe, test, expect, beforeEach } from 'bun:test';

import { clearMergedTags, mergedTagTarget, displayedTagIds, deletedAndMergedTags, takeInMergedTags } from '../public/scripts/tag-merges.js';

beforeEach(() => clearMergedTags());

describe('tag-merges', () => {
    test('displayedTagIds maps merged ids to their target and dedupes', () => {
        takeInMergedTags({ x: 'y', old: 'y' });
        expect(displayedTagIds(['x', 'z'])).toEqual([{ id: 'x', displayedId: 'y' }, { id: 'z', displayedId: 'z' }]);
        expect(displayedTagIds(['x', 'y', 'old']).map(t => t.displayedId)).toEqual(['y']);
        expect(mergedTagTarget('z')).toBe('z');
    });

    test('deletedAndMergedTags lists deleted ids and merged ids with replaceWithId', () => {
        expect(deletedAndMergedTags({ tags: [], deletedIds: ['d'], merged: { x: 'y' } })).toEqual([{ id: 'd' }, { id: 'x', replaceWithId: 'y' }]);
        expect(deletedAndMergedTags({ tags: [], deletedIds: [] })).toEqual([]);
    });

    test('takeInMergedTags clears on undefined and ignores non-string targets', () => {
        takeInMergedTags(undefined);
        takeInMergedTags({ a: 7, b: 'b' });
        expect(displayedTagIds(['a', 'b']).map(t => t.displayedId)).toEqual(['a', 'b']);
    });
});
