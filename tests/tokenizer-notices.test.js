import { beforeEach, describe, expect, jest, mock, test } from 'bun:test';

mock.module('../public/scripts/request-headers.js', () => ({ getRequestHeaders: () => ({}) }));

const { showTokenizerWarnings } = await import('../public/scripts/tokenizer-notices.js');

const estimate = (/** @type {string} */ key) => ({ kind: 'estimate', key, message: `Counts are estimates for ${key}` });

beforeEach(() => {
    const stored = new Map();
    globalThis.toastr = /** @type {any} */ ({ warning: jest.fn() });
    globalThis.sessionStorage = /** @type {any} */ ({
        getItem: (/** @type {string} */ key) => stored.get(key) ?? null,
        setItem: (/** @type {string} */ key, /** @type {string} */ value) => { stored.set(key, value); },
    });
});

describe('showTokenizerWarnings', () => {
    test('toasts an estimate once per key', () => {
        showTokenizerWarnings([estimate('m1')]);
        showTokenizerWarnings([estimate('m1')]);
        showTokenizerWarnings([estimate('m2')]);
        expect(globalThis.toastr.warning.mock.calls).toEqual([['Counts are estimates for m1'], ['Counts are estimates for m2']]);
    });

    test('toasts a dropped warning on every call', () => {
        const dropped = { kind: 'dropped', key: 'k', message: 'Dropped: a, b', entries: ['a', 'b'] };
        showTokenizerWarnings([dropped]);
        showTokenizerWarnings([dropped]);
        expect(globalThis.toastr.warning).toHaveBeenCalledTimes(2);
    });

    test('toasts when storage throws', () => {
        const denied = () => { throw new Error('denied'); };
        globalThis.sessionStorage = /** @type {any} */ ({ getItem: denied, setItem: denied });
        showTokenizerWarnings([estimate('k')]);
        expect(globalThis.toastr.warning).toHaveBeenCalledTimes(1);
    });
});
