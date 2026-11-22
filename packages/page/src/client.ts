import { createSignal, flush } from 'solid-js';
import type { Accessor, Signal } from 'solid-js';
import { createStore, reconcile } from 'solid-js';
import type { ActionViews, ChatOwner, ViewFrame, ViewPush } from '@st/protocol';
import { isNameStyles } from './name-styles.ts';
import type { NameStyleSheet } from './name-styles.ts';

export type ActionResult = { ok: true; outcome?: unknown } | { ok: false; error: string; outcome?: unknown };

export type Client = {
    send(type: string, payload: unknown, file?: File): Promise<ActionResult>;
    view<T>(key: string): Accessor<T | undefined>;
    receive(push: ViewPush): void;
    reconnected: (chat: ChatOwner | null) => Promise<void>;
    reread: (key: string) => Promise<void>;
    version: (key: string) => number;
};

export type ClientOptions = {
    headers: () => Record<string, string>;
    nameStyleSheet?: NameStyleSheet;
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

export function createClient({ headers, nameStyleSheet }: ClientOptions): Client {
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
                    if ('patch' in frame) nameStyleSheet.add(frame.key, carriedNameStyles);
                    else nameStyleSheet.set(frame.key, carriedNameStyles);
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
        const head = { ...headers() };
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

    return {
        async send(type, payload, file) {
            const body = await post(type, payload, file);
            apply(body.views);
            if (body.ok) return { ok: true, outcome: body.outcome };
            return {
                ok: false,
                error: body.error,
                ...(body.outcome === undefined ? {} : { outcome: body.outcome }),
            };
        },
        view<T>(key: string) {
            const known = views.has(key);
            const target = entry(key);
            if (!known) void open(key);
            return target.get as Accessor<T | undefined>;
        },
        receive(push) {
            apply(Array.isArray(push.views) ? push.views : []);
        },
        async reconnected(chat) {
            receivedVersions.clear();
            for (const [, setVersion] of versions.values()) setVersion(0);
            apply((await post(chat ? 'chat.open' : 'chat.close', chat ?? {})).views);
            await Promise.all([...views.keys()].map((key) => open(key)));
        },
        reread: (key) => open(key),
        version: (key) => versionOf(key)[0](),
    };
}
