import { createEffect, createSignal, untrack } from 'solid-js';
import type { TextDocument } from '@st/kit';
import type { ActionResult, AppClient } from '@st/page/app';
import { fieldWriter } from '@st/page/shared-document';
import type { FieldWriter } from '@st/page/shared-document';
import type { ChatLine } from './line.ts';

type Editing = { readonly writer: FieldWriter; saving: Promise<void> };

/**
 * Edits of messages in place. What is typed is kept on the server as the message's unfinished edit from the first
 * change on, whether or not its editor is open.
 */
export function messageEdits(options: {
    client: AppClient;
    line: ChatLine;
    textOf: (message: string) => string | undefined;
    /** Prefix for this page's edit ids (`fieldWriter`'s `page`). */
    page: string;
    track?: (run: Promise<void>) => void;
}) {
    const { client, line } = options;
    // The messages with an open editor, by the offset its caret starts at.
    const [opened, setOpened] = createSignal<ReadonlyMap<string, number>>(new Map());
    const all = new Map<string, Editing>();

    const editingOf = (message: string): Editing => {
        const known = all.get(message);
        if (known) return known;
        const writer = fieldWriter({
            page: options.page,
            read: () => {
                const text = line.edit(message) ?? options.textOf(message);
                return text === undefined ? null : { text, includes: line.editIncludes(message) };
            },
            send: (payload) => client.send('messages.draftEdit', { history: line.history, message, ...payload }),
            undo: () => {},
            redo: () => {},
            track: (run) => {
                made.saving = run;
                options.track?.(run);
            },
        });
        const made: Editing = { writer, saving: Promise.resolve() };
        all.set(message, made);
        return made;
    };
    createEffect(
        () => [...opened().keys()].map((id) => [line.edit(id), line.editIncludes(id), options.textOf(id)]),
        () => {
            for (const { writer } of all.values()) writer.heard();
        },
    );

    const close = (message: string) => {
        setOpened((now) => new Map([...now].filter(([id]) => id !== message)));
    };
    const saved = async (message: string) => {
        const editing = editingOf(message);
        let awaited: Promise<void> | null = null;
        while (awaited !== editing.saving) {
            awaited = editing.saving;
            await awaited;
        }
        return editing.writer.document.failure?.() ?? null;
    };

    return {
        isOpen: (message: string) => opened().has(message),
        openEdits: (): readonly string[] => [...opened().keys()],
        caretOf: (message: string) => untrack(opened).get(message) ?? 0,
        document: (message: string): TextDocument => editingOf(message).writer.document,
        open(message: string, caret: number) {
            setOpened((now) => new Map(now).set(message, caret));
        },
        /** Closes the editor; the edit stays unfinished. */
        close,
        /** Changes the message to the edit's text. Rejects with a Text while the newest typing isn't saved. */
        async finish(message: string): Promise<ActionResult> {
            const failure = await saved(message);
            if (failure !== null) throw failure;
            const answer =
                line.edit(message) === undefined
                    ? ({ ok: true } as const)
                    : await client.send('messages.finishEdit', { history: line.history, message, how: 'inPlace' });
            if (answer.ok) close(message);
            return answer;
        },
        async drop(message: string): Promise<ActionResult> {
            await saved(message);
            close(message);
            all.delete(message);
            return client.send('messages.dropEdit', { history: line.history, message });
        },
    };
}

export type MessageEdits = ReturnType<typeof messageEdits>;
