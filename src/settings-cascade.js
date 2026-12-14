/** The shipped order of the places a setting is read at, closest first (docs/design/settings.md, The cascade). */
export const LEVELS = Object.freeze(['tab', 'chat', 'bookmarks', 'character', 'world', 'device', 'user']);

export const ORDER_PREFIX = 'order/';
export const ON_PREFIX = 'on/';
/**
 * The setting that selects presets: at each place, a list of preset keys or `{ items, minus }`, combined as a union
 * along the order, so a closer place's `minus` takes back a farther place's selection.
 */
export const PRESETS = 'presets';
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
 * whose id is its key.
 * @typedef {object} Place
 * @property {string} level
 * @property {string} [id] which place of its level, as the answer names it
 * @property {Record<string, unknown>} [overrides]
 * @property {Record<string, string>} [bundles]
 * @property {string} [profile]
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
 * @property {(field: string) => string | null} groupOf
 * @property {(ref: string, group: string) => Record<string, unknown> | undefined} bundle
 * @property {(ref: string) => Record<string, string> | undefined} profile
 * @property {(field: string) => Schema | undefined} [schemaOf]
 * @property {(key: string) => Record<string, unknown> | undefined} [preset] a preset's statements; undefined when
 *   there is no such preset, whose selection then does nothing
 */

/**
 * @typedef {object} OrderStep
 * @property {string[]} order the levels and presets, closest first
 * @property {Record<string, boolean>} on a level or preset mapped to false is off
 * @property {string[]} presets the keys of the presets selected, in the order they were found
 */

/**
 * @typedef {object} Order
 * @property {string[]} order
 * @property {Record<string, boolean>} on
 * @property {string[]} presets
 * @property {Place[]} read the places read: the places given, then the presets selected that are there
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
 * @property {'override' | 'bundle' | 'default' | 'none'} from
 * @property {string} [bundle]
 * @property {{ value: unknown, index: number, level: string, place?: string, from: 'override' | 'bundle', bundle?: string }[]} [all]
 * @property {Order} order
 */

/**
 * @param {Place} place
 * @param {string} group
 * @param {Catalog} catalog
 * @returns {string | undefined}
 */
export function statedBundle(place, group, catalog) {
    const direct = place.bundles?.[group];
    if (direct !== undefined) return direct;
    return place.profile !== undefined ? catalog.profile(place.profile)?.[group] : undefined;
}

/**
 * @param {Place} place
 * @param {string} field
 * @param {Catalog} catalog
 * @returns {{ value: unknown, from: 'override' | 'bundle', bundle?: string } | null}
 */
