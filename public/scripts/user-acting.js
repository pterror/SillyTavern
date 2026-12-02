/**
 * Whether a request the page makes now is on its user's behalf: the user gave the page input within
 * USER_ACTING_WINDOW_MS, and it still has focus.
 */

/** How long after the user's input a request the input causes may follow it: debounced saves, queued sends. */
export const USER_ACTING_WINDOW_MS = 10000;

const INPUTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'];

let lastInput = -Infinity;

export function watchUserInput(scope = globalThis) {
    for (const type of INPUTS) {
        scope.addEventListener?.(type, (/** @type {Event} */ event) => {
            if (event.isTrusted) lastInput = performance.now();
        }, { capture: true, passive: true });
    }
}

/** @returns {boolean} */
export function userActing() {
    if (performance.now() - lastInput > USER_ACTING_WINDOW_MS) return false;
    return globalThis.document?.hasFocus?.() ?? true;
}
