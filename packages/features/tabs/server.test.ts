import { AsyncLocalStorage } from 'node:async_hooks';
import { data } from '@st/protocol/test-data';
import { expect, test } from 'vite-plus/test';
import { VIEW } from './protocol.ts';
import type { GridView, ListView, Tab } from './protocol.ts';
import { tabsFeature } from './server.ts';
import type { Ports, Stored } from './server.ts';
import { emptyWindow, findGroup } from './layout.ts';
import type { ContentTab, Group, LayoutTab } from './layout.ts';
import type { ActionContext, ActionResult, User } from '@st/server-ui';
import type { Chat } from '@st/protocol';

const user: User = { handle: 'u', directories: { root: '/u' } };

// Keys visited by the current reading: `window:<home>`, `windows` (the listing), `thing:<name>`. A change is the set
// of keys it wrote.
const readingNow = new AsyncLocalStorage<Set<string>>();
const read = (key: string) => readingNow.getStore()?.add(key);

// In-memory `Ports`: sessions and the histories they are in, tab statements, page subjects, deleted things, feature
// states, windows.
function stand() {
    let made = 0;
    const windows = new Map<string, Stored>();
    const histories = new Map<string, string>();
    const points = new Map<string, string | null>();
    const binned = new Set<string>();
    const statements = new Map<string, string>();
    const tabStates = new Map<string, string>();
    const editing = new Map<string, string>();
    const gone = new Set<string>();
    const windowReads: string[] = [];
    const named = new Set<string>();
    const deleted: string[] = [];
    const forked: string[] = [];
    let last: string | null = null;
    const ports: Ports = {
        readWindow: async (_user, home) => {
            read(`window:${home}`);
            windowReads.push(home);
            return structuredClone(windows.get(home) ?? null);
        },
        writeWindow: async (_user, home, window) => void windows.set(home, structuredClone(window)),
        windows: async () => {
            read('windows');
            return [...windows.keys()];
        },
        lastUsed: async () => last,
        used: async (_user, home) => void (last = home),
        newSession: () => `s${++made}`,
        forkSession: async (_user, from) => {
            const history = histories.get(from);
            if (history === undefined) return null;
            const session = `s${++made}`;
            forked.push(from);
            histories.set(session, history);
            return session;
        },
        copyTabStatements: async (_user, from, to) => {
            const stated = statements.get(from);
            if (stated !== undefined && !statements.has(to)) statements.set(to, stated);
        },
        copyTabState: async (_user, from, to) => {
            const kept = tabStates.get(from);
            if (kept !== undefined) tabStates.set(to, kept);
        },
        goTo: async (_user, session, history, at) => {
            if (at === 'gone') return 'There is no such message.';
            histories.set(session, history);
            points.set(session, at ?? null);
            return null;
        },
        isAt: async (_user, session, history, at) =>
            histories.get(session) === history && (at === undefined || points.get(session) === at),
        startChat: async (_user, session, { people }) => {
            if (people.some(({ character }) => character === '404')) return 'That character is gone.';
            histories.set(session, `9${people.map(({ character }) => character).join('')}`);
            return null;
        },
        deleteSession: async (_user, session) => {
            deleted.push(session);
            histories.delete(session);
        },
        named: async (_user, session) => named.has(session),
        historyOf: async (_user, session) => histories.get(session) ?? null,
        chatOf: async (_user, session) => {
            const history = histories.get(session);
            return history === undefined || binned.has(history) ? null : chatIn(history);
        },
        reading: () => {
            const keys = new Set<string>();
            return {
                run: (fn) => readingNow.run(keys, fn),
                end: () => {},
                visited: () => ({ meets: (changes) => (changes as string[]).some((key) => keys.has(key)) }),
            };
        },
    };
    const tabs = tabsFeature(ports, [
        {
            id: 'backgrounds',
            actsOnChat: true,
            subject: async (_user, session) => {
                const thing = editing.get(session);
                if (thing === undefined) return null;
                read(`thing:${thing}`);
                return gone.has(thing) ? 'gone' : { name: thing, key: thing };
            },
        },
        { id: 'help', actsOnChat: false },
        { id: 'characters', actsOnChat: false },
    ]);
    const context = (session: string): ActionContext => ({
        user,
        session,
        actsFor: session,
        device: null,
        chat: null,
        upload: null,
    });
    const act = (home: string, type: string, payload: unknown): Promise<ActionResult> =>
        tabs.feature.actions[type]!(context(home), payload);
    // `tabs`: content tabs only; `all`: layout tabs too.
    const list = async (home: string) => {
        const view = (await tabs.feature.views[VIEW]!(context(home))) as ListView;
        return { ...view, all: view.tabs, tabs: view.tabs.filter((tab) => tab.kind !== 'layout') };
    };
    // A new window whose stored form is replaced by `mainOf` one empty tab.
    const blank = async () => {
        const started = await tabs.startWindow(user, { home: null, from: null });
        windows.set(started.home, mainOf([{ id: `e-${started.home}`, kind: 'new' }], `e-${started.home}`, null));
        return started;
    };
    return {
        tabs,
        act,
        list,
        blank,
        windows,
        binned,
        statements,
        tabStates,
        editing,
        gone,
        windowReads,
        named,
        deleted,
        forked,
    };
}

const chatIn = (history: string): Chat => ({
    history,
    name: data(`name of ${history}`),
    people: [{ id: '1', name: data('Ivy') }],
    picture: { images: [{ url: `/thumbnail/${history}`, still: null }], collage: false },
});

const rejected = (result: ActionResult) => ('rejected' in result ? result.rejected : null);

// A window with one layout tab `l` whose one group `g` holds `tabs`, with `active` active.
const mainOf = (tabs: ContentTab[], active: string, lastChat: string | null): Stored => {
    const window = emptyWindow({ root: 'r', layout: 'l', group: 'g' }, 'Layout', null);
    const group = groupOf(window, 'g');
    group.tabs = tabs;
    group.active = active;
    window.lastChat = lastChat;
    return window;
};

const groupOf = (window: Stored, id: string) => findGroup(window, id)!.group as Group;

test("a new window holds one layout tab with one group with a chat tab, stating what the last used window's shown tab states", async () => {
    const { tabs, act, list, statements, forked } = stand();
    const first = await tabs.startWindow(user, { home: null, from: null });
    const view = await list(first.home);
    expect(view.all.map((tab) => tab.kind)).toEqual(['layout', 'chat']);
    const [layout, chat] = view.all as [Tab, Tab];
    expect(first.chat).toBe(chat.session);
    expect(chat.title).toBeNull();
    expect(view.root).toEqual({
        type: 'group',
        id: layout.group,
        tabs: [layout.id],
        active: layout.id,
        collapsed: false,
    });
    expect(layout.layout).toEqual({
        name: 'Layout',
        grid: {
            type: 'grid',
            rows: [1],
            cols: [1],
            cells: [
                {
                    row: 0,
                    col: 0,
                    rowSpan: 1,
                    colSpan: 1,
                    node: { type: 'group', id: chat.group, tabs: [chat.id], active: chat.id, collapsed: false },
                },
            ],
        },
    });
    expect(view.focus).toBe(chat.group);
    expect(view.active).toBe(chat.id);
    statements.set(first.home, 'home statements');
    statements.set(chat.session!, 'chat statements');

    await act(first.home, 'tabs.open', { history: '11', at: null });
    const opened = await list(first.home);
    expect(opened.tabs.map((tab) => tab.id)).toEqual([chat.id]);

    const second = await tabs.startWindow(user, { home: null, from: null });
    expect(statements.get(second.home)).toBe('chat statements');
    expect(statements.get(second.chat!)).toBe('chat statements');
    expect(forked).toEqual([]);
});

