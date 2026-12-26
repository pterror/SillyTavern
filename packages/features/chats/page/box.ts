import { createEffect, createSignal, untrack } from 'solid-js';
import type { Accessor } from 'solid-js';
import type { DocumentEdits, TextDocument } from '@st/kit';
import type { ActionResult, AppClient } from '@st/page/app';
import { fieldWriter } from '@st/page/shared-document';
import type { DraftChange, WriteOutcome } from '@st/protocol/documents';
import type { Draft, WaitingFile } from '../protocol.ts';
import type { Unsent } from './messages.ts';

const isSamePlace = (a: Unsent, b: Unsent) =>
    a.history === b.history && JSON.stringify(a.owner) === JSON.stringify(b.owner);

/** The change from `before` to `after`. */
const replaced = (before: string, after: string): DraftChange[] =>
    before === after ? [] : [{ from: 0, to: before.length, insert: after, deleted: before }];

const NOT_READY = { ok: false, error: 'The text box isn’t ready.' } as const;

/** What the box held as it was sent: `changes` lead to `text` from the text the server has. */
export type Taken = { text: string; owner: Draft['owner']; changes: DraftChange[]; files: readonly WaitingFile[] };

/** What is sent. `draft` is null for text that was never saved as the end's. */
export type Sent = { text: string; draft: Omit<Taken, 'files'> | null; files: readonly WaitingFile[] };

/**
 * The text box: one editor for as long as the page shows, over the unsent text of whichever end the tab is at, and the
 * files waiting there. Both are kept under the end, so when the line gets longer (`follows`) they are taken along; at
 * any other end the box shows what was put there.
 */
