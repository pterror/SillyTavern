import { createEffect, createSignal, untrack } from 'solid-js';
import { focusable } from '@st/kit';
import type { TextEdit } from '@st/kit';
import type { Text } from '@st/protocol/text';

/**
 * The editing of a text that is saved once it is done, not as it is typed. `save`: called with a text other than
 * `stored()`; while it rejects, the editing stays open with what was typed. `keep`, if there is one, holds what is typed
 * across a reload (null: no longer), and `kept` is what it held when the page was opened: undefined until that is known.
 */
export function heldEdit(options: {
    stored: () => string;
    save: (text: string) => Promise<unknown>;
    failed: (why: Text) => void;
    keep?: (typed: string | null) => Promise<void>;
    kept?: () => string | null | undefined;
}) {
    const { stored } = options;
    const focus = focusable();
    const [typed, setTyped] = createSignal<string | null>(null);
    const [canceled, setCanceled] = createSignal<string | null>(null);
    let current: string | null = null;
    const set = (next: string | null) => {
        current = next;
        setTyped(next);
    };
    const keep = async (now: string | null) => options.keep?.(now);
    let isKnown = false;
    createEffect(
        () => options.kept?.(),
        (kept) => {
            if (isKnown || kept === undefined) return;
            isKnown = true;
            if (kept !== null && current === null) set(kept);
        },
    );

    let saving: { text: string; run: Promise<void> } | null = null;
    const save = async (text: string) => {
        if (text !== untrack(stored)) await options.save(text);
        if (current !== text) return;
        set(null);
        await keep(null);
    };
    // Enter and then going on elsewhere are one save.
    const done = (): Promise<void> => {
        const text = current;
        if (text === null) return Promise.resolve();
        if (saving?.text === text) return saving.run;
        const run = save(text).finally(() => {
            if (saving?.run === run) saving = null;
        });
        saving = { text, run };
        return run;
    };
    const edit: TextEdit = {
        isOpen: () => typed() !== null,
        begin() {
            isKnown = true;
            if (current !== null) return;
            setCanceled(null);
            set(untrack(stored));
        },
        cancel() {
            if (current !== untrack(stored)) setCanceled(current);
            set(null);
            void keep(null);
        },
        done,
        left: () => void done().catch((why: unknown) => options.failed(why as Text)),
    };
    return {
        edit,
        /** Its field's. */
        focus,
        value: () => typed() ?? stored(),
        type(next: string) {
            set(next);
            void keep(next);
        },
        /** Whether `restore` has a canceled text to bring back. */
        canRestore: () => canceled() !== null,
        /** Goes on with the editing canceled last. */
        restore() {
            const back = untrack(canceled);
            if (back === null) return;
            setCanceled(null);
            set(back);
            void keep(back);
            focus.focus();
        },
    };
}

export type HeldEdit = ReturnType<typeof heldEdit>;
