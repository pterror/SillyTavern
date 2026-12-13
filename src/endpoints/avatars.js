import path from 'node:path';
import fs from 'node:fs';

import express from 'express';
import sanitize from 'sanitize-filename';
import { imageSize } from 'image-size';
import { sync as writeFileAtomicSync } from 'write-file-atomic';

import { tryParse } from '../util.js';
import { getFileNameValidationFunction } from '../middleware/validateFileName.js';
import { requestStore } from '../user-stores.js';
import { avatarPathOf } from '../character-avatars.js';
import { TYPE } from '../library-codes.js';
import { imagesOf, removeImage, setImageCrop, writePersonaImage } from '../image-entities.js';
import { cropOf, normalizeCrop, thumbnailsFor, thumbnailsOf } from '../thumbnail-urls.js';
import { avatarRefString } from '../avatar-refs.js';
import cacheBuster from '../middleware/cacheBuster.js';
import { pageNameStyles } from '../ui-wiring.js';
import { PERSONA_NAME_STYLES } from '../../public/scripts/name-scopes.js';
import { seedKeyHashes } from '../../public/scripts/hash-utils.js';
import { openSettingsDocument } from '../settings-document.js';
import { settingsDocumentOf } from '../settings-documents.js';
import { pageSettings } from '../settings-hash.js';

// The settings paths the page holds personas' records at.
const PERSONA_PATHS = Object.freeze(['power_user.persona_data', 'power_user.personas', 'power_user.persona_descriptions']);

export const router = express.Router();

/**
 * @param {import('express').Request} request
 */
export async function personaImages(request) {
    const { lib } = await requestStore(request);
    const images = (await imagesOf(lib, TYPE.personaImage)).sort((a, b) => Intl.Collator().compare(a.key, b.key));
    /** @type {Record<string, string>} */
    const thumbnails = {};
    /** @type {Record<string, string>} */
    const stills = {};
    /** @type {Record<string, import('../thumbnail-urls.js').Crop>} */
    const crops = {};
    for (const image of images) {
        const urls = thumbnailsOf(image, 'avatar');
        if (urls.thumbnail !== null) thumbnails[image.key] = urls.thumbnail;
        if (urls.thumbnail_still !== null) stills[image.key] = urls.thumbnail_still;
        const crop = cropOf(image);
        if (crop) crops[image.key] = crop;
    }
    const refs = Object.fromEntries(images.map(i => [i.key, avatarRefString(TYPE.personaImage, i.key)]));
    const ids = images.length ? await lib.ids(TYPE.persona, images.map(i => i.key)) : [];
    /** @type {Record<string, string>} */
    const things = {};
    images.forEach((image, i) => {
        if (ids[i] !== null && ids[i] !== undefined) things[image.key] = String(ids[i]);
    });
    const nameStyles = await pageNameStyles(request, PERSONA_NAME_STYLES, Object.values(things));
    return { avatars: images.map(i => i.key), thumbnails, thumbnails_still: stills, crops, refs, things, nameStyles };
}

router.post('/get', async function (request, response) {
    response.send(await personaImages(request));
});

// Personas' records as the page's settings hold them, null for one that's gone, with the hashes of the settings paths
// that hold them.
router.post('/personas', async function (request, response) {
    const avatars = request.body?.avatars;
    if (!Array.isArray(avatars) || avatars.some(a => typeof a !== 'string')) return response.sendStatus(400);
    try {
        await openSettingsDocument(request.user.directories, request.user.profile.handle);
        const document = settingsDocumentOf(request.user.directories);
        if (!document) return response.sendStatus(500);
        const settings = /** @type {Record<string, any>} */ (pageSettings(document.settingsFor({})));
        const data = settings.power_user?.persona_data ?? {};
        /** @type {Record<string, number>} */
        const settingsHashes = {};
        for (const path of PERSONA_PATHS) seedKeyHashes(settingsHashes, settings.power_user?.[path.slice('power_user.'.length)], path);
        return response.send({ records: Object.fromEntries(avatars.map(a => [a, Object.hasOwn(data, a) ? data[a] : null])), settingsHashes });
    } catch (error) {
        console.error('Error reading personas:', error);
        return response.sendStatus(500);
    }
});

