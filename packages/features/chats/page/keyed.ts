import { createProjection } from 'solid-js';

/** Whether two lists hold the same things in the same order. */
export const isSameList = <T>(a: readonly T[], b: readonly T[]): boolean =>
    a === b || (a.length === b.length && a.every((each, at) => each === b[at]));

/**
 * Reads what `all` has under a key. A reader hears only of changes under its own key, so that a change to one of many
 * messages wakes nothing that draws the others. `isSame`: whether two values under a key count as one.
 */
export function keyed<T>(
    all: () => ReadonlyMap<string, T>,
    isSame: (a: T | undefined, b: T | undefined) => boolean = Object.is,
): (key: string) => T | undefined {
    let known: ReadonlyMap<string, T> = new Map();
    const read = new Set<string>();
    let changes = 0;
    // Only when it changed is in the store, which would wrap the values themselves.
    const changed = createProjection<Record<string, number>>((draft) => {
        const next = all();
        for (const key of read) {
            if (isSame(known.get(key), next.get(key))) continue;
            changes++;
            draft[key] = changes;
        }
        known = next;
    }, {});
    return (key) => {
        read.add(key);
        void changed[key];
        return known.get(key);
    };
}
