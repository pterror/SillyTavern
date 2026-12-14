import { createSignal, flush } from 'solid-js';
import type { Accessor, Signal } from 'solid-js';
import { createStore, reconcile } from 'solid-js';
import { SESSION_HEADER } from '@st/protocol';
import type { ActionViews, ChatOwner, ViewFrame, ViewPush } from '@st/protocol';
import { isNameStyles } from './name-styles.ts';
import type { NameStyleSheet } from './name-styles.ts';

export type ActionResult = { ok: true; outcome?: unknown } | { ok: false; error: string; outcome?: unknown };

// What one session shows, and the actions it sends.
export type Client = {
    send(type: string, payload: unknown, file?: File): Promise<ActionResult>;
    // Sends `value` (JSON) as `type`'s payload with at most one request in flight per `key`. A value written meanwhile
    // waits; when the request answers, only the newest is sent, and only if it differs from the one just sent.
    write(type: string, key: string, value: unknown): void;
    // Resolves once each key's newest value is answered, first sending any the server didn't take; true when it took
    // every one.
    flush(): Promise<boolean>;
    view<T>(key: string): Accessor<T | undefined>;
    receive(views: ViewFrame[]): void;
    // `chat`: the chat the old page shows in this session, told to the server first; left out, the server's stands.
    reconnected: (chat?: ChatOwner | null) => Promise<void>;
    reread: (key: string) => Promise<void>;
    version: (key: string) => number;
};

export type ClientOptions = {
    headers: () => Record<string, string>;
    session: () => string;
    nameStyleSheet?: NameStyleSheet | undefined;
};

// A browser tab of the app: one stream carries the pushes of every session it shows, and each has its own client.
export type PageWindow = {
    home: Client;
    // The client of `session`, made on first use.
    client(session: string): Client;
    // A client acting for whichever session `session` names at the time; pushes reach it while they are that
    // session's. `chat`: the chat the old page shows in it, told to the server on reconnect.
    follow(session: () => string, chat: () => ChatOwner | null): Client;
    receive(push: ViewPush): void;
    reconnected(): Promise<void>;
};

export type WindowOptions = {
    headers: () => Record<string, string>;
    // The session that identifies the window to the server; the window can move to another one.
    home: () => string;
    nameStyleSheet?: NameStyleSheet | undefined;
};

const ENDPOINT = '/api/ui/action';

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

function merged(view: unknown, change: unknown): unknown {
    if (!isRecord(view) || !isRecord(change)) return change;
    for (const [key, value] of Object.entries(change)) view[key] = merged(view[key], value);
    return view;
}

async function* readLines(body: ReadableStream<Uint8Array>): AsyncGenerator<string, void, undefined> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let rest = '';
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        rest += decoder.decode(value, { stream: true });
        let end = rest.indexOf('\n');
        while (end >= 0) {
            const line = rest.slice(0, end);
            rest = rest.slice(end + 1);
            if (line.trim() !== '') yield line;
            end = rest.indexOf('\n');
        }
    }
    if (rest.trim() !== '') yield rest;
}

