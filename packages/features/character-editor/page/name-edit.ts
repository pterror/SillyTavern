import { createEffect, createSignal, untrack } from 'solid-js';
import { focusable } from '@st/kit';
import type { TextEdit } from '@st/kit';
import type { AppClient } from '@st/page/app';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { EDITS_VIEW } from '../protocol.ts';
import type { EditsView } from '../protocol.ts';

/**
 * The editing of the character's name. The character is renamed once it is done, not as the name is typed; what is typed
 * is kept with the tab meanwhile, so an editing that a reload broke off goes on after it. `rename`: called with a name
 * other than the one it has.
 */
export function nameEdit(options: {
    client: AppClient;
    name: () => string;
    rename: (name: string) => Promise<void>;
    failed: (why: Text) => void;
}) {
    const { client, name } = options;
    const edits = client.view<EditsView>(EDITS_VIEW);
    const focus = focusable();
    const [typed, setTyped] = createSignal<string | null>(null);
    const [canceled, setCanceled] = createSignal<string | null>(null);
    let current: string | null = null;
    const set = (next: string | null) => {
        current = next;
        setTyped(next);
    };
    const keep = async (now: string | null) => {
        const result = await client.send('characterEditor.typeName', { name: now });
        if (!result.ok) options.failed(text`Not saved: ${result.error as Data}`);
    };
    let isKnown = false;
    createEffect(
        () => edits()?.typedName,
        (kept) => {
            if (isKnown || kept === undefined) return;
            isKnown = true;
            if (kept !== null && current === null) set(kept);
        },
    );

    const done = async () => {
        const next = current;
        if (next === null) return;
        const isChanged = next !== untrack(name);
        const kept = keep(null);
        try {
            if (isChanged) await options.rename(next);
        } finally {
            await kept;
            if (current === next) set(null);
        }
    };
    const edit: TextEdit = {
        isOpen: () => typed() !== null,
        begin() {
            isKnown = true;
            if (current !== null) return;
            setCanceled(null);
            set(untrack(name));
        },
        cancel() {
            if (current !== untrack(name)) setCanceled(current);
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
        value: () => typed() ?? name(),
        type(next: string) {
            set(next);
            void keep(next);
        },
        /** Whether `restore` has a canceled name to bring back. */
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

export type NameEdit = ReturnType<typeof nameEdit>;
