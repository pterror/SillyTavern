import { REF } from '@st/protocol';

// A kept entity as a device has it. `fields`: as the server sends them, entities in them as refs. `inside`: for a whole
// one, the hashes of the kept entities it names, as of `hash`.
export type KeptEntity = {
    key: string;
    hash: string;
    fields: Record<string, unknown>;
    inside: Record<string, string> | null;
};

// What a device keeps across reloads, by group: the entities seen in it, and the last whole value of each view.
export type DeviceStorage = {
    read(group: string): Promise<{ entities: KeptEntity[]; views: Record<string, unknown> } | null>;
    // Writes are done in the order of the calls. One that fails is lost, which only costs getting that again.
    write(group: string, entities: KeptEntity[], views: Record<string, unknown>): void;
    // Empties it unless `mark` is the one it was last given. Resolves to whether it did.
    keepSince(mark: string): Promise<boolean>;
};

type Group = { group: string; size: number; used: number };

const ENTITIES = 'entities';
const VIEWS = 'views';
const GROUPS = 'groups';
// The mark `keepSince` was last given, under `MARK`.
const MARKS = 'marks';
const MARK = 'since';
// Raise it when a kept view's value or entities change form: that empties the database.
const VERSION = 2;
// UTF-16 code units of JSON, of all groups; those used longest ago go first.
const MOST = 64_000_000;
// Of a group, what no view's last value names may be this much larger than the rest.
const MOST_UNNAMED = 1_000_000;

const sizeOf = (value: unknown): number => JSON.stringify(value).length;

const inGroup = (group: string) => IDBKeyRange.bound([group], [group, []]);

const result = <T>(request: IDBRequest<T>): Promise<T> =>
    new Promise((resolve, reject) => {
        request.onsuccess = () => {
            resolve(request.result);
        };
        request.onerror = () => {
            reject(request.error ?? new Error('IndexedDB failed'));
        };
    });

const finished = (transaction: IDBTransaction): Promise<void> =>
    new Promise((resolve, reject) => {
        transaction.oncomplete = () => {
            resolve();
        };
        transaction.onabort = () => {
            reject(transaction.error ?? new Error('IndexedDB failed'));
        };
    });

function openDatabase(name: string): Promise<IDBDatabase> {
    const request = indexedDB.open(name, VERSION);
    request.onupgradeneeded = () => {
        const db = request.result;
        for (const store of [...db.objectStoreNames]) db.deleteObjectStore(store);
        db.createObjectStore(ENTITIES);
        db.createObjectStore(VIEWS);
        db.createObjectStore(GROUPS, { keyPath: 'group' });
        db.createObjectStore(MARKS);
    };
    const blocked = new Promise<never>((_, reject) => {
        request.onblocked = () => {
            reject(new Error('another window has an older version open'));
        };
    });
    const opened = result(request).then((db) => {
        // Another window has a newer version of the page.
        db.onversionchange = () => {
            db.close();
        };
        return db;
    });
    return Promise.race([opened, blocked]);
}

function namesIn(value: unknown, into: Set<string>) {
    if (typeof value !== 'object' || value === null) return;
    const key = (value as Record<string, unknown>)[REF];
    if (typeof key === 'string') into.add(key);
    else for (const field of Object.values(value)) namesIn(field, into);
}