export function chatBox(options: {
    client: AppClient;
    unsent: Accessor<Unsent | null>;
    /** Whether the end now comes after `before`, or in place of it. */
    follows: (before: Draft['owner']) => boolean;
    /** The user deleted all of the text. */
    emptied?: () => void;
    /** Prefix for this page's edit ids (`fieldWriter`'s `page`). */
    page: string;
    track?: (run: Promise<void>) => void;
}) {
    const { client, unsent, page } = options;
    let place: Unsent | null = null;
    // The newest edit that `place.text` has or that isn't for it. The server's views come before the answer to the write
    // they show, so text that comes later has every write answered.
    let included: string | null = null;
    let editor: DocumentEdits | null = null;
    // While the text is on its way to another end, the box writes nothing and doesn't take the end's text.
    let isMoving = false;
    let typedMeanwhile = false;
    // Settles once the text has arrived.
    let moved = Promise.resolve();
    let arrived = () => {};
    // What the text's end holds once it has arrived.
    let laid = '';
    // Goes on with a message sent meanwhile, whose text left the box as it was sent.
    let handOver: (() => void) | null = null;
    const move = (text = '') => {
        laid = text;
        isMoving = true;
        moved = new Promise((resolve) => {
            arrived = resolve;
        });
    };
    // The newest message on its way: whether it was stored, and how the server answered.
    let underway: Promise<{ isStored: boolean; answer: ActionResult }> | null = null;
    // The write whose answer is still to come: the text it leaves at the end `to`, or null once it was refused.
    let writing: { to: Unsent; text: Promise<string | null> } | null = null;
    // Settles once everything typed so far is written.
    let written = Promise.resolve();
    const [shown, setShown] = createSignal('');
    // `shown`, which only changes with the next flush.
    let latestShown = '';
    const show = () => {
        latestShown = editor?.shown() ?? '';
        setShown(latestShown);
    };
    // Addresses of the files being sent.
    const [sending, setSending] = createSignal<ReadonlySet<string>>(new Set());
    const isStillAt = (at: Unsent) => !isMoving && place !== null && isSamePlace(at, place);

    const writer = fieldWriter({
        page,
        read: () => (place === null ? null : { text: place.text, includes: included ?? undefined }),
        send: async (payload) => {
            if (place === null || isMoving) {
                typedMeanwhile = true;
                return { ok: true, outcome: { blank: true } satisfies WriteOutcome };
            }
            const to = place;
            const saving = save(to, payload);
            const own = { to, text: saving.then(({ ok }) => (ok ? payload.text : null)) };
            writing = own;
            const saved = await saving.finally(() => {
                if (writing === own) writing = null;
            });
            if (!saved.ok) return saved;
            const { text } = saved.outcome as { text: string };
            if (isStillAt(to)) {
                // The view may already have what another tab wrote after it.
                const now = untrack(unsent);
                const isShown = now !== null && isSamePlace(now, to) && now.includes === payload.change;
                place = isShown ? now : { ...to, text };
                included = payload.change;
            }
            return { ok: true, outcome: { stored: text } };
        },
        undo: () => {},
        redo: () => {},
        track(run) {
            written = run;
            options.track?.(run);
        },
    });
    const save = (at: Unsent, payload: { text: string; changes: readonly DraftChange[]; change?: string }) =>
        client.send('chats.draft', { history: at.history, owner: at.owner, ...payload });
    const saveFiles = (at: Unsent, { add, remove }: { add: readonly WaitingFile[]; remove: readonly string[] }) =>
        client.send('chats.waitingFiles', {
            history: at.history,
            owner: at.owner,
            add: [...add],
            remove: [...remove],
        });

    const document: TextDocument = {
        ...writer.document,
        // The editor loads after it is attached, and shows nothing until it watches.
        watch(listener) {
            noteShown();
            return writer.document.watch(listener);
        },
        attach(edits) {
            editor = edits;
            writer.document.attach(edits);
        },
        detach() {
            writer.document.detach();
            editor = null;
        },
        edited() {
            const before = latestShown;
            show();
            writer.document.edited();
            if (before !== '' && latestShown === '') options.emptied?.();
        },
    };

    const newestEdit = () => {
        const latest = editor?.latest();
        return latest === undefined ? null : `${page}/${latest}`;
    };
    const held = (): Taken => {
        const at = place!;
        const { text, changes } = editor?.unincluded() ?? { text: at.text, changes: [] };
        return { text: editor?.shown() ?? text, owner: at.owner, changes: [...changes], files: at.files };
    };
    /**
     * What `taken` changes once the write under way at `from` is in. A write that came in later would leave its text
     * there, and one the server had but the changes didn't know of would be laid beside them.
     */
    const afterWriting = async <T extends Pick<Taken, 'text' | 'changes'>>(from: Unsent, taken: T): Promise<T> => {
        const under = writing !== null && isSamePlace(writing.to, from) ? await writing.text : null;
        if (under === null) return taken;
        return { ...taken, changes: replaced(under, taken.text) };
    };
    // The editor takes the text in a microtask after the writer's listeners run.
    const noteShown = () =>
        void Promise.resolve()
            .then(() => {})
            .then(show);
    // The editor takes `next` with what it holds after the edit `has` laid over it.
    const take = (next: Unsent | null, has: string | null, heard = writer.replaced) => {
        place = next;
        included = has;
        heard();
        noteShown();
    };

    // `kept`: text the server couldn't take. It stays in the box, as nothing else has it.
    const settled = (kept: { at: Unsent; text: string } | null = null) => {
        if (handOver !== null) {
            const goOn = handOver;
            handOver = null;
            if (kept !== null) laid = kept.at.text;
            goOn();
            return;
        }
        // Taking the text along to an end that has changed since is a move of its own.
        const over = arrived;
        isMoving = false;
        if (kept === null) arrive(untrack(unsent));
        else take({ ...kept.at, text: kept.text }, newestEdit());
        if (typedMeanwhile) {
            typedMeanwhile = false;
            writer.document.edited();
        }
        over();
    };
    const rewrite = async (with_: (text: string) => string): Promise<ActionResult> => {
        // The server lays changes made before a write's answer beside that write, which would leave some of its text.
        await written;
        const at = place;
        if (at === null || isMoving) return { ok: false, error: 'The text box is busy.' };
        const text = with_(held().text);
        const known = editor?.unincluded().text ?? at.text;
        move(text);
        const change = newestEdit();
        take({ ...at, text }, change);
        const saved = await save(at, {
            text,
            changes: [{ from: 0, to: known.length, insert: text, deleted: known }],
            ...(change === null ? {} : { change }),
        });
        settled(saved.ok ? null : { at, text: held().text });
        return saved;
    };
    const carry = async (from: Unsent, to: Unsent) => {
        const { text } = held();
        const left = afterWriting(from, { text: '', changes: replaced(from.text, '') });
        move(`${to.text}${text}`);
        const change = newestEdit();
        take({ ...to, text: `${to.text}${text}` }, change);
        await Promise.all([
            text === '' ? null : carryText(from, to, text, change, left),
            from.files.length === 0 ? null : carryFiles(from, to),
        ]);
        settled();
    };
    const carryText = async (
        from: Unsent,
        to: Unsent,
        text: string,
        change: string | null,
        left: Promise<{ text: string; changes: DraftChange[] }>,
    ) => {
        const kept = await save(to, {
            text: `${to.text}${text}`,
            changes: [{ from: to.text.length, to: to.text.length, insert: text, deleted: '' }],
            ...(change === null ? {} : { change }),
        });
        const { changes } = await left;
        if (kept.ok && changes.length > 0) await save(from, { text: '', changes });
    };
    const carryFiles = async (from: Unsent, to: Unsent) => {
        const kept = await saveFiles(to, { add: from.files, remove: [] });
        if (kept.ok) await saveFiles(from, { add: [], remove: from.files.map(({ entry }) => entry.url) });
    };
    const leave = (from: Unsent, to: Unsent | null) => {
        const { text, changes } = held();
        void afterWriting(from, { text, changes }).then((left) =>
            left.changes.length > 0 ? save(from, left) : undefined,
        );
        // What was typed is the old end's, so the new one's text counts as having it.
        take(to, newestEdit());
    };
    function arrive(now: Unsent | null) {
        if (isMoving) return;
        const from = place;
        if (from === null || (now !== null && isSamePlace(from, now))) take(now, included, writer.heard);
        else if (
            now !== null &&
            now.history === from.history &&
            options.follows(from.owner) &&
            (held().text !== '' || from.files.length > 0)
        )
            void carry(from, now);
        else leave(from, now);
    }
    createEffect(unsent, (now) => {
        arrive(now);
    });

    const hasLeft = (from: Unsent) => {
        const now = untrack(unsent);
        return now === null || !isSamePlace(from, now);
    };
    // Without an answer: a message that is stored is the end, or above it.
    const isStoredFrom = (from: Unsent, answer: ActionResult) =>
        answer.ok ? (answer.outcome as { isStored: boolean }).isStored : hasLeft(from);
    const putAhead = (first: string) => (now: string) => [first, now].filter((each) => each !== '').join('\n');
    const sendHeld = async (send: (sent: Sent) => Promise<ActionResult>) => {
        const from = place!;
        const own = held();
        const isWritten = afterWriting(from, own);
        move();
        // The server takes the files away as it stores the message.
        take({ ...from, text: '', files: [] }, newestEdit());
        setSending(new Set(own.files.map(({ entry }) => entry.url)));
        return sendTaken(from, await isWritten, send);
    };
    const sendTaken = async (from: Unsent, taken: Taken, send: (sent: Sent) => Promise<ActionResult>) => {
        const end = untrack(unsent) ?? from;
        const { files, ...draft } = taken;
        const answer = await send({ text: taken.text, draft, files });
        const isStored = isStoredFrom(end, answer);
        // The line can have got longer without it: by the reply it was to go under.
        const isBehind = !isStored && hasLeft(from);
        const isKept = isStored || isBehind || taken.changes.length === 0 || (await save(from, taken)).ok;
        setSending(new Set<string>());
        settled(isKept ? null : { at: from, text: `${taken.text}${held().text}` });
        if (isBehind) {
            await rewrite(putAhead(taken.text));
            if (place !== null && files.length > 0) await saveFiles(place, { add: files, remove: [] });
        }
        return { isStored, answer };
    };
    // Sends `text`, which left the box while the text was on its way to where it is sent from.
    const sendMoved = async (text: string, send: (sent: Sent) => Promise<ActionResult>) => {
        await new Promise<void>((resolve) => {
            handOver = resolve;
        });
        const from = place!;
        const now = untrack(unsent);
        const { files } = now !== null && isSamePlace(from, now) ? now : from;
        place = { ...from, files: [] };
        setSending(new Set(files.map(({ entry }) => entry.url)));
        return sendTaken(from, { text, owner: from.owner, changes: replaced(laid, text), files }, send);
    };
    // Sends `text`, which left the box while the message before it was on its way.
    const sendNext = async (
        text: string,
        before: NonNullable<typeof underway>,
        send: (sent: Sent) => Promise<ActionResult>,
    ) => {
        const last = await before;
        let sent = last;
        if (last.isStored) {
            while (isMoving) await moved;
            const from = place;
            if (from === null) return { isStored: false, answer: NOT_READY };
            // What was typed since stays in the box, and is taken along to the new end.
            move();
            const answer = await send({ text, draft: null, files: [] });
            sent = { isStored: isStoredFrom(from, answer), answer };
            settled();
        }
        if (!sent.isStored) {
            while (isMoving) await moved;
            await rewrite(putAhead(text));
        }
        return sent;
    };

    return {
        document,
        text: shown,
        /** The files that wait to be sent with it. */
        files: (): readonly WaitingFile[] => (unsent()?.files ?? []).filter(({ entry }) => !sending().has(entry.url)),
        /**
         * Empties the box and sends what it held with `send`, after the messages still on their way; the text comes back
         * unless it was stored.
         */
        async sent(send: (sent: Sent) => Promise<ActionResult>): Promise<ActionResult> {
            const at = place;
            if (at === null) return NOT_READY;
            let run;
            if (underway === null && !isMoving) run = sendHeld(send);
            else {
                const { text } = held();
                take({ ...at, text: '' }, newestEdit());
                run = underway === null ? sendMoved(text, send) : sendNext(text, underway, send);
            }
            underway = run;
            try {
                return (await run).answer;
            } finally {
                if (underway === run) underway = null;
            }
        },
        /** Adds files to what waits here and takes others off, by address. */
        async changeFiles({ add = [], remove = [] }: { add?: readonly WaitingFile[]; remove?: readonly string[] }) {
            const at = place ?? untrack(unsent);
            return at === null ? NOT_READY : saveFiles(at, { add, remove });
        },
        /** Takes the text out of the box. */
        clear: () => rewrite(() => ''),
        /** Puts `added` after what the box holds. */
        add: (added: string) => rewrite((text) => `${text}${text === '' || /\s$/.test(text) ? '' : ' '}${added}`),
    };
}

export type ChatBox = ReturnType<typeof chatBox>;
