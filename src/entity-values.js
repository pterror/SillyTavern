import { NAME_STYLE_FIELD, STATEMENT_PREFIX, TAG_ORDER_FIELD, TAG_USES_FIELD } from './library-codes.js';
import { textEdit } from './text-edit.js';

/**
 * @template T
 * @param {T[]} list
 * @param {Iterable<T>} items
 */
export function pushAll(list, items) {
    for (const x of items) list.push(x);
}

/**
 * @param {StoredEntity | null} entity
 * @returns {StoredEntity | null}
 */
export function withoutStatements(entity) {
    if (!entity) return entity;
    return { ...entity, values: entity.values.filter(v => !(typeof v.field === 'string' && v.field.startsWith(STATEMENT_PREFIX))) };
}

/**
 * @template {{ values: { field: number | string }[] } | null} T
 * @param {T} entity
 * @returns {T}
 */
export function withoutNameStyle(entity) {
    if (!entity) return entity;
    return { ...entity, values: entity.values.filter(v => v.field !== NAME_STYLE_FIELD) };
}

/**
 * @template {{ values: { field: number | string }[] } | null} T
 * @param {T} entity
 * @returns {T}
 */
export function withoutTagUses(entity) {
    if (!entity) return entity;
    return { ...entity, values: entity.values.filter(v => v.field !== TAG_USES_FIELD && v.field !== TAG_ORDER_FIELD) };
}

export function itemField(list, item) {
    return 1024 + item * 8 + list;
}

export const POSITION_GAP = 2 ** 20;

/**
 * @typedef {object} StoredEntity
 * @property {bigint} id
 * @property {number} type
 * @property {string} key
 * @property {number} added
 * @property {bigint} version
 * @property {boolean} fav
 * @property {bigint[]} tags
 * @property {{ field: number | string, text?: string, json?: string }[]} values
 * @property {{ list: number, item: number, position: number }[]} items
 * @property {number} [dataSize]
 * @property {number} [createMs]
 * @property {{ which: number, hash: Buffer }[]} hashes
 * @property {number | null} [tagOrder]
 * @property {{ book: bigint, key: string, version: bigint }} [link]
 * @property {number} [entryIndex]
 * @property {{ file: string, offset: number }} [damaged] only `id` can be used too; anything else throws (engine/damaged.js)
 */

/**
 * @param {StoredEntity} entity
 */
export function storedValues(entity) {
    /** @type {Map<number | string, { text?: string, json?: string }>} */
    const values = new Map();
    /** @type {Map<number, string>} */
    const itemTexts = new Map();
    for (const v of entity.values) {
        if (typeof v.field === 'number' && v.field >= 1024) itemTexts.set(v.field, /** @type {string} */ (v.text));
        else values.set(v.field, v.text !== undefined ? { text: v.text } : { json: v.json });
    }
    /** @type {Map<number, string[]>} */
    const lists = new Map();
    /** @type {Map<number, { item: number, position: number }[]>} */
    const positions = new Map();
    for (const { list, item, position } of entity.items) {
        if (!lists.has(list)) {
            lists.set(list, []);
            positions.set(list, []);
        }
        lists.get(list)?.push(itemTexts.get(itemField(list, item)) ?? '');
        positions.get(list)?.push({ item, position });
    }
    return { values, lists, positions };
}

/**
 * @typedef {object} Writes
 * @property {(entity: bigint, field: number | string, text: string) => object} text
 * @property {(entity: bigint, field: number | string, edit: { offset: number, removed: number, text: string }) => object} edit
 * @property {(entity: bigint, field: number | string, json: string, before: string | undefined) => object[]} json
 * @property {(entity: bigint, field: number | string) => object[]} delete
 * @property {(entity: bigint, list: number, item: number, position: number) => object} place
 * @property {(entity: bigint, list: number, item: number) => object[]} unplace
 */

/** @type {Writes} */
const OVERWRITE = Object.freeze({
    text: (entity, field, text) => ({ kind: 'textValue', entity, field, text }),
    edit: (entity, field, edit) => ({ kind: 'textEdit', entity, field, ...edit }),
    json: (entity, field, json) => [{ kind: 'jsonValue', entity, field, json }],
    delete: (entity, field) => [{ kind: 'valueDelete', entity, field }],
    place: (entity, list, item, position) => ({ kind: 'itemPlace', entity, list, item, position }),
    unplace: (entity, list, item) => [{ kind: 'itemDelete', entity, list, item }],
});

/**
 * @typedef {object} Stamp
 * @property {bigint} id
 * @property {number} time
 * @property {bigint} [session]
 * @property {bigint} [user]
 */

/**
 * @param {() => Stamp} stamp
 * @returns {Writes}
 */
