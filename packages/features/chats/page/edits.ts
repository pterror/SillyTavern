import { createEffect, createSignal, untrack } from 'solid-js';
import type { TextDocument } from '@st/kit';
import type { ActionResult, AppClient } from '@st/page/app';
import { fieldWriter } from '@st/page/shared-document';
import type { FieldWriter } from '@st/page/shared-document';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import { editKey } from '../protocol.ts';
import type { Changed, Message, Reached } from '../protocol.ts';
import { keyed } from './keyed.ts';
import type { ChatLine } from './line.ts';
import type { StateQuestions, Way } from './questions.ts';

type Editing = { readonly writer: FieldWriter; saving: Promise<void> };

/** The card's greeting that is shown, or that the message was stored from. */
function greetingOf({ greeting, speaker, extra }: Message): Reached | null {
    if (greeting !== undefined) return { greeting };
    const id = extra['greeting_id'];
    return typeof id === 'number' && /^\d+$/.test(speaker) ? { greeting: { speaker, id } } : null;
}

/**
 * Edits of messages in place. The message changes once the edit is finished; what is typed is kept on the server meanwhile,
 * as the message's unfinished edit. A message with one always shows its editor, so nothing typed is ever out of sight.
 */
export function messageEdits(options: {
    client: AppClient;
    line: ChatLine;
    /** Prefix for this page's edit ids (`fieldWriter`'s `page`). */
    page: string;
    track?: (run: Promise<void>) => void;
    done: (answer: Promise<ActionResult>) => Promise<unknown>;
    offerUndo: (about: Text, run: () => Promise<unknown>) => () => void;
    questions: StateQuestions;
}) {
    const { client, line, done, questions } = options;
    // Those begun here, by the offset the caret starts at.
    const [opened, setOpened] = createSignal<ReadonlyMap<string, number>>(new Map());
    const caretIn = keyed(opened);
    const isOpened = (key: string) => caretIn(key) !== undefined;
    const all = new Map<string, Editing>();
    // What was typed in the edits being finished or dropped. The edit goes before the answer comes, and its editor would
    // show the message's text from then until it closes: the old one first, shorter or taller, and what is under it
    // would move there and back.
    const ending = new Map<string, string>();
    const reached = new Map<string, Reached>();

    /**
     * What the message's edit goes by. A greeting's edit keeps its key when the greeting is stored meanwhile, because
     * something was written under it.
     */
    const keyOf = (message: Message): string => {
        const greeting = greetingOf(message);
        const under = greeting === null ? null : editKey(greeting);
        const isUnderGreeting = under !== null && (isOpened(under) || line.edit(under) !== undefined);
        const of = message.message === null || isUnderGreeting ? greeting! : { message: message.message };
        const key = editKey(of);
        reached.set(key, of);
        return key;
    };
    const textOf = (key: string): string | undefined => {
        const of = reached.get(key);
        if (of !== undefined && 'message' in of) return line.message(of.message)?.text;
        // A greeting can only be the first.
        const first = line.messages()[0];
        return first !== undefined && keyOf(first) === key ? first.text : undefined;
    };
    const ofKey = (key: string) => ({ history: line.history, of: reached.get(key)! });
    /** Where a change to the message is asked about: at it, or for a greeting no message stands for, at its edit. */
    const askedAt = (message: Message): string => message.message ?? keyOf(message);
    // Takes back a change that the card's greeting got too, wherever the line starts by then.
    const restoreCard = async (was: string) => {
        const first = untrack(line.messages)[0];
        const of: Reached | null =
            first === undefined ? null : first.message !== null ? { message: first.message } : greetingOf(first);
        if (of === null) throw text`This is no longer the character’s greeting.`;
        await done(client.send('messages.greetingText', { history: line.history, of, text: was, how: 'inPlace' }));
    };

    const editingOf = (key: string): Editing => {
        const known = all.get(key);
        if (known) return known;
        const writer = fieldWriter({
            page: options.page,
            read: () => {
                const text = line.edit(key) ?? ending.get(key) ?? textOf(key);
                return text === undefined ? null : { text, includes: line.editIncludes(key) };
            },
            send: (payload) => client.send('messages.draftEdit', { ...ofKey(key), ...payload }),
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

    // Changes the message to the edit's text; the editor stays open if that wasn't done. Rejects with a Text while the
    // newest typing isn't saved.
    const send = async (key: string, way: Way): Promise<ActionResult> => {
        const failure = await saved(key);
        if (failure !== null) throw failure;
        const typed = untrack(() => line.edit(key));
        if (typed === undefined) {
            close(key);
            return { ok: true };
        }
        ending.set(key, typed);
        try {
            const answer = await client.send('messages.finishEdit', { ...ofKey(key), ...way });
            const isMade = answer.ok && (answer.outcome as Changed | undefined)?.done !== false;
            if (isMade) close(key);
            return answer;
        } finally {
            ending.delete(key);
        }
    };
    const finishing = new Map<string, Promise<boolean>>();
    const finish = (message: Message): Promise<boolean> => {
        const key = keyOf(message);
        const known = finishing.get(key);
        if (known) return known;
        const was = message.text;
        let chosen: Way = {};
        const run = questions
            .change({
                at: askedAt(message),
                send(way) {
                    chosen = way;
                    return send(key, way);
                },
                made() {
                    // A card is everywhere its character is, so this change can be taken back; one to a message can't.
                    if (chosen.card === true) options.offerUndo(text`Greeting changed.`, () => restoreCard(was));
                },
            })
            .finally(() => finishing.delete(key));
        finishing.set(key, run);
        // The tab's closing waits for it.
        options.track?.(
            run.then(
                () => undefined,
                () => undefined,
            ),
        );
        return run;
    };
    // By key, what withdraws the offer to go on with an edit canceled: over a newer one it would undo that.
    const offers = new Map<string, () => void>();
    // Goes on with an edit that was canceled, over what the message says now.
    const editAgain = async (key: string, typed: string) => {
        const now = textOf(key) ?? '';
        const changes = [{ from: 0, to: now.length, insert: typed, deleted: now }];
        // An id no editor of the page gave.
        const change = `again-${options.page}-${Date.now()}`;
        // Before its text comes, which would open an editor without focus.
        setOpened((all) => new Map(all).set(key, now.length));
        try {
            await done(client.send('messages.draftEdit', { ...ofKey(key), text: typed, changes, change }));
        } catch (error) {
            close(key);
            throw error;
        }
    };

    return {
        keyOf,
        askedAt,
        isOpen: (message: Message) => isOpened(keyOf(message)) || line.edit(keyOf(message)) !== undefined,
        /** Where the caret goes as its editor is drawn; undefined for an edit not begun here, which takes no focus. */
        caretOf: (key: string) => untrack(opened).get(key),
        document: (key: string): TextDocument => editingOf(key).writer.document,
        /** The message's text as it is shown: what is typed in its editor, once that is saved, if it has one. */
        async shown(message: Message): Promise<string> {
            const key = keyOf(message);
            if (all.has(key)) await saved(key);
            return untrack(() => line.edit(key)) ?? message.text;
        },
        /** Opens an editor on the message, its caret at `caret` or the end. */
        open(message: Message, caret?: number) {
            const key = keyOf(message);
            const at = caret ?? (line.edit(key) ?? message.text).length;
            offers.get(key)?.();
            setOpened((now) => new Map(now).set(key, at));
        },
        /**
         * Changes the message to what was typed. The editor stays open while the user is asked which lines it is for, and if
         * it can't be done, which rejects with a Text. Resolves to false once the user is asked.
         */
        finish,
        /** As `finish`, for a user who went on elsewhere in the page. */
        async finishLeft(message: Message, pressed: PromiseLike<void>) {
            if (questions.at(askedAt(message)) !== null) return;
            await pressed;
            if (questions.at(askedAt(message)) === null) await finish(message);
        },
        /**
         * Leaves the message as it is, with what follows it, and puts what was typed beside it as a new message, which
         * the tab's line ends at from then on. Nothing else changes, so nothing is asked. Undo takes the tab back to
         * where its line ended; the new message stays beside the old one. Rejects with a Text if it can't be done.
         */
        async branch(message: Message) {
            const key = keyOf(message);
            const failure = await saved(key);
            if (failure !== null) throw failure;
            const typed = untrack(() => line.edit(key));
            if (typed === undefined) throw text`Nothing is changed yet.`;
            const { history } = line;
            const at = untrack(line.at);
            questions.drop(askedAt(message));
            ending.set(key, typed);
            try {
                await done(client.send('messages.finishEdit', { ...ofKey(key), branch: true }));
                close(key);
            } finally {
                ending.delete(key);
            }
            options.offerUndo(text`Saved to a new branch.`, () => done(client.send('chats.open', { history, at })));
        },
        /** Leaves the message as it is, with an Undo that goes on with the edit. */
        async cancel(message: Message) {
            const key = keyOf(message);
            await saved(key);
            const typed = untrack(() => line.edit(key));
            questions.drop(askedAt(message));
            if (typed !== undefined) ending.set(key, typed);
            try {
                await done(client.send('messages.dropEdit', ofKey(key)));
                all.delete(key);
                close(key);
            } finally {
                ending.delete(key);
            }
            if (typed !== undefined)
                offers.set(
                    key,
                    options.offerUndo(text`Edit canceled.`, () => editAgain(key, typed)),
                );
        },
    };
}

export type MessageEdits = ReturnType<typeof messageEdits>;
