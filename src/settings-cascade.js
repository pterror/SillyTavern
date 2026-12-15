/** The shipped order of the places a setting is read at, closest first (docs/design/settings.md, The cascade). */
export const LEVELS = Object.freeze(['tab', 'chat', 'bookmarks', 'character', 'world', 'device', 'user']);

export const ORDER_PREFIX = 'order/';
export const ON_PREFIX = 'on/';
/** The name to read the order of levels by when no one setting's is meant: `order/` and `on/` alone. */
export const ANY_SETTING = '';
/** The level of a preset's place; its id is the preset's key. */
export const PRESET_LEVEL = 'preset';

/**
 * A preset's id in an order: `preset:<key>`.
 * @param {string} key
 */
export const presetId = key => `${PRESET_LEVEL}:${key}`;

/**
 * One place's statements. A level can have several places, given closest first: the bookmarks above a position,
 * nearest first; in a group, the speaking character, then its groups. A preset is a place at the level `preset`
 * whose id is its key, read when `on/` switches it on.
 * @typedef {object} Place
 * @property {string} level
 * @property {string} [id] which place of its level, as the answer names it
 * @property {Record<string, unknown>} [overrides]
 */

/**
 * How statements of one setting combine, closest first: `first` wins (the default), `merge` field by field, `union`
 * of lists (each `{ items, minus }` or a plain list), a pure function of the values, or `all`, every place's value
 * with where it came from, for the reading module to apply.
 * @typedef {'first' | 'merge' | 'union' | 'all' | ((values: unknown[]) => unknown)} Combine
 */

/**
 * @typedef {object} Schema
 * @property {readonly string[]} [order] the setting's default order; LEVELS when absent
 * @property {Combine} [combine]
 * @property {unknown} [default] the value when no place states one
 * @property {(stored: unknown) => unknown} [reads] turns a stored value of an older shape into the current one
 * @property {'user' | 'first'} [editsAt] where an edit of a value no place states goes: the user level, or the first
 *   level of the setting's order that is on
 */

/**
 * @typedef {object} Catalog
 * @property {(field: string) => Schema | undefined} [schemaOf]
 * @property {(key: string) => Record<string, unknown> | undefined} [preset] a preset's statements; undefined when
 *   there is no such preset, whose switch then does nothing
 * @property {readonly string[]} [viewing] the keys of presets read as switched on whatever `on/` says: those a range
 *   being viewed or edited includes
 */

/**
 * @typedef {object} OrderStep
 * @property {string[]} order the levels and presets, closest first
 * @property {Record<string, boolean>} on a level mapped to false is off; a preset is on only mapped to true
 * @property {string[]} presets the keys of the presets switched on, in the order they were found
 */

/**
 * @typedef {object} Order
 * @property {string[]} order
 * @property {Record<string, boolean>} on
 * @property {string[]} presets
 * @property {Place[]} read the places read: the places given, then the presets switched on that are there
 * @property {OrderStep[]} steps each order read, from the shipped one
 * @property {OrderStep[] | null} cycle the orders that repeat, when the last step is a repeat and not a fixed point
 */

/**
 * @typedef {object} Resolution
 * @property {unknown} value
 * @property {number} index the supplying place's index in the places read (`order.read`): the places given, then the
 *   presets; -1 for the default or none
 * @property {string} level the supplying level, `default`, or `none`
 * @property {string} [place] the supplying place's id
 * @property {'override' | 'default' | 'none'} from
 * @property {{ value: unknown, index: number, level: string, place?: string, from: 'override' }[]} [all]
 * @property {Order} order
 */

/**
 * @param {Place} place
 * @param {string} field
 * @param {Catalog} catalog
 * @returns {{ value: unknown } | null}
 */
function statedAt(place, field, catalog) {
    if (!place.overrides || !Object.hasOwn(place.overrides, field)) return null;
    const reads = catalog.schemaOf?.(field)?.reads ?? (value => value);
    return { value: reads(place.overrides[field]) };
}

/**
 * The names a setting's order or switches are stated under, most specific first: `order/a/b`, `order/a/`, `order/`.
 * @param {string} prefix
 * @param {string} field
 */
