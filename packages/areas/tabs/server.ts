import { actions, HOME, VIEW } from './protocol.ts';
import type { Go, ListView, Tab, Title } from './protocol.ts';
import { defineArea, entity } from '@st/server-ui';
import type { ActionResult, Reading, Subject, User, Visited } from '@st/server-ui';
import type { ChatOwner, PageSpec } from '@st/protocol';

// `page`, `target` and `pinned` as `Tab`'s; a page kept before targets has none.
export type StoredTab =
    | { id: string; kind: 'home'; session: string }
    | { id: string; kind: 'chat'; session: string; pinned?: true }
    | { id: string; kind: 'page'; session: string; page: string; target?: string | null; pinned?: true };

// A window as it is kept: Home first, its session the window's home session. `lastChat`: the chat tab the user was in
// last, which pages acting on a chat act on unless they target another; a window kept before it has none.
export type Stored = { tabs: StoredTab[]; active: string; listOpen: boolean; lastChat?: string | null };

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

const chatTabOf = (window: Stored): StoredTab | null => window.tabs.find((tab) => tab.kind === 'chat') ?? null;

// The active tab when it is a chat tab, else the first chat tab.
const activeChatOf = (window: Stored): StoredTab | null => {
    const active = window.tabs.find((tab) => tab.id === window.active);
    return active?.kind === 'chat' ? active : chatTabOf(window);
};

// The chat tab the user was in last, else the active or first chat tab.
const lastChatOf = (window: Stored): StoredTab | null =>
    window.tabs.find((tab) => tab.kind === 'chat' && tab.id === window.lastChat) ?? activeChatOf(window);

// The chat tab a page acts on: none for a page that acts on no chat.
const actsOnOf = (window: Stored, tab: StoredTab, spec: PageSpec | undefined): StoredTab | null => {
    if (tab.kind !== 'page' || spec?.actsOnChat !== true) return null;
    return window.tabs.find((each) => each.kind === 'chat' && each.id === tab.target) ?? lastChatOf(window);
};

// Makes the tab active; a chat tab is then the one the user was in last.
const activate = (window: Stored, tab: StoredTab) => {
    window.active = tab.id;
    if (tab.kind === 'chat') window.lastChat = tab.id;
    window.listOpen = false;
};

