/** Least time between two reports; input within it is reported when it ends. */
export const TAB_USE_REPORT_MS = 3000;

const INPUTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'];

/**
 * Calls `report` on the user's input while the window has focus, at most once per `TAB_USE_REPORT_MS`, and when the
 * window gets focus. A report still held back is sent as the page is left. The server starts a new browser tab with the
 * settings of the one used last.
 */
export function watchTabUse(view: Window, report: () => void): void {
    let last = -Infinity;
    let held: number | null = null;
    const send = () => {
        if (held !== null) view.clearTimeout(held);
        held = null;
        last = view.performance.now();
        report();
    };
    for (const type of INPUTS) {
        view.addEventListener(
            type,
            (event) => {
                if (!event.isTrusted || !view.document.hasFocus() || held !== null) return;
                const wait = last + TAB_USE_REPORT_MS - view.performance.now();
                if (wait <= 0) send();
                // A timer, though the page waits for none: it holds a report back and no answer is awaited.
                else held = view.setTimeout(send, wait);
            },
            { capture: true, passive: true },
        );
    }
    view.addEventListener('focus', (event) => {
        if (event.target === view) send();
    });
    view.addEventListener('pagehide', () => {
        if (held !== null) send();
    });
}
