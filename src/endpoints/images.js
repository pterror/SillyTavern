import fs from 'node:fs';
import path from 'node:path';

import sanitize from 'sanitize-filename';
import writeFileAtomic from 'write-file-atomic';

import { clientRelativePath, removeFileExtension } from '../util.js';
import { writeUserImage } from '../image-entities.js';
import { userImageUrl } from '../user-image-path.js';

const IMAGE_FORMATS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'apng', 'bmp', 'avif']);

/**
 * Ensure the directory for the provided file path exists.
 * If not, it will recursively create the directory.
 *
 * @param {string} filePath - The full path of the file for which the directory should be ensured.
 */
function ensureDirectoryExistence(filePath) {
    const dirname = path.dirname(filePath);
    if (fs.existsSync(dirname)) {
        return true;
    }
    ensureDirectoryExistence(dirname);
    fs.mkdirSync(dirname);
}

/**
 * @param {import('../users.js').UserDirectoryList} directories
 * @param {object} lib
 * @param {{ buffer: Buffer, format: string, subFolder?: string, filename?: string }} image
 * @returns {Promise<{ path: string, metadata: object | null }>}
 */
export async function saveUserImageFile(directories, lib, { buffer, format, subFolder, filename }) {
    const name = filename ? `${removeFileExtension(filename)}.${format}` : `${Date.now()}.${format}`;
    const pathToNewFile = subFolder
        ? path.join(directories.userImages, sanitize(subFolder), sanitize(name))
        : path.join(directories.userImages, sanitize(name));
    ensureDirectoryExistence(pathToNewFile);
    await writeFileAtomic(pathToNewFile, new Uint8Array(buffer));
    const relative = clientRelativePath(directories.root, pathToNewFile);
    if (!IMAGE_FORMATS.has(String(format).toLowerCase())) return { path: userImageUrl(relative), metadata: null };
    return { path: userImageUrl(relative), metadata: await writeUserImage(lib, relative, buffer, null) };
}
