import { actions, VIEW } from './protocol.ts';
import type { Go, ListView, NodeView, Side, Tab, Title } from './protocol.ts';
import {
    SIZE,
    activate,
    activeIn,
    activeOf,
    allTabs,
    chatTabOf,
    emptyWindow,
    findGroup,
    findTab,
    focusedOf,
    groupIn,
    groupOf,
    groupsOf,
    isChat,
    lastChatOf,
    place,
    placed,
    remove,
    resize,
    split,
} from './layout.ts';
import type { ChatTab, Group, Node, PageTab, SessionTab, Stored, StoredTab } from './layout.ts';
import { defineArea, entity } from '@st/server-ui';
import type { ActionResult, Reading, Subject, User, Visited } from '@st/server-ui';
import type { ChatOwner, PageSpec } from '@st/protocol';

export type { Stored, StoredTab } from './layout.ts';

export type Ports = {
    readWindow(user: User, home: string): Promise<Stored | null>;
    writeWindow(user: User, home: string, window: Stored): Promise<void>;
    // Every window's home session.
    windows(user: User): Promise<string[]>;
    // The home session of the window used last; in a store from before windows, the session of the tab used last.
    lastUsed(user: User): Promise<string | null>;
    used(user: User, home: string): Promise<void>;
    newSession(): string;
    // A new session whose history is `from`'s, at `from`'s place; null when `from` has none.
    forkSession(user: User, from: string): Promise<string | null>;
    // Gives `to` the tab-level settings statements `from` makes, unless it makes some already.
    copyTabStatements(user: User, from: string, to: string): Promise<void>;
    // Gives `to` the areas' states for `from` (`@st/server-ui` `SessionStore`).
    copyTabState(user: User, from: string, to: string): Promise<void>;
    // Why the session couldn't go there, or null. `go` null: into the tree as `tabs.open` with no `go`.
    goTo(user: User, session: string, chat: ChatOwner, go: Go | null): Promise<string | null>;
    // Deletes the session and the areas' states for it.
    deleteSession(user: User, session: string): Promise<void>;
    named(user: User, session: string): Promise<boolean>;
    // The tree the session is in, or null.
    treeOf(user: User, session: string): Promise<string | null>;
    // The tree's character or group, its name and image; null when it is no one's.
    chatOf(user: User, tree: string): Promise<Title>;
    // A reading of the user's store, which tells what it read (`@st/server-ui` `UiOptions.reading`).
    reading(): Reading;
};

// A page a tab can show, with what its area names as what the page edits in a session.
export type Page = PageSpec & { subject?: Subject };

// `chat`: the session of the window's chat tab, which old code's requests act for (docs/design/tabs.md, stage 1).
export type Started = { home: string; chat: string | null };

const newId = (): string => crypto.randomUUID();

const emptyTab = (): StoredTab => ({ id: newId(), kind: 'new' });

const isSessionTab = (tab: StoredTab): tab is SessionTab => tab.kind !== 'new';

// The chat tab a page acts on: none for a page that acts on no chat.
const actsOnOf = (window: Stored, tab: StoredTab, spec: PageSpec | undefined) => {
    if (tab.kind !== 'page' || spec?.actsOnChat !== true) return null;
    return (
        allTabs(window)
            .filter(isChat)
            .find((each) => each.id === tab.target) ?? lastChatOf(window)
    );
};

