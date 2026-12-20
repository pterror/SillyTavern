import { createComponent, createSignal, flush } from 'solid-js';
import { render } from '@solidjs/web';
import type { JSX } from '@solidjs/web';
import { vi } from 'vite-plus/test';
import { KitProvider } from '../src/text.tsx';
import type { Kit, KitCommand } from '../src/text.tsx';
import type { View } from '../src/view.ts';

/** Mounts kit content with a translation the test can switch. */
export function mount(draw: () => JSX.Element, commands: Readonly<Record<string, KitCommand>> = {}) {
    const host = document.createElement('div');
    document.body.append(host);
    const [translations, setTranslations] = createSignal<Readonly<Record<string, string>>>({});
    const kit: Kit = {
        translate: (key) => translations()[key],
        locale: 'en',
        keys: (command) => (command in commands ? 'Ctrl+K' : undefined),
        command: (command) => commands[command],
    };
    const dispose = render(() => <KitProvider value={kit}>{draw()}</KitProvider>, host);
    flush();
    return {
        host,
        translate: (next: Record<string, string>) => {
            setTranslations(next);
            flush();
        },
        dispose: () => {
            dispose();
            host.remove();
        },
    };
}

export const press = (element: Element, key: string, init: KeyboardEventInit = {}) => {
    (element as HTMLElement).focus();
    element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
    flush();
};

export const type = (element: Element, typed: string) => {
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

/** A promise the test settles. */
export function deferred() {
    let resolve!: () => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<void>((yes, no) => {
        resolve = yes;
        reject = no;
    });
    return { promise, resolve, reject };
}

export const settle = async () => {
    await new Promise<void>((done) => queueMicrotask(done));
    await Promise.resolve();
    flush();
};

/** A kit component's View, as compiled app code makes one: props may be getters. */
export const view = <P,>(draw: (props: P) => View, props: P): View =>
    createComponent(
        draw as unknown as (props: Record<string, unknown>) => JSX.Element,
        props as Record<string, unknown>,
    ) as unknown as View;

export { vi };
