import fs from 'node:fs';

import { HASH } from './library-codes.js';
import { animatedHash, stillHash } from './image-identity.js';
import { cropOf, hashHex, thumbnailsFor } from './thumbnail-urls.js';

/** @typedef {import('./library-engine.js').LibraryEngine} LibraryEngine */

/**
 * JSON `{ [avatar]: DeletedPicture }`: the image files of deleted characters. They stay in the characters' directory, where
 * a file no character has is otherwise a card the user put there.
 */
const PICTURES_META = 'deleted_pictures';

/**
 * @typedef {object} DeletedPicture
 * @property {string} id the character's
 * @property {boolean} keep chats that stay go on showing it
 * @property {[size: number, mtimeMs: number]} file as it was when the character was deleted
 * @property {string} still `HASH.avatarIdentity` as hex, since the character's own values go when the bin is emptied
 * @property {string | null} animated `HASH.animated`
 * @property {import('./thumbnail-urls.js').Crop | null} crop
 */

/**
 * @param {LibraryEngine} lib
 * @returns {Promise<Record<string, DeletedPicture>>}
 */
export async function deletedPictures(lib) {
    const [json] = await lib.store.meta([PICTURES_META]);
    return typeof json === 'string' ? JSON.parse(json) : {};
}

export const picturesRecord = (/** @type {Record<string, DeletedPicture>} */ pictures) => ({ kind: 'metaValue', key: PICTURES_META, json: JSON.stringify(pictures) });

/**
 * @param {{ id: bigint, hashes?: { which: number, hash: Buffer }[], damaged?: object }} character read with `CROP_FIELDS`
 * @param {string} file
 * @param {boolean} keep
 * @returns {Promise<DeletedPicture | null>} null if there is no file
 */
export async function deletedPicture(character, file, keep) {
    const stat = await fs.promises.stat(file).catch(() => null);
    if (stat === null) return null;
    let [still, animated] = [hashHex(character, HASH.avatarIdentity), hashHex(character, HASH.animated)];
    if (still === null) {
        const image = await fs.promises.readFile(file);
        [still, animated] = [stillHash(image), animatedHash(image)];
    }
    return { id: String(character.id), keep, file: [stat.size, stat.mtimeMs], still, animated, crop: cropOf(character) };
}

/**
 * @param {DeletedPicture | undefined} picture
 * @param {{ size: number, mtimeMs: number }} file
 * @returns {boolean} whether `file` is that picture and not a card put there since
 */
export const isDeletedPicture = (picture, { size, mtimeMs }) => picture !== undefined && picture.file[0] === size && picture.file[1] === mtimeMs;

/**
 * @param {Record<string, DeletedPicture>} pictures
 * @param {string} avatar
 * @param {bigint} id a deleted character
 * @returns {import('./thumbnail-urls.js').Thumbnails | null} what chats that stay show of it; null if its picture isn't known
 */
export function thumbnailsOfDeleted(pictures, avatar, id) {
    const picture = pictures[avatar];
    if (picture?.id !== String(id)) return null;
    return picture.keep ? thumbnailsFor(picture, 'avatar', picture.crop) : { thumbnail: null, thumbnail_still: null };
}
