import { createEffect, createRoot, createStore, flush } from 'solid-js';
import type { AppClient } from '@st/page/app';
import { data } from '@st/protocol/test-data';
import { expect, test } from 'vite-plus/test';
import { BOX_VIEW, CHANGES_VIEW, EDITS_VIEW } from '../../protocol.ts';
import type { BoxView, ChangesView, EditsView, KeptMessage, MessagesView, Triggers } from '../../protocol.ts';
import { PLACED, chatAction } from '../actions.ts';
import { chatPage, undoOffer } from '../model.ts';
import type { ChatPorts, RunningReply } from '../ports.ts';

// What draws a long line, message by message, without the drawing: what each part of a message reads, and which of them
// a change wakes.

const MANY = 10_000;
const PER_BLOCK = 32;

const message = (id: string): KeptMessage => ({
    message: id,
    speaker: '7',
    role: 'assistant',
    hidden: false,
    text: data(`text of ${id}`),
    date: null,
    index: 0,
    count: 1,
    bookmarks: [],
    extra: {},
});
const reply = (text: string): RunningReply => ({
    id: 'r',
    turn: 0,
    type: 'normal',
    after: `m${MANY - 1}`,
    into: null,
    here: true,
    speaker: null,
    text: data(text),
    reasoning: data(''),
    error: null,
    unsent: null,
    unsaved: false,
});

type Views = {
    messages: NonNullable<MessagesView>;
    box: BoxView;
    edits: EditsView;
    changes: ChangesView;
    replies: { -readonly [K in keyof RunningReply]: RunningReply[K] }[];
};

function longLine() {
    const all = Array.from({ length: MANY }, (_, i) => message(`m${i}`));
    const blocks = Array.from({ length: Math.floor(MANY / PER_BLOCK) }, (_, i) => ({
        messages: all.slice(i * PER_BLOCK, (i + 1) * PER_BLOCK),
    }));
    const end = all.slice(blocks.length * PER_BLOCK);
    const [views, setViews] = createStore<Views>({
        messages: {
            history: '1',
            at: `m${MANY - 1}`,
            more: false,
            blocks,
            end,
            notes: {
                blocks: blocks.map(({ messages }) => ({ tokens: messages.map(() => 3) })),
                end: { tokens: end.map(() => 3) },
            },
            // The last reply had words of a message far above it, and one before it had words of another.
            triggers: {
                blocks: blocks.map((_, i): Triggers | null =>
                    i === 2
                        ? { replies: [`m${MANY - 1}`], words: { 5: [[0, 4, 0, [0]]] } }
                        : i === 4
                          ? { replies: ['m900'], words: { 1: [[0, 4, 0, [0]]] } }
                          : null,
                ),
                end: null,
            },
            present: [{ id: '7', avatar: 'mira.png', name: data('Mira'), muted: false }],
            speakers: { 7: { avatar: 'mira.png', name: data('Mira'), picture: null } },
            macros: [],
            nameStyles: { styles: {}, things: {} } as unknown as NonNullable<MessagesView>['nameStyles'],
        },
        box: { history: '1', owner: { message: `m${MANY - 1}` }, text: '', files: [], includes: null },
        edits: { history: '1', edits: {}, includes: {} },
        changes: { history: '1', changes: [], about: {} },
        replies: [],
    });
    const byKey: Record<string, () => unknown> = {
        [BOX_VIEW]: () => views.box,
        [EDITS_VIEW]: () => views.edits,
        [CHANGES_VIEW]: () => views.changes,
    };
    const client = {
        send: async () => ({ ok: true }),
        view: (key: string) => byKey[key],
        keptView: () => ({ now: () => views.messages, before: () => undefined }),
    } as unknown as AppClient;
    const ports = {
        replies: () => ({ running: () => views.replies, automatic: () => false }),
        prompt: () => ({}),
        unconfirmed: { take: () => [], place: () => ({ keep: () => {}, clear: () => {}, leave: () => {} }) },
        isTabOpen: () => false,
        newId: () => 'new',
    } as unknown as ChatPorts;

    const woken: string[] = [];
    const { page, dispose } = createRoot((end_) => {
        const made = chatPage({ client, ports, history: '1', undo: undoOffer(), tab: 't', track: () => {} });
        const draw = (key: string) => {
            const row = () => made.row(key) ?? null;
            const parts: Record<string, () => unknown> = {
                row: () => row() && `${row()!.message?.message} ${row()!.reply?.id} ${row()!.sending}`,
                number: () => made.numberOf(key),
                text: () => row()?.reply?.text ?? row()?.message?.text,
                tokens: () => row()?.message && made.line.tokens(row()!.message!),
                voice: () => row()?.message && JSON.stringify(made.voices.message(row()!.message!)),
                state: () => {
                    const of = row()?.message;
                    if (of == null) return null;
                    const at = of.message;
                    const isAsked = made.questions.at(at) !== null;
                    const isSelected = made.isSelected(at!);
                    return `${isAsked} ${isSelected} ${made.edits.isOpen(of)} ${made.failure(key) !== null} ${made.changes.at(at).join()}`;
                },
                actions: () =>
                    [...PLACED.message, ...PLACED.reply, ...PLACED.messageMenu, ...PLACED.outside]
                        .filter((id) => chatAction(id).applies(made, row()))
                        .join(),
            };
            for (const [part, read] of Object.entries(parts))
                createEffect(
                    () => {
                        woken.push(`${key} ${part}`);
                        return read();
                    },
                    () => {},
                );
        };
        for (const { key } of made.rows()) draw(key);
        return { page: made, dispose: end_ };
    });
    flush();
    woken.length = 0;
    const set = (change: (draft: Views) => void) => {
        flush(() => {
            setViews((draft) => {
                change(draft as Views);
            });
        });
        return woken.splice(0);
    };
    /** The rows whose parts were woken, with those parts. */
    const wokenBy = (change: (draft: Views) => void) => {
        const parts = new Map<string, string[]>();
        for (const each of set(change)) {
            const [key, part] = each.split(' ') as [string, string];
            parts.set(key, [...new Set([...(parts.get(key) ?? []), part])]);
        }
        return parts;
    };
    return { page, wokenBy, set, dispose, flushed: (run: () => void) => (flush(run), woken.splice(0)) };
}

