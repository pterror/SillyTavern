/** The shipped order of the places a setting is read at, closest first (docs/design/settings.md, The cascade). */
export const LEVELS = Object.freeze(['tab', 'chat', 'bookmarks', 'character', 'world', 'device', 'user']);

/** The level of a preset's place; its id is the preset's key. */
export const PRESET_LEVEL = 'preset';
/** The name of the setting to read the order of levels by when no one setting's is meant: only `true` covers it. */
export const ANY_SETTING = '';

/** The aspect of a statement giving the settings of its set their value. */
export const VALUE = 'value';
/** The aspect of a statement giving the settings of its set their order of levels, closest first. */
export const ORDER = 'order';

/**
 * The aspect of a statement switching a level on or off for the settings of its set; a preset is on only switched on.
 * @param {string} id a level, or a preset's `preset:<key>`
 */
export const onAspect = id => `on:${id}`;

/**
 * The aspect of a statement giving the settings of its set a metadata value.
 * @param {string} key
 */
export const metaAspect = key => `meta:${key}`;

/**
 * A preset's id in an order: `preset:<key>`.
 * @param {string} key
 */
export const presetId = key => `${PRESET_LEVEL}:${key}`;

/**
 * Which settings a statement is about, by their metadata, stored as data: `true` every setting, `false` none;
 * `{ has: key }` those whose metadata has the key; `{ key, equals: value }` those whose value under it is the value
 * (compared as JSON); `{ key, contains: value }` those whose value under it is a list holding the value or a string
 * holding it; `{ and: [...] }`, `{ or: [...] }`, `{ not: predicate }`. One setting is `{ key: 'name', equals: name }`.
 * @typedef {boolean | { has: string } | { key: string, equals: unknown } | { key: string, contains: unknown }
 *   | { and: Predicate[] } | { or: Predicate[] } | { not: Predicate }} Predicate
 */

/**
 * A value for every setting of a set. `aspect`: what of each setting it gives: `value`, `order`, `on:<level id>` or
 * `meta:<key>`.
 * @typedef {object} Statement
 * @property {Predicate} set
 * @property {string} aspect
 * @property {unknown} value
 */

/**
 * One place's statements, in the order they are read. A level can have several places, given closest first: the
 * bookmarks above a position, nearest first; in a group, the speaking character, then its groups. A preset is a place
 * at the level `preset` whose id is its key, read when switched on.
 * @typedef {object} Place
 * @property {string} level
 * @property {string} [id] which place of its level, as the answer names it
 * @property {Statement[]} [statements]
 */

/**
 * How statements of one setting combine, closest first: `first` wins (the default), `merge` field by field, `union`
 * of lists (each `{ items, minus }` or a plain list), a pure function of the values, or `all`, every statement's value
 * with where it came from, for the reading module to apply.
 * @typedef {'first' | 'merge' | 'union' | 'all' | ((values: unknown[]) => unknown)} Combine
 */

/**
 * A setting's shipped metadata. Any key may be in it and a predicate may test any; these the cascade reads.
 * @typedef {object} Schema
 * @property {readonly string[]} [order] the setting's default order; LEVELS when absent
 * @property {Combine} [combine]
 * @property {unknown} [default] the value when no statement gives one
 * @property {string} [defaultFrom] the setting whose value, as it resolves at the same places, is this one's when no
 *   statement gives one (in place of `default`); a chain of these coming back to a setting ends at that setting's
 *   `default`
 * @property {(stored: unknown) => unknown} [reads] turns a stored value of an older shape into the current one
 * @property {'user' | 'first'} [editsAt] where an edit of a value no place states goes: the user level, or the first
 *   level of the setting's order that is on
 */

/**
 * @typedef {object} Catalog
 * @property {(field: string) => Schema | undefined} [schemaOf]
 * @property {(key: string) => Statement[] | undefined} [preset] a preset's statements; undefined when there is no such
 *   preset, whose switch then does nothing
 * @property {readonly string[]} [viewing] the keys of presets read as switched on whatever is stated: those a range
 *   being viewed or edited includes
 */

