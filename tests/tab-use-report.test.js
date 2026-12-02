import { describe, test, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { TAB_USE_REPORT_MS, watchTabUse } from '../public/scripts/tab-use.js';

/** @type {Map<string, (event: any) => void>} */
let listeners;
let now;
let focused;
let reports;
const scope = { addEventListener: (/** @type {string} */ type, /** @type {any} */ listener) => listeners.set(type, listener) };

/**
 * @param {string} type
 * @param {boolean} [isTrusted]
 */
function input(type, isTrusted = true) {
    listeners.get(type)?.({ isTrusted, target: scope });
}

/** @param {number} ms */
function pass(ms) {
    now += ms;
    jest.advanceTimersByTime(ms);
}

describe('watchTabUse', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        listeners = new Map();
        now = 1000;
        focused = true;
        reports = 0;
        watchTabUse({ scope, report: () => reports++, now: () => now, hasFocus: () => focused });
    });
    afterEach(() => {
        jest.useRealTimers();
    });

    test.each(['pointerdown', 'keydown', 'wheel', 'touchstart'])('reports the user\'s %s at once', (type) => {
        input(type);
        expect(reports).toBe(1);
    });

    test('takes no input the page made itself, nor input to a page without focus', () => {
        input('pointerdown', false);
        focused = false;
        input('keydown');
        pass(10 * TAB_USE_REPORT_MS);
        expect(reports).toBe(0);
    });

    test('reports a burst of input once at its start and once when the wait is over', () => {
        input('wheel');
        for (let i = 0; i < 10; i++) {
            pass(100);
            input('wheel');
        }
        expect(reports).toBe(1);
        pass(TAB_USE_REPORT_MS);
        expect(reports).toBe(2);
        pass(10 * TAB_USE_REPORT_MS);
        expect(reports).toBe(2);
    });

    test('reports gaining focus at once, and input held back when the page goes away', () => {
        listeners.get('focus')?.({ target: scope });
        expect(reports).toBe(1);
        input('keydown');
        expect(reports).toBe(1);
        listeners.get('pagehide')?.({});
        expect(reports).toBe(2);
        listeners.get('pagehide')?.({});
        expect(reports).toBe(2);
    });
});
