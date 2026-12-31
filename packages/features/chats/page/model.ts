import { createEffect, createMemo, createSignal, flush, onCleanup, untrack } from 'solid-js';
import { focusable } from '@st/kit';
import type { Anchor, ChosenFile } from '@st/kit';
import type { ActionResult, AppClient } from '@st/page/app';
import { isText, text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import type { Draft, Message, MessagePatch } from '../protocol.ts';
import { attachedTo, extraOf, newExtraOf } from './attachments.ts';
import type { Attached } from './attachments.ts';
import { chatBox } from './box.ts';
import type { OnlyHere, Send } from './box.ts';
import { lineChanges } from './changes.ts';
import { messageEdits } from './edits.ts';
import { isSameList, keyed } from './keyed.ts';
import { chatLine } from './line.ts';
import type { ChatPorts, FailedReply, PromptShown, ReplyAsked, Where } from './ports.ts';
import { stateQuestions } from './questions.ts';
import { placeOf, replyAtEnd, rowMaker } from './rows.ts';
import type { Row, Unstored } from './rows.ts';
import { chatVoices } from './voices.ts';
import { WRITING_FIRST, writtenVersion } from './written.ts';

// The most replies whose lorebook entries are looked through for the messages selected.
const MOST_REPLIES = 50;

/** What failures that concern no one row are under. */
const WHOLE_LINE = '';

/** The type of a reply that is the user's next message: it goes into the text box, not into the line. */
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
    /** What applies from the state `at` on. */
    | { readonly is: 'applying'; readonly at: string | null }
    /** What the state `at` is to hold from there on. */
    | { readonly is: 'adding'; readonly at: string | null; readonly what: 'person' | 'lorebook' | 'other' }
    /** Who replies next. */
    | { readonly is: 'choosing' }
    /** The lorebook entries a reply used, against `anchor`. */
    | { readonly is: 'entries'; readonly message: string; readonly anchor?: Anchor | undefined }
    /** The requests at the message `at`, or the start, that gave no reply. */
    | { readonly is: 'failed'; readonly at: string | null }
    /** How long the reply took, and its tokens. */
    | { readonly is: 'timing'; readonly message: Message }
    | { readonly is: 'prompt'; readonly title: Text; readonly load: () => Promise<PromptShown> };

/** `history`: the one the tab is in once it was done. */
type UndoOffer = { readonly about: Text; readonly history: string; readonly run: () => Promise<void> };
/** What a tab can take back, kept while a change at a start takes it to another. */
export const undoOffer = () => createSignal<UndoOffer | null>(null);

const NONE: readonly FailedReply[] = [];

/** The chat one tab shows, and what can be done there. Every part of the page and every action is given this. */
export function chatPage(options: {
    client: AppClient;
    ports: ChatPorts;
    history: string;
    undo: ReturnType<typeof undoOffer>;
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
        running: createMemo(
            () => {
                const shown = { at: line.at(), messages: line.messages() };
                return all.running().filter((reply) => placeOf(shown, reply) !== null);
            },
            { equals: isSameList },
        ),
    };
    const failedByMessage = createMemo(() => {
        const found = new Map<string | null, FailedReply[]>();
        for (const each of all.failed()) found.set(each.message, [...(found.get(each.message) ?? []), each]);
        return found;
    });
    const failed = {
        at: (message: string | null): readonly FailedReply[] => failedByMessage().get(message) ?? NONE,
        remove: (ids: readonly string[]) => done(all.deleteFailed(history, ids)),
        answer: (id: string) => all.failedAnswer(history, id),
    };
    const [offer, setUndo] = options.undo;
    const undo = () => (offer()?.history === history ? offer() : null);
    /**
     * `run`: takes back what was done; the offer goes once it did. `now`: the history it took the tab to. Returns what
     * withdraws the offer.
     */
    const offerUndo = (about: Text, run: () => Promise<unknown>, now = history) => {
        const withdraw = () => {
            setUndo((shown) => (shown === offered ? null : shown));
        };
        const offered = {
            about,
            history: now,
            async run() {
                await run();
                withdraw();
            },
        };
        setUndo(offered);
        return withdraw;
    };
    const questions = stateQuestions(done);
    const change = (message: string, patch: MessagePatch) =>
        questions.change({
            at: message,
            send: (way) => client.send('messages.edit', { history, edits: [{ message, ...patch }], ...way }),
        });
    /**
     * Stores each in turn. One that can't be is left out; `failed` says why, by name. `waits`: they go with what is
     * being written.
     */
    const storedFiles = async (files: readonly ChosenFile[], waits: boolean) => {
        const stored: Attached[] = [];
        let failed: Text | null = null;
        for (const file of files) {
            try {
                // oxlint-disable-next-line no-await-in-loop -- in the order chosen
                const upload = await ports.attachable(file);
                // oxlint-disable-next-line no-await-in-loop -- in the order chosen
                stored.push((await done(client.send('chats.attach', { history, waits }, upload))) as Attached);
            } catch (error) {
                const why = text`${file.name as Data}: ${textOf(error)}`;
                failed = failed === null ? why : text`${failed} ${why}`;
            }
        }
        return { stored, failed };
    };
    /** Makes `next` of what is attached to a stored message all that is. */
    const reattach = (message: Message & { message: string }, next: (now: Attached[]) => Attached[]) =>
        change(message.message, { extra: extraOf(next(attachedTo(message.extra))) });
    const changes = lineChanges({ client, line, done, offerUndo, questions });
    const voices = chatVoices(line, options.tab, changes.loadsOutside);

    const shownReplies = () => replies.running().filter(({ type }) => type !== FOR_USER);
    const forUser = () => replies.running().filter(({ type }) => type === FOR_USER);
    /** Where the user sees what they send go. */
    const endShown = () => {
        const { reply, above, hasText } =
            replyAtEnd({ at: line.at(), messages: line.messages(), replies: shownReplies() }) ?? {};
        if (reply === undefined) return { where: lineEnd(), reply: null, isUnsaved: false };
        const isInPlace = hasText !== true && (reply.type === 'swipe' || reply.type === 'regenerate');
        return {
            where: isInPlace ? whereAt(line.messages()[above! - 1]) : lineEnd(),
            reply: { round: reply.id, turn: reply.turn, hadText: hasText! },
            isUnsaved: reply.unsaved,
        };
    };
    // `at`: the end as it is sent; once the message is stored, the line ends elsewhere. `null` while it waits for the one
    // before it. `under`: the reply it shows under, by round and turn.
    type Sending = { text: Data; at: { end: string | null } | null; under: string | null };
    const [sending, setSending] = createSignal<readonly Sending[]>([]);
    const unstored = (): Unstored[] => {
        // The reply it goes under is stored first.
        const isAtReply = line.messages().at(-1)?.role === 'assistant';
        return sending().flatMap(({ text: typed, at, under }) =>
            at === null || at.end === line.at() || (under !== null && isAtReply)
                ? [{ text: typed, isUnderReply: under !== null }]
                : [],
        );
    };
    const idOf = ({ round, turn }: { round: string; turn: number }) => `${round}/${turn}`;
    const written = writtenVersion({
        client,
        line,
        done,
        offerUndo,
        reply: (message) => done(replies.start({ type: 'normal', history, at: message })),
        keep(typed) {
            setFailure(null, text`Your new swipe’s text was moved to the text box.`);
            return box.add(typed);
        },
    });
    const makeRows = rowMaker();
    const rows = createMemo(
        (): readonly Row[] => {
            if (!line.isLoaded()) return [];
            const shown = { at: line.at(), isWhole: line.isWhole() };
            // The line shown ends at a version being written: what is under that place in the tab's line isn't shown.
            const cut = written.shown();
            return cut === null
                ? makeRows({ ...shown, messages: line.messages(), replies: shownReplies(), sending: unstored() })
                : makeRows({ ...shown, ...cut, replies: [], sending: [] });
        },
        { equals: isSameList },
    );
    const keys = createMemo(() => rows().map(({ key }) => key), { equals: isSameList });
    const byKey = keyed(() => new Map(rows().map((row) => [row.key, row])));
    const numbers = keyed(() => new Map(line.isWhole() ? keys().map((key, at) => [key, at + 1]) : []));
    const newest = keyed(
        () =>
            new Map(
                keys()
                    .slice(-1)
                    .map((key) => [key, true]),
            ),
    );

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
    // `sendKey`: has the server store it once, however often it is asked. `asked`: null while it waits for its turn.
    type About = { sendKey: string; by: Pick<ReplyAsked, 'speaker'>; asked: ReplyAsked | null };
    /** A message on its way, drawn as such until `over`. */
    const onItsWay = (first: Sending, about: About, isAgain = false) => {
        let shown = first;
        setSending((now) => [...now, first]);
        const send: Send<About> = ({ text: typed, draft, files }, noted) => {
            if (about.asked !== null) return replies.start(about.asked, isAgain);
            const end = endShown();
            // One that got text since then didn't have it above the message.
            const during = end.reply && {
                ...end.reply,
                hadText: end.reply.hadText && idOf(end.reply) === first.under,
            };
            const next = {
                text: typed as Data,
                at: { end: line.at() },
                under: during?.hadText === true ? first.under : null,
            };
            setSending((now) => now.map((each) => (each === shown ? next : each)));
            shown = next;
            const asked: ReplyAsked = {
                type: 'normal',
                ...about.by,
                ...end.where,
                ...(during === null ? {} : { during }),
                message: {
                    text: typed,
                    sendKey: about.sendKey,
                    ...(draft === null ? {} : { draft }),
                    ...(files.length > 0 ? { extra: newExtraOf(files) } : {}),
                },
            };
            noted({ ...about, asked });
            return replies.start(asked, isAgain);
        };
        return { send, over: () => setSending((now) => now.filter((each) => each !== shown)) };
    };
    const kept = ports.unconfirmed.place(history);
    onCleanup(kept.leave);
    // `tab`: the one it is from, which takes it again, or any once that is closed.
    type Kept = OnlyHere<About> & { tab: string };
    const isForTab = (value: unknown) => {
        const { tab } = value as Kept;
        return tab === options.tab || !ports.isTabOpen(tab);
    };
    const box = chatBox<About>({
        client,
        onlyHere: {
            keep(what) {
                if (what === null) kept.clear();
                else kept.keep({ ...what, tab: options.tab } satisfies Kept);
            },
            isReady: line.isCurrent,
            take: () =>
                ports.unconfirmed.take(history, isForTab).map(({ value, drop }) => ({ value: value as Kept, drop })),
            again({ sent, about }) {
                const { asked } = about;
                const under = asked?.during?.hadText === true ? idOf(asked.during) : null;
                const at = asked === null ? null : { end: asked.at };
                const { send, over } = onItsWay({ text: sent.text as Data, at, under }, about, true);
                return {
                    send,
                    over(answer) {
                        over();
                        if (!answer.ok) setFailure(null, refusal(answer.error));
                    },
                };
            },
        },
        unsent: line.unsent,
        follows,
        page,
        track: options.track,
        emptied() {
            const files = untrack(attached);
            if (files.length === 0) return;
            void unattach(files).catch((error: unknown) => setFailure(null, textOf(error)));
            offerUndo(text`Attachments removed with the text.`, () => done(box.changeFiles({ add: files })));
        },
    });
    const boxFocus = focusable();
    // The same objects while the files are the same, so that they aren't drawn anew.
    const attached = createMemo(box.files, { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
    const unattach = (files: readonly Attached[]) =>
        done(box.changeFiles({ remove: files.map(({ entry }) => entry.url) }));

    const edits = messageEdits({ client, line, page, track: options.track, done, offerUndo, questions });

    const [focused, setFocused] = createSignal<string | null>(null);
    const [revealed, setRevealed] = createSignal<{ id: string } | { end: true } | null>(null);
    const [selected, setSelected] = createSignal<ReadonlySet<string>>(new Set<string>());
    const isIn = keyed(() => new Map([...selected()].map((message) => [message, true])));
    const [failures, setFailures] = createSignal<ReadonlyMap<string, Text>>(new Map());
    const failureOf = keyed(failures);

    /** `key`: the row it concerns, or null for the whole line. */
    const setFailure = (key: string | null, why: Text | null) => {
        setFailures((now) => {
            const next = new Map(now);
            if (why === null) next.delete(key ?? WHOLE_LINE);
            else next.set(key ?? WHOLE_LINE, why);
            return next;
        });
    };
    const selectedHere = createMemo(() => {
        if (selected().size === 0) return [];
        const ids = line.ids();
        return line.messages().filter((_, at) => selected().has(ids[at] ?? ''));
    });

    const whereAt = (last: Message | undefined): Where => {
        // The greeting shown at a start is a message once something was written under it.
        const { message = null, greeting } = last ?? {};
        return { history, at: message, ...(message === null && greeting ? { greeting } : {}) };
    };
    const lineEnd = () => whereAt(line.messages().at(-1));
    /** The end of the line shown: that of the tab's line, or above a version being written. */
    const where = () => whereAt((written.shown()?.messages ?? line.messages()).at(-1));
    const [heldBack, setHeldBack] = createSignal<{ typed: string; why: Text } | null>(null);
    /** `of`: the message it is about, where that isn't the line's last. */
    const ask = async (asked: Pick<ReplyAsked, 'type' | 'speaker' | 'during'>, of?: Message) => {
        // At the end it would be asked for under what isn't shown.
        if (of === undefined && written.isOpen()) throw WRITING_FIRST;
        return replies.start({ ...asked, ...(of === undefined ? lineEnd() : whereAt(of)) });
    };

    const [staying, setStaying] = createSignal<string | null>(null);
    const [opened, setOpened] = createSignal<Opened | null>(null);
    const isWriting = createMemo(() => replies.running().some((reply) => reply.error === null));

    return {
        client,
        ports,
        line,
        voices,
        rows,
        /** Those of the rows, in their order. */
        keys,
        row: byKey,
        /** A row's place in the line, from 1; null while messages above are still loading. */
        numberOf: (key: string): number | null => numbers(key) ?? null,
        isNewest: (key: string): boolean => newest(key) === true,
        box,
        boxFocus,
        edits,
        written,
        /** Whether the row is the first message of the line. */
        isFirst: (key: string): boolean => numbers(key) === 1,
        /** The row an action from a key or the palette is about: the one focus is in, else the newest. */
        inUse: (): Row | null => byKey(focused() ?? '') ?? rows().at(-1) ?? null,
        setFocused,
        revealed,
        reveal(key: string) {
            setRevealed({ id: key });
        },
        staying,
        /** Does what puts another version at the row, which stays in view whatever then comes under it. */
        async inPlace(key: string, run: () => PromiseLike<unknown> | void) {
            setStaying(key);
            try {
                await run();
            } finally {
                // What it changed is drawn before the row is let go.
                flush();
                setStaying((now) => (now === key ? null : now));
            }
        },
        changes,
        failure: (key: string | null) => failureOf(key ?? WHOLE_LINE) ?? null,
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
        isSelected: (message: string): boolean => isIn(message) === true,
        select(message: string, isIn: boolean) {
            setSelected((now) => new Set([...[...now].filter((id) => id !== message), ...(isIn ? [message] : [])]));
        },
        clearSelection() {
            setSelected(new Set<string>());
        },
        /** The messages selected, and the replies whose prompts may have had what they brought up. */
        selection: () => {
            const chosen = selectedHere();
            if (chosen.length === 0) return { messages: [], replies: [] };
            const first = line.messages().indexOf(chosen[0]!);
            return {
                messages: chosen.map(({ message }) => message!),
                replies: line
                    .messages()
                    .slice(Math.max(0, first))
                    .filter(({ entriesUsed, message }) => entriesUsed !== undefined && message !== null)
                    .slice(0, MOST_REPLIES)
                    .map(({ message }) => message!),
            };
        },
        undo,
        offerUndo,
        dropUndo() {
            setUndo(null);
        },
        questions,
        change,
        isWriting,
        /** Whether a reply can be asked for in place of one there is. */
        canAskAgain: () => line.isCurrent() && !isWriting(),
        ask,
        prompt: ports.prompt(client),
        where,
        opened,
        open(dialog: Opened) {
            setOpened(dialog);
        },
        close() {
            setOpened(null);
        },
        /** Unless something else was opened since. */
        closeThat(that: Opened) {
            setOpened((now) => (now === that ? null : now));
        },
        attached,
        async attachTo(message: Message & { message: string }, files: readonly ChosenFile[]) {
            const { stored, failed } = await storedFiles(files, false);
            if (stored.length > 0) await reattach(message, (now) => [...now, ...stored]);
            if (failed !== null) throw failed;
        },
        /** Attaches to what is being written. */
        async attach(files: readonly ChosenFile[]) {
            const { failed } = await storedFiles(files, true);
            if (failed !== null) throw failed;
        },
        unattach: (one: Attached) => unattach([one]),
        reattach,
        isWritingForUser: () => forUser().some(({ error }) => error === null),
        /** Why the user's next message couldn't be written for them. */
        forUserFailure: (): Data | null => forUser().find(({ error }) => error !== null)?.error ?? null,
        /** Has the model write the user's next message, which goes with what they typed. */
        writeForUser: () => done(ask({ type: FOR_USER })),
        dropForUserFailure: () =>
            Promise.all(
                forUser()
                    .filter(({ error }) => error !== null)
                    .map(({ id }) => done(replies.dismiss(id))),
            ),
        /** Why what the box holds wasn't sent, until it is changed or sent. */
        heldBack: (): Text | null => {
            const held = heldBack();
            return held !== null && held.typed === box.text() ? held.why : null;
        },
        /** Leaves what the box holds there, and says why. */
        holdBack(why: Text) {
            setHeldBack({ typed: box.text(), why });
        },
        /** Shows a new change of the state `at` under `key`, open, to be stored with the first change to it. */
        begin(at: string | null, key: string, value: unknown) {
            changes.begin({ at, key }, value);
            const row = rows().find(({ message }) => message !== null && message.message === at);
            if (row) setRevealed({ id: row.key });
        },
        /** Sends what the box holds, as it is, and asks for a reply. `speaker`: who replies. */
        async send({ speaker }: Pick<ReplyAsked, 'speaker'> = {}) {
            if (written.isOpen()) throw WRITING_FIRST;
            const by = speaker === undefined ? {} : { speaker };
            const { reply: seen, isUnsaved } = endShown();
            setRevealed({ end: true });
            if (box.text().trim() === '' && attached().length === 0) {
                await done(ask({ type: 'normal', ...by, ...(isUnsaved && seen ? { during: seen } : {}) }));
                return;
            }
            const under = seen?.hadText === true ? idOf(seen) : null;
            const about: About = { sendKey: ports.newId(), by, asked: null };
            const { send, over } = onItsWay({ text: box.text() as Data, at: null, under }, about);
            const answer = box.sent(send, about);
            void answer.finally(over);
            await done(answer);
        },
        async stop() {
            const running = replies.running().filter((reply) => reply.error === null);
            await Promise.all(running.map(({ id }) => done(replies.stop(id))));
        },
        dismiss: (reply: string) => done(replies.dismiss(reply)),
        saveReply: (reply: string) => done(replies.save(reply)),
        failed,
        isAutomatic: () => replies.automatic(),
        setAutomatic: (on: boolean) => done(replies.setAutomatic(on)),
    };
}

export type ChatPage = ReturnType<typeof chatPage>;
