import { expect, test } from 'vite-plus/test';
import { FOUND_VIEW, VIEW } from './protocol.ts';
import type { Entry, FoundView, ListView, Of, State } from './protocol.ts';
import { ENDS_PAGE, PAGE, PREVIEW, previewOf, recentHistoryFeature } from './server.ts';
import type { Asked, Ports } from './server.ts';
import type { ActionContext, ActionResult, User } from '@st/server-ui';
import type { Chat } from '@st/protocol';
import { data } from '@st/protocol/test-data';

const chat: Chat = {
    history: '7',
    name: null,
    people: [{ id: '1', name: data('Ivy') }],
    picture: { images: [{ url: '/thumbnail/ivy', still: null }], collage: false },
};
const state = (n: number): State => ({
    chat,
    message: { nodeId: `n${n}`, text: data(`m${n}`), name: data('Ivy'), role: 'assistant', date: n },
    bookmarks: [],
});
const at = (nodeId: string) => ({ history: '7', at: nodeId });

const listed = (n: number, others = 0): Entry => ({
    ...state(n),
    id: `g${n}`,
    current: n === 0,
    split: others === 0 ? null : { number: 3 },
    others,
});

/** `others`: of the second entry. */
function stand(total: number, others = 0) {
    const reads: { of: Of; before: string | null }[] = [];
    const asked: Asked[] = [];
    const pins = new Set<string>();
    const all = Array.from({ length: total }, (_, i) => listed(i, i === 1 ? others : 0));
    const ports: Ports = {
        entries: async (context, what, before, limit) => {
            const { of } = what;
            asked.push(what);
            reads.push({ of, before });
            if (of === 'line' && context.chat === null) return null;
            const from = before === null ? 0 : Number(before);
            const to = Math.min(all.length, from + limit);
            return { entries: all.slice(from, to), next: to < all.length ? String(to) : null };
        },
        ends: async (_context, entry, _character, before, limit) => {
            expect(entry).toBe('g1');
            const from = before === null ? 0 : Number(before);
            const to = Math.min(others + 1, from + limit);
            const states = Array.from({ length: to - from }, (_, i) => state(from + i === 0 ? 1 : 1000 + from + i));
            return { states, next: to <= others ? String(to) : null };
        },
        character: async (_user, id) => ({ id, name: data('Ivy') }),
        pinned: async () => [...pins].reverse().map((nodeId) => state(Number(nodeId.slice(1)))),
        pin: async (_context, place, pinned) => {
            if (place.at === null || place.at === 'gone') return 'There is no such message.';
            pins.delete(place.at);
            if (pinned) pins.add(place.at);
            return null;
        },
        recent: async () => [],
        find: async (_user, query, limit) => [{ id: '1', name: data(`${query} ${limit}`) }],
    };
    const { feature } = recentHistoryFeature(ports);
    const user: User = { handle: 'u', directories: { root: '/u' } };
    // `somewhere`: whether the chat tab acted on is anywhere; null: not acting on a chat tab.
    const context = (somewhere: boolean | null): ActionContext => ({
        user,
        session: 's',
        actsFor: somewhere === null ? 's' : 'c',
        device: null,
        chat: somewhere === true ? { tree: '7' } : null,
        upload: null,
    });
    const act = (type: string, payload: unknown, somewhere: boolean | null = true) =>
        feature.actions[type]!(context(somewhere), payload);
    const last = async (somewhere: boolean | null = true) =>
        feature.views[VIEW]!(context(somewhere)) as Promise<ListView>;
    const found = async () => feature.views[FOUND_VIEW]!(context(true)) as Promise<FoundView>;
    return { act, last, found, reads, asked, pins };
}

test('fetches entries a page at a time in order', async () => {
    const { act, last, reads } = stand(PAGE * 2 + 5);
    expect(await act('recentHistory.open', { of: 'all' })).toEqual({ changed: [VIEW], opensViews: [VIEW] });
    const first = await last();
    expect(first.entries.map((e) => e.message.nodeId)).toEqual(Array.from({ length: PAGE }, (_, i) => `n${i}`));
    expect([first.of, first.more]).toEqual(['all', true]);
    await act('recentHistory.more', {});
    await act('recentHistory.more', {});
    reads.length = 0;
    const whole = await last();
    expect(whole.entries).toHaveLength(PAGE * 2 + 5);
    expect(whole.more).toBe(false);
    expect(reads).toEqual([
        { of: 'all', before: null },
        { of: 'all', before: String(PAGE) },
        { of: 'all', before: String(PAGE * 2) },
    ]);
});