test('opens, adds, activates, moves and closes tabs, down to none', async () => {
    const { act, list, deleted, blank } = stand();
    const { home } = await blank();
    expect(rejected(await act(home, 'tabs.open', { history: '11' }))).toBeNull();
    const opened = await list(home);
    const chat = opened.tabs[0]!;
    expect(opened.tabs).toHaveLength(1);
    expect(opened.active).toBe(chat.id);
    expect(chat.title).toEqual(chatIn('11'));

    expect(rejected(await act(home, 'tabs.open', { history: '12', at: 'gone' }))).toBe('There is no such message.');
    expect((await list(home)).tabs).toHaveLength(1);

    expect(rejected(await act(home, 'tabs.new', {}))).toBeNull();
    const added = await list(home);
    const empty = added.tabs[1]!;
    expect(added.tabs.map((tab) => tab.kind)).toEqual(['chat', 'new']);
    expect(added.active).toBe(empty.id);
    expect(rejected(await act(home, 'tabs.activate', { id: chat.id }))).toBeNull();
    expect((await list(home)).active).toBe(chat.id);
    expect(rejected(await act(home, 'tabs.activate', { id: 'nope' }))).not.toBeNull();
    expect(rejected(await act(home, 'tabs.move', { id: chat.id, to: 5 }))).toBeNull();
    expect((await list(home)).tabs.map((tab) => tab.id)).toEqual([empty.id, chat.id]);
    expect(rejected(await act(home, 'tabs.move', { id: chat.id, to: 0 }))).toBeNull();
    expect((await list(home)).tabs.map((tab) => tab.id)).toEqual([chat.id, empty.id]);

    expect(rejected(await act(home, 'tabs.close', { id: chat.id }))).toBeNull();
    expect((await list(home)).active).toBe(empty.id);
    expect(deleted).toEqual([]);
    expect(rejected(await act(home, 'tabs.close', { id: empty.id }))).toBeNull();
    const closed = await list(home);
    expect(closed.tabs).toEqual([]);
    expect(closed.active).toBeNull();
    expect(closed.canReopen).toBe(true);
    expect(rejected(await act(home, 'tabs.reopen', {}))).toBeNull();
    expect((await list(home)).tabs).toMatchObject([{ id: chat.id, session: chat.session }]);
    expect(deleted).toEqual([]);
});

test('several chats are open at once, and a chat already open at the point is shown in its tab', async () => {
    const { act, list, blank } = stand();
    const { home } = await blank();
    const activeOf = async () => (await list(home)).active;
    await act(home, 'tabs.open', { history: '11', at: null });
    const one = await activeOf();
    await act(home, 'tabs.open', { history: '12', at: 'm' });
    const two = await activeOf();
    await act(home, 'tabs.open', { history: '11', at: 'n' });
    const three = await activeOf();
    const view = await list(home);
    expect(view.tabs.map((tab) => tab.id)).toEqual([one, two, three]);
    expect(new Set(view.tabs.map((tab) => tab.session)).size).toBe(3);

    await act(home, 'tabs.open', { history: '11', at: null });
    expect(await activeOf()).toBe(one);
    await act(home, 'tabs.open', { history: '12' });
    expect(await activeOf()).toBe(two);
    expect((await list(home)).tabs).toHaveLength(3);
    await act(home, 'tabs.open', { history: '12', new: true });
    expect((await list(home)).tabs).toHaveLength(4);
});

test('what is opened from an empty tab takes its place, pinned if it was', async () => {
    const { act, list, blank } = stand();
    const { home } = await blank();
    await act(home, 'tabs.open', { history: '11' });
    const chat = (await list(home)).tabs[0]!;
    await act(home, 'tabs.new', {});
    await act(home, 'tabs.new', {});
    const [, first, second] = (await list(home)).tabs;
    expect((await list(home)).active).toBe(second!.id);

    await act(home, 'tabs.pin', { id: second!.id, pinned: true });
    await act(home, 'tabs.openPage', { page: 'help', from: second!.id });
    const page = (await list(home)).tabs[2]!;
    expect(page).toMatchObject({ kind: 'page', page: 'help', pinned: true });
    expect((await list(home)).active).toBe(page.id);

    await act(home, 'tabs.activate', { id: first!.id });
    await act(home, 'tabs.open', { history: '12' });
    const after = await list(home);
    expect(after.tabs.map((tab) => tab.id)).toEqual([chat.id, after.active, page.id]);
    expect(after.tabs.map((tab) => tab.kind)).toEqual(['chat', 'chat', 'page']);

    // With `from: null`, the page tab is appended.
    await act(home, 'tabs.openPage', { page: 'backgrounds', from: null });
    expect((await list(home)).tabs.map((tab) => tab.page)).toEqual([null, null, 'help', 'backgrounds']);
});

test('closing a tab activates its right neighbor, else its left', async () => {
    const { act, list, windows, blank } = stand();
    const { home } = await blank();
    const tab = (id: string) => ({ id, kind: 'chat' as const, session: `x${id}` });
    windows.set(home, mainOf([tab('a'), tab('b'), tab('c')], 'b', null));
    await act(home, 'tabs.close', { id: 'b' });
    expect((await list(home)).active).toBe('c');
    await act(home, 'tabs.close', { id: 'c' });
    expect((await list(home)).active).toBe('a');
    await act(home, 'tabs.close', { id: 'a' });
    expect((await list(home)).active).toBeNull();
});

test("closing a chat tab deletes its session only when it isn't named", async () => {
    const { act, list, named, deleted, blank } = stand();
    const { home } = await blank();
    await act(home, 'tabs.open', { history: '11', at: null });
    const chat = (await list(home)).tabs[0]!;
    named.add(chat.session!);
    await act(home, 'tabs.close', { id: chat.id });
    expect((await list(home)).tabs).toHaveLength(0);
    expect(deleted).toEqual([]);
});

