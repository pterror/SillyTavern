import { describe, test, expect } from '@jest/globals';
import { pagerSelection, selectedGreetingIndex } from '../public/scripts/greeting-pager-selection.js';

describe('selectedGreetingIndex', () => {
    test('keeps the selected greeting for a new list of the same card', () => {
        expect(selectedGreetingIndex({ owner: 'a.png', index: 2, id: 30 }, 'a.png', [10, 20, 30], 3)).toBe(2);
    });

    test('follows the selected greeting to its new position by id', () => {
        expect(selectedGreetingIndex({ owner: 'a.png', index: 2, id: 30 }, 'a.png', [30, 10, 20], 3)).toBe(0);
    });

    test('keeps the clamped position when the selected greeting is deleted', () => {
        expect(selectedGreetingIndex({ owner: 'a.png', index: 2, id: 30 }, 'a.png', [10, 20, 40], 3)).toBe(2);
        expect(selectedGreetingIndex({ owner: 'a.png', index: 2, id: 30 }, 'a.png', [10, 20], 2)).toBe(1);
    });

    test('keeps the position of an unsaved greeting', () => {
        expect(selectedGreetingIndex({ owner: 'a.png', index: 3, id: undefined }, 'a.png', [10, 20, 30, undefined], 4)).toBe(3);
        expect(selectedGreetingIndex({ owner: 'a.png', index: 0, id: 2 }, 'a.png', [0, 1, 2], 3)).toBe(2);
    });

    test('starts another card\'s list at its first greeting', () => {
        expect(selectedGreetingIndex({ owner: 'a.png', index: 2, id: 30 }, 'b.png', [10, 20, 30], 3)).toBe(0);
        expect(selectedGreetingIndex({ owner: null, index: 2, id: undefined }, 'a.png', [10, 20, 30], 3)).toBe(0);
    });
});

describe('pagerSelection', () => {
    test('starts another card at the greeting the tab keeps for it', () => {
        const kept = pagerSelection({ owner: 'a.png', index: 0, id: 1 }, 'b.png', { id: 9 });
        expect(kept).toEqual({ owner: 'b.png', index: 0, id: 9 });
        expect(selectedGreetingIndex(kept, 'b.png', [7, 8, 9], 3)).toBe(2);
        expect(selectedGreetingIndex(kept, 'b.png', [8, 7], 2)).toBe(0);
    });

    test('keeps the current greeting for the same card', () => {
        expect(pagerSelection({ owner: 'b.png', index: 1, id: 8 }, 'b.png', { id: 9 })).toEqual({ owner: 'b.png', index: 1, id: 8 });
        const none = pagerSelection({ owner: 'a.png', index: 2, id: 1 }, 'b.png', undefined);
        expect(selectedGreetingIndex(none, 'b.png', [7, 8, 9], 3)).toBe(0);
    });
});
