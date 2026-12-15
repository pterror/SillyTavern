import { expect, test } from 'vite-plus/test';
import { textEditor } from '@pterror/interact-editor/text-editor';
import type { ActionResult } from '@st/page/client';
import type { DraftChange } from '../protocol.ts';
import { fieldWriter } from './writer.ts';
import type { WritePayload } from './writer.ts';

// The text the field has (the card view's) and the change of the page's it includes (the edits view's), with a server
// that stores a write made over that text, and refuses any other with the text it has.
function setup(initial: string) {
    const views = { text: initial, includes: undefined as string | undefined };
    const writes: WritePayload[] = [];
    const failures: string[] = [];
    let other: ((payload: WritePayload) => void) | null = null;
    // The text the changes were made over: each undone where it is in `text`.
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
        field: 'description',
        page: 'p',
        read: () => views,
        async send(payload): Promise<ActionResult> {
            writes.push(payload);
            other?.(payload);
            other = null;
            if (baseOf(payload) !== views.text) return { ok: true, outcome: { stale: views.text } };
            views.text = payload.text;
            views.includes = payload.change;
            return { ok: true, outcome: { stored: payload.text } };
        },
        failed: (error) => failures.push(error),
    });
    const parent = document.createElement('div');
    let latest: string | undefined;
    const made = textEditor({
        parent,
        text: writer.port,
        edit(_changes, id) {
            latest = id;
            writer.edited();
        },
    });
    writer.attach({
        unincluded() {
            const composed = made.unincluded();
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
    const settled = async () => {
        for (let i = 0; i < 20; i++) await new Promise((done) => setTimeout(done, 0));
    };
    return {
        views,
        writes,
        failures,
        writer,
        type,
        settled,
        shown: () => made.view.state.doc.toString(),
        // Another tab writes `text` while the next write is on its way.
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
            field: 'description',
            text: 'Hello world',
            changes: [{ from: 5, to: 5, insert: ' world', deleted: '' }],
            change: expect.stringMatching(/^p\//),
        },
    ]);
    expect(field.views.text).toBe('Hello world');
    expect(field.shown()).toBe('Hello world');
});

test('a write refused as stale is laid over the text now and written again, losing neither', async () => {
    const field = setup('Hello');
    field.meanwhile('Oh, Hello');
    field.type(5, '!');
    await field.settled();
    expect(field.writes).toHaveLength(2);
    expect(field.views.text).toBe('Oh, Hello!');
    expect(field.shown()).toBe('Oh, Hello!');
    expect(field.failures).toEqual([]);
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