test("a new tab of a page with no opener of that page starts as the page's tab closed last was", async () => {
    const { tabs, act, list, statements, tabStates, deleted, blank } = stand();
    const { home } = await blank();
    await act(home, 'tabs.openPage', { page: 'help', from: null });
    const first = (await list(home)).active!;
    const firstSession = (await list(home)).tabs.find((tab) => tab.id === first)!.session!;
    statements.set(firstSession, 'first statements');
    tabStates.set(firstSession, 'first state');
    await act(home, 'tabs.close', { id: first });
    expect(deleted).toEqual([]);

    await act(home, 'tabs.openPage', { page: 'help', from: null });
    const second = (await list(home)).tabs.find((tab) => tab.page === 'help')!;
    expect(second.session).not.toBe(firstSession);
    expect(statements.get(second.session!)).toBe('first statements');
    expect(tabStates.get(second.session!)).toBe('first state');

    // Another page's tab doesn't; the page's next closed tab replaces the kept session.
    await act(home, 'tabs.openPage', { page: 'characters', from: null });
    const characters = (await list(home)).tabs.find((tab) => tab.page === 'characters')!.session!;
    expect(statements.has(characters)).toBe(false);
    expect(tabStates.has(characters)).toBe(false);
    statements.set(second.session!, 'second statements');
    tabStates.set(second.session!, 'second state');
    await act(home, 'tabs.close', { id: second.id });
    expect(statements.get(firstSession)).toBe('first statements');

    // A duplicated window keeps a copy of its own.
    const copy = await tabs.startWindow(user, { home: null, from: home });
    await act(copy.home, 'tabs.openPage', { page: 'help', from: null, new: true });
    const copied = (await list(copy.home)).tabs.find((tab) => tab.page === 'help')!;
    expect(statements.get(copied.session!)).toBe('second statements');
    expect(tabStates.get(copied.session!)).toBe('second state');
    await act(home, 'tabs.openPage', { page: 'help', from: null });
    await act(home, 'tabs.close', { id: (await list(home)).active! });
    expect(deleted).toEqual([]);
});

test('a reload restores the tabs and the active tab', async () => {
    const { tabs, act, list, blank } = stand();
    const { home } = await blank();
    await act(home, 'tabs.open', { history: '11', at: null });
    await act(home, 'tabs.new', {});
    const before = await list(home);
    const again = await tabs.startWindow(user, { home, from: null });
    expect(again).toEqual({ home, chat: before.tabs[0]!.session });
    expect(await list(home)).toEqual(before);
});

test('a new tab goes to the end, whichever tab is active', async () => {
    const { act, list, blank } = stand();
    const { home } = await blank();
    await act(home, 'tabs.open', { history: '11' });
    await act(home, 'tabs.new', {});
    const [first, second] = (await list(home)).tabs;
    await act(home, 'tabs.activate', { id: first!.id });
    await act(home, 'tabs.new', {});
    const after = await list(home);
    expect(after.tabs.map((tab) => tab.id)).toEqual([first!.id, second!.id, after.active!]);
});

test('a window that is not kept starts as a new window does', async () => {
    const { tabs, list } = stand();
    const started = await tabs.startWindow(user, { home: 'old', from: null });
    const view = await list('old');
    expect(view.all.map((tab) => tab.kind)).toEqual(['layout', 'chat']);
    expect(started).toEqual({ home: 'old', chat: view.tabs[0]!.session });
});

test('a duplicated window forks every session in its list', async () => {
    const { tabs, act, list, forked, blank } = stand();
    const { home } = await blank();
    await act(home, 'tabs.open', { history: '11', at: null });
    await act(home, 'tabs.new', {});
    const original = await list(home);
    const copy = await tabs.startWindow(user, { home: null, from: home });
    expect(copy.home).not.toBe(home);
    const view = await list(copy.home);
    expect(view.tabs.map((tab) => tab.id)).toEqual(original.tabs.map((tab) => tab.id));
    expect(view.tabs[0]!.session).not.toBe(original.tabs[0]!.session);
    expect(forked).toEqual([original.tabs[0]!.session]);
    expect(view.active).toBe(original.tabs[1]!.id);
    expect(await list(home)).toEqual(original);
});

test('deleting histories closes every chat tab in them in every window', async () => {
    const { tabs, act, list, deleted, binned, blank } = stand();
    const one = await blank();
    await act(one.home, 'tabs.open', { history: '11', at: null });
    const two = await blank();
    await act(two.home, 'tabs.open', { history: '11', at: null });
    const three = await blank();
    await act(three.home, 'tabs.open', { history: '12', at: null });
    const changed: string[] = [];
    tabs.watch(user, two.home, () => changed.push(two.home));
    deleted.length = 0;

    binned.add('11');
    expect((await list(one.home)).tabs.at(-1)!.title).toBeNull();
    await tabs.historiesDeleted(user, ['11', '99']);
    expect((await list(one.home)).tabs).toEqual([]);
    expect((await list(one.home)).active).toBeNull();
    expect((await list(two.home)).tabs).toEqual([]);
    expect((await list(three.home)).tabs.map((tab) => tab.title?.name)).toEqual(['name of 12']);
    expect(deleted).toHaveLength(2);
    expect(changed).toEqual([two.home]);
});

test('names the sessions a window shows for its stream, its own first', async () => {
    const { tabs, act, list, blank } = stand();
    const { home } = await blank();
    expect(await tabs.sessionsOf(user, home)).toEqual({ all: [{ session: home, actsFor: null }], chat: null });
    await act(home, 'tabs.open', { history: '11' });
    const chat = (await list(home)).tabs[0]!;
    await act(home, 'tabs.openPage', { page: 'backgrounds', from: chat.id });
    await act(home, 'tabs.new', {});
    const page = (await list(home)).tabs[1]!.session;
    expect(await tabs.sessionsOf(user, home)).toEqual({
        all: [
            { session: home, actsFor: null },
            { session: chat.session, actsFor: null },
            { session: page, actsFor: chat.session },
        ],
        chat: chat.session,
    });
});

test('a page opened again shows the tab it has, and its title names no chat', async () => {
    const { act, list, statements, blank } = stand();
    const { home } = await blank();
    await act(home, 'tabs.open', { history: '11' });
    const chat = (await list(home)).tabs[0]!;
    statements.set(chat.session!, 'chat statements');

    const opened = await act(home, 'tabs.openPage', { page: 'backgrounds', from: chat.id });
    const page = (await list(home)).tabs[1]!;
    expect(opened).toMatchObject({ outcome: { session: page.session } });
    expect(page).toMatchObject({ kind: 'page', page: 'backgrounds', actsOn: chat.id, target: null, title: null });
    expect((await list(home)).active).toBe(page.id);
    // A page tab gets no statements of its own unless opened from a tab of the same page.
    expect(statements.has(page.session!)).toBe(false);

    for (const from of [page.id, chat.id, null]) {
        expect(await act(home, 'tabs.openPage', { page: 'backgrounds', from })).toMatchObject({
            outcome: { session: page.session },
        });
    }
    // From an empty tab, it fills that tab instead.
    await act(home, 'tabs.new', {});
    const empty = (await list(home)).active!;
    await act(home, 'tabs.openPage', { page: 'backgrounds', from: empty });
    const filled = (await list(home)).tabs[2]!;
    expect(filled).toMatchObject({ page: 'backgrounds', id: (await list(home)).active });
    expect(filled.session).not.toBe(page.session);
    expect((await list(home)).tabs).toHaveLength(3);

    // A page without `actsOnChat` has `actsOn: null`.
    await act(home, 'tabs.openPage', { page: 'help', from: chat.id });
    expect((await list(home)).tabs.find((tab) => tab.page === 'help')).toMatchObject({ actsOn: null });

    expect(rejected(await act(home, 'tabs.openPage', { page: 'nope', from: null }))).not.toBeNull();
    expect(rejected(await act(home, 'tabs.openPage', { page: 'help', from: 'nope' }))).not.toBeNull();
});

