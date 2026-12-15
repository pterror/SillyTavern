import { TYPE } from './library-codes.js';
import { entitiesOf, readJson, writeJson } from './json-entities.js';

/**
 * The field holding a window's tabs (`@st/tabs/server` `Stored`), on the window's entity keyed by its home session.
 * A new form of `Stored` gets a new field: a window kept in an older one is no longer read, and starts afresh.
 * Retired, never to be reused: 'tabs', 'layout'.
 */
const TABS_FIELD = 'areas';

/**
 * @typedef {import('./library-engine.js').LibraryEngine} LibraryEngine
 */

/**
 * @param {LibraryEngine} lib
 * @param {string} home
 * @returns {Promise<import('@st/tabs/server').Stored | null>}
 */
export const readWindow = (lib, home) => readJson(lib, TYPE.window, home, TABS_FIELD);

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
