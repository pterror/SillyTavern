import { createSignal, createStore, flush, onCleanup, reconcile, untrack } from 'solid-js';
import type { Accessor, Signal } from 'solid-js';
import { REF, rootKey } from '@st/protocol';
import type { ActionAnswer, FieldChange, ViewPush } from '@st/protocol';
import type { Upload } from '@st/protocol/upload';
import { isNameStyles } from './name-styles.ts';
import type { NameStyleSheet } from './name-styles.ts';
import type { ActionId, ActionResult, KeptView } from './app-api.ts';
import type { PageConnection } from './connection.ts';
import type { DeviceStorage, KeptEntity } from './device-storage.ts';

export type { ActionResult };

// Views and actions of one session.
export type Client = {
    // Resolves once the window has applied the push carrying the action's result.
    send(type: string, payload: unknown, file?: File | Upload, as?: ActionId): Promise<ActionResult>;
    // Sends `value` (JSON) as the payload of `type`, at most one request in flight per `key`. Values written while a
    // request is in flight are coalesced: on its answer only the newest is sent, and only if it differs from the last.
    write(type: string, key: string, value: unknown): void;
    // Resolves once every key's newest value is answered, resending any the server rejected. True if all were taken.
    flush(): Promise<boolean>;
    view<T>(key: string): Accessor<T | undefined>;
    keptView: <T>(key: string, group: string, stateOf: (value: T) => 'other' | 'part' | 'whole') => KeptView<T>;
    // Call after `session()` changes: reopens every view in the new session.
    sessionMoved: () => Promise<void>;
    reread: (key: string) => Promise<void>;
    // Read version of the view; 0 until first read.
    version: (key: string) => number;
};

// One browser tab. One connection feeds one entity store shared by the views of every session in the tab.
export type PageWindow = {
    home: Client;
    // Created on first use.
    client(session: string): Client;
    // Forgets the client of `session` (e.g. its tab closed); it is left out of later `window.sync` calls.
    release(session: string): void;
    // Client whose session is re-read from `session()` on every request.
    follow(session: () => string): Client;
    receive(push: ViewPush): void;
    // Brings what the device kept of `group` and tells the server of it, so that it sends only the rest. Await it before
    // an action that shows the group in a tab whose view of it is open already; `keptView` does it for a new one.
    recall(group: string): Promise<void>;
    // The device drops what it kept under another `mark`; what is shown now is kept again.
    keepSince(mark: string): Promise<void>;
    // Call when connected to a server that knows nothing about the window. Sends `window.sync` (held hashes and open
    // views) before it returns, and resolves once the server has pushed what is missing.
    reconnected(): Promise<void>;
};

