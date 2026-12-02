import { describe, test, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { USER_ACTING_WINDOW_MS, userActing, watchUserInput } from '../public/scripts/user-acting.js';

/** @type {Map<string, (event: { isTrusted: boolean }) => void>} */
const listeners = new Map();
let now = 0;
let focused = true;

watchUserInput(/** @type {any} */ ({ addEventListener: (/** @type {string} */ type, /** @type {any} */ listener) => listeners.set(type, listener) }));

/**
 * @param {string} type
 * @param {boolean} [isTrusted]
 */
function input(type, isTrusted = true) {
    listeners.get(type)?.({ isTrusted });
}

describe('userActing', () => {
    beforeEach(() => {
        now += 10 * USER_ACTING_WINDOW_MS;
        focused = true;
        jest.spyOn(performance, 'now').mockImplementation(() => now);
        globalThis.document = /** @type {any} */ ({ hasFocus: () => focused });
    });
    afterEach(() => {
        jest.restoreAllMocks();
        delete globalThis.document;
    });

    test('is false with no input from the user', () => {
        expect(userActing()).toBe(false);
    });

    test.each(['pointerdown', 'keydown', 'wheel', 'touchstart'])('is true for a while after the user\'s %s', (type) => {
        input(type);
        expect(userActing()).toBe(true);
        now += USER_ACTING_WINDOW_MS;
        expect(userActing()).toBe(true);
        now += 1;
        expect(userActing()).toBe(false);
    });

    test('takes no input the page made itself', () => {
        input('pointerdown', false);
        expect(userActing()).toBe(false);
    });

    test('is false in a page that has lost focus since', () => {
        input('keydown');
        focused = false;
        expect(userActing()).toBe(false);
    });
});
