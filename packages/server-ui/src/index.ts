import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import express from 'express';
import type { Request, Response, Router } from 'express';
import * as v from 'valibot';
import { SESSION_HEADER, rootKey, viewActions } from '@st/protocol';
import type { ActionAnswer, ActionSchemas, ChatOwner, EntityChange, QueryValueOrError, ViewPush } from '@st/protocol';
import { build, diffEntity, reachOf } from './held.ts';
import type { Held } from './held.ts';
import { keptOf } from './session-state.ts';
import type { SessionState, SessionStore } from './session-state.ts';

export { contextKey, entity } from './held.ts';
export { sessionState } from './session-state.ts';
export type { SessionState, SessionStore } from './session-state.ts';

// Users are compared by `handle` only, since one folder path can be spelled many ways.
export type User = { handle: string; directories: { root: string } & Record<string, string> };

export type ChatRef = { tree: string };

// `session`: the tab showing the view; features key per-tab state by it. `actsFor`: the session whose chat position and
// tab-level settings the view reads and writes: the chat tab a page acts on, else `session`. `chat`: the chat shown in
// `actsFor`. `device`: `X-ST-Device` from the tab's latest request; null until one sends it.
export type ViewContext = {
    user: User;
    session: string;
    actsFor: string;
    device: string | null;
    chat: ChatRef | null;
};

export type Upload = { path: string; name: string; type: string; size: number };

export type ActionContext = ViewContext & { upload: Upload | null };

// `changed`: views whose non-store state the action changed. Views affected by the action's store writes are marked
// via `storeChanged`, which fires before the write resolves. `own`: views reflecting the action's effect, however they
// were marked; they are pushed before the answer, the rest after. Defaults to `changed` plus `opensViews`.
export type ActionResult =
    | { changed: string[]; opensViews?: string[]; own?: string[]; outcome?: unknown }
    | { rejected: string; changed?: string[]; own?: string[]; outcome?: unknown };

type Handlers<S extends ActionSchemas> = {
    [T in keyof S]: (context: ActionContext, payload: v.InferOutput<S[T]>) => Promise<ActionResult>;
};

// Returns the view's value, or an async iterable of parts: each part is the whole value so far, or a `patch()` merged
// into the previous one. Mark entities with `entity()`.
export type ViewReader = (context: ViewContext) => Promise<unknown> | AsyncIterable<unknown>;

// Only the user: a query caller isn't a tab, so it has no session.
export type QueryContext = { user: User };

type QueryHandlers<S extends ActionSchemas> = {
    [T in keyof S]: (context: QueryContext, payload: v.InferOutput<S[T]>) => Promise<unknown>;
};

export type Feature = {
    schemas: ActionSchemas;
    views: Record<string, ViewReader>;
    actions: Record<string, (context: ActionContext, payload: unknown) => Promise<ActionResult>>;
    queries: Record<
        string,
        { schema: v.GenericSchema; run: (context: QueryContext, payload: unknown) => Promise<unknown> }
    >;
    followChat: string[];
    // Open in every tab from its start, with no view.open.
    openFromStart: string[];
    // Called when no window shows the session's tab anymore; drop per-session data other than `state`.
    sessionClosed: (session: string) => void;
    state: SessionState<unknown> | null;
    subject: Subject | null;
};

// The thing the feature's page edits in the session. `name`: tab title ('' if the thing has none). `'gone'`: the thing was
// deleted; closes the tab. null: editing nothing. Must read through the store so store changes trigger a reread.
// `key`: identifies the thing among the page's subjects so `tabs.openPage` can reuse a tab already on it; omit for
// things owned by the tab, such as a draft.
export type Subject = (user: User, session: string) => Promise<{ name: string; key?: string } | 'gone' | null>;

export function defineFeature<S extends ActionSchemas, R extends ActionSchemas = Record<never, never>>(feature: {
    schemas: S;
    views: Feature['views'];
    actions: Handlers<S>;
    querySchemas?: R;
    queries?: QueryHandlers<R>;
    followChat?: string[];
    openFromStart?: string[];
    sessionClosed?: (session: string) => void;
    // Per-tab state, persisted with the session.
    state?: SessionState<unknown>;
    subject?: Subject;
}): Feature {
    const queries: Feature['queries'] = {};
    for (const [type, schema] of Object.entries(feature.querySchemas ?? {})) {
        const run = feature.queries?.[type];
        if (!run) throw new Error(`no handler for query ${type}`);
        queries[type] = { schema, run: run as Feature['queries'][string]['run'] };
    }
    return {
        schemas: feature.schemas,
        views: feature.views,
        actions: feature.actions as Feature['actions'],
        queries,
        followChat: feature.followChat ?? [],
        openFromStart: feature.openFromStart ?? [],
        sessionClosed: feature.sessionClosed ?? (() => {}),
        state: feature.state ?? null,
        subject: feature.subject ?? null,
    };
}