export type WindowOptions = {
    act: PageConnection['act'];
    // Session identifying the window to the server; may change over time.
    home: () => string;
    nameStyleSheet?: NameStyleSheet | undefined;
    // Without it, nothing is kept across reloads.
    device?: DeviceStorage | undefined;
};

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
function reused(before: unknown, value: unknown): unknown {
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

// `value` as the server sends it.
function wireOf(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(refOf);
    if (!isRecord(value)) return value;
    return Object.fromEntries(Object.entries(value).map(([name, field]) => [name, refOf(field)]));
}
const refOf = (value: unknown): unknown => (isEntity(value) ? { [REF]: (value as Entity)[KEY] } : wireOf(value));

export function createWindow({ act, home, nameStyleSheet, device }: WindowOptions): PageWindow {
    const [store, setStore] = createStore<Record<string, Entity>>({});
    const raws = new Map<string, Entity>();
    const hashes = new Map<string, string | null>();
    // The kept ones among them (`EntityChange.w`): for a whole one, the hashes of those it names as it was got.
    const kept = new Map<string, Record<string, string> | null>();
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
    // Superseded connections, whose pushes never arrive. What they would have shown is there after the `window.sync` of
    // the newer one, so waiters on them resolve once none is running.
    const gone = new Set<string>();
    let syncs = 0;
    const reached = (at: NonNullable<At>) =>
        (at.conn === conn && at.seq <= applied) || (syncs === 0 && gone.has(at.conn));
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
            target[name] = change.a === 1 ? value : reused(target[name], value);
        } else if ('x' in change) {
            target[name] = `${target[name] as string}${change.x}`;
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

    const newEntity = (key: string): Entity => {
        const raw: Entity = {};
        Object.defineProperty(raw, KEY, { value: key });
        raws.set(key, raw);
        return raw;
    };

    const insideOf = (fields: unknown): Record<string, string> => {
        const names = new Set<string>();
        named(fields, names);
        return Object.fromEntries([...names].flatMap((key) => (kept.has(key) ? [[key, hashes.get(key)!]] : [])));
    };

    // The hashes that tell the server of the kept entities `keys`: a whole one's tells of those in it too, unless one
    // changed since.
    const told = (keys: Iterable<string>): Record<string, string> => {
        const hashOf: Record<string, string> = {};
        const covered = new Set<string>();
        const single: string[] = [];
        for (const key of keys) {
            const inside = kept.get(key);
            if (inside == null) {
                single.push(key);
                continue;
            }
            const names = Object.entries(inside);
            if (!names.every(([each, hash]) => hashes.get(each) === hash)) continue;
            hashOf[key] = hashes.get(key)!;
            for (const [each] of names) covered.add(each);
        }
        for (const key of single) if (!covered.has(key)) hashOf[key] = hashes.get(key)!;
        return hashOf;
    };

    // Views whose group the device keeps.
    type Watch = {
        root: () => string;
        view: string;
        group: string;
        stateOf: (value: unknown) => 'other' | 'part' | 'whole';
    };
    const watches = new Set<Watch>();
    const recalled = new Map<string, Promise<void>>();
    // Hashes of what the device has, by group.
    const stored = new Map<string, Map<string, string>>();
    const storedIn = (group: string) => {
        const known = stored.get(group) ?? new Map<string, string>();
        stored.set(group, known);
        return known;
    };
    const copyKey = (group: string, view: string) => `kept ${group} ${view}`;
    const setCopy = (draft: Record<string, Entity>, group: string, view: string, value: unknown) => {
        const resolved = resolve(value);
        draft[copyKey(group, view)] = { value: resolved };
        const nameStyles = isRecord(resolved) ? resolved['nameStyles'] : undefined;
        if (isNameStyles(nameStyles)) nameStyleSheet?.set(copyKey(group, view), nameStyles);
    };

    const keep = ({ root, view, group, stateOf }: Watch) => {
        if (!device) return;
        untrack(() => {
            const value = (store[root()] as { value?: unknown } | undefined)?.value;
            const state = value == null ? 'other' : stateOf(value);
            if (state === 'other') return;
            // A look removed since the copy was kept isn't in the view, so the copy's would stay.
            const nameStyles = isRecord(value) ? value['nameStyles'] : undefined;
            if (state === 'whole' && store[copyKey(group, view)] !== undefined && isNameStyles(nameStyles))
                nameStyleSheet?.set(copyKey(group, view), nameStyles);
            const wire = wireOf(value);
            const names = new Set<string>();
            named(wire, names);
            for (const key of [...names]) for (const each of Object.keys(kept.get(key) ?? {})) names.add(each);
            const known = storedIn(group);
            const entities: KeptEntity[] = [];
            for (const key of names) {
                const inside = kept.get(key);
                const hash = hashes.get(key);
                if (inside === undefined || hash == null || known.get(key) === hash) continue;
                known.set(key, hash);
                entities.push({ key, hash, fields: wireOf(store[key]) as Record<string, unknown>, inside });
            }
            if (state === 'whole') flush(() => setStore((draft) => setCopy(draft, group, view, wire)));
            if (entities.length > 0 || state === 'whole')
                device.write(group, entities, state === 'whole' ? { [view]: wire } : {});
        });
    };

    const bring = async (from: DeviceStorage, group: string) => {
        const found = await from.read(group);
        if (found === null) return;
        const known = storedIn(group);
        const offered = new Map(found.entities.map((entity) => [entity.key, entity]));
        const hashOf = (key: string) => hashes.get(key) ?? offered.get(key)?.hash;
        const missing = found.entities.filter(
            ({ key, inside }) =>
                !raws.has(key) && Object.entries(inside ?? {}).every(([each, hash]) => hashOf(each) === hash),
        );
        flush(() =>
            setStore((draft) => {
                for (const { key } of missing) draft[key] = newEntity(key);
                for (const { key, hash, fields, inside } of missing) {
                    hashes.set(key, hash);
                    kept.set(key, inside);
                    const target = draft[key] as Record<string, unknown>;
                    for (const [name, value] of Object.entries(fields)) target[name] = resolve(value);
                }
                for (const [view, value] of Object.entries(found.views)) {
                    const names = new Set<string>();
                    named(value, names);
                    if ([...names].every((key) => raws.has(key)) && draft[copyKey(group, view)] === undefined)
                        setCopy(draft, group, view, value);
                }
            }),
        );
        for (const { key, hash } of found.entities) if (!known.has(key)) known.set(key, hash);
        if (missing.length > 0) void post(home(), 'window.keeps', { kept: told(missing.map(({ key }) => key)) });
    };
    const recall = (group: string): Promise<void> => {
        if (!device) return Promise.resolve();
        const running = recalled.get(group) ?? bring(device, group);
        recalled.set(group, running);
        return running;
    };

    const keepSince = async (mark: string) => {
        if (!device || !(await device.keepSince(mark))) return;
        stored.clear();
        for (const watch of watches) keep(watch);
    };

    // False if a base hash doesn't match or the push references an entity the window lacks; the caller then resyncs
    // instead of applying.
    const fits = (push: ViewPush): boolean => {
        const made = new Map<string, string | null>();
        const names = new Set<string>();
        for (const change of push.entities) {
            if ('v' in change) named(change.v, names);
            else if (
                change.b !== undefined &&
                ((made.has(change.k) ? made : hashes).get(change.k) ?? null) !== change.b
            )
                return false;
            else named(change.f, names);
            made.set(change.k, change.h);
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
                for (const change of push.entities) if (!raws.has(change.k)) draft[change.k] = newEntity(change.k);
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
                for (const { k, w } of push.entities)
                    if (w !== undefined) kept.set(k, w === 1 ? insideOf(wireOf(draft[k])) : null);
                for (const key of push.drop) {
                    delete draft[key];
                    raws.delete(key);
                    hashes.delete(key);
                    if (kept.delete(key)) recalled.clear();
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
        for (const watch of watches) if (watch.root() in push.read) keep(watch);
        settle();
    };

    const post = async (
        session: string,
        type: string,
        payload: unknown,
        file?: File,
        as?: ActionId,
    ): Promise<ActionAnswer> => {
        const answer = await act(session, type, payload, file, as);
        await shown(answer.at);
        return answer;
    };

    type Shown = {
        session: () => string;
        keys: Set<string>;
        moved: () => void;
    };
    const clients: Shown[] = [];
    const shownBy = new WeakMap<Client, Shown>();

    const sync = async () => {
        const sessions: Record<string, { views: string[] }> = {};
        for (const each of clients) {
            const session = each.session();
            const into = (sessions[session] ??= { views: [] });
            into.views = [...new Set([...into.views, ...each.keys])];
        }
        const held: Record<string, string> = {};
        for (const [key, hash] of hashes) if (hash !== null && !kept.has(key)) held[key] = hash;
        syncs++;
        try {
            await post(home(), 'window.sync', { held, kept: told(kept.keys()), sessions });
        } finally {
            syncs--;
            settle();
        }
    };

    const makeClient = (session: () => string): Client => {
        const [moves, setMoves] = createSignal(0);
        const mine: Shown = { session, keys: new Set(), moved: () => setMoves((count) => count + 1) };
        // `session()` is not reactive; reading `moves()` here reruns view accessors after `moved()`.
        const rootOf = (key: string) => {
            moves();
            return rootKey(session(), key);
        };
        clients.push(mine);
        const open = async (key: string) => {
            await post(session(), 'view.open', { key });
        };
        const send: Client['send'] = async (type, payload, file, as) => {
            // An Upload is a File: only the kit's chooseFiles makes one.
            const answer = await post(session(), type, payload, file as File | undefined, as);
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
            keptView<T>(key: string, group: string, stateOf: (value: T) => 'other' | 'part' | 'whole') {
                const watch: Watch = {
                    root: () => rootKey(session(), key),
                    view: key,
                    group,
                    stateOf: stateOf as Watch['stateOf'],
                };
                watches.add(watch);
                onCleanup(() => watches.delete(watch));
                void recall(group).then(() => {
                    if (!watches.has(watch)) return;
                    if (mine.keys.has(key)) keep(watch);
                    else {
                        mine.keys.add(key);
                        void open(key);
                    }
                });
                const valueOf = (root: string) => (store[root] as { value?: T } | undefined)?.value;
                return { now: () => valueOf(rootOf(key)), before: () => valueOf(copyKey(group, key)) };
            },
            async sessionMoved() {
                mine.moved();
                await Promise.all([...mine.keys].map(open));
            },
            reread: open,
            version: (key) => versionOf(rootOf(key))[0](),
        };
        shownBy.set(client, mine);
        return client;
    };

    const homeClient = makeClient(home);
    const others = new Map<string, Client>();
    return {
        home: homeClient,
        client(session) {
            if (session === home()) return homeClient;
            let found = others.get(session);
            if (!found) {
                found = makeClient(() => session);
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
        follow: makeClient,
        receive,
        recall,
        keepSince,
        async reconnected() {
            for (const each of clients) each.moved();
            await sync();
            while (syncing) await syncing;
        },
    };
}
