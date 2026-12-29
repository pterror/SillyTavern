import { createEffect, createRoot, createStore, flush } from 'solid-js';
import type { AppClient } from '@st/page/app';
import type { Data } from '@st/protocol/text';
import { expect, test } from 'vite-plus/test';
import { BOX_VIEW } from '../../protocol.ts';
import type { BoxView, KeptMessage, MessagesView, Triggers } from '../../protocol.ts';
import { chatMessages } from '../messages.ts';

type Shown = NonNullable<MessagesView>;

const message = (id: string, more: Partial<KeptMessage> = {}): KeptMessage => ({
    message: id,
    speaker: '7',
    role: 'assistant',
    hidden: false,
    text: `text of ${id}` as Data,
    date: null,
    index: 0,
    count: 1,
    bookmarks: [],
    extra: {},
    ...more,
});
const view = (more: Partial<Shown>): Shown => ({
    history: '1',
    at: 'f',
    more: false,
    blocks: [],
    end: [],
    notes: { blocks: [], end: { tokens: [] } },
    triggers: { blocks: [], end: null },
    present: [],
    speakers: { 7: { avatar: 'mira.png', name: 'Mira' as Data, picture: null } },
    macros: [],
    nameStyles: { styles: {}, things: {} } as unknown as Shown['nameStyles'],
    ...more,
});

// `before` and `now`: as the device and the server have the line; `all`: the messages both name.
function line() {
    const [store, setStore] = createStore<{
        all: Record<string, KeptMessage>;
        now?: MessagesView | undefined;
        before?: Shown | undefined;
        box?: BoxView | undefined;
    }>({ all: Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => [id, message(id)])) });
    const client = {
        keptView: () => ({ now: () => store.now, before: () => store.before }),
        view: (key: string) => () => (key === BOX_VIEW ? store.box : undefined),
    } as unknown as AppClient;
    const shown = createRoot(() => chatMessages(client, '1'));
    const set = (change: (draft: Parameters<Parameters<typeof setStore>[0]>[0]) => void) => {
        flush(() => {
            setStore((draft) => {
                change(draft);
            });
        });
    };
    return { shown, set, ids: () => shown.messages().map((each) => each.message) };
}

test('shows what the device had, then the newest from the server under it, then only what the server has', () => {
    const { shown, set, ids } = line();
    expect([shown.isLoaded(), ids()]).toEqual([false, []]);
    set((draft) => {
        const { a, b, c, d } = draft.all as Record<'a' | 'b' | 'c' | 'd', KeptMessage>;
        draft.before = view({
            at: 'd',
            blocks: [{ messages: [a, b] }],
            end: [c, d],
            notes: {
                blocks: [{ tokens: [1, 2] }],
                end: { tokens: [3, 4], links: { 1: [[0, 4, '9']] }, entries: { 9: { world: '8', picture: null } } },
            },
        });
    });
    expect([shown.isLoaded(), shown.isWhole(), shown.at(), ids()]).toEqual([true, true, 'd', ['a', 'b', 'c', 'd']]);
    const [first, , , fourth] = shown.messages();
    expect([shown.tokens(first!), shown.links(first!), shown.links(fourth!)]).toEqual([
        1,
        [],
        [{ from: 0, to: 4, entry: '9', world: '8', picture: null }],
    ]);

    set((draft) => {
        const { d, e } = draft.all as Record<'d' | 'e', KeptMessage>;
        draft.now = view({ at: 'e', more: true, end: [d, e], notes: { blocks: [], end: { tokens: [4, null] } } });
    });
    expect([shown.isWhole(), shown.at(), ids()]).toEqual([true, 'e', ['a', 'b', 'c', 'd', 'e']]);
    expect(shown.messages()[0]).toBe(first);
    expect(shown.tokens(shown.messages()[4]!)).toBeNull();

    set((draft) => {
        const { a, d, e } = draft.all as Record<'a' | 'd' | 'e', KeptMessage>;
        draft.now = view({ at: 'e', blocks: [{ messages: [a] }], end: [d, e] });
    });
    expect([shown.isWhole(), ids()]).toEqual([true, ['a', 'd', 'e']]);
    expect(shown.messages()[1]).toBe(fourth);
});