test('a page acts on the chat tab the user was in last, unless it targets another', async () => {
    const { tabs, act, list, windows, blank } = stand();
    const { home } = await blank();
    windows.set(
        home,
        mainOf(
            [
                { id: 'a', kind: 'chat', session: 'sa' },
                { id: 'b', kind: 'chat', session: 'sb' },
                { id: 'p', kind: 'page', session: 'sp', page: 'backgrounds', target: null },
                { id: 'h', kind: 'page', session: 'sh', page: 'help', target: null },
            ],
            'a',
            'a',
        ),
    );
    const actsFor = async () => (await tabs.sessionsOf(user, home)).all.find((each) => each.session === 'sp')?.actsFor;
    expect(await actsFor()).toBe('sa');
    await act(home, 'tabs.activate', { id: 'b' });
    await act(home, 'tabs.activate', { id: 'p' });
    expect(await actsFor()).toBe('sb');
    expect(await list(home)).toMatchObject({ lastChat: 'b' });

    await act(home, 'tabs.target', { id: 'p', target: 'a' });
    await act(home, 'tabs.activate', { id: 'b' });
    expect(await actsFor()).toBe('sa');
    expect((await list(home)).tabs.find((tab) => tab.id === 'p')).toMatchObject({ actsOn: 'a', target: 'a' });

    // Closing the target resets `target`, so it falls back to the last chat tab.
    await act(home, 'tabs.close', { id: 'a' });
    expect((await list(home)).tabs.find((tab) => tab.id === 'p')).toMatchObject({ actsOn: 'b', target: null });
    await act(home, 'tabs.target', { id: 'p', target: 'b' });
    await act(home, 'tabs.target', { id: 'p', target: null });
    expect((await list(home)).tabs.find((tab) => tab.id === 'p')).toMatchObject({ actsOn: 'b', target: null });

    expect(rejected(await act(home, 'tabs.target', { id: 'h', target: 'b' }))).not.toBeNull();
    expect(rejected(await act(home, 'tabs.target', { id: 'b', target: 'b' }))).not.toBeNull();
    expect(rejected(await act(home, 'tabs.target', { id: 'p', target: 'h' }))).not.toBeNull();
});

test("closing a chat tab leaves the pages, which act on no chat once there's none", async () => {
    const { tabs, act, list, deleted, blank } = stand();
    const { home } = await blank();
    await act(home, 'tabs.open', { history: '11' });
    const chat = (await list(home)).tabs[0]!;
    await act(home, 'tabs.openPage', { page: 'backgrounds', from: chat.id });
    const page = (await list(home)).tabs[1]!;

    await act(home, 'tabs.close', { id: chat.id });
    const after = await list(home);
    expect(after.tabs.map((tab) => tab.id)).toEqual([page.id]);
    expect(after.tabs[0]).toMatchObject({ actsOn: null });
    expect(after.lastChat).toBeNull();
    expect(deleted).toEqual([]);
    expect((await tabs.sessionsOf(user, home)).all[1]).toEqual({ session: page.session, actsFor: null });
});

test('a duplicated window keeps its page tabs with sessions of their own', async () => {
    const { tabs, act, list, blank } = stand();
    const { home } = await blank();
    await act(home, 'tabs.open', { history: '11' });
    const chat = (await list(home)).tabs[0]!;
    await act(home, 'tabs.openPage', { page: 'backgrounds', from: chat.id });
    const page = (await list(home)).tabs[1]!;
    await act(home, 'tabs.target', { id: page.id, target: chat.id });
    const copy = await tabs.startWindow(user, { home: null, from: home });
    const [copiedChat, copiedPage] = (await list(copy.home)).tabs;
    expect(copiedPage).toMatchObject({ id: page.id, target: chat.id, actsOn: chat.id });
    expect(copiedPage!.session).not.toBe(page.session);
    expect((await tabs.sessionsOf(user, copy.home)).all[2]).toEqual({
        session: copiedPage!.session,
        actsFor: copiedChat!.session,
    });
});

test("a duplicated window's tabs keep the features' states their originals have", async () => {
    const { tabs, act, list, tabStates, blank } = stand();
    const { home } = await blank();
    await act(home, 'tabs.open', { history: '11' });
    await act(home, 'tabs.openPage', { page: 'help', from: null });
    const [chat, page] = (await list(home)).tabs;
    tabStates.set(home, 'home state');
    tabStates.set(chat!.session!, 'chat state');
    tabStates.set(page!.session!, 'page state');
    const copy = await tabs.startWindow(user, { home: null, from: home });
    const [copiedChat, copiedPage] = (await list(copy.home)).tabs;
    expect(tabStates.get(copy.home)).toBe('home state');
    expect(tabStates.get(copiedChat!.session!)).toBe('chat state');
    expect(tabStates.get(copiedPage!.session!)).toBe('page state');
});

test("a page's tab names what its feature says the page edits in the tab's session", async () => {
    const { act, list, editing, blank } = stand();
    const { home } = await blank();
    await act(home, 'tabs.open', { history: '11' });
    const chat = (await list(home)).tabs[0]!;
    await act(home, 'tabs.openPage', { page: 'backgrounds', from: chat.id });
    await act(home, 'tabs.openPage', { page: 'help', from: chat.id });
    const page = (await list(home)).tabs.find((tab) => tab.page === 'backgrounds')!;
    expect(page.subject).toBeNull();
    editing.set(page.session!, 'Dusk');
    const shown = await list(home);
    expect(shown.tabs.find((tab) => tab.id === page.id)).toMatchObject({ subject: 'Dusk', title: null });
    expect(shown.tabs.filter((tab) => tab.subject !== null).map((tab) => tab.id)).toEqual([page.id]);
    editing.set(page.session!, '');
    expect((await list(home)).tabs.find((tab) => tab.id === page.id)?.subject).toBeNull();
});

test('a page whose subject is deleted closes in every window, shown or not, with its session', async () => {
    const { tabs, act, list, editing, gone, windowReads, deleted, blank } = stand();
    const one = await blank();
    await act(one.home, 'tabs.open', { history: '11' });
    const chat = (await list(one.home)).tabs[0]!;
    await act(one.home, 'tabs.openPage', { page: 'backgrounds', from: chat.id });
    await act(one.home, 'tabs.openPage', { page: 'help', from: chat.id });
    const two = await tabs.startWindow(user, { home: null, from: one.home });
    const page = (await list(one.home)).tabs.find((tab) => tab.page === 'backgrounds')!;
    const copied = (await list(two.home)).tabs.find((tab) => tab.page === 'backgrounds')!;
    await act(two.home, 'tabs.activate', { id: chat.id });
    editing.set(page.session!, 'Dusk');
    editing.set(copied.session!, 'Dusk');
    const three = await blank();
    await act(three.home, 'tabs.openPage', { page: 'backgrounds', from: null });
    const other = (await list(three.home)).tabs.find((tab) => tab.page === 'backgrounds')!;
    editing.set(other.session!, 'Dawn');

    const sorted = (items: (string | null)[]) => items.toSorted((a, b) => String(a).localeCompare(String(b)));
    windowReads.length = 0;
    await tabs.storeChanged(user, ['anything']);
    expect(sorted(windowReads)).toEqual(sorted([one.home, two.home, three.home]));
    windowReads.length = 0;
    await tabs.storeChanged(user, ['thing:Noon']);
    expect(windowReads).toEqual([]);

    gone.add('Dusk');
    deleted.length = 0;
    await tabs.storeChanged(user, ['thing:Dusk']);
    expect((await list(one.home)).tabs.map((tab) => tab.page)).toEqual([null, 'help']);
    expect((await list(two.home)).tabs.map((tab) => tab.page)).toEqual([null, 'help']);
    expect((await list(two.home)).active).toBe(chat.id);
    expect((await list(three.home)).tabs.map((tab) => tab.page)).toEqual([null, 'backgrounds']);
    expect(sorted(deleted)).toEqual(sorted([page.session, copied.session]));
});

