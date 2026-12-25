import { REF } from '@st/protocol';
import type { EntityChange } from '@st/protocol';

type Fields = Record<string, unknown>;

export class Kept {
    readonly key: string;
    readonly hash: string;
    readonly whole: boolean;
    readonly read: () => Fields;
    constructor(key: string, hash: string, whole: boolean, read: () => Fields) {
        this.key = key;
        this.hash = hash;
        this.whole = whole;
        this.read = read;
    }
}

// An entity a page keeps after the last view showing it closes, and a device keeps across reloads. It is sent whole, and
// `read` runs only when the window lacks it at `hash`, which must change whenever what `read` gives does. As with
// `entity()`, a key means the same in every view.
export const kept = (key: string, hash: string, read: () => Fields): Kept => new Kept(key, hash, false, read);

// Kept, and it refers to other kept entities, each of which is in no other such one. `hash` must also change whenever one
// of theirs does, so a device tells of all of them by this one hash; if one changed meanwhile, it gets all of them again.
export const keptWhole = (key: string, hash: string, read: () => Fields): Kept => new Kept(key, hash, true, read);

function referring(value: unknown, inside: Kept[]): unknown {
    if (value instanceof Kept) {
        inside.push(value);
        return { [REF]: value.key };
    }
    if (Array.isArray(value)) return value.map((item: unknown) => referring(item, inside));
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(Object.entries(value).map(([name, field]) => [name, referring(field, inside)]));
}

const insideOf = (one: Kept): Kept[] => {
    const inside: Kept[] = [];
    if (one.whole) referring(one.read(), inside);
    return inside;
};

// `record`: a whole one's, as JSON; unknown if the page told of it. `within`: the whole one it is in. `outdated`: one in it
// has changed since.
type Entry = { hash: string; record?: string; within?: string | undefined; outdated?: boolean };

// More than this many are swept (`KeptByWindow.sweep`).
const MANY = 20_000;

// What a window has of kept entities, as `Window.held` for the others.
export class KeptByWindow {
    readonly #entries = new Map<string, Entry>();
    #sweepAbove: number;

    constructor(sweepAbove = MANY) {
        this.#sweepAbove = sweepAbove;
    }

    // The page has these; what the server knows of already is newer.
    reported(hashes: Record<string, string>) {
        for (const [key, hash] of Object.entries(hashes)) if (!this.#entries.has(key)) this.#entries.set(key, { hash });
    }

    // Adds to `changes` what the page lacks of `one` and what is in it.
    take(one: Kept, changes: EntityChange[], within?: string) {
        const { key, hash, whole } = one;
        const before = this.#entries.get(key);
        const same = before?.hash === hash && before.outdated !== true;
        if (!whole) {
            this.#entries.set(key, { hash, within: within ?? before?.within });
            if (same) return;
            const around = before?.within === undefined ? undefined : this.#entries.get(before.within);
            if (around) around.outdated = true;
            changes.push({ k: key, h: hash, v: one.read(), w: 0 });
            return;
        }
        if (same && before.record !== undefined) return;
        const inside: Kept[] = [];
        const fields = referring(one.read(), inside) as Fields;
        const record = JSON.stringify(fields);
        for (const each of inside) {
            if (same && !this.#entries.has(each.key)) this.#entries.set(each.key, { hash: each.hash, within: key });
            else this.take(each, changes, key);
        }
        this.#entries.set(key, { hash, record });
        if (same) return;
        if (before?.record === record) changes.push({ k: key, h: hash, b: before.hash, f: {}, w: 1 });
        else changes.push({ k: key, h: hash, v: fields, w: 1 });
    }

    // If there are many, forgets those not in `shown` and returns their keys.
    sweep(shown: () => Iterable<Kept>): string[] {
        if (this.#entries.size <= this.#sweepAbove) return [];
        const used = new Set<string>();
        for (const one of shown()) {
            used.add(one.key);
            for (const each of insideOf(one)) used.add(each.key);
        }
        const gone = [...this.#entries.keys()].filter((key) => !used.has(key));
        for (const key of gone) this.#entries.delete(key);
        this.#sweepAbove = Math.max(this.#sweepAbove, 2 * this.#entries.size);
        return gone;
    }
}
