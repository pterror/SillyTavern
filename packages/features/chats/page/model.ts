import { createEffect, createMemo, createSignal } from 'solid-js';
import { focusable } from '@st/kit';
import type { ChosenFile } from '@st/kit';
import type { ActionResult, AppClient } from '@st/page/app';
import { isText, text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import type { Draft, Message } from '../protocol.ts';
import { attachedTo, extraOf, newExtraOf } from './attachments.ts';
import type { Attached } from './attachments.ts';
import { chatBox } from './box.ts';
import { messageEdits } from './edits.ts';
import { chatLine } from './line.ts';
import type { ChatPorts, PromptShown, ReplyAsked, Where } from './ports.ts';
import { placeOf, rowMaker } from './rows.ts';
import type { Row } from './rows.ts';
import { chatVoices } from './voices.ts';

// The most replies whose lorebook entries are looked through for the messages selected.
const MOST_REPLIES = 50;

/** The type of a reply that is the user's next message. */
const FOR_USER = 'impersonate';

const refusal = (error: string): Text => text`${error as Data}`;
export const textOf = (error: unknown): Text => (isText(error) ? error : text`${String(error) as Data}`);

/** Resolves once the server did it, with its outcome; rejects with its refusal as a Text. */
export async function done(answer: Promise<ActionResult>): Promise<unknown> {
    const result = await answer;
    if (!result.ok) throw refusal(result.error);
    return result.outcome;
}

/** A dialog of the chat's. */
export type Opened =
    | { readonly is: 'versions'; readonly message: Message; readonly isFirst: boolean }
    /** `at`: the state whose notes they are; null for the start. */
    | { readonly is: 'notes'; readonly at: string | null }
    | { readonly is: 'prompt'; readonly title: Text; readonly load: () => Promise<PromptShown> };

/** The chat one tab shows, and what can be done there. Every part of the page and every action is given this. */
export function chatPage(options: {
    client: AppClient;
    ports: ChatPorts;
    history: string;
    /** The tab's id. */
    tab: string;
    track: (run: Promise<void>) => void;
}) {
    const { client, ports, history } = options;
    const page = ports.newId();
    const line = chatLine(client, history);
    const all = ports.replies(client);
    const replies = {
        ...all,
        /** Those of the line shown. */
        running: createMemo(() => {
            const shown = { at: line.at(), messages: line.messages() };
            return all.running().filter((reply) => placeOf(shown, reply) !== null);
        }),
    };
    const voices = chatVoices(line, options.tab);

    // `at`: the end it goes under; once the message is stored, the line ends elsewhere.
    const [sending, setSending] = createSignal<{ text: Data; at: string | null } | null>(null);
    const unstored = () => {
        const message = sending();
        return message !== null && message.at === line.at() ? message.text : null;
    };
    const makeRows = rowMaker();
    const rows = createMemo((): readonly Row[] =>
        line.isLoaded()
            ? makeRows({
                  at: line.at(),
                  messages: line.messages(),
                  isWhole: line.isWhole(),
                  // What is written for the user goes into the text box.
                  replies: replies.running().filter(({ type }) => type !== FOR_USER),
                  sending: unstored(),
              })
            : [],
    );
    const byKey = createMemo(() => new Map(rows().map((row) => [row.key, row])));

    // The messages that replies this tab asked for were to replace.
    const replaced = new Set<string>();
    createEffect(
        () => replies.running().flatMap(({ here, after }) => (here && after !== null ? [after] : [])),
        (messages) => {
            for (const message of messages) replaced.add(message);
        },
    );
    const follows = (before: Draft['owner']) => {
        if ('message' in before)
            return (
                replaced.has(before.message) || line.messages().some((message) => message.message === before.message)
            );
        // A first message under the start comes with the greeting it answers, and perhaps a reply.
        return line.isWhole() && line.messages().length <= 3;
    };
    const box = chatBox({ client, unsent: line.unsent, follows, page, track: options.track });
    const boxFocus = focusable();

    const edits = messageEdits({
        client,
        line,
        textOf: (id) => line.messages().find((message) => message.message === id)?.text,
        page,
        track: options.track,
    });

    const [focused, setFocused] = createSignal<string | null>(null);
    const [revealed, setRevealed] = createSignal<{ id: string } | null>(null);
    const [selected, setSelected] = createSignal<ReadonlySet<string>>(new Set<string>());
    const [failures, setFailures] = createSignal<ReadonlyMap<string | null, Text>>(new Map());
    const [undo, setUndo] = createSignal<{ about: Text; run: () => Promise<void> } | null>(null);

    /** `key`: the row it concerns, or null for the whole chat. */
    const setFailure = (key: string | null, why: Text | null) => {
        setFailures((now) => {
            const next = new Map(now);
            if (why === null) next.delete(key);
            else next.set(key, why);
            return next;
        });
    };
    const selectedHere = () => line.messages().filter(({ message }) => message !== null && selected().has(message));

    const where = (): Where => {
        // The greeting shown at a start is a message once something was written under it.
        const { message = null, greeting } = line.messages().at(-1) ?? {};
        return { history, at: message, ...(message === null && greeting ? { greeting } : {}) };
    };
    const ask = (asked: Pick<ReplyAsked, 'type' | 'message'>) => replies.start({ ...asked, ...where() });

    // Sent with the next message.
    const [attached, setAttached] = createSignal<readonly Attached[]>([]);
    const [opened, setOpened] = createSignal<Opened | null>(null);
    const [forUserFailure, setForUserFailure] = createSignal<Text | null>(null);
    const isWriting = () => replies.running().some((reply) => reply.error === null);

    return {
        client,
        ports,
        line,
        voices,
        rows,
        row: (key: string) => byKey().get(key),
        box,
        boxFocus,
        edits,
        /** The row an action from a key or the palette is about: the one focus is in, else the newest. */
        inUse: (): Row | null => byKey().get(focused() ?? '') ?? rows().at(-1) ?? null,
        setFocused,
        revealed,
        reveal(key: string) {
            setRevealed({ id: key });
        },
        /**
         * Opens an editor on the row's message, its caret at `caret` or the end. A greeting is a card's until something
         * is stored under it; to be edited here it is stored first, so the card keeps its own.
         */
        async edit(row: Row, caret?: number) {
            const { message } = row;
            if (message === null) return;
            const { greeting, text: written } = message;
            let id = message.message;
            if (id === null && greeting !== undefined) {
                const stored = await done(
                    client.send('messages.add', { history, after: null, greeting, messages: [] }),
                );
                id = (stored as { greeting: string }).greeting;
            }
            if (id !== null) edits.open(id, caret ?? (line.edit(id) ?? written).length);
        },
        failure: (key: string | null) => failures().get(key) ?? null,
        setFailure,
        /** Runs what has no control of its own to show its failure at. */
        attempt(key: string | null, run: () => PromiseLike<unknown> | void) {
            setFailure(key, null);
            void (async () => {
                try {
                    await run();
                } catch (error) {
                    setFailure(key, textOf(error));
                }
            })();
        },
        isSelected: (message: string) => selected().has(message),
        select(message: string, isIn: boolean) {
            setSelected((now) => new Set([...[...now].filter((id) => id !== message), ...(isIn ? [message] : [])]));
        },
        clearSelection() {
            setSelected(new Set<string>());
        },
        /** The messages selected, and the replies whose prompts may have had what they brought up. */
        selection: () => {
            const chosen = selectedHere();
            const first = line.messages().indexOf(chosen[0]!);
            return {
                messages: chosen.map(({ message }) => message!),
                replies: line
                    .messages()
                    .slice(Math.max(0, first))
                    .filter(({ activated, message }) => activated && message !== null)
                    .slice(0, MOST_REPLIES)
                    .map(({ message }) => message!),
            };
        },
        undo,
        offerUndo(about: Text, run: () => Promise<void>) {
            setUndo({ about, run });
        },
        dropUndo() {
            setUndo(null);
        },
        isWriting,
        /** Whether a reply can be asked for in place of the last one. */
        canAskAgain: () => line.isCurrent() && !isWriting(),
        ask,
        where,
        opened,
        open(dialog: Opened) {
            setOpened(dialog);
        },
        close() {
            setOpened(null);
        },
        attached,
        /** Attaches to what is being written. */
        async attach(files: readonly ChosenFile[]) {
            for (const file of files) {
                // oxlint-disable-next-line no-await-in-loop -- in the order chosen
                const one = await ports.attach(file);
                setAttached((now) => [...now, one]);
            }
        },
        unattach(one: Attached) {
            setAttached((now) => now.filter((each) => each !== one));
        },
        /** Makes `next` of what is attached to a stored message all that is. */
        reattach: (message: Message & { message: string }, next: (now: Attached[]) => Attached[]) =>
            done(
                client.send('messages.edit', {
                    history,
                    edits: [{ message: message.message, extra: extraOf(next(attachedTo(message.extra))) }],
                    how: 'inPlace',
                }),
            ),
        isWritingForUser: () => replies.running().some(({ type }) => type === FOR_USER),
        /** Why the user's next message couldn't be written for them. */
        forUserFailure,
        /** Returns at once: the menu that runs it takes nothing else until then. */
        writeForUser() {
            setForUserFailure(null);
            void ports
                .writeForUser(where())
                .then((written) => (written === '' ? null : done(box.add(written))))
                .catch((error: unknown) => setForUserFailure(textOf(error)));
        },
        dropForUserFailure() {
            setForUserFailure(null);
        },
        async send() {
            const files = attached();
            if (box.text().trim() === '' && files.length === 0) {
                await done(ask({ type: 'normal' }));
                return;
            }
            const answer = box.sent(
                ({ text: typed, owner, changes }) => {
                    setSending({ text: typed as Data, at: line.at() });
                    return ask({
                        type: 'normal',
                        message: {
                            text: typed,
                            sendKey: ports.newId(),
                            draft: { owner, text: typed, changes },
                            ...(files.length > 0 ? { extra: newExtraOf(files) } : {}),
                        },
                    }).finally(() => setSending(null));
                },
                () => setAttached((now) => now.filter((each) => !files.includes(each))),
            );
            const newest = rows().at(-1);
            if (newest) setRevealed({ id: newest.key });
            await done(answer);
        },
        async stop() {
            const running = replies.running().filter((reply) => reply.error === null);
            await Promise.all(running.map(({ id }) => done(replies.stop(id))));
        },
        dismiss: (reply: string) => done(replies.dismiss(reply)),
    };
}

export type ChatPage = ReturnType<typeof chatPage>;
