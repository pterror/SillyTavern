import type { ActionResult } from '@st/page/client';
import type { DraftChange, GreetingOutcome, WriteOutcome } from '../protocol.ts';

// The text under a field editor, and the id of the newest editor edit it includes (interact-editor's `Text`).
export type Heard = { text: string; includes: string | undefined };
export type TextPort = { get(): Heard; watch(listener: () => void): () => void };

// `unincluded`: edits not yet in the heard text, with that text as their base. `shown`: the displayed text.
// `latest`: id of the newest edit.
export type Edited = {
    unincluded(): { text: string; changes: DraftChange[] };
    shown(): string;
    latest(): string | undefined;
};

export type WritePayload = { text: string; changes: DraftChange[]; change: string };
// A write the server held back (a blank or duplicate greeting); null once a write is stored.
export type Held = Exclude<GreetingOutcome, { stored: string } | { stale: string }> | null;

// Normalizes line breaks to `\n`, as CodeMirror's document does.
const editorText = (text: string) => text.replace(/\r\n?/g, '\n');

// Saves a field's text as it is typed (`characterEditor.write`), one write at a time, each carrying the edits since
// the last. The editor sits over the text from the tab's views (`port`): when a write is refused as stale, the card
// view has the current text, the editor rebases its content onto it, and the writer retries.
// `page`: prefix for this page's edit ids, so ids from an earlier page in the same tab are never mistaken for its own.
// `read`: the field's text from the card view, and the edit id the edits view says it includes.
// `track`: receives each run of writes; it settles once all edits are written or the writer gives up.
export function fieldWriter(options: {
    page: string;
    read(): { text: string; includes: string | undefined } | null;
    send(payload: WritePayload): Promise<ActionResult>;
    failed(error: string): void;
    held?(held: Held): void;
    track?(run: Promise<void>): void;
}) {
    const own = `${options.page}/`;
    const listeners = new Set<() => void>();
    const port: TextPort = {
        get() {
            const now = options.read();
            const includes = now?.includes?.startsWith(own) === true ? now.includes.slice(own.length) : undefined;
            return { text: editorText(now?.text ?? ''), includes };
        },
        watch(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
    // The editor applies updates in a microtask (interact-editor's `textEditor`), so a microtask queued after the
    // notification runs after the update.
    const heard = () => {
        for (const listener of listeners) listener();
        return new Promise<void>((done) => queueMicrotask(done));
    };

    let editor: Edited | null = null;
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
            const text = at.shown();
            // Stored text containing `\r` differs from the editor's, so the write replaces it whole.
            const sent = raw === base ? changes : [{ from: 0, to: raw.length, insert: text, deleted: raw }];
            const result = await options.send({ text, changes: sent, change: own + latest });
            if (!result.ok) {
                options.failed(result.error);
                return;
            }
            const outcome = result.outcome as WriteOutcome | GreetingOutcome;
            if ('same' in outcome || 'blank' in outcome) {
                options.held?.(outcome);
                return;
            }
            if ('stored' in outcome) {
                stored = latest;
                options.held?.(null);
            } else if (editorText(outcome.stale) === base) {
                options.failed(
                    'The field was not saved: it changed elsewhere, and its text here could not be updated.',
                );
                return;
            }
        }
    };

    return {
        port,
        // Call when the views change, to update the editor.
        heard: () => void heard(),
        attach(edited: Edited) {
            editor = edited;
        },
        detach() {
            editor = null;
        },
        // Call after each editor edit; schedules a write.
        edited() {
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
    };
}

export type FieldWriter = ReturnType<typeof fieldWriter>;
