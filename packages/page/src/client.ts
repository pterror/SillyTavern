import { createSignal, createStore, flush, reconcile } from 'solid-js';
import type { Accessor, Signal } from 'solid-js';
import { REF, SESSION_HEADER, rootKey } from '@st/protocol';
import type { ActionAnswer, ChatOwner, FieldChange, ViewPush } from '@st/protocol';
import { isNameStyles } from './name-styles.ts';
import type { NameStyleSheet } from './name-styles.ts';

export type ActionResult = { ok: true; outcome?: unknown } | { ok: false; error: string; outcome?: unknown };

// What one session shows, and the actions it sends.
export type Client = {
    // Resolves once the window shows what the action did.
    send(type: string, payload: unknown, file?: File): Promise<ActionResult>;
    // Sends `value` (JSON) as `type`'s payload with at most one request in flight per `key`. A value written meanwhile
    // waits; when the request answers, only the newest is sent, and only if it differs from the one just sent.
    write(type: string, key: string, value: unknown): void;
    // Resolves once each key's newest value is answered, first sending any the server didn't take; true when it took
    // every one.
    flush(): Promise<boolean>;
    view<T>(key: string): Accessor<T | undefined>;
    // The session the client acts for is another now: its views are opened there, after telling the server the chat
    // the old page shows in it (left out, the server's stands).
    sessionMoved: (chat?: ChatOwner | null) => Promise<void>;
    reread: (key: string) => Promise<void>;
    // When the view was last read, 0 until it is.
    version: (key: string) => number;
};

// A browser tab of the app: one stream carries what every session it shows needs, into one store of entities that
// all its sessions' views reference.
export type PageWindow = {
    home: Client;
    // The client of `session`, made on first use.
    client(session: string): Client;
    // The window no longer shows `session` (its tab is closed): its client is forgotten, and no longer synced.
    release(session: string): void;
    // A client acting for whichever session `session` names at the time. `chat`: the chat the old page shows in it,
    // told to the server on reconnect.
    follow(session: () => string, chat: () => ChatOwner | null): Client;
    receive(push: ViewPush): void;
    // The stream is connected anew: tells the server what the window holds and shows, and resolves once it has sent
    // what is missing.
    reconnected(): Promise<void>;
};

export type WindowOptions = {
    headers: () => Record<string, string>;
    // The session that identifies the window to the server; the window can move to another one.
    home: () => string;
    nameStyleSheet?: NameStyleSheet | undefined;
};

const ENDPOINT = '/api/ui/action';

// Each entity object carries its key, so a list read back from the store names its ids.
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

// A value sent whole that holds no entity, as a new value whose records reuse those of `before` at the same id (or, for
// records without one, the same place), reconciled: what draws a record keeps it, and what reads the value is told it
// changed.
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
    // The connections before `conn`: what was to come on one of them never will.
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
    // A connection the window hasn't been pushed anything on yet is the newest: an answer can name it first.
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

    // The entities a change names, which the window must hold once the push's own are made.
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

    // The views whose names the sheet draws, each under its root key.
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

    // A push applies to what the window holds as the server last sent it; when it doesn't (a base the window doesn't
    // have, an entity it doesn't hold), the window tells the server what it does hold instead.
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
        // `session` is not reactive: what reads a view by it reads this too, so it reads again once the session moves.
        const rootOf = (key: string) => {
            moves();
            return rootKey(session(), key);
        };
        clients.push(mine);
        const open = async (key: string) => {
            await post(session(), 'view.open', { key });
        };
        const send = async (type: string, payload: unknown, file?: File): Promise<ActionResult> => {
            const answer = await post(session(), type, payload, file);
            const outcome = answer.outcome === undefined ? {} : { outcome: answer.outcome };
            return answer.ok ? { ok: true, ...outcome } : { ok: false, error: answer.error, ...outcome };
        };

        // `taken`: the JSON of the value the server last took; `flight`: the request in flight, settled after its
        // answer is handled.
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
