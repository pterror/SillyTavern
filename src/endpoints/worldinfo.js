import path from 'node:path';

import express from 'express';
import sanitize from 'sanitize-filename';
import { linkedBooks } from '../character-links.js';
import { TYPE } from '../library-codes.js';
import { requestStore, storeRoute, userStore } from '../user-stores.js';

/**
 * World info lives in the user's store (`lib.books`, src/world-info-engine.js). Upstream's format is imported via
 * importWorldInfoFromRaw().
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
    const [character] = await lib.ids(TYPE.character, [`${characterAvatar}.png`]);
    const own = linkedBooks(character === null ? null : await lib.character(character));
    const found = await Promise.all(requested.map(name => lib.books.find(name, own)));
    const unknownBooks = requested.filter((_, i) => !found[i]);
    if (unknownBooks.length > 0) {
        return response.status(404).send({ result: 'error', error: 'Unknown World(s)', unknownBooks });
    }

    if (character === null || await lib.extraLinks(character, op, found.flatMap(book => (book ? [book.id] : []))) === null) {
        console.warn(`[additional-books] character not found: ${characterAvatar}.png`);
        return response.status(404).send({ result: 'error', error: 'Unknown character', unknownCharacter: characterAvatar });
    }
    return response.send({ result: 'ok', extraBooks: await lib.extraBookNames(character) });
}));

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
