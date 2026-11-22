import { describe, test, expect, beforeEach } from '@jest/globals';

import { clearMergedTags, mergedTagTarget, displayedTagIds, deletedAndMergedTags, takeInMergedTags } from '../public/scripts/tag-merges.js';

beforeEach(() => clearMergedTags());

describe('merged tag ids', () => {
    test('renders as its target, once alongside the target', () => {
        takeInMergedTags({ x: 'y', old: 'y' });
        expect(displayedTagIds(['x', 'z'])).toEqual([{ id: 'x', displayedId: 'y' }, { id: 'z', displayedId: 'z' }]);
        expect(displayedTagIds(['x', 'y', 'old']).map(t => t.displayedId)).toEqual(['y']);
        expect(mergedTagTarget('z')).toBe('z');
    });

    test('replaces cached merged tags with their targets on fetch', () => {
        expect(deletedAndMergedTags({ tags: [], deletedIds: ['d'], merged: { x: 'y' } })).toEqual([{ id: 'd' }, { id: 'x', replaceWithId: 'y' }]);
        expect(deletedAndMergedTags({ tags: [], deletedIds: [] })).toEqual([]);
    });

    test('moves a saved filter to the merge target', () => {
        const drops = new Map(deletedAndMergedTags({ deletedIds: [], merged: { x: 'y' } }).map(drop => [drop.id, drop.replaceWithId]));
        expect(drops.get('x')).toBe('y');
    });

    test('keeps nothing merged after a fetch without merges', () => {
        takeInMergedTags(undefined);
        takeInMergedTags({ a: 7, b: 'b' });
        expect(displayedTagIds(['a', 'b']).map(t => t.displayedId)).toEqual(['a', 'b']);
    });
});
