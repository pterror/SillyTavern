import { describe, expect, test, beforeAll } from 'bun:test';

/** @type {typeof import('../public/scripts/chat-text/suggest.js')} */
let suggest;

beforeAll(async () => {
    suggest = await import('../public/scripts/chat-text/suggest.js');
});

/**
 * @param {string} text
 * @returns {(from: number, to: number) => string}
 */
const reader = text => (from, to) => text.slice(from, to);

describe('mentionSuggestions', () => {
    test('after @, offers each person with their macro as detail', async () => {
        const mentions = suggest.mentionSuggestions(name => (name === 'char' ? { name: 'Seraphina', avatarUrl: '', about: '' } : null));
        const completions = await mentions(reader('hi @se'), 6, false);
        expect(completions?.from).toBe(4);
        expect(completions?.options.map(option => [option.label, option.detail])).toEqual([['user', '{{user}}'], ['Seraphina', '{{char}}']]);
    });

    test('returns undefined without a word-initial @', async () => {
        const mentions = suggest.mentionSuggestions(() => null);
        expect(await mentions(reader('mail@x'), 6, false)).toBeUndefined();
        expect(await mentions(reader('plain'), 5, false)).toBeUndefined();
    });

    test('apply() replaces the @ and the typed text with the macro', async () => {
        const mentions = suggest.mentionSuggestions(() => null);
        const completions = await mentions(reader('hi @us'), 6, false);
        /** @type {any[]} */
        const dispatched = [];
        const view = /** @type {any} */ ({ dispatch: (/** @type {any} */ spec) => dispatched.push(spec) });
        completions?.options[0].apply(view, 4, 6);
        expect(dispatched[0].changes).toEqual({ from: 3, to: 6, insert: '{{user}}' });
    });
});
