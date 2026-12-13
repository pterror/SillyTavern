import fs from 'node:fs/promises';
import express from 'express';
import type { Request, Response, Router } from 'express';
import * as v from 'valibot';
import { SESSION_HEADER, viewActions } from '@st/protocol';
import type { ActionViews, ActionSchemas, ChatOwner, QueryValueOrError, ViewFrame, ViewPush } from '@st/protocol';

export type User = { handle: string; directories: { root: string } & Record<string, string> };

export type ChatRef = { tree: string };

// `device`: the browser the tab is in (`X-ST-Device`), as its latest request named it; null until one does.
export type ViewContext = { user: User; session: string; device: string | null; chat: ChatRef | null };

export type Upload = { path: string; name: string; type: string; size: number };

export type ActionContext = ViewContext & { upload: Upload | null };

// `own`: the views of `changed` and `opensViews` that show what the action did, answered first; the rest follow in the
// same answer, each a later part of its own, in the order listed. Without it every view is the action's own.
export type ActionResult =
    | { changed: string[]; opensViews?: string[]; own?: string[]; outcome?: unknown }
    | { rejected: string; changed?: string[]; own?: string[]; outcome?: unknown };

type Handlers<S extends ActionSchemas> = {
    [T in keyof S]: (context: ActionContext, payload: v.InferOutput<S[T]>) => Promise<ActionResult>;
};

export type ViewReader = (context: ViewContext) => Promise<unknown> | AsyncIterable<unknown>;

// What a read knows of its caller: only the user, as a caller that isn't a tab has no session and shows nothing.
export type QueryContext = { user: User };

type QueryHandlers<S extends ActionSchemas> = {
    [T in keyof S]: (context: QueryContext, payload: v.InferOutput<S[T]>) => Promise<unknown>;
};

export type Area = {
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
    sessionClosed: (session: string) => void;
};

export function defineArea<S extends ActionSchemas, R extends ActionSchemas = Record<never, never>>(area: {
    schemas: S;
    views: Area['views'];
    actions: Handlers<S>;
    querySchemas?: R;
    queries?: QueryHandlers<R>;
    followChat?: string[];
    openFromStart?: string[];
    sessionClosed?: (session: string) => void;
}): Area {
    const queries: Area['queries'] = {};
    for (const [type, schema] of Object.entries(area.querySchemas ?? {})) {
        const run = area.queries?.[type];
        if (!run) throw new Error(`The read ${type} has no handler`);
        queries[type] = { schema, run: run as Area['queries'][string]['run'] };
    }
    return {
        schemas: area.schemas,
        views: area.views,
        actions: area.actions as Area['actions'],
        queries,
        followChat: area.followChat ?? [],
        openFromStart: area.openFromStart ?? [],
        sessionClosed: area.sessionClosed ?? (() => {}),
    };
}

type Tab = {
    user: User;
    session: string;
    device: string | null;
    chat: ChatRef | null;
    open: Set<string>;
    streams: Set<(push: ViewPush) => void>;
};

type MulterFile = { path: string; originalname: string; mimetype: string; size: number };

const DEVICE_HEADER = 'X-ST-Device';
const PARTS = 1_000_000;

class Patch {
    readonly value: unknown;
    constructor(value: unknown) {
        this.value = value;
    }
}

export const patch = (value: unknown): unknown => new Patch(value);

export const patchOf = (part: unknown): { value: unknown } | null => (part instanceof Patch ? part : null);

const isParts = (value: unknown): value is AsyncIterable<unknown> =>
    typeof value === 'object' && value !== null && Symbol.asyncIterator in value;
const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type UiOptions = {
    userOf: (request: Request) => User | null;
    chatOf: (user: User, owner: ChatOwner) => Promise<ChatRef | null>;
};

export type Ui = {
    router: Router;
    // `POST` a `{ type, payload }` to read what an area answers for a caller that isn't a tab.
    queryRouter: Router;
    // Pushes `session`'s views to `push`, each tagged with it, until the returned detach. One stream attaches each
    // session its window shows; the session is closed when its last stream detaches.
    attach(user: User, session: string, device: string | null, push: (push: ViewPush) => void): () => void;
    showChat(user: User, session: string, device: string | null, chat: ChatRef | null): Promise<ViewFrame[]>;
    chatMoved(user: User, session: string): Promise<void>;
    changed(user: User, keys: string[]): Promise<void>;
    changedFor(user: User, session: string, keys: string[]): Promise<void>;
    // Forgets the user's tabs, as for a user whose account is closed: the next with their folder starts with none.
    closeUser(user: User): void;
};