function namesOf(prefix, field) {
    const names = [`${prefix}${field}`];
    const parts = field.split('/');
    for (let end = parts.length - 1; end >= 1; end--) names.push(`${prefix}${parts.slice(0, end).join('/')}/`);
    names.push(prefix);
    return names;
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
 * @param {Place[]} places
 * @param {number[]} along
 * @param {string[]} names most specific first: at each place, the first one stated wins
 * @param {Catalog} catalog
 */
function firstStated(places, along, names, catalog) {
    for (const index of along) {
        for (const name of names) {
            const stated = statedAt(places[index], name, catalog);
            if (stated) return stated.value;
        }
    }
    return undefined;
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
 * The switches along the places: each one as the closest place stating it has it, at each place under the most
 * specific name stated there. `found`: each preset switched on, in the order met, closest place first.
 * @param {Place[]} places
 * @param {number[]} along
 * @param {string[]} names most specific first
 * @param {Catalog} catalog
 * @returns {{ on: Record<string, boolean>, found: string[] }}
 */
function switchesAlong(places, along, names, catalog) {
    /** @type {Record<string, boolean>} */
    const on = {};
    for (const index of along) {
        const stated = names.map(name => statedAt(places[index], name, catalog)).find(Boolean)?.value;
        if (!stated || typeof stated !== 'object' || Array.isArray(stated)) continue;
        for (const [id, value] of Object.entries(stated)) if (typeof value === 'boolean' && !Object.hasOwn(on, id)) on[id] = value;
    }
    const found = Object.keys(on).filter(id => on[id] && id.startsWith(`${PRESET_LEVEL}:`)).map(id => id.slice(PRESET_LEVEL.length + 1));
    return { on, found };
}

/**
 * `order` with each preset switched on that it doesn't list after it, in the order met: a preset nobody places is
 * read after every level, so any level's statement wins over it.
 * @param {string[]} order
 * @param {string[]} keys
 */
function withPresets(order, keys) {
    return [...order, ...keys.map(presetId).filter(id => !order.includes(id))];
}

/**
 * The order a setting is read in: `order/<name>` and `on/<name>` (or a prefix of the name), and so the presets switched
 * on, read along the shipped order, then along the order that gives with the presets read too, until it stops
 * changing. A preset the order doesn't list is read after every level. An order that comes back without being a fixed
 * point ends the reading at its first repeat.
 * @param {Place[]} places
 * @param {string} field
 * @param {Catalog} catalog
 * @returns {Order}
 */
export function orderOf(places, field, catalog) {
    const shipped = catalog.schemaOf?.(field)?.order ?? LEVELS;
    const orderNames = namesOf(ORDER_PREFIX, field);
    const onNames = namesOf(ON_PREFIX, field);
    /** @type {Map<string, Place | null>} */
    const presets = new Map();
    const presetPlace = (/** @type {string} */ key) => {
        if (!presets.has(key)) {
            const overrides = catalog.preset?.(key);
            presets.set(key, overrides ? { level: PRESET_LEVEL, id: key, overrides } : null);
        }
        return presets.get(key) ?? null;
    };
    const readOf = (/** @type {OrderStep} */ s) => [...places, ...s.presets.flatMap(key => presetPlace(key) ?? [])];
    /** @type {OrderStep} */
    const viewing = catalog.viewing ?? [];
    const viewed = (/** @type {Record<string, boolean>} */ on) => ({ ...on, ...Object.fromEntries(viewing.map(key => [presetId(key), true])) });
    let step = { order: withPresets([...shipped], viewing), on: viewed({}), presets: [...viewing] };
    const steps = [step];
    const keyOf = (/** @type {OrderStep} */ s) => JSON.stringify([s.order, Object.entries(s.on).sort(), s.presets]);
    const seen = [keyOf(step)];
    for (;;) {
        const read = readOf(step);
        const along = placesIn(read, step);
        const { on, found } = switchesAlong(read, along, onNames, catalog);
        const keys = [...new Set([...found, ...viewing])];
        /** @type {OrderStep} */
        const next = {
            order: withPresets(orderFrom(firstStated(read, along, orderNames, catalog), shipped), keys),
            on: viewed(on),
            presets: keys,
        };
        const key = keyOf(next);
        if (key === seen[seen.length - 1]) return { ...step, read, steps, cycle: null };
        steps.push(next);
        const repeat = seen.indexOf(key);
        if (repeat !== -1) return { ...next, read: readOf(next), steps, cycle: steps.slice(repeat, -1) };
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
 * @param {{ within?: (place: Place) => boolean }} [options] `within`: the places whose statements of the value are
 *   read; the order and the presets switched on are read at every place
 * @returns {Resolution}
 */
export function resolveField(places, field, catalog, { within } = {}) {
    const schema = catalog.schemaOf?.(field);
    const order = orderOf(places, field, catalog);
    const { read } = order;
    const along = placesIn(read, order).filter(index => !within || within(read[index]));
    const where = (/** @type {number} */ index) => ({ index, level: read[index].level, ...(read[index].id === undefined ? {} : { place: read[index].id }) });
    const all = along.flatMap(index => {
        const stated = statedAt(read[index], field, catalog);
        return stated ? [{ ...stated, from: /** @type {const} */ ('override'), ...where(index) }] : [];
    });
    const combine = schema?.combine ?? 'first';
    const fallback = Object.hasOwn(schema ?? {}, 'default')
        ? { value: structuredClone(schema?.default), index: -1, level: 'default', from: /** @type {const} */ ('default') }
        : { value: undefined, index: -1, level: 'none', from: /** @type {const} */ ('none') };
    if (all.length === 0) return { ...fallback, order, ...(combine === 'all' ? { all: [] } : {}) };
    const [closest] = all;
    const top = { index: closest.index, level: closest.level, ...(closest.place === undefined ? {} : { place: closest.place }), from: closest.from, order };
    const values = all.map(s => s.value);
    const withDefault = fallback.from === 'default' ? [...values, fallback.value] : values;
    if (combine === 'first') return { ...top, value: closest.value };
    if (combine === 'all') return { ...top, value: closest.value, all };
    if (combine === 'merge') return { ...top, value: merged(/** @type {Record<string, unknown>[]} */ (withDefault)) };
    if (combine === 'union') return { ...top, value: combineList(withDefault.map(v => (Array.isArray(v) ? { items: v } : /** @type {ListStatement} */ (v)))) };
    return { ...top, value: combine(withDefault) };
}

/**
 * @param {Record<string, unknown> | undefined} overrides
 * @param {string} field
 */
function withoutField(overrides, field) {
    if (!overrides || !Object.hasOwn(overrides, field)) return overrides;
    const out = { ...overrides };
    delete out[field];
    return out;
}

/**
 * The setting resolved as it would be if the place read at `index` (`Order.read`) didn't state it.
 * @param {Place[]} places
 * @param {number} index
 * @param {string} field
 * @param {Catalog} catalog
 * @returns {Resolution}
 */
export function resolveWithout(places, index, field, catalog) {
    if (index < places.length) {
        const without = places.map((place, i) => (i === index ? { ...place, overrides: withoutField(place.overrides, field) } : place));
        return resolveField(without, field, catalog);
    }
    const key = orderOf(places, field, catalog).read[index]?.id;
    const preset = catalog.preset;
    if (key === undefined || !preset) return resolveField(places, field, catalog);
    return resolveField(places, field, { ...catalog, preset: k => (k === key ? withoutField(preset(k), field) : preset(k)) });
}

/** @typedef {{ op: 'set', index: number, field: string, value: unknown } | { op: 'delete', index: number, field: string }} OverrideChange */

/**
 * The change an edit makes: at the place given, else at the place supplying the value, else where the setting's
 * schema says an edit of an unstated value goes. A value equal to what the place would inherit deletes its statement.
 * Indexes are in the places read (`Order.read`): the places given, then the presets switched on.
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
    const index = at ?? (resolved.index !== -1 ? resolved.index : unstatedEditPlace(read, field, catalog, resolved.order));
    if (index < 0 || index >= read.length) throw new Error(`no place to state ${field} at`);
    const place = read[index];
    const has = Boolean(place.overrides && Object.hasOwn(place.overrides, field));
    const otherwise = resolveWithout(places, index, field, catalog);
    if (sameValue(otherwise.value, value)) return has ? { op: 'delete', index, field } : null;
    if (has && sameValue(place.overrides?.[field], value)) return null;
    return { op: 'set', index, field, value };
}

/**
 * @param {Place[]} read
 * @param {string} field
 * @param {Catalog} catalog
 * @param {Order} order
 */
function unstatedEditPlace(read, field, catalog, order) {
    if (catalog.schemaOf?.(field)?.editsAt !== 'first') return read.findIndex(place => place.level === 'user');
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

/**
 * @param {unknown} a
 * @param {unknown} b
 */
function sameValue(a, b) {
    if (a === b) return true;
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
    return JSON.stringify(a) === JSON.stringify(b);
}