test('an expanded entry has its other ends, a page at a time', async () => {
    const { act, last } = stand(3, ENDS_PAGE + 3);
    await act('recentHistory.open', { of: 'line' });
    expect((await last()).ends).toEqual({});
    await act('recentHistory.expand', { id: 'g1', open: true });
    const open = (await last()).ends['g1']!;
    expect(open.states.map((each) => each.message.nodeId)).toEqual(
        Array.from({ length: ENDS_PAGE - 1 }, (_, i) => `n${1001 + i}`),
    );
    expect(open.more).toBe(true);
    await act('recentHistory.moreEnds', { id: 'g1' });
    const all = (await last()).ends['g1']!;
    expect([all.states.length, all.more]).toEqual([ENDS_PAGE + 3, false]);
    await act('recentHistory.expand', { id: 'g1', open: false });
    expect((await last()).ends).toEqual({});
});

test('shows what goes on from where the tab is until told otherwise, and everything if it is nowhere', async () => {
    const { act, last, reads } = stand(PAGE + 1);
    expect((await last(false)).of).toBe('all');
    expect((await last()).of).toBe('line');
    await act('recentHistory.open', { of: 'all' });
    reads.length = 0;
    expect((await last()).of).toBe('all');
    expect(reads).toEqual([{ of: 'all', before: null }]);
    await act('recentHistory.open', { of: 'line' }, false);
    expect(await last(false)).toMatchObject({ of: 'line', entries: [], more: false, chatOpen: false });

    const apart = stand(4);
    expect(await apart.last(null)).toMatchObject({ of: 'all', bound: false });
    expect(await apart.act('recentHistory.open', { of: 'line' }, null)).toHaveProperty('rejected');
});

const rejection = (result: ActionResult) => ('rejected' in result ? result.rejected : null);

test('lists pinned states first, leaving them out of the entries unless others are behind them', async () => {
    const { act, last, pins } = stand(4, 1);
    await act('recentHistory.open', { of: 'all' });
    expect(rejection(await act('recentHistory.pin', { ...at('gone'), pinned: true }))).toBe(
        'There is no such message.',
    );
    for (const id of ['n2', 'n1', 'n0'])
        expect(rejection(await act('recentHistory.pin', { ...at(id), pinned: true }))).toBeNull();
    const view = await last();
    expect(view.pinned.map((p) => p.message.nodeId)).toEqual(['n0', 'n1', 'n2']);
    expect(view.entries.map((e) => e.message.nodeId)).toEqual(['n1', 'n3']);

    await act('recentHistory.pin', { ...at('n0'), pinned: false });
    expect([...pins]).toEqual(['n2', 'n1']);
    expect((await last()).entries.map((e) => e.message.nodeId)).toEqual(['n0', 'n1', 'n3']);

    await act('recentHistory.open', { of: 'line' });
    const fromHere = await last();
    expect(fromHere.pinned).toEqual([]);
    expect(fromHere.entries).toHaveLength(4);
});

test('finds characters to start with until the picker closes', async () => {
    const { act, found } = stand(0);
    expect(await found()).toBeNull();
    expect(await act('recentHistory.find', { query: 'gr' })).toEqual({
        changed: [FOUND_VIEW],
        opensViews: [FOUND_VIEW],
    });
    expect(await found()).toEqual({ query: 'gr', characters: [{ id: '1', name: 'gr 20' }] });
    await act('recentHistory.find', { query: null });
    expect(await found()).toBeNull();
});

test('a row shows the start of a long message, cut at a word, and a short one whole', () => {
    expect(previewOf(data('short text'))).toBe('short text');
    const words = 'word '.repeat(PREVIEW);
    const cut = previewOf(data(words));
    expect(cut.endsWith('word…')).toBe(true);
    expect(cut.length).toBeLessThanOrEqual(PREVIEW + 1);
    expect(cut.length).toBeGreaterThan(PREVIEW - 'word '.length);
    const unbroken = 'x'.repeat(PREVIEW - 1) + '😀'.repeat(4);
    expect(previewOf(data(unbroken))).toBe(`${'x'.repeat(PREVIEW - 1)}…`);
});

test('a search and a character narrow the list, without pins, and stay when switching between here and everything', async () => {
    const { act, last, asked, pins } = stand(3);
    await act('recentHistory.open', { of: 'all' });
    pins.add('n1');
    await act('recentHistory.open', { search: ' ferry ', character: '1' });
    const view = await last();
    expect(asked.at(-1)).toEqual({ of: 'all', search: 'ferry', character: '1' });
    expect(view).toMatchObject({ search: ' ferry ', character: { id: '1', name: 'Ivy' }, pinned: [] });
    expect(view.entries).toHaveLength(3);
    await act('recentHistory.open', { of: 'line' });
    expect((await last()).character).toBeNull();
    expect(asked.at(-1)).toEqual({ of: 'line', search: 'ferry', character: null });
    await act('recentHistory.open', { of: 'all', search: '' });
    await last();
    expect(asked.at(-1)).toEqual({ of: 'all', search: '', character: '1' });
});
