import path from 'node:path';

import express from 'express';
import sanitize from 'sanitize-filename';
import { requestStore, storeRoute, userStore } from '../user-stores.js';

/**
 * World info is stored in the user's engine store (`lib.books`, `src/world-info-engine.js`); a book is found by the
 * stem of the file its name would have had (`bookKey()`). Upstream's format comes in through importWorldInfoFromRaw().
 */

export const router = express.Router();

router.post('/additional-books', storeRoute('changing a character\'s additional World Info', async (request, response) => {
    const { characterAvatar, op, books } = request.body ?? {};
    if (typeof characterAvatar !== 'string' || !characterAvatar) {
        return response.status(400).send({ result: 'error', error: 'characterAvatar is required' });
    }
    if (!['add', 'remove', 'set'].includes(op)) {
        return response.status(400).send({ result: 'error', error: 'op must be one of: add, remove, set' });
    }
    const requested = [...new Set((Array.isArray(books) ? books : [books]).filter(b => typeof b === 'string' && b))];
    if (op !== 'remove' && requested.length === 0) {
        return response.status(400).send({ result: 'error', error: 'books must be a non-empty string or array of strings' });
    }

    const { lib } = await requestStore(request);
    const unknownBooks = [];
    for (const name of requested) {
        if (!(await lib.books.exists(name))) unknownBooks.push(name);
    }
    if (unknownBooks.length > 0) {
        return response.status(404).send({ result: 'error', error: 'Unknown World(s)', unknownBooks });
    }

    const extraBooks = await lib.extraLinks(`${characterAvatar}.png`, op, requested);
    if (extraBooks === null) {
        console.warn(`[additional-books] no character ${characterAvatar}.png: nothing written`);
        return response.status(404).send({ result: 'error', error: 'Unknown character', unknownCharacter: characterAvatar });
    }
    return response.send({ result: 'ok', extraBooks });
}));

/**
 * @param {import('../users.js').UserDirectoryList} directories
 * @param {string} desiredName
 * @param {string} fileContents
 * @param {import('../world-info-engine.js').Actor | null} [actor]
 * @returns {Promise<string | null>}
 */
export async function importWorldInfoFromRaw(directories, desiredName, fileContents, actor = null) {
    return (await importWorldInfo(directories, desiredName, fileContents, actor))?.name ?? null;
}

/**
 * @param {any} directories
 * @param {string} desiredName
 * @param {string} fileContents
 * @param {import('../world-info-engine.js').Actor | null} [actor]
 * @returns {Promise<{ name: string, unreachableLoops: import('../world-info-engine.js').UnreachableLoop[] } | null>}
 */
async function importWorldInfo(directories, desiredName, fileContents, actor = null) {
    const filename = `${path.parse(sanitize(desiredName)).name}.json`;

    const worldContent = JSON.parse(fileContents);
    if (!('entries' in worldContent)) {
        throw new Error('File must contain a world info entries list');
    }

    const worldName = path.parse(filename).name;

    if (!worldName) {
        throw new Error('World file must have a name');
    }

    const written = await (await userStore(directories)).lib.books.write(worldName, worldContent, actor);
    return written === 'card copy' ? null : { name: worldName, unreachableLoops: written.unreachableLoops };
}
