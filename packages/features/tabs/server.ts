import { actions, VIEW } from './protocol.ts';
import type { GridView, GroupView, ListView, Tab } from './protocol.ts';
import {
    activate,
    activeOf,
    chatTabOf,
    collapse,
    contentTabs,
    dropGroup,
    emptyWindow,
    findGroup,
    findTab,
    focusedOf,
    groupsOf,
    isChat,
    isContent,
    isLayout,
    lastChatOf,
    located,
    newGroup,
    newLayout,
    place,
    remove,
    resize,
    split,
} from './layout.ts';
import type { ChatTab, ContentTab, Grid, Group, PageTab, SessionTab, Stored, StoredTab } from './layout.ts';
import { defineFeature, entity } from '@st/server-ui';
import type { ActionResult, Reading, Subject, User, ViewContext, Visited } from '@st/server-ui';
import type { Chat, ChatStart, PageSpec } from '@st/protocol';

export type { Stored, StoredTab } from './layout.ts';

export type Ports = {
    readWindow(user: User, home: string): Promise<Stored | null>;
    writeWindow(user: User, home: string, window: Stored): Promise<void>;
    // Home session of each window.
    windows(user: User): Promise<string[]>;
    // Session used last: a window's home, or another tab's.
    lastUsed(user: User): Promise<string | null>;
    used(user: User, home: string): Promise<void>;
    newSession(): string;
    // New session with a copy of `from`'s history and position; null if `from` has no history.
    forkSession(user: User, from: string): Promise<string | null>;
    // Copies `from`'s tab-level settings statements to `to`, unless `to` already has some.
    copyTabStatements(user: User, from: string, to: string): Promise<void>;
    // Copies the feature states (`@st/server-ui` `SessionStore`) of `from` to `to`.
    copyTabState(user: User, from: string, to: string): Promise<void>;
    // Takes the session to a point of the history; `at` as in `tabs.open`. Returns the rejection reason, or null on
    // success.
    goTo(user: User, session: string, history: string, at: string | null | undefined): Promise<string | null>;
    // Whether the session is at the point of the history; `at` undefined: anywhere in it.
    isAt(user: User, session: string, history: string, at: string | null | undefined): Promise<boolean>;
    // Takes the session to the start that holds this. Returns as `goTo`.
    startChat(user: User, session: string, start: ChatStart): Promise<string | null>;
    // Deletes the session and its feature states.
    deleteSession(user: User, session: string): Promise<void>;
    named(user: User, session: string): Promise<boolean>;
    // Id of the history the session is in, even one in the recycle bin; null if it is in none.
    historyOf(user: User, session: string): Promise<string | null>;
    // The chat at the point the session is at; null if it is in none, or in one in the recycle bin.
    chatOf(user: User, session: string): Promise<Chat | null>;
    // A store reading that records what it visits (`@st/server-ui` `UiOptions.reading`).
    reading(): Reading;
};

// A page a tab can show. `subject`: what the page edits in a session, as its feature defines it.
export type Page = PageSpec & { subject?: Subject };

// `chat`: session of the window's chat tab; legacy requests act for it.
export type Started = { home: string; chat: string | null };

// Name of the layout tab a new window starts with; stored, so not translated.
const FIRST_LAYOUT = 'Layout';

// How many closed tabs a window keeps for `tabs.reopen`.
const REOPENABLE = 10;

const newId = (): string => crypto.randomUUID();

const emptyTab = (): ContentTab => ({ id: newId(), kind: 'new' });

const isSessionTab = (tab: StoredTab): tab is SessionTab => tab.kind === 'chat' || tab.kind === 'page';

// The most recently active first.
function byRecency<T extends StoredTab>(window: Stored, tabs: readonly T[]): T[] {
    const rank = (tab: T) => {
        const index = window.recent.indexOf(tab.id);
        return index < 0 ? Infinity : index;
    };
    return tabs.toSorted((a, b) => rank(a) - rank(b));
}

// Chat tab a page tab acts on: its `target`, else the last chat tab; null unless the page has `actsOnChat`.
const actsOnOf = (window: Stored, tab: StoredTab, spec: PageSpec | undefined) => {
    if (tab.kind !== 'page' || spec?.actsOnChat !== true) return null;
    return (
        contentTabs(window)
            .filter(isChat)
            .find((each) => each.id === tab.target) ?? lastChatOf(window)
    );
};

