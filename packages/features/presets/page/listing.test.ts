import { expect, test } from 'vite-plus/test';
import type { AnyPreset, PresetGroup } from '../protocol.ts';
import { RECENT_SHOWN, grouped, matches, recentOf, recentStore, used } from './listing.ts';

const preset = (key: string, name: string, group: PresetGroup): AnyPreset => ({
    key,
    name,
    group,
    settings: {},
    statements: [],
});

const all = [
    preset('a', 'Gemma 4 sampling', 'sampling'),
    preset('b', 'ChatML', 'template'),
    preset('c', 'Gemma 4 template', 'template'),
    preset('d', 'Roleplay', 'mixed'),
];

test('matches every word or quoted phrase of a search, ignoring case', () => {
    expect(matches('Gemma 4 sampling', 'gemma SAMP')).toBe(true);
    expect(matches('Gemma 4 sampling', '"4 samp"')).toBe(true);
    expect(matches('Gemma 4 sampling', 'gemma chatml')).toBe(false);
    expect(matches('anything', '  ')).toBe(true);
});

test('groups the matching presets in group order, leaving out empty groups', () => {
    expect(grouped(all, '').map(({ group, presets }) => [group, presets.map((p) => p.key)])).toEqual([
        ['sampling', ['a']],
        ['template', ['b', 'c']],
        ['mixed', ['d']],
    ]);
    expect(grouped(all, 'gemma').map(({ group, presets }) => [group, presets.map((p) => p.key)])).toEqual([
        ['sampling', ['a']],
        ['template', ['c']],
    ]);
});

test('lists recent presets newest first, skipping gone ones, at most a few', () => {
    expect(recentOf(['c', 'gone', 'a'], all).map((p) => p.key)).toEqual(['c', 'a']);
    const many = Array.from({ length: 9 }, (_, index) => preset(String(index), String(index), 'other'));
    expect(
        recentOf(
            many.map((p) => p.key),
            many,
        ),
    ).toHaveLength(RECENT_SHOWN);
    expect(used(['a', 'b', 'c'], 'c')).toEqual(['c', 'a', 'b']);
    expect(
        used(
            Array.from({ length: 30 }, (_, index) => String(index)),
            'new',
        ),
    ).toHaveLength(20);
});

test('remembers recent presets in storage, and nothing without it', () => {
    const store = recentStore(window.localStorage);
    window.localStorage.removeItem('presets/recent');
    store.use('a');
    store.use('b');
    expect(recentStore(window.localStorage).read()).toEqual(['b', 'a']);
    window.localStorage.setItem('presets/recent', 'not json');
    expect(store.read()).toEqual([]);
    expect(recentStore(null).use('a')).toEqual(['a']);
    expect(recentStore(null).read()).toEqual([]);
});
