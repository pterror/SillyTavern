import { expect, test } from 'vite-plus/test';
import type { EntryFacts } from '../protocol.ts';
import { goesWords, switched, triggerWords } from './facts.ts';

const t = (text: string) => text;

const facts = (change: Partial<EntryFacts> = {}): EntryFacts => ({
    version: '1',
    comesIn: 'broughtUp',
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
    expect(triggerWords(['lamp'], facts({ comesIn: 'always' }), t)).toBe('Constant');
    expect(triggerWords(['lamp', 'light'], facts(), t)).toBe('lamp, light');
    expect(triggerWords([], facts(), t)).toBe('No keys');
    expect(triggerWords(['lamp'], facts({ keysecondary: ['oil'], selectiveLogic: 2 }), t)).toBe('lamp + none of oil');
    expect(triggerWords(['lamp'], facts({ keysecondary: ['oil', 'wick'], selectiveLogic: 3 }), t)).toBe(
        'lamp + all of oil, wick',
    );
});

test('phrases placement as a sentence with its depth', () => {
    expect(goesWords(facts({ position: 4, depth: 2 }), t)).toBe('At depth 2');
    expect(goesWords(facts({ position: 1 }), t)).toBe('After character');
});

test("toggles an entry's activation settings", () => {
    expect(switched(facts({ comesIn: 'never' }))).toEqual({ disable: false });
    expect(switched(facts({ comesIn: 'always' }))).toEqual({ disable: true });
    expect(switched(facts())).toEqual({ disable: true });
});
