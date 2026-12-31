import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import express from 'express';
import type { Request, Response, Router } from 'express';
import * as v from 'valibot';
import { ACTION_ID_HEADER, SESSION_HEADER, rootKey, viewActions } from '@st/protocol';
import type { ActionAnswer, ActionSchemas, EntityChange, HttpAnswer, QueryValueOrError, ViewPush } from '@st/protocol';
import { build, diffEntity, reachOf } from './held.ts';
import type { Held } from './held.ts';
import { KeptByWindow } from './kept.ts';
import type { Kept } from './kept.ts';
import { keptOf } from './session-state.ts';
import type { SessionState, SessionStore } from './session-state.ts';

export { contextKey, entity } from './held.ts';
export { kept, keptWhole } from './kept.ts';
export type { Kept } from './kept.ts';
export { sessionState } from './session-state.ts';
export type { SessionState, SessionStore } from './session-state.ts';

// Users are compared by `handle` only, since one folder path can be spelled many ways.
export type User = { handle: string; directories: { root: string } & Record<string, string> };

// `tree`: the history's id.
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
// into the previous one. Mark entities with `entity()`. `before`: the last value or part the window got of the view;
// undefined if it has none.
export type ViewReader = (context: ViewContext, before?: unknown) => Promise<unknown> | AsyncIterable<unknown>;

// `tab`: the one that asks; null for a script. `signal`: aborts once nobody waits for the answer.
export type QueryContext = { user: User; tab: ViewContext | null; signal: AbortSignal };

// Thrown by a query that has no answer; the user is told the message.
export class Refused extends Error {}

type QueryHandlers<S extends ActionSchemas> = {
    [T in keyof S]: (context: QueryContext, payload: v.InferOutput<S[T]>) => Promise<unknown>;
};

// How an action saves when it isn't one save to the store: after stopping during such an action, the server can't tell
// how much of it was saved. `steps`: several saves. `files`: also outside the store, maybe before any save to it.
export type Saves = 'steps' | 'files';

