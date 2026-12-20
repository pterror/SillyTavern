import { flush } from 'solid-js';

// For tests of kit components and of app pages: input as a person gives it, and what assistive technology reads.

export const press = (element: Element, key: string, init: KeyboardEventInit = {}): void => {
    (element as HTMLElement).focus();
    element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
    flush();
};

export const type = (element: Element, typed: string): void => {
    const field = element as HTMLInputElement;
    field.focus();
    field.value = typed;
    field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: typed }));
    flush();
};

/** The accessible name: aria-label, else the text of what aria-labelledby names. */
export function nameOf(element: Element): string {
    const label = element.getAttribute('aria-label');
    if (label !== null) return label;
    return (element.getAttribute('aria-labelledby') ?? '')
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' ')
        .trim();
}

/** The elements under `root` with `role` (by attribute, or a button's own), named `name` if given. */
export function byRole(root: ParentNode, role: string, name?: string): HTMLElement[] {
    const selector = role === 'button' ? '[role=button], button' : role === 'link' ? 'a[href]' : `[role=${role}]`;
    return [...root.querySelectorAll<HTMLElement>(selector)].filter(
        (element) => name === undefined || nameOf(element) === name || element.textContent.trim() === name,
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