test('a page whose subject is deleted closes too in a window made after the last check', async () => {
    const { tabs, act, list, editing, gone, blank } = stand();
    await blank();
    await tabs.storeChanged(user, ['anything']);
    const later = await blank();
    await act(later.home, 'tabs.openPage', { page: 'backgrounds', from: null });
    editing.set((await list(later.home)).tabs[1]!.session!, 'Dusk');
    gone.add('Dusk');
    await tabs.storeChanged(user, ['windows', 'thing:Dusk']);
    expect((await list(later.home)).tabs.map((tab) => tab.kind)).toEqual(['new']);
});

test("a user's closed account leaves nothing its checks read", async () => {
    const { tabs, windowReads, blank } = stand();
    const { home } = await blank();
    await tabs.storeChanged(user, ['anything']);
    windowReads.length = 0;
    await tabs.storeChanged(user, ['thing:Noon']);
    expect(windowReads).toEqual([]);
    tabs.closeUser(user);
    await tabs.storeChanged(user, ['thing:Noon']);
    expect(windowReads).toEqual([home]);
});

test('closing several tabs leaves the pinned ones, which close one by one', async () => {
    const { act, list, windows, blank } = stand();
    const { home } = await blank();
    const tab = (id: string) => ({ id, kind: 'chat' as const, session: `x${id}` });
    windows.set(home, mainOf([tab('a'), tab('b'), tab('c'), tab('d')], 'd', null));
    const ids = async () => (await list(home)).tabs.map((each) => each.id);
    expect(rejected(await act(home, 'tabs.pin', { id: 'a', pinned: true }))).toBeNull();
    expect(rejected(await act(home, 'tabs.pin', { id: 'c', pinned: true }))).toBeNull();
    expect(rejected(await act(home, 'tabs.pin', { id: 'nope', pinned: true }))).not.toBeNull();
    expect((await list(home)).tabs.filter((each) => each.pinned).map((each) => each.id)).toEqual(['a', 'c']);
    expect(await ids()).toEqual(['a', 'b', 'c', 'd']);

    await act(home, 'tabs.closeMany', { which: 'right', of: 'b' });
    expect(await ids()).toEqual(['a', 'b', 'c']);
    expect((await list(home)).active).toBe('b');
    await act(home, 'tabs.closeMany', { which: 'others', of: 'c' });
    expect(await ids()).toEqual(['a', 'c']);
    expect((await list(home)).active).toBe('c');
    await act(home, 'tabs.closeMany', { which: 'all' });
    expect(await ids()).toEqual(['a', 'c']);
    expect(rejected(await act(home, 'tabs.closeMany', { which: 'others', of: 'nope' }))).not.toBeNull();

    await act(home, 'tabs.pin', { id: 'c', pinned: false });
    await act(home, 'tabs.closeMany', { which: 'all' });
    expect(await ids()).toEqual(['a']);
    expect(rejected(await act(home, 'tabs.close', { id: 'a' }))).toBeNull();
    expect(await ids()).toEqual([]);
});

test('a page opened as new gets a tab of its own beside the one showing it, a copy of it', async () => {
    const { act, list, statements, blank } = stand();
    const { home } = await blank();
    await act(home, 'tabs.openPage', { page: 'help', from: (await list(home)).tabs[0]!.id });
    const first = (await list(home)).tabs[0]!;
    statements.set(first.session!, 'first statements');
    const opened = await act(home, 'tabs.openPage', { page: 'help', from: first.id, new: true });
    const view = await list(home);
    expect(view.tabs.map((tab) => tab.page)).toEqual(['help', 'help']);
    expect(view.tabs[1]!.session).not.toBe(first.session);
    expect(opened).toMatchObject({ outcome: { session: view.tabs[1]!.session } });
    expect(view.active).toBe(view.tabs[1]!.id);
    expect(statements.get(view.tabs[1]!.session!)).toBe('first statements');
});

test('a page reopened shows the tab of it the user was in last', async () => {
    const { act, list, blank } = stand();
    const { home } = await blank();
    await act(home, 'tabs.openPage', { page: 'help', from: null });
    const first = (await list(home)).active!;
    await act(home, 'tabs.openPage', { page: 'help', from: first, new: true });
    const second = (await list(home)).active!;
    await act(home, 'tabs.activate', { id: first });
    await act(home, 'tabs.openPage', { page: 'backgrounds', from: null });
    await act(home, 'tabs.openPage', { page: 'help', from: null });
    expect((await list(home)).active).toBe(first);
    await act(home, 'tabs.activate', { id: second });
    await act(home, 'tabs.activate', { id: first });
    await act(home, 'tabs.activate', { id: second });
    await act(home, 'tabs.openPage', { page: 'backgrounds', from: null });
    await act(home, 'tabs.openPage', { page: 'help', from: null });
    expect((await list(home)).active).toBe(second);
});

test('a plain open of a page shows it in the preview tab, which keeps its session for the same page', async () => {
    const { tabs, act, list, deleted, blank } = stand();
    const { home } = await blank();
    await act(home, 'tabs.openPage', { page: 'help', from: null });
    const help = (await list(home)).tabs[1]!;
    expect(help.preview).toBe(false);

    await act(home, 'tabs.openPage', { page: 'backgrounds', from: help.id, preview: true });
    let view = await list(home);
    const preview = view.tabs[2]!;
    expect(preview).toMatchObject({ page: 'backgrounds', preview: true });
    expect(view.active).toBe(preview.id);

    // A plain open of another page replaces the preview tab in place; of the same page, activates it.
    await act(home, 'tabs.activate', { id: help.id });
    await act(home, 'tabs.openPage', { page: 'characters', from: help.id, preview: true });
    view = await list(home);
    expect(view.tabs.map((tab) => [tab.page, tab.preview])).toEqual([
        [null, false],
        ['help', false],
        ['characters', true],
    ]);
    // Kept as the session of backgrounds' tab closed last.
    expect(deleted).toEqual([]);
    const replaced = view.tabs[2]!;
    expect(await act(home, 'tabs.openPage', { page: 'characters', from: null, preview: true })).toMatchObject({
        outcome: { session: replaced.session },
    });

    // `tabs.keep` makes it permanent, so the next plain open gets a new tab.
    expect(rejected(await act(home, 'tabs.keep', { id: replaced.id }))).toBeNull();
    expect(rejected(await act(home, 'tabs.keep', { id: 'nope' }))).not.toBeNull();
    await act(home, 'tabs.openPage', { page: 'backgrounds', from: replaced.id, preview: true });
    view = await list(home);
    expect(view.tabs.map((tab) => [tab.page, tab.preview])).toEqual([
        [null, false],
        ['help', false],
        ['characters', false],
        ['backgrounds', true],
    ]);

    // Preview survives a reload; `new: true` opens a permanent tab.
    await tabs.startWindow(user, { home, from: null });
    expect((await list(home)).tabs[3]!.preview).toBe(true);
    await act(home, 'tabs.openPage', { page: 'help', from: null, new: true, preview: true });
    view = await list(home);
    expect(view.tabs.filter((tab) => tab.preview).map((tab) => tab.page)).toEqual(['backgrounds']);
    expect(view.tabs.filter((tab) => tab.page === 'help')).toHaveLength(2);
});

