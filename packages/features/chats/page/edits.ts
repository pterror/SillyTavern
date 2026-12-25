import { createEffect, createSignal, untrack } from 'solid-js';
import type { TextDocument } from '@st/kit';
import type { ActionResult, AppClient } from '@st/page/app';
import { fieldWriter } from '@st/page/shared-document';
import type { FieldWriter } from '@st/page/shared-document';
import { editKey } from '../protocol.ts';
import type { Changed, Message, Reached } from '../protocol.ts';
import type { ChatLine } from './line.ts';
import type { Way } from './questions.ts';

type Editing = { readonly writer: FieldWriter; saving: Promise<void> };

/** The card's greeting that is shown, or that the message was stored from. */
function greetingOf({ greeting, speaker, extra }: Message): Reached | null {
    if (greeting !== undefined) return { greeting };
    const id = extra['greeting_id'];
    return typeof id === 'number' && /^\d+$/.test(speaker) ? { greeting: { speaker, id } } : null;
}

/**
 * Edits of messages in place. What is typed is kept on the server as the message's unfinished edit from the first
 * change on, whether or not its editor is open.
 */
export function messageEdits(options: {
    client: AppClient;
    line: ChatLine;
    /** Prefix for this page's edit ids (`fieldWriter`'s `page`). */
    page: string;
    track?: (run: Promise<void>) => void;
}) {
    const { client, line } = options;
    // The edits with an open editor, by the offset its caret starts at.
    const [opened, setOpened] = createSignal<ReadonlyMap<string, number>>(new Map());
    const all = new Map<string, Editing>();
    const reached = new Map<string, Reached>();

    /**
     * What the message's edit goes by. A greeting's edit keeps its key when the greeting is stored meanwhile, because
     * something was written under it.
     */
    const keyOf = (message: Message): string => {
        const greeting = greetingOf(message);
        const under = greeting === null ? null : editKey(greeting);
        const isUnderGreeting = under !== null && (opened().has(under) || line.edit(under) !== undefined);
        const of = message.message === null || isUnderGreeting ? greeting! : { message: message.message };
        const key = editKey(of);
        reached.set(key, of);
        return key;
    };
    const textOf = (key: string) => line.messages().find((message) => keyOf(message) === key)?.text;
    const ofKey = (key: string) => ({ history: line.history, of: reached.get(key)! });

    const editingOf = (key: string): Editing => {
        const known = all.get(key);
        if (known) return known;
        const writer = fieldWriter({
            page: options.page,
            read: () => {
                const text = line.edit(key) ?? textOf(key);
                return text === undefined ? null : { text, includes: line.editIncludes(key) };
            },
            send: (payload) => client.send('messages.draftEdit', { ...ofKey(key), ...payload }),
            undo: () => {},
            redo: () => {},
            track: (run) => {
                made.saving = run;
                options.track?.(run);
            },
        });
        const made: Editing = { writer, saving: Promise.resolve() };
        all.set(key, made);
        return made;
    };
    createEffect(
        () => [...opened().keys()].map((key) => [line.edit(key), line.editIncludes(key), textOf(key)]),
        () => {
            for (const { writer } of all.values()) writer.heard();
        },
    );

    const close = (key: string) => {
        setOpened((now) => new Map([...now].filter(([each]) => each !== key)));
    };
    const saved = async (key: string) => {
        const editing = editingOf(key);
        let awaited: Promise<void> | null = null;
        while (awaited !== editing.saving) {
            awaited = editing.saving;
            await awaited;
        }
        return editing.writer.document.failure?.() ?? null;
    };

    return {
        keyOf,
        isOpen: (message: Message) => opened().has(keyOf(message)),
        /** The text of its unfinished edit. */
        unfinished: (message: Message) => line.edit(keyOf(message)),
        caretOf: (key: string) => untrack(opened).get(key) ?? 0,
        document: (key: string): TextDocument => editingOf(key).writer.document,
        /** Opens an editor on the message, its caret at `caret` or the end. */
        open(message: Message, caret?: number) {
            const key = keyOf(message);
            const at = caret ?? (line.edit(key) ?? message.text).length;
            setOpened((now) => new Map(now).set(key, at));
        },
        /** Closes the editor; the edit stays unfinished. */
        close(message: Message) {
            close(keyOf(message));
        },
        /**
         * Changes the message to the edit's text; the editor stays open if that wasn't done. Rejects with a Text while
         * the newest typing isn't saved.
         */
        async finish(message: Message, way: Way): Promise<ActionResult> {
            const key = keyOf(message);
            const failure = await saved(key);
            if (failure !== null) throw failure;
            const answer: ActionResult =
                line.edit(key) === undefined
                    ? { ok: true }
                    : await client.send('messages.finishEdit', { ...ofKey(key), ...way });
            const isMade = answer.ok && (answer.outcome as Changed | undefined)?.done !== false;
            if (isMade) close(key);
            return answer;
        },
        async drop(message: Message): Promise<ActionResult> {
            const key = keyOf(message);
            await saved(key);
            close(key);
            all.delete(key);
            return client.send('messages.dropEdit', ofKey(key));
        },
    };
}

export type MessageEdits = ReturnType<typeof messageEdits>;
