import { onCleanup } from 'solid-js';
import type { Focusable } from './api.ts';

export type { Focusable } from './api.ts';

const TARGET = Symbol('focus target');

type Handle = Focusable & { [TARGET]: (target: (() => void) | null) => void };

/** A handle to focus a kit part later: the part given it as `focus` is what it focuses, while that part is drawn. */
export function focusable(): Focusable {
    let target: (() => void) | null = null;
    const handle: Handle = {
        focus: () => target?.(),
        [TARGET]: (next) => {
            target = next;
        },
    };
    return handle;
}

/** Inside a kit part: `handle` focuses by `target` until the part is cleaned up. */
export function focusesBy(handle: Focusable | undefined, target: () => void): void {
    if (handle === undefined) return;
    const inner = handle as Handle;
    inner[TARGET](target);
    onCleanup(() => inner[TARGET](null));
}
