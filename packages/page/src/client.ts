import { createSignal, createStore, flush, reconcile } from 'solid-js';
import type { Accessor, Signal } from 'solid-js';
import { REF, SESSION_HEADER, rootKey } from '@st/protocol';
import type { ActionAnswer, ChatOwner, FieldChange, ViewPush } from '@st/protocol';
import type { Upload } from '@st/protocol/upload';
import { isNameStyles } from './name-styles.ts';
import type { NameStyleSheet } from './name-styles.ts';
import type { ActionResult } from './app-api.ts';

export type { ActionResult };

// Views and actions of one session.
export type Client = {
    // Resolves once the window has applied the push carrying the action's result.
    send(type: string, payload: unknown, file?: File | Upload): Promise<ActionResult>;
    // Sends `value` (JSON) as the payload of `type`, at most one request in flight per `key`. Values written while a
    // request is in flight are coalesced: on its answer only the newest is sent, and only if it differs from the last.
    write(type: string, key: string, value: unknown): void;
    // Resolves once every key's newest value is answered, resending any the server rejected. True if all were taken.
    flush(): Promise<boolean>;
    view<T>(key: string): Accessor<T | undefined>;
    // Call after `session()` changes: reopens every view in the new session. `chat` is sent first as `chat.open` or
    // `chat.close`; if undefined, the server keeps its current chat.
    sessionMoved: (chat?: ChatOwner | null) => Promise<void>;
    reread: (key: string) => Promise<void>;
    // Read version of the view; 0 until first read.
    version: (key: string) => number;
};

// One browser tab. A single push stream feeds one entity store shared by the views of every session in the tab.
export type PageWindow = {
    home: Client;
    // Created on first use.
    client(session: string): Client;
    // Forgets the client of `session` (e.g. its tab closed); it is left out of later `window.sync` calls.
    release(session: string): void;
    // Client whose session is re-read from `session()` on every request. `chat()` is sent with `window.sync`.
    follow(session: () => string, chat: () => ChatOwner | null): Client;
    receive(push: ViewPush): void;
    // Call after the stream reconnects: sends `window.sync` (held hashes and open views) and resolves once the
    // server has pushed what is missing.
    reconnected(): Promise<void>;
};

export type WindowOptions = {
    headers: () => Record<string, string>;
    // Session identifying the window to the server; may change over time.
    home: () => string;
    nameStyleSheet?: NameStyleSheet | undefined;
};

const ENDPOINT = '/api/ui/action';

// Non-enumerable key on each entity object, so list edits can map stored items back to entity keys.
const KEY = Symbol('entity key');

type Entity = Record<string, unknown> & { [KEY]?: string };
type At = { conn: string; seq: number } | null;

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const isEntity = (value: unknown): boolean => isRecord(value) && (value as Entity)[KEY] !== undefined;

function merged(view: unknown, change: unknown): unknown {
    if (!isRecord(view) || !isRecord(change) || isEntity(view) || isEntity(change)) return change;
    for (const [key, value] of Object.entries(change)) view[key] = merged(view[key], value);
    return view;
}

// For a whole-value set without entities: reconciles each record of `value` into the matching record of `before` (by
// `id`, else by index) and reuses it, so rendered rows keep their identity while readers still see the change.
function kept(before: unknown, value: unknown): unknown {
    if (!Array.isArray(before) || !Array.isArray(value)) return value;
    const byId = new Map<unknown, unknown>();
    for (const item of before) if (isRecord(item) && item['id'] !== undefined) byId.set(item['id'], item);
    return value.map((item: unknown, index) => {
        if (!isRecord(item)) return item;
        const old = item['id'] !== undefined ? byId.get(item['id']) : before[index];
        if (!isRecord(old) || (item['id'] === undefined && old['id'] !== undefined)) return item;
        reconcile(item, 'id')(old);
        return old;
    });
}

function edited(from: string[], edits: (number | string[])[]): string[] {
    const out: string[] = [];
    let at = 0;
    for (const edit of edits) {
        if (Array.isArray(edit)) out.push(...edit);
        else if (edit >= 0) {
            out.push(...from.slice(at, at + edit));
            at += edit;
        } else at -= edit;
    }
    out.push(...from.slice(at));
    return out;
}

