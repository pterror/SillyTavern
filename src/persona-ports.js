import fs from 'node:fs';
import path from 'node:path';

import sanitize from 'sanitize-filename';
import { imageSize } from 'image-size';
import writeFileAtomic from 'write-file-atomic';

import { TYPE } from './library-codes.js';
import { userStore } from './user-stores.js';
import { avatarPathOf } from './character-avatars.js';
import { imagesOf, removeImage, setImageCrop, writePersonaImage } from './image-entities.js';
import { cropOf, normalizeCrop, thumbnailsOf } from './thumbnail-urls.js';
import { openSettingsDocument } from './settings-document.js';
import { settingsDocumentOf } from './settings-documents.js';
import { serverDirectory } from './server-directory.js';
import { readCatalog } from './settings-model/model-store.js';
import { CHOICE, readChoices } from './settings-model/book-choices.js';

const DEFAULT_IMAGE = path.join(serverDirectory, 'public/img/user-default.png');
const PAGE = 500;

/** @typedef {import('@st/server-ui').User} User */

/**
 * @param {User} user
 * @returns {import('./users.js').UserDirectoryList}
 */
const directoriesOf = user => /** @type {any} */ (user.directories);

/** @param {User} user */
const storeOf = user => userStore(directoriesOf(user), user.handle);

/** @param {User} user */
async function documentOf(user) {
    await openSettingsDocument(directoriesOf(user), user.handle);
    const document = settingsDocumentOf(directoriesOf(user));
    if (!document) throw new Error(`The settings of ${user.handle} aren't open`);
    return document;
}

/**
 * Writes a persona's image and its record of the image, cropped as `crop` says.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {string} avatar
 * @param {Buffer} image
 * @param {import('./thumbnail-urls.js').Crop | null} crop
 */
export async function savePersonaImage(directories, lib, avatar, image, crop) {
    const size = imageSize(image);
    if (!size.width || !size.height) throw new Error('Not an image');
    await writeFileAtomic(path.join(directories.avatars, avatar), image);
    return writePersonaImage(lib, avatar, image, crop);
}

/**
 * An avatar no persona image has yet.
 * @param {import('./users.js').UserDirectoryList} directories
 */
function newAvatar(directories) {
    for (let at = Date.now(); ; at++) {
        const avatar = `${at}.png`;
        if (!fs.existsSync(path.join(directories.avatars, avatar))) return avatar;
    }
}

/**
 * @param {object} o
 * @param {import('@st/personas/server').Ports['inUse']} o.inUse
 * @param {import('@st/personas/server').Ports['options']} o.options
 * @param {import('@st/personas/server').Ports['range']} o.range
 * @param {import('@st/personas/server').Ports['nameStylesOf']} o.nameStylesOf
 * @param {import('@st/personas/server').Ports['filledNames']} o.filledNames
 * @returns {import('@st/personas/server').Ports}
 */
export function personaPorts({ inUse, options, range, nameStylesOf, filledNames }) {
    return {
        async personas(user) {
            const { lib } = await storeOf(user);
            /** @type {import('./settings-model/entity-draft.js').EntityDraft[]} */
            const personas = [];
            for (let after = null; ;) {
                const page = await readCatalog(lib, TYPE.persona, { after, limit: PAGE });
                personas.push(...page.drafts);
                if (!page.more) break;
                after = page.last;
            }
            const ids = personas.length ? await lib.ids(TYPE.persona, personas.map(p => p.key)) : [];
            const choices = await readChoices(lib, ids.filter(id => id !== null && id !== undefined));
            return personas.flatMap((persona, i) => {
                const id = ids[i];
                if (id === null || id === undefined) return [];
                const values = /** @type {Record<string, any>} */ (persona.values);
                return [{
                    avatar: persona.key,
                    thing: String(id),
                    record: {
                        ...values,
                        name: typeof values.name === 'string' ? values.name : '',
                        title: typeof values.title === 'string' ? values.title : '',
                        description: typeof values.description === 'string' ? values.description : '',
                        position: typeof values.position === 'number' ? values.position : 0,
                        depth: typeof values.depth === 'number' ? values.depth : 2,
                        role: typeof values.role === 'number' ? values.role : 0,
                        lorebook: choices.get(id)?.get(CHOICE.lorebook)?.[0] ?? '',
                    },
                }];
            });
        },
        async write(context, change) {
            const document = await documentOf(context.user);
            await document.writePersonas(change, { user: context.user.handle, session: context.session });
        },
        images: {
            async list(user) {
                const { lib } = await storeOf(user);
                /** @type {Record<string, import('@st/personas/server').Image>} */
                const out = {};
                for (const image of await imagesOf(lib, TYPE.personaImage)) {
                    const urls = thumbnailsOf(image, 'avatar');
                    const url = `User Avatars/${encodeURIComponent(image.key)}`;
                    out[image.key] = { url, thumbnail: urls.thumbnail ?? url, crop: cropOf(image) };
                }
                return out;
            },
            async save(user, upload, avatar) {
                const directories = directoriesOf(user);
                const to = avatar ?? newAvatar(directories);
                const { lib } = await storeOf(user);
                await savePersonaImage(directories, lib, to, await fs.promises.readFile(upload.path), null);
                return to;
            },
            async copy(user, from, to) {
                const directories = directoriesOf(user);
                const avatar = to === null ? newAvatar(directories) : sanitize(to);
                const source = from === null ? DEFAULT_IMAGE : path.join(directories.avatars, sanitize(from));
                const { lib } = await storeOf(user);
                const crop = from === null ? null : cropOf(await lib.entity(TYPE.personaImage, from));
                await savePersonaImage(directories, lib, avatar, await fs.promises.readFile(source), crop);
                return avatar;
            },
            async fromCharacter(user, character, to) {
                const directories = directoriesOf(user);
                const { lib } = await storeOf(user);
                const card = await avatarPathOf(lib, directories, character);
                if (card === null) return false;
                const crop = cropOf(await lib.entity(TYPE.character, character));
                await savePersonaImage(directories, lib, sanitize(to), await fs.promises.readFile(card), crop);
                return true;
            },
            async remove(user, avatar) {
                const directories = directoriesOf(user);
                const { lib } = await storeOf(user);
                await removeImage(lib, TYPE.personaImage, avatar);
                await fs.promises.rm(path.join(directories.avatars, sanitize(avatar)), { force: true });
            },
            async crop(user, avatar, crop) {
                const { lib } = await storeOf(user);
                return setImageCrop(lib, TYPE.personaImage, avatar, normalizeCrop(crop));
            },
        },
        async characterName(user, character) {
            const store = await storeOf(user);
            return (await store.people.byAvatar([character])).get(character)?.name ?? null;
        },
        inUse,
        options,
        filledNames,
        async username(user) {
            const name = (await documentOf(user)).model().statements.username;
            return typeof name === 'string' && name !== '' ? name : null;
        },
        range,
        nameStylesOf,
    };
}
