import { createHash } from 'node:crypto';
import { REF } from '@st/protocol';
import type { EntityChange, FieldChange } from '@st/protocol';

const entityKeys = new WeakMap<object, string>();

// Marks `value`, a record, as the entity `key`. A window holds one copy of an entity for every view that reaches it, so
// every read of one key gives the same fields, whatever view or session reads it: what differs by session (what it
// expanded, how far it scrolled) is a field of the view, not of the entity.
export function entity<T extends object>(key: string, value: T): T {
    entityKeys.set(value, key);
    return value;
}

const keyOf = (value: unknown): string | undefined =>
    typeof value === 'object' && value !== null ? entityKeys.get(value) : undefined;

const isRecord = (value: unknown): value is Record<string, unknown> => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value) as unknown;
    return prototype === Object.prototype || prototype === null;
};

const hash = (text: string): string => createHash('sha1').update(text).digest('base64url').slice(0, 16);

// A short name for what an entity's fields depend on besides the thing it is (a scope, a setting), for its key: equal
// contexts give equal names.
export const contextKey = (context: unknown): string => hash((JSON.stringify(context) as string | undefined) ?? '');

// A value as read (`v`, entities in it as refs; `refs`: whether it holds any), a record's fields, or a list of entities.
type Leaf = { t: 'leaf'; h: string; v: unknown; refs: boolean };
type Rec = { t: 'rec'; h: string; f: Map<string, Node> };
type List = { t: 'list'; h: string; ids: string[] };
export type Node = Leaf | Rec | List;

// What a window holds of a node: its hashes, a list's ids, never a value.
type HeldLeaf = { t: 'leaf'; h: string; refs: boolean };
type HeldRec = { t: 'rec'; h: string; f: Map<string, HeldNode> };
type HeldNode = HeldLeaf | HeldRec | List;

// An entity a window holds: `node` null when only its hash is known (as a reconnecting page reports it), and `hash`
// null too when not even that is (after a part merged into such an entity). `refs`: the entities its fields name.
export type Held = { node: HeldRec | null; hash: string | null; refs: Set<string> };

const recHash = (fields: Map<string, { h: string }>): string => {
    let text = 'r';
    for (const [name, field] of fields) text += `${name}\u0000${field.h}\u0001`;
    return hash(text);
};

const listOf = (ids: string[]): List => ({ t: 'list', h: hash(`l${JSON.stringify(ids)}`), ids });

export type Built = { root: Rec; refs: Set<string>; entities: Map<string, { node: Rec; refs: Set<string> }> };

// `value` as a record `{ value }` of nodes, with every entity it reaches.
export function build(value: unknown): Built {
    const entities: Built['entities'] = new Map();
    const see = (key: string, found: object) => {
        if (entities.has(key)) return;
        const refs = new Set<string>();
        const placeholder = { node: { t: 'rec', h: '', f: new Map() } as Rec, refs };
        entities.set(key, placeholder);
        if (!isRecord(found)) throw new Error(`The entity ${key} is not a record`);
        placeholder.node = recordOf(found, refs);
    };
    const plain = (value: unknown, refs: Set<string>): unknown => {
        const key = keyOf(value);
        if (key !== undefined) {
            refs.add(key);
            see(key, value as object);
            return { [REF]: key };
        }
        if (Array.isArray(value)) return value.map((item: unknown) => plain(item, refs) ?? null);
        if (isRecord(value)) {
            const out: Record<string, unknown> = {};
            for (const [name, field] of Object.entries(value)) if (field !== undefined) out[name] = plain(field, refs);
            return out;
        }
        return value;
    };
    const leafOf = (value: unknown, refs: Set<string>): Leaf => {
        const own = new Set<string>();
        const v = plain(value, own) ?? null;
        for (const key of own) refs.add(key);
        return { t: 'leaf', h: hash(`v${JSON.stringify(v)}`), v, refs: own.size > 0 };
    };
    const nodeOf = (value: unknown, refs: Set<string>): Node => {
        if (Array.isArray(value) && value.every((item) => keyOf(item) !== undefined)) {
            const ids = value.map((item: object) => {
                const key = keyOf(item)!;
                refs.add(key);
                see(key, item);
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
    return { root: { t: 'rec', h: recHash(fields), f: fields }, refs, entities };
}

const kept = (node: Node): HeldNode => {
    if (node.t === 'leaf') return { t: 'leaf', h: node.h, refs: node.refs };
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

// `next` whole, replacing `held`: set, not reconciled, when either holds entities, as reconciling would write one
// entity's fields into another.
const whole = (next: Node, held: HeldNode | undefined): FieldChange =>
    refsIn(next) || (held !== undefined && refsIn(held)) ? { s: plainOf(next), a: 1 } : { s: plainOf(next) };

// The edits that turn `from` into `to`: the longest run of ids both keep in order is kept, the rest dropped or
// inserted. What follows the last edit is kept.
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
    // Longest increasing run of old indices (patience sorting), as the positions in `to` it keeps.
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

// The change that turns `held` into `next`, and what is held after it. `merge`: `next` is a part merged into what is
// held, as `patch()` reads it: a record's fields it leaves out stay.
function diff(held: HeldNode | undefined, next: Node, merge: boolean): [FieldChange | null, HeldNode] {
    if (held !== undefined && held.h === next.h) return [null, held];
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

// The change that turns the entity `key` a window holds into `next`, and what it holds after.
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

// Every entity `root` reaches through what `held` names.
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
