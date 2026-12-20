/** Default level order, closest first. */
export const LEVELS = Object.freeze(['tab', 'chat', 'bookmarks', 'character', 'world', 'device', 'user']);

/** Level of a preset place; the place id is the preset key. */
export const PRESET_LEVEL = 'preset';
/**
 * Level of the values the connection's model gives; the place id names their source. Always read last, after every
 * level and preset and before defaults, whatever an order states. Never written: an edit of a value it gives goes
 * where an edit of a default would.
 */
export const MODEL_LEVEL = 'model';
/** Field name for reading the level order when no specific setting is meant; only the predicate `true` covers it. */
export const ANY_SETTING = '';

/** Aspect: the settings' value. */
export const VALUE = 'value';
/** Aspect: the settings' level order, closest first. */
export const ORDER = 'order';

/**
 * Aspect: switches level `id` on or off. Presets are off unless switched on.
 * @param {string} id level, or `preset:<key>`
 */
export const onAspect = id => `on:${id}`;

/**
 * Aspect: metadata `key`.
 * @param {string} key
 */
export const metaAspect = key => `meta:${key}`;

/**
 * @param {string} key
 */
export const presetId = key => `${PRESET_LEVEL}:${key}`;

/**
 * Serializable filter over setting metadata. `true` matches all, `false` none; `{ has: key }` metadata has `key`;
 * `{ key, equals }` JSON-equal value; `{ key, contains }` list or string containing the value; plus `and`/`or`/`not`.
 * A single setting is `{ key: 'name', equals: name }`.
 * @typedef {boolean | { has: string } | { key: string, equals: unknown } | { key: string, contains: unknown }
 *   | { and: Predicate[] } | { or: Predicate[] } | { not: Predicate }} Predicate
 */

/**
 * Assigns `value` to `aspect` of every setting matched by `set`. `aspect` is `value`, `order`, `on:<level id>` or
 * `meta:<key>`.
 * @typedef {object} Statement
 * @property {Predicate} set
 * @property {string} aspect
 * @property {unknown} value
 */

/**
 * Statements of one place, in read order. A level may have several places, closest first: e.g. bookmarks above a
 * position (nearest first), or in a group the speaking character then its groups. A preset is a place at level
 * `preset` with its key as id, read only when switched on.
 * @typedef {object} Place
 * @property {string} level
 * @property {string} [id] distinguishes places within a level; echoed in `Resolution.place`
 * @property {Statement[]} [statements]
 */

/**
 * How a setting's statements combine, closest first: `first` wins (default); `merge` objects field by field; `union`
 * lists (`{ items, minus }` or plain arrays); a pure function of the values; or `all`, returning every value with its
 * source for the caller to combine.
 * @typedef {'first' | 'merge' | 'union' | 'all' | ((values: unknown[]) => unknown)} Combine
 */

/**
 * Shipped setting metadata. Predicates may test any key; the properties below are the ones the cascade reads.
 * @typedef {object} Schema
 * @property {readonly string[]} [order] default order; `LEVELS` if absent
 * @property {Combine} [combine]
 * @property {unknown} [default] value when no statement sets one
 * @property {string} [defaultFrom] instead of `default`, use this setting's value resolved at the same places; a
 *   `defaultFrom` that would revisit a setting in the chain falls back to `default`
 * @property {(stored: unknown) => unknown} [reads] migrates an older stored shape to the current one
 * @property {'user' | 'first'} [editsAt] where an edit of an unstated value goes: the user level, or the first
 *   enabled level in the setting's order
 */

/**
 * @typedef {object} Catalog
 * @property {(field: string) => Schema | undefined} [schemaOf]
 * @property {(key: string) => Statement[] | undefined} [preset] undefined for an unknown preset, whose switch is then
 *   a no-op
 * @property {readonly string[]} [viewing] preset keys treated as on regardless of switches (those in a range being
 *   viewed or edited)
 */

/**
 * @typedef {object} OrderStep
 * @property {string[]} order levels and preset ids, closest first
 * @property {Record<string, boolean>} on a level is off only if false; a preset is on only if true
 * @property {string[]} presets keys of enabled presets, in discovery order
 * @property {Record<string, unknown>} meta metadata set by statements, by key
 */