test('a page opens on the tab already showing its subject, else in the preview tab', async () => {
    const { act, list, editing, blank } = stand();
    const { home } = await blank();
    await act(home, 'tabs.openPage', { page: 'backgrounds', from: null, preview: true });
    const dusk = (await list(home)).tabs[1]!;
    editing.set(dusk.session!, 'Dusk');
    await act(home, 'tabs.keep', { id: dusk.id });
    await act(home, 'tabs.openPage', { page: 'help', from: null });

    // With `from: null` and a subject: a preview tab whose session shows the subject.
    await act(home, 'tabs.openPage', { page: 'backgrounds', from: null, subject: 'Dawn', preview: true });
    let view = await list(home);
    const dawn = view.tabs.find((tab) => tab.id === view.active)!;
    expect(dawn).toMatchObject({ page: 'backgrounds', preview: true });
    expect(dawn.id).not.toBe(dusk.id);
    editing.set(dawn.session!, 'Dawn');

    expect(await act(home, 'tabs.openPage', { page: 'backgrounds', from: null, subject: 'Dusk' })).toMatchObject({
        outcome: { session: dusk.session },
    });
    expect((await list(home)).active).toBe(dusk.id);
    await act(home, 'tabs.openPage', { page: 'backgrounds', from: null, subject: 'Dawn', preview: true });
    expect((await list(home)).active).toBe(dawn.id);

    // Another subject reuses the preview tab and its session; without `preview`, it gets a new tab.
    await act(home, 'tabs.openPage', { page: 'backgrounds', from: null, subject: 'Noon', preview: true });
    view = await list(home);
    expect(view.active).toBe(dawn.id);
    await act(home, 'tabs.openPage', { page: 'backgrounds', from: null, subject: 'Noon' });
    view = await list(home);
    expect(view.tabs.filter((tab) => tab.page === 'backgrounds')).toHaveLength(3);
    expect(view.tabs.find((tab) => tab.id === view.active)!.preview).toBe(false);
});

test('a plain open from an empty tab turns it into what opens, and the preview tab it had closes', async () => {
    const { act, list, blank } = stand();
    const { home } = await blank();
    const empty = (await list(home)).tabs[0]!;
    await act(home, 'tabs.openPage', { page: 'help', from: empty.id, preview: true });
    expect((await list(home)).tabs.map((tab) => [tab.page, tab.preview])).toEqual([['help', true]]);
    await act(home, 'tabs.new', {});
    const second = (await list(home)).active!;
    await act(home, 'tabs.openPage', { page: 'backgrounds', from: second, preview: true });
    const view = await list(home);
    expect(view.tabs.map((tab) => [tab.id, tab.page, tab.preview])).toEqual([[view.active, 'backgrounds', true]]);
});

test("a chat opened from an empty tab in another group than the focused one takes that tab's place", async () => {
    const { act, list, windows, blank } = stand();
    const { home } = await blank();
    const page: ContentTab = { id: 'a', kind: 'page', session: 's-a', page: 'help', target: null };
    windows.set(home, mainOf([page, { id: 'e', kind: 'new' }], 'a', null));
    await act(home, 'tabs.split', { id: 'e', group: 'g', side: 'right' });
    await act(home, 'tabs.activate', { id: 'a' });
    const right = (await list(home)).tabs.find((tab) => tab.id === 'e')!.group;
    expect((await list(home)).focus).toBe('g');

    expect(rejected(await act(home, 'tabs.open', { history: '11', from: 'nope' }))).not.toBeNull();
    await act(home, 'tabs.open', { history: '11', from: 'e' });
    const view = await list(home);
    const chat = view.tabs.find((tab) => tab.kind === 'chat')!;
    expect(chat.group).toBe(right);
    expect(view.tabs.some((tab) => tab.id === 'e')).toBe(false);
    expect(view.active).toBe(chat.id);
});

test("a plain open of a chat goes in the group's preview tab", async () => {
    const { act, list, deleted, blank } = stand();
    const { home } = await blank();
    await act(home, 'tabs.openPage', { page: 'help', from: null });
    await act(home, 'tabs.openPage', { page: 'backgrounds', from: null, preview: true });
    const page = (await list(home)).tabs[2]!;

    // A rejected open replaces nothing.
    const refused = await act(home, 'tabs.open', {
        history: '11',
        at: 'gone',
        preview: true,
    });
    expect(rejected(refused)).not.toBeNull();
    expect((await list(home)).tabs[2]!.id).toBe(page.id);
    expect(deleted).toEqual([]);

    await act(home, 'tabs.open', { history: '11', preview: true });
    let view = await list(home);
    const chat = view.tabs[2]!;
    expect(chat).toMatchObject({ kind: 'chat', preview: true });
    expect(view.tabs.map((tab) => tab.page)).toEqual([null, 'help', null]);
    // Kept as the session of backgrounds' tab closed last.
    expect(deleted).toEqual([]);

    // Another chat reuses the chat tab and session, keeping back/forward history.
    await act(home, 'tabs.open', { history: '12', preview: true });
    view = await list(home);
    expect(view.tabs[2]).toMatchObject({ id: chat.id, session: chat.session, preview: true });

    // `preview: false` makes the chat's tab permanent, and the next plain open goes beside it.
    await act(home, 'tabs.open', { history: '12', preview: false });
    expect((await list(home)).tabs[2]!.preview).toBe(false);
    await act(home, 'tabs.open', { history: '11', preview: true });
    view = await list(home);
    expect(view.tabs.map((tab) => [tab.kind, tab.preview])).toEqual([
        ['new', false],
        ['page', false],
        ['chat', false],
        ['chat', true],
    ]);

    // A plain page open takes the preview tab's place.
    const previewed = view.tabs[3]!;
    await act(home, 'tabs.openPage', { page: 'backgrounds', from: previewed.id, preview: true });
    view = await list(home);
    expect(view.tabs.map((tab) => tab.kind)).toEqual(['new', 'page', 'chat', 'page']);
    expect(deleted).toEqual([previewed.session]);
});

