import { TYPE } from './library-codes.js';
import { lastUsedTab } from './tab-use.js';

const PAGE = 500;

/**
 * Source session for a new window: the last used tab (`useTab`: started or acted for the user), else, in stores
 * without that record yet, the newest tab with statements.
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @returns {Promise<string | null>}
 */
export async function startSource(lib) {
    const used = await lastUsedTab(lib);
    if (used !== null) return used;
    /** @type {string | null} */
    let newest = null;
    /** @type {string | null} */
    let after = null;
    for (;;) {
        const { entities, more } = await lib.store.libraryOfType(TYPE.tabView, after, PAGE);
        if (entities.length === 0) break;
        newest = entities[entities.length - 1].key;
        if (!more) break;
        after = newest;
    }
    return newest;
}
