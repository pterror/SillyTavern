import path from 'node:path';

import sanitize from 'sanitize-filename';
import { userStore } from '../user-stores.js';

/**
 * World info lives in the user's store (`lib.books`, src/world-info-engine.js). Upstream's format is imported via
 * importWorldInfoFromRaw().
 */

/**
 * @param {import('../users.js').UserDirectoryList} directories
 * @param {string} desiredName
 * @param {string} fileContents
 * @param {import('../world-info-engine.js').Actor | null} [actor]
 * @returns {Promise<{ book: bigint, name: string }>}
 */
export async function importWorldInfoFromRaw(directories, desiredName, fileContents, actor = null) {
    const filename = `${path.parse(sanitize(desiredName)).name}.json`;

    const worldContent = JSON.parse(fileContents);
    if (!('entries' in worldContent)) {
        throw new Error('File must contain a world info entries list');
    }

    const worldName = path.parse(filename).name;

    if (!worldName) {
        throw new Error('World file must have a name');
    }

    const { book } = await (await userStore(directories)).lib.books.create(worldName, worldContent, actor);
    return { book, name: worldName };
}