// Tracks and cells of a grid view, groups by their tab ids.
type Shape = { rows: number[]; cols: number[]; cells: [number, number, number, number, string[] | Shape][] };
const shapeOf = (grid: GridView): Shape => ({
    rows: grid.rows,
    cols: grid.cols,
    cells: grid.cells.map(({ row, col, rowSpan, colSpan, node }) => [
        row,
        col,
        rowSpan,
        colSpan,
        node.type === 'group' ? node.tabs : shapeOf(node),
    ]),
});
const shownGrid = (view: Awaited<ReturnType<ReturnType<typeof stand>['list']>>) =>
    shapeOf(view.all.find((tab) => tab.id === view.root.active)!.layout!.grid);

test('a split halves a one-track cell, the other cells over that track spanning both halves', async () => {
    const { act, list, windows, blank } = stand();
    const { home } = await blank();
    const page = (id: string): ContentTab => ({ id, kind: 'page', session: `s-${id}`, page: 'help', target: null });
    windows.set(home, mainOf([page('a'), page('b'), page('c'), page('d')], 'a', null));
    expect(rejected(await act(home, 'tabs.split', { id: 'b', group: 'nope', side: 'right' }))).not.toBeNull();
    expect(rejected(await act(home, 'tabs.split', { id: 'l', group: 'g', side: 'right' }))).not.toBeNull();

    await act(home, 'tabs.split', { id: 'b', group: 'g', side: 'right' });
    let view = await list(home);
    expect(shownGrid(view)).toEqual({
        rows: [1],
        cols: [0.5, 0.5],
        cells: [
            [0, 0, 1, 1, ['a', 'c', 'd']],
            [0, 1, 1, 1, ['b']],
        ],
    });
    const right = view.tabs.find((tab) => tab.id === 'b')!.group;
    expect(view.focus).toBe(right);
    expect(view.active).toBe('b');
    expect(rejected(await act(home, 'tabs.split', { id: 'b', group: right, side: 'down' }))).not.toBeNull();

    await act(home, 'tabs.split', { id: 'c', group: 'g', side: 'down' });
    view = await list(home);
    expect(shownGrid(view)).toEqual({
        rows: [0.5, 0.5],
        cols: [0.5, 0.5],
        cells: [
            [0, 0, 1, 1, ['a', 'd']],
            [0, 1, 2, 1, ['b']],
            [1, 0, 1, 1, ['c']],
        ],
    });
    // `b` spans both rows, so its split takes the line between them rather than adding one.
    await act(home, 'tabs.move', { id: 'd', group: right, to: 1 });
    await act(home, 'tabs.split', { id: 'd', group: right, side: 'up' });
    view = await list(home);
    expect(shownGrid(view).rows).toEqual([0.5, 0.5]);
    expect(shownGrid(view).cells).toContainEqual([0, 1, 1, 1, ['d']]);
    expect(shownGrid(view).cells).toContainEqual([1, 1, 1, 1, ['b']]);

    const layout = view.root.active!;
    expect(rejected(await act(home, 'tabs.resize', { layout, path: [], axis: 'cols', sizes: [1] }))).not.toBeNull();
    expect(rejected(await act(home, 'tabs.resize', { layout, path: [0], axis: 'cols', sizes: [1, 1] }))).not.toBeNull();
    await act(home, 'tabs.resize', { layout, path: [], axis: 'cols', sizes: [1, 3] });
    expect(shownGrid(await list(home)).cols).toEqual([0.25, 0.75]);
    await act(home, 'tabs.resize', { layout, path: [], axis: 'rows', sizes: [0, 1] });
    expect(shownGrid(await list(home)).rows[0]).toBeCloseTo(0.05 / 1.05);
});

test('a group emptied stays; closing a group gives its space to neighbors that cover its edge', async () => {
    const { act, list, windows, deleted, blank } = stand();
    const { home } = await blank();
    const page = (id: string): ContentTab => ({ id, kind: 'page', session: `s-${id}`, page: 'help', target: null });
    windows.set(home, mainOf([page('a'), page('b'), page('c')], 'a', null));
    await act(home, 'tabs.split', { id: 'b', group: 'g', side: 'right' });
    const right = (await list(home)).tabs.find((tab) => tab.id === 'b')!.group;
    await act(home, 'tabs.split', { id: 'c', group: right, side: 'down' });
    const below = (await list(home)).tabs.find((tab) => tab.id === 'c')!.group;

    await act(home, 'tabs.close', { id: 'c' });
    let view = await list(home);
    expect(shownGrid(view).cells).toContainEqual([1, 1, 1, 1, []]);
    expect(view.focus).toBe(below);
    expect(view.active).toBeNull();

    // `g` spans both rows on the left; the right column's two cells cover its right edge together.
    await act(home, 'tabs.closeGroup', { group: 'g' });
    view = await list(home);
    expect(shownGrid(view)).toEqual({
        rows: [0.5, 0.5],
        cols: [1],
        cells: [
            [0, 0, 1, 1, ['b']],
            [1, 0, 1, 1, []],
        ],
    });
    expect(deleted).toEqual([]);
    expect(view.focus).toBe(below);

    await act(home, 'tabs.closeGroup', { group: below });
    view = await list(home);
    expect(shownGrid(view)).toEqual({ rows: [1], cols: [1], cells: [[0, 0, 1, 1, ['b']]] });
    expect(view.focus).toBe(right);
    expect(rejected(await act(home, 'tabs.closeGroup', { group: right }))).not.toBeNull();
    expect(rejected(await act(home, 'tabs.closeGroup', { group: view.root.id }))).not.toBeNull();
    expect((await list(home)).tabs.map((tab) => tab.id)).toEqual(['b']);
});

test('a group with no neighbors covering an edge stays, its tabs kept', async () => {
    const { act, list, windows, blank } = stand();
    const { home } = await blank();
    const window = mainOf([], 'x', null);
    const group = (id: string): Group => ({
        type: 'group',
        id,
        tabs: [{ id: `t-${id}`, kind: 'new' }],
        active: `t-${id}`,
    });
    // A pinwheel around `m`: every edge of `m` meets two cells, one of which reaches past it.
    const layout = window.root.tabs[0] as LayoutTab;
    layout.grid = {
        type: 'grid',
        rows: [0.25, 0.5, 0.25],
        cols: [0.25, 0.5, 0.25],
        cells: [
            { row: 0, col: 0, rowSpan: 1, colSpan: 2, node: group('n') },
            { row: 0, col: 2, rowSpan: 2, colSpan: 1, node: group('e') },
            { row: 2, col: 1, rowSpan: 1, colSpan: 2, node: group('s') },
            { row: 1, col: 0, rowSpan: 2, colSpan: 1, node: group('w') },
            { row: 1, col: 1, rowSpan: 1, colSpan: 1, node: group('m') },
        ],
    };
    layout.focus = 'm';
    window.focus = 'm';
    windows.set(home, window);
    expect(rejected(await act(home, 'tabs.closeGroup', { group: 'm' }))).not.toBeNull();
    expect((await list(home)).tabs.map((tab) => tab.id)).toContain('t-m');
});

