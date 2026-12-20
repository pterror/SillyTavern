import { For } from 'solid-js';
import type { JSX } from '@solidjs/web';
import type { ShortcutProps } from './api.ts';

/** Bindings drawn as keys, each binding its keys together, the bindings side by side. */
export const Shortcut = (props: ShortcutProps): JSX.Element => (
    <span data-kit="shortcut">
        <For each={props.bindings}>
            {(parts) => (
                <span data-part="binding">
                    <For each={parts}>{(part) => <kbd>{part}</kbd>}</For>
                </span>
            )}
        </For>
    </span>
);
