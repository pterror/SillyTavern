import { getRequestHeaders } from './request-headers.js';
import { tabSession } from './tab-session.js';

/** The least time between two reports of the user acting in the tab; input within it is reported once it is over. */
export const TAB_USE_REPORT_MS = 3000;

const INPUTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'];

/** Tells the server the user acted in the window, which makes it the window used last. */
function reportTabUse() {
    const window = tabSession();
    if (window === null) return;
    void fetch('/api/tab/used', { method: 'POST', headers: { ...getRequestHeaders(), 'X-ST-Session': window }, keepalive: true })
        .catch(err => console.error('Reporting the tab\'s use failed:', err));
}

/**
 * Reports the tab's use (`report`) on the user's input while the page has focus, at most once per TAB_USE_REPORT_MS,
 * and on the page gaining focus. A report held back for that time is sent when the page goes away.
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
