import express from 'express';

import { requestStore } from '../user-stores.js';
import { TYPE } from '../library-codes.js';
import { imagesOf } from '../image-entities.js';
import { cropOf, thumbnailsOf } from '../thumbnail-urls.js';
import { avatarRefString } from '../avatar-refs.js';
import { pageNameStyles } from '../ui-wiring.js';
import { PERSONA_NAME_STYLES } from '../../public/scripts/name-scopes.js';

export const router = express.Router();

/**
 * @param {import('express').Request} request
 */
async function personaImages(request) {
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

