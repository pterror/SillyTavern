import type { ActionResult } from '@st/page/client';
import type { DraftChange, GreetingOutcome, WriteOutcome } from '../protocol.ts';

// The text a field's editor is over, and the latest of the editor's edits it includes (interact-editor's `Text`).
export type Heard = { text: string; includes: string | undefined };
export type TextPort = { get(): Heard; watch(listener: () => void): () => void };

// A field's editor as its writer reads it: the edits the text it heard doesn't include, over that text; the text it
// shows; its latest edit's id.
export type Edited = {
    unincluded(): { text: string; changes: DraftChange[] };
    shown(): string;
    latest(): string | undefined;
};

export type WritePayload = { text: string; changes: DraftChange[]; change: string };
// A write the server held back (a greeting that would be blank, or another's text), or null once one is stored.
export type Held = Exclude<GreetingOutcome, { stored: string } | { stale: string }> | null;

// The editor's text holds each line break as `\n`, as CodeMirror's document does.
const editorText = (text: string) => text.replace(/\r\n?/g, '\n');

// Writes a field's text as it is typed (`characterEditor.write`), one write at a time, each with what was typed since
// the last. The editor is over the text as the tab's views have it (`port`): a write the server refuses as stale has
// the field's text now in the card view, under which the editor lays what it shows, and the writer writes again.
// `page`: this page's own, before its edits' ids, so an id an earlier page of the tab gave is never taken for one of its
// own. `read`: the field's text as the card view has it, and the change of the page's its edits view says it includes.
// `track`: is given each run of writes, which settles once the editor's edits are written or the writer gave up.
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
    // The editor takes what it hears in a microtask (interact-editor's `textEditor`): one queued after it runs later.
    const heard = () => {
        for (const listener of listeners) listener();
        return new Promise<void>((done) => queueMicrotask(done));
    };

    let editor: Edited | null = null;
    // The id of the latest edit a write stored.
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
            // A stored text with `\r` differs from the editor's by them: the write replaces it whole, from what it is.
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
        // The views changed: the editor shows the text as they have it now.
        heard: () => void heard(),
        attach(edited: Edited) {
            editor = edited;
        },
        detach() {
            editor = null;
        },
        // The editor was edited: its edits are written.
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
