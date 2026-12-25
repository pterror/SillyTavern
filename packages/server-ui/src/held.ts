import { createHash } from 'node:crypto';
import { REF } from '@st/protocol';
import type { EntityChange, FieldChange } from '@st/protocol';
import { Kept } from './kept.ts';

const entityKeys = new WeakMap<object, string>();

// Marks the record `value` as entity `key`. A window holds one copy per entity shared by every view reaching it, so
// every read of a key must produce the same fields regardless of view or session. Per-session data (expansion, scroll
// position) belongs in the view, not the entity.
export function entity<T extends object>(key: string, value: T): T {
    entityKeys.set(value, key);
    return value;
}

const keyOf = (value: unknown): string | undefined => {
    if (value instanceof Kept) return value.key;
    return typeof value === 'object' && value !== null ? entityKeys.get(value) : undefined;
};

const isRecord = (value: unknown): value is Record<string, unknown> => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value) as unknown;
    return prototype === Object.prototype || prototype === null;
};

const hash = (text: string): string => createHash('sha1').update(text).digest('base64url').slice(0, 16);

// Short stable hash of the inputs an entity's fields depend on besides its identity (a scope, a setting), for use in
// its key. Equal contexts give equal keys.
export const contextKey = (context: unknown): string => hash((JSON.stringify(context) as string | undefined) ?? '');

// Leaf: a plain value (`v`, entities replaced by refs; `refs`: whether it contains any). Rec: a record's fields.
// List: a list of entity keys.
type Leaf = { t: 'leaf'; h: string; v: unknown; refs: boolean };
type Rec = { t: 'rec'; h: string; f: Map<string, Node> };
type List = { t: 'list'; h: string; ids: string[] };
export type Node = Leaf | Rec | List;

// Server-side copy of a node: hashes and list ids only, never values. `n`: length of a string worth sending in pieces.
type HeldLeaf = { t: 'leaf'; h: string; refs: boolean; n?: number };
type HeldRec = { t: 'rec'; h: string; f: Map<string, HeldNode> };
type HeldNode = HeldLeaf | HeldRec | List;

// `node` is null when only the hash is known (reported by a reconnecting page); `hash` is also null when even that is
// unknown (after merging a part into such an entity). `refs`: entity keys its fields reference.
export type Held = { node: HeldRec | null; hash: string | null; refs: Set<string> };

// UTF-16 code units; a shorter string is sent whole.
const GROWS_FROM = 64;

const leafHash = (value: unknown): string => hash(`v${JSON.stringify(value)}`);

const recHash = (fields: Map<string, { h: string }>): string => {
    let text = 'r';
    for (const [name, field] of fields) text += `${name}\u0000${field.h}\u0001`;
    return hash(text);
};

const listOf = (ids: string[]): List => ({ t: 'list', h: hash(`l${JSON.stringify(ids)}`), ids });

// `refs` don't name the kept ones: they have no part in what a window drops as views close.
export type Built = {
    root: Rec;
    refs: Set<string>;
    entities: Map<string, { node: Rec; refs: Set<string> }>;
    kept: Map<string, Kept>;
};