// `pages`: the pages a tab can show.
export function tabsArea(ports: Ports, pages: readonly Page[] = []) {
    const pageSpecs = new Map(pages.map((spec) => [spec.id, spec]));

    // Runs `read` as one reading of the store, giving what it read.
    const within = async <T>(read: () => Promise<T>): Promise<{ value: T; visited: Visited }> => {
        const one = ports.reading();
        try {
            return { value: await one.run(read), visited: one.visited() };
        } finally {
            one.end();
        }
    };

    // Runs each change of a window after the one before, in a reading of its own: it reads the window as the change
    // before left it, not as the caller's reading saw it before its turn.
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

    // A window showing one empty tab in its main area; its side areas' sizes, and where pages open, are `areasOf`'s.
    const make = async (user: User, home: string, areasOf: Stored | null): Promise<Stored> => {
        const window = emptyWindow(newId(), emptyTab());
        if (areasOf) {
            window.size = { ...areasOf.size };
            window.placed = { ...areasOf.placed };
        }
        await write(user, home, window);
        return window;
    };

    const duplicate = async (user: User, fromHome: string, from: Stored): Promise<{ home: string; window: Stored }> => {
        const home = ports.newSession();
        await ports.copyTabStatements(user, fromHome, home);
        await ports.copyTabState(user, fromHome, home);
        const copyOf = async (tab: StoredTab): Promise<StoredTab | null> => {
            if (tab.kind === 'new') return { ...tab };
            if (tab.kind === 'chat') {
                const session = await forkTab(user, tab.session);
                if (session === null) return null;
                await ports.copyTabState(user, tab.session, session);
                return { ...tab, session };
            }
            const session = ports.newSession();
            await ports.copyTabStatements(user, tab.session, session);
            await ports.copyTabState(user, tab.session, session);
            return { ...tab, session };
        };
        const window: Stored = structuredClone(from);
        const lost: string[] = [];
        for (const { tab, group } of placed(window)) {
            const copy = await copyOf(tab);
            if (copy) group.tabs[group.tabs.indexOf(tab)] = copy;
            else lost.push(tab.id);
        }
        for (const id of lost) remove(window, id);
        const has = (id: string | null) => findTab(window, id) !== null;
        for (const tab of allTabs(window)) if (tab.kind === 'page' && !has(tab.target)) tab.target = null;
        if (!has(window.lastChat)) window.lastChat = null;
        await write(user, home, window);
        return { home, window };
    };

    const startedOf = (home: string, window: Stored): Started => ({
        home,
        chat: chatTabOf(window)?.session ?? null,
    });

    /**
     * Starts a window's page. `home`: the window's own home session; null for a window that needs one, a duplicate of
     * the window `from` is the home of, or with no `from` a new window, which states what the window used last states
     * and has its side areas' sizes. A window that isn't kept, or not in the form it is kept in now, starts with one
     * empty tab.
     */
    const startWindow = async (user: User, { home, from }: { home: string | null; from: string | null }) => {
        if (home !== null) {
            const started = await serialized(user, home, async () =>
                startedOf(home, (await ports.readWindow(user, home)) ?? (await make(user, home, null))),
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
        if (last !== null) await ports.copyTabStatements(user, last, made);
        const window = await make(user, made, last === null ? null : await ports.readWindow(user, last));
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
            // The window is stored: the write marks the list by itself.
            return { changed: [], own: [VIEW] };
        });

    // What goes with a tab taken out of the window: pages that targeted it act on the chat tab the user was in last,
    // and its session unless it is named.
    const forget = async (user: User, window: Stored, tab: StoredTab) => {
        for (const each of allTabs(window)) if (each.kind === 'page' && each.target === tab.id) each.target = null;
        if (tab.kind !== 'new' && !(await ports.named(user, tab.session))) await ports.deleteSession(user, tab.session);
    };

    // Closes the tab (`remove`).
    const close = async (user: User, window: Stored, id: string) => {
        const removed = remove(window, id);
        if (removed) await forget(user, window, removed.tab);
    };

    /**
     * Puts `tab`, opened plainly, in `group` as its preview tab (docs/design/tabs.md, "Opening"), where `place` puts it
     * from `from`, except that it takes the place of the group's preview tab unless `from` is an empty tab, which turns
     * into it. The preview tab it replaces closes, except the chat tab, which the window keeps while it has only one
     * (stage 6): that one becomes permanent.
     */
    const placePreview = async (user: User, window: Stored, group: Group, tab: SessionTab, from: StoredTab | null) => {
        const old = group.tabs.find((each) => isSessionTab(each) && each.preview === true) as SessionTab | undefined;
        if (old?.kind === 'chat') delete old.preview;
        const replaced = old !== undefined && old.kind !== 'chat' ? old : null;
        if (replaced && from?.kind !== 'new') {
            group.tabs[group.tabs.indexOf(replaced)] = tab;
            if (group.active === replaced.id) group.active = tab.id;
            window.recent = window.recent.filter((each) => each !== replaced.id);
            await forget(user, window, replaced);
        } else {
            place(group, tab, from);
            if (replaced) await close(user, window, replaced.id);
        }
        if (tab.pinned !== true) tab.preview = true;
    };

    const subjectOf = (user: User, tab: StoredTab) => {
        if (tab.kind !== 'page') return Promise.resolve(null);
        const subject = pageSpecs.get(tab.page)?.subject;
        return subject ? subject(user, tab.session) : Promise.resolve(null);
    };

    // Closes the window's page tabs whose subject is gone; what it read of the store decides when to check again.
    const closeGone = (user: User, home: string) =>
        serialized(user, home, async () => {
            const { value, visited } = await within(async () => {
                const window = await ports.readWindow(user, home);
                const gone: string[] = [];
                for (const tab of window ? allTabs(window) : [])
                    if ((await subjectOf(user, tab)) === 'gone') gone.push(tab.id);
                return { window, gone };
            });
            const { window, gone } = value;
            if (window && gone.length > 0) {
                for (const id of gone) await close(user, window, id);
                await write(user, home, window);
            }
            return visited;
        });

    // By user: what the last listing of the windows read, what each window's last check read (null: not checked since
    // it was listed or since a check failed), and the changes not checked against them yet.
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

    const nodeView = (node: Node): NodeView =>
        node.type === 'group'
            ? { type: 'group', id: node.id, tabs: node.tabs.map((tab) => tab.id), active: node.active }
            : { type: 'split', dir: node.dir, sizes: node.sizes, children: node.children.map(nodeView) };

    const readList = async ({ user, session }: { user: User; session: string }): Promise<ListView> => {
        const window = (await ports.readWindow(user, session)) ?? emptyWindow('main', null);
        const tabs: Tab[] = [];
        for (const { tab, group, area } of placed(window)) {
            const tree = tab.kind === 'chat' ? await ports.treeOf(user, tab.session) : null;
            const subject = await subjectOf(user, tab);
            tabs.push(
                entity(`tabs.tab:${tab.kind === 'new' ? `new:${tab.id}` : tab.session}`, {
                    id: tab.id,
                    kind: tab.kind,
                    session: tab.kind === 'new' ? null : tab.session,
                    title: tree === null ? null : await ports.chatOf(user, tree),
                    subject: subject === null || subject === 'gone' || subject.name === '' ? null : subject.name,
                    status: 'idle' as const,
                    page: tab.kind === 'page' ? tab.page : null,
                    actsOn:
                        actsOnOf(window, tab, tab.kind === 'page' ? pageSpecs.get(tab.page) : undefined)?.id ?? null,
                    target: tab.kind === 'page' ? tab.target : null,
                    pinned: tab.pinned === true,
                    preview: isSessionTab(tab) && tab.preview === true,
                    group: group.id,
                    area,
                }),
            );
        }
        const side = (area: Side) => {
            const node = window.areas[area];
            return node ? nodeView(node) : null;
        };
        return {
            tabs,
            areas: {
                main: nodeView(window.areas.main),
                left: side('left'),
                right: side('right'),
                bottom: side('bottom'),
            },
            focus: focusedOf(window).group.id,
            active: activeOf(window)?.id ?? null,
            shown: window.shown,
            size: window.size,
            listOpen: window.listOpen,
            lastChat: lastChatOf(window)?.id ?? null,
        };
    };

    // The session a tab opened from `from` copies its tab-level statements from: `from`'s, or the window's for an
    // empty tab or none.
    const statementsFrom = (home: string, from: StoredTab | null) =>
        from && from.kind !== 'new' ? from.session : home;

    // The old page draws the one chat in the main area until chats are drawn per tab (docs/design/tabs.md, stage 6).
    const CHAT_STAYS = 'The chat tab stays in the main area.';

    const area = defineArea({
        schemas: actions,
        views: { [VIEW]: readList },
        actions: {
            'tabs.open': ({ user, session }, { chat, go, preview }) =>
                change(user, session, async (window) => {
                    const group = groupIn(window, 'main', newId);
                    const shown = activeIn(group);
                    const kept = chatTabOf(window);
                    const tab: ChatTab = kept ?? { id: newId(), kind: 'chat', session: ports.newSession() };
                    if (!kept) {
                        await ports.copyTabStatements(user, statementsFrom(session, activeOf(window)), tab.session);
                    }
                    // Before the window changes: a preview tab replaced would have lost its session for nothing.
                    const rejected = await ports.goTo(user, tab.session, chat, go ?? null);
                    if (rejected !== null) return rejected;
                    if (!kept) {
                        if (preview === true) await placePreview(user, window, group, tab, shown);
                        else place(group, tab, shown);
                    } else if (shown?.kind === 'new') {
                        // The window has one chat tab (docs/design/tabs.md, stage 7): it takes the empty tab's place.
                        remove(window, tab.id);
                        place(findGroup(window, group.id)?.group ?? groupIn(window, 'main', newId), tab, shown);
                    }
                    if (preview === false) delete tab.preview;
                    activate(window, tab.id);
                    return null;
                }),
            'tabs.openPage': ({ user, session }, payload) => {
                const { page, from, new: separate, area: into, preview, subject } = payload;
                let opened: string | null = null;
                return change(user, session, async (window) => {
                    const spec = pageSpecs.get(page);
                    if (!spec) return 'There is no such page.';
                    const opener = from === null ? null : (findTab(window, from)?.tab ?? null);
                    if (from !== null && !opener) return 'There is no such tab.';
                    const showing = allTabs(window).filter(
                        (each): each is PageTab => each.kind === 'page' && each.page === page,
                    );
                    const rank = (tab: StoredTab) => {
                        const at = window.recent.indexOf(tab.id);
                        return at < 0 ? Infinity : at;
                    };
                    const onSubject = async () => {
                        for (const each of showing) {
                            const read = await subjectOf(user, each);
                            if (read !== null && read !== 'gone' && read.key === subject) return each;
                        }
                        return undefined;
                    };
                    let tab =
                        separate === true
                            ? undefined
                            : subject === undefined
                              ? showing.toSorted((a, b) => rank(a) - rank(b))[0]
                              : await onSubject();
                    if (!tab) {
                        const target = into ?? window.placed[page] ?? spec.area ?? 'main';
                        const group = groupIn(window, target, newId);
                        const at = from === null ? null : findTab(window, from);
                        const beside = from === null ? null : at?.group === group ? at.tab : activeIn(group);
                        const reused = group.tabs.find(
                            (each): each is PageTab =>
                                each.kind === 'page' && each.page === page && each.preview === true,
                        );
                        if (preview === true && separate !== true && reused) {
                            tab = reused;
                        } else {
                            tab = { id: newId(), kind: 'page', session: ports.newSession(), page, target: null };
                            // Another tab of a page is a copy of the one it came from; else it starts from the levels
                            // below
                            if (opener?.kind === 'page' && opener.page === page) {
                                await ports.copyTabStatements(user, opener.session, tab.session);
                            }
                            if (preview === true && separate !== true) {
                                await placePreview(user, window, group, tab, beside);
                            } else place(group, tab, beside);
                        }
                        window.placed[page] = target;
                    }
                    activate(window, tab.id);
                    opened = tab.session;
                    return null;
                }).then((result) => (opened === null ? result : { ...result, outcome: { session: opened } }));
            },
            'tabs.new': ({ user, session }, { group: id }) =>
                change(user, session, async (window) => {
                    const group = id === undefined ? focusedOf(window).group : findGroup(window, id)?.group;
                    if (!group) return 'There is no such group.';
                    const tab = emptyTab();
                    const at = group.tabs.findIndex((each) => each.id === group.active);
                    group.tabs.splice(at < 0 ? group.tabs.length : at + 1, 0, tab);
                    activate(window, tab.id);
                    return null;
                }),
            'tabs.activate': ({ user, session }, { id }) =>
                change(user, session, async (window) => {
                    if (!findTab(window, id)) return 'There is no such tab.';
                    activate(window, id);
                    return null;
                }),
            'tabs.target': ({ user, session }, { id, target }) =>
                change(user, session, async (window) => {
                    const tab = findTab(window, id)?.tab;
                    if (tab?.kind !== 'page') return 'There is no such page tab.';
                    if (pageSpecs.get(tab.page)?.actsOnChat !== true) return 'This page acts on no chat.';
                    if (target !== null && findTab(window, target)?.tab.kind !== 'chat')
                        return 'There is no such chat tab.';
                    tab.target = target;
                    return null;
                }),
            'tabs.close': ({ user, session }, { id }) =>
                change(user, session, async (window) => {
                    if (!findTab(window, id)) return 'There is no such tab.';
                    await close(user, window, id);
                    return null;
                }),
            'tabs.closeMany': ({ user, session }, which) =>
                change(user, session, async (window) => {
                    const of = which.which === 'all' ? null : findTab(window, which.of);
                    if (which.which !== 'all' && !of) return 'There is no such tab.';
                    const group =
                        of?.group ??
                        (which.which === 'all' && which.group !== undefined
                            ? findGroup(window, which.group)?.group
                            : focusedOf(window).group);
                    if (!group) return 'There is no such group.';
                    const from = which.which === 'right' ? group.tabs.indexOf(of!.tab) + 1 : 0;
                    const closing = group.tabs.slice(from).filter((tab) => tab.pinned !== true && tab !== of?.tab);
                    const active = group.active;
                    for (const tab of closing) await close(user, window, tab.id);
                    // The active tab closed, `of` is shown, as the tab the user acted on.
                    if (of && closing.some((tab) => tab.id === active)) activate(window, of.tab.id);
                    return null;
                }),
            'tabs.pin': ({ user, session }, { id, pinned }) =>
                change(user, session, async (window) => {
                    const tab = findTab(window, id)?.tab;
                    if (!tab) return 'There is no such tab.';
                    if (pinned) tab.pinned = true;
                    else delete tab.pinned;
                    if (pinned && isSessionTab(tab)) delete tab.preview;
                    return null;
                }),
            'tabs.keep': ({ user, session }, { id }) =>
                change(user, session, async (window) => {
                    const tab = findTab(window, id)?.tab;
                    if (!tab) return 'There is no such tab.';
                    if (isSessionTab(tab)) delete tab.preview;
                    return null;
                }),
            'tabs.move': ({ user, session }, { id, group: groupId, area: into, to }) =>
                change(user, session, async (window) => {
                    const found = findTab(window, id);
                    if (!found) return 'There is no such tab.';
                    const named = groupId === undefined ? null : findGroup(window, groupId);
                    if (groupId !== undefined && !named) return 'There is no such group.';
                    const target = named?.area ?? into ?? found.area;
                    if (found.tab.kind === 'chat' && target !== 'main') return CHAT_STAYS;
                    if (named?.group === found.group || (!named && target === found.area && into === undefined)) {
                        const tabs = found.group.tabs;
                        tabs.splice(tabs.indexOf(found.tab), 1);
                        tabs.splice(Math.min(to, tabs.length), 0, found.tab);
                    } else {
                        if (isSessionTab(found.tab)) delete found.tab.preview;
                        remove(window, id);
                        const group = named
                            ? (findGroup(window, named.group.id)?.group ?? groupIn(window, target, newId))
                            : groupIn(window, target, newId);
                        group.tabs.splice(Math.min(to, group.tabs.length), 0, found.tab);
                        if (found.tab.kind === 'page') window.placed[found.tab.page] = target;
                    }
                    activate(window, id);
                    return null;
                }),
            'tabs.split': ({ user, session }, { id, group: groupId, side: towards }) =>
                change(user, session, async (window) => {
                    const found = findTab(window, id);
                    const beside = findGroup(window, groupId);
                    if (!found) return 'There is no such tab.';
                    if (!beside) return 'There is no such group.';
                    if (found.tab.kind === 'chat' && beside.area !== 'main') return CHAT_STAYS;
                    if (!split(window, id, beside.group, towards, newId())) return 'The tab is its group’s only one.';
                    if (isSessionTab(found.tab)) delete found.tab.preview;
                    if (found.tab.kind === 'page') window.placed[found.tab.page] = beside.area;
                    return null;
                }),
            'tabs.resize': ({ user, session }, { area: where, path, sizes }) =>
                change(user, session, async (window) =>
                    resize(window, where, path, sizes) ? null : 'There is no such split.',
                ),
            'tabs.showArea': ({ user, session }, { area: side, shown }) =>
                change(user, session, async (window) => {
                    const node = window.areas[side];
                    if (!node) return 'That area holds no tabs.';
                    window.shown[side] = shown;
                    if (shown) window.focus = groupsOf(node)[0]!.id;
                    else if (findGroup(window, window.focus)?.area === side) window.focus = groupOf(window, 'main')!.id;
                    return null;
                }),
            'tabs.sizeArea': ({ user, session }, { area: side, size }) =>
                change(user, session, async (window) => {
                    window.size[side] = Math.round(Math.min(SIZE.most, Math.max(SIZE.least, size)));
                    return null;
                }),
            'tabs.showList': ({ user, session }, { open }) =>
                change(user, session, async (window) => {
                    window.listOpen = open;
                    return null;
                }),
        },
    });

    return {
        area,
        startWindow,
        // The sessions the window shows, its own first (what its empty tabs show), then its tabs', each with the
        // session it acts for (`ViewContext.actsFor`): for a page acting on a chat, the session of the chat tab it acts
        // on, else null; and its chat tab's.
        async sessionsOf(
            user: User,
            home: string,
        ): Promise<{ all: { session: string; actsFor: string | null }[]; chat: string | null }> {
            const window = await ports.readWindow(user, home);
            if (!window) return { all: [{ session: home, actsFor: null }], chat: null };
            return {
                all: [
                    { session: home, actsFor: null },
                    ...allTabs(window)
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
        // Calls `listener` after each change of the window's tabs, until the returned unwatch.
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
        // Closes, in every window of the user's, the page tabs whose subject the store's change deleted: those whose
        // check read what `changes` (as `storeChanged` gives it) changed are checked again. Resolves once no change is
        // left unchecked.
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
        // Forgets what the user's checks read, as for a user whose account is closed: what the store they read is gone.
        closeUser(user: User): void {
            checks.delete(user.handle);
        },
        // Closes every chat tab in the tree, in every window of the user's: its tree, or its character or group, is
        // deleted.
        async treeDeleted(user: User, tree: string): Promise<void> {
            for (const home of await ports.windows(user)) {
                await serialized(user, home, async () => {
                    const window = await ports.readWindow(user, home);
                    if (!window) return;
                    let closed = false;
                    for (const tab of allTabs(window)) {
                        if (tab.kind !== 'chat' || (await ports.treeOf(user, tab.session)) !== tree) continue;
                        await close(user, window, tab.id);
                        closed = true;
                    }
                    if (closed) await write(user, home, window);
                });
            }
        },
    };
}
