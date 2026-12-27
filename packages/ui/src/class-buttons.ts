// The pages that aren't on the kit yet (the character list, worlds, the world activation settings) mark by class what is
// pressed and what is a list. This gives those elements what the kit gives its own: a place in the tab order, a role,
// and Enter and Space as a press.

const PRESSED = [
    '.interactable',
    '.menu_button',
    '.right_menu_button',
    '.drawer-icon',
    '.inline-drawer-icon',
    '.character_select, .bogus_folder_select',
    '.tag .tag_remove',
].join(', ');
const ROLES: readonly (readonly [selector: string, role: string])[] = [
    ['.menu_button, .right_menu_button, .drawer-icon, .inline-drawer-icon, .character_select, .tags .tag', 'button'],
    ['.list-group, .characters-page-rows', 'list'],
    ['.list-group .list-group-item, .characters-page-rows .entity_block', 'listitem'],
    ['.tab-container', 'tablist'],
    ['.tab-container .tab-title', 'tab'],
];
/** Elements the browser already activates on Enter or Space. */
const NATIVE = 'button, a[href], input, select, summary, textarea';
const OFF = '.not_focusable, .disabled';
const KEPT_TABINDEX = 'data-original-tabindex';

type AttachActions = (element: Element, actions: { when: () => boolean; activate: () => void }) => () => void;

const within = (root: Element, selector: string): Element[] => [
    ...(root.matches(selector) ? [root] : []),
    ...root.querySelectorAll(selector),
];

function reach(element: Element): void {
    // Adding a class that is there would still tell the observer of a change, without end.
    if (!element.classList.contains('interactable')) element.classList.add('interactable');
    if (element.closest(OFF) === null) {
        if (!element.hasAttribute('tabindex'))
            element.setAttribute('tabindex', element.getAttribute(KEPT_TABINDEX) ?? '0');
    } else if (element.hasAttribute('tabindex')) {
        element.setAttribute(KEPT_TABINDEX, element.getAttribute('tabindex')!);
        element.removeAttribute('tabindex');
    }
}

function selectTab(title: Element): void {
    const radio = title.querySelector('.invisible-radio');
    const content = title.nextElementSibling;
    if (content !== null && content.id !== '') title.setAttribute('aria-controls', content.id);
    if (radio instanceof HTMLInputElement) title.setAttribute('aria-selected', String(radio.checked));
}

function dress(root: Element): void {
    for (const element of within(root, PRESSED)) reach(element);
    for (const [selector, role] of ROLES)
        for (const element of within(root, selector)) {
            if (!element.hasAttribute('role')) element.setAttribute('role', role);
            if (role === 'tab') selectTab(element);
        }
}

/** A list that scrolls back to its start once focus has left it. */
function resetScroll(document: Document): void {
    document.addEventListener('focusout', (event) => {
        const container = event.target instanceof Element ? event.target.closest('.scroll-reset-container') : null;
        if (container === null) return;
        queueMicrotask(() => {
            if (container.contains(document.activeElement)) return;
            container.scrollTop = 0;
            container.scrollLeft = 0;
        });
    });
}

/** The focused element pressed by class or the nearest such above it; null where the browser presses, or it is off. */
function focusedButton(document: Document): HTMLElement | null {
    const focused = document.activeElement;
    if (!(focused instanceof HTMLElement) || focused.matches(NATIVE)) return null;
    const button = focused.closest<HTMLElement>(PRESSED);
    if (button === null || button.matches(NATIVE) || button.classList.contains('disabled')) return null;
    return button;
}

export function followClassButtons(document: Document, attachActions: AttachActions): void {
    dress(document.body);
    new MutationObserver((mutations) => {
        for (const mutation of mutations) {
            if (mutation.type === 'attributes') {
                if (mutation.target instanceof Element) dress(mutation.target);
            } else {
                for (const node of mutation.addedNodes) if (node instanceof Element) dress(node);
            }
        }
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    document.addEventListener('change', ({ target }) => {
        if (!(target instanceof HTMLInputElement) || !target.classList.contains('invisible-radio')) return;
        if (target.name === '') return;
        for (const radio of document.querySelectorAll(`input.invisible-radio[name="${CSS.escape(target.name)}"]`))
            if (radio instanceof HTMLInputElement)
                radio.closest('.tab-title')?.setAttribute('aria-selected', String(radio.checked));
    });
    resetScroll(document);
    // At the root, so that an action of something nearer the focus comes first.
    attachActions(document.documentElement, {
        when: () => focusedButton(document) !== null,
        activate: () => focusedButton(document)?.click(),
    });
}
