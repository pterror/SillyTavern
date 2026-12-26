import { createSignal } from 'solid-js';
import type { DocumentEdits, TextDocument, TextEdit } from '@st/kit';
import type { DocumentCancel, DocumentWrite, WriteOutcome } from '@st/protocol/documents';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import type { ActionResult } from './app-api.ts';

export type WritePayload = DocumentWrite;
// A write the server held back (blank text, or the text of another part); null once a write is stored.
export type Held = Exclude<WriteOutcome, { stored: string } | { stale: string }> | null;

// Normalizes line breaks to `\n`, as CodeMirror's document does.
const editorText = (written: string) => written.replace(/\r\n?/g, '\n');

// Saves a shared document's text as it is typed (`@st/protocol/documents`), one write at a time, each carrying the
// edits since the last: the `document` a `UserTextEditor` edits. The editor sits over the text from the tab's views:
// when a write is refused as stale, the part's view has the current text, the editor rebases its content onto it, and
// the writer retries. Why a write failed is the document's `failure`, until a write is stored.
// `page`: prefix for this page's edit ids, so ids from an earlier page in the same tab are never mistaken for its own.
// `read`: the part's text from its view, and the edit id the edits view says it includes.
// `cancel`, `finish`: take back an editing (`editing`), and end it. `canceled`: told the outcome;
// undefined where the server knew of nothing to take back.
// `track`: receives each run of writes; it settles once all edits are written or the writer gives up. `edited`: the
// user edited the text.
export function fieldWriter(options: {
    page: string;
    read(): { text: string; includes: string | undefined } | null;
    send(payload: WritePayload): Promise<ActionResult>;
    cancel?(payload: DocumentCancel): Promise<ActionResult>;
    canceled?(outcome: unknown): void;
    finish?(edit: string): void;
    // Left out: only the editor knows what was typed before.
    undo?(): void;
    redo?(): void;
    edited?(): void;
    held?(held: Held): void;
    track?(run: Promise<void>): void;
}) {
    const own = `${options.page}/`;
    const listeners = new Set<() => void>();
    const [failure, setFailure] = createSignal<Text | null>(null);
    // The editor applies updates in a microtask (interact-text's `textEditor`), so a microtask queued after the
    // notification runs after the update.
    // While a write is out, the views may have its text before they say that they include it, and the editor would lay
    // the same edits over it again; by the write's answer they have both.
    let isSending = false;
    const heard = (always = false) => {
        if (always || !isSending) for (const listener of listeners) listener();
        return Promise.resolve().then(() => undefined);
    };

    let editor: DocumentEdits | null = null;
    // What an editor that went (`detach`) had shown and not yet written, as it was then; written before `editor`'s.
    let left: DocumentEdits | null = null;
    // Id of the newest edit a write stored.
    let stored: string | undefined;
    let isHeld = false;
    let hasFailed = false;
    const failed = (why: Text | null) => {
        hasFailed = why !== null;
        setFailure(why);
    };
    const holds = (held: Held) => {
        isHeld = held !== null;
        options.held?.(held);
    };
    let running: Promise<void> | null = null;
    let again = false;
    // The editing going on; whether the server knows of it; the newest edit before it; and whether the user has finished it
    // but it isn't all written yet.
    let edit: string | null = null;
    let edits = 0;
    let isChanged = false;
    let latestBefore: string | undefined;
    let isFinishing = false;
    const isStillFinishing = () => isFinishing;
    const [isOpen, setOpen] = createSignal(false);
    const more = () => again;

    const schedule = () => {
        if (running !== null) {
            again = true;
            return;
        }
        running = (async () => {
            do {
                again = false;
                await write();
            } while (more());
            running = null;
        })();
        options.track?.(running);
    };
    // Whether all that was typed is stored, once everything was tried.
    const settled = async (): Promise<boolean> => {
        schedule();
        while (running !== null) {
            // oxlint-disable-next-line no-await-in-loop -- what is typed meanwhile is written by the next run
            await running;
        }
        return !isHeld && !hasFailed;
    };

    const write = async () => {
        for (;;) {
            await heard();
            const at = left ?? editor;
            const latest = at?.latest();
            const { text: base, changes } = at?.unincluded() ?? { text: '', changes: [] };
            if (!at || latest === undefined || latest === stored || changes.length === 0) {
                if (at === null || at !== left) {
                    if (isHeld) holds(null);
                    if (hasFailed) failed(null);
                    return;
                }
                left = null;
                continue;
            }
            const raw = options.read()?.text ?? '';
            const shown = at.shown();
            // Stored text containing `\r` differs from the editor's, so the write replaces it whole.
            const sent = raw === base ? [...changes] : [{ from: 0, to: raw.length, insert: shown, deleted: raw }];
            isSending = true;
            const part = edit === null ? {} : { edit };
            isChanged ||= edit !== null;
            const payload = { text: shown, changes: sent, change: own + latest, ...part };
            const result = await options.send(payload).finally(() => {
                isSending = false;
            });
            await heard();
            if (!result.ok) {
                failed(text`Not saved: ${result.error as Data}`);
                return;
            }
            const outcome = result.outcome as WriteOutcome;
            if ('same' in outcome || 'blank' in outcome) {
                if (at === left) left = null;
                holds(outcome);
                return;
            }
            if ('stored' in outcome) {
                stored = latest;
                if (at === left) left = null;
                failed(null);
                holds(null);
            } else if (at === left || editorText(outcome.stale) === base) {
                // With no editor to lay the edits over the text now, a write refused as stale (the server merges any
                // that apply apart) can't be retried.
                if (at === left) left = null;
                failed(text`Not saved: the text changed elsewhere, and could not be updated here.`);
                return;
            }
        }
    };

    const document: TextDocument = {
        read() {
            const now = options.read();
            const includes = now?.includes?.startsWith(own) === true ? now.includes.slice(own.length) : undefined;
            return { text: editorText(now?.text ?? ''), includes };
        },
        watch(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        attach(edits) {
            editor = edits;
        },
        // Keeps what the editor hadn't written yet, and writes it.
        detach() {
            const at = editor;
            editor = null;
            const latest = at?.latest();
            if (!at || latest === undefined || latest === stored) return;
            const unincluded = at.unincluded();
            const shown = at.shown();
            left = { unincluded: () => unincluded, shown: () => shown, latest: () => latest };
            schedule();
        },
        edited() {
            options.edited?.();
            schedule();
        },
        undo: options.undo?.bind(options),
        redo: options.redo?.bind(options),
        failure,
    };

    // Whether the editing is over.
    const finish = async (): Promise<boolean> => {
        isFinishing = true;
        const isStored = await settled();
        // Begun again, or canceled.
        if (!isStillFinishing() || edit === null || !isStored) return edit === null;
        if (isChanged) options.finish?.(edit);
        edit = null;
        setOpen(false);
        return true;
    };
    const cancel = async (): Promise<void> => {
        isFinishing = false;
        // Undo brings back only what was stored.
        await settled();
        if (edit === null) return;
        const latest = editor?.latest();
        let outcome: unknown;
        if (isChanged || latest !== latestBefore) {
            isSending = true;
            const change = latest === undefined ? {} : { change: own + latest };
            const result = await options.cancel!({ edit, ...change }).finally(() => {
                isSending = false;
            });
            if (!result.ok) throw text`Not canceled: ${result.error as Data}`;
            stored = latest;
            failed(null);
            holds(null);
            await heard();
            ({ outcome } = result);
        }
        edit = null;
        setOpen(false);
        options.canceled?.(outcome);
    };
    // What the user types from `begin` on is one editing. It goes on while something typed can't be stored, so that this can
    // still be canceled.
    const editing = {
        isOpen,
        begin() {
            isFinishing = false;
            if (edit !== null) return;
            edits++;
            edit = `${own}editing-${edits}`;
            isChanged = false;
            latestBefore = editor?.latest();
            setOpen(true);
        },
        cancel,
        done: finish,
        left: () => void finish(),
    } satisfies TextEdit;

    return {
        document,
        editing,
        // The id of the editing that an undo or redo asked for now is part of.
        undoneIn(): string | null {
            isChanged ||= edit !== null;
            return edit;
        },
        // Call when the views change, to update the editor.
        heard: () => void heard(),
        // Call when the page itself puts another text there: the editor shows it at once, also while a write is out.
        // `read` must give the edits that text includes.
        replaced: () => void heard(true),
    };
}

export type FieldWriter = ReturnType<typeof fieldWriter>;
