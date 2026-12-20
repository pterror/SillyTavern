import { createSignal } from 'solid-js';
import type { DocumentEdits, TextDocument } from '@st/kit';
import type { ActionResult } from '@st/page/app';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import type { DraftChange, GreetingOutcome, WriteOutcome } from '../protocol.ts';

export type WritePayload = { text: string; changes: DraftChange[]; change: string };
// A write the server held back (a blank or duplicate greeting); null once a write is stored.
export type Held = Exclude<GreetingOutcome, { stored: string } | { stale: string }> | null;

// Normalizes line breaks to `\n`, as CodeMirror's document does.
const editorText = (written: string) => written.replace(/\r\n?/g, '\n');

// Saves a field's text as it is typed (`characterEditor.write`), one write at a time, each carrying the edits since
// the last: the `document` a `UserTextEditor` edits. The editor sits over the text from the tab's views: when a write
// is refused as stale, the card view has the current text, the editor rebases its content onto it, and the writer
// retries. Why a write failed is the document's `failure`, until a write is stored.
// `page`: prefix for this page's edit ids, so ids from an earlier page in the same tab are never mistaken for its own.
// `read`: the field's text from the card view, and the edit id the edits view says it includes.
// `track`: receives each run of writes; it settles once all edits are written or the writer gives up. `edited`: the
// user edited the text.
export function fieldWriter(options: {
    page: string;
    read(): { text: string; includes: string | undefined } | null;
    send(payload: WritePayload): Promise<ActionResult>;
    undo(): void;
    redo(): void;
    edited?(): void;
    held?(held: Held): void;
    track?(run: Promise<void>): void;
}) {
    const own = `${options.page}/`;
    const listeners = new Set<() => void>();
    const [failure, setFailure] = createSignal<Text | null>(null);
    // The editor applies updates in a microtask (interact-text's `textEditor`), so a microtask queued after the
    // notification runs after the update.
    const heard = () => {
        for (const listener of listeners) listener();
        return Promise.resolve().then(() => undefined);
    };

    let editor: DocumentEdits | null = null;
    // Id of the newest edit a write stored.
    let stored: string | undefined;
    let running = false;
    let again = false;
    const more = () => again;

    const write = async () => {
        for (;;) {
            await heard();
            const at = editor;
            const latest = at?.latest();
            if (!at || latest === undefined || latest === stored) return;
            const { text: base, changes } = at.unincluded();
            if (changes.length === 0) return;
            const raw = options.read()?.text ?? '';
            const shown = at.shown();
            // Stored text containing `\r` differs from the editor's, so the write replaces it whole.
            const sent = raw === base ? [...changes] : [{ from: 0, to: raw.length, insert: shown, deleted: raw }];
            const result = await options.send({ text: shown, changes: sent, change: own + latest });
            if (!result.ok) {
                setFailure(text`Not saved: ${result.error as Data}`);
                return;
            }
            const outcome = result.outcome as WriteOutcome | GreetingOutcome;
            if ('same' in outcome || 'blank' in outcome) {
                options.held?.(outcome);
                return;
            }
            if ('stored' in outcome) {
                stored = latest;
                setFailure(null);
                options.held?.(null);
            } else if (editorText(outcome.stale) === base) {
                setFailure(text`Not saved: the text changed elsewhere, and could not be updated here.`);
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
        detach() {
            editor = null;
        },
        // Schedules a write.
        edited() {
            options.edited?.();
            if (running) {
                again = true;
                return;
            }
            running = true;
            const run = (async () => {
                do {
                    again = false;
                    await write();
                } while (more());
                running = false;
            })();
            options.track?.(run);
        },
        undo: () => options.undo(),
        redo: () => options.redo(),
        failure,
    };

    return {
        document,
        // Call when the views change, to update the editor.
        heard: () => void heard(),
    };
}

export type FieldWriter = ReturnType<typeof fieldWriter>;