test('shows only the newest messages while those between them and what the device had are missing', () => {
    const { shown, set, ids } = line();
    set((draft) => {
        const { a, f } = draft.all as Record<'a' | 'f', KeptMessage>;
        draft.before = view({ at: 'a', end: [a] });
        draft.now = view({ more: true, end: [f] });
    });
    expect([shown.isWhole(), ids()]).toEqual([false, ['f']]);
});

test('a message is called what its speaker is called now, unless it says otherwise', () => {
    const { shown, set } = line();
    set((draft) => {
        draft.now = view({ end: [draft.all['a']!, message('x', { name: 'Someone' as Data })] });
    });
    expect(shown.messages().map(({ name }) => name)).toEqual(['Mira', 'Someone']);
    set((draft) => {
        draft.now!.speakers['7']!.name = 'Mirabel' as Data;
    });
    expect(shown.messages()[0]!.name).toBe('Mirabel');
});

test('words that set entries off say whether it was for the last reply, whatever the line ends with', () => {
    const { shown, set } = line();
    const isLatest = () => shown.triggers(shown.messages()[0]!).map((words) => [words.reply, words.isLatest]);
    set((draft) => {
        const { a, b, c } = draft.all as Record<'a' | 'b' | 'c', KeptMessage>;
        a.role = 'user';
        const words: Triggers['words'] = {
            0: [
                [0, 4, 0, [0]],
                [5, 7, 1, [1, 2]],
            ],
        };
        draft.now = view({ end: [a, b, c], triggers: { blocks: [], end: { replies: ['c', 'b'], words } } });
    });
    expect(shown.triggers(shown.messages()[0]!)[1]).toEqual({
        from: 5,
        to: 7,
        reply: 'b',
        entries: [1, 2],
        isLatest: false,
    });
    expect(isLatest()).toEqual([
        ['c', true],
        ['b', false],
    ]);
    set((draft) => void draft.now!.end.push(message('u', { role: 'user' }), message('h', { hidden: true })));
    expect(isLatest()[0]).toEqual(['c', true]);
    set((draft) => void draft.now!.end.push(message('new')));
    expect(isLatest()[0]).toEqual(['c', false]);
});

test('another chat of the tab shows nothing', () => {
    const { shown, set } = line();
    set((draft) => {
        draft.now = view({ history: '2', end: [draft.all['a']!] });
        draft.box = { history: '2', owner: { root: true }, text: 'typed', files: [], includes: null };
    });
    expect([shown.isLoaded(), shown.messages(), shown.unsent()]).toEqual([false, [], null]);
    set((draft) => {
        draft.box = { history: '1', owner: { root: true }, text: 'typed', files: [], includes: 'p/1' };
    });
    expect(shown.unsent()).toMatchObject({ history: '1', owner: { root: true }, text: 'typed', includes: 'p/1' });
});

test('what is said beside the messages wakes only those it is said of', () => {
    const { shown, set, ids } = line();
    set((draft) => {
        const { a, b, c, d } = draft.all as Record<'a' | 'b' | 'c' | 'd', KeptMessage>;
        const blocks = [{ messages: [a, b] }];
        draft.now = view({ blocks, end: [c, d], notes: { blocks: [{ tokens: [1, 2] }], end: { tokens: [3, null] } } });
    });
    const heard: string[] = [];
    const dispose = createRoot((end) => {
        for (const message of shown.messages())
            createEffect(
                () => `${message.message} ${shown.tokens(message)} ${shown.links(message).length}`,
                (told) => void heard.push(told),
            );
        return end;
    });
    flush();
    heard.length = 0;
    set((draft) => {
        draft.now!.notes.end.tokens[1] = 4;
    });
    expect(heard.splice(0)).toEqual(['d 4 0']);
    set((draft) => {
        draft.now!.end.push(draft.all['e']!);
        draft.now!.notes.end.tokens.push(5);
    });
    expect([ids(), heard.splice(0)]).toEqual([['a', 'b', 'c', 'd', 'e'], []]);
    dispose();
});