// Builds `{ value }` as a node tree, collecting every entity it reaches; of kept ones, only those it names itself.
export function build(value: unknown): Built {
    const entities: Built['entities'] = new Map();
    const keeps: Built['kept'] = new Map();
    const see = (key: string, found: object, refs: Set<string>) => {
        if (found instanceof Kept) {
            keeps.set(key, found);
            return;
        }
        refs.add(key);
        if (entities.has(key)) return;
        const own = new Set<string>();
        const placeholder = { node: { t: 'rec', h: '', f: new Map() } as Rec, refs: own };
        entities.set(key, placeholder);
        if (!isRecord(found)) throw new Error(`entity ${key} is not a record`);
        placeholder.node = recordOf(found, own);
    };
    const leafOf = (value: unknown, refs: Set<string>): Leaf => {
        let named = false;
        const plain = (value: unknown): unknown => {
            const key = keyOf(value);
            if (key !== undefined) {
                named = true;
                see(key, value as object, refs);
                return { [REF]: key };
            }
            if (Array.isArray(value)) return value.map((item: unknown) => plain(item) ?? null);
            if (isRecord(value)) {
                const out: Record<string, unknown> = {};
                for (const [name, field] of Object.entries(value)) if (field !== undefined) out[name] = plain(field);
                return out;
            }
            return value;
        };
        const v = plain(value) ?? null;
        return { t: 'leaf', h: leafHash(v), v, refs: named };
    };
    const nodeOf = (value: unknown, refs: Set<string>): Node => {
        if (Array.isArray(value) && value.every((item) => keyOf(item) !== undefined)) {
            const ids = value.map((item: object) => {
                const key = keyOf(item)!;
                see(key, item, refs);
                return key;
            });
            return listOf(ids);
        }
        if (isRecord(value) && keyOf(value) === undefined) return recordOf(value, refs);
        return leafOf(value, refs);
    };
    const recordOf = (value: Record<string, unknown>, refs: Set<string>): Rec => {
        const fields = new Map<string, Node>();
        for (const [name, field] of Object.entries(value))
            if (field !== undefined) fields.set(name, nodeOf(field, refs));
        return { t: 'rec', h: recHash(fields), f: fields };
    };
    const refs = new Set<string>();
    const fields = new Map<string, Node>([['value', nodeOf(value, refs)]]);
    return { root: { t: 'rec', h: recHash(fields), f: fields }, refs, entities, kept: keeps };
}

const kept = (node: Node): HeldNode => {
    if (node.t === 'leaf') {
        const grows = typeof node.v === 'string' && node.v.length >= GROWS_FROM;
        return { t: 'leaf', h: node.h, refs: node.refs, ...(grows ? { n: (node.v as string).length } : {}) };
    }
    if (node.t === 'list') return node;
    return { t: 'rec', h: node.h, f: new Map([...node.f].map(([name, field]) => [name, kept(field)])) };
};

const plainOf = (node: Node): unknown => {
    if (node.t === 'leaf') return node.v;
    if (node.t === 'list') return node.ids.map((key) => ({ [REF]: key }));
    return Object.fromEntries([...node.f].map(([name, field]) => [name, plainOf(field)]));
};

const refsIn = (node: Node | HeldNode): boolean => {
    if (node.t === 'leaf') return node.refs;
    if (node.t === 'list') return true;
    return [...node.f.values()].some(refsIn);
};

// Whole-value replacement. Flagged `a` (set, not reconciled) when either side contains entities, since reconciling
// would write one entity's fields into another.
const whole = (next: Node, held: HeldNode | undefined): FieldChange =>
    refsIn(next) || (held !== undefined && refsIn(held)) ? { s: plainOf(next), a: 1 } : { s: plainOf(next) };

// Edits turning `from` into `to`: keeps the longest common in-order subsequence of ids, drops or inserts the rest.
// Trailing keeps are omitted.
export function listEdits(from: string[], to: string[]): (number | string[])[] {
    const at = new Map<string, number>();
    from.forEach((key, index) => {
        if (!at.has(key)) at.set(key, index);
    });
    const used = new Set<number>();
    const old = to.map((key) => {
        const index = at.get(key);
        if (index === undefined || used.has(index)) return -1;
        used.add(index);
        return index;
    });
    // Longest increasing subsequence of old indices (patience sorting), as positions in `to`.
    const tails: number[] = [];
    const before = new Array<number>(to.length).fill(-1);
    old.forEach((index, position) => {
        if (index < 0) return;
        let low = 0;
        let high = tails.length;
        while (low < high) {
            const middle = (low + high) >> 1;
            if (old[tails[middle]!]! < index) low = middle + 1;
            else high = middle;
        }
        before[position] = low > 0 ? tails[low - 1]! : -1;
        tails[low] = position;
    });
    const keep = new Set<number>();
    for (let position = tails.at(-1) ?? -1; position >= 0; position = before[position]!) keep.add(position);

    const edits: (number | string[])[] = [];
    const add = (edit: number | string[]) => {
        const last = edits.at(-1);
        if (typeof edit === 'number' && typeof last === 'number' && Math.sign(edit) === Math.sign(last))
            edits[edits.length - 1] = last + edit;
        else if (Array.isArray(edit) && Array.isArray(last)) last.push(...edit);
        else edits.push(edit);
    };
    let cursor = 0;
    to.forEach((key, position) => {
        if (!keep.has(position)) {
            add([key]);
            return;
        }
        const index = old[position]!;
        if (index > cursor) add(cursor - index);
        add(1);
        cursor = index + 1;
    });
    if (cursor < from.length) add(cursor - from.length);
    while (typeof edits.at(-1) === 'number' && (edits.at(-1) as number) > 0) edits.pop();
    return edits;
}

