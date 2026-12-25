import { expect, test } from 'vite-plus/test';
import { FOUND_VIEW, VIEW } from './protocol.ts';
import type { FoundView, ListView, Message, Of } from './protocol.ts';
import { PAGE, LEAVES_PAGE, PREVIEW, previewOf, recentHistoryFeature } from './server.ts';
import type { Listed, Ports } from './server.ts';
import type { ActionContext, ActionResult, User } from '@st/server-ui';
import type { Chat } from '@st/protocol';
import { data } from '@st/protocol/test-data';

const message = (n: number): Message => ({
    nodeId: `n${n}`,
    text: data(`m${n}`),
    name: data('Ivy'),
    role: 'assistant',
    date: n,
});

const chat: Chat = {
    history: '7',
    name: null,
    people: [{ id: '1', name: data('Ivy') }],
    picture: { images: [{ url: '/thumbnail/ivy', still: null }], collage: false },
};
const at = (nodeId: string) => ({ history: '7', at: nodeId });

const listed = (n: number, leaves = 0): Listed => ({
    id: leaves === 0 ? `at:${n}` : `group:${n}`,
    group: leaves === 0 ? null : `g${n}`,
    chat,
    message: message(n),
    label: null,
    split: leaves === 0 ? null : { number: 3 },
    leaves,
});

function stand(total: number, groupLeaves = 0) {
    const historyQueries: { of: Of; before: string | null }[] = [];
    const pins = new Set<string>();
    const done: string[] = [];
    const all = Array.from({ length: total }, (_, i) => listed(i, i === 1 ? groupLeaves : 0));
    const ports: Ports = {
        entries: async (context, of, before, limit) => {
            historyQueries.push({ of, before });
            if (of === 'chat' && context.chat === null) return null;
            const from = before === null ? 0 : Number(before);
            const to = Math.min(all.length, from + limit);
            return { entries: all.slice(from, to), next: to < all.length ? String(to) : null };
        },
        leaves: async (_context, group, before, limit) => {
            const from = before === null ? 0 : Number(before);
            const count = groupLeaves;
            const to = Math.min(count, from + limit);
            const leaves = Array.from({ length: to - from }, (_, i) =>
                from + i === 0 ? message(1) : message(1000 + from + i),
            );
            expect(group).toBe('g1');
            return { leaves, next: to < count ? String(to) : null };
        },
        pinned: async () =>
            [...pins].reverse().map((nodeId) => ({
                chat,
                message: message(Number(nodeId.slice(1))),
                label: null,
            })),
        pin: async (_context, place, pinned) => {
            if (place.at === 'gone') return 'There is no such message.';
            pins.delete(place.at);
            if (pinned) pins.add(place.at);
            return null;
        },
        rename: async (context, place, name) => {
            if (place.at === 'gone') return 'There is no such message.';
            done.push(`rename ${context.session} ${place.history} ${place.at} ${name}`);
            return null;
        },
        deleteLine: async (context, place) => {
            done.push(`delete ${context.session} ${place.history} ${place.at}`);
            return null;
        },
        find: async (_user, query, limit) => [{ id: '1', name: data(`${query} ${limit}`) }],
    };
    const { feature } = recentHistoryFeature(ports);
    const user: User = { handle: 'u', directories: { root: '/u' } };
    // `chat`: whether the chat tab acted on shows a chat; null: not acting on a chat tab.
    const context = (chat: boolean | null): ActionContext => ({
        user,
        session: 's',
        actsFor: chat === null ? 's' : 'c',
        device: null,
        chat: chat === true ? { tree: '7' } : null,
        upload: null,
    });
    const act = (type: string, payload: unknown, chat: boolean | null = true) =>
        feature.actions[type]!(context(chat), payload);
    const last = async (chat: boolean | null = true) => feature.views[VIEW]!(context(chat)) as Promise<ListView>;
    const found = async () => feature.views[FOUND_VIEW]!(context(true)) as Promise<FoundView>;
    return { act, last, found, historyQueries, pins, done };
}

test('fetches entries a page at a time in order', async () => {
    const { act, last, historyQueries } = stand(PAGE * 2 + 5);
    expect(await act('recentHistory.open', { of: 'all' })).toEqual({ changed: [VIEW], opensViews: [VIEW] });
    const first = await last();
    expect(first.entries.map((e) => e.message.nodeId)).toEqual(Array.from({ length: PAGE }, (_, i) => `n${i}`));
    expect([first.of, first.more]).toEqual(['all', true]);
    await act('recentHistory.more', {});
    await act('recentHistory.more', {});
    historyQueries.length = 0;
    const whole = await last();
    expect(whole.entries).toHaveLength(PAGE * 2 + 5);
    expect(whole.more).toBe(false);
    expect(historyQueries).toEqual([
        { of: 'all', before: null },
        { of: 'all', before: String(PAGE) },
        { of: 'all', before: String(PAGE * 2) },
    ]);
});