router.post('/delete', getFileNameValidationFunction('avatar'), async function (request, response) {
    if (!request.body) return response.sendStatus(400);

    if (request.body.avatar !== sanitize(request.body.avatar)) {
        console.error('Malicious avatar name prevented');
        return response.sendStatus(403);
    }

    const file = sanitize(request.body.avatar);
    const fileName = path.join(request.user.directories.avatars, file);
    const { lib } = await requestStore(request);
    const removed = await removeImage(lib, TYPE.personaImage, file);
    if (fs.existsSync(fileName)) {
        fs.unlinkSync(fileName);
        return response.send({ result: 'ok' });
    }
    return removed ? response.send({ result: 'ok' }) : response.sendStatus(404);
});

router.post('/crop', getFileNameValidationFunction('avatar'), async function (request, response) {
    const file = request.body?.avatar;
    if (typeof file !== 'string' || !file || file !== sanitize(file)) return response.sendStatus(400);
    try {
        const { lib } = await requestStore(request);
        const crop = normalizeCrop(request.body.crop);
        if (!await setImageCrop(lib, TYPE.personaImage, file, crop)) return response.sendStatus(404);
        return response.send({ ...thumbnailsOf(await lib.entity(TYPE.personaImage, file), 'avatar'), crop });
    } catch (error) {
        console.error('Error cropping a persona image:', error);
        return response.sendStatus(500);
    }
});

/**
 * @param {import('express').Request} request
 * @param {string} filename
 * @param {Buffer} image
 * @param {import('../thumbnail-urls.js').Crop | null} crop
 */
async function savePersonaImage(request, filename, image, crop) {
    const size = imageSize(image);
    if (!size.width || !size.height) throw new Error('Not an image');
    writeFileAtomicSync(path.join(request.user.directories.avatars, filename), image);
    const metadata = await writePersonaImage((await requestStore(request)).lib, filename, image, crop);
    return thumbnailsFor(metadata, 'avatar', crop);
}

router.post('/from-character', getFileNameValidationFunction('overwrite_name'), async (request, response) => {
    const { avatar, overwrite_name: overwriteName } = request.body ?? {};
    if (typeof avatar !== 'string' || !avatar || avatar !== sanitize(avatar) || typeof overwriteName !== 'string' || !overwriteName) {
        return response.sendStatus(400);
    }
    const { lib } = await requestStore(request);
    const cardPath = await avatarPathOf(lib, request.user.directories, avatar);
    if (cardPath === null) return response.sendStatus(404);

    try {
        const image = await fs.promises.readFile(cardPath);
        const crop = cropOf(await lib.entity(TYPE.character, avatar));
        const filename = sanitize(overwriteName);
        cacheBuster.bust(request, response);
        const savedImage = await savePersonaImage(request, filename, image, crop);
        return response.send({ path: filename, ...savedImage, ref: avatarRefString(TYPE.personaImage, filename) });
    } catch (err) {
        console.error('Error making a persona image from a character:', err);
        return response.status(400).send('Is not a valid image');
    }
});

router.post('/upload', getFileNameValidationFunction('overwrite_name'), async (request, response) => {
    if (!request.file) return response.sendStatus(400);

    try {
        const pathToUpload = path.join(request.file.destination, request.file.filename);
        const crop = normalizeCrop(tryParse(request.query.crop));
        const image = await fs.promises.readFile(pathToUpload);

        if (request.body.overwrite_name) cacheBuster.bust(request, response);

        const filename = sanitize(request.body.overwrite_name || `${Date.now()}.png`);
        const savedImage = await savePersonaImage(request, filename, image, crop);
        fs.unlinkSync(pathToUpload);
        return response.send({ path: filename, ...savedImage, ref: avatarRefString(TYPE.personaImage, filename) });
    } catch (err) {
        console.error('Error uploading user avatar:', err);
        return response.status(400).send('Is not a valid image');
    }
});