export function createWindow({ headers, home, nameStyleSheet }: WindowOptions): PageWindow {
    const [store, setStore] = createStore<Record<string, Entity>>({});
    const raws = new Map<string, Entity>();
    const hashes = new Map<string, string | null>();
    const versions = new Map<string, Signal<number>>();
    const versionOf = (root: string): Signal<number> => {
        let found = versions.get(root);
        if (!found) {
            found = createSignal(0);
            versions.set(root, found);
        }
        return found;
    };

    let conn: string | null = null;
    let applied = 0;
    // Superseded connections; waiters on them resolve at once since their pushes will never arrive.
    const gone = new Set<string>();
    const reached = (at: NonNullable<At>) => (at.conn === conn && at.seq <= applied) || gone.has(at.conn);
    let waiting: { at: NonNullable<At>; done: () => void }[] = [];
    const settle = () => {
        waiting = waiting.filter((waiter) => {
            if (!reached(waiter.at)) return true;
            waiter.done();
            return false;
        });
    };
    // An unseen connection id is taken as the newest: an action answer can name it before its first push.
    const begin = (next: string) => {
        if (next === conn || gone.has(next)) return;
        if (conn !== null) gone.add(conn);
        conn = next;
        applied = 0;
        settle();
    };
    const shown = (at: At): Promise<void> => {
        if (at === null) return Promise.resolve();
        begin(at.conn);
        return reached(at) ? Promise.resolve() : new Promise((done) => waiting.push({ at, done }));
    };

    // Collects entity keys referenced by `change`; each must exist once the push's own entities are created.
    const named = (change: unknown, into: Set<string>) => {
        if (Array.isArray(change)) for (const item of change) named(item, into);
        if (!isRecord(change)) return;
        const key = change[REF];
        if (typeof key === 'string') into.add(key);
        else if ('l' in change && Array.isArray(change['l']))
            for (const edit of change['l']) if (Array.isArray(edit)) for (const id of edit) into.add(id as string);
        for (const [name, value] of Object.entries(change)) if (name !== 'l') named(value, into);
    };

    const resolve = (value: unknown): unknown => {
        if (Array.isArray(value)) return value.map(resolve);
        if (!isRecord(value)) return value;
        const key = value[REF];
        if (typeof key === 'string') return raws.get(key);
        return Object.fromEntries(Object.entries(value).map(([name, field]) => [name, resolve(field)]));
    };

    const applyRecord = (target: Record<string, unknown>, fields: Record<string, FieldChange>) => {
        for (const [name, change] of Object.entries(fields)) applyField(target, name, change);
    };

    const applyField = (target: Record<string, unknown>, name: string, change: FieldChange) => {
        if ('d' in change) {
            delete target[name];
        } else if ('s' in change) {
            const value = resolve(change.s);
            target[name] = change.a === 1 ? value : kept(target[name], value);
        } else if ('r' in change) {
            if (!isRecord(target[name]) || isEntity(target[name])) target[name] = {};
            applyRecord(target[name] as Record<string, unknown>, change.r);
        } else if ('l' in change) {
            const before = Array.isArray(target[name]) ? (target[name] as Entity[]) : [];
            const keys = edited(
                before.map((item) => item[KEY]!),
                change.l,
            );
            target[name] = keys.map((key) => raws.get(key));
        } else {
            target[name] = merged(target[name], resolve(change.m));
        }
    };

    // Root keys whose `nameStyles` are registered with `nameStyleSheet`.
    const nameScopes = new Set<string>();

    let syncing: Promise<void> | null = null;
    let syncAgain = false;
    const resync = () => {
        if (syncing) {
            syncAgain = true;
            return;
        }
        syncing = sync().finally(() => {
            syncing = null;
            if (syncAgain) {
                syncAgain = false;
                resync();
            }
        });
    };

    // False if a base hash doesn't match or the push references an entity the window lacks; the caller then resyncs
    // instead of applying.
    const fits = (push: ViewPush): boolean => {
        const made = new Set(push.entities.map((change) => change.k));
        const names = new Set<string>();
        for (const change of push.entities) {
            if ('v' in change) named(change.v, names);
            else if (change.b !== undefined && (hashes.get(change.k) ?? null) !== change.b) return false;
            else named(change.f, names);
        }
        return [...names].every((key) => made.has(key) || raws.has(key));
    };

    const receive = (push: ViewPush) => {
        begin(push.conn);
        if (push.conn !== conn || push.seq <= applied) return;
        applied = push.seq;
        if (!fits(push)) {
            resync();
            settle();
            return;
        }
        const drawn: string[] = [];
        flush(() => {
            setStore((draft) => {
                for (const change of push.entities) {
                    if (raws.has(change.k)) continue;
                    const raw: Entity = {};
                    Object.defineProperty(raw, KEY, { value: change.k });
                    raws.set(change.k, raw);
                    draft[change.k] = raw;
                }
                for (const change of push.entities) {
                    const target = draft[change.k] as Record<string, unknown>;
                    hashes.set(change.k, change.h);
                    if ('v' in change) {
                        for (const name of Object.keys(target)) if (!(name in change.v)) delete target[name];
                        for (const [name, value] of Object.entries(change.v)) target[name] = resolve(value);
                        if (change.k in push.read) drawn.push(change.k);
                        continue;
                    }
                    applyRecord(target, change.f);
                    const value = change.f['value'];
                    if (
                        value &&
                        change.k in push.read &&
                        ('s' in value || 'm' in value || ('r' in value && 'nameStyles' in value.r))
                    )
                        drawn.push(change.k);
                }
                for (const key of push.drop) {
                    delete draft[key];
                    raws.delete(key);
                    hashes.delete(key);
                }
            });
            for (const [root, version] of Object.entries(push.read)) versionOf(root)[1](version);
            for (const key of push.drop) versions.get(key)?.[1](0);
        });
        if (nameStyleSheet) {
            for (const root of drawn) {
                const carried = (store[root] as { value?: unknown } | undefined)?.value;
                const nameStyles = isRecord(carried) ? carried['nameStyles'] : undefined;
                if (isNameStyles(nameStyles)) {
                    nameScopes.add(root);
                    nameStyleSheet.set(root, nameStyles);
                }
            }
            for (const key of push.drop) if (nameScopes.delete(key)) nameStyleSheet.drop(key);
        }
        settle();
    };

    const post = async (session: string, type: string, payload: unknown, file?: File): Promise<ActionAnswer> => {
        try {
            let body: BodyInit;
            const head: Record<string, string> = { ...headers(), [SESSION_HEADER]: session };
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
            const answer = (await response.json().catch(() => null)) as {
                ok?: unknown;
                error?: unknown;
                outcome?: unknown;
                at?: At;
            } | null;
            const at = answer?.at ?? null;
            await shown(at);
            const outcome = answer?.outcome === undefined ? {} : { outcome: answer.outcome };
            if (answer?.ok === true) return { ok: true, ...outcome, at };
            return {
                ok: false,
                error: typeof answer?.error === 'string' ? answer.error : `Server error (${response.status}).`,
                ...outcome,
                at,
            };
        } catch {
            return { ok: false, error: "The server can't be reached.", at: null };
        }
    };

    type Shown = {
        session: () => string;
        keys: Set<string>;
        chat: (() => ChatOwner | null) | null;
        moved: () => void;
    };
    const clients: Shown[] = [];
    const shownBy = new WeakMap<Client, Shown>();

    const sync = async () => {
        const sessions: Record<string, { views: string[]; chat?: ChatOwner | null }> = {};
        for (const each of clients) {
            const session = each.session();
            const into = (sessions[session] ??= { views: [] });
            into.views = [...new Set([...into.views, ...each.keys])];
            if (each.chat) into.chat = each.chat();
        }
        const held: Record<string, string> = {};
        for (const [key, hash] of hashes) if (hash !== null) held[key] = hash;
        await post(home(), 'window.sync', { held, sessions });
    };

    const makeClient = (session: () => string, chat: (() => ChatOwner | null) | null): Client => {
        const [moves, setMoves] = createSignal(0);
        const mine: Shown = { session, keys: new Set(), chat, moved: () => setMoves((count) => count + 1) };
        // `session()` is not reactive; reading `moves()` here reruns view accessors after `moved()`.
        const rootOf = (key: string) => {
            moves();
            return rootKey(session(), key);
        };
        clients.push(mine);
        const open = async (key: string) => {
            await post(session(), 'view.open', { key });
        };
        const send = async (type: string, payload: unknown, file?: File | Upload): Promise<ActionResult> => {
            // An Upload is a File: only the kit's chooseFiles makes one.
            const answer = await post(session(), type, payload, file as File | undefined);
            const outcome = answer.outcome === undefined ? {} : { outcome: answer.outcome };
            return answer.ok ? { ok: true, ...outcome } : { ok: false, error: answer.error, ...outcome };
        };

        // `taken`: JSON of the value the server last accepted. `flight`: in-flight request, settled after its answer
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

        const client: Client = {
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
                if (!mine.keys.has(key)) {
                    mine.keys.add(key);
                    void open(key);
                }
                return () => (store[rootOf(key)] as { value?: T } | undefined)?.value;
            },
            async sessionMoved(shownChat) {
                mine.moved();
                if (shownChat !== undefined)
                    await post(session(), shownChat ? 'chat.open' : 'chat.close', shownChat ?? {});
                await Promise.all([...mine.keys].map(open));
            },
            reread: open,
            version: (key) => versionOf(rootOf(key))[0](),
        };
        shownBy.set(client, mine);
        return client;
    };

    const homeClient = makeClient(home, null);
    const others = new Map<string, Client>();
    return {
        home: homeClient,
        client(session) {
            if (session === home()) return homeClient;
            let found = others.get(session);
            if (!found) {
                found = makeClient(() => session, null);
                others.set(session, found);
            }
            return found;
        },
        release(session) {
            const found = others.get(session);
            if (!found) return;
            others.delete(session);
            clients.splice(clients.indexOf(shownBy.get(found)!), 1);
        },
        follow: (session, chat) => makeClient(session, chat),
        receive,
        async reconnected() {
            for (const each of clients) each.moved();
            resync();
            while (syncing) await syncing;
        },
    };
}
