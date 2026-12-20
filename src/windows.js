import { FIRST_LAYOUT, fromFlat, fromRegions } from '@st/tabs/server';
import { TYPE } from './library-codes.js';
import { basedOn } from './entity-values.js';
import { entitiesOf, writeJson } from './json-entities.js';

/**
 * Field of the window entity (keyed by home session) holding its `@st/tabs/server` `Stored`.
 * A new shape of `Stored` gets a new field. The first read of a window kept in an older field converts it, writes
 * the new field and deletes every older one. Retired, do not reuse: 'tabs' (unconverted), 'layout' (`FlatForm`),
 * 'areas' (`RegionsForm`).
 */
const TABS_FIELD = 'grid';
/** Older fields, newest first; a window holding several is converted from the newest. */
const OLD_FIELDS = Object.freeze(['areas', 'layout', 'tabs']);

/**
 * @typedef {import('./library-engine.js').LibraryEngine} LibraryEngine
 */

/**
 * @param {LibraryEngine} lib
 * @param {string} home
 * @returns {Promise<import('@st/tabs/server').Stored | null>}
 */
export async function readWindow(lib, home) {
    const entity = await lib.entity(TYPE.window, home);
    const values = entity?.values ?? [];
    const json = (/** @type {string} */ field) => {
        const found = values.find(v => v.field === field)?.json;
        return found === undefined ? null : JSON.parse(found);
    };
    const stored = json(TABS_FIELD);
    if (stored || !entity) return stored;
    const regions = json('areas');
    const flat = regions ? null : json('layout');
    const converted = regions ? fromRegions(regions, FIRST_LAYOUT) : flat ? fromFlat(flat, FIRST_LAYOUT) : null;
    const old = values.filter(v => OLD_FIELDS.includes(v.field));
    if (old.length === 0) return null;
    await lib.serialized(TYPE.window, home, async () => {
        const now = await lib.entity(TYPE.window, home);
        if (!now || now.values.some(v => v.field === TABS_FIELD)) return;
        /** @type {object[]} */
        const records = now.values.filter(v => OLD_FIELDS.includes(v.field)).map(v => ({ kind: 'valueDelete', entity: now.id, field: v.field }));
        if (converted) records.push({ kind: 'jsonValue', entity: now.id, field: TABS_FIELD, json: JSON.stringify(converted) });
        await lib.store.commit(basedOn(now, records));
    });
    return converted;
}

/**
 * @param {LibraryEngine} lib
 * @param {string} home
 * @param {import('@st/tabs/server').Stored} window
 */
export const writeWindow = (lib, home, window) => writeJson(lib, TYPE.window, home, TABS_FIELD, window);

/**
 * @param {LibraryEngine} lib
 * @returns {Promise<string[]>} every window's home session
 */
export async function windowHomes(lib) {
    return (await entitiesOf(lib, TYPE.window)).map(e => e.key);
}