/**
 * @typedef {object} Order
 * @property {string[]} order
 * @property {Record<string, boolean>} on
 * @property {string[]} presets
 * @property {Record<string, unknown>} meta shipped schema, `name`, and statement-set metadata
 * @property {Place[]} read the given places, then the enabled presets that exist
 * @property {OrderStep[]} steps each order tried, starting from the shipped one
 * @property {OrderStep[] | null} cycle the repeating steps, if iteration ended on a repeat that isn't a fixed point
 * @property {CycleStatement[]} cycling for each aspect (order, a switch, a metadata key) whose winning statement
 *   differs across `cycle`, every such statement; empty without a cycle
 */

/**
 * @typedef {object} CycleStatement
 * @property {string} level
 * @property {string} [id] place id
 * @property {number} at index in the place's statements
 * @property {Statement} statement
 */

/**
 * @typedef {object} Resolution
 * @property {unknown} value
 * @property {number} index supplying place's index in `order.read`; -1 for default or none
 * @property {number} [statement] supplying statement's index in its place
 * @property {string} level supplying level, `default`, or `none`
 * @property {string} [place] supplying place's id
 * @property {'override' | 'default' | 'none'} from
 * @property {string} [derivedFrom] `Schema.defaultFrom` used for the default
 * @property {{ value: unknown, index: number, statement: number, level: string, place?: string, from: 'override' }[]} [all]
 * @property {Order} order
 */

/**
 * @param {unknown} a
 * @param {unknown} b
 */
function sameValue(a, b) {
    if (a === b) return true;
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
    return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * @param {string} name
 * @returns {Predicate}
 */
export const nameIs = name => ({ key: 'name', equals: name });

/**
 * Non-predicate values match nothing.
 * @param {unknown} predicate
 * @param {Record<string, unknown>} meta
 * @returns {boolean}
 */
export function covers(predicate, meta) {
    if (typeof predicate === 'boolean') return predicate;
    if (!predicate || typeof predicate !== 'object') return false;
    const p = /** @type {Record<string, unknown>} */ (predicate);
    if (Array.isArray(p.and)) return p.and.every(inner => covers(inner, meta));
    if (Array.isArray(p.or)) return p.or.some(inner => covers(inner, meta));
    if (Object.hasOwn(p, 'not')) return !covers(p.not, meta);
    if (typeof p.has === 'string') return Object.hasOwn(meta, p.has);
    if (typeof p.key !== 'string' || !Object.hasOwn(meta, p.key)) return false;
    const value = meta[p.key];
    if (Object.hasOwn(p, 'equals')) return sameValue(value, p.equals);
    if (Object.hasOwn(p, 'contains')) {
        if (Array.isArray(value)) return value.some(item => sameValue(item, p.contains));
        return typeof value === 'string' && typeof p.contains === 'string' && value.includes(p.contains);
    }
    return false;
}

/**
 * Field name if `statement` sets the value of exactly one setting, else undefined.
 * @param {Statement} statement
 */
export function singleOf(statement) {
    const set = /** @type {Record<string, unknown>} */ (statement.set);
    if (statement.aspect !== VALUE || !set || typeof set !== 'object' || set.key !== 'name' || typeof set.equals !== 'string') return undefined;
    return Object.keys(set).length === 2 ? set.equals : undefined;
}

/**
 * The single-setting value statement for `field` at `place`, as an edit there writes it.
 * @param {Place} place
 * @param {string} field
 * @returns {Statement | undefined}
 */
export const singleAt = (place, field) => place.statements?.find(statement => singleOf(statement) === field);

/**
 * Values of the place's single-setting value statements, by field.
 * @param {Place | { statements?: Statement[] }} place
 * @returns {Record<string, unknown>}
 */
export function singlesOf(place) {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const statement of place.statements ?? []) {
        const field = singleOf(statement);
        if (field !== undefined && !Object.hasOwn(out, field)) out[field] = statement.value;
    }
    return out;
}

/**
 * One single-setting value statement per defined entry, in order.
 * @param {Record<string, unknown>} values
 * @returns {Statement[]}
 */
export const singles = values => Object.entries(values).filter(([, value]) => value !== undefined).map(([field, value]) => ({ set: nameIs(field), aspect: VALUE, value }));

