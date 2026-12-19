import { describe, expect, test } from 'bun:test';
import { savedText } from '../public/scripts/chat-text/saved-text.js';

describe('savedText', () => {
    test('port.get() starts as the initial text with includes undefined', () => {
        expect(savedText('hello').port.get()).toEqual({ text: 'hello', includes: undefined });
    });

    test('saved() stores text and includes, and notifies watchers', () => {
        const stored = savedText('a');
        let heard = 0;
        stored.port.watch(() => heard++);
        stored.saved('ab', '1:2', 1);
        expect(stored.port.get()).toEqual({ text: 'ab', includes: '1:2' });
        expect(heard).toBe(1);
    });

    test('saved() ignores a save with a lower sequence number', () => {
        const stored = savedText('a');
        stored.saved('abc', '1:3', 2);
        stored.saved('ab', '1:2', 1);
        expect(stored.port.get()).toEqual({ text: 'abc', includes: '1:3' });
    });

    test('the function port.watch() returns unsubscribes', () => {
        const stored = savedText('a');
        let heard = 0;
        const stop = stored.port.watch(() => heard++);
        stop();
        stored.saved('b', '1:1', 1);
        expect(heard).toBe(0);
    });
});