test('a collapsed group keeps its tabs; showing one of them restores it', async () => {
    const { act, list, windows, blank } = stand();
    const { home } = await blank();
    const page = (id: string): ContentTab => ({ id, kind: 'page', session: `s-${id}`, page: 'help', target: null });
    windows.set(home, mainOf([page('a'), page('b')], 'a', null));
    await act(home, 'tabs.split', { id: 'b', group: 'g', side: 'left' });
    const left = (await list(home)).tabs.find((tab) => tab.id === 'b')!.group;
    await act(home, 'tabs.collapse', { group: left, collapsed: true });
    let view = await list(home);
    expect(view.focus).toBe('g');
    const collapsed = view.all.find((tab) => tab.kind === 'layout')!.layout!.grid.cells[1]!.node;
    expect(collapsed).toMatchObject({ id: left, tabs: ['b'], collapsed: true });
    expect(rejected(await act(home, 'tabs.collapse', { group: view.root.id, collapsed: true }))).not.toBeNull();

    await act(home, 'tabs.activate', { id: 'b' });
    view = await list(home);
    expect(view.focus).toBe(left);
    expect(view.all.find((tab) => tab.kind === 'layout')!.layout!.grid.cells[1]!.node).toMatchObject({
        collapsed: false,
    });
});

test('layout tabs switch like tabs, each keeping its focused group; closing one closes its tabs', async () => {
    const { act, list, deleted, blank } = stand();
    const { home } = await blank();
    await act(home, 'tabs.openPage', { page: 'help', from: null });
    const first = await list(home);
    const help = first.tabs.find((tab) => tab.page === 'help')!;

    await act(home, 'tabs.newLayout', { name: 'Zen' });
    let view = await list(home);
    const zen = view.all.find((tab) => tab.layout?.name === 'Zen')!;
    expect(view.root.tabs).toEqual([first.root.active, zen.id]);
    expect(view.root.active).toBe(zen.id);
    expect(view.active).toBeNull();
    expect(view.focus).not.toBe(help.group);

    // A page opens in the focused group, unless the tab it is opened from is elsewhere.
    await act(home, 'tabs.openPage', { page: 'backgrounds', from: null });
    view = await list(home);
    const backgrounds = view.tabs.find((tab) => tab.page === 'backgrounds')!;
    expect(backgrounds.group).toBe(view.focus);
    await act(home, 'tabs.openPage', { page: 'characters', from: help.id });
    view = await list(home);
    expect(view.tabs.find((tab) => tab.page === 'characters')!.group).toBe(help.group);
    expect(view.root.active).toBe(first.root.active);

    await act(home, 'tabs.activate', { id: zen.id });
    expect((await list(home)).active).toBe(backgrounds.id);
    await act(home, 'tabs.rename', { id: zen.id, name: 'Calm' });
    expect((await list(home)).all.find((tab) => tab.id === zen.id)!.layout!.name).toBe('Calm');
    expect(rejected(await act(home, 'tabs.rename', { id: help.id, name: 'Calm' }))).not.toBeNull();
    expect(rejected(await act(home, 'tabs.move', { id: zen.id, group: help.group, to: 0 }))).not.toBeNull();
    await act(home, 'tabs.move', { id: zen.id, to: 0 });
    expect((await list(home)).root.tabs[0]).toBe(zen.id);

    await act(home, 'tabs.close', { id: zen.id });
    view = await list(home);
    expect(view.tabs.map((tab) => tab.page)).not.toContain('backgrounds');
    // Kept as the session of backgrounds' tab closed last.
    expect(deleted).toEqual([]);
    expect(view.root.active).toBe(first.root.active);
    expect(view.focus).toBe(help.group);
});

test('a tab moves into another group or out to the root strip, where it fills the window', async () => {
    const { act, list, windows, blank } = stand();
    const { home } = await blank();
    const page = (id: string): ContentTab => ({ id, kind: 'page', session: `s-${id}`, page: 'help', target: null });
    windows.set(home, mainOf([page('a'), page('b'), { id: 'c', kind: 'chat', session: 's-c' }], 'a', null));
    await act(home, 'tabs.split', { id: 'b', group: 'g', side: 'right' });
    const right = (await list(home)).tabs.find((tab) => tab.id === 'b')!.group;
    // The chat tab goes to any group.
    await act(home, 'tabs.move', { id: 'c', group: right, to: 0 });
    let view = await list(home);
    expect(view.tabs.find((tab) => tab.id === 'c')!.group).toBe(right);

    await act(home, 'tabs.move', { id: 'a', group: view.root.id, to: 9 });
    view = await list(home);
    expect(view.root.tabs).toEqual(['l', 'a']);
    expect(view.root.active).toBe('a');
    expect(view.focus).toBe(view.root.id);
    expect(view.active).toBe('a');
    // Opening from the root strip opens there; showing the layout tab focuses its last focused group again.
    await act(home, 'tabs.openPage', { page: 'backgrounds', from: 'a' });
    expect((await list(home)).root.tabs).toHaveLength(3);
    await act(home, 'tabs.activate', { id: 'l' });
    view = await list(home);
    expect(view.focus).toBe(right);
    expect(view.active).toBe('c');
    expect(rejected(await act(home, 'tabs.split', { id: 'a', group: view.root.id, side: 'right' }))).not.toBeNull();
});

test('one preview tab per group: pinning, moving or splitting a preview tab makes it permanent', async () => {
    const { act, list, windows, blank } = stand();
    const { home } = await blank();
    const page = (id: string): ContentTab => ({ id, kind: 'page', session: `s-${id}`, page: 'help', target: null });
    windows.set(home, mainOf([page('a'), page('b')], 'a', null));
    await act(home, 'tabs.split', { id: 'b', group: 'g', side: 'right' });
    const previewOf = async () => (await list(home)).tabs.filter((tab) => tab.preview).map((tab) => tab.page);
    const id = async (name: string) => (await list(home)).tabs.find((tab) => tab.page === name)!.id;
    await act(home, 'tabs.openPage', { page: 'backgrounds', from: 'a', preview: true });
    await act(home, 'tabs.openPage', { page: 'characters', from: 'b', preview: true });
    expect(await previewOf()).toEqual(['backgrounds', 'characters']);
    await act(home, 'tabs.pin', { id: await id('characters'), pinned: true });
    expect(await previewOf()).toEqual(['backgrounds']);
    await act(home, 'tabs.split', { id: await id('backgrounds'), group: 'g', side: 'down' });
    expect(await previewOf()).toEqual([]);
    await act(home, 'tabs.openPage', { page: 'help', from: 'a', preview: true, new: true });
    await act(home, 'tabs.move', {
        id: 'a',
        group: (await list(home)).tabs.find((tab) => tab.id === 'b')!.group,
        to: 0,
    });
    expect(await previewOf()).toEqual([]);
});

test('starting a chat opens it beside the one shown, or in the preview tab', async () => {
    const { act, list, blank } = stand();
    const { home } = await blank();
    await act(home, 'tabs.open', { history: '11' });
    const start = (character: string, how = {}) =>
        act(home, 'tabs.startChat', { people: [{ character, muted: false }], hold: {}, ...how });
    const titles = async () => (await list(home)).tabs.map((tab) => tab.title);
    expect(rejected(await start('404'))).toBe('That character is gone.');
    expect(await titles()).toEqual([chatIn('11')]);
    await start('3', { preview: true });
    await start('4', { preview: true });
    expect(await titles()).toEqual([chatIn('11'), chatIn('94')]);
    await start('5');
    expect(await titles()).toEqual([chatIn('11'), chatIn('94'), chatIn('95')]);
});