/**
 * Change to a place's statements. Applied in order: `list` edit; `put` prepends each, replacing any with the same set
 * and aspect; `set` prepends single-setting values, replacing existing ones; `remove` drops statements by set and
 * aspect; `delete` drops single-setting statements by field.
 * @typedef {object} PlaceChange
 * @property {ListEdit} [list]
 * @property {Statement[]} [put]
 * @property {Record<string, unknown>} [set]
 * @property {{ set: Predicate, aspect: string }[]} [remove]
 * @property {string[]} [delete]
 */

/**
 * Optimistic edit of a statement list: `move` from `from` to `to`, or `remove` at `at`. `saw` is the statement the
 * editor saw at that index; a mismatch throws `StaleStatements`.
 * @typedef {{ move: { from: number, to: number, saw: Statement } } | { remove: { at: number, saw: Statement } }} ListEdit
 */

/** The `ListEdit`'s `saw` no longer matches the place's list. */
export class StaleStatements extends Error {
    constructor() {
        super('Settings changed since they were shown. Reload and try again.');
    }
}

/**
 * @param {Statement[]} statements
 * @param {ListEdit} edit
 * @returns {Statement[]}
 * @throws {StaleStatements}
 */
export function editedList(statements, edit) {
    const at = 'move' in edit ? edit.move.from : edit.remove.at;
    const saw = 'move' in edit ? edit.move.saw : edit.remove.saw;
    const found = statements[at];
    if (!found || found.aspect !== saw.aspect || !sameValue(found.set, saw.set) || !sameValue(found.value, saw.value)) throw new StaleStatements();
    const out = statements.filter((_, i) => i !== at);
    if ('move' in edit) {
        if (!Number.isInteger(edit.move.to) || edit.move.to < 0 || edit.move.to > out.length) throw new StaleStatements();
        out.splice(edit.move.to, 0, found);
    }
    return out;
}

/**
 * @param {Statement} a
 * @param {{ set: Predicate, aspect: string }} b
 */
const sameSubject = (a, b) => a.aspect === b.aspect && sameValue(a.set, b.set);

/**
 * @param {Statement[] | undefined} statements
 * @param {PlaceChange} change
 * @returns {Statement[]}
 */
export function changed(statements, change) {
    const put = [...(change.put ?? []), ...singles(change.set ?? {})];
    const gone = new Set(change.delete ?? []);
    const listed = change.list ? editedList(statements ?? [], change.list) : statements ?? [];
    const kept = listed.filter(statement => {
        if (put.some(p => sameSubject(statement, p))) return false;
        if (change.remove?.some(r => sameSubject(statement, r))) return false;
        const field = singleOf(statement);
        return field === undefined || !gone.has(field);
    });
    return [...structuredClone(put), ...kept];
}

/**
 * Level switches the place states for all settings (set `true`), by level id.
 * @param {Place | { statements?: Statement[] }} place
 * @returns {Record<string, boolean>}
 */
export function switchesOf(place) {
    /** @type {Record<string, boolean>} */
    const on = {};
    for (const statement of place.statements ?? []) {
        if (statement.set !== true || !statement.aspect.startsWith('on:') || typeof statement.value !== 'boolean') continue;
        const id = statement.aspect.slice('on:'.length);
        if (!Object.hasOwn(on, id)) on[id] = statement.value;
    }
    return on;
}

/**
 * Shipped schema plus `name`, before statements apply.
 * @param {string} field
 * @param {Catalog} catalog
 * @returns {Record<string, unknown>}
 */
function shippedMeta(field, catalog) {
    return { ...(catalog.schemaOf?.(field) ?? {}), name: field };
}

/**
 * @param {Place[]} places
 * @param {Pick<OrderStep, 'order' | 'on'>} step
 * @returns {number[]} place indexes in the step's order, skipping disabled levels
 */
function placesIn(places, step) {
    const rank = (/** @type {Place} */ place) => step.order.indexOf(orderIdOf(place));
    return places
        .map((place, index) => ({ place, index }))
        .filter(({ place }) => rank(place) !== -1 && (place.level === PRESET_LEVEL ? step.on[orderIdOf(place)] === true : step.on[orderIdOf(place)] !== false))
        .sort((a, b) => rank(a.place) - rank(b.place) || a.index - b.index)
        .map(({ index }) => index);
}