/**
 * @typedef {object} OrderStep
 * @property {string[]} order the levels and presets, closest first
 * @property {Record<string, boolean>} on a level mapped to false is off; a preset is on only mapped to true
 * @property {string[]} presets the keys of the presets switched on, in the order they were found
 * @property {Record<string, unknown>} meta the metadata statements give the setting, by key
 */

/**
 * @typedef {object} Order
 * @property {string[]} order
 * @property {Record<string, boolean>} on
 * @property {string[]} presets
 * @property {Record<string, unknown>} meta the setting's metadata: the shipped, its name, and what statements give it
 * @property {Place[]} read the places read: the places given, then the presets switched on that are there
 * @property {OrderStep[]} steps each order read, from the shipped one
 * @property {OrderStep[] | null} cycle the orders that repeat, when the last step is a repeat and not a fixed point
 * @property {CycleStatement[]} cycling the statements that make the cycle: for each aspect (the order, a switch, a
 *   metadata key) whose statement read differs between the cycle's orders, each statement read for it; none without
 *   a cycle
 */

/**
 * @typedef {object} CycleStatement
 * @property {string} level the level of the place stating it
 * @property {string} [id] the place's id
 * @property {number} at its index in the place's statements
 * @property {Statement} statement
 */

/**
 * @typedef {object} Resolution
 * @property {unknown} value
 * @property {number} index the supplying place's index in the places read (`order.read`): the places given, then the
 *   presets; -1 for the default or none
 * @property {number} [statement] the supplying statement's index in its place's
 * @property {string} level the supplying level, `default`, or `none`
 * @property {string} [place] the supplying place's id
 * @property {'override' | 'default' | 'none'} from
 * @property {string} [derivedFrom] the setting the default was derived from (the schema's `defaultFrom`)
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
 * The predicate of one setting.
 * @param {string} name
 * @returns {Predicate}
 */
export const nameIs = name => ({ key: 'name', equals: name });

/**
 * Whether a predicate holds for a setting's metadata; anything not a predicate holds for none.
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
 * The setting a statement gives the value of alone, or undefined.
 * @param {Statement} statement
 */
export function singleOf(statement) {
    const set = /** @type {Record<string, unknown>} */ (statement.set);
    if (statement.aspect !== VALUE || !set || typeof set !== 'object' || set.key !== 'name' || typeof set.equals !== 'string') return undefined;
    return Object.keys(set).length === 2 ? set.equals : undefined;
}

/**
 * The statement a place makes of one setting's value alone, as an edit of it there writes it.
 * @param {Place} place
 * @param {string} field
 * @returns {Statement | undefined}
 */
export const singleAt = (place, field) => place.statements?.find(statement => singleOf(statement) === field);

/**
 * Each setting a place gives the value of alone, mapped to the value.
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
 * Statements of the values given, one setting each, in the order given.
 * @param {Record<string, unknown>} values
 * @returns {Statement[]}
 */
export const singles = values => Object.entries(values).filter(([, value]) => value !== undefined).map(([field, value]) => ({ set: nameIs(field), aspect: VALUE, value }));

/**
 * A change to a place's statements: `list`, an edit of the whole list, made first; `put`, each first, replacing the
 * one about the same set and aspect; `set`, a value for each setting alone, first, replacing its statement of it alone;
 * `remove`, the statements about the set and aspect given; `delete`, the statements of each setting alone.
 * @typedef {object} PlaceChange
 * @property {ListEdit} [list]
 * @property {Statement[]} [put]
 * @property {Record<string, unknown>} [set]
 * @property {{ set: Predicate, aspect: string }[]} [remove]
 * @property {string[]} [delete]
 */