class Patch {
    readonly value: unknown;
    constructor(value: unknown) {
        this.value = value;
    }
}

// A view part merged into the previous one: record fields it has replace, fields it omits are kept.
export const patch = (value: unknown): unknown => new Patch(value);

export const patchOf = (part: unknown): { value: unknown } | null => (part instanceof Patch ? part : null);

// A read's dependencies as tracked by the host. `meets`: whether `changes` (from `storeChanged`) touches any of them.
export type Visited = { meets: (changes: unknown) => boolean };

// Host tracking for one view read. `run` executes read code inside the tracking scope; `visited` returns the
// dependencies so far (it keeps growing while the read continues).
export type Reading = { run: <T>(read: () => T) => T; end: () => void; visited: () => Visited };

export type UiOptions = {
    userOf: (request: Request) => User | null;
    chatOf: (user: User, owner: ChatOwner) => Promise<ChatRef | null>;
    reading?: () => Reading;
    // Without it, session states live in memory only while their tabs are open.
    sessionStore?: SessionStore;
    // The message for a failed action whose cause the user can be told; null for any other error.
    refusalOf?: (user: User, error: unknown) => Promise<string | null>;
};

// A window's push stream for its attached sessions; pushes start after `window.sync`. `actsFor`: see
// `ViewContext.actsFor`; null for a tab acting for itself.
export type Connection = {
    attach(session: string, actsFor?: string | null): () => void;
    close(): void;
};

export type Ui = {
    router: Router;
    // `POST { type, payload }` to run a feature query for a caller that isn't a tab.
    queryRouter: Router;
    connect(user: User, home: string, device: string | null, push: (push: ViewPush) => void): Connection;
    showChat(user: User, session: string, device: string | null, chat: ChatRef | null): void;
    // Marks views `keys` dirty in every tab of the user, for state outside the store.
    changed(user: User, keys: string[]): void;
    // Marks dirty, in every window of the user, views currently being read and views whose last read depends on
    // `changes`.
    storeChanged(user: User, changes: unknown): void;
    // Drops all of the user's windows and tabs (e.g. account closed); a later user with the same handle starts fresh.
    closeUser(user: User): void;
};

// `chat`: the chat the old page shows in the session. `actsFor`: as passed to `Connection.attach`.
type Tab = {
    user: User;
    session: string;
    actsFor: string | null;
    device: string | null;
    chat: ChatRef | null;
    open: Set<string>;
    windows: Set<Window>;
    // Resolves once the session's states are loaded.
    ready: Promise<void>;
};

// A view shown in a window. `reach`: entities its last read reached, including its root. `visited`: that read's
// dependencies. `started` numbers reads as they start; a part from a read older than `applied` is dropped.
type Shown = {
    tab: Tab;
    key: string;
    root: string;
    reach: Set<string>;
    visited: Visited | null;
    reading: number;
    started: number;
    applied: number;
    told: boolean;
};

// `held`: the page's entities by key; `refs`: number of shown views reaching each. Pushes are diffed against `held` and
// update it in `seq` order, which is also the stream's delivery order, so `held` mirrors the page.
type Window = {
    id: string;
    user: User;
    home: string;
    device: string | null;
    push: (push: ViewPush) => void;
    synced: boolean;
    closed: boolean;
    seq: number;
    held: Map<string, Held>;
    refs: Map<string, number>;
    shown: Map<string, Shown>;
    dirty: Set<string>;
    tabs: Set<Tab>;
    chain: Promise<unknown>;
    scheduled: boolean;
    // Running actions from this window. While > 0, scheduling is deferred: their answers' flush reads the marked views,
    // own views first.
    acting: number;
};

type MulterFile = { path: string; originalname: string; mimetype: string; size: number };

const DEVICE_HEADER = 'X-ST-Device';

const isParts = (value: unknown): value is AsyncIterable<unknown> =>
    typeof value === 'object' && value !== null && Symbol.asyncIterator in value;