/**
 * Statements along `along` whose set covers `meta`, in read order.
 * @param {Place[]} places
 * @param {number[]} along
 * @param {Record<string, unknown>} meta
 * @returns {{ statement: Statement, index: number, at: number }[]} `index`: place index; `at`: statement index
 */
function covering(places, along, meta) {
    return along.flatMap(index => (places[index].statements ?? []).flatMap((statement, at) => (covers(statement.set, meta) ? [{ statement, index, at }] : [])));
}

/**
 * The stated ids in place (even ones no longer levels), followed by shipped levels it omits.
 * @param {unknown} stated
 * @param {readonly string[]} shipped
 * @returns {string[]}
 */
function orderFrom(stated, shipped) {
    const listed = [...new Set(Array.isArray(stated) ? stated.filter(id => typeof id === 'string') : [])];
    return [...listed, ...shipped.filter(level => !listed.includes(level))];
}

/**
 * Appends enabled presets missing from `order`, so an unplaced preset loses to every level, then MODEL_LEVEL if
 * `model`.
 * @param {string[]} order
 * @param {readonly string[]} keys
 * @param {boolean} model
 */
function withPresets(order, keys, model) {
    const levels = order.filter(id => id !== MODEL_LEVEL);
    return [...levels, ...keys.map(presetId).filter(id => !levels.includes(id)), ...(model ? [MODEL_LEVEL] : [])];
}

/**
 * Resolves a setting's order, switches, metadata and enabled presets by fixed-point iteration: start from the shipped
 * order and metadata, take the first covering statement for the order and for each switch and metadata key, then
 * re-read with the result (including enabled presets) until stable. Unlisted presets go after every level. If an
 * order repeats without being a fixed point, iteration stops at the first repeat and `cycle` is set.
 * @param {Place[]} places
 * @param {string} field
 * @param {Catalog} catalog
 * @returns {Order}
 */
export function orderOf(places, field, catalog) {
    const shipped = shippedMeta(field, catalog);
    const levelsOf = (/** @type {Record<string, unknown>} */ meta) => (Array.isArray(meta.order) ? /** @type {string[]} */ (meta.order) : LEVELS);
    /** @type {Map<string, Place | null>} */
    const presets = new Map();
    const presetPlace = (/** @type {string} */ key) => {
        if (!presets.has(key)) {
            const statements = catalog.preset?.(key);
            presets.set(key, statements ? { level: PRESET_LEVEL, id: key, statements } : null);
        }
        return presets.get(key) ?? null;
    };
    const readOf = (/** @type {OrderStep} */ s) => [...places, ...s.presets.flatMap(key => presetPlace(key) ?? [])];
    const metaOf = (/** @type {OrderStep} */ s) => ({ ...shipped, ...s.meta, name: field });
    const viewing = catalog.viewing ?? [];
    const viewed = (/** @type {Record<string, boolean>} */ on) => ({ ...on, ...Object.fromEntries(viewing.map(key => [presetId(key), true])) });
    const model = places.some(place => place.level === MODEL_LEVEL);
    /** @type {OrderStep} */
    let step = { order: withPresets([...levelsOf(shipped)], viewing, model), on: viewed({}), presets: [...viewing], meta: {} };
    const steps = [step];
    const keyOf = (/** @type {OrderStep} */ s) => JSON.stringify([s.order, Object.entries(s.on).sort(), s.presets, Object.entries(s.meta).sort()]);
    const seen = [keyOf(step)];
    /** @type {Map<string, CycleStatement>[]} each step's statement read for each aspect but the value, by the aspect */
    const stepRead = [];
    for (;;) {
        const read = readOf(step);
        const found = covering(read, placesIn(read, step), metaOf(step));
        /** @type {Map<string, CycleStatement>} */
        const taken = new Map();
        /** @type {Record<string, boolean>} */
        const on = {};
        /** @type {Record<string, unknown>} */
        const meta = {};
        /** @type {unknown} */
        let order;
        for (const { statement, index, at } of found) {
            const { aspect, value } = statement;
            const place = read[index];
            const take = () => taken.set(aspect, { level: place.level, ...(place.id === undefined ? {} : { id: place.id }), at, statement });
            if (aspect === ORDER) {
                if (order === undefined) take();
                order ??= value;
            } else if (aspect.startsWith('on:')) {
                const id = aspect.slice('on:'.length);
                if (typeof value === 'boolean' && !Object.hasOwn(on, id)) {
                    on[id] = value;
                    take();
                }
            } else if (aspect.startsWith('meta:')) {
                const key = aspect.slice('meta:'.length);
                if (key !== 'name' && !Object.hasOwn(meta, key)) {
                    meta[key] = value;
                    take();
                }
            }
        }
        stepRead.push(taken);
        const keys = [...new Set([...Object.keys(on).filter(id => on[id] && id.startsWith(`${PRESET_LEVEL}:`)).map(id => id.slice(PRESET_LEVEL.length + 1)), ...viewing])];
        /** @type {OrderStep} */
        const next = { order: withPresets(orderFrom(order, levelsOf({ ...shipped, ...meta })), keys, model), on: viewed(on), presets: keys, meta };
        const key = keyOf(next);
        if (key === seen[seen.length - 1]) return { ...step, meta: metaOf(step), read, steps, cycle: null, cycling: [] };
        steps.push(next);
        const repeat = seen.indexOf(key);
        if (repeat !== -1) {
            const inCycle = stepRead.slice(repeat);
            const aspects = new Set(inCycle.flatMap(taken => [...taken.keys()]));
            /** @type {CycleStatement[]} */
            const cycling = [];
            const same = (/** @type {CycleStatement | undefined} */ a, /** @type {CycleStatement | undefined} */ b) => a === b || (a !== undefined && b !== undefined && a.level === b.level && a.id === b.id && a.at === b.at);
            for (const aspect of aspects) {
                const each = inCycle.map(taken => taken.get(aspect));
                if (each.every(c => same(c, each[0]))) continue;
                for (const c of each) if (c !== undefined && !cycling.some(d => same(d, c))) cycling.push(c);
            }
            return { ...next, meta: metaOf(next), read: readOf(next), steps, cycle: steps.slice(repeat, -1), cycling };
        }
        seen.push(key);
        step = next;
    }
}