test('what changes in a long line wakes only the messages it changes', () => {
    const { page, wokenBy, flushed, dispose } = longLine();
    const keys = page.rows().map(({ key }) => key);
    const newest = keys.at(-1)!;
    expect(keys).toHaveLength(MANY);

    // A reply begins, and grows.
    const begun = wokenBy((draft) => void draft.replies.push(reply('It')));
    expect([...begun.keys()]).toEqual([newest]);
    const rows = page.rows();
    const grown = wokenBy((draft) => {
        draft.replies[0]!.text = data('It rains');
    });
    expect([...grown.keys()]).toEqual([]);
    expect(page.rows()).toBe(rows);
    expect(page.row(rows.at(-1)!.key)!.reply!.text).toBe('It rains');

    // It is stored.
    const stored = wokenBy((draft) => {
        draft.replies = [];
        draft.messages.end.push(message('new'));
        draft.messages.at = 'new';
        draft.messages.notes.end.tokens.push(null);
    });
    // The words of the reply that is no longer the last are drawn otherwise.
    const marked = keys[2 * PER_BLOCK + 5]!;
    expect([...stored.keys()].filter((key) => key !== newest)).toEqual([marked]);
    expect(stored.get(marked)).toEqual(['voice']);

    // One message is edited, selected, or fails.
    const edited = wokenBy((draft) => {
        draft.messages.blocks[3]!.messages[2]!.text = data('Other words');
    });
    expect([...edited.keys()]).toEqual([keys[3 * PER_BLOCK + 2]]);
    expect(new Set(flushed(() => page.select('m9', true)).map((each) => each.split(' ')[0]))).toEqual(
        new Set([keys[9]]),
    );
    expect(new Set(flushed(() => page.setFailure(keys[8]!, null)).map((each) => each.split(' ')[0]))).toEqual(
        new Set(),
    );

    // One is put in above: those below it only have another number, and in its block what is said beside the messages is
    // elsewhere.
    const added = wokenBy((draft) => {
        draft.messages.blocks[0]!.messages.splice(1, 0, message('between'));
        draft.messages.notes.blocks[0]!.tokens.splice(1, 0, 5);
    });
    expect(page.rows()).toHaveLength(MANY + 2);
    const below = [...added].filter(([key]) => key !== keys[1]);
    expect(new Set(below.flatMap(([, parts]) => parts))).toEqual(new Set(['number', 'tokens', 'voice']));
    expect(below.filter(([, parts]) => parts.length > 1).length).toBeLessThanOrEqual(PER_BLOCK);
    dispose();
});

test('a long line takes little time to change', () => {
    const { set, dispose } = longLine();
    set((draft) => void draft.replies.push(reply('It')));
    const spent = (run: () => void) => {
        const from = performance.now();
        run();
        return performance.now() - from;
    };
    let text = 'It';
    const pieces = Array.from({ length: 50 }, () =>
        spent(() =>
            set((draft) => {
                text += ' rains';
                draft.replies[0]!.text = data(text);
            }),
        ),
    ).toSorted((a, b) => a - b);
    // Far below what it takes to go over all messages once per piece.
    expect(pieces[25]!).toBeLessThan(1);
    dispose();
});
