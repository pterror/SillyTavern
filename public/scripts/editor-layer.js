/**
 * @param {HTMLElement} root
 * @returns {() => void}
 */
export function keepViewState(root) {
    const all = [root, ...root.querySelectorAll('*')];
    const scrolled = all
        .filter(el => el.scrollTop || el.scrollLeft)
        .map(el => ({ el, top: el.scrollTop, left: el.scrollLeft }));
    const selections = /** @type {(HTMLTextAreaElement | HTMLInputElement)[]} */ (all.filter(el => el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement))
        .filter(el => el.selectionStart !== null)
        .map(el => ({ el, start: el.selectionStart, end: el.selectionEnd, direction: el.selectionDirection }));
    const focused = document.activeElement instanceof HTMLElement && root.contains(document.activeElement)
        ? document.activeElement
        : null;
    return () => {
        for (const { el, start, end, direction } of selections) {
            el.setSelectionRange(start, end, direction ?? undefined);
        }
        if (focused?.isConnected) focused.focus({ preventScroll: true });
        for (const { el, top, left } of scrolled) {
            el.scrollTop = top;
            el.scrollLeft = left;
        }
    };
}