/**
 * @param {Place[]} places
 * @param {string} field
 * @param {Catalog} catalog
 * @returns {{ order: Order, along: number[] }} `along`: indexes into `order.read`
 */
export function readAlong(places, field, catalog) {
    const order = orderOf(places, field, catalog);
    return { order, along: placesIn(order.read, order) };
}

/**
 * @param {Record<string, unknown>[]} values closest first
 */
function merged(values) {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const value of [...values].reverse()) {
        if (value && typeof value === 'object' && !Array.isArray(value)) Object.assign(out, value);
    }
    return out;
}

/**
 * A place's id in an order: its level's, or a preset's own.
 * @param {Place} place
 */
export const orderIdOf = place => (place.level === PRESET_LEVEL && place.id !== undefined ? presetId(place.id) : place.level);

/**
 * @param {Place[]} places
 * @param {string} field
 * @param {Catalog} catalog
 * @param {{ within?: (place: Place) => boolean, deriving?: readonly string[] }} [options] `within`: restricts where
 *   value statements are read; order, switches and metadata still use every place. `deriving`: `defaultFrom` chain
 *   being resolved, closest first (cycle guard)
 * @returns {Resolution}
 */
export function resolveField(places, field, catalog, { within, deriving = [] } = {}) {
    const order = orderOf(places, field, catalog);
    const { read, meta } = order;
    const along = placesIn(read, order).filter(index => !within || within(read[index]));
    const reads = typeof meta.reads === 'function' ? /** @type {(stored: unknown) => unknown} */ (meta.reads) : (/** @type {unknown} */ value) => value;
    const all = covering(read, along, meta).filter(({ statement }) => statement.aspect === VALUE).map(({ statement, index, at }) => ({
        value: reads(statement.value), from: /** @type {const} */ ('override'), index, statement: at, level: read[index].level,
        ...(read[index].id === undefined ? {} : { place: read[index].id }),
    }));
    const combine = /** @type {Combine} */ (meta.combine ?? 'first');
    const from = typeof meta.defaultFrom === 'string' && meta.defaultFrom !== field && !deriving.includes(meta.defaultFrom) ? meta.defaultFrom : undefined;
    const fallback = from !== undefined
        ? { value: resolveField(places, from, catalog, { within, deriving: [field, ...deriving] }).value, index: -1, level: 'default', from: /** @type {const} */ ('default'), derivedFrom: from }
        : Object.hasOwn(meta, 'default')
            ? { value: structuredClone(meta.default), index: -1, level: 'default', from: /** @type {const} */ ('default') }
            : { value: undefined, index: -1, level: 'none', from: /** @type {const} */ ('none') };
    if (all.length === 0) return { ...fallback, order, ...(combine === 'all' ? { all: [] } : {}) };
    const [closest] = all;
    const top = { index: closest.index, statement: closest.statement, level: closest.level, ...(closest.place === undefined ? {} : { place: closest.place }), from: closest.from, order };
    const values = all.map(s => s.value);
    const withDefault = fallback.from === 'default' ? [...values, fallback.value] : values;
    if (combine === 'first') return { ...top, value: closest.value };
    if (combine === 'all') return { ...top, value: closest.value, all };
    if (combine === 'merge') return { ...top, value: merged(/** @type {Record<string, unknown>[]} */ (withDefault)) };
    if (combine === 'union') return { ...top, value: combineList(withDefault.map(v => (Array.isArray(v) ? { items: v } : /** @type {ListStatement} */ (v)))) };
    if (typeof combine === 'function') return { ...top, value: combine(withDefault) };
    return { ...top, value: closest.value };
}

