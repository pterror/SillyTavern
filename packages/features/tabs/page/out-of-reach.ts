// A tab that isn't shown is only see-through and behind the one that is (public/css/tabs.css), as `visibility` is
// inherited: setting it styles all that is in the tab anew, on each switch. But the browser still goes into such a tab
// with the focus, a search or a selection of everything. So right before one of those, the tabs not shown get it.

/** On a tab not shown that is hidden from the browser too, until it is shown. */
export const OUT_OF_REACH = 'data-out-of-reach';
const HIDDEN = '.page-tab[hidden]';

const EDITS = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';
const reachesIn = ({ key, ctrlKey, metaKey, target }: KeyboardEvent) => {
    if (key === 'Tab' || key === 'F3' || key === 'F7') return true;
    if (ctrlKey || metaKey) return ['f', 'g', 'a'].includes(key.toLowerCase());
    // Firefox searches as one types after these.
    return (key === '/' || key === "'") && !(target instanceof Element && target.closest(EDITS) !== null);
};

const watched = new WeakSet<Document>();
export function keepHiddenOutOfReach(document: Document): void {
    if (watched.has(document)) return;
    watched.add(document);
    const { defaultView: window } = document;
    window!.addEventListener(
        'keydown',
        (event) => {
            if (!reachesIn(event)) return;
            for (const tab of document.querySelectorAll(`${HIDDEN}:not([${OUT_OF_REACH}])`))
                tab.setAttribute(OUT_OF_REACH, '');
        },
        true,
    );
    document.addEventListener('focusin', ({ target }) => {
        if (target instanceof HTMLElement && target.closest(HIDDEN) !== null) target.blur();
    });
}

/** Shows or hides the tab `body`. What had the focus in it loses it, or what is typed would go there unseen. */
export function setShown(body: HTMLElement, isShown: boolean): void {
    body.hidden = !isShown;
    if (isShown) {
        body.removeAttribute(OUT_OF_REACH);
        body.removeAttribute('aria-hidden');
        return;
    }
    body.setAttribute('aria-hidden', 'true');
    // Not the body's own document: until it is in the page, that is its template's.
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && body.contains(focused)) focused.blur();
}