/**
 * An edit of a place's list of statements, made only on the list its maker saw: `move` the statement at `from` to
 * `to`, or `remove` the one `at`; `saw` is that statement as its maker saw it there.
 * @typedef {{ move: { from: number, to: number, saw: Statement } } | { remove: { at: number, saw: Statement } }} ListEdit
 */

/** The list a `ListEdit` was made on isn't the place's now. */
export class StaleStatements extends Error {
    constructor() {
        super('The statements changed since they were shown; look again.');
    }
}

/**
 * A list with an edit made.
 * @param {Statement[]} statements
 * @param {ListEdit} edit
 * @returns {Statement[]}
 * @throws {StaleStatements} when the statement edited isn't the one its maker saw there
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
 * A place's statements with a change made.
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
 * The switches a place states for every setting, by level id: what its statements switching with the set `true` say.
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
 * A setting's metadata before statements: its shipped schema and its name.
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
 * @returns {number[]} the places' indexes in the step's order, skipping places at levels that are off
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
 * Every statement along the places that covers the setting, in the order read.
 * @param {Place[]} places
 * @param {number[]} along
 * @param {Record<string, unknown>} meta
 * @returns {{ statement: Statement, index: number, at: number }[]} `index`: the place's; `at`: the statement's in it
 */
function covering(places, along, meta) {
    return along.flatMap(index => (places[index].statements ?? []).flatMap((statement, at) => (covers(statement.set, meta) ? [{ statement, index, at }] : [])));
}

/**
 * A stated order, every id it lists kept in place whether or not it is a level now, then the shipped levels it leaves
 * out.
 * @param {unknown} stated
 * @param {readonly string[]} shipped
 * @returns {string[]}
 */
function orderFrom(stated, shipped) {
    const listed = [...new Set(Array.isArray(stated) ? stated.filter(id => typeof id === 'string') : [])];
    return [...listed, ...shipped.filter(level => !listed.includes(level))];
}

/**
 * `order` with each preset switched on that it doesn't list after it, in the order met: a preset nobody places is
 * read after every level, so any level's statement wins over it.
 * @param {string[]} order
 * @param {readonly string[]} keys
 */
function withPresets(order, keys) {
    return [...order, ...keys.map(presetId).filter(id => !order.includes(id))];
}

/**
 * The order a setting is read in, with its metadata and the presets switched on. Its metadata, order and switches are
 * what the first statement covering it gives each (each switch and metadata key on its own), read along the shipped
 * order with the shipped metadata, then along the order and with the metadata that gives, the presets switched on read
 * too, until nothing changes. A preset the order doesn't list is read after every level. An order that comes back
 * without being a fixed point ends the reading at its first repeat.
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
    /** @type {OrderStep} */
    let step = { order: withPresets([...levelsOf(shipped)], viewing), on: viewed({}), presets: [...viewing], meta: {} };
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
        const next = { order: withPresets(orderFrom(order, levelsOf({ ...shipped, ...meta })), keys), on: viewed(on), presets: keys, meta };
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
 * The places a setting is read at, closest first.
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
 * @param {{ within?: (place: Place) => boolean, deriving?: readonly string[] }} [options] `within`: the places whose
 *   statements of the value are read; the order, the switches and the metadata are read at every place. `deriving`:
 *   the settings whose default is being derived from this one's value, closest first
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
 * The setting resolved as it would be if the place read at `index` (`Order.read`) made no statement of it alone.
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
 * The change an edit makes, to the statement of the setting alone: at the place given, else at the place supplying the
 * value, else where the setting's schema says an edit of an unstated value goes. A value equal to what the place would
 * otherwise give deletes its statement. Indexes are in the places read (`Order.read`): the places given, then the
 * presets switched on.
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
    const index = at ?? (resolved.index !== -1 ? resolved.index : unstatedEditPlace(read, resolved.order));
    if (index < 0 || index >= read.length) throw new Error(`no place to state ${field} at`);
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
