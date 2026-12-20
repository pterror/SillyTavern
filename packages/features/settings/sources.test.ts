import { expect, test } from 'vite-plus/test';
import { data } from '@st/protocol/test-data';
import type { PresentLevel } from './protocol.ts';
import { rangeOfStops, rangeOnStops, shownSourceOf, sourceLabel, stopCounts, stopIndexOf, stopsOf } from './sources.ts';

const levels: PresentLevel[] = [
    { level: 'default', name: null },
    { level: 'preset:off', name: data('Off'), on: false },
    { level: 'preset:gemma', name: data('Gemma 4'), on: true },
    { level: 'user', name: null },
    { level: 'preset:placed', name: data('Placed'), on: true },
    { level: 'device', name: data('Firefox') },
    { level: 'chat', name: null },
];

test('makes a stop of each level but presets, each standing for the presets just broader than it', () => {
    const stops = stopsOf(levels);
    expect(stops.map((stop) => stop.segment)).toEqual([
        ['default'],
        ['preset:off', 'preset:gemma', 'user'],
        ['preset:placed', 'device'],
        ['chat'],
    ]);
    expect(stopIndexOf(stops, 'preset:placed')).toBe(2);
    expect(stopsOf([...levels, { level: 'preset:last', name: null, on: true }]).at(-1)?.segment).toEqual([
        'chat',
        'preset:last',
    ]);
});

test("selects from a stop's broadest level to a stop's own level, either order", () => {
    const stops = stopsOf(levels);
    expect(rangeOfStops(stops, 0, 1)).toEqual({ from: 'default', to: 'user' });
    expect(rangeOfStops(stops, 3, 1)).toEqual({ from: 'preset:off', to: 'chat' });
    expect(rangeOfStops(stops, 0, 9)).toBeNull();
});

test('moves a narrow end on a preset to the stop standing for it', () => {
    expect(rangeOnStops({ from: 'default', to: 'preset:placed' }, levels)).toEqual({ from: 'default', to: 'device' });
    expect(rangeOnStops({ from: 'preset:gemma', to: 'user' }, levels)).toEqual({ from: 'preset:gemma', to: 'user' });
});

test("shows a preset's value at the level switching it on, through presets switching presets", () => {
    const switches = { 'preset:gemma': 'user', 'preset:inner': 'preset:gemma', 'preset:a': 'preset:b' } as const;
    expect(shownSourceOf('chat', switches)).toEqual({ level: 'chat', preset: null });
    expect(shownSourceOf('preset:gemma', switches)).toEqual({ level: 'user', preset: 'preset:gemma' });
    expect(shownSourceOf('preset:inner', switches)).toEqual({ level: 'user', preset: 'preset:inner' });
    expect(shownSourceOf('preset:a', { ...switches, 'preset:b': 'preset:a' })).toEqual({
        level: 'preset:a',
        preset: 'preset:a',
    });
});

test('labels a source with the level, its name, and the preset it comes from', () => {
    const names = (level: string) => levels.find((present) => present.level === level)?.name ?? null;
    expect(sourceLabel({ level: 'user', preset: 'preset:gemma' }, names)).toBe('User · from Gemma 4');
    expect(sourceLabel({ level: 'device', preset: null }, names)).toBe('This device (Firefox)');
    expect(sourceLabel({ level: 'preset:gemma', preset: 'preset:gemma' }, names)).toBe('Preset (Gemma 4)');
});

test("counts a preset's values at the stop switching it on", () => {
    expect(stopCounts({ user: 1, 'preset:gemma': 2, 'preset:loose': 4, chat: 3 }, { 'preset:gemma': 'user' })).toEqual({
        user: 3,
        'preset:loose': 4,
        chat: 3,
    });
});

test("labels a value from the model with the model's template", () => {
    expect(sourceLabel({ level: 'model', preset: null }, (level) => (level === 'model' ? 'Gemma 4' : null))).toBe(
        'Model · Gemma 4',
    );
});