const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function createUi(features: Feature[], { userOf, chatOf, reading, sessionStore, refusalOf }: UiOptions): Ui {
    const views = new Map<string, Feature['views'][string]>();
    const actions = new Map<string, { schema: v.GenericSchema; run: Feature['actions'][string]; views: string[] }>();
    const followChat = new Set<string>();
    const openFromStart = features.flatMap((feature) => feature.openFromStart);
    for (const feature of features) {
        for (const [key, read] of Object.entries(feature.views)) {
            if (views.has(key)) throw new Error(`duplicate view ${key}`);
            views.set(key, read);
        }
        for (const [type, schema] of Object.entries(feature.schemas)) {
            const run = feature.actions[type];
            if (!run) throw new Error(`no handler for action ${type}`);
            if (actions.has(type) || type in viewActions) throw new Error(`duplicate action ${type}`);
            actions.set(type, { schema, run, views: Object.keys(feature.views) });
        }
        for (const key of feature.followChat) followChat.add(key);
    }
    const queries = new Map<string, Feature['queries'][string]>();
    for (const feature of features) {
        for (const [type, query] of Object.entries(feature.queries)) {
            if (queries.has(type)) throw new Error(`duplicate query ${type}`);
            queries.set(type, query);
        }
    }

    const states = features.flatMap((feature) => (feature.state ? [feature.state] : []));
    if (new Set(states.map((state) => state.name)).size < states.length)
        throw new Error('duplicate session state name');
    // Pending state writes per user+session, chained in call order.
    const writes = new Map<string, Promise<void>>();
    const userKey = (user: User) => `${user.handle}\0`;
    const writeKey = (user: User, session: string) => `${userKey(user)}${session}`;
    const readStates = async (user: User, session: string) => {
        if (!sessionStore) return {};
        await writes.get(writeKey(user, session));
        return sessionStore.read(user, session);
    };
    if (sessionStore) {
        const keeper = {
            write(user: User, session: string, name: string, value: unknown) {
                const key = writeKey(user, session);
                const written = (writes.get(key) ?? Promise.resolve())
                    .then(() => sessionStore.write(user, session, name, value))
                    .catch((error: unknown) => console.error(`[ui] failed to store session state ${name}:`, error));
                writes.set(key, written);
                void written.then(() => {
                    if (writes.get(key) === written) writes.delete(key);
                });
            },
            read: readStates,
        };
        for (const state of states) keptOf(state).keep(keeper);
    }
    // Resolves once every state write of the user issued so far is stored.
    const statesStored = async (user: User) => {
        await Promise.all([...writes].filter(([key]) => key.startsWith(userKey(user))).map(([, written]) => written));
    };

    const tabs = new Map<string, Tab>();
    const windows = new Set<Window>();
    let lastVersion = 0;
    const nextVersion = () => (lastVersion = Math.max(lastVersion + 1, Date.now() * 1000));
    const sameUser = (a: User, b: User) => a.handle === b.handle;

    const closeTab = (tab: Tab) => {
        if (tabs.get(tab.session) !== tab) return;
        tabs.delete(tab.session);
        for (const state of states) keptOf(state).forget(tab.session);
        for (const feature of features) feature.sessionClosed(tab.session);
    };

    const load = async (tab: Tab) => {
        if (states.length === 0) return;
        let read: Record<string, unknown> = {};
        try {
            read = await readStates(tab.user, tab.session);
        } catch (error) {
            console.error('[ui] failed to read session states:', error);
        }
        if (tabs.get(tab.session) !== tab) return;
        for (const state of states) keptOf(state).loaded(tab.user, tab.session, read[state.name]);
    };

    const tabOf = (user: User, session: string, device: string | null): Tab => {
        let tab = tabs.get(session);
        if (!tab || !sameUser(tab.user, user)) {
            if (tab) {
                for (const window of [...tab.windows]) detach(window, tab);
                closeTab(tab);
            }
            tab = {
                user,
                session,
                actsFor: null,
                device,
                chat: null,
                open: new Set(openFromStart),
                windows: new Set(),
                ready: Promise.resolve(),
            };
            tabs.set(session, tab);
            tab.ready = load(tab);
        }
        if (device !== null) tab.device = device;
        return tab;
    };

    const contextOf = (tab: Tab): ViewContext => {
        const chat = tab.actsFor === null ? tab.chat : (tabs.get(tab.actsFor)?.chat ?? null);
        return { user: tab.user, session: tab.session, actsFor: tab.actsFor ?? tab.session, device: tab.device, chat };
    };

    const send = (window: Window, entities: EntityChange[], drop: string[], read: Record<string, number>) => {
        window.seq++;
        window.push({ type: 'views', conn: window.id, seq: window.seq, entities, drop, read });
    };

    // Moves a view's refcounts from `reach` to `next`; entities left with no refs are removed and appended to `drop`.
    const release = (window: Window, reach: Set<string>, next: Set<string>, drop: string[]) => {
        for (const key of next) if (!reach.has(key)) window.refs.set(key, (window.refs.get(key) ?? 0) + 1);
        for (const key of reach) {
            if (next.has(key)) continue;
            const left = (window.refs.get(key) ?? 0) - 1;
            if (left > 0) {
                window.refs.set(key, left);
                continue;
            }
            window.refs.delete(key);
            window.held.delete(key);
            drop.push(key);
        }
    };

    const hide = (window: Window, shown: Shown) => {
        window.shown.delete(shown.root);
        window.dirty.delete(shown.root);
        const drop: string[] = [];
        release(window, shown.reach, new Set(), drop);
        if (drop.length > 0 && window.synced && !window.closed) send(window, [], drop, {});
    };

    // Applies a read's part to `window.held` and pushes the diff. Returns false if the part is stale or the view is no
    // longer shown.
    const show = (window: Window, shown: Shown, started: number, part: unknown, read: Reading | null): boolean => {
        if (window.closed || started < shown.applied || window.shown.get(shown.root) !== shown) return false;
        shown.applied = started;
        if (read) shown.visited = read.visited();
        const merge = part instanceof Patch;
        const built = build(merge ? part.value : part);
        const entities: EntityChange[] = [];
        const take = (key: string, node: typeof built.root, refs: Set<string>, mergeInto: boolean) => {
            const { change, held } = diffEntity(key, window.held.get(key), node, refs, mergeInto);
            window.held.set(key, held);
            if (change) entities.push(change);
        };
        // Entities go before the root so the page has them when it resolves refs.
        for (const [key, { node, refs }] of built.entities) take(key, node, refs, false);
        take(shown.root, built.root, built.refs, merge);
        const reach = reachOf(shown.root, window.held);
        const drop: string[] = [];
        release(window, shown.reach, reach, drop);
        shown.reach = reach;
        if (entities.length > 0 || drop.length > 0 || !shown.told) {
            shown.told = true;
            send(window, entities, drop, { [shown.root]: nextVersion() });
        }
        return true;
    };

    const read = async (window: Window, root: string): Promise<void> => {
        const shown = window.shown.get(root);
        if (!shown || !shown.tab.open.has(shown.key) || !window.tabs.has(shown.tab)) return;
        const reader = views.get(shown.key);
        if (!reader) throw new Error(`No view ${shown.key}`);
        await shown.tab.ready;
        const started = ++shown.started;
        const one = reading?.() ?? null;
        const within = <T>(run: () => T): T => (one ? one.run(run) : run());
        shown.reading++;
        const finish = () => {
            shown.reading--;
            one?.end();
        };
        const { tab } = shown;
        let value: unknown;
        try {
            value = within(() => reader(contextOf(tab)));
        } catch (error) {
            finish();
            throw error;
        }
        if (!isParts(value)) {
            try {
                show(window, shown, started, await value, one);
            } finally {
                finish();
            }
            return;
        }
        const parts = value[Symbol.asyncIterator]();
        let first: IteratorResult<unknown>;
        try {
            first = await within(() => parts.next());
        } catch (error) {
            finish();
            throw error;
        }
        if (first.done === true) {
            finish();
            throw new Error(`view ${shown.key} yielded no parts`);
        }
        if (!show(window, shown, started, first.value, one)) {
            finish();
            await parts.return?.();
            return;
        }
        // Later parts are read in the background so they don't block the window's other views.
        void (async () => {
            try {
                for (;;) {
                    const next = await within(() => parts.next());
                    if (next.done === true) return;
                    if (!show(window, shown, started, next.value, one)) {
                        await parts.return?.();
                        return;
                    }
                }
            } catch (error) {
                console.error(`[ui] failed to read a later part of view ${shown.key}:`, error);
            } finally {
                finish();
            }
        })();
        return;
    };

    // Rereads the window's dirty views, `first` before the rest. Resolves with the `seq` after which the page shows
    // `first`, as soon as that push is sent.
    const flush = (window: Window, first: string[] = []): Promise<number> =>
        new Promise((resolve) => {
            window.chain = window.chain.then(async () => {
                if (!window.synced || window.closed) {
                    resolve(window.seq);
                    return;
                }
                const own = new Set(first.filter((root) => window.dirty.has(root)));
                const order = [...own, ...[...window.dirty].filter((root) => !own.has(root))];
                window.dirty.clear();
                for (const root of order) {
                    if (!own.has(root)) resolve(window.seq);
                    try {
                        await read(window, root);
                    } catch (error) {
                        console.error(`[ui] failed to read view ${root}:`, error);
                    }
                }
                resolve(window.seq);
            });
        });

    const schedule = (window: Window) => {
        if (window.scheduled || window.closed || window.acting > 0) return;
        window.scheduled = true;
        setImmediate(() => {
            window.scheduled = false;
            void flush(window);
        });
    };

    const mark = (window: Window, tab: Tab, key: string): string | null => {
        if (!tab.open.has(key) || !window.tabs.has(tab)) return null;
        const root = rootKey(tab.session, key);
        if (!window.shown.has(root))
            window.shown.set(root, {
                tab,
                key,
                root,
                reach: new Set(),
                visited: null,
                reading: 0,
                started: 0,
                applied: 0,
                told: false,
            });
        window.dirty.add(root);
        return root;
    };

    const windowsOf = (user: User) => [...windows].filter((window) => sameUser(window.user, user));

    // Marks `keys` dirty in every tab of the user. Schedules every window but `actor`, which the caller flushes.
    const markEverywhere = (user: User, keys: Iterable<string>, actor: Window | null) => {
        const all = [...keys];
        for (const window of windowsOf(user)) {
            for (const tab of window.tabs) for (const key of all) mark(window, tab, key);
            if (window !== actor) schedule(window);
        }
    };

    const detach = (window: Window, tab: Tab) => {
        for (const shown of [...window.shown.values()]) if (shown.tab === tab) hide(window, shown);
        window.tabs.delete(tab);
        tab.windows.delete(window);
    };

    // Newest window: a reconnecting page opens its new stream before the old one closes.
    const windowOf = (tab: Tab): Window | null => [...tab.windows].at(-1) ?? null;

    // Marks `followChat` views dirty in the tab and in tabs acting for it. Schedules every window but `actor`, which the
    // caller flushes. Returns the roots marked in `actor`.
    const markChatFollowers = (tab: Tab, actor: Window | null): string[] => {
        const roots: string[] = [];
        const followers = [...tabs.values()].filter(
            (each) => each === tab || (each.actsFor === tab.session && sameUser(each.user, tab.user)),
        );
        for (const follower of followers) {
            for (const window of follower.windows) {
                for (const key of followChat) {
                    const root = mark(window, follower, key);
                    if (root !== null && window === actor) roots.push(root);
                }
                if (window !== actor) schedule(window);
            }
        }
        return roots;
    };

    const answerAt = async (window: Window | null, first: string[]) =>
        window && window.synced ? { conn: window.id, seq: await flush(window, first) } : null;

    // Resets the newest window whose home is `tab` to the page's reported state, rereads all its views, then drops
    // held entities nothing reaches. The window may not have attached its sessions yet.
    const sync = async (tab: Tab, payload: v.InferOutput<(typeof viewActions)['window.sync']>) => {
        const window = [...windows].filter((each) => each.home === tab.session && sameUser(each.user, tab.user)).at(-1);
        if (!window) return null;
        await window.chain;
        window.shown.clear();
        window.refs.clear();
        window.dirty.clear();
        window.held = new Map(
            Object.entries(payload.held).map(([key, hash]) => [key, { node: null, hash, refs: new Set<string>() }]),
        );
        for (const [session, { views: keys, chat }] of Object.entries(payload.sessions)) {
            if (!SESSION.test(session)) continue;
            const shownTab = tabOf(tab.user, session, null);
            for (const key of keys) if (views.has(key)) shownTab.open.add(key);
            if (chat !== undefined) shownTab.chat = chat === null ? null : await chatOf(tab.user, chat);
        }
        window.synced = true;
        for (const shownTab of window.tabs) for (const key of shownTab.open) mark(window, shownTab, key);
        await flush(window);
        await (window.chain = window.chain.then(() => {
            const drop = [...window.held.keys()].filter((key) => !window.refs.has(key));
            for (const key of drop) window.held.delete(key);
            if (drop.length > 0) send(window, [], drop, {});
        }));
        return { conn: window.id, seq: window.seq };
    };

    const act = async (request: Request, response: Response) => {
        const respond = (answer: ActionAnswer, status = 200) => {
            response.status(status).send(answer);
        };
        const refuse = (error: string, status = 400) => {
            respond({ ok: false, error, at: null }, status);
        };
        const file = (request as Request & { file?: MulterFile }).file;
        const upload = file ? { path: file.path, name: file.originalname, type: file.mimetype, size: file.size } : null;
        const body = request.body as { type?: unknown; payload?: unknown } | undefined;
        const type = typeof body?.type === 'string' ? body.type : '';
        let mayHaveChanged: string[] = [];
        let tab: Tab | null = null;
        let acting: Window | null = null;
        try {
            const user = userOf(request);
            const session = request.get(SESSION_HEADER);
            if (!user || session === undefined || !SESSION.test(session)) {
                refuse('no session');
                return;
            }
            const device = request.get(DEVICE_HEADER);
            tab = tabOf(user, session, device !== undefined && SESSION.test(device) ? device : null);
            let payload: unknown = body?.payload;
            if (typeof payload === 'string') {
                try {
                    payload = JSON.parse(payload);
                } catch {
                    refuse('payload is not JSON');
                    return;
                }
            }
            const window = windowOf(tab);
            if (type === 'window.sync') {
                const parsed = v.safeParse(viewActions[type], payload);
                if (!parsed.success) {
                    refuse('invalid window.sync payload');
                    return;
                }
                respond({ ok: true, at: await sync(tab, parsed.output) });
                return;
            }
            if (type === 'chat.open' || type === 'chat.close') {
                const parsed = v.safeParse(viewActions[type], payload);
                if (!parsed.success) {
                    refuse('invalid chat owner');
                    return;
                }
                tab.chat = type === 'chat.open' ? await chatOf(user, parsed.output as ChatOwner) : null;
                const roots = markChatFollowers(tab, window);
                respond({ ok: true, at: await answerAt(window, roots) });
                return;
            }
            if (type === 'view.open' || type === 'view.close') {
                const parsed = v.safeParse(viewActions[type], payload);
                if (!parsed.success || !views.has(parsed.output.key)) {
                    refuse('no such view');
                    return;
                }
                const { key } = parsed.output;
                if (type === 'view.close') {
                    tab.open.delete(key);
                    for (const shownIn of tab.windows) {
                        const shown = shownIn.shown.get(rootKey(tab.session, key));
                        if (shown) hide(shownIn, shown);
                    }
                    respond({ ok: true, at: window && window.synced ? { conn: window.id, seq: window.seq } : null });
                    return;
                }
                tab.open.add(key);
                const roots = [...tab.windows].flatMap((shownIn) => mark(shownIn, tab!, key) ?? []);
                for (const shownIn of tab.windows) if (shownIn !== window) schedule(shownIn);
                respond({ ok: true, at: await answerAt(window, roots) });
                return;
            }
            const action = actions.get(type);
            if (!action) {
                refuse(`no action ${type}`);
                return;
            }
            const parsed = v.safeParse(action.schema, payload);
            if (!parsed.success) {
                refuse(parsed.issues.map((i) => `${v.getDotPath(i) ?? type}: ${i.message}`).join('; '));
                return;
            }
            mayHaveChanged = action.views;
            acting = window;
            if (acting) acting.acting++;
            await tab.ready;
            const result = await action.run({ ...contextOf(tab), upload }, parsed.output);
            await statesStored(user);
            const opensViews = 'opensViews' in result ? (result.opensViews ?? []) : [];
            for (const key of opensViews) {
                if (!views.has(key)) throw new Error(`action ${type} opened unknown view ${key}`);
                tab.open.add(key);
            }
            const changed = [...new Set([...(result.changed ?? []), ...opensViews])];
            const own = result.own ?? changed;
            markEverywhere(user, changed, window);
            const at = await answerAt(
                window,
                own.map((key) => rootKey(session, key)),
            );
            const outcome = result.outcome === undefined ? {} : { outcome: result.outcome };
            respond(
                'rejected' in result
                    ? { ok: false, error: result.rejected, ...outcome, at }
                    : { ok: true, ...outcome, at },
            );
            return;
        } catch (error) {
            console.error(`[ui] ${type} failed:`, error);
            if (tab && mayHaveChanged.length > 0) markEverywhere(tab.user, mayHaveChanged, null);
            const refusal = (tab && (await refusalOf?.(tab.user, error))) ?? null;
            if (!response.headersSent) refuse(refusal ?? 'internal', refusal === null ? 500 : 409);
            return;
        } finally {
            if (acting && --acting.acting === 0 && acting.dirty.size > 0) schedule(acting);
            if (upload) await fs.rm(upload.path, { force: true });
        }
    };
    const router = express.Router();
    router.post('/', (request: Request, response: Response) => {
        act(request, response).catch((error: unknown) => {
            console.error('[ui] action failed:', error);
            if (!response.headersSent) response.status(500).send({ ok: false, error: 'internal', at: null });
        });
    });

    const handleQuery = async (request: Request): Promise<{ status: number; result: QueryValueOrError }> => {
        const body = request.body as { type?: unknown; payload?: unknown } | undefined;
        const type = typeof body?.type === 'string' ? body.type : '';
        const user = userOf(request);
        if (!user) return { status: 400, result: { ok: false, error: 'no user' } };
        const query = queries.get(type);
        if (!query) return { status: 400, result: { ok: false, error: `no query ${type}` } };
        const parsed = v.safeParse(query.schema, body?.payload);
        if (!parsed.success) {
            const issue = parsed.issues.map((i) => `${v.getDotPath(i) ?? type}: ${i.message}`).join('; ');
            return { status: 400, result: { ok: false, error: issue } };
        }
        try {
            return { status: 200, result: { ok: true, value: await query.run({ user }, parsed.output) } };
        } catch (error) {
            console.error(`[ui] query ${type} failed:`, error);
            return { status: 500, result: { ok: false, error: 'internal' } };
        }
    };
    const queryRouter = express.Router();
    queryRouter.post('/', (request: Request, response: Response) => {
        void handleQuery(request).then(({ status, result }) => {
            response.status(status).send(result);
        });
    });

    return {
        router,
        queryRouter,
        closeUser(user) {
            for (const window of windowsOf(user)) {
                window.closed = true;
                windows.delete(window);
            }
            for (const tab of [...tabs.values()]) if (sameUser(tab.user, user)) closeTab(tab);
        },
        connect(user, home, device, push) {
            const window: Window = {
                id: randomUUID(),
                user,
                home,
                device,
                push,
                synced: false,
                closed: false,
                seq: 0,
                held: new Map(),
                refs: new Map(),
                shown: new Map(),
                dirty: new Set(),
                tabs: new Set(),
                chain: Promise.resolve(),
                scheduled: false,
                acting: 0,
            };
            windows.add(window);
            return {
                attach(session, actsFor = null) {
                    const tab = tabOf(user, session, device);
                    if (tab.actsFor !== actsFor) {
                        tab.actsFor = actsFor;
                        for (const shownIn of tab.windows) {
                            for (const key of tab.open) mark(shownIn, tab, key);
                            schedule(shownIn);
                        }
                    }
                    tab.windows.add(window);
                    window.tabs.add(tab);
                    for (const key of tab.open) mark(window, tab, key);
                    schedule(window);
                    return () => {
                        if (!window.tabs.has(tab)) return;
                        detach(window, tab);
                        if (tab.windows.size === 0) closeTab(tab);
                    };
                },
                close() {
                    window.closed = true;
                    windows.delete(window);
                    for (const tab of [...window.tabs]) {
                        detach(window, tab);
                        if (tab.windows.size === 0) closeTab(tab);
                    }
                },
            };
        },
        showChat(user, session, device, chat) {
            const tab = tabOf(user, session, device);
            if (tab.chat?.tree === chat?.tree) return;
            tab.chat = chat;
            markChatFollowers(tab, null);
        },
        changed(user, keys) {
            markEverywhere(user, keys, null);
        },
        storeChanged(user, changes) {
            for (const window of windowsOf(user)) {
                for (const shown of window.shown.values()) {
                    if (shown.reading > 0 || shown.visited?.meets(changes) === true) window.dirty.add(shown.root);
                }
                schedule(window);
            }
        },
    };
}
