import { TYPE } from './library-codes.js';
import { lastUsedTab } from './tab-use.js';

const PAGE = 500;

/**
 * The session a new window starts from: the window used last (`useTab`: started, or asking for something on its
 * user's behalf), else, in a store that has no such record yet, the newest tab that states anything.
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