const homeTab = (session: string): StoredTab => ({ id: HOME, kind: 'home', session });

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

    // The chat a new window's chat tab forks: the active chat tab of the window `last` is the home of, or `last`
    // itself when it is a session from before windows that is in a tree.
    const chatSourceOf = async (user: User, last: string | null): Promise<string | null> => {
        if (last === null) return null;
        const window = await ports.readWindow(user, last);
        if (window) return activeChatOf(window)?.session ?? null;
        return (await ports.treeOf(user, last)) === null ? null : last;
    };

    const make = async (user: User, home: string, chatFrom: string | null): Promise<Stored> => {
        const chat = chatFrom === null ? null : await forkTab(user, chatFrom);
        const tabs = [homeTab(home)];
        if (chat !== null) tabs.push({ id: newId(), kind: 'chat', session: chat });
        const window: Stored = { tabs, active: HOME, listOpen: false };
        activate(window, tabs.at(-1)!);
        await write(user, home, window);
        return window;
    };

    const duplicate = async (user: User, from: Stored): Promise<{ home: string; window: Stored }> => {
        const fromHome = from.tabs[0]!.session;
        const home = ports.newSession();
        await ports.copyTabStatements(user, fromHome, home);
        await ports.copyTabState(user, fromHome, home);
        const tabs = [homeTab(home)];
        for (const tab of from.tabs.slice(1)) {
            if (tab.kind !== 'page') {
                const session = await forkTab(user, tab.session);
                if (session === null) continue;
                await ports.copyTabState(user, tab.session, session);
                tabs.push({ ...tab, session });
            } else {
                const session = ports.newSession();
                await ports.copyTabStatements(user, tab.session, session);
                await ports.copyTabState(user, tab.session, session);
                tabs.push({ ...tab, session });
            }
        }
        const has = (id: string | null | undefined) => tabs.some((tab) => tab.id === id);
        for (const tab of tabs) if (tab.kind === 'page' && !has(tab.target)) tab.target = null;
        const window = {
            tabs,
            active: has(from.active) ? from.active : HOME,
            listOpen: from.listOpen,
            lastChat: has(from.lastChat) ? (from.lastChat ?? null) : null,
        };
        await write(user, home, window);
        return { home, window };
    };

    const startedOf = (home: string, window: Stored): Started => ({
        home,
        chat: chatTabOf(window)?.session ?? null,
    });

    /**
     * Starts a window's page. `home`: the window's own home session; null for a window that needs one, a duplicate of
     * the window `from` is the home of, or with no `from` a new window: Home and a fork of the active chat tab of the
     * window used last. A home session with no window is one from before windows: its window's chat tab forks it.
     */
    const startWindow = async (user: User, { home, from }: { home: string | null; from: string | null }) => {
        if (home !== null) {
            const started = await serialized(user, home, async () => {
                const window =
                    (await ports.readWindow(user, home)) ??
                    (await make(
                        user,
                        home,
                        (await ports.treeOf(user, home)) === null
                            ? await chatSourceOf(user, await ports.lastUsed(user))
                            : home,
                    ));
                return startedOf(home, window);
            });
            await ports.used(user, started.home);
            return started;
        }
        const source = from === null ? null : await ports.readWindow(user, from);
        if (source) {
            const made = await duplicate(user, source);
            await ports.used(user, made.home);
            return startedOf(made.home, made.window);
        }
        const last = from ?? (await ports.lastUsed(user));
        const made = ports.newSession();
        if (last !== null) await ports.copyTabStatements(user, last, made);
        const window = await make(user, made, await chatSourceOf(user, last));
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

    // Closes the tab; if it is the active one, the first tab right of it is active, else the last left of it. Pages
    // that targeted it act on the chat tab the user was in last.
    const close = async (user: User, window: Stored, id: string) => {
        const at = window.tabs.findIndex((tab) => tab.id === id);
        const tab = window.tabs[at]!;
        window.tabs.splice(at, 1);
        if (window.active === id) window.active = (window.tabs[at] ?? window.tabs[at - 1])!.id;
        if (window.lastChat === id) window.lastChat = null;
        for (const each of window.tabs) if (each.kind === 'page' && each.target === id) each.target = null;
        if (tab.kind !== 'home' && !(await ports.named(user, tab.session)))
            await ports.deleteSession(user, tab.session);
    };

    const subjectOf = (user: User, tab: StoredTab) => {
        const subject = tab.kind === 'page' ? pageSpecs.get(tab.page)?.subject : undefined;
        return subject ? subject(user, tab.session) : Promise.resolve(null);
    };

    // Closes the window's page tabs whose subject is gone; what it read of the store decides when to check again.
    const closeGone = (user: User, home: string) =>
        serialized(user, home, async () => {
            const { value, visited } = await within(async () => {
                const window = await ports.readWindow(user, home);
                const gone: string[] = [];
                for (const tab of window?.tabs ?? []) if ((await subjectOf(user, tab)) === 'gone') gone.push(tab.id);
                return { window, gone };
            });
            const { window, gone } = value;
            if (window && gone.length > 0) {
                for (const id of gone) if (window.tabs.some((tab) => tab.id === id)) await close(user, window, id);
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

    const readList = async ({ user, session }: { user: User; session: string }): Promise<ListView> => {
        const window = (await ports.readWindow(user, session)) ?? {
            tabs: [homeTab(session)],
            active: HOME,
            listOpen: false,
        };
        const titles = new Map<string, Title>();
        const subjects = new Map<string, string | null>();
        for (const tab of window.tabs) {
            const tree = tab.kind === 'chat' ? await ports.treeOf(user, tab.session) : null;
            titles.set(tab.id, tree === null ? null : await ports.chatOf(user, tree));
            const subject = await subjectOf(user, tab);
            subjects.set(tab.id, subject === null || subject === 'gone' || subject.name === '' ? null : subject.name);
        }
        const tabs: Tab[] = window.tabs.map((tab) =>
            entity(`tabs.tab:${tab.session}`, {
                id: tab.id,
                kind: tab.kind,
                session: tab.session,
                title: titles.get(tab.id) ?? null,
                subject: subjects.get(tab.id) ?? null,
                status: 'idle' as const,
                page: tab.kind === 'page' ? tab.page : null,
                actsOn: actsOnOf(window, tab, tab.kind === 'page' ? pageSpecs.get(tab.page) : undefined)?.id ?? null,
                target: tab.kind === 'page' ? (tab.target ?? null) : null,
                pinned: tab.kind !== 'home' && tab.pinned === true,
            }),
        );
        return { tabs, active: window.active, listOpen: window.listOpen, lastChat: lastChatOf(window)?.id ?? null };
    };

    const area = defineArea({
        schemas: actions,
        views: { [VIEW]: readList },
        actions: {
            'tabs.open': ({ user, session }, { chat, go }) =>
                change(user, session, async (window) => {
                    let tab = chatTabOf(window);
                    if (!tab) {
                        const opener = window.tabs.find((each) => each.id === window.active) ?? window.tabs[0]!;
                        tab = { id: newId(), kind: 'chat', session: ports.newSession() };
                        await ports.copyTabStatements(user, opener.session, tab.session);
                        window.tabs.splice(window.tabs.indexOf(opener) + 1, 0, tab);
                    }
                    const rejected = await ports.goTo(user, tab.session, chat, go ?? null);
                    if (rejected !== null) return rejected;
                    activate(window, tab);
                    return null;
                }),
            'tabs.openPage': ({ user, session }, { page, from, new: separate }) => {
                let opened: string | null = null;
                return change(user, session, async (window) => {
                    if (!pageSpecs.has(page)) return 'There is no such page.';
                    const opener = window.tabs.find((tab) => tab.id === from);
                    if (!opener) return 'There is no such tab.';
                    let tab =
                        separate === true
                            ? undefined
                            : window.tabs.find((each) => each.kind === 'page' && each.page === page);
                    if (!tab) {
                        tab = { id: newId(), kind: 'page', session: ports.newSession(), page, target: null };
                        await ports.copyTabStatements(user, opener.session, tab.session);
                        window.tabs.splice(window.tabs.indexOf(opener) + 1, 0, tab);
                    }
                    activate(window, tab);
                    opened = tab.session;
                    return null;
                }).then((result) => (opened === null ? result : { ...result, outcome: { session: opened } }));
            },
            'tabs.activate': ({ user, session }, { id }) =>
                change(user, session, async (window) => {
                    const tab = window.tabs.find((each) => each.id === id);
                    if (!tab) return 'There is no such tab.';
                    activate(window, tab);
                    return null;
                }),
            'tabs.target': ({ user, session }, { id, target }) =>
                change(user, session, async (window) => {
                    const tab = window.tabs.find((each) => each.id === id);
                    if (tab?.kind !== 'page') return 'There is no such page tab.';
                    if (pageSpecs.get(tab.page)?.actsOnChat !== true) return 'This page acts on no chat.';
                    if (target !== null && !window.tabs.some((each) => each.kind === 'chat' && each.id === target))
                        return 'There is no such chat tab.';
                    tab.target = target;
                    return null;
                }),
            'tabs.close': ({ user, session }, { id }) =>
                change(user, session, async (window) => {
                    if (id === HOME) return "Home can't be closed.";
                    if (!window.tabs.some((tab) => tab.id === id)) return 'There is no such tab.';
                    await close(user, window, id);
                    return null;
                }),
            'tabs.closeMany': ({ user, session }, which) =>
                change(user, session, async (window) => {
                    let from = 0;
                    if (which.which !== 'all') {
                        const at = window.tabs.findIndex((tab) => tab.id === which.of);
                        if (at < 0) return 'There is no such tab.';
                        if (which.which === 'right') from = at + 1;
                    }
                    const closing = window.tabs
                        .slice(from)
                        .filter((tab) => tab.kind !== 'home' && tab.pinned !== true)
                        .filter((tab) => which.which === 'all' || tab.id !== which.of);
                    const active = window.active;
                    for (const tab of closing) await close(user, window, tab.id);
                    // The active tab closed, `of` is shown, as the tab the user acted on.
                    if (which.which !== 'all' && closing.some((tab) => tab.id === active))
                        activate(
                            window,
                            window.tabs.find((tab) => tab.id === which.of)!,
                        );
                    return null;
                }),
            'tabs.pin': ({ user, session }, { id, pinned }) =>
                change(user, session, async (window) => {
                    const tab = window.tabs.find((each) => each.id === id);
                    if (!tab || tab.kind === 'home') return 'There is no such tab.';
                    if (pinned) tab.pinned = true;
                    else delete tab.pinned;
                    return null;
                }),
            'tabs.move': ({ user, session }, { id, to }) =>
                change(user, session, async (window) => {
                    if (id === HOME) return 'Home stays first.';
                    const at = window.tabs.findIndex((tab) => tab.id === id);
                    if (at < 0) return 'There is no such tab.';
                    const [tab] = window.tabs.splice(at, 1);
                    window.tabs.splice(Math.min(to, window.tabs.length), 0, tab!);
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
        // The sessions the window's tabs show, Home's first, each with the session it acts for (`ViewContext.actsFor`):
        // for a page acting on a chat, the session of the chat tab it acts on, else null; and its chat tab's.
        async sessionsOf(
            user: User,
            home: string,
        ): Promise<{ all: { session: string; actsFor: string | null }[]; chat: string | null }> {
            const window = await ports.readWindow(user, home);
            if (!window) return { all: [{ session: home, actsFor: null }], chat: null };
            return {
                all: window.tabs.map((tab) => ({
                    session: tab.session,
                    actsFor:
                        actsOnOf(window, tab, tab.kind === 'page' ? pageSpecs.get(tab.page) : undefined)?.session ??
                        null,
                })),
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
                    for (const tab of [...window.tabs]) {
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
