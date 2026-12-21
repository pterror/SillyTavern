import { createComponent, createSignal, flush } from 'solid-js';
import { render } from '@solidjs/web';
import type { JSX } from '@solidjs/web';
import { vi } from 'vite-plus/test';
import { KitProvider } from '../src/text.tsx';
import type { Kit, KitCommand } from '../src/text.tsx';
import type { View } from '../src/view.ts';

export { nameOf, press, settle, type } from '../src/testing.ts';

/** Mounts kit content with a translation the test can switch. */
// `services`: what the root gives the kit besides words and commands (`userText`, `userTextEditor`, `avatar`, `date`,
// `iconsOnly`).
export function mount(
    draw: () => JSX.Element,
    commands: Readonly<Record<string, KitCommand>> = {},
    services: Pick<Kit, 'userText' | 'userTextEditor' | 'avatar' | 'date' | 'iconsOnly'> = {},
) {
    const host = document.createElement('div');
    document.body.append(host);
    const [translations, setTranslations] = createSignal<Readonly<Record<string, string>>>({});
    const kit: Kit = {
        translate: (key) => translations()[key],
        locale: 'en',
        keys: (command) => (command in commands ? 'Ctrl+K' : undefined),
        command: (command) => commands[command],
        ...services,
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

/** A kit component's View, as compiled app code makes one: props may be getters. */
export const view = <P,>(draw: (props: P) => View, props: P): View =>
    createComponent(
        draw as unknown as (props: Record<string, unknown>) => JSX.Element,
        props as Record<string, unknown>,
    ) as unknown as View;

export { vi };