function statedAt(place, field, catalog) {
    const reads = catalog.schemaOf?.(field)?.reads ?? (value => value);
    if (place.overrides && Object.hasOwn(place.overrides, field)) {
        return { value: reads(place.overrides[field]), from: 'override' };
    }
    const group = catalog.groupOf(field);
    if (group === null) return null;
    const ref = statedBundle(place, group, catalog);
    if (ref === undefined) return null;
    const fields = catalog.bundle(ref, group);
    if (!fields || !Object.hasOwn(fields, field)) return null;
    return { value: reads(fields[field]), from: 'bundle', bundle: ref };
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
 * A place's id in an order: its level's, or a preset's own.
 * @param {Place} place
 */
const orderIdOf = place => (place.level === PRESET_LEVEL && place.id !== undefined ? presetId(place.id) : place.level);

/**
 * @param {Place[]} places
 * @param {Pick<OrderStep, 'order' | 'on'>} step
 * @returns {number[]} the places' indexes in the step's order, skipping places at levels that are off
 */
function placesIn(places, step) {
    const rank = (/** @type {Place} */ place) => step.order.indexOf(orderIdOf(place));
    return places
        .map((place, index) => ({ place, index }))
        .filter(({ place }) => rank(place) !== -1 && step.on[orderIdOf(place)] !== false)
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
 * @param {unknown} stated
 * @returns {Record<string, boolean>}
 */
function switchesFrom(stated) {
    if (!stated || typeof stated !== 'object' || Array.isArray(stated)) return {};
    return Object.fromEntries(Object.entries(stated).filter(([, on]) => typeof on === 'boolean'));
}

/**
 * @param {unknown} stated
 * @returns {ListStatement}
 */
const listOf = stated => (Array.isArray(stated) ? { items: stated } : stated && typeof stated === 'object' ? /** @type {ListStatement} */ (stated) : {});

/**
 * The presets selected along the places, as the union of their `presets` statements, each with the closest place
 * that lists it, the selections of a closer place first.
 * @param {Place[]} places
 * @param {number[]} along
 * @param {Catalog} catalog
 * @returns {{ key: string, by: string }[]}
 */
function presetsSelected(places, along, catalog) {
    const stated = along.flatMap(index => {
        const found = statedAt(places[index], PRESETS, catalog);
        return found ? [{ by: orderIdOf(places[index]), list: listOf(found.value) }] : [];
    });
    const selected = new Set(combineList(stated.map(s => s.list)));
    /** @type {{ key: string, by: string }[]} */
    const out = [];
    for (const { by, list } of stated) {
        for (const key of list.items ?? []) {
            if (typeof key !== 'string' || !selected.delete(key)) continue;
            out.push({ key, by });
        }
    }
    return out;
}

/**
 * `order` with each selected preset it doesn't list put right after the place selecting it, after the presets that
 * place selected before it and theirs.
 * @param {string[]} order
 * @param {{ key: string, by: string }[]} selected
 */
function withPresets(order, selected) {
    const out = [...order];
    /** @type {Map<string, string>} the last id put after each id */
    const last = new Map();
    const lastUnder = (/** @type {string} */ id) => {
        let at = id;
        while (last.has(at)) at = /** @type {string} */ (last.get(at));
        return at;
    };
    for (const { key, by } of selected) {
        const id = presetId(key);
        if (out.includes(id)) continue;
        const after = out.indexOf(lastUnder(by));
        if (after === -1) out.push(id);
        else out.splice(after + 1, 0, id);
        last.set(by, id);
    }
    return out;
}

/**
 * The order a setting is read in: `order/<name>` and `on/<name>` (or a prefix of the name), and the presets `presets`
 * selects, read along the shipped order, then along the order that gives with the presets read too, until it stops
 * changing. A preset the order doesn't list goes right after the place selecting it. An order that comes back without
 * being a fixed point ends the reading at its first repeat.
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
    let step = { order: [...shipped], on: {}, presets: [] };
    const steps = [step];
    const keyOf = (/** @type {OrderStep} */ s) => JSON.stringify([s.order, Object.entries(s.on).sort(), s.presets]);
    const seen = [keyOf(step)];
    for (;;) {
        const read = readOf(step);
        const along = placesIn(read, step);
        const selected = presetsSelected(read, along, catalog);
        /** @type {OrderStep} */
        const next = {
            order: withPresets(orderFrom(firstStated(read, along, orderNames, catalog), shipped), selected),
            on: switchesFrom(firstStated(read, along, onNames, catalog)),
            presets: selected.map(({ key }) => key),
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
 * @param {Place[]} places
 * @param {string} field
 * @param {Catalog} catalog
 * @returns {Resolution}
 */
export function resolveField(places, field, catalog) {
    const schema = catalog.schemaOf?.(field);
    const order = orderOf(places, field, catalog);
    const { read } = order;
    const along = placesIn(read, order);
    const where = (/** @type {number} */ index) => ({ index, level: read[index].level, ...(read[index].id === undefined ? {} : { place: read[index].id }) });
    const all = along.flatMap(index => {
        const stated = statedAt(read[index], field, catalog);
        return stated ? [{ ...stated, ...where(index) }] : [];
    });
    const combine = schema?.combine ?? 'first';
    const fallback = Object.hasOwn(schema ?? {}, 'default')
        ? { value: structuredClone(schema?.default), index: -1, level: 'default', from: /** @type {const} */ ('default') }
        : { value: undefined, index: -1, level: 'none', from: /** @type {const} */ ('none') };
    if (all.length === 0) return { ...fallback, order, ...(combine === 'all' ? { all: [] } : {}) };
    const [closest] = all;
    const top = { index: closest.index, level: closest.level, ...(closest.place === undefined ? {} : { place: closest.place }), from: closest.from, ...(closest.bundle === undefined ? {} : { bundle: closest.bundle }), order };
    const values = all.map(s => s.value);
    const withDefault = fallback.from === 'default' ? [...values, fallback.value] : values;
    if (combine === 'first') return { ...top, value: closest.value };
    if (combine === 'all') return { ...top, value: closest.value, all };
    if (combine === 'merge') return { ...top, value: merged(/** @type {Record<string, unknown>[]} */ (withDefault)) };
    if (combine === 'union') return { ...top, value: combineList(withDefault.map(v => (Array.isArray(v) ? { items: v } : /** @type {ListStatement} */ (v)))) };
    return { ...top, value: combine(withDefault) };
}

/**
 * The bundle of a group the closest place states, along the order of the setting named as the group.
 * @param {Place[]} places
 * @param {string} group
 * @param {Catalog} catalog
 * @returns {{ ref: string, index: number } | null} `index`: in the places read (`Order.read`)
 */
export function statedBundleAlong(places, group, catalog) {
    const order = orderOf(places, group, catalog);
    for (const index of placesIn(order.read, order)) {
        const ref = statedBundle(order.read[index], group, catalog);
        if (ref !== undefined) return { ref, index };
    }
    return null;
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
 * Indexes are in the places read (`Order.read`): the places given, then the presets selected.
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
