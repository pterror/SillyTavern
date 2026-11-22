import { describe, expect, test } from '@jest/globals';
import { savedText } from '../public/scripts/chat-text/saved-text.js';

describe('savedText', () => {
    test('starts with the opening text and no edits', () => {
        expect(savedText('hello').port.get()).toEqual({ text: 'hello', includes: undefined });
    });

    test('stores a save with its latest edit and notifies', () => {
        const stored = savedText('a');
        let heard = 0;
        stored.port.watch(() => heard++);
        stored.saved('ab', '1:2', 1);
        expect(stored.port.get()).toEqual({ text: 'ab', includes: '1:2' });
        expect(heard).toBe(1);
    });

    test('ignores an older save answered after a newer one', () => {
        const stored = savedText('a');
        stored.saved('abc', '1:3', 2);
        stored.saved('ab', '1:2', 1);
        expect(stored.port.get()).toEqual({ text: 'abc', includes: '1:3' });
    });

    test('stops notifying an unsubscribed listener', () => {
        const stored = savedText('a');
        let heard = 0;
        const stop = stored.port.watch(() => heard++);
        stop();
        stored.saved('b', '1:1', 1);
        expect(heard).toBe(0);
    });
});
