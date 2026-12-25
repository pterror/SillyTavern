import { textEditor } from '@pterror/interact-text/text-editor';
import { createRoot, createSignal, flush } from 'solid-js';
import type { ActionResult, AppClient } from '@st/page/app';
import type { DraftChange } from '@st/protocol/documents';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import type { Actions, Draft } from '../../protocol.ts';
import { chatBox } from '../box.ts';
import type { Taken } from '../box.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

const under = (message: string): Draft['owner'] => ({ message });

// A server that keeps unsent text by its owner and shows a write before it answers it.
// `afterWrite`: what happens there between the two.
function setup(
    options: {
        follows?: (before: Draft['owner']) => boolean;
        kept?: Record<string, string>;
        afterWrite?: (kept: Map<string, string>) => void;
    } = {},
) {
    let includes: string | null = null;
    const kept = new Map(Object.entries(options.kept ?? {}));
    const keyOf = (owner: Draft['owner']) => ('message' in owner ? owner.message : JSON.stringify(owner));
    const [at, setAt] = createSignal('a');
    const [version, setVersion] = createSignal(0);
    const client = {
        async send(type: string, payload: unknown): Promise<ActionResult> {
            if (type !== 'chats.draft') throw new Error(`Unexpected ${type}`);
            const { owner, text, change } = payload as Actions['chats.draft'];
            kept.set(keyOf(owner), text);
            includes = change ?? includes;
            options.afterWrite?.(kept);
            setVersion((now) => now + 1);
            flush();
            for (let i = 0; i < 5; i++) await Promise.resolve();
            return { ok: true, outcome: { owner, text } };
        },
    } as unknown as AppClient;
    const { box, dispose } = createRoot((end) => ({
        box: chatBox({
            client,
            unsent: () => {
                version();
                return { history: '1', owner: under(at()), text: kept.get(at()) ?? '', includes };
            },
            follows: options.follows ?? (() => false),
            page: 'p',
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
        shown,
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

test('a message that is stored leaves the box empty', async () => {
    const { box, type, go, kept, isKept, isShown } = setup({ follows: () => true });
    type('Hi');
    await isKept('a', 'Hi');
    let sent: Taken | undefined;
    await box.sent(async (taken) => {
        sent = taken;
        kept.set('a', '');
        go('b');
        return { ok: true };
    });
    expect(sent).toMatchObject({ text: 'Hi', owner: under('a') });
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
        return { ok: true };
    });
    await isKept('b', 'And');
    expect(shown()).toBe('And');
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
