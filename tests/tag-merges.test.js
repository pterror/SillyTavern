import { describe, test, expect, beforeEach } from '@jest/globals';

import { clearMergedTags, mergedTagTarget, shownTagIds, tagReadDrops, takeInMergedTags } from '../public/scripts/tag-merges.js';

beforeEach(() => clearMergedTags());

describe('merged tag ids', () => {
    test('renders as its target, once alongside the target', () => {
        takeInMergedTags({ x: 'y', old: 'y' });
        expect(shownTagIds(['x', 'z'])).toEqual([{ id: 'x', shownId: 'y' }, { id: 'z', shownId: 'z' }]);
        expect(shownTagIds(['x', 'y', 'old']).map(t => t.shownId)).toEqual(['y']);
        expect(mergedTagTarget('z')).toBe('z');
    });

    test('replaces cached merged tags with their targets on fetch', () => {
        expect(tagReadDrops({ tags: [], gone: ['d'], merged: { x: 'y' } })).toEqual([{ id: 'd' }, { id: 'x', replaceWithId: 'y' }]);
        expect(tagReadDrops({ tags: [], gone: [] })).toEqual([]);
    });

    test('moves a saved filter to the merge target', () => {
        const drops = new Map(tagReadDrops({ gone: [], merged: { x: 'y' } }).map(drop => [drop.id, drop.replaceWithId]));
        expect(drops.get('x')).toBe('y');
    });

    test('keeps nothing merged after a fetch without merges', () => {
        takeInMergedTags(undefined);
        takeInMergedTags({ a: 7, b: 'b' });
        expect(shownTagIds(['a', 'b']).map(t => t.shownId)).toEqual(['a', 'b']);
    });
});
