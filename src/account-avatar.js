import fs from 'node:fs';
import path from 'node:path';

import storage from 'node-persist';
import sanitize from 'sanitize-filename';
import { imageSize } from 'image-size';
import writeFileAtomic from 'write-file-atomic';

import { TYPE } from './library-codes.js';
import { imagesOf, removeImage, setImageCrop, writeAccountImage } from './image-entities.js';
import { cropOf, thumbnailsOf } from './thumbnail-urls.js';
import { userStore } from './user-stores.js';
import { getUserDirectories, toAvatarKey, toKey } from './users.js';
import { readAllSettings } from './settings-store.js';
import { originalNamed, sendThumbnail } from './endpoints/thumbnails.js';

const DEFAULT_AVATAR = '/img/default-user.png';
const FILE = 'account-avatar';

/**
 * @typedef {import('./entity-values.js').StoredEntity} StoredEntity
 * @typedef {{ avatar: string, avatar_crop: import('./thumbnail-urls.js').Crop | null, avatar_custom: boolean }} AccountAvatarView
 */

/** @type {Map<string, Promise<unknown>>} */
const changing = new Map();

/**
 * Serializes avatar changes per `handle`.
 * @template T
 * @param {string} handle
 * @param {() => Promise<T>} change
 * @returns {Promise<T>}
 */
function serialized(handle, change) {
    const run = (changing.get(handle) ?? Promise.resolve()).then(change, change);
    const settled = run.catch(() => {});
    changing.set(handle, settled);
    settled.then(() => {
        if (changing.get(handle) === settled) changing.delete(handle);
    });
    return run;
}

/**
 * @param {string} handle
 */
function avatarRoute(handle) {
    return `/api/users/avatar/${encodeURIComponent(handle)}/`;
}

/**
 * @param {string} handle
 */
async function accountLib(handle) {
    const directories = getUserDirectories(handle);
    return { directories, lib: (await userStore(directories, handle)).lib };
}

/**
 * Replaces the account image with `image`, uncropped; null removes it.
 * @param {string} handle
 * @param {Buffer | null} image
 */
export function setAccountAvatar(handle, image) {
    return serialized(handle, () => replace(handle, image));
}

/**
 * @param {string} handle
 * @param {Buffer | null} image
 */
async function replace(handle, image) {
    const { directories, lib } = await accountLib(handle);
    let file = null;
    if (image !== null) {
        const { type } = imageSize(image);
        if (!type) throw new Error('Not an image');
        file = `${FILE}.${type}`;
        await writeFileAtomic(path.join(directories.user, file), image);
        await writeAccountImage(lib, file, image);
    }
    for (const old of await imagesOf(lib, TYPE.accountImage)) {
        if (old.key === file) continue;
        await removeImage(lib, TYPE.accountImage, old.key);
        await fs.promises.rm(path.join(directories.user, old.key), { force: true });
    }
    await storage.removeItem(toAvatarKey(handle));
}

/**
 * Migrates a legacy avatar (a cropped data URL in node-persist) to the account image, uncropped.
 * @param {string} handle
 */
function adoptStoredDataUrl(handle) {
    return serialized(handle, async () => {
        const stored = await storage.getItem(toAvatarKey(handle));
        const match = typeof stored === 'string' ? /^data:image\/[^;,]+;base64,(.+)$/s.exec(stored) : null;
        if (!match) return;
        try {
            await replace(handle, Buffer.from(match[1], 'base64'));
        } catch (error) {
            console.warn(`[accounts] cannot migrate avatar of ${handle}:`, error);
        }
    });
}

/**
 * The account image with its crop, else the default persona's image uncropped (a persona's crop applies only to the
 * persona thumbnail).
 * @param {string} handle
 * @returns {Promise<{ directories: import('./users.js').UserDirectoryList, entity: StoredEntity, crop: import('./thumbnail-urls.js').Crop | null, custom: boolean } | null>}
 */
async function shownImage(handle) {
    await adoptStoredDataUrl(handle);
    const { directories, lib } = await accountLib(handle);
    const [own] = await imagesOf(lib, TYPE.accountImage);
    if (own) return { directories, entity: own, crop: cropOf(own), custom: true };
    const { openSettingsDocument } = await import('./settings-document.js');
    await openSettingsDocument(directories, handle);
    const settings = readAllSettings(directories);
    const persona = settings?.persona;
    if (typeof persona !== 'string' || !persona) return null;
    const entity = await lib.entity(TYPE.personaImage, sanitize(persona));
    return entity ? { directories, entity, crop: null, custom: false } : null;
}

/**
 * @param {string} handle
 * @returns {Promise<AccountAvatarView>}
 */
export async function accountAvatar(handle) {
    try {
        const shown = await shownImage(handle);
        if (!shown) return { avatar: DEFAULT_AVATAR, avatar_crop: null, avatar_custom: false };
        return {
            avatar: thumbnailsOf(shown.entity, 'square', shown.crop, avatarRoute(handle)).thumbnail ?? DEFAULT_AVATAR,
            avatar_crop: shown.crop,
            avatar_custom: shown.custom,
        };
    } catch (error) {
        console.warn(`[accounts] cannot read avatar of ${handle}:`, error);
        return { avatar: DEFAULT_AVATAR, avatar_crop: null, avatar_custom: false };
    }
}

/**
 * @param {string} handle
 * @param {import('./thumbnail-urls.js').Crop | null} crop
 * @returns {Promise<boolean>} false when the account has no image of its own
 */
export function setAccountAvatarCrop(handle, crop) {
    return serialized(handle, async () => {
        const { lib } = await accountLib(handle);
        const [own] = await imagesOf(lib, TYPE.accountImage);
        return own ? setImageCrop(lib, TYPE.accountImage, own.key, crop) : false;
    });
}

/**
 * @param {string} handle
 * @returns {Promise<string | null>} path of the uploaded account image
 */
export async function accountAvatarOriginal(handle) {
    await adoptStoredDataUrl(handle);
    const { directories, lib } = await accountLib(handle);
    const [own] = await imagesOf(lib, TYPE.accountImage);
    return own ? path.join(directories.user, own.key) : null;
}

/**
 * 404 unless `name` is a thumbnail name from `accountAvatar`.
 * @param {import('express').Response} response
 * @param {string} handle
 * @param {string} name
 */
export async function sendAccountAvatar(response, handle, name) {
    const shown = await storage.getItem(toKey(handle)) ? await shownImage(handle) : null;
    if (!shown) return response.sendStatus(404);
    const names = thumbnailsOf(shown.entity, 'square', shown.crop, '');
    if (name !== names.thumbnail && name !== names.thumbnail_still) return response.sendStatus(404);
    return sendThumbnail(response, shown.directories, name, thumbnailRequest => originalNamed(shown.directories, shown.entity, thumbnailRequest));
}