// The device's storage for `account`, whose groups no other account on the device sees.
export function openDeviceStorage(account: string, most = MOST): DeviceStorage {
    let opening: Promise<IDBDatabase> | null = null;
    const database = () => (opening ??= openDatabase(`st-kept:${account}`));
    let writes = Promise.resolve();

    const change = async (group: string, run: (transaction: IDBTransaction, was: Group) => number) => {
        const transaction = (await database()).transaction([ENTITIES, VIEWS, GROUPS], 'readwrite');
        const done = finished(transaction);
        done.catch(() => {});
        const groups = transaction.objectStore(GROUPS);
        const all = await result(groups.getAll() as IDBRequest<Group[]>);
        const was = all.find((each) => each.group === group) ?? { group, size: 0, used: 0 };
        const now = { group, size: run(transaction, was), used: Date.now() };
        groups.put(now);
        const others = all.filter((each) => each.group !== group).sort((a, b) => a.used - b.used);
        let total = others.reduce((sum, each) => sum + each.size, now.size);
        for (const oldest of others) {
            if (total <= most) break;
            total -= oldest.size;
            groups.delete(oldest.group);
            for (const store of [ENTITIES, VIEWS]) transaction.objectStore(store).delete(inGroup(oldest.group));
        }
        await done;
    };
    const later = (group: string, run: (transaction: IDBTransaction, was: Group) => number) => {
        writes = writes
            .then(() => change(group, run))
            .catch((error: unknown) => {
                console.warn('[device] could not keep what was shown:', error);
            });
    };

    // A group's size, which writes only estimate, and what is no longer in use in it.
    const tidy = (group: string, entities: KeptEntity[], views: unknown[]) => {
        const named = new Set<string>();
        namesIn(views, named);
        for (const { key, inside } of entities)
            if (inside !== null && named.has(key)) for (const each of Object.keys(inside)) named.add(each);
        let inUse = sizeOf(views);
        let unnamed = 0;
        for (const { key, fields } of entities) {
            if (named.has(key)) inUse += sizeOf(fields);
            else unnamed += sizeOf(fields);
        }
        const isTooMuch = unnamed > inUse + MOST_UNNAMED;
        later(group, (transaction) => {
            if (!isTooMuch) return inUse + unnamed;
            const store = transaction.objectStore(ENTITIES);
            for (const { key } of entities) if (!named.has(key)) store.delete([group, key]);
            return inUse;
        });
    };

    return {
        async read(group) {
            try {
                await writes;
                const transaction = (await database()).transaction([ENTITIES, VIEWS]);
                const [entities, names, values] = await Promise.all([
                    result(transaction.objectStore(ENTITIES).getAll(inGroup(group)) as IDBRequest<KeptEntity[]>),
                    result(transaction.objectStore(VIEWS).getAllKeys(inGroup(group))) as Promise<[string, string][]>,
                    result(transaction.objectStore(VIEWS).getAll(inGroup(group)) as IDBRequest<unknown[]>),
                ]);
                if (entities.length === 0 && names.length === 0) return null;
                tidy(group, entities, values);
                return { entities, views: Object.fromEntries(names.map(([, view], i) => [view, values[i]])) };
            } catch (error) {
                console.warn('[device] could not read what was kept:', error);
                return null;
            }
        },
        write(group, entities, views) {
            later(group, (transaction, was) => {
                const store = transaction.objectStore(ENTITIES);
                for (const entity of entities) store.put(entity, [group, entity.key]);
                for (const [view, value] of Object.entries(views))
                    transaction.objectStore(VIEWS).put(value, [group, view]);
                return was.size + entities.reduce((sum, { fields }) => sum + sizeOf(fields), 0);
            });
        },
        async keepSince(mark) {
            const run = writes.then(async () => {
                const transaction = (await database()).transaction([ENTITIES, VIEWS, GROUPS, MARKS], 'readwrite');
                const done = finished(transaction);
                done.catch(() => {});
                const marks = transaction.objectStore(MARKS);
                const isSame = (await result(marks.get(MARK))) === mark;
                if (!isSame) {
                    for (const store of [ENTITIES, VIEWS, GROUPS]) transaction.objectStore(store).clear();
                    marks.put(mark, MARK);
                }
                await done;
                return !isSame;
            });
            writes = run.then(
                () => {},
                (error: unknown) => {
                    console.warn('[device] could not empty what was kept:', error);
                },
            );
            return run.catch(() => false);
        },
    };
}
