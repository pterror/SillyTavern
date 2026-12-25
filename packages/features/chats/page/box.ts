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

/** What the box held as it was sent: `changes` lead to `text` from the text the server has. */
export type Taken = { text: string; owner: Draft['owner']; changes: DraftChange[]; files: readonly WaitingFile[] };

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
            const saved = await save(to, payload);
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
        ...(options.track === undefined ? {} : { track: options.track }),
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
    // The editor takes the text in a microtask after the writer's listeners run.
    const noteShown = () =>
        void Promise.resolve()
            .then(() => {})
            .then(show);
    // The editor takes `next` with what it holds after the edit `has` laid over it.
    const take = (next: Unsent | null, has: string | null) => {
        place = next;
        included = has;
        writer.heard();
        noteShown();
    };

    const settled = () => {
        isMoving = false;
        arrive(untrack(unsent));
        if (typedMeanwhile) {
            typedMeanwhile = false;
            writer.document.edited();
        }
    };
    const carry = async (from: Unsent, to: Unsent) => {
        const { text } = held();
        isMoving = true;
        const change = newestEdit();
        take({ ...to, text: `${to.text}${text}` }, change);
        await Promise.all([
            text === '' ? null : carryText(from, to, text, change),
            from.files.length === 0 ? null : carryFiles(from, to),
        ]);
        settled();
    };
    const carryText = async (from: Unsent, to: Unsent, text: string, change: string | null) => {
        const kept = await save(to, {
            text: `${to.text}${text}`,
            changes: [{ from: to.text.length, to: to.text.length, insert: text, deleted: '' }],
            ...(change === null ? {} : { change }),
        });
        if (kept.ok && from.text !== '')
            await save(from, {
                text: '',
                changes: [{ from: 0, to: from.text.length, insert: '', deleted: from.text }],
            });
    };
    const carryFiles = async (from: Unsent, to: Unsent) => {
        const kept = await saveFiles(to, { add: from.files, remove: [] });
        if (kept.ok) await saveFiles(from, { add: [], remove: from.files.map(({ entry }) => entry.url) });
    };
    const leave = (from: Unsent, to: Unsent | null) => {
        const { text, changes } = held();
        if (changes.length > 0) void save(from, { text, changes });
        // What was typed is the old end's, so the new one's text counts as having it.
        take(to, newestEdit());
    };
    function arrive(now: Unsent | null) {
        if (isMoving) return;
        const from = place;
        if (from === null || (now !== null && isSamePlace(from, now))) take(now, included);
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

    return {
        document,
        text: shown,
        /** The files that wait to be sent with it. */
        files: (): readonly WaitingFile[] => (unsent()?.files ?? []).filter(({ entry }) => !sending().has(entry.url)),
        /** Empties the box and sends what it held with `send`; the text comes back unless it was stored. */
        async sent(send: (taken: Taken) => Promise<ActionResult>): Promise<ActionResult> {
            const from = place;
            if (from === null || isMoving) return { ok: true };
            const taken = held();
            isMoving = true;
            // The server takes the files away as it stores the message.
            take({ ...from, text: '', files: [] }, newestEdit());
            setSending(new Set(taken.files.map(({ entry }) => entry.url)));
            const answer = await send(taken);
            const now = untrack(unsent);
            // A message that is stored is the end, or above it.
            const isStored = now === null || !isSamePlace(from, now);
            if (!isStored && taken.changes.length > 0) await save(from, taken);
            setSending(new Set<string>());
            settled();
            return answer;
        },
        /** Adds files to what waits here and takes others off, by address. */
        async changeFiles({ add = [], remove = [] }: { add?: readonly WaitingFile[]; remove?: readonly string[] }) {
            const at = place ?? untrack(unsent);
            return at === null
                ? ({ ok: false, error: 'The text box isn’t ready.' } as const)
                : saveFiles(at, { add, remove });
        },
        /** Takes the text out of the box. */
        async clear(): Promise<ActionResult> {
            const from = place;
            if (from === null || isMoving) return { ok: false, error: 'The text box is busy.' };
            const { text, changes } = held();
            isMoving = true;
            const change = newestEdit();
            take({ ...from, text: '' }, change);
            const saved = await save(from, {
                text: '',
                changes: [...changes, { from: 0, to: text.length, insert: '', deleted: text }],
                ...(change === null ? {} : { change }),
            });
            settled();
            return saved;
        },
        /** Puts `added` after what the box holds. */
        async add(added: string): Promise<ActionResult> {
            const from = place;
            if (from === null || isMoving) return { ok: false, error: 'The text box is busy.' };
            const { text, changes } = held();
            const insert = text === '' || /\s$/.test(text) ? added : ` ${added}`;
            isMoving = true;
            const change = newestEdit();
            take({ ...from, text: `${text}${insert}` }, change);
            const saved = await save(from, {
                text: `${text}${insert}`,
                changes: [...changes, { from: text.length, to: text.length, insert, deleted: '' }],
                ...(change === null ? {} : { change }),
            });
            settled();
            return saved;
        },
    };
}

export type ChatBox = ReturnType<typeof chatBox>;
