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
    // Home session of each window.
    windows(user: User): Promise<string[]>;
    // Home session of the last used window; in a store from before windows, the session of the last used tab.
    lastUsed(user: User): Promise<string | null>;
    used(user: User, home: string): Promise<void>;
    newSession(): string;
    // New session with a copy of `from`'s history and position; null if `from` has no history.
    forkSession(user: User, from: string): Promise<string | null>;
    // Copies `from`'s tab-level settings statements to `to`, unless `to` already has some.
    copyTabStatements(user: User, from: string, to: string): Promise<void>;
    // Copies the area states (`@st/server-ui` `SessionStore`) of `from` to `to`.
    copyTabState(user: User, from: string, to: string): Promise<void>;
    // Returns the rejection reason, or null on success. `go` null: enter the tree as `tabs.open` does with no `go`.
    goTo(user: User, session: string, chat: ChatOwner, go: Go | null): Promise<string | null>;
    // Deletes the session and its area states.
    deleteSession(user: User, session: string): Promise<void>;
    named(user: User, session: string): Promise<boolean>;
    // Tree containing the session, or null.
    treeOf(user: User, session: string): Promise<string | null>;
    // Name and image of the tree's character or group; null if the tree has no owner.
    chatOf(user: User, tree: string): Promise<Title>;
    // A store reading that records what it visits (`@st/server-ui` `UiOptions.reading`).
    reading(): Reading;
};

// A page a tab can show. `subject`: what the page edits in a session, as its area defines it.
export type Page = PageSpec & { subject?: Subject };

// `chat`: session of the window's chat tab; legacy requests act for it (docs/design/tabs.md, stage 1).
export type Started = { home: string; chat: string | null };

const newId = (): string => crypto.randomUUID();

const emptyTab = (): StoredTab => ({ id: newId(), kind: 'new' });

const isSessionTab = (tab: StoredTab): tab is SessionTab => tab.kind !== 'new';

// Chat tab a page tab acts on: its `target`, else the last chat tab; null unless the page has `actsOnChat`.
const actsOnOf = (window: Stored, tab: StoredTab, spec: PageSpec | undefined) => {
    if (tab.kind !== 'page' || spec?.actsOnChat !== true) return null;
    return (
        allTabs(window)
            .filter(isChat)
            .find((each) => each.id === tab.target) ?? lastChatOf(window)
    );
};

// `pages`: pages a tab can show.
export function tabsArea(ports: Ports, pages: readonly Page[] = []) {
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

    // Writes a window with one empty tab in main; copies side area sizes and `placed` from `areasOf`.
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
     * `home`: the window's home session. If null, duplicates the window whose home is `from`; with no `from`, makes a
     * new window with the statements and side area sizes of the last used window. A window that isn't stored, or is
     * stored in an outdated form, starts with one empty tab.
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
            // `write` already marked the list changed.
            return { changed: [], own: [VIEW] };
        });

    // Cleanup for a tab removed from the window: page tabs targeting it fall back to the last chat tab, and its
    // session is deleted unless named.
    const forget = async (user: User, window: Stored, tab: StoredTab) => {
        for (const each of allTabs(window)) if (each.kind === 'page' && each.target === tab.id) each.target = null;
        if (tab.kind !== 'new' && !(await ports.named(user, tab.session))) await ports.deleteSession(user, tab.session);
    };

    const close = async (user: User, window: Stored, id: string) => {
        const removed = remove(window, id);
        if (removed) await forget(user, window, removed.tab);
    };

    /**
     * Places `tab` in `group` as its preview tab (docs/design/tabs.md, "Opening"), at the position `place` gives from
     * `from`. It replaces the group's existing preview tab, unless `from` is an empty tab, which it replaces instead.
     * The old preview tab closes, except a chat tab: a window has only one chat tab (stage 6), so it is made permanent.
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

    // Closes the window's page tabs whose subject is 'gone'. Returns what it visited, which decides when to recheck.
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

    // Session whose tab-level statements a tab opened from `from` copies: `from`'s, or the window's home if `from` is
    // an empty tab or null.
    const statementsFrom = (home: string, from: StoredTab | null) =>
        from && from.kind !== 'new' ? from.session : home;

    // The legacy page renders the single chat in main until chats render per tab (docs/design/tabs.md, stage 6).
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
                    // Before changing the window, so a rejection doesn't delete a replaced preview tab's session.
                    const rejected = await ports.goTo(user, tab.session, chat, go ?? null);
                    if (rejected !== null) return rejected;
                    if (!kept) {
                        if (preview === true) await placePreview(user, window, group, tab, shown);
                        else place(group, tab, shown);
                    } else if (shown?.kind === 'new') {
                        // One chat tab per window (docs/design/tabs.md, stage 7): move it to the empty tab's place.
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
                            // A new tab of the same page copies the opener's statements; otherwise it inherits from
                            // lower levels.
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
                    // If the active tab closed, show `of`, the tab the user acted on.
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
        // Closes every chat tab in `tree` in all the user's windows; for when the tree, or its character or group, is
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
