import { expect, test } from 'vite-plus/test';
import { HOME, VIEW } from './protocol.ts';
import type { ListView } from './protocol.ts';
import { tabsArea } from './server.ts';
import type { Ports, Stored } from './server.ts';
import type { ActionContext, ActionResult, User } from '@st/server-ui';
import type { ChatOwner } from '@st/protocol';

const user: User = { handle: 'u', directories: { root: '/u' } };

// Sessions, each in a tree or none, the tab statements each makes, what each page edits, the areas' states for each,
// and the windows kept.
function stand() {
    let made = 0;
    const windows = new Map<string, Stored>();
    const trees = new Map<string, string | null>();
    const statements = new Map<string, string>();
    const tabStates = new Map<string, string>();
    const editing = new Map<string, string>();
    const named = new Set<string>();
    const deleted: string[] = [];
    const forked: string[] = [];
    const owners: Record<string, ChatOwner> = { t1: { avatar: 'ivy.png' }, t2: { group: 'g' } };
    let last: string | null = null;
    const ports: Ports = {
        readWindow: async (_user, home) => structuredClone(windows.get(home) ?? null),
        writeWindow: async (_user, home, window) => void windows.set(home, structuredClone(window)),
        windows: async () => [...windows.keys()],
        lastUsed: async () => last,
        used: async (_user, home) => void (last = home),
        newSession: () => `s${++made}`,
        forkSession: async (_user, from) => {
            if (!trees.has(from)) return null;
            const session = `s${++made}`;
            forked.push(from);
            trees.set(session, trees.get(from)!);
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
        goTo: async (_user, session, chat, go) => {
            const tree = 'avatar' in chat ? 't1' : 't2';
            if (go !== null && 'message' in go && go.message === 'gone') return 'unknown node';
            trees.set(session, tree);
            return null;
        },
        deleteSession: async (_user, session) => {
            deleted.push(session);
            trees.delete(session);
        },
        named: async (_user, session) => named.has(session),
        treeOf: async (_user, session) => trees.get(session) ?? null,
        chatOf: async (_user, tree) => {
            const owner = owners[tree];
            return owner ? { owner, name: `name of ${tree}` } : null;
        },
        reading: () => ({ run: (fn) => fn(), end: () => {}, visited: () => ({ meets: () => true }) }),
    };
    const tabs = tabsArea(ports, [
        { id: 'backgrounds', actsOnChat: true, subject: async (_user, session) => editing.get(session) ?? null },
        { id: 'help', actsOnChat: false },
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
        tabs.area.actions[type]!(context(home), payload);
    const list = async (home: string) => (await tabs.area.views[VIEW]!(context(home))) as ListView;
    return { tabs, act, list, windows, trees, statements, tabStates, editing, named, deleted, forked };
}

const rejected = (result: ActionResult) => ('rejected' in result ? result.rejected : null);

test('a new window starts with Home and a fork of the last-used window active chat tab', async () => {
    const { tabs, act, list, trees, statements, forked } = stand();
    const first = await tabs.startWindow(user, { home: null, from: null });
    expect(first.chat).toBeNull();
    expect((await list(first.home)).tabs.map((tab) => tab.kind)).toEqual(['home']);

    await act(first.home, 'tabs.open', { chat: { avatar: 'ivy.png' }, go: { opening: true } });
    const opened = await list(first.home);
    const chat = opened.tabs[1]!;
    expect(trees.get(chat.session)).toBe('t1');
    statements.set(first.home, 'home statements');
    statements.set(chat.session, 'chat statements');

    const second = await tabs.startWindow(user, { home: null, from: null });
    const view = await list(second.home);
    expect(view.tabs.map((tab) => tab.kind)).toEqual(['home', 'chat']);
    expect(forked).toEqual([chat.session]);
    expect(second.chat).toBe(view.tabs[1]!.session);
    expect(view.tabs[1]!.title).toEqual({ owner: { avatar: 'ivy.png' }, name: 'name of t1' });
    expect(statements.get(second.home)).toBe('home statements');
    expect(statements.get(second.chat!)).toBe('chat statements');
});

test('opens, activates, moves and closes tabs, Home staying first and open', async () => {
    const { tabs, act, list, deleted } = stand();
    const { home } = await tabs.startWindow(user, { home: null, from: null });
    expect(rejected(await act(home, 'tabs.open', { chat: { avatar: 'ivy.png' } }))).toBeNull();
    const opened = await list(home);
    const chat = opened.tabs[1]!;
    expect(opened.active).toBe(chat.id);
    expect(opened.tabs[1]!.title).toEqual({ owner: { avatar: 'ivy.png' }, name: 'name of t1' });

    expect(rejected(await act(home, 'tabs.open', { chat: { group: 'g' }, go: { opening: true } }))).toBeNull();
    const moved = await list(home);
    expect(moved.tabs).toHaveLength(2);
    expect(moved.tabs[1]!.session).toBe(chat.session);
    expect(moved.tabs[1]!.title).toEqual({ owner: { group: 'g' }, name: 'name of t2' });

    expect(rejected(await act(home, 'tabs.open', { chat: { group: 'g' }, go: { message: 'gone' } }))).toBe(
        'unknown node',
    );
    expect(rejected(await act(home, 'tabs.activate', { id: HOME }))).toBeNull();
    expect((await list(home)).active).toBe(HOME);
    expect(rejected(await act(home, 'tabs.activate', { id: 'nope' }))).not.toBeNull();
    expect(rejected(await act(home, 'tabs.move', { id: HOME, to: 1 }))).not.toBeNull();
    expect(rejected(await act(home, 'tabs.move', { id: chat.id, to: 5 }))).toBeNull();
    expect((await list(home)).tabs.map((tab) => tab.id)).toEqual([HOME, chat.id]);
    expect(rejected(await act(home, 'tabs.showList', { open: true }))).toBeNull();
    expect((await list(home)).listOpen).toBe(true);

    expect(rejected(await act(home, 'tabs.close', { id: HOME }))).toBe("Home can't be closed.");
    await act(home, 'tabs.activate', { id: chat.id });
    expect(rejected(await act(home, 'tabs.close', { id: chat.id }))).toBeNull();
    const closed = await list(home);
    expect(closed.tabs.map((tab) => tab.id)).toEqual([HOME]);
    expect(closed.active).toBe(HOME);
    expect(deleted).toEqual([chat.session]);
});

test('closing a tab activates its right neighbor, else its left', async () => {
    const { tabs, act, list, windows } = stand();
    const { home } = await tabs.startWindow(user, { home: null, from: null });
    const tab = (id: string) => ({ id, kind: 'chat' as const, session: `x${id}` });
    windows.set(home, {
        tabs: [{ id: HOME, kind: 'home', session: home }, tab('a'), tab('b'), tab('c')],
        active: 'b',
        listOpen: false,
    });
    await act(home, 'tabs.close', { id: 'b' });
    expect((await list(home)).active).toBe('c');
    await act(home, 'tabs.close', { id: 'c' });
    expect((await list(home)).active).toBe('a');
    await act(home, 'tabs.close', { id: 'a' });
    expect((await list(home)).active).toBe(HOME);
});

test("closing a chat tab deletes its session only when it isn't named", async () => {
    const { tabs, act, list, named, deleted } = stand();
    const { home } = await tabs.startWindow(user, { home: null, from: null });
    await act(home, 'tabs.open', { chat: { avatar: 'ivy.png' }, go: { opening: true } });
    const chat = (await list(home)).tabs[1]!;
    named.add(chat.session);
    await act(home, 'tabs.close', { id: chat.id });
    expect((await list(home)).tabs).toHaveLength(1);
    expect(deleted).toEqual([]);
});

test('a reload restores the tabs and the active tab', async () => {
    const { tabs, act, list } = stand();
    const { home } = await tabs.startWindow(user, { home: null, from: null });
    await act(home, 'tabs.open', { chat: { avatar: 'ivy.png' }, go: { opening: true } });
    await act(home, 'tabs.activate', { id: HOME });
    const before = await list(home);
    const again = await tabs.startWindow(user, { home, from: null });
    expect(again).toEqual({ home, chat: before.tabs[1]!.session });
    expect(await list(home)).toEqual(before);
});

test('a duplicated window forks every session in its list', async () => {
    const { tabs, act, list, forked } = stand();
    const { home } = await tabs.startWindow(user, { home: null, from: null });
    await act(home, 'tabs.open', { chat: { avatar: 'ivy.png' }, go: { opening: true } });
    await act(home, 'tabs.activate', { id: HOME });
    const original = await list(home);
    const copy = await tabs.startWindow(user, { home: null, from: home });
    expect(copy.home).not.toBe(home);
    const view = await list(copy.home);
    expect(view.tabs.map((tab) => tab.id)).toEqual(original.tabs.map((tab) => tab.id));
    expect(view.tabs[1]!.session).not.toBe(original.tabs[1]!.session);
    expect(forked).toEqual([original.tabs[1]!.session]);
    expect(view.active).toBe(HOME);
    expect(await list(home)).toEqual(original);
});

test('a home session from before windows becomes a window whose chat tab forks it', async () => {
    const { tabs, list, trees } = stand();
    trees.set('old', 't1');
    const started = await tabs.startWindow(user, { home: 'old', from: null });
    expect(started.home).toBe('old');
    const view = await list('old');
    expect(view.tabs.map((tab) => tab.kind)).toEqual(['home', 'chat']);
    expect(trees.get(started.chat!)).toBe('t1');
});

test('deleting a tree closes every chat tab on it in every window', async () => {
    const { tabs, act, list, deleted } = stand();
    const one = await tabs.startWindow(user, { home: null, from: null });
    await act(one.home, 'tabs.open', { chat: { avatar: 'ivy.png' }, go: { opening: true } });
    const two = await tabs.startWindow(user, { home: null, from: null });
    const three = await tabs.startWindow(user, { home: null, from: null });
    await act(three.home, 'tabs.activate', { id: HOME });
    await act(three.home, 'tabs.close', { id: (await list(three.home)).tabs[1]!.id });
    await act(three.home, 'tabs.open', { chat: { group: 'g' }, go: { opening: true } });
    const changed: string[] = [];
    tabs.watch(user, two.home, () => changed.push(two.home));
    deleted.length = 0;

    await tabs.treeDeleted(user, 't1');
    expect((await list(one.home)).tabs.map((tab) => tab.kind)).toEqual(['home']);
    expect((await list(one.home)).active).toBe(HOME);
    expect((await list(two.home)).tabs.map((tab) => tab.kind)).toEqual(['home']);
    expect((await list(three.home)).tabs.map((tab) => tab.title?.name)).toEqual([undefined, 'name of t2']);
    expect(deleted).toHaveLength(2);
    expect(changed).toEqual([two.home]);
});

test('names the sessions a window shows for its stream', async () => {
    const { tabs, act, list } = stand();
    const { home } = await tabs.startWindow(user, { home: null, from: null });
    expect(await tabs.sessionsOf(user, home)).toEqual({ all: [{ session: home, actsFor: null }], chat: null });
    await act(home, 'tabs.open', { chat: { avatar: 'ivy.png' } });
    const chat = (await list(home)).tabs[1]!;
    await act(home, 'tabs.openPage', { page: 'backgrounds', from: chat.id });
    const page = (await list(home)).tabs[2]!.session;
    expect(await tabs.sessionsOf(user, home)).toEqual({
        all: [
            { session: home, actsFor: null },
            { session: chat.session, actsFor: null },
            { session: page, actsFor: chat.session },
        ],
        chat: chat.session,
    });
});

test('a page acting on a chat is bound to the chat tab it is opened from, one tab per page and binding', async () => {
    const { tabs, act, list, statements } = stand();
    const { home } = await tabs.startWindow(user, { home: null, from: null });
    await act(home, 'tabs.open', { chat: { avatar: 'ivy.png' } });
    const chat = (await list(home)).tabs[1]!;
    statements.set(chat.session, 'chat statements');

    const opened = await act(home, 'tabs.openPage', { page: 'backgrounds', from: chat.id });
    const bound = (await list(home)).tabs[2]!;
    expect(opened).toMatchObject({ outcome: { session: bound.session } });
    expect(bound).toMatchObject({ kind: 'page', page: 'backgrounds', bound: chat.id, title: chat.title });
    expect((await list(home)).active).toBe(bound.id);
    expect(statements.get(bound.session)).toBe('chat statements');

    // Opened from the bound page, or again from its chat tab: the same tab.
    await act(home, 'tabs.activate', { id: HOME });
    expect(await act(home, 'tabs.openPage', { page: 'backgrounds', from: bound.id })).toMatchObject({
        outcome: { session: bound.session },
    });
    expect((await list(home)).active).toBe(bound.id);
    expect(await act(home, 'tabs.openPage', { page: 'backgrounds', from: chat.id })).toMatchObject({
        outcome: { session: bound.session },
    });

    // From Home: unbound, a tab of its own.
    await act(home, 'tabs.openPage', { page: 'backgrounds', from: HOME });
    const unbound = (await list(home)).tabs[1]!;
    expect(unbound).toMatchObject({ kind: 'page', page: 'backgrounds', bound: null, title: null });
    expect((await list(home)).tabs).toHaveLength(4);

    // A page acting on no chat is unbound wherever it is opened from.
    await act(home, 'tabs.openPage', { page: 'help', from: chat.id });
    await act(home, 'tabs.openPage', { page: 'help', from: HOME });
    expect((await list(home)).tabs.filter((tab) => tab.page === 'help')).toMatchObject([{ bound: null }]);

    expect(rejected(await act(home, 'tabs.openPage', { page: 'nope', from: HOME }))).not.toBeNull();
    expect(rejected(await act(home, 'tabs.openPage', { page: 'help', from: 'nope' }))).not.toBeNull();
});

test('closing a chat tab closes the pages bound to it and deletes their sessions', async () => {
    const { tabs, act, list, deleted } = stand();
    const { home } = await tabs.startWindow(user, { home: null, from: null });
    await act(home, 'tabs.open', { chat: { avatar: 'ivy.png' } });
    const chat = (await list(home)).tabs[1]!;
    await act(home, 'tabs.openPage', { page: 'help', from: chat.id });
    await act(home, 'tabs.openPage', { page: 'backgrounds', from: chat.id });
    const before = await list(home);
    const bound = before.tabs.find((tab) => tab.bound === chat.id)!;
    const help = before.tabs.find((tab) => tab.page === 'help')!;
    expect(before.active).toBe(bound.id);

    await act(home, 'tabs.close', { id: chat.id });
    const after = await list(home);
    expect(after.tabs.map((tab) => tab.id)).toEqual([HOME, help.id]);
    expect(after.active).toBe(help.id);
    expect(deleted).toEqual([chat.session, bound.session]);
});

test('a duplicated window keeps its page tabs with sessions of their own', async () => {
    const { tabs, act, list } = stand();
    const { home } = await tabs.startWindow(user, { home: null, from: null });
    await act(home, 'tabs.open', { chat: { avatar: 'ivy.png' } });
    const chat = (await list(home)).tabs[1]!;
    await act(home, 'tabs.openPage', { page: 'backgrounds', from: chat.id });
    const copy = await tabs.startWindow(user, { home: null, from: home });
    const [, copiedChat, copiedPage] = (await list(copy.home)).tabs;
    expect(copiedPage).toMatchObject({ id: (await list(home)).tabs[2]!.id, bound: chat.id });
    expect(copiedPage!.session).not.toBe((await list(home)).tabs[2]!.session);
    expect((await tabs.sessionsOf(user, copy.home)).all[2]).toEqual({
        session: copiedPage!.session,
        actsFor: copiedChat!.session,
    });
});

test("a duplicated window's tabs keep the areas' states their originals have", async () => {
    const { tabs, act, list, tabStates } = stand();
    const { home } = await tabs.startWindow(user, { home: null, from: null });
    await act(home, 'tabs.open', { chat: { avatar: 'ivy.png' } });
    await act(home, 'tabs.openPage', { page: 'help', from: HOME });
    const [, chat, page] = (await list(home)).tabs;
    tabStates.set(home, 'home state');
    tabStates.set(chat!.session, 'chat state');
    tabStates.set(page!.session, 'page state');
    const copy = await tabs.startWindow(user, { home: null, from: home });
    const [copiedHome, copiedChat, copiedPage] = (await list(copy.home)).tabs;
    expect(tabStates.get(copiedHome!.session)).toBe('home state');
    expect(tabStates.get(copiedChat!.session)).toBe('chat state');
    expect(tabStates.get(copiedPage!.session)).toBe('page state');
});

test("a page's tab names what its area says the page edits in the tab's session", async () => {
    const { tabs, act, list, editing } = stand();
    const { home } = await tabs.startWindow(user, { home: null, from: null });
    await act(home, 'tabs.open', { chat: { avatar: 'ivy.png' } });
    const chat = (await list(home)).tabs[1]!;
    await act(home, 'tabs.openPage', { page: 'backgrounds', from: chat.id });
    await act(home, 'tabs.openPage', { page: 'help', from: HOME });
    const page = (await list(home)).tabs.find((tab) => tab.page === 'backgrounds')!;
    expect(page.subject).toBeNull();
    editing.set(page.session, 'Dusk');
    const shown = await list(home);
    expect(shown.tabs.find((tab) => tab.id === page.id)).toMatchObject({ subject: 'Dusk', title: chat.title });
    expect(shown.tabs.filter((tab) => tab.subject !== null).map((tab) => tab.id)).toEqual([page.id]);
});
