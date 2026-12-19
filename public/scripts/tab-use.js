import { getRequestHeaders } from './request-headers.js';
import { tabSession } from './tab-session.js';

/** Minimum interval between tab-use reports; input inside the interval is reported when it ends. */
export const TAB_USE_REPORT_MS = 3000;

const INPUTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'];

/** POSTs /api/tab/used so the server treats this tab as the most recently used. */
function reportTabUse() {
    const window = tabSession();
    if (window === null) return;
    void fetch('/api/tab/used', { method: 'POST', headers: { ...getRequestHeaders(), 'X-ST-Session': window }, keepalive: true })
        .catch(err => console.error('reportTabUse: request failed', err));
}

/**
 * Calls `report` on trusted input while focused, at most once per TAB_USE_REPORT_MS, and on window focus.
 * A throttled report still pending is sent on pagehide.
 * @param {{ scope?: any, report?: () => void, now?: () => number, hasFocus?: () => boolean }} [o]
 */
export function watchTabUse({
    scope = globalThis,
    report = reportTabUse,
    now = () => performance.now(),
    hasFocus = () => globalThis.document?.hasFocus?.() ?? true,
} = {}) {
    let last = -Infinity;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let held = null;
    const send = () => {
        if (held !== null) clearTimeout(held);
        held = null;
        last = now();
        report();
    };
    for (const type of INPUTS) {
        scope.addEventListener?.(type, (/** @type {Event} */ event) => {
            if (!event.isTrusted || !hasFocus() || held !== null) return;
            const wait = last + TAB_USE_REPORT_MS - now();
            if (wait <= 0) send();
            else held = setTimeout(send, wait);
        }, { capture: true, passive: true });
    }
    scope.addEventListener?.('focus', (/** @type {Event} */ event) => {
        if (event.target === scope) send();
    });
    scope.addEventListener?.('pagehide', () => {
        if (held !== null) send();
    });
}
