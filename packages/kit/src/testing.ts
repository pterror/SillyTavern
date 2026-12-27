import { flush } from 'solid-js';

// For tests of kit components and of app pages: input as a person gives it, and what assistive technology reads.

export const press = (element: Element, key: string, init: KeyboardEventInit = {}): void => {
    (element as HTMLElement).focus();
    // A key goes to what holds focus: a button that focus brought into reach is another element than it was.
    const target = element.isConnected ? element : (element.ownerDocument.activeElement ?? element);
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
    flush();
};

/**
 * Brings focus to a control, as a person does before a key on it, and lets what that starts settle: a menu button
 * makes its items once it is in reach.
 */
export const reach = async (element: Element): Promise<void> => {
    (element as HTMLElement).focus();
    await settle();
};

/** The name drawn beside a control while the pointer is on it (tooltip.ts); null for a control that draws none. */
export const tipOf = (element: Element): string | null => {
    // A press anywhere takes away the name of a control focused before, which a test may have taken out since.
    element.ownerDocument.dispatchEvent(new Event('pointerdown'));
    element.dispatchEvent(new Event('pointerover', { bubbles: true }));
    const tip = element.ownerDocument.querySelector<HTMLElement>('[data-kit=tooltip]');
    const shown = tip === null || tip.hidden !== false ? null : tip.textContent;
    element.dispatchEvent(new Event('pointerout', { bubbles: true }));
    return shown;
};

/**
 * Replaces the text of a field with `typed`. An editable element (a `TextEditor`) takes it as the platform reports
 * typing over a selection of all its text, `beforeinput`; it is sent once focus leaves (`blur()`).
 */
export const type = (element: Element, typed: string): void => {
    const field = element as HTMLInputElement;
    field.focus();
    if (field.isContentEditable || field.getAttribute('contenteditable') === 'true') {
        const all = document.createRange();
        all.selectNodeContents(field);
        document.getSelection()?.removeAllRanges();
        document.getSelection()?.addRange(all);
        field.dispatchEvent(
            new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: typed }),
        );
    } else {
        field.value = typed;
        field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: typed }));
    }
    flush();
};

// The roles here named by their content (WAI-ARIA's "name from content").
const FROM_CONTENT = new Set([
    'heading',
    'button',
    'link',
    'option',
    'menuitem',
    'tab',
    'switch',
    'checkbox',
    'gridcell',
]);

// A text input's own role, by its type, and a text area's (HTML-AAM).
const inputRole = (element: Element): string | null => {
    if (element.localName === 'textarea') return 'textbox';
    if (element.localName !== 'input') return null;
    const kind = element.getAttribute('type') ?? 'text';
    return kind === 'search'
        ? 'searchbox'
        : ['text', 'password', 'email', 'url', 'tel'].includes(kind)
          ? 'textbox'
          : null;
};

// An element's own role (HTML-AAM): a section is a region only while it is named.
const ownRole = (element: Element): string | null => {
    const tag = element.localName;
    if (tag === 'button') return 'button';
    if (tag === 'a' && element.hasAttribute('href')) return 'link';
    if (/^h[1-6]$/.test(tag)) return 'heading';
    if (tag === 'section' && (element.hasAttribute('aria-label') || element.hasAttribute('aria-labelledby')))
        return 'region';
    return inputRole(element);
};

const roleOf = (element: Element): string | null => element.getAttribute('role') ?? ownRole(element);

// The text of `node` but what is hidden or aria-hidden.
const shownText = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
    if (node instanceof Element && (node.getAttribute('aria-hidden') === 'true' || node.hasAttribute('hidden')))
        return '';
    return [...node.childNodes].map(shownText).join('');
};

/** The accessible name: aria-label, else the text of what aria-labelledby names, else, for a role named by its content, that. */
export function nameOf(element: Element): string {
    const label = element.getAttribute('aria-label');
    if (label !== null) return label;
    const labelledby = element.getAttribute('aria-labelledby');
    if (labelledby !== null)
        return labelledby
            .split(/\s+/)
            .map((id) => document.getElementById(id)?.textContent ?? '')
            .join(' ')
            .trim();
    const role = roleOf(element);
    return role !== null && FROM_CONTENT.has(role) ? shownText(element).trim() : '';
}

/** The accessible description: the text of what aria-describedby names. */
export function descriptionOf(element: Element): string {
    return (element.getAttribute('aria-describedby') ?? '')
        .split(/\s+/)
        .filter(Boolean)
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' ')
        .trim();
}

/** The elements under `root` with `role` (by attribute, or a button's own), named `name` if given. */
export function byRole(root: ParentNode, role: string, name?: string): HTMLElement[] {
    const selector =
        role === 'button'
            ? '[role=button], button'
            : role === 'link'
              ? '[role=link], a[href]'
              : role === 'textbox' || role === 'searchbox'
                ? `[role=${role}], input, textarea`
                : role === 'heading'
                  ? '[role=heading], h1, h2, h3, h4, h5, h6'
                  : role === 'region'
                    ? '[role=region], section'
                    : `[role=${role}]`;
    return [...root.querySelectorAll<HTMLElement>(selector)].filter(
        (element) =>
            roleOf(element) === role &&
            (name === undefined || nameOf(element) === name || element.textContent.trim() === name),
    );
}

/** The one element under `root` with `role` and `name`; throws if there isn't exactly one. */
export function theOne(root: ParentNode, role: string, name: string): HTMLElement {
    const found = byRole(root, role, name);
    if (found.length !== 1) throw new Error(`${found.length} ${role} elements named “${name}”`);
    return found[0]!;
}

/** Lets pending promises and the work they schedule run. */
export const settle = async (): Promise<void> => {
    for (let round = 0; round < 3; round++) {
        await new Promise<void>((done) => queueMicrotask(done));
        await Promise.resolve();
        flush();
    }
};
