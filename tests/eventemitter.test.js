import { describe, test, expect, beforeAll } from '@jest/globals';

beforeAll(() => {
    globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
});

const { EventEmitter } = await import('../public/lib/eventemitter.js');

describe('EventEmitter auto-fire events', () => {
    test('fires a once listener added during delivery once with the emitted args', async () => {
        const emitter = new EventEmitter(['app_ready']);
        const calls = [];
        let added = false;

        emitter.on('app_ready', async () => {
            if (added) return;
            added = true;
            emitter.once('app_ready', (...args) => calls.push(args));
            await Promise.resolve();
        });

        await emitter.emit('app_ready', 'a', 1);

        expect(calls).toEqual([['a', 1]]);

        await emitter.emit('app_ready', 'b', 2);
        expect(calls).toEqual([['a', 1]]);
    });

    test('fires an on listener added during delivery for that emit and the next', async () => {
        const emitter = new EventEmitter(['app_ready']);
        const calls = [];
        let added = false;

        emitter.on('app_ready', () => {
            if (added) return;
            added = true;
            emitter.on('app_ready', (...args) => calls.push(args));
        });

        await emitter.emit('app_ready', 'x');
        expect(calls).toEqual([['x']]);

        await emitter.emit('app_ready', 'y');
        expect(calls).toEqual([['x'], ['y']]);
    });

    test('fires a late listener immediately with the last emitted args', async () => {
        const emitter = new EventEmitter(['app_ready']);
        const calls = [];

        await emitter.emit('app_ready', 'z');
        emitter.once('app_ready', (...args) => calls.push(args));

        expect(calls).toEqual([['z']]);
    });
});

describe('EventEmitter ordinary events', () => {
    test('skips a listener added during delivery for the emit in progress', async () => {
        const emitter = new EventEmitter(['app_ready']);
        const calls = [];

        emitter.on('other', () => {
            emitter.once('other', (...args) => calls.push(args));
        });

        await emitter.emit('other', 'q');
        expect(calls).toEqual([]);
    });
});
