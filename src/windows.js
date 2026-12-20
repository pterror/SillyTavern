import { FIRST_LAYOUT, fromFlat, fromRegions } from '@st/tabs/server';
import { TYPE } from './library-codes.js';
import { entitiesOf, writeJson } from './json-entities.js';

/**
 * Field of the window entity (keyed by home session) holding its `@st/tabs/server` `Stored`.
 * A new shape of `Stored` gets a new field, and the read converts the newest older field found; the older fields stay
 * as they are. Retired, do not reuse: 'tabs' (unconverted), 'layout' (`FlatForm`), 'areas' (`RegionsForm`).
 */
const TABS_FIELD = 'grid';

/**
 * @typedef {import('./library-engine.js').LibraryEngine} LibraryEngine
 */

/**
 * @param {LibraryEngine} lib
 * @param {string} home
 * @returns {Promise<import('@st/tabs/server').Stored | null>}
 */
export async function readWindow(lib, home) {
    const values = (await lib.entity(TYPE.window, home))?.values ?? [];
    const json = (/** @type {string} */ field) => {
        const found = values.find(v => v.field === field)?.json;
        return found === undefined ? null : JSON.parse(found);
    };
    const stored = json(TABS_FIELD);
    if (stored) return stored;
    const regions = json('areas');
    if (regions) return fromRegions(regions, FIRST_LAYOUT);
    const flat = json('layout');
    return flat ? fromFlat(flat, FIRST_LAYOUT) : null;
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
