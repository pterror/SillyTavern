import fs from 'node:fs';
import path from 'node:path';

import { removeImage } from './image-entities.js';
import { TYPE } from './library-codes.js';
import { userImageFile, userImageUrl } from './user-image-path.js';
import { isPathUnderParent } from './util.js';

/**
 * JSON list of files that messages deleted for good had, as paths from the user's folder. They are deleted unless something
 * still uses them; until then they are listed here, so that a stop in between leaves none behind.
 */
const LEFT_META = 'files_left';

/**
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @returns {Promise<string[]>}
 */
async function filesLeft(lib) {
    const [json] = await lib.store.meta([LEFT_META]);
    return typeof json === 'string' ? JSON.parse(json) : [];
}

const leftRecord = (/** @type {string[]} */ files) => ({ kind: 'metaValue', key: LEFT_META, json: JSON.stringify(files) });

/**
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {{ histories: bigint[], messages: bigint[] }} erased `messages`: first ones of lines
 * @returns {Promise<object[]>} records to commit with those that erase these, so that `removeUnusedFiles` looks at their files
 */
export async function filesLeftBy(lib, erased) {
    /** @type {string[]} */
    const files = await lib.store.chatQuery('filesNamed', erased);
    return files.length === 0 ? [] : [leftRecord([...new Set([...await filesLeft(lib), ...files])])];
}

/**
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {string} file
 * @returns {string | null} null if it isn't inside the folder it says
 */
function pathOf(directories, file) {
    if (file.startsWith('user/images/')) return userImageFile(directories, userImageUrl(file));
    const target = path.join(directories.root, file);
    return isPathUnderParent(directories.files, target) ? target : null;
}

/**
 * Deletes the files of erased messages that nothing names any more.
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {import('./users.js').UserDirectoryList} directories
 */
export async function removeUnusedFiles(lib, directories) {
    const files = await filesLeft(lib);
    if (files.length === 0) return;
    const used = new Set(await lib.store.chatQuery('filesStillNamed', { files }));
    const banked = await lib.ids(TYPE.dataBankFile, files.flatMap(file => [file, `/${file}`]));
    for (const [i, file] of files.entries()) {
        if (used.has(file) || banked[2 * i] !== null || banked[2 * i + 1] !== null) continue;
        const target = pathOf(directories, file);
        if (target === null) continue;
        await removeImage(lib, TYPE.userImage, file);
        await fs.promises.rm(target, { force: true });
    }
    await lib.store.commit([leftRecord([])]);
}
