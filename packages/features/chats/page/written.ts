import { createEffect, createMemo, createSignal, untrack } from 'solid-js';
import type { DocumentEdits, TextDocument } from '@st/kit';
import type { ActionResult, AppClient } from '@st/page/app';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import type { Message, Reached } from '../protocol.ts';
import type { ChatLine } from './line.ts';
import type { Written } from './rows.ts';

/** Said of what waits until the version being written is done or canceled. */
export const WRITING_FIRST: Text = text`Press Done to send the new message, or cancel it, first.`;

const reached = ({ message, greeting }: Message): Reached | null =>
    message !== null ? { message } : greeting === undefined ? null : { greeting };

const isSame = (one: Reached, other: Reached | null) => JSON.stringify(one) === JSON.stringify(other);

/**
 * The version of a message that the user writes in its place (`Written`), one at a time. Only the page has it until it
 * is done: the tab's line stays where it is, and so going back to what was shown is dropping it.
 */
export function writtenVersion(options: {
    client: AppClient;
    line: ChatLine;
    done: (answer: Promise<ActionResult>) => Promise<unknown>;
    offerUndo: (about: Text, run: () => Promise<unknown>) => () => void;
    /** Asks for the reply to a message stored. */
    reply: (message: string) => Promise<unknown>;
    /** Puts into the text box what was typed for a message that is no longer in the line. */
    keep: (typed: string) => unknown;
}) {
    const { client, line, done } = options;
    type Open = { readonly row: Written; readonly beside: Reached };
    const [open, setOpen] = createSignal<Open | null>(null);
    // The text typed, of an editor that is drawn (`editor`) or was.
    let editor: DocumentEdits | null = null;
    let kept = '';
    const typed = () => editor?.shown() ?? kept;
    // Whether it is being stored: the line goes to the stored one before the answer comes.
    let isStoring = false;

    /** How many messages are above it; -1 when the one it is beside isn't in the line. */
    const above = createMemo(() => {
        const now = open();
        return now === null ? -1 : line.messages().findIndex((message) => isSame(now.beside, reached(message)));
    });
    const isGone = () => open() !== null && line.isCurrent() && above() < 0;
    // The message it is beside left the line: there is no place to write it at.
    const leaveIfGone = () => {
        if (!untrack(isGone) || isStoring) return;
        const was = typed();
        setOpen(null);
        if (was !== '') options.keep(was);
    };
    createEffect(isGone, leaveIfGone);

    const document: TextDocument = {
        read: () => ({ text: kept, includes: undefined }),
        watch: () => () => undefined,
        attach(edits) {
            editor = edits;
        },
        detach() {
            kept = typed();
            editor = null;
        },
        edited: () => undefined,
    };

    // Withdraws the offer to go on with one that was canceled: over a newer one it would replace that.
    let withdraw = () => {};
    const begin = (beside: Message, from = '') => {
        const of = reached(beside);
        if (of === null) return;
        withdraw();
        editor = null;
        kept = from;
        setOpen({ row: { beside }, beside: of });
    };
    /** Goes back to the line as it is. What was typed can be gone on with. */
    const cancel = () => {
        const now = untrack(open);
        if (now === null) return;
        const was = typed();
        const { beside } = now.row;
        setOpen(null);
        if (was !== '')
            withdraw = options.offerUndo(text`Edit canceled.`, async () => {
                begin(beside, was);
            });
    };

    return {
        /** What is written, and the messages above it; null while nothing is. */
        shown: createMemo((): { writing: Written; messages: readonly Message[] } | null => {
            const [now, at] = [open(), above()];
            return now === null || at < 0 ? null : { writing: now.row, messages: line.messages().slice(0, at) };
        }),
        isOpen: () => open() !== null,
        document,
        /** Where the caret is as its editor is drawn: the end of what was typed before. */
        caret: () => kept.length,
        /** Begins another version of `beside`, in its place. */
        begin: (beside: Message) => {
            begin(beside);
        },
        cancel,
        /** The user went on elsewhere in the page: what was typed stays, and with nothing typed there is nothing to keep. */
        left() {
            if (typed() === '') cancel();
        },
        /**
         * Stores what was typed beside the others, where the tab's line then ends, and asks for the reply to it unless it
         * is the first message of the line. With nothing typed, as `cancel`. The same words as another version are that
         * version, which gets no further reply. Rejects with a Text if it can't be stored.
         */
        async finish() {
            const now = untrack(open);
            if (now === null || isStoring) return;
            const written = typed();
            if (written === '') {
                cancel();
                return;
            }
            const { role, speaker } = now.row.beside;
            const isFirst = untrack(() => line.isWhole() && above() === 0);
            const message =
                role === 'user'
                    ? { as: 'user' as const, text: written, ...(/^\d+$/.test(speaker) ? { speaker } : {}) }
                    : { as: 'character' as const, text: written, speaker };
            const { history } = line;
            isStoring = true;
            let stored: { message: string; same?: boolean };
            try {
                stored = (await done(
                    client.send('messages.addSwipe', { history, beside: now.beside, message }),
                )) as typeof stored;
            } catch (error) {
                isStoring = false;
                leaveIfGone();
                throw error;
            }
            isStoring = false;
            setOpen(null);
            // The version that says the same has its own line, which adding it again left out.
            if (stored.same === true)
                await done(client.send('messages.show', { history, to: { message: stored.message } }));
            else if (!isFirst) await options.reply(stored.message);
        },
    };
}

export type WrittenVersion = ReturnType<typeof writtenVersion>;
