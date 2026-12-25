import { expect, test } from 'vite-plus/test';
import { textEditor } from '@pterror/interact-text/text-editor';
import type { DraftChange } from '@st/protocol/documents';
import { textString } from '@st/protocol/text';
import type { ActionResult } from './app-api.ts';
import { fieldWriter } from './shared-document.ts';
import type { WritePayload } from './shared-document.ts';

// Fake views (field text, included edit id) and a server that stores a write whose base matches the text, and
// refuses any other as stale with the current text.
function setup(initial: string) {
    const views = { text: initial, includes: undefined as string | undefined };
    const writes: WritePayload[] = [];

    // Whether the page hears a write's text before it hears that the text includes the write.
    let textFirst = false;
    let other: ((payload: WritePayload) => void) | null = null;
    // While set, writes wait for it before they reach the server.
    let gate: Promise<void> | null = null;
    // A write is waiting at `gate`; `atGate` hears it get there.
    let waiting = false;
    let atGate = () => {};
    // The writer's runs of writes not yet ended.
    const runs = new Set<Promise<void>>();
    // Base text of a write: `text` with each change undone.
    const baseOf = ({ text, changes }: WritePayload) => {
        let moved = 0;
        const starts = changes.map((change) => {
            const at = change.from + moved;
            moved += change.insert.length - (change.to - change.from);
            return at;
        });
        let base = text;
        for (let i = changes.length - 1; i >= 0; i--) {
            const change = changes[i]!;
            const at = starts[i]!;
            base = base.slice(0, at) + change.deleted + base.slice(at + change.insert.length);
        }
        return base;
    };
    const writer = fieldWriter({
        page: 'p',
        read: () => views,
        async send(payload): Promise<ActionResult> {
            writes.push(payload);
            if (gate) {
                waiting = true;
                atGate();
                await gate;
                waiting = false;
            }
            other?.(payload);
            other = null;
            if (baseOf(payload) !== views.text) return { ok: true, outcome: { stale: views.text } };
            views.text = payload.text;
            if (textFirst) {
                writer.heard();
                for (let i = 0; i < 5; i++) await Promise.resolve();
            }
            views.includes = payload.change;
            return { ok: true, outcome: { stored: payload.text } };
        },
        undo: () => undefined,
        redo: () => undefined,
        track(run) {
            runs.add(run);
            void run.then(() => runs.delete(run));
        },
    });
    const parent = document.createElement('div');
    let latest: string | undefined;
    const made = textEditor({
        parent,
        text: { get: writer.document.read, watch: writer.document.watch },
        edit(_changes, id) {
            latest = id;
            writer.document.edited();
        },
    });
    writer.document.attach({
        unincluded() {
            const composed = made.unconfirmed();
            const changes: DraftChange[] = [];
            composed.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
                changes.push({ from, to, insert: inserted.toString(), deleted: composed.text.slice(from, to) });
            });
            return { text: composed.text, changes };
        },
        shown: () => made.view.state.doc.toString(),
        latest: () => latest,
    });
    const type = (at: number, insert: string) => {
        made.view.dispatch({ changes: { from: at, insert } });
    };
    // Ends once every run of writes has ended, or the one left waits at `gate`. The editor applies an update and a run
    // hears it in microtasks, so each round lets those run first.
    const settled = async () => {
        for (;;) {
            for (let i = 0; i < 10; i++) await Promise.resolve();
            if (runs.size === 0 || waiting) return;
            const arrived = new Promise<void>((done) => {
                atGate = done;
            });
            await Promise.race([Promise.all(runs), arrived]);
        }
    };
    return {
        views,
        writes,
        failure: () => {
            const why = writer.document.failure?.();
            return why ? textString(why) : null;
        },
        writer,
        type,
        settled,
        shown: () => made.view.state.doc.toString(),
        // Holds writes until the returned function is called.
        hold() {
            let open = () => {};
            gate = new Promise((done) => {
                open = () => {
                    gate = null;
                    done();
                };
            });
            return open;
        },
        tellTextFirst() {
            textFirst = true;
        },
        // Simulates another tab writing `text` while the next write is in flight.
        meanwhile(text: string) {
            other = () => {
                views.text = text;
            };
        },
    };
}

test('writes what is typed, with its changes from the text heard and its edit named', async () => {
    const field = setup('Hello');
    field.type(5, ' world');
    await field.settled();
    expect(field.writes).toEqual([
        {
            text: 'Hello world',
            changes: [{ from: 5, to: 5, insert: ' world', deleted: '' }],
            change: expect.stringMatching(/^p\//),
        },
    ]);
    expect(field.views.text).toBe('Hello world');
    expect(field.shown()).toBe('Hello world');
});

test('text heard before its write is answered does not get what was typed twice', async () => {
    const field = setup('Hello');
    field.tellTextFirst();
    field.type(5, '!');
    await field.settled();
    expect(field.shown()).toBe('Hello!');
    field.type(6, '?');
    await field.settled();
    expect(field.shown()).toBe('Hello!?');
    expect(field.views.text).toBe('Hello!?');
});

test('a write refused as stale is laid over the text now and written again, losing neither', async () => {
    const field = setup('Hello');
    field.meanwhile('Oh, Hello');
    field.type(5, '!');
    await field.settled();
    expect(field.writes).toHaveLength(2);
    expect(field.views.text).toBe('Oh, Hello!');
    expect(field.shown()).toBe('Oh, Hello!');
    expect(field.failure()).toBeNull();
});

test("another tab's write shows under what is typed", async () => {
    const field = setup('abc');
    field.views.text = 'xabc';
    field.writer.heard();
    await field.settled();
    expect(field.shown()).toBe('xabc');
    field.type(4, 'd');
    await field.settled();
    expect(field.views.text).toBe('xabcd');
});

test('a stored text with carriage returns is replaced whole, from what it is', async () => {
    const field = setup('a\r\nb');
    expect(field.shown()).toBe('a\nb');
    field.type(3, 'c');
    await field.settled();
    expect(field.writes[0]?.changes).toEqual([{ from: 0, to: 4, insert: 'a\nbc', deleted: 'a\r\nb' }]);
    expect(field.views.text).toBe('a\nbc');
});

test('what is typed is written though the editor goes before its write is sent', async () => {
    const field = setup('Hello');
    field.type(5, ' world');
    field.writer.document.detach();
    await field.settled();
    expect(field.views.text).toBe('Hello world');
});

test('what is typed while a write is out is written after the editor goes', async () => {
    const field = setup('Hello');
    const open = field.hold();
    field.type(5, '!');
    await field.settled();
    expect(field.writes).toHaveLength(1);
    field.type(6, '?');
    field.writer.document.detach();
    open();
    await field.settled();
    expect(field.views.text).toBe('Hello!?');
    expect(field.failure()).toBeNull();
});