/**
 * @param {Statement[] | undefined} statements
 * @param {string} field
 */
const withoutSingle = (statements, field) => statements?.filter(statement => singleOf(statement) !== field);

/**
 * Resolves `field` as if `order.read[index]` had no single-setting statement for it.
 * @param {Place[]} places
 * @param {number} index
 * @param {string} field
 * @param {Catalog} catalog
 * @returns {Resolution}
 */
export function resolveWithout(places, index, field, catalog) {
    if (index < places.length) {
        const without = places.map((place, i) => (i === index ? { ...place, statements: withoutSingle(place.statements, field) } : place));
        return resolveField(without, field, catalog);
    }
    const key = orderOf(places, field, catalog).read[index]?.id;
    const preset = catalog.preset;
    if (key === undefined || !preset) return resolveField(places, field, catalog);
    return resolveField(places, field, { ...catalog, preset: k => (k === key ? withoutSingle(preset(k), field) : preset(k)) });
}

/** @typedef {{ op: 'set', index: number, field: string, value: unknown } | { op: 'delete', index: number, field: string }} OverrideChange */

/**
 * Change for editing `field`'s single-setting statement: at `at`, else at the supplying place, else at
 * `Schema.editsAt`. A value equal to what the place would resolve without it deletes the statement. Indexes are into
 * `Order.read`.
 * @param {Place[]} places
 * @param {string} field
 * @param {unknown} value
 * @param {Catalog} catalog
 * @param {number} [at]
 * @returns {OverrideChange | null}
 */
export function editField(places, field, value, catalog, at) {
    const resolved = resolveField(places, field, catalog);
    const { read } = resolved.order;
    const stated = resolved.index !== -1 && read[resolved.index].level !== MODEL_LEVEL;
    const index = at ?? (stated ? resolved.index : unstatedEditPlace(read, resolved.order));
    if (index < 0 || index >= read.length) throw new Error(`editField: no place for ${field}`);
    const has = singleAt(read[index], field) !== undefined;
    const otherwise = resolveWithout(places, index, field, catalog);
    if (sameValue(otherwise.value, value)) return has ? { op: 'delete', index, field } : null;
    if (resolved.index === index && sameValue(resolved.value, value)) return null;
    return { op: 'set', index, field, value };
}

/**
 * @param {Place[]} read
 * @param {Order} order
 */
function unstatedEditPlace(read, order) {
    if (order.meta.editsAt !== 'first') return read.findIndex(place => place.level === 'user');
    return placesIn(read, order)[0] ?? -1;
}

/**
 * @typedef {object} ListStatement
 * @property {string[]} [items]
 * @property {string[]} [minus]
 */

/**
 * @param {ListStatement[]} statements closest first
 * @returns {string[]}
 */
export function combineList(statements) {
    /** @type {string[]} */
    const out = [];
    for (const statement of [...statements].reverse()) {
        for (const item of statement?.minus ?? []) {
            const at = out.indexOf(item);
            if (at !== -1) out.splice(at, 1);
        }
        for (const item of statement?.items ?? []) {
            if (!out.includes(item)) out.push(item);
        }
    }
    return out;
}
