import { textEditor } from '@pterror/interact-text/text-editor';
import { createRoot, createSignal, flush } from 'solid-js';
import type { ActionResult, AppClient } from '@st/page/app';
import type { DraftChange } from '@st/protocol/documents';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import type { Actions, Draft, WaitingFile } from '../../protocol.ts';
import { chatBox } from '../box.ts';
import type { OnlyHere, Sent } from '../box.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

const under = (message: string): Draft['owner'] => ({ message });
const fileAt = (url: string): WaitingFile => ({ list: 'files', entry: { url } });
const urlOf = ({ entry }: WaitingFile) => entry.url;
/** `text` after `changes`, whose places are all in the text before any of them. */
const applied = (text: string, changes: readonly DraftChange[]) =>
    changes.toReversed().reduce((now, { from, to, insert }) => now.slice(0, from) + insert + now.slice(to), text);

function later<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((settle) => {
        resolve = settle;
    });
    return { promise, resolve };
}

// A server that keeps unsent text by its owner and shows a write before it answers it.
// `afterWrite`: what happens there between the two.
function setup(
    options: {
        follows?: (before: Draft['owner']) => boolean;
        kept?: Record<string, string>;
        afterWrite?: (kept: Map<string, string>) => void;
        // What an answer to a write waits for.
        answers?: () => Promise<void>;
        refusesWrites?: () => boolean;
        // What an earlier page left, and how its messages are sent again.
        left?: OnlyHere<void>;
        again?: (sent: Sent, kept: Map<string, string>) => ActionResult;
    } = {},
) {
    let includes: string | null = null;
    const kept = new Map(Object.entries(options.kept ?? {}));
    const files = new Map<string, string[]>();
    const keyOf = (owner: Draft['owner']) => ('message' in owner ? owner.message : JSON.stringify(owner));
    const [at, setAt] = createSignal('a');
    const [version, setVersion] = createSignal(0);
    const client = {
        async send(type: string, payload: unknown): Promise<ActionResult> {
            if (options.refusesWrites?.() === true) return { ok: false, error: 'internal' };
            let outcome: unknown;
            if (type === 'chats.waitingFiles') {
                const { owner, add, remove } = payload as Actions['chats.waitingFiles'];
                const now = files.get(keyOf(owner)) ?? [];
                files.set(keyOf(owner), [...now.filter((each) => !remove.includes(each)), ...add.map(urlOf)]);
            } else {
                const { owner, text, changes, change } = payload as Actions['chats.draft'];
                if (options.afterWrite === undefined && applied(kept.get(keyOf(owner)) ?? '', changes) !== text)
                    return { ok: false, error: 'The changes don’t fit the text.' };
                kept.set(keyOf(owner), text);
                includes = change ?? includes;
                options.afterWrite?.(kept);
                outcome = { owner, text };
            }
            setVersion((now) => now + 1);
            flush();
            for (let i = 0; i < 5; i++) await Promise.resolve();
            await options.answers?.();
            return { ok: true, outcome };
        },
    } as unknown as AppClient;
    let timesEmptied = 0;
    let onlyHere: OnlyHere<void> | null = null;
    let timesDropped = 0;
    const { box, dispose } = createRoot((end) => ({
        box: chatBox({
            client,
            unsent: () => {
                version();
                const waiting = (files.get(at()) ?? []).map(fileAt);
                return { history: '1', owner: under(at()), text: kept.get(at()) ?? '', files: waiting, includes };
            },
            follows: options.follows ?? (() => false),
            emptied: () => {
                timesEmptied++;
            },
            page: 'p',
            onlyHere: {
                keep(what) {
                    onlyHere = structuredClone(what);
                },
                isReady: () => true,
                take: () => (options.left ? [{ value: options.left, drop: () => timesDropped++ }] : []),
                again: () => ({ send: async (sent) => options.again!(sent, kept), over: () => {} }),
            },
        }),
        dispose: end,
    }));
    flush();
    let latest: string | undefined;
    const made = textEditor({
        parent: document.createElement('div'),
        text: { get: box.document.read, watch: box.document.watch },
        edit(_changes, id) {
            latest = id;
            box.document.edited();
        },
    });
    box.document.attach({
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
    cleanups.push(() => {
        dispose();
        made.view.destroy();
    });
    const shown = () => made.view.state.doc.toString();
    return {
        box,
        kept,
        files,
        shown,
        waiting: () => box.files().map(urlOf),
        timesEmptied: () => timesEmptied,
        onlyHere: () => onlyHere,
        timesDropped: () => timesDropped,
        clear() {
            made.view.dispatch({ changes: { from: 0, to: made.view.state.doc.length } });
        },
        type(insert: string) {
            made.view.dispatch({ changes: { from: made.view.state.doc.length, insert } });
        },
        go(to: string) {
            setAt(to);
            flush();
        },
        isKept: (owner: string, text: string) => vi.waitFor(() => expect(kept.get(owner) ?? '').toBe(text)),
        isShown: (text: string) => vi.waitFor(() => expect(shown()).toBe(text)),
    };
}

test('what is typed a key at a time is shown and kept once', async () => {
    const { type, shown, isKept } = setup();
    for (const [typed, all] of [
        ['A', 'A'],
        ['g', 'Ag'],
        ['a', 'Aga'],
    ] as const) {
        type(typed);
        await isKept('a', all);
        expect(shown()).toBe(all);
    }
});

test('what was typed just now is taken out, and can be put back', async () => {
    const { box, type, isShown, isKept } = setup({ kept: { a: 'So: ' } });
    await isShown('So: ');
    type('/');
    await Promise.resolve();
    type('trigger bob');
    expect(await box.clear()).toMatchObject({ ok: true });
    await isShown('');
    await isKept('a', '');
    expect(await box.add('/trigger bob')).toMatchObject({ ok: true });
    await isShown('/trigger bob');
    await isKept('a', '/trigger bob');
});

test('what another tab adds while a write is answered is shown too', async () => {
    const { type, isShown } = setup({
        afterWrite: (kept) => {
            if (kept.get('a') === 'Hi') kept.set('a', 'Oh! Hi');
        },
    });
    type('Hi');
    await isShown('Oh! Hi');
});

test('unsent text goes along when the line gets longer', async () => {
    const { type, go, isKept, shown } = setup({ follows: () => true });
    type('Half a');
    await isKept('a', 'Half a');
    go('b');
    await isKept('b', 'Half a');
    await isKept('a', '');
    type(' line');
    await isKept('b', 'Half a line');
    expect(shown()).toBe('Half a line');
});

test('at another end of the chat the box shows what was typed there', async () => {
    const { type, go, isKept, isShown } = setup({ kept: { b: 'from before' } });
    type('Here');
    await isKept('a', 'Here');
    go('b');
    await isShown('from before');
    await isKept('a', 'Here');
    go('a');
    await isShown('Here');
});

const STORED: ActionResult = { ok: true, outcome: { isStored: true } };

test('a message that is stored leaves the box empty', async () => {
    const { box, type, go, kept, isKept, isShown } = setup({ follows: () => true });
    type('Hi');
    await isKept('a', 'Hi');
    let sent: Sent | undefined;
    await box.sent(async (taken) => {
        sent = taken;
        kept.set('a', '');
        go('b');
        return STORED;
    });
    expect(sent).toMatchObject({ text: 'Hi', draft: { owner: under('a') } });
    await isShown('');
    expect(kept.get('b') ?? '').toBe('');
});

test('what is typed while a message is being sent stays, under the message', async () => {
    const { box, type, go, kept, isKept, shown } = setup({ follows: () => true });
    type('Hi');
    await isKept('a', 'Hi');
    await box.sent(async () => {
        type('And');
        kept.set('a', '');
        go('b');
        return STORED;
    });
    await isKept('b', 'And');
    expect(shown()).toBe('And');
});

test('waiting files go along when the line gets longer', async () => {
    const { box, files, go, waiting } = setup({ follows: () => true });
    await box.changeFiles({ add: [fileAt('one'), fileAt('two')] });
    go('b');
    await vi.waitFor(() => expect(waiting()).toEqual(['one', 'two']));
    await vi.waitFor(() => expect(files.get('a')).toEqual([]));
});

test('files are out of the box while they are sent, and back if they weren’t', async () => {
    const { box, waiting } = setup();
    await box.changeFiles({ add: [fileAt('one')] });
    let during: string[] = [];
    await box.sent(async ({ files }) => {
        expect(files.map(urlOf)).toEqual(['one']);
        flush();
        during = waiting();
        return { ok: false, error: 'No model' };
    });
    flush();
    expect(during).toEqual([]);
    expect(waiting()).toEqual(['one']);
});

test('only the user deleting the text empties the box', async () => {
    const { box, type, clear, isKept, isShown, timesEmptied } = setup();
    type('Hi');
    await isKept('a', 'Hi');
    await box.sent(async () => ({ ok: false, error: 'No model' }));
    await isShown('Hi');
    expect(timesEmptied()).toBe(0);
    clear();
    expect(timesEmptied()).toBe(1);
});

test('a message that is not stored comes back to the box', async () => {
    const { box, type, isKept, isShown } = setup();
    type('Hi');
    await isKept('a', 'Hi');
    const answer = await box.sent(async () => ({ ok: false, error: 'No model' }));
    expect(answer.ok).toBe(false);
    await isShown('Hi');
    await isKept('a', 'Hi');
});

test('the box empties at once while the server still has to answer a write', async () => {
    const answering = later<void>();
    const { box, type, isKept, isShown } = setup({ answers: () => answering.promise });
    type('Hi');
    await isKept('a', 'Hi');
    const sending = later<ActionResult>();
    const done = box.sent(() => sending.promise);
    await isShown('');
    answering.resolve();
    sending.resolve({ ok: false, error: 'No model' });
    await done;
    await isShown('Hi');
});

test('a message sent while the one before it is on its way goes after it', async () => {
    const { box, type, go, kept, clear, isKept, isShown } = setup({ follows: () => true });
    type('First');
    await isKept('a', 'First');
    const answer = later<void>();
    const first = box.sent(async () => {
        await answer.promise;
        kept.set('a', '');
        go('b');
        return STORED;
    });
    await isShown('');
    type('Never mind');
    clear();
    type('Second');
    const sent: Sent[] = [];
    const second = box.sent(async (what) => {
        sent.push(what);
        go('c');
        return STORED;
    });
    await isShown('');
    type('Third');
    expect(sent).toEqual([]);
    answer.resolve();
    expect(await first).toEqual(STORED);
    expect(await second).toEqual(STORED);
    expect(sent).toMatchObject([{ text: 'Second', draft: null }]);
    await isShown('Third');
    await isKept('c', 'Third');
});

test('a message whose predecessor is not stored comes back with it', async () => {
    const { box, type, isKept, isShown } = setup();
    type('First');
    await isKept('a', 'First');
    const answer = later<ActionResult>();
    const first = box.sent(() => answer.promise);
    await isShown('');
    type('Second');
    let isSent = false;
    const second = box.sent(async () => {
        isSent = true;
        return STORED;
    });
    await isShown('');
    answer.resolve({ ok: false, error: 'No model' });
    expect((await first).ok).toBe(false);
    expect((await second).ok).toBe(false);
    expect(isSent).toBe(false);
    await vi.waitFor(() => expect(box.text().split('\n').toSorted()).toEqual(['First', 'Second']));
});

test('text the server cannot take back stays in the box', async () => {
    let refuses = false;
    const { box, type, isKept, isShown } = setup({ refusesWrites: () => refuses, afterWrite: () => {} });
    type('Hi');
    await isKept('a', 'Hi');
    refuses = true;
    type('!');
    await box.sent(async () => ({ ok: false, error: 'internal' }));
    await isShown('Hi!');
});

test('what is typed while a write is out is kept until the server has it', async () => {
    const answer = later<void>();
    const { type, onlyHere, isKept } = setup({ answers: () => answer.promise });
    type('A');
    await isKept('a', 'A');
    type('ga');
    await vi.waitFor(() =>
        expect(onlyHere()).toMatchObject({
            written: [{ before: '', text: 'A' }],
            typed: { before: 'A', text: 'Aga' },
        }),
    );
    answer.resolve();
    await isKept('a', 'Aga');
    await vi.waitFor(() => expect(onlyHere()).toBeNull());
});

test('a message an earlier page left that was stored after all isn’t put back into the box', async () => {
    const page = setup({
        kept: { a: '' },
        left: {
            written: [],
            onTheirWay: [
                {
                    sent: { text: 'Hi', draft: { text: 'Hi', owner: under('a'), changes: [] }, files: [] },
                    about: undefined,
                },
            ],
            typed: { owner: under('a'), before: '', text: 'and more' },
        },
        follows: (before) => 'message' in before && before.message === 'a',
        again: () => {
            queueMicrotask(() => page.go('b'));
            return { ok: true, outcome: { isStored: true } };
        },
    });
    await page.isShown('and more');
    await page.isKept('b', 'and more');
    await page.isKept('a', '');
    await vi.waitFor(() => expect(page.timesDropped()).toBe(1));
});

test('messages an earlier page left come back when they are refused', async () => {
    const { box } = setup({
        left: {
            written: [],
            onTheirWay: [
                {
                    sent: {
                        text: 'Hi',
                        draft: {
                            text: 'Hi',
                            owner: under('a'),
                            changes: [{ from: 0, to: 0, insert: 'Hi', deleted: '' }],
                        },
                        files: [],
                    },
                    about: undefined,
                },
                { sent: { text: 'there', draft: null, files: [] }, about: undefined },
            ],
            typed: null,
        },
        again: () => ({ ok: false, error: 'No model' }),
    });
    await vi.waitFor(() => expect(box.text().split('\n').toSorted()).toEqual(['Hi', 'there']));
});
