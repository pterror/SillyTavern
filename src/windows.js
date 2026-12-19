import { TYPE } from './library-codes.js';
import { entitiesOf, readJson, writeJson } from './json-entities.js';

/**
 * Field of the window entity (keyed by home session) holding its `@st/tabs/server` `Stored`.
 * Bump the field name when `Stored` changes shape; windows under an old name are not read and start empty.
 * Retired, do not reuse: 'tabs', 'layout'.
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
