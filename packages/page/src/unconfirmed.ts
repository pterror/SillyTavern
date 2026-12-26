import type { Unconfirmed } from './app-api.ts';

type Entry = { at: number; value: unknown };

const NONE: Unconfirmed = {
    take: () => [],
    place: () => ({ keep: () => {}, clear: () => {}, leave: () => {} }),
};

/** `account`: whose; null keeps nothing. */
export function openUnconfirmed(storage: Storage | null, account: string | null): Unconfirmed {
    if (storage === null || account === null) return NONE;
    const beginning = (group: string) => `st-unconfirmed:${JSON.stringify([account, group])}:`;
    // Those of pages in this window, or taken by one.
    const held = new Set<string>();
    const drop = (key: string) => {
        storage.removeItem(key);
        held.delete(key);
    };
    const entryAt = (key: string): Entry | null => {
        try {
            return JSON.parse(storage.getItem(key) ?? 'null') as Entry | null;
        } catch {
            return null;
        }
    };
    return {
        take(group, isWanted) {
            const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i)!);
            return keys
                .filter((key) => key.startsWith(beginning(group)) && !held.has(key))
                .flatMap((key) => {
                    const entry = entryAt(key);
                    return entry !== null && isWanted(entry.value) ? [{ key, entry }] : [];
                })
                .sort((a, b) => a.entry.at - b.entry.at)
                .map(({ key, entry }) => {
                    held.add(key);
                    return { value: entry.value, drop: () => drop(key) };
                });
        },
        place(group) {
            const random = crypto.getRandomValues(new Uint32Array(2)).join('-');
            const key = `${beginning(group)}${random}`;
            held.add(key);
            let isKept = false;
            return {
                keep(value) {
                    try {
                        storage.setItem(key, JSON.stringify({ at: Date.now(), value } satisfies Entry));
                        isKept = true;
                    } catch (error) {
                        console.warn('[unconfirmed] the browser could not keep a copy:', error);
                    }
                },
                clear() {
                    if (isKept) storage.removeItem(key);
                    isKept = false;
                },
                leave: () => void held.delete(key),
            };
        },
    };
}