// What `next` adds to the string held, or null when it isn't that string with more at its end.
function addedTo(held: HeldNode | undefined, next: Node): string | null {
    if (held?.t !== 'leaf' || held.n === undefined || next.t !== 'leaf' || typeof next.v !== 'string') return null;
    if (next.v.length <= held.n || leafHash(next.v.slice(0, held.n)) !== held.h) return null;
    const added = next.v.slice(held.n);
    // Half of a surrogate pair can't be sent.
    return /^[\uDC00-\uDFFF]/.test(added) ? null : added;
}

// Returns the change from `held` to `next` and the new held node. `merge`: `next` is a `patch()` part, so record fields
// it omits are kept.
function diff(held: HeldNode | undefined, next: Node, merge: boolean): [FieldChange | null, HeldNode] {
    if (held !== undefined && held.h === next.h) return [null, held];
    const added = addedTo(held, next);
    if (added !== null) return [{ x: added }, kept(next)];
    if (next.t === 'leaf' || held === undefined || held.t !== next.t) return [whole(next, held), kept(next)];
    if (next.t === 'list') return [{ l: listEdits((held as List).ids, next.ids) }, next];
    const before = held as HeldRec;
    const changes: Record<string, FieldChange> = {};
    const fields = merge ? new Map(before.f) : new Map<string, HeldNode>();
    for (const [name, field] of next.f) {
        const [change, now] = diff(before.f.get(name), field, merge);
        if (change) changes[name] = change;
        fields.set(name, now);
    }
    if (!merge) for (const name of before.f.keys()) if (!next.f.has(name)) changes[name] = { d: 1 };
    const node: HeldRec = { t: 'rec', h: recHash(fields), f: fields };
    return [node.h === before.h ? null : { r: changes }, node];
}

// Returns the change from the held entity `key` to `next` and the new held entity.
export function diffEntity(
    key: string,
    held: Held | undefined,
    next: Rec,
    refs: Set<string>,
    merge: boolean,
): { change: EntityChange | null; held: Held } {
    const allRefs = merge && held ? new Set([...held.refs, ...refs]) : refs;
    if (held?.node) {
        const [change, node] = diff(held.node, next, merge);
        const now: Held = { node: node as HeldRec, hash: node.h, refs: allRefs };
        if (!change || !('r' in change)) return { change: null, held: now };
        return { change: { k: key, h: node.h, b: held.node.h, f: change.r }, held: now };
    }
    if (held && merge)
        return {
            change: {
                k: key,
                h: null,
                f: Object.fromEntries([...next.f].map(([name, field]) => [name, { m: plainOf(field) }])),
            },
            held: { node: null, hash: null, refs: allRefs },
        };
    const now: Held = { node: kept(next) as HeldRec, hash: next.h, refs };
    if (held?.hash === next.h) return { change: null, held: now };
    return { change: { k: key, h: next.h, v: plainOf(next) as Record<string, unknown> }, held: now };
}

// Keys of all entities reachable from `root` through `held` refs, including `root`.
export function reachOf(root: string, held: Map<string, Held>): Set<string> {
    const reach = new Set<string>([root]);
    const todo = [root];
    for (let key = todo.pop(); key !== undefined; key = todo.pop()) {
        for (const ref of held.get(key)?.refs ?? []) {
            if (reach.has(ref)) continue;
            reach.add(ref);
            todo.push(ref);
        }
    }
    return reach;
}