export function historyWrites(stamp) {
    return {
        text: (entity, field, text) => ({ kind: 'histSet', entity, field, value: text, json: false, ...stamp() }),
        edit: (entity, field, edit) => ({ kind: 'histEdit', entity, field, ...edit, json: false, ...stamp() }),
        json: (entity, field, json, before) => [before === undefined
            ? { kind: 'histSet', entity, field, value: json, json: true, ...stamp() }
            : { kind: 'histEdit', entity, field, ...textEdit(before, json), json: true, ...stamp() }],
        delete: (entity, field) => [{ kind: 'histDelete', entity, field, ...stamp() }],
        place: (entity, list, item, position) => ({ kind: 'histPlace', entity, list, item, position, ...stamp() }),
        unplace: (entity, list, item) => [
            { kind: 'histPlace', entity, list, item, ...stamp() },
            { kind: 'histDelete', entity, field: itemField(list, item), ...stamp() },
        ],
    };
}

/**
 * Tags each record with `stored`'s version as its basis (null: read as absent), so the commit conflicts if the entity
 * changed since (`Conflict` in engine/changes.js).
 * @param {{ version: bigint } | null} stored
 * @param {object[]} records
 * @returns {object[]}
 */
export function basedOn(stored, records) {
    const basis = stored ? stored.version : null;
    return records.map(r => ({ ...r, basis }));
}

/**
 * Records that turn `stored` into `next`, tagged via `basedOn`.
 * @param {bigint} entity
 * @param {StoredEntity | null} stored
 * @param {{ values: Map<number | string, { text?: string, json?: string }>, lists: Map<number, string[]> }} next
 * @param {Writes} [writes]
 * @returns {object[]}
 */
export function valueRecords(entity, stored, next, writes = OVERWRITE) {
    const old = stored ? storedValues(stored) : { values: new Map(), lists: new Map(), positions: new Map() };
    const records = [];
    for (const field of old.values.keys()) {
        if (!next.values.has(field)) pushAll(records, writes.delete(entity, field));
    }
    for (const [field, after] of next.values) {
        const before = old.values.get(field);
        if (after.text !== undefined) {
            if (before?.text === after.text) continue;
            if (before?.text !== undefined) records.push(writes.edit(entity, field, textEdit(before.text, after.text)));
            else records.push(writes.text(entity, field, after.text));
        } else if (before?.json !== after.json) {
            pushAll(records, writes.json(entity, field, /** @type {string} */ (after.json), before?.json));
        }
    }
    const counter = { next: 1 + Math.max(0, ...(stored?.items ?? []).map(i => i.item)) };
    for (const list of new Set([...old.lists.keys(), ...next.lists.keys()])) {
        pushAll(records, listRecords(entity, list, old.lists.get(list) ?? [], old.positions.get(list) ?? [], next.lists.get(list) ?? [], counter, writes));
    }
    return basedOn(stored, records);
}

/**
 * @param {bigint} entity
 * @param {number} list
 * @param {string[]} before
 * @param {{ item: number, position: number }[]} positions
 * @param {string[]} after
 * @param {{ next: number }} counter
 * @param {Writes} writes
 * @returns {object[]}
 */
function listRecords(entity, list, before, positions, after, counter, writes) {
    let head = 0;
    while (head < before.length && head < after.length && before[head] === after[head]) head++;
    let tail = 0;
    while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
    const oldMid = before.length - head - tail;
    const newMid = after.length - head - tail;
    const paired = Math.min(oldMid, newMid);
    const added = newMid - paired;
    const lo = head + paired > 0 ? positions[head + paired - 1].position : -1;
    const hi = head + oldMid < positions.length ? positions[head + oldMid].position : lo + POSITION_GAP * (added + 1);
    const step = Math.floor((hi - lo) / (added + 1));
    const records = [];
    const edit = (/** @type {number} */ item, /** @type {string} */ from, /** @type {string} */ to) => writes.edit(entity, itemField(list, item), textEdit(from, to));
    if (added > 0 && step < 1) {
        const top = positions.reduce((m, p) => Math.max(m, p.position), 0);
        for (let i = 0; i < after.length; i++) {
            const position = top + POSITION_GAP * (i + 1);
            if (i < positions.length) {
                records.push(writes.place(entity, list, positions[i].item, position));
                if (before[i] !== after[i]) records.push(edit(positions[i].item, before[i], after[i]));
            } else {
                const item = counter.next++;
                records.push(writes.place(entity, list, item, position));
                records.push(writes.text(entity, itemField(list, item), after[i]));
            }
        }
        for (let i = after.length; i < positions.length; i++) pushAll(records, writes.unplace(entity, list, positions[i].item));
        return records;
    }
    for (let i = 0; i < paired; i++) {
        if (before[head + i] !== after[head + i]) records.push(edit(positions[head + i].item, before[head + i], after[head + i]));
    }
    for (let i = paired; i < oldMid; i++) pushAll(records, writes.unplace(entity, list, positions[head + i].item));
    for (let i = 0; i < added; i++) {
        const item = counter.next++;
        records.push(writes.place(entity, list, item, lo + step * (i + 1)));
        records.push(writes.text(entity, itemField(list, item), after[head + paired + i]));
    }
    return records;
}