export function createClient({ headers, session, nameStyleSheet }: ClientOptions): Client {
    // Each view's names are drawn under its session's scope, so two sessions showing one view don't share them.
    const nameStyleScopes = new Map<string, string>();
    const views = new Map<
        string,
        { set: (value: unknown) => void; patch: (change: unknown) => void; get: Accessor<unknown> }
    >();
    const versions = new Map<string, Signal<number>>();
    // Versions are checked while a batch is being staged, before its signals commit.
    const receivedVersions = new Map<string, number>();
    const versionOf = (key: string): Signal<number> => {
        let found = versions.get(key);
        if (!found) {
            found = createSignal(0);
            versions.set(key, found);
        }
        return found;
    };

    const entry = (key: string) => {
        let found = views.get(key);
        if (!found) {
            const [store, setStore] = createStore<{ value: unknown }>({ value: undefined });
            found = {
                get: () => store.value,
                set: (value) => setStore(reconcile({ value }, 'id')),
                patch: (change) =>
                    setStore((view) => {
                        view.value = merged(view.value, change);
                    }),
            };
            views.set(key, found);
        }
        return found;
    };

    const apply = (frames: ViewFrame[]) => {
        flush(() => {
            for (const frame of frames) {
                const target = entry(frame.key);
                const [, setVersion] = versionOf(frame.key);
                if (frame.version <= (receivedVersions.get(frame.key) ?? 0)) continue;
                receivedVersions.set(frame.key, frame.version);
                if ('patch' in frame) target.patch(frame.patch);
                else target.set(frame.value);
                setVersion(frame.version);
                const carried = 'patch' in frame ? frame.patch : frame.value;
                const carriedNameStyles = isRecord(carried) ? carried['nameStyles'] : undefined;
                if (nameStyleSheet && isNameStyles(carriedNameStyles)) {
                    const scope = `${session()}:${frame.key}`;
                    const before = nameStyleScopes.get(frame.key);
                    if (before !== undefined && before !== scope) nameStyleSheet.drop(before);
                    nameStyleScopes.set(frame.key, scope);
                    if ('patch' in frame) nameStyleSheet.add(scope, carriedNameStyles);
                    else nameStyleSheet.set(scope, carriedNameStyles);
                }
            }
        });
    };

    const post = async (type: string, payload: unknown, file?: File): Promise<ActionViews> => {
        try {
            const body = (await request(type, payload, file, apply)) as {
                ok?: unknown;
                error?: unknown;
                views?: ViewFrame[];
                outcome?: unknown;
            } | null;
            const views = Array.isArray(body?.views) ? body.views : [];
            if (body?.ok === true)
                return { ok: true, views, ...(body.outcome === undefined ? {} : { outcome: body.outcome }) };
            return {
                ok: false,
                error: typeof body?.error === 'string' ? body.error : 'Request refused.',
                views,
                ...(body?.outcome === undefined ? {} : { outcome: body.outcome }),
            };
        } catch {
            return { ok: false, error: "The server can't be reached.", views: [] };
        }
    };

    const request = async (
        type: string,
        payload: unknown,
        file: File | undefined,
        later: (frames: ViewFrame[]) => void,
    ): Promise<unknown> => {
        let body: BodyInit;
        const head: Record<string, string> = { ...headers(), [SESSION_HEADER]: session() };
        if (file) {
            const form = new FormData();
            form.set('type', type);
            form.set('payload', JSON.stringify(payload));
            form.set('avatar', file);
            body = form;
            delete head['Content-Type'];
        } else {
            body = JSON.stringify({ type, payload });
            head['Content-Type'] = 'application/json';
        }
        const response = await fetch(ENDPOINT, { method: 'POST', headers: head, body });
        const rejected = { ok: false, error: `Server error (${response.status}).` };
        if (!(response.headers.get('Content-Type') ?? '').includes('ndjson') || !response.body) {
            return response.json().catch(() => rejected);
        }
        const lines = readLines(response.body);
        const first = await lines.next();
        if (first.done === true) return rejected;
        const firstPart = JSON.parse(first.value) as unknown;
        if (isRecord(firstPart) && Array.isArray(firstPart['views'])) later(firstPart['views'] as ViewFrame[]);
        void (async () => {
            for await (const line of { [Symbol.asyncIterator]: () => lines }) {
                const part = JSON.parse(line) as { views?: ViewFrame[] };
                if (Array.isArray(part.views)) later(part.views);
            }
        })().catch(() => {
            // The answer was cut off: the views keep what came; the stream's next push or a reread brings the rest.
        });
        return firstPart;
    };

    const open = async (key: string) => {
        apply((await post('view.open', { key })).views);
    };

    const send = async (type: string, payload: unknown, file?: File): Promise<ActionResult> => {
        const body = await post(type, payload, file);
        apply(body.views);
        if (body.ok) return { ok: true, outcome: body.outcome };
        return {
            ok: false,
            error: body.error,
            ...(body.outcome === undefined ? {} : { outcome: body.outcome }),
        };
    };

    // `taken`: the JSON of the value the server last took; `flight`: the request in flight, settled after its answer
    // is handled.
    type Slot = { type: string; value: string; taken: string | null; flight: Promise<void> | null };
    const slots = new Map<string, Slot>();
    const sendSlot = (slot: Slot) => {
        const sent = slot.value;
        slot.flight = send(slot.type, JSON.parse(sent) as unknown).then((result) => {
            if (result.ok) slot.taken = sent;
            slot.flight = null;
            if (slot.value !== sent) sendSlot(slot);
        });
    };
    const settled = async (slot: Slot) => {
        while (slot.flight) await slot.flight;
    };

    return {
        send,
        write(type, key, value) {
            const json = JSON.stringify(value);
            let slot = slots.get(key);
            if (!slot) {
                slot = { type, value: json, taken: null, flight: null };
                slots.set(key, slot);
            }
            slot.type = type;
            slot.value = json;
            if (!slot.flight && slot.value !== slot.taken) sendSlot(slot);
        },
        async flush() {
            const taken = await Promise.all(
                [...slots.values()].map(async (slot) => {
                    await settled(slot);
                    if (slot.value !== slot.taken) {
                        sendSlot(slot);
                        await settled(slot);
                    }
                    return slot.value === slot.taken;
                }),
            );
            return taken.every(Boolean);
        },
        view<T>(key: string) {
            const known = views.has(key);
            const target = entry(key);
            if (!known) void open(key);
            return target.get as Accessor<T | undefined>;
        },
        // A push reaches only the views this client shows: two clients of one session each take their own.
        receive: (frames) => apply(frames.filter((frame) => views.has(frame.key))),
        async reconnected(chat) {
            receivedVersions.clear();
            for (const [, setVersion] of versions.values()) setVersion(0);
            if (chat !== undefined) apply((await post(chat ? 'chat.open' : 'chat.close', chat ?? {})).views);
            await Promise.all([...views.keys()].map((key) => open(key)));
        },
        reread: (key) => open(key),
        version: (key) => versionOf(key)[0](),
    };
}

export function createWindow({ headers, home, nameStyleSheet }: WindowOptions): PageWindow {
    const homeClient = createClient({ headers, session: home, nameStyleSheet });
    const others = new Map<string, Client>();
    const clientOf = (session: string) => (session === home() ? homeClient : others.get(session));
    const followers: { client: Client; session: () => string; chat: () => ChatOwner | null }[] = [];
    return {
        home: homeClient,
        client(session) {
            let found = clientOf(session);
            if (!found) {
                found = createClient({ headers, session: () => session, nameStyleSheet });
                others.set(session, found);
            }
            return found;
        },
        follow(session, chat) {
            const client = createClient({ headers, session, nameStyleSheet });
            followers.push({ client, session, chat });
            return client;
        },
        receive(push) {
            clientOf(push.session)?.receive(push.views);
            for (const follower of followers) {
                if (follower.session() === push.session) follower.client.receive(push.views);
            }
        },
        async reconnected() {
            await Promise.all([
                homeClient.reconnected(),
                ...[...others.values()].map((c) => c.reconnected()),
                ...followers.map((f) => f.client.reconnected(f.chat())),
            ]);
        },
    };
}
