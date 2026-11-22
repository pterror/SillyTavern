import { expect, test } from 'vite-plus/test';
import type { CardSettings } from '../protocol.ts';
import { positionLabel, switched, triggersLabel } from './cardSettings.ts';

const t = (text: string) => text;

const cardSettings = (change: Partial<CardSettings> = {}): CardSettings => ({
    version: '1',
    comesIn: 'keyword',
    keysecondary: [],
    selectiveLogic: 0,
    position: 0,
    depth: 4,
    order: 100,
    chance: null,
    tokens: null,
    ...change,
});

test("describes an entry's activation on its card", () => {
    expect(triggersLabel(['lamp'], cardSettings({ comesIn: 'always' }), t)).toBe('Constant');
    expect(triggersLabel(['lamp', 'light'], cardSettings(), t)).toBe('lamp, light');
    expect(triggersLabel([], cardSettings(), t)).toBe('No keys');
    expect(triggersLabel(['lamp'], cardSettings({ keysecondary: ['oil'], selectiveLogic: 2 }), t)).toBe(
        'lamp + none of oil',
    );
    expect(triggersLabel(['lamp'], cardSettings({ keysecondary: ['oil', 'wick'], selectiveLogic: 3 }), t)).toBe(
        'lamp + all of oil, wick',
    );
});

test('phrases placement as a sentence with its depth', () => {
    expect(positionLabel(cardSettings({ position: 4, depth: 2 }), t)).toBe('At depth 2');
    expect(positionLabel(cardSettings({ position: 1 }), t)).toBe('After character');
});

test("toggles an entry's activation settings", () => {
    expect(switched(cardSettings({ comesIn: 'never' }))).toEqual({ disable: false });
    expect(switched(cardSettings({ comesIn: 'always' }))).toEqual({ disable: true });
    expect(switched(cardSettings())).toEqual({ disable: true });
});