test("folds a group's other places and pages them when expanded", async () => {
    const { act, last } = stand(3, LEAVES_PAGE + 4);
    await act('recentHistory.open', { of: 'chat' });
    const folded = (await last()).entries[1]!;
    expect([folded.others, folded.split]).toEqual([LEAVES_PAGE + 3, { number: 3 }]);
    expect((await last()).leaves).toEqual({});
    expect((await last()).entries[0]!.split).toBeNull();
    await act('recentHistory.expand', { id: 'group:1', open: true });
    const open = (await last()).leaves['group:1']!;
    expect(open.messages.map((m) => m.nodeId)).toEqual(
        Array.from({ length: LEAVES_PAGE - 1 }, (_, i) => `n${1001 + i}`),
    );
    expect(open.more).toBe(true);
    await act('recentHistory.moreLeaves', { id: 'group:1' });
    const all = (await last()).leaves['group:1']!;
    expect([all.messages.length, all.more]).toEqual([LEAVES_PAGE + 3, false]);
    await act('recentHistory.expand', { id: 'group:1', open: false });
    expect((await last()).leaves).toEqual({});
    expect('rejected' in (await act('recentHistory.moreLeaves', { id: 'group:1' }))).toBe(true);
});

test('fetches nothing of this chat without an open chat', async () => {
    const { act, last } = stand(4);
    await act('recentHistory.open', { of: 'chat' }, false);
    expect(await last(false)).toEqual({
        of: 'chat',
        pinned: [],
        entries: [],
        leaves: {},
        more: false,
        bound: true,
        chatOpen: false,
    });
});

test('lists every chat in a tab acting on no chat tab, which has no chat to choose', async () => {
    const { act, last, historyQueries } = stand(4);
    expect((await last(null)).of).toBe('all');
    expect((await last(null)).bound).toBe(false);
    expect(await act('recentHistory.open', { of: 'chat' }, null)).toEqual({
        rejected: 'This tab acts on no chat.',
        changed: [VIEW],
    });
    historyQueries.length = 0;
    expect((await last(null)).of).toBe('all');
    expect(historyQueries).toEqual([{ of: 'all', before: null }]);
});

test("shows the chat's history until another is chosen, or every chat's without a chat", async () => {
    const { act, last, historyQueries } = stand(PAGE + 1);
    expect((await last(false)).of).toBe('all');
    const ofChat = await last();
    expect([ofChat.of, ofChat.entries.length, ofChat.more]).toEqual(['chat', PAGE, true]);
    await act('recentHistory.more', {});
    expect((await last()).entries).toHaveLength(PAGE + 1);
    await act('recentHistory.open', { of: 'chat' });
    expect((await last()).entries).toHaveLength(PAGE);
    await act('recentHistory.open', { of: 'all' });
    historyQueries.length = 0;
    expect((await last()).of).toBe('all');
    expect(historyQueries).toEqual([{ of: 'all', before: null }]);
});

const rejection = (result: ActionResult) => ('rejected' in result ? result.rejected : null);

test('lists pinned messages first, leaving them out of the entries, with all chats only', async () => {
    const { act, last, pins } = stand(4);
    await act('recentHistory.open', { of: 'all' });
    expect(rejection(await act('recentHistory.pin', { ...at('n2'), pinned: true }))).toBeNull();
    expect(rejection(await act('recentHistory.pin', { ...at('gone'), pinned: true }))).toBe(
        'There is no such message.',
    );
    await act('recentHistory.pin', { ...at('n0'), pinned: true });
    const view = await last();
    expect(view.pinned.map((p) => p.message.nodeId)).toEqual(['n0', 'n2']);
    expect(view.entries.map((e) => e.message.nodeId)).toEqual(['n1', 'n3']);
    expect([view.pinned[0]!.chat, view.entries[0]!.chat]).toEqual([chat, chat]);

    await act('recentHistory.pin', { ...at('n0'), pinned: false });
    expect([...pins]).toEqual(['n2']);
    expect((await last()).entries.map((e) => e.message.nodeId)).toEqual(['n0', 'n1', 'n3']);

    await act('recentHistory.open', { of: 'chat' });
    const ofChat = await last();
    expect(ofChat.pinned).toEqual([]);
    expect(ofChat.entries).toHaveLength(4);
});

test('renames and deletes the line ending at a message as the tab', async () => {
    const { act, done } = stand(2);
    expect(rejection(await act('recentHistory.rename', { ...at('n1'), name: 'Kept' }))).toBeNull();
    expect(rejection(await act('recentHistory.rename', { ...at('gone'), name: 'x' }))).toBe(
        'There is no such message.',
    );
    expect(rejection(await act('recentHistory.delete', at('n0')))).toBeNull();
    expect(done).toEqual(['rename s 7 n1 Kept', 'delete s 7 n0']);
});

test('finds characters for a new chat until the picker closes', async () => {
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
