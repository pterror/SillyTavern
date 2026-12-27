import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { TAB_USE_REPORT_MS, watchTabUse } from './tab-use.ts';

type Listener = (event: { isTrusted?: boolean; target?: unknown }) => void;

describe('watchTabUse', () => {
    const listeners = new Map<string, Listener>();
    const state = { now: 1000, focused: true, reports: 0 };
    const view = {
        addEventListener: (type: string, listener: Listener) => void listeners.set(type, listener),
        performance: { now: () => state.now },
        document: { hasFocus: () => state.focused },
        // oxlint-disable-next-line no-restricted-globals -- the faked timer, which the test advances
        setTimeout: (run: () => void, ms: number) => setTimeout(run, ms),
        clearTimeout: (timer: number) => {
            clearTimeout(timer);
        },
    };
    const input = (type: string, isTrusted = true) => listeners.get(type)?.({ isTrusted, target: view });
    const pass = (ms: number) => {
        state.now += ms;
        vi.advanceTimersByTime(ms);
    };

    beforeEach(() => {
        vi.useFakeTimers();
        listeners.clear();
        Object.assign(state, { now: 1000, focused: true, reports: 0 });
        watchTabUse(view as unknown as Window, () => state.reports++);
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    test.each(['pointerdown', 'keydown', 'wheel', 'touchstart'])('reports trusted %s immediately', (type) => {
        input(type);
        expect(state.reports).toBe(1);
    });

    test('ignores untrusted input and input while unfocused', () => {
        input('pointerdown', false);
        state.focused = false;
        input('keydown');
        pass(10 * TAB_USE_REPORT_MS);
        expect(state.reports).toBe(0);
    });

    test('throttles a burst to one report at its start and one after TAB_USE_REPORT_MS', () => {
        input('wheel');
        for (let i = 0; i < 10; i++) {
            pass(100);
            input('wheel');
        }
        expect(state.reports).toBe(1);
        pass(TAB_USE_REPORT_MS);
        expect(state.reports).toBe(2);
        pass(10 * TAB_USE_REPORT_MS);
        expect(state.reports).toBe(2);
    });

    test('reports focus immediately and flushes throttled input on pagehide', () => {
        listeners.get('focus')?.({ target: view });
        expect(state.reports).toBe(1);
        input('keydown');
        expect(state.reports).toBe(1);
        listeners.get('pagehide')?.({});
        expect(state.reports).toBe(2);
        listeners.get('pagehide')?.({});
        expect(state.reports).toBe(2);
    });
});