const groupView = (group: Group<StoredTab>): GroupView => ({
    type: 'group',
    id: group.id,
    tabs: group.tabs.map((tab) => tab.id),
    active: group.active,
    collapsed: group.collapsed === true,
});

const gridView = (grid: Grid): GridView => ({
    type: 'grid',
    rows: grid.rows,
    cols: grid.cols,
    cells: grid.cells.map(({ node, ...at }) => ({
        ...at,
        node: node.type === 'group' ? groupView(node) : gridView(node),
    })),
});

// `pages`: pages a tab can show.
export function tabsFeature(ports: Ports, pages: readonly Page[] = []) {
    const pageSpecs = new Map(pages.map((spec) => [spec.id, spec]));

    // Runs `read` in one store reading; returns its value and what it visited.
    const within = async <T>(read: () => Promise<T>): Promise<{ value: T; visited: Visited }> => {
        const one = ports.reading();
        try {
            return { value: await one.run(read), visited: one.visited() };
        } finally {
            one.end();
        }
    };

    // Serializes changes per window. Each runs in its own reading, so it sees the window as the previous change left
    // it, not as the caller's reading saw it.
    const queues = new Map<string, Promise<unknown>>();
    const serialized = <T>(user: User, home: string, run: () => Promise<T>): Promise<T> => {
        const key = `${user.handle}\0${home}`;
        const turn = async () => (await within(run)).value;
        const result = (queues.get(key) ?? Promise.resolve()).then(turn, turn);
        const settled = result.catch(() => {});
        queues.set(key, settled);
        void settled.then(() => {
            if (queues.get(key) === settled) queues.delete(key);
        });
        return result;
    };

    const watchers = new Map<string, Set<() => void>>();
    const watchKey = (user: User, home: string) => `${user.handle}\0${home}`;
    const write = async (user: User, home: string, window: Stored) => {
        await ports.writeWindow(user, home, window);
        for (const listener of watchers.get(watchKey(user, home)) ?? []) listener();
    };

    const forkTab = async (user: User, from: string): Promise<string | null> => {
        const session = await ports.forkSession(user, from);
        if (session !== null) await ports.copyTabStatements(user, from, session);
        return session;
    };

    // Writes a window holding one layout tab with one group with a chat tab, whose session copies `home`'s
    // statements. The chat tab is a preview tab, so the first plain open of a chat is not kept.
    const make = async (user: User, home: string): Promise<Stored> => {
        const chat: ChatTab = { id: newId(), kind: 'chat', session: ports.newSession(), preview: true };
        await ports.copyTabStatements(user, home, chat.session);
        const window = emptyWindow({ root: newId(), layout: newId(), group: newId() }, FIRST_LAYOUT, chat);
        await write(user, home, window);
        return window;
    };

    // The tab with a session of its own that is where the tab's is. A chat tab whose session has no history to fork gets
    // a new session.
    const copyOf = async <T extends ContentTab>(user: User, tab: T): Promise<T> => {
        if (tab.kind === 'new') return { ...tab };
        const forked = tab.kind === 'chat' ? await forkTab(user, tab.session) : null;
        const session = forked ?? ports.newSession();
        if (forked === null) await ports.copyTabStatements(user, tab.session, session);
        await ports.copyTabState(user, tab.session, session);
        return { ...tab, session };
    };

    const duplicate = async (user: User, fromHome: string, from: Stored): Promise<{ home: string; window: Stored }> => {
        const home = ports.newSession();
        await ports.copyTabStatements(user, fromHome, home);
        await ports.copyTabState(user, fromHome, home);
        const window: Stored = structuredClone(from);
        delete window.reopen;
        for (const { tab, group } of located(window))
            if (isContent(tab)) group.tabs[group.tabs.indexOf(tab)] = await copyOf(user, tab);
        const has = (id: string | null) => findTab(window, id) !== null;
        for (const tab of contentTabs(window)) if (tab.kind === 'page' && !has(tab.target)) tab.target = null;
        if (!has(window.lastChat)) window.lastChat = null;
        for (const [page, session] of Object.entries(window.closed)) {
            const copy = ports.newSession();
            await ports.copyTabStatements(user, session, copy);
            await ports.copyTabState(user, session, copy);
            window.closed[page] = copy;
        }
        await write(user, home, window);
        return { home, window };
    };

    const startedOf = (home: string, window: Stored): Started => ({
        home,
        chat: chatTabOf(window)?.session ?? null,
    });

    /**
     * `home`: the window's home session. If null, duplicates the window whose home is `from`; with no `from`, makes a
     * new window with the statements of the last used window's shown tab (its home's if that tab has no session). A
     * window that isn't stored starts as `make` makes it.
     */
    const startWindow = async (user: User, { home, from }: { home: string | null; from: string | null }) => {
        if (home !== null) {
            const started = await serialized(user, home, async () =>
                startedOf(home, (await ports.readWindow(user, home)) ?? (await make(user, home))),
            );
            await ports.used(user, started.home);
            return started;
        }
        const source = from === null ? null : await ports.readWindow(user, from);
        if (from !== null && source) {
            const made = await duplicate(user, from, source);
            await ports.used(user, made.home);
            return startedOf(made.home, made.window);
        }
        const last = from ?? (await ports.lastUsed(user));
        const made = ports.newSession();
        if (last !== null) {
            const used = await ports.readWindow(user, last);
            await ports.copyTabStatements(user, statementsFrom(last, used ? activeOf(used) : null), made);
        }
        const window = await make(user, made);
        await ports.used(user, made);
        return startedOf(made, window);
    };

    const change = (user: User, home: string, run: (window: Stored) => Promise<string | null>) =>
        serialized(user, home, async (): Promise<ActionResult> => {
            const window = await ports.readWindow(user, home);
            if (!window) return { rejected: 'This window has no tabs.', changed: [VIEW] };
            const rejected = await run(window);
            if (rejected !== null) return { rejected, changed: [VIEW] };
            await write(user, home, window);
            // `write` already marked the list changed.
            return { changed: [], own: [VIEW] };
        });

    const dropSession = async (user: User, session: string) => {
        if (!(await ports.named(user, session))) await ports.deleteSession(user, session);
    };

    // Drops the session of a tab that is gone, unless the window keeps it for a new tab of its page or for reopening.
    const release = async (user: User, window: Stored, session: string) => {
        if (Object.values(window.closed).includes(session)) return;
        if (window.reopen?.some(({ tab }) => tab.session === session) === true) return;
        await dropSession(user, session);
    };

    // Cleanup for a content tab removed from the window: page tabs targeting it fall back to the last chat tab. A page
    // tab's session becomes its page's `closed` one, unless `keep` is false, and the one it replaces is released; other
    // sessions are released. Only unnamed sessions are deleted.
    const forget = async (user: User, window: Stored, tab: ContentTab, keep = true) => {
        for (const each of contentTabs(window)) if (each.kind === 'page' && each.target === tab.id) each.target = null;
        if (tab.kind === 'new') return;
        if (tab.kind !== 'page' || !keep) return release(user, window, tab.session);
        const before = window.closed[tab.page];
        window.closed[tab.page] = tab.session;
        if (before !== undefined && before !== tab.session) await release(user, window, before);
    };

    // Keeps a tab about to close for `tabs.reopen`; one that shows nothing isn't kept.
    const keepClosed = async (user: User, window: Stored, tab: SessionTab) => {
        const at = findTab(window, tab.id)!;
        if (tab.kind === 'chat' && (await ports.historyOf(user, tab.session)) === null) return;
        const kept = [...(window.reopen ?? []), { tab, group: at.group.id, index: at.group.tabs.indexOf(at.tab) }];
        window.reopen = kept.slice(-REOPENABLE);
        for (const { tab: dropped } of kept.slice(0, -REOPENABLE)) await release(user, window, dropped.session);
    };

    // Closing a layout tab closes every tab in it first. `keep`: as `forget`'s.
    const close = async (user: User, window: Stored, id: string, keep = true) => {
        const found = findTab(window, id);
        if (isLayout(found?.tab))
            for (const group of groupsOf(found.tab.grid))
                for (const tab of [...group.tabs]) await close(user, window, tab.id, keep);
        else if (keep && found && isSessionTab(found.tab)) await keepClosed(user, window, found.tab);
        const removed = remove(window, id);
        if (removed && isContent(removed.tab)) await forget(user, window, removed.tab, keep);
    };

    /**
     * Places `tab` in `group` as its preview tab, at the position `place` gives from
     * `from`. It replaces the group's existing preview tab, unless `from` is an empty tab, which it replaces instead.
     * The old preview tab closes.
     */
    const placePreview = async (
        user: User,
        window: Stored,
        group: Group<StoredTab>,
        tab: SessionTab,
        from: StoredTab | null,
    ) => {
        const replaced = group.tabs.find((each): each is SessionTab => isSessionTab(each) && each.preview === true);
        if (replaced && from?.kind !== 'new') {
            group.tabs[group.tabs.indexOf(replaced)] = tab;
            if (group.active === replaced.id) group.active = tab.id;
            window.recent = window.recent.filter((each) => each !== replaced.id);
            await forget(user, window, replaced);
        } else {
            place(group, tab, from);
            if (replaced) {
                remove(window, replaced.id);
                await forget(user, window, replaced);
            }
        }
        if (tab.pinned !== true) tab.preview = true;
    };

    const subjectOf = (user: User, tab: StoredTab) => {
        if (tab.kind !== 'page') return Promise.resolve(null);
        const subject = pageSpecs.get(tab.page)?.subject;
        return subject ? subject(user, tab.session) : Promise.resolve(null);
    };

    // Closes the window's page tabs whose subject is 'gone'. Returns what it visited, which decides when to recheck.
    const closeGone = (user: User, home: string) =>
        serialized(user, home, async () => {
            const { value, visited } = await within(async () => {
                const window = await ports.readWindow(user, home);
                const gone: string[] = [];
                for (const tab of window ? contentTabs(window) : [])
                    if ((await subjectOf(user, tab)) === 'gone') gone.push(tab.id);
                return { window, gone };
            });
            const { window, gone } = value;
            if (window && gone.length > 0) {
                for (const id of gone) await close(user, window, id, false);
                await write(user, home, window);
            }
            return visited;
        });

    // Per user. `list`: what the last window listing visited. `windows`: what each window's last check visited (null:
    // unchecked since listed, or the last check failed). `changes`: changes not yet checked against them.
    type Checks = {
        list: Visited | null;
        windows: Map<string, Visited | null>;
        changes: unknown[];
        running: Promise<void> | null;
    };
    const checks = new Map<string, Checks>();

    const check = async (user: User, checking: Checks, changes: unknown[]) => {
        const met = (visited: Visited | null) => visited === null || changes.some((change) => visited.meets(change));
        if (met(checking.list)) {
            checking.list = null;
            const { value: homes, visited } = await within(() => ports.windows(user));
            for (const home of [...checking.windows.keys()]) if (!homes.includes(home)) checking.windows.delete(home);
            for (const home of homes) if (!checking.windows.has(home)) checking.windows.set(home, null);
            checking.list = visited;
        }
        for (const [home, visited] of [...checking.windows]) {
            if (!met(visited)) continue;
            checking.windows.set(home, null);
            checking.windows.set(home, await closeGone(user, home));
        }
    };

    const tabView = async (user: User, window: Stored, tab: StoredTab, group: Group<StoredTab>): Promise<Tab> => {
        const common = {
            id: tab.id,
            kind: tab.kind,
            status: 'idle' as const,
            pinned: tab.pinned === true,
            group: group.id,
        };
        if (tab.kind === 'layout')
            return entity(`tabs.tab:layout:${tab.id}`, {
                ...common,
                session: null,
                title: null,
                subject: null,
                subjectKey: null,
                page: null,
                actsOn: null,
                target: null,
                preview: false,
                layout: { name: tab.name, grid: gridView(tab.grid) },
            });
        const read = await subjectOf(user, tab);
        const subject = read === 'gone' ? null : read;
        return entity(`tabs.tab:${tab.kind === 'new' ? `new:${tab.id}` : tab.session}`, {
            ...common,
            session: tab.kind === 'new' ? null : tab.session,
            title: isChat(tab) ? await ports.chatOf(user, tab.session) : null,
            subject: subject === null || subject.name === '' ? null : subject.name,
            subjectKey: subject?.key ?? null,
            page: tab.kind === 'page' ? tab.page : null,
            actsOn: actsOnOf(window, tab, tab.kind === 'page' ? pageSpecs.get(tab.page) : undefined)?.id ?? null,
            target: tab.kind === 'page' ? tab.target : null,
            preview: isSessionTab(tab) && tab.preview === true,
            layout: null,
        });
    };

    const readList = async ({ user, session }: { user: User; session: string }): Promise<ListView> => {
        const window =
            (await ports.readWindow(user, session)) ??
            emptyWindow({ root: 'root', layout: 'layout', group: 'group' }, FIRST_LAYOUT, null);
        const tabs: Tab[] = [];
        for (const { tab, group } of located(window)) tabs.push(await tabView(user, window, tab, group));
        return {
            tabs,
            root: groupView(window.root),
            focus: focusedOf(window).group.id,
            active: activeOf(window)?.id ?? null,
            lastChat: lastChatOf(window)?.id ?? null,
            canReopen: (window.reopen?.length ?? 0) > 0,
        };
    };

    // Session whose tab-level statements a tab opened from `from` copies: `from`'s, or the window's home if `from` is
    // an empty tab or null.
    const statementsFrom = (home: string, from: StoredTab | null) => (from && isSessionTab(from) ? from.session : home);

    const NO_TAB = 'There is no such tab.';
    const NO_GROUP = 'There is no such group.';
    const NOT_IN_LAYOUT = 'That group is in no layout tab.';

    // Shows a chat in a chat tab, found or made as `tabs.open` says. `isThere`: whether a session shows it already. `go`
    // takes a session to it and gives the rejection reason, or null.
    const inChatTab = (
        { user, session }: ViewContext,
        how: { preview?: boolean | undefined; new?: boolean | undefined; from?: string | undefined },
        isThere: (session: string) => Promise<boolean>,
        go: (session: string) => Promise<string | null>,
    ) =>
        change(user, session, async (window) => {
            const { preview, new: separate, from } = how;
            const at = from === undefined ? null : findTab(window, from);
            if (from !== undefined && !(at && isContent(at.tab))) return NO_TAB;
            const { group } = at ?? focusedOf(window);
            const shown = at?.tab ?? activeOf(window);
            if (separate !== true) {
                for (const each of byRecency(window, contentTabs(window).filter(isChat))) {
                    if (!(await isThere(each.session))) continue;
                    if (preview === false) delete each.preview;
                    activate(window, each.id);
                    return null;
                }
            }
            const isUnused = async (tab: StoredTab): Promise<boolean> =>
                isChat(tab) && (await ports.historyOf(user, tab.session)) === null;
            const reused =
                shown && isChat(shown) && (await isUnused(shown))
                    ? shown
                    : preview === true && separate !== true && shown?.kind !== 'new'
                      ? group.tabs.find((each): each is ChatTab => isChat(each) && each.preview === true)
                      : undefined;
            const tab: ChatTab = reused ?? { id: newId(), kind: 'chat', session: ports.newSession() };
            if (!reused) await ports.copyTabStatements(user, statementsFrom(session, shown), tab.session);
            // Before changing the window, so a rejection doesn't delete a replaced preview tab's session.
            const rejected = await go(tab.session);
            if (rejected !== null) return rejected;
            if (!reused) {
                if (preview === true && separate !== true) await placePreview(user, window, group, tab, shown);
                else place(group, tab, shown);
            } else if (preview !== true || separate === true) delete tab.preview;
            activate(window, tab.id);
            return null;
        });

    const feature = defineFeature({
        schemas: actions,
        saves: {
            'tabs.open': 'steps',
            'tabs.startChat': 'steps',
            'tabs.openPage': 'steps',
            'tabs.close': 'steps',
            'tabs.closeMany': 'steps',
            'tabs.reopen': 'steps',
            'tabs.duplicate': 'steps',
            'tabs.closeGroup': 'steps',
        },
        views: { [VIEW]: readList },
        actions: {
            'tabs.open': (context, { history, at, ...how }) =>
                inChatTab(
                    context,
                    how,
                    (session) => ports.isAt(context.user, session, history, at),
                    (session) => ports.goTo(context.user, session, history, at),
                ),
            'tabs.startChat': (context, { people, hold, ...how }) =>
                inChatTab(
                    context,
                    how,
                    async () => false,
                    (session) => ports.startChat(context.user, session, { people, hold }),
                ),
            'tabs.openPage': ({ user, session }, payload) => {
                const { page, from, new: separate, preview, subject } = payload;
                let opened: string | null = null;
                return change(user, session, async (window) => {
                    if (!pageSpecs.has(page)) return 'There is no such page.';
                    const at = from === null ? null : findTab(window, from);
                    if (from !== null && !at) return NO_TAB;
                    const opener = at && isContent(at.tab) ? at : null;
                    const showing = contentTabs(window).filter(
                        (each): each is PageTab => each.kind === 'page' && each.page === page,
                    );
                    const onSubject = async () => {
                        for (const each of showing) {
                            const read = await subjectOf(user, each);
                            if (read !== null && read !== 'gone' && read.key === subject) return each;
                        }
                        return undefined;
                    };
                    // A plain open from an empty tab fills it; one for a subject still shows the tab showing it.
                    const fills = opener?.tab.kind === 'new' && subject === undefined;
                    let tab =
                        separate === true || fills
                            ? undefined
                            : subject === undefined
                              ? byRecency(window, showing)[0]
                              : await onSubject();
                    if (!tab) {
                        const group = opener?.group ?? focusedOf(window).group;
                        const beside = opener?.tab ?? null;
                        const reused = group.tabs.find(
                            (each): each is PageTab =>
                                each.kind === 'page' && each.page === page && each.preview === true,
                        );
                        if (preview === true && separate !== true && !fills && reused) {
                            tab = reused;
                        } else {
                            tab = { id: newId(), kind: 'page', session: ports.newSession(), page, target: null };
                            // A new tab of the same page copies the opener's statements; else it starts as the page's
                            // tab closed last was, with its statements and feature states; with neither, it inherits
                            // from lower levels.
                            const closed = window.closed[page];
                            if (opener?.tab.kind === 'page' && opener.tab.page === page) {
                                await ports.copyTabStatements(user, opener.tab.session, tab.session);
                            } else if (closed !== undefined) {
                                await ports.copyTabStatements(user, closed, tab.session);
                                await ports.copyTabState(user, closed, tab.session);
                            }
                            if (preview === true && separate !== true) {
                                await placePreview(user, window, group, tab, beside);
                            } else place(group, tab, beside);
                        }
                    }
                    activate(window, tab.id);
                    opened = tab.session;
                    return null;
                }).then((result) => (opened === null ? result : { ...result, outcome: { session: opened } }));
            },
            'tabs.new': ({ user, session }, { group: id }) =>
                change(user, session, async (window) => {
                    const group = id === undefined ? focusedOf(window).group : findGroup(window, id)?.group;
                    if (!group) return NO_GROUP;
                    const tab = emptyTab();
                    const at = group.tabs.findIndex((each) => each.id === group.active);
                    group.tabs.splice(at < 0 ? group.tabs.length : at + 1, 0, tab);
                    activate(window, tab.id);
                    return null;
                }),
            'tabs.newLayout': ({ user, session }, { name }) =>
                change(user, session, async (window) => {
                    const layout = newLayout(newId(), name, newGroup(newId()));
                    const at = window.root.tabs.findIndex((each) => each.id === window.root.active);
                    window.root.tabs.splice(at < 0 ? window.root.tabs.length : at + 1, 0, layout);
                    activate(window, layout.id);
                    return null;
                }),
            'tabs.rename': ({ user, session }, { id, name }) =>
                change(user, session, async (window) => {
                    const tab = findTab(window, id)?.tab;
                    if (!isLayout(tab)) return 'There is no such layout tab.';
                    tab.name = name;
                    return null;
                }),
            'tabs.activate': ({ user, session }, { id }) =>
                change(user, session, async (window) => {
                    if (!findTab(window, id)) return NO_TAB;
                    activate(window, id);
                    return null;
                }),
            'tabs.target': ({ user, session }, { id, target }) =>
                change(user, session, async (window) => {
                    const tab = findTab(window, id)?.tab;
                    if (tab?.kind !== 'page') return 'There is no such page tab.';
                    if (pageSpecs.get(tab.page)?.actsOnChat !== true) return 'This page is for no particular tab.';
                    if (target !== null && findTab(window, target)?.tab.kind !== 'chat')
                        return 'There is no such tab with messages.';
                    tab.target = target;
                    return null;
                }),
            'tabs.close': ({ user, session }, { id }) =>
                change(user, session, async (window) => {
                    if (!findTab(window, id)) return NO_TAB;
                    await close(user, window, id);
                    return null;
                }),
            'tabs.reopen': ({ user, session }) =>
                change(user, session, async (window) => {
                    for (let last = window.reopen?.pop(); last !== undefined; last = window.reopen?.pop()) {
                        const { tab, group: groupId, index } = last;
                        const isThere = isChat(tab)
                            ? (await ports.chatOf(user, tab.session)) !== null
                            : (await subjectOf(user, tab)) !== 'gone';
                        if (!isThere) {
                            await release(user, window, tab.session);
                            continue;
                        }
                        if (tab.kind === 'page' && window.closed[tab.page] === tab.session)
                            delete window.closed[tab.page];
                        const group = findGroup(window, groupId)?.group ?? focusedOf(window).group;
                        delete tab.preview;
                        group.tabs.splice(Math.min(index, group.tabs.length), 0, tab);
                        activate(window, tab.id);
                        return null;
                    }
                    return null;
                }),
            'tabs.duplicate': ({ user, session }, { id }) =>
                change(user, session, async (window) => {
                    const at = findTab(window, id);
                    if (!at || !isContent(at.tab)) return NO_TAB;
                    const copy = { ...(await copyOf(user, at.tab)), id: newId() };
                    delete copy.pinned;
                    if (isSessionTab(copy)) delete copy.preview;
                    at.group.tabs.splice(at.group.tabs.indexOf(at.tab) + 1, 0, copy);
                    activate(window, copy.id);
                    return null;
                }),
            'tabs.closeMany': ({ user, session }, which) =>
                change(user, session, async (window) => {
                    const of = which.which === 'all' ? null : findTab(window, which.of);
                    if (which.which !== 'all' && !of) return NO_TAB;
                    const group =
                        of?.group ??
                        (which.which === 'all' && which.group !== undefined
                            ? findGroup(window, which.group)?.group
                            : focusedOf(window).group);
                    if (!group) return NO_GROUP;
                    const from = which.which === 'right' ? group.tabs.indexOf(of!.tab) + 1 : 0;
                    const closing = group.tabs.slice(from).filter((tab) => tab.pinned !== true && tab !== of?.tab);
                    const active = group.active;
                    for (const tab of closing) await close(user, window, tab.id);
                    // If the active tab closed, show `of`, the tab the user acted on.
                    if (of && closing.some((tab) => tab.id === active)) activate(window, of.tab.id);
                    return null;
                }),
            'tabs.pin': ({ user, session }, { id, pinned }) =>
                change(user, session, async (window) => {
                    const tab = findTab(window, id)?.tab;
                    if (!tab) return NO_TAB;
                    if (pinned) tab.pinned = true;
                    else delete tab.pinned;
                    if (pinned && isSessionTab(tab)) delete tab.preview;
                    return null;
                }),
            'tabs.keep': ({ user, session }, { id }) =>
                change(user, session, async (window) => {
                    const tab = findTab(window, id)?.tab;
                    if (!tab) return NO_TAB;
                    if (isSessionTab(tab)) delete tab.preview;
                    return null;
                }),
            'tabs.move': ({ user, session }, { id, group: groupId, to }) =>
                change(user, session, async (window) => {
                    const found = findTab(window, id);
                    if (!found) return NO_TAB;
                    const named = groupId === undefined ? null : findGroup(window, groupId);
                    if (groupId !== undefined && !named) return NO_GROUP;
                    const group = named?.group ?? found.group;
                    if (isLayout(found.tab) && group !== window.root) return 'A layout tab stays in the top strip.';
                    if (group === found.group) {
                        const tabs = group.tabs;
                        tabs.splice(tabs.indexOf(found.tab), 1);
                        tabs.splice(Math.min(to, tabs.length), 0, found.tab);
                    } else {
                        if (isSessionTab(found.tab)) delete found.tab.preview;
                        remove(window, id);
                        group.tabs.splice(Math.min(to, group.tabs.length), 0, found.tab);
                    }
                    activate(window, id);
                    return null;
                }),
            'tabs.split': ({ user, session }, { id, group: groupId, side }) =>
                change(user, session, async (window) => {
                    const found = findTab(window, id);
                    const beside = findGroup(window, groupId);
                    if (!found) return NO_TAB;
                    if (!beside) return NO_GROUP;
                    if (!isContent(found.tab)) return 'A layout tab can’t be split off.';
                    if (!beside.layout) return NOT_IN_LAYOUT;
                    if (!split(window, id, beside.group as Group, side, newId()))
                        return 'The tab is its group’s only one.';
                    if (isSessionTab(found.tab)) delete found.tab.preview;
                    return null;
                }),
            'tabs.closeGroup': ({ user, session }, { group: groupId }) =>
                change(user, session, async (window) => {
                    const where = findGroup(window, groupId);
                    if (!where) return NO_GROUP;
                    if (!where.layout) return NOT_IN_LAYOUT;
                    // Tried on a copy first, so a refusal closes no tabs.
                    if (!dropGroup(structuredClone(window), groupId))
                        return 'No neighboring groups can take this group’s space.';
                    for (const tab of [...where.group.tabs]) await close(user, window, tab.id);
                    dropGroup(window, groupId);
                    return null;
                }),
            'tabs.collapse': ({ user, session }, { group, collapsed }) =>
                change(user, session, async (window) => {
                    if (!findGroup(window, group)) return NO_GROUP;
                    return collapse(window, group, collapsed) ? null : NOT_IN_LAYOUT;
                }),
            'tabs.resize': ({ user, session }, { layout: layoutId, path, axis, sizes }) =>
                change(user, session, async (window) => {
                    const layout = findTab(window, layoutId)?.tab;
                    if (!isLayout(layout)) return 'There is no such layout tab.';
                    return resize(layout, path, axis, sizes) ? null : 'There is no such grid.';
                }),
        },
    });

    return {
        feature,
        startWindow,
        // `all`: the home session first (shown by empty tabs), then each tab's session. `actsFor`
        // (`ViewContext.actsFor`): for a page acting on a chat, that chat tab's session, else null. `chat`: the chat
        // tab's session.
        async sessionsOf(
            user: User,
            home: string,
        ): Promise<{ all: { session: string; actsFor: string | null }[]; chat: string | null }> {
            const window = await ports.readWindow(user, home);
            if (!window) return { all: [{ session: home, actsFor: null }], chat: null };
            return {
                all: [
                    { session: home, actsFor: null },
                    ...contentTabs(window)
                        .filter(isSessionTab)
                        .map((tab) => ({
                            session: tab.session,
                            actsFor:
                                actsOnOf(window, tab, tab.kind === 'page' ? pageSpecs.get(tab.page) : undefined)
                                    ?.session ?? null,
                        })),
                ],
                chat: chatTabOf(window)?.session ?? null,
            };
        },
        // Calls `listener` after each change to the window's tabs. Returns an unsubscribe function.
        watch(user: User, home: string, listener: () => void): () => void {
            const key = watchKey(user, home);
            let listeners = watchers.get(key);
            if (!listeners) {
                listeners = new Set();
                watchers.set(key, listeners);
            }
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
                if (listeners.size === 0) watchers.delete(key);
            };
        },
        // Closes page tabs whose subject `changes` (as `storeChanged` gives it) deleted, in all the user's windows.
        // Rechecks only windows whose last check visited something in `changes`. Resolves when no change is left
        // unchecked.
        storeChanged(user: User, changes: unknown): Promise<void> {
            const key = user.handle;
            const checking: Checks = checks.get(key) ?? { list: null, windows: new Map(), changes: [], running: null };
            checks.set(key, checking);
            checking.changes.push(changes);
            checking.running ??= (async () => {
                try {
                    while (checking.changes.length > 0) await check(user, checking, checking.changes.splice(0));
                } finally {
                    checking.running = null;
                }
            })();
            return checking.running;
        },
        // Drops the user's check state; for a closed account, whose store is gone.
        closeUser(user: User): void {
            checks.delete(user.handle);
        },
        // Closes every chat tab in these histories in all the user's windows; for when they are deleted.
        async historiesDeleted(user: User, histories: readonly string[]): Promise<void> {
            if (histories.length === 0) return;
            const deleted = new Set<string | null>(histories);
            for (const home of await ports.windows(user)) {
                await serialized(user, home, async () => {
                    const window = await ports.readWindow(user, home);
                    if (!window) return;
                    let closed = false;
                    for (const tab of contentTabs(window)) {
                        if (!isChat(tab) || !deleted.has(await ports.historyOf(user, tab.session))) continue;
                        await close(user, window, tab.id, false);
                        closed = true;
                    }
                    if (closed) await write(user, home, window);
                });
            }
        },
    };
}