export function createUi(areas: Area[], { userOf, chatOf }: UiOptions): Ui {
    const views = new Map<string, Area['views'][string]>();
    const actions = new Map<string, { schema: v.GenericSchema; run: Area['actions'][string]; views: string[] }>();
    const followChat = new Set<string>();
    const openFromStart = areas.flatMap((area) => area.openFromStart);
    for (const area of areas) {
        for (const [key, read] of Object.entries(area.views)) {
            if (views.has(key)) throw new Error(`Two areas define the view ${key}`);
            views.set(key, read);
        }
        for (const [type, schema] of Object.entries(area.schemas)) {
            const run = area.actions[type];
            if (!run) throw new Error(`The action ${type} has no handler`);
            if (actions.has(type) || type in viewActions) throw new Error(`Two areas define the action ${type}`);
            actions.set(type, { schema, run, views: Object.keys(area.views) });
        }
        for (const key of area.followChat) followChat.add(key);
    }
    const queries = new Map<string, Area['queries'][string]>();
    for (const area of areas) {
        for (const [type, query] of Object.entries(area.queries)) {
            if (queries.has(type)) throw new Error(`Two areas define the read ${type}`);
            queries.set(type, query);
        }
    }

    const tabs = new Map<string, Tab>();
    let lastVersion = 0;
    const nextVersion = () => (lastVersion = Math.max(lastVersion + 1, Date.now() * 1000));

    const tabOf = (user: User, session: string, device: string | null): Tab => {
        let tab = tabs.get(session);
        if (!tab || tab.user.directories.root !== user.directories.root) {
            if (tab) for (const area of areas) area.sessionClosed(session);
            tab = { user, session, device, chat: null, open: new Set(openFromStart), streams: new Set() };
            tabs.set(session, tab);
        }
        if (device !== null) tab.device = device;
        return tab;
    };

    type Read = { frames: ViewFrame[]; later: AsyncIterable<ViewFrame>[] };

    const frame = async (tab: Tab, key: string): Promise<Read> => {
        const read = views.get(key);
        if (!read) throw new Error(`No view ${key}`);
        const version = nextVersion();
        lastVersion += PARTS;
        const value = read({ user: tab.user, session: tab.session, device: tab.device, chat: tab.chat });
        if (!isParts(value)) return { frames: [{ key, version, value: await value }], later: [] };
        const parts = value[Symbol.asyncIterator]();
        const first = await parts.next();
        if (first.done === true) throw new Error(`The view ${key} read nothing`);
        const head = first.value as unknown;
        const later = (async function* () {
            for (let part = 1; ; part++) {
                const next = await parts.next();
                if (next.done === true) return;
                if (part >= PARTS) throw new Error(`The view ${key} read too many parts`);
                const value = next.value as unknown;
                yield value instanceof Patch
                    ? { key, version: version + part, patch: value.value }
                    : { key, version: version + part, value };
            }
        })();
        const opening: ViewFrame =
            head instanceof Patch ? { key, version, patch: head.value } : { key, version, value: head };
        return { frames: [opening], later: [later] };
    };

    const framesOf = async (tab: Tab, keys: Iterable<string>): Promise<Read> => {
        const all: Read = { frames: [], later: [] };
        for (const key of new Set(keys)) {
            if (!tab.open.has(key)) continue;
            const { frames, later } = await frame(tab, key);
            all.frames.push(...frames);
            all.later.push(...later);
        }
        return all;
    };

    const push = (tab: Tab, { frames, later }: Read) => {
        if (frames.length > 0)
            for (const stream of tab.streams) stream({ type: 'views', session: tab.session, views: frames });
        for (const parts of later) {
            void (async () => {
                for await (const part of parts) {
                    if (tab.streams.size === 0) break;
                    for (const stream of tab.streams) stream({ type: 'views', session: tab.session, views: [part] });
                }
            })().catch((error: unknown) => console.error("[ui] a view's later part not read:", error));
        }
    };

    const pushEach = async (tab: Tab, keys: Iterable<string>) => {
        for (const key of new Set(keys)) {
            if (tab.streams.size === 0) return;
            if (tab.open.has(key)) push(tab, await frame(tab, key));
        }
    };

    const spread = async (user: User, keys: string[], actor: Tab | null) => {
        for (const tab of [...tabs.values()]) {
            if (tab === actor || tab.user.directories.root !== user.directories.root) continue;
            await pushEach(tab, keys);
        }
    };

    const pushTo = async (user: User, session: string, keys: Iterable<string>) => {
        const tab = tabs.get(session);
        if (!tab || tab.user.directories.root !== user.directories.root) return;
        await pushEach(tab, keys);
    };

    const act = async (request: Request, response: Response) => {
        const respond = async (
            result: ActionViews,
            status = 200,
            later: AsyncIterable<ViewFrame>[] = [],
            rest: { tab: Tab; keys: string[]; pushed: string[] } | null = null,
        ) => {
            const after = rest ? rest.keys.filter((key) => rest.tab.open.has(key)) : [];
            const others = async () => {
                if (!rest) return;
                try {
                    await spread(rest.tab.user, rest.pushed, rest.tab);
                } catch (error) {
                    console.error("[ui] the user's other tabs not pushed:", error);
                }
            };
            if (later.length === 0 && after.length === 0) {
                response.status(status).send(result);
                await others();
                return;
            }
            response.status(status).type('application/x-ndjson');
            response.write(`${JSON.stringify(result)}\n`);
            const drain = async (parts: AsyncIterable<ViewFrame>) => {
                try {
                    for await (const part of parts) {
                        if (response.destroyed) break;
                        response.write(`${JSON.stringify({ views: [part] })}\n`);
                    }
                } catch (error) {
                    console.error("[ui] a view's later part not read:", error);
                }
            };
            const draining = later.map(drain);
            for (const key of after) {
                if (response.destroyed) break;
                if (rest === null || !rest.tab.open.has(key)) continue;
                try {
                    const viewFrames = await frame(rest.tab, key);
                    response.write(`${JSON.stringify({ views: viewFrames.frames })}\n`);
                    draining.push(...viewFrames.later.map(drain));
                } catch (error) {
                    console.error(`[ui] the view ${key} not read after the answer:`, error);
                }
            }
            const pushing = others();
            await Promise.all(draining);
            response.end();
            await pushing;
        };
        const file = (request as Request & { file?: MulterFile }).file;
        const upload = file ? { path: file.path, name: file.originalname, type: file.mimetype, size: file.size } : null;
        const body = request.body as { type?: unknown; payload?: unknown } | undefined;
        const type = typeof body?.type === 'string' ? body.type : '';
        let mayHaveChanged: string[] = [];
        let tab: Tab | null = null;
        try {
            const user = userOf(request);
            const session = request.get(SESSION_HEADER);
            if (!user || session === undefined || !SESSION.test(session)) {
                await respond({ ok: false, error: 'no session', views: [] }, 400);
                return;
            }
            const device = request.get(DEVICE_HEADER);
            tab = tabOf(user, session, device !== undefined && SESSION.test(device) ? device : null);
            let payload: unknown = body?.payload;
            if (typeof payload === 'string') {
                try {
                    payload = JSON.parse(payload);
                } catch {
                    await respond({ ok: false, error: 'the payload is not JSON', views: [] }, 400);
                    return;
                }
            }
            if (type === 'chat.open' || type === 'chat.close') {
                const parsed = v.safeParse(viewActions[type], payload);
                if (!parsed.success) {
                    await respond({ ok: false, error: 'not a chat', views: [] }, 400);
                    return;
                }
                tab.chat = type === 'chat.open' ? await chatOf(user, parsed.output as ChatOwner) : null;
                const viewFrames = await framesOf(tab, followChat);
                await respond({ ok: true, views: viewFrames.frames }, 200, viewFrames.later);
                return;
            }
            if (type === 'view.open' || type === 'view.close') {
                const parsed = v.safeParse(viewActions[type], payload);
                if (!parsed.success || !views.has(parsed.output.key)) {
                    await respond({ ok: false, error: 'no such view', views: [] }, 400);
                    return;
                }
                if (type === 'view.close') {
                    tab.open.delete(parsed.output.key);
                    await respond({ ok: true, views: [] });
                    return;
                }
                tab.open.add(parsed.output.key);
                const viewFrames = await frame(tab, parsed.output.key);
                await respond({ ok: true, views: viewFrames.frames }, 200, viewFrames.later);
                return;
            }
            const action = actions.get(type);
            if (!action) {
                await respond({ ok: false, error: `no action ${type}`, views: [] }, 400);
                return;
            }
            const parsed = v.safeParse(action.schema, payload);
            if (!parsed.success) {
                const issue = parsed.issues.map((i) => `${v.getDotPath(i) ?? type}: ${i.message}`).join('; ');
                await respond({ ok: false, error: issue, views: [] }, 400);
                return;
            }
            mayHaveChanged = action.views;
            const result = await action.run(
                { user, session, device: tab.device, chat: tab.chat, upload },
                parsed.output,
            );
            const opensViews = 'opensViews' in result ? (result.opensViews ?? []) : [];
            for (const key of opensViews) {
                if (!views.has(key)) throw new Error(`The action ${type} opens no view ${key}`);
                tab.open.add(key);
            }
            const changed = [...new Set([...(result.changed ?? []), ...opensViews])];
            const own = result.own ?? changed;
            for (const key of own) {
                if (!changed.includes(key))
                    throw new Error(`The action ${type} calls ${key} its own but didn't change it`);
            }
            const first = await framesOf(tab, own);
            const rest = changed.filter((key) => !own.includes(key));
            await respond(
                'rejected' in result
                    ? {
                          ok: false,
                          error: result.rejected,
                          views: first.frames,
                          ...(result.outcome === undefined ? {} : { outcome: result.outcome }),
                      }
                    : { ok: true, views: first.frames, ...('outcome' in result ? { outcome: result.outcome } : {}) },
                200,
                first.later,
                { tab, keys: rest, pushed: [...own, ...rest] },
            );
            return;
        } catch (error) {
            console.error(`[ui] ${type} failed:`, error);
            if (response.headersSent) return;
            const rest =
                tab && mayHaveChanged.length > 0 ? { tab, keys: mayHaveChanged, pushed: mayHaveChanged } : null;
            await respond({ ok: false, error: 'internal', views: [] }, 500, [], rest);
            return;
        } finally {
            if (upload) await fs.rm(upload.path, { force: true });
        }
    };
    const router = express.Router();
    router.post('/', (request: Request, response: Response) => {
        act(request, response).catch((error: unknown) => {
            console.error('[ui] action not finished:', error);
            if (!response.headersSent) response.status(500).send({ ok: false, error: 'internal', views: [] });
        });
    });

    const handleQuery = async (request: Request): Promise<{ status: number; result: QueryValueOrError }> => {
        const body = request.body as { type?: unknown; payload?: unknown } | undefined;
        const type = typeof body?.type === 'string' ? body.type : '';
        const user = userOf(request);
        if (!user) return { status: 400, result: { ok: false, error: 'no user' } };
        const query = queries.get(type);
        if (!query) return { status: 400, result: { ok: false, error: `no read ${type}` } };
        const parsed = v.safeParse(query.schema, body?.payload);
        if (!parsed.success) {
            const issue = parsed.issues.map((i) => `${v.getDotPath(i) ?? type}: ${i.message}`).join('; ');
            return { status: 400, result: { ok: false, error: issue } };
        }
        try {
            return { status: 200, result: { ok: true, value: await query.run({ user }, parsed.output) } };
        } catch (error) {
            console.error(`[ui] the read ${type} failed:`, error);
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
            for (const [session, tab] of [...tabs]) {
                if (tab.user.directories.root !== user.directories.root) continue;
                tabs.delete(session);
                for (const area of areas) area.sessionClosed(session);
            }
        },
        attach(user, session, device, push) {
            const tab = tabOf(user, session, device);
            tab.streams.add(push);
            return () => {
                tab.streams.delete(push);
                if (tab.streams.size === 0 && tabs.get(session) === tab) {
                    tabs.delete(session);
                    for (const area of areas) area.sessionClosed(session);
                }
            };
        },
        async showChat(user, session, device, chat) {
            const tab = tabOf(user, session, device);
            if (tab.chat?.tree === chat?.tree) return [];
            tab.chat = chat;
            const viewFrames = await framesOf(tab, followChat);
            push(tab, { frames: [], later: viewFrames.later });
            return viewFrames.frames;
        },
        async chatMoved(user, session) {
            if (tabs.get(session)?.chat) await pushTo(user, session, followChat);
        },
        async changed(user, keys) {
            await spread(user, keys, null);
        },
        changedFor: (user, session, keys) => pushTo(user, session, keys),
    };
}
