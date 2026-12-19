import { describe, test, expect } from 'bun:test';

import { applyChanges, baselineAfter, baselineOf, changeOps, changesSince, metadataChanges, replaceInPlace } from '../public/scripts/state-sync.js';

describe('state-sync chat_metadata', () => {
    test('metadataChanges returns null when only integrity changed', () => {
        const metadata = { note: 'a', scene: { at: 'inn' }, integrity: 's1' };
        expect(metadataChanges(metadata, baselineOf(metadata))).toBeNull();
        expect(metadataChanges({ ...metadata, integrity: 's2' }, baselineOf(metadata))).toBeNull();
    });

    test('metadataChanges sets changed keys and unsets deleted ones', () => {
        const baseline = baselineOf({ note: 'a', scene: 'inn', list: [1] });
        expect(metadataChanges({ note: 'b', list: [1], gold: 0 }, baseline)).toEqual({ set: { note: 'b', gold: 0 }, unset: ['scene'] });
    });

    test('metadataChanges returns null against baselineAfter', () => {
        const before = { note: 'a', scene: 'inn' };
        const cases = [
            { note: 'b' },
            { note: 'a' },
            {},
            { note: 'a', scene: 'inn', xp: { level: 2 } },
        ];
        for (const after of cases) {
            const changes = metadataChanges(after, baselineOf(before));
            expect(metadataChanges(after, baselineAfter(baselineOf(before), changes))).toBeNull();
        }
    });

    test('replaceInPlace replaces keys and their order', () => {
        const target = { note: 'a', old: 1 };
        replaceInPlace(target, { scene: 'x', note: 'b' });
        expect(target).toEqual({ scene: 'x', note: 'b' });
        expect(Object.keys(target)).toEqual(['scene', 'note']);
    });
});

describe('state-sync during a reply', () => {
    test('changesSince returns the changes made after the start', () => {
        const baseline = baselineOf({ note: 'a', mood: 'calm', hp: 3 });
        const atStart = { note: 'typed', mood: 'calm', hp: 2 };
        const now = { note: 'typed', scene: 'x', hp: 3 };
        const since = changesSince(metadataChanges(atStart, baseline), metadataChanges(now, baseline), now);
        expect(since).toEqual({ set: { scene: 'x', hp: 3 }, unset: ['mood'] });
        expect(changesSince(metadataChanges(atStart, baseline), metadataChanges(atStart, baseline), atStart)).toBeNull();
        expect(changesSince(null, null, {})).toBeNull();
    });

    test('changeOps converts set and unset to ops', () => {
        expect(changeOps({ set: { scene: 'x' }, unset: ['mood'] })).toEqual([
            { key: 'scene', value: 'x' },
            { key: 'mood' },
        ]);
    });

    test('applyChanges applies set and unset', () => {
        const target = { note: 'server', other: 1 };
        applyChanges(target, { set: { note: 'mine' }, unset: ['other'] });
        expect(target).toEqual({ note: 'mine' });
    });
});
