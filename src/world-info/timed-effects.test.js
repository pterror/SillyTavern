import { describe, expect, test } from 'bun:test';

import { WorldInfoTimedEffects, noTimedEffects, timedEffect } from './timed-effects.js';

const chatOf = (/** @type {number} */ length) => Array.from({ length }, (_, i) => `message ${i}`);
const stickyOf = (/** @type {import('./timed-effects.js').TimedEffect} */ effect) => ({ ...noTimedEffects(), sticky: new Map([['1', effect]]) });

/**
 * @param {number} length of the chat
 * @param {import('./timed-effects.js').TimedEntry[]} entries
 * @param {import('./timed-effects.js').TimedEffects} [held]
 * @param {boolean} [isDryRun]
 */
function checked(length, entries, held, isDryRun) {
    const effects = new WorldInfoTimedEffects(chatOf(length), entries, held, isDryRun);
    effects.checkTimedEffects();
    return effects;
}

describe('an effect', () => {
    const entry = { id: '1', sticky: 3 };

    test('starts at the length of the chat and lasts its number of messages', () => {
        const effects = checked(2, [entry]);
        effects.setTimedEffects([entry]);
        expect(effects.held).toEqual(stickyOf({ start: 2, end: 5, protected: false }));
        expect(checked(4, [entry], effects.held).isEffectActive('sticky', entry)).toBe(true);
        expect(checked(5, [entry], effects.held).isEffectActive('sticky', entry)).toBe(false);
    });

    test('that is held isn\'t started again', () => {
        const effects = checked(3, [entry], stickyOf(timedEffect(2, 3)));
        effects.setTimedEffects([entry]);
        expect(effects.held).toEqual(stickyOf(timedEffect(2, 3)));
    });

    test('ends when the chat is cut back to its start, unless it is protected', () => {
        expect(checked(1, [entry], stickyOf(timedEffect(1, 3))).held).toEqual(noTimedEffects());
        expect(checked(1, [entry], stickyOf(timedEffect(1, 3, true))).isEffectActive('sticky', entry)).toBe(true);
    });

    test('ends when its entry no longer has it', () => {
        expect(checked(2, [{ id: '1' }], stickyOf(timedEffect(1, 3))).held).toEqual(noTimedEffects());
    });

    test('of an entry that isn\'t a candidate is kept until its end', () => {
        const held = stickyOf(timedEffect(1, 3));
        expect(checked(2, [], held).held).toEqual(held);
        expect(checked(4, [], held).held).toEqual(noTimedEffects());
    });
});

test('the end of stickiness starts a protected cooldown', () => {
    const entry = { id: '1', sticky: 3, cooldown: 2 };
    const effects = checked(5, [entry], stickyOf(timedEffect(1, 4)));
    expect(effects.isEffectActive('cooldown', entry)).toBe(true);
    expect(effects.held).toEqual({ sticky: new Map(), cooldown: new Map([['1', { start: 5, end: 7, protected: true }]]) });
});

test('a delay lasts until the chat is long enough, and is not held', () => {
    const entry = { id: '1', delay: 5 };
    const effects = checked(4, [entry]);
    expect(effects.isEffectActive('delay', entry)).toBe(true);
    expect(effects.held).toEqual(noTimedEffects());
    expect(checked(5, [entry]).isEffectActive('delay', entry)).toBe(false);
});

test('a dry run changes nothing held, but still delays', () => {
    const [sticky, delayed] = [{ id: '1', sticky: 3 }, { id: '2', delay: 5 }];
    const held = stickyOf(timedEffect(0, 1));
    const effects = checked(1, [sticky, delayed], held, true);
    effects.setTimedEffects([sticky]);
    expect(effects.held).toEqual(held);
    expect(effects.isEffectActive('delay', delayed)).toBe(true);
});