export type Feature = {
    schemas: ActionSchemas;
    views: Record<string, ViewReader>;
    actions: Record<string, (context: ActionContext, payload: unknown) => Promise<ActionResult>>;
    queries: Record<
        string,
        { schema: v.GenericSchema; run: (context: QueryContext, payload: unknown) => Promise<unknown> }
    >;
    saves: Record<string, Saves>;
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
    saves?: { [T in keyof S]?: Saves };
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
        saves: (feature.saves ?? {}) as Feature['saves'],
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

// Remembers in the user's store which actions were done, by id, so that one sent again after a restart isn't done twice.
export type ActionMemory = {
    // Runs `act`; its first save also stores the id, so remembering needs no save of its own. If it saves `files`, the
    // id is stored before `act` starts.
    during<T>(user: User, action: { id: string; type: string; saves: Saves | null }, act: () => Promise<T>): Promise<T>;
    // The action `id`, if it saved something and isn't forgotten. `answer`: null if the server stopped before it had one.
    find(user: User, id: string): Promise<{ answer: HttpAnswer | null } | null>;
    // `soon`: the caller may be gone, so store the answer now rather than when it stays unconfirmed.
    answered(user: User, id: string, answer: HttpAnswer, soon: boolean): void;
    forget(user: User, id: string): void;
};

export type UiOptions = {
    userOf: (request: Request) => User | null;
    // null if there is no history with that id, or it is in the recycle bin.
    chatOf: (user: User, history: string) => Promise<ChatRef | null>;
    // The chat a session was in when its tab was last open. Without it, a tab is in none until it is told.
    lastChat?: (user: User, session: string) => Promise<ChatRef | null>;
    reading?: () => Reading;
    // Groups of views that a page draws one thing from. What changed in several views of a group is pushed at once, so
    // that no page shows it in one and not yet in another. A slow view holds up the others of its group.
    together?: string[][];
    // Without it, session states live in memory only while their tabs are open.
    sessionStore?: SessionStore;
    // Without it, actions are remembered only while the server runs.
    memory?: ActionMemory;
    // Runs an action's or a query's code in one reading of the store.
    acting?: <T>(act: () => Promise<T>) => Promise<T>;
    // The message for a failed action whose cause the user can be told; null for any other error.
    refusalOf?: (user: User, error: unknown) => Promise<string | null>;
};

// Where a window's pushes go. `room`: resolves when it can take more; views aren't read until then, only marked.
// `connected`: whether the page is there to take an answer.
export type PageEnd = { push(push: ViewPush): void; room?(): Promise<void>; connected?(): boolean };

// `again`: the page has sent it before, to a server that may have stopped since.
export type Sent = { id?: string; again?: boolean; session: string; type: string; payload: unknown; upload?: Upload };

// A window: takes its actions, and pushes the views of its attached sessions after `window.sync`. `actsFor`: see
// `ViewContext.actsFor`; null for a tab acting for itself.
export type Connection = {
    attach(session: string, actsFor?: string | null): () => void;
    // Actions start in the order of the calls. The caller removes `upload`. A query's value is the answer's outcome.
    act(sent: Sent): Promise<ActionAnswer>;
    isQuery(type: string): boolean;
    // The page has the answer to action `id`, so the action can be forgotten.
    confirmed(id: string): void;
    close(): void;
};

export type Ui = {
    // `POST /<action>` and `POST /<query>` for scripts: the payload is the body, or with a file the form field `payload`.
    router: Router;
    connect(user: User, home: string, device: string | null, page: PageEnd): Connection;
    showChat(user: User, session: string, device: string | null, chat: ChatRef | null): void;
    // The session's tab, if it is open, follows the session to the chat it is in now (`UiOptions.lastChat`).
    sessionMoved(user: User, session: string): Promise<void>;
    // Marks views `keys` dirty in every tab of the user, for state outside the store.
    changed(user: User, keys: string[]): void;
    // `changed` for every user.
    changedForAll(keys: string[]): void;
    // Whether any user has a window open.
    hasWindows(): boolean;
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

// A view shown in a window. `last`: see `ViewReader`. `kept` and `reach`: the kept entities its last read named, and the others it reached, including
// its root. `visited`: that read's dependencies. `running`: the reads that haven't ended, later parts included. `turn`:
// settles once the reads asked for so far have pushed their first part. `started` numbers reads as they start; a part from a read older than
// `applied` is dropped.
type Shown = {
    tab: Tab;
    key: string;
    root: string;
    last?: unknown;
    kept: Map<string, Kept>;
    reach: Set<string>;
    visited: Visited | null;
    running: Set<Running>;
    turn: Promise<void>;
    started: number;
    applied: number;
    told: boolean;
};

// `missed`: the changes since it started, which it may have read around.
type Running = { started: number; of: Reading | null; missed: unknown[] };

// A view's first part, not pushed yet. `rest` must be called after that: it pushes the parts that follow if `isShown`,
// and ends the read.
type FirstPart = { started: number; part: unknown; of: Reading | null; rest: (isShown: boolean) => void };

type Push = Pick<ViewPush, 'entities' | 'drop' | 'read'>;

// `held`: the page's entities by key; `refs`: number of shown views reaching each. Pushes are diffed against `held` and
// update it in `seq` order, which is also the stream's delivery order, so `held` mirrors the page.
type Window = {
    id: string;
    user: User;
    home: string;
    device: string | null;
    page: PageEnd;
    synced: boolean;
    /** Entities of tabs that went, dropped with the next push: the page is told in one that they went and what stays. */
    left: string[];
    // While a `window.sync` runs; actions sent after it wait, since their answers name pushes that follow it.
    syncing: Promise<unknown> | null;
    // Resolves once `ActionMemory` was asked for every action so far; later ones start after it, to keep their order.
    finding: Promise<void>;
    closed: boolean;
    // Aborts what it still waits for as it closes.
    waiting: AbortController;
    seq: number;
    held: Map<string, Held>;
    kept: KeptByWindow;
    refs: Map<string, number>;
    shown: Map<string, Shown>;
    dirty: Set<string>;
    tabs: Set<Tab>;
    // How often it was synced
    syncs: number;
    scheduled: boolean;
    // Running actions from this window. While > 0, scheduling is deferred: their answers' flush reads the marked views,
    // own views first.
    acting: number;
};

type MulterFile = { path: string; originalname: string; mimetype: string; size: number };

const uploadOf = ({ path, originalname, mimetype, size }: MulterFile): Upload => ({
    path,
    name: originalname,
    type: mimetype,
    size,
});

const DEVICE_HEADER = 'X-ST-Device';

const isParts = (value: unknown): value is AsyncIterable<unknown> =>
    typeof value === 'object' && value !== null && Symbol.asyncIterator in value;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// How long an answer the page didn't confirm stays here. After that only `ActionMemory` has it.
const ANSWER_KEPT_MS = 10 * 60_000;

const UNSURE = 'The server stopped during this change. It may be incomplete.';
const UNCONFIRMED = 'This was saved, but the server stopped before it could answer. Reload the page to see it.';

export function createUi(
    features: Feature[],
    {
        userOf,
        chatOf,
        lastChat,
        reading,
        together = [],
        sessionStore,
        memory,
        acting = (act) => act(),
        refusalOf,
    }: UiOptions,
): Ui {
    const views = new Map<string, Feature['views'][string]>();
    const actions = new Map<
        string,
        { schema: v.GenericSchema; run: Feature['actions'][string]; views: string[]; saves: Saves | null }
    >();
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
            const saves = feature.saves[type] ?? null;
            actions.set(type, { schema, run, views: Object.keys(feature.views), saves });
        }
        for (const key of feature.followChat) followChat.add(key);
    }
    const queries = new Map<string, Feature['queries'][string]>();
    for (const feature of features) {
        for (const [type, query] of Object.entries(feature.queries)) {
            if (queries.has(type) || actions.has(type)) throw new Error(`duplicate query ${type}`);
            queries.set(type, query);
        }
    }

    const groupOf = new Map(together.flatMap((group) => group.map((key) => [key, group] as const)));

    const states = features.flatMap((feature) => (feature.state ? [feature.state] : []));
    if (new Set(states.map((state) => state.name)).size < states.length)
        throw new Error('duplicate session state name');
    // Pending state writes per user+session, chained in call order.
    const writes = new Map<string, Promise<void>>();
    const userKey = (user: User) => `${user.handle}\0`;
    const writeKey = (user: User, session: string) => `${userKey(user)}${session}`;
    // Changed states not being written yet, by user+session and name. They wait while an action runs, so an action that
    // changes a state several times saves it once.
    const unwritten = new Map<string, { user: User; session: string; states: Map<string, unknown> }>();
    let performing = 0;
    const writeStates = (store: SessionStore, key: string) => {
        const changed = unwritten.get(key);
        if (!changed) return;
        unwritten.delete(key);
        const { user, session } = changed;
        for (const [name, value] of changed.states) {
            const written = (writes.get(key) ?? Promise.resolve())
                .then(() => store.write(user, session, name, value))
                .catch((error: unknown) => console.error(`[ui] failed to store session state ${name}:`, error));
            writes.set(key, written);
            void written.then(() => {
                if (writes.get(key) === written) writes.delete(key);
            });
        }
    };
    const readStates = async (user: User, session: string) => {
        if (!sessionStore) return {};
        const key = writeKey(user, session);
        writeStates(sessionStore, key);
        await writes.get(key);
        return sessionStore.read(user, session);
    };
    if (sessionStore) {
        const keeper = {
            write(user: User, session: string, name: string, value: unknown) {
                const key = writeKey(user, session);
                const changed = unwritten.get(key) ?? { user, session, states: new Map<string, unknown>() };
                changed.states.set(name, value);
                unwritten.set(key, changed);
                if (performing === 0) writeStates(sessionStore, key);
            },
            read: readStates,
        };
        for (const state of states) keptOf(state).keep(keeper);
    }
    // Resolves once every state the user changed so far is stored.
    const statesStored = async (user: User) => {
        const ofUser = (key: string) => key.startsWith(userKey(user));
        if (sessionStore) for (const key of [...unwritten.keys()].filter(ofUser)) writeStates(sessionStore, key);
        await Promise.all([...writes].filter(([key]) => ofUser(key)).map(([, written]) => written));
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

    const showLastChat = async (tab: Tab) => {
        if (lastChat === undefined) return;
        try {
            const chat = await lastChat(tab.user, tab.session);
            // The tab may have been told its chat meanwhile.
            if (chat === null || tab.chat !== null || tabs.get(tab.session) !== tab) return;
            tab.chat = chat;
            markChatFollowers(tab, null);
        } catch (error) {
            console.error('[ui] failed to read the chat a session is in:', error);
        }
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
            tab.ready = Promise.all([load(tab), showLastChat(tab)]).then(() => undefined);
        }
        if (device !== null) tab.device = device;
        return tab;
    };

    const contextOf = (tab: Tab): ViewContext => {
        const chat = tab.actsFor === null ? tab.chat : (tabs.get(tab.actsFor)?.chat ?? null);
        return { user: tab.user, session: tab.session, actsFor: tab.actsFor ?? tab.session, device: tab.device, chat };
    };

    const send = (window: Window, push: Push) => {
        window.seq++;
        window.page.push({ type: 'views', conn: window.id, seq: window.seq, ...push });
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

    // Returns the entities the page is to drop.
    const unshow = (window: Window, shown: Shown): string[] => {
        window.shown.delete(shown.root);
        window.dirty.delete(shown.root);
        const drop: string[] = [];
        release(window, shown.reach, new Set(), drop);
        return drop;
    };

    const hide = (window: Window, shown: Shown) => {
        const drop = unshow(window, shown);
        if (drop.length > 0 && window.synced && !window.closed) send(window, { entities: [], drop, read: {} });
    };

    // Applies a read's part to `window.held` and adds the diff to `push`. Returns false if the part is stale or the view
    // is no longer shown.
    const show = (
        window: Window,
        shown: Shown,
        { started, part, of: read }: Omit<FirstPart, 'rest'>,
        { entities, drop, read: versions }: Push,
    ): boolean => {
        if (window.closed || started < shown.applied || window.shown.get(shown.root) !== shown) return false;
        shown.applied = started;
        shown.last = part;
        if (read) shown.visited = read.visited();
        const merge = part instanceof Patch;
        const built = build(merge ? part.value : part);
        const before = entities.length + drop.length;
        const take = (key: string, node: typeof built.root, refs: Set<string>, mergeInto: boolean) => {
            const { change, held } = diffEntity(key, window.held.get(key), node, refs, mergeInto);
            window.held.set(key, held);
            if (change) entities.push(change);
        };
        // Entities go before the root so the page has them when it resolves refs.
        for (const one of built.kept.values()) window.kept.take(one, entities);
        for (const [key, { node, refs }] of built.entities) take(key, node, refs, false);
        take(shown.root, built.root, built.refs, merge);
        shown.kept = merge ? new Map([...shown.kept, ...built.kept]) : built.kept;
        const reach = reachOf(shown.root, window.held);
        release(window, shown.reach, reach, drop);
        shown.reach = reach;
        if (entities.length + drop.length > before || !shown.told) {
            shown.told = true;
            versions[shown.root] = nextVersion();
        }
        return true;
    };

    // Sends what `fill` puts into the push, if anything.
    const pushing = (window: Window, fill: (push: Push) => void) => {
        const push: Push = { entities: [], drop: [], read: {} };
        fill(push);
        if (window.closed) return;
        push.drop.push(...window.left.splice(0));
        const keptShown = () => [...window.shown.values()].flatMap((shown) => [...shown.kept.values()]);
        // The page drops after it takes the entities, and one view may have let go of what the next one shows.
        push.drop = [...push.drop.filter((key) => !window.refs.has(key)), ...window.kept.sweep(keptShown)];
        if (push.entities.length + push.drop.length + Object.keys(push.read).length > 0) send(window, push);
    };

    // Whether what a read has read so far changed since. A newer read has the changes, or misses them itself.
    const hasMissed = (shown: Shown, { started, of, missed }: Running) => {
        if (started < shown.started || missed.length === 0) return false;
        const visited = of?.visited();
        return visited === undefined || missed.some((changes) => visited.meets(changes));
    };

    const read = async (window: Window, shown: Shown): Promise<FirstPart | null> => {
        const { root } = shown;
        if (!shown.tab.open.has(shown.key) || !window.tabs.has(shown.tab)) return null;
        const reader = views.get(shown.key);
        if (!reader) throw new Error(`No view ${shown.key}`);
        await shown.tab.ready;
        const started = ++shown.started;
        const one = reading?.() ?? null;
        const within = <T>(run: () => T): T => (one ? one.run(run) : run());
        const running: Running = { started, of: one, missed: [] };
        shown.running.add(running);
        const finish = () => {
            if (hasMissed(shown, running)) {
                window.dirty.add(root);
                schedule(window);
            }
            shown.running.delete(running);
            one?.end();
        };
        const { tab } = shown;
        let value: unknown;
        try {
            value = within(() => reader(contextOf(tab), shown.last));
        } catch (error) {
            finish();
            throw error;
        }
        if (!isParts(value)) {
            try {
                return { started, part: await value, of: one, rest: finish };
            } catch (error) {
                finish();
                throw error;
            }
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
        // Later parts are read in the background so they don't block the window's other views.
        const rest = async (isShown: boolean) => {
            try {
                let isWanted = isShown;
                while (isWanted) {
                    await window.page.room?.();
                    const next = await within(() => parts.next());
                    if (next.done === true) return;
                    pushing(window, (push) => {
                        isWanted = show(window, shown, { started, part: next.value, of: one }, push);
                    });
                }
                await parts.return?.();
            } catch (error) {
                console.error(`[ui] failed to read a later part of view ${shown.key}:`, error);
            } finally {
                finish();
            }
        };
        return { started, part: first.value, of: one, rest: (isShown) => void rest(isShown) };
    };

    // The view and the others of its group.
    const groupIn = (window: Window, root: string): Shown[] => {
        const shown = window.shown.get(root);
        if (!shown) return [];
        const group = groupOf.get(shown.key) ?? [shown.key];
        return group.flatMap((key) => window.shown.get(rootKey(shown.tab.session, key)) ?? []);
    };

    // Reads those of the group that are dirty and pushes their first parts at once.
    const readGroup = async (window: Window, group: readonly Shown[]): Promise<void> => {
        await window.page.room?.();
        if (!window.synced || window.closed) return;
        const dirty = group.filter((shown) => {
            if (window.shown.get(shown.root) !== shown) return false;
            if ([...shown.running].some((running) => hasMissed(shown, running))) window.dirty.add(shown.root);
            return window.dirty.delete(shown.root);
        });
        const failed = (shown: Shown, error: unknown) => {
            console.error(`[ui] failed to read view ${shown.root}:`, error);
        };
        const firsts = await Promise.all(
            dirty.map(async (shown) => ({
                shown,
                first: await read(window, shown).catch((error: unknown) => {
                    failed(shown, error);
                    return null;
                }),
            })),
        );
        const went: (() => void)[] = [];
        pushing(window, (push) => {
            for (const { shown, first } of firsts) {
                if (first === null) continue;
                let isShown = false;
                try {
                    isShown = show(window, shown, first, push);
                } catch (error) {
                    failed(shown, error);
                }
                went.push(() => first.rest(isShown));
            }
        });
        for (const rest of went) rest();
    };

    // Reads the views that are dirty once their turn comes, each group apart from the others: a slow view holds up only
    // its own. Resolves once their first parts are pushed.
    const readDirty = async (window: Window, roots: Iterable<string>): Promise<void> => {
        const left = new Set(roots);
        const turns: Promise<void>[] = [];
        for (const root of left) {
            const group = groupIn(window, root);
            if (group.length === 0) continue;
            const turn = Promise.all(group.map((shown) => shown.turn)).then(() => readGroup(window, group));
            for (const shown of group) {
                left.delete(shown.root);
                shown.turn = turn;
            }
            turns.push(turn);
        }
        await Promise.all(turns);
    };

    // Rereads the window's dirty views, `first` before the rest. Resolves with the `seq` after which the page shows
    // `first`.
    const flush = async (window: Window, first: string[] = []): Promise<number> => {
        await readDirty(window, first);
        const { seq } = window;
        if (window.synced) void readDirty(window, window.dirty);
        return seq;
    };

    const schedule = (window: Window) => {
        if (window.scheduled || window.closed || window.acting > 0) return;
        window.scheduled = true;
        setImmediate(() => {
            window.scheduled = false;
            if (window.acting > 0) return;
            // Where nothing was read, what tabs left goes by itself.
            void flush(window).then(() => {
                if (window.left.length > 0) pushing(window, () => {});
            });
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
                kept: new Map(),
                reach: new Set(),
                visited: null,
                running: new Set(),
                turn: Promise.resolve(),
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
        for (const shown of [...window.shown.values()])
            if (shown.tab === tab) window.left.push(...unshow(window, shown));
        if (window.left.length > 0) schedule(window);
        window.tabs.delete(tab);
        tab.windows.delete(window);
    };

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

    // Resets the window to the page's reported state. Resolves to a call that rereads all its views, then drops held
    // entities nothing reaches.
    const sync = async (window: Window, payload: v.InferOutput<(typeof viewActions)['window.sync']>) => {
        const { user } = window;
        const nth = ++window.syncs;
        window.shown.clear();
        window.refs.clear();
        window.dirty.clear();
        window.held = new Map(
            Object.entries(payload.held).map(([key, hash]) => [key, { node: null, hash, refs: new Set<string>() }]),
        );
        window.kept = new KeptByWindow();
        window.kept.reported(payload.kept);
        for (const [session, { views: keys, chat }] of Object.entries(payload.sessions)) {
            if (!UUID.test(session)) continue;
            const shownTab = tabOf(user, session, null);
            for (const key of keys) if (views.has(key)) shownTab.open.add(key);
            if (chat !== undefined) shownTab.chat = chat === null ? null : await chatOf(user, chat);
        }
        window.synced = true;
        for (const shownTab of window.tabs) for (const key of shownTab.open) mark(window, shownTab, key);
        return async () => {
            await readDirty(window, window.dirty);
            if (window.closed || window.syncs !== nth) return;
            const drop = [...window.held.keys()].filter((key) => !window.refs.has(key));
            for (const key of drop) window.held.delete(key);
            if (drop.length > 0) send(window, { entities: [], drop, read: {} });
        };
    };

    const seqAt = (window: Window) => (window.synced ? { conn: window.id, seq: window.seq } : null);

    // Runs one of `viewActions`: what a window shows, which only a page asks for.
    const showIn = async (window: Window, tab: Tab, type: string, payload: unknown): Promise<ActionAnswer> => {
        const refused = (error: string): ActionAnswer => ({ ok: false, error, at: null });
        if (type === 'window.sync') {
            const parsed = v.safeParse(viewActions[type], payload);
            if (!parsed.success) return refused('invalid window.sync payload');
            const syncing = sync(window, parsed.output);
            window.syncing = syncing;
            let readAll;
            try {
                readAll = await syncing;
            } finally {
                if (window.syncing === syncing) window.syncing = null;
            }
            await readAll();
            return { ok: true, at: seqAt(window) };
        }
        if (window.syncing) await window.syncing;
        if (type === 'window.keeps') {
            const parsed = v.safeParse(viewActions[type], payload);
            if (!parsed.success) return refused('invalid window.keeps payload');
            window.kept.reported(parsed.output.kept);
            return { ok: true, at: null };
        }
        if (type === 'chat.open' || type === 'chat.close') {
            const parsed = v.safeParse(viewActions[type], payload);
            if (!parsed.success) return refused('invalid history');
            tab.chat = 'history' in parsed.output ? await chatOf(tab.user, parsed.output.history) : null;
            return { ok: true, at: await answerAt(window, markChatFollowers(tab, window)) };
        }
        const parsed = v.safeParse(viewActions[type as 'view.open' | 'view.close'], payload);
        if (!parsed.success || !views.has(parsed.output.key)) return refused('no such view');
        const { key } = parsed.output;
        if (type === 'view.close') {
            tab.open.delete(key);
            for (const shownIn of tab.windows) {
                const shown = shownIn.shown.get(rootKey(tab.session, key));
                if (shown) hide(shownIn, shown);
            }
            return { ok: true, at: seqAt(window) };
        }
        tab.open.add(key);
        const roots = [...tab.windows].flatMap((shownIn) => mark(shownIn, tab, key) ?? []);
        for (const shownIn of tab.windows) if (shownIn !== window) schedule(shownIn);
        return { ok: true, at: await answerAt(window, roots) };
    };

    // `own`: roots of the views that show what the action did.
    type Done = { status: number; answer: HttpAnswer; own: string[] };
    type Action = NonNullable<ReturnType<typeof actions.get>>;

    const perform = async (
        action: Action,
        tab: Tab,
        window: Window | null,
        { id, again = false, type, session, upload }: Sent,
        payload: unknown,
    ): Promise<Done> => {
        const { user } = tab;
        const finding = id !== undefined && again ? memory?.find(user, id) : undefined;
        const asked = () =>
            finding?.then(
                () => {},
                () => {},
            );
        if (window) await (window.finding = window.finding.then(asked));
        const found = await finding;
        if (found) {
            const lost = { ok: false as const, error: action.saves === null ? UNCONFIRMED : UNSURE };
            return { status: 200, answer: found.answer ?? lost, own: [] };
        }
        const run = async () => {
            await tab.ready;
            performing++;
            try {
                return await action.run({ ...contextOf(tab), upload: upload ?? null }, payload);
            } finally {
                performing--;
                await statesStored(user);
            }
        };
        let done: Done;
        try {
            const result = await acting(() =>
                id !== undefined && memory ? memory.during(user, { id, type, saves: action.saves }, run) : run(),
            );
            const opensViews = 'opensViews' in result ? (result.opensViews ?? []) : [];
            for (const key of opensViews) {
                if (!views.has(key)) throw new Error(`action ${type} opened unknown view ${key}`);
                tab.open.add(key);
            }
            const changed = [...new Set([...(result.changed ?? []), ...opensViews])];
            markEverywhere(user, changed, window);
            const outcome = result.outcome === undefined ? {} : { outcome: result.outcome };
            done = {
                status: 200,
                answer:
                    'rejected' in result ? { ok: false, error: result.rejected, ...outcome } : { ok: true, ...outcome },
                own: (result.own ?? changed).map((key) => rootKey(session, key)),
            };
        } catch (error) {
            console.error(`[ui] ${type} failed:`, error);
            markEverywhere(user, action.views, null);
            const refusal = (await refusalOf?.(user, error)) ?? null;
            const answer = { ok: false as const, error: refusal ?? 'internal' };
            done = { status: refusal === null ? 500 : 409, answer, own: [] };
        }
        if (id !== undefined) memory?.answered(user, id, done.answer, window?.page.connected?.() === false);
        return done;
    };

    // Actions sent with an id, until their answers are confirmed or ANSWER_KEPT_MS passed. Keys as `writeKey`.
    const answers = new Map<string, Promise<Done>>();

    const act = async (user: User, window: Window | null, device: string | null, sent: Sent) => {
        const refused = (error: string) => ({ status: 400, answer: { ok: false as const, error, at: null } });
        const { id, type, session } = sent;
        if (!UUID.test(session)) return refused('no session');
        if (id !== undefined && !UUID.test(id)) return refused('invalid action id');
        const tab = tabOf(user, session, device !== null && UUID.test(device) ? device : null);
        if (type in viewActions && window)
            return { status: 200, answer: await showIn(window, tab, type, sent.payload) };
        if (queries.has(type) && window) {
            if (window.syncing) await window.syncing;
            await tab.ready;
            const context = { user, tab: contextOf(tab), signal: window.waiting.signal };
            const [status, read] = await query(context, type, sent.payload);
            return {
                status,
                answer: read.ok ? { ok: true as const, outcome: read.value, at: null } : { ...read, at: null },
            };
        }
        const action = actions.get(type);
        if (!action) return refused(`no action ${type}`);
        const parsed = v.safeParse(action.schema, sent.payload);
        if (!parsed.success)
            return refused(parsed.issues.map((i) => `${v.getDotPath(i) ?? type}: ${i.message}`).join('; '));
        if (window) window.acting++;
        try {
            if (window?.syncing) await window.syncing;
            const key = id === undefined ? null : writeKey(user, id);
            const before = key === null ? undefined : answers.get(key);
            const doing = before ?? perform(action, tab, window, sent, parsed.output);
            if (key !== null && !before) {
                answers.set(key, doing);
                const forget = () => {
                    if (answers.get(key) === doing) answers.delete(key);
                };
                void doing.then(() => setTimeout(forget, ANSWER_KEPT_MS).unref());
            }
            const { status, answer, own } = await doing;
            return { status, answer: { ...answer, at: await answerAt(window, own) } };
        } finally {
            if (window && --window.acting === 0 && window.dirty.size > 0) schedule(window);
        }
    };

    const query = async (
        context: QueryContext,
        type: string,
        payload: unknown,
    ): Promise<[number, QueryValueOrError]> => {
        const { schema, run } = queries.get(type)!;
        const parsed = v.safeParse(schema, payload);
        if (!parsed.success) {
            const error = parsed.issues.map((i) => `${v.getDotPath(i) ?? type}: ${i.message}`).join('; ');
            return [400, { ok: false, error }];
        }
        try {
            return [200, { ok: true, value: await acting(() => run(context, parsed.output)) }];
        } catch (error) {
            if (error instanceof Refused) return [409, { ok: false, error: error.message }];
            console.error(`[ui] query ${type} failed:`, error);
            return [500, { ok: false, error: 'internal' }];
        }
    };

    const router = express.Router();
    const answering =
        (handle: (request: Request, response: Response) => Promise<[number, HttpAnswer | QueryValueOrError]>) =>
        (request: Request, response: Response) => {
            void handle(request, response)
                .catch((error: unknown): [number, HttpAnswer] => {
                    console.error('[ui] request failed:', error);
                    return [500, { ok: false, error: 'internal' }];
                })
                .then(([status, answer]) => response.status(status).send(answer));
        };
    for (const type of queries.keys())
        router.post(
            `/${type}`,
            answering(async (request, response) => {
                const user = userOf(request);
                if (!user) return [400, { ok: false, error: 'no user' }];
                const waiting = new AbortController();
                response.once('close', () => {
                    waiting.abort();
                });
                return query({ user, tab: null, signal: waiting.signal }, type, request.body);
            }),
        );
    for (const type of actions.keys())
        router.post(
            `/${type}`,
            answering(async (request) => {
                const { file } = request as Request & { file?: MulterFile };
                try {
                    const user = userOf(request);
                    if (!user) return [400, { ok: false, error: 'no user' }];
                    let payload = request.body as unknown;
                    if (file) {
                        const field = (payload as { payload?: unknown }).payload;
                        try {
                            payload = JSON.parse(typeof field === 'string' ? field : '{}');
                        } catch {
                            return [400, { ok: false, error: 'payload is not JSON' }];
                        }
                    }
                    const id = request.get(ACTION_ID_HEADER);
                    const { status, answer } = await act(user, null, request.get(DEVICE_HEADER) ?? null, {
                        type,
                        payload,
                        session: request.get(SESSION_HEADER) ?? '',
                        ...(id === undefined ? {} : { id, again: true }),
                        ...(file ? { upload: uploadOf(file) } : {}),
                    });
                    const { at: _at, ...rest } = answer;
                    return [status, rest];
                } finally {
                    if (file) await fs.rm(file.path, { force: true });
                }
            }),
        );

    return {
        router,
        closeUser(user) {
            for (const window of windowsOf(user)) {
                window.closed = true;
                window.waiting.abort();
                windows.delete(window);
            }
            for (const tab of [...tabs.values()]) if (sameUser(tab.user, user)) closeTab(tab);
        },
        connect(user, home, device, page) {
            const window: Window = {
                id: randomUUID(),
                user,
                home,
                device,
                page,
                synced: false,
                left: [],
                syncing: null,
                finding: Promise.resolve(),
                closed: false,
                waiting: new AbortController(),
                seq: 0,
                held: new Map(),
                kept: new KeptByWindow(),
                refs: new Map(),
                shown: new Map(),
                dirty: new Set(),
                tabs: new Set(),
                syncs: 0,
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
                act: async (sent) => (await act(user, window, device, sent)).answer,
                isQuery: (type) => queries.has(type),
                confirmed(id) {
                    answers.delete(writeKey(user, id));
                    memory?.forget(user, id);
                },
                close() {
                    window.closed = true;
                    window.waiting.abort();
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
        async sessionMoved(user, session) {
            const tab = tabs.get(session);
            if (lastChat === undefined || !tab || !sameUser(tab.user, user)) return;
            const chat = await lastChat(user, session);
            if (tabs.get(session) !== tab || tab.chat?.tree === chat?.tree) return;
            tab.chat = chat;
            markChatFollowers(tab, null);
        },
        changed(user, keys) {
            markEverywhere(user, keys, null);
        },
        changedForAll(keys) {
            for (const window of windows) {
                for (const tab of window.tabs) for (const key of keys) mark(window, tab, key);
                schedule(window);
            }
        },
        hasWindows: () => windows.size > 0,
        storeChanged(user, changes) {
            for (const window of windowsOf(user)) {
                for (const shown of window.shown.values()) {
                    if (shown.visited?.meets(changes) === true) window.dirty.add(shown.root);
                    for (const { missed } of shown.running) missed.push(changes);
                }
                schedule(window);
            }
        },
    };
}
