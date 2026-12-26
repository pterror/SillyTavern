import { characterBasename, isCharacterFilename, characterImageExtensions } from '../../public/scripts/character-filename.js';
import path from 'node:path';
import fs from 'node:fs';
import { promises as fsPromises } from 'node:fs';
import { Buffer } from 'node:buffer';
import crypto from 'node:crypto';

import express from 'express';
import sanitize from 'sanitize-filename';
import { sync as writeFileAtomicSync } from 'write-file-atomic';
import yaml from 'yaml';
import { cardImage, PNG_SIGNATURE } from '../card-image.js';
import storage from 'node-persist';

import { humanizedDateTime, tryParse, getConfigValue, mutateJsonString, clientRelativePath, getUniqueName, sanitizeSafeCharacterReplacements, getArrayBufferSlice, uuidv7 } from '../util.js';
import { TavernCardValidator } from '../validator/TavernCardValidator.js';
import { importFailure, NO_CARD_DATA } from '../character-import-error.js';
import { cardExtension, nativeCardMime, parse, writeInFormat } from '../character-card-parser.js';
import { getCharaCardV2, convertToV2, readFromV2, unsetPrivateFields, omitInstallLocalFields, withV2FieldsOnTop } from '../character-card-normalize.js';
import { cropOf, normalizeCrop } from '../thumbnail-urls.js';
import { importRisuSprites } from '../card-import-extras.js';
import { ByafParser } from '../byaf.js';
import { CharXParser, persistCharXAssets } from '../charx.js';
import { setAtPath } from '../../public/scripts/hash-utils.js';
import { sentDamaged } from '../damaged.js';
import { applyGreetingsModelToCard } from '../greeting-list.js';
import { defaultPositionOf, greetingOperation, hashGreetingText } from '../greeting-ops.js';
import { relinkCardFirstMessages } from '../relink-card-first-messages.js';
import { requestStore, userStore } from '../user-stores.js';
import { HASH, listsOf, TYPE } from '../library-engine.js';
import { characterLinks } from '../character-links.js';
import { PLACE_FIELD } from '../settings-places.js';
import { deletedPictures, isDeletedPicture } from '../deleted-pictures.js';
import { avatarFile, avatarImage, avatarPathOf, repairAvatarExtension, inAvatarLane, linkWithAvatar, writeWithAvatar } from '../character-avatars.js';
import { writeUserImage } from '../image-entities.js';
import { SESSION_HEADER, sessionHeaderOf } from '../request-session.js';
import { idIn, settingsContextOf } from '../settings-reads.js';
import { readReasoningFormat, splitImportedReasoning } from '../reply-reasoning.js';
import { importUpstreamChat } from '../upstream-chat.js';

const useDiskCache = !!getConfigValue('performance.useDiskCache', true, 'boolean');

class DiskCache {
    /**
     * @type {string}
     * @readonly
     */
    static DIRECTORY = 'characters';

    /** @type {import('node-persist').LocalStorage} */
    #instance;

    /**
     * Path to the cache directory.
     * @returns {string}
     */
    get cachePath() {
        return path.join(globalThis.DATA_ROOT, '_cache', DiskCache.DIRECTORY);
    }

    /**
     * Returns the list of hashed keys in the cache.
     * @returns {string[]}
     */
    get hashedKeys() {
        return fs.readdirSync(this.cachePath);
    }

    /**
     * Gets the disk cache instance.
     * @returns {Promise<import('node-persist').LocalStorage>}
     */
    async instance() {
        if (this.#instance) {
            return this.#instance;
        }

        this.#instance = storage.create({
            dir: this.cachePath,
            ttl: false,
            forgiveParseErrors: true,
            expiredInterval: 0,
            // @ts-ignore
            maxFileDescriptors: 100,
        });
        await this.#instance.init();
        return this.#instance;
    }

    /**
     * @param {string} cacheKey from getCacheKey()
     */
    async invalidateKey(cacheKey) {
        if (!useDiskCache) return;
        try {
            const cache = await this.instance();
            await cache.removeItem(cacheKey);
        } catch (error) {
            console.error(`Error invalidating disk cache entry for key ${cacheKey}:`, error);
        }
    }

    /**
     * Prunes entries invalidateKey() missed, across all users. Slow (~24 min for 330k files); manual use only.
     * @param {import('../users.js').UserDirectoryList[]} directoriesList List of user directories
     */
    async verify(directoriesList) {
        try {
            if (!useDiskCache) {
                return;
            }

            const cache = await this.instance();
            const validKeys = new Set();
            for (const dir of directoriesList) {
                if (!fs.existsSync(dir.characters)) continue;
                const files = await fs.promises.readdir(dir.characters, { withFileTypes: true });
                for (const file of files.filter(f => f.isFile() && isCharacterFilename(f.name))) {
                    const filePath = path.join(dir.characters, file.name);
                    try {
                        const stat = await fs.promises.stat(filePath);
                        const cacheKey = `${filePath}-${stat.mtimeMs}`;
                        validKeys.add(path.parse(cache.getDatumPath(cacheKey)).base);
                    } catch (err) {
                        if (err.code !== 'ENOENT') throw err;
                    }
                }
            }
            const cachedKeys = await fs.promises.readdir(this.cachePath).catch(() => []);
            for (const key of cachedKeys) {
                if (!validKeys.has(key)) {
                    await cache.removeItem(key);
                }
            }
        } catch (error) {
            console.error('Error while verifying disk cache:', error);
        }
    }

    dispose() {
    }
}

export const diskCache = new DiskCache();

/**
 * Gets the cache key for the specified image file.
 * @param {string} inputFile - Path to the image file
 * @param {fs.Stats} [precomputedStat] stat of `inputFile`, if the caller has it
 * @returns {string} - Cache key
 */
function getCacheKey(inputFile, precomputedStat = undefined) {
    try {
        const stat = precomputedStat ?? fs.statSync(inputFile);
        return `${inputFile}-${stat.mtimeMs}`;
    } catch (err) {
        if (err.code === 'ENOENT') {
            return inputFile;
        }
        throw err;
    }
}

/**
 * Reads the character card from the specified image file.
 * @param {string} inputFile - Path to the image file
 * @param {string} inputFormat - 'png'
 * @param {fs.Stats} [precomputedStat] stat of `inputFile`, if the caller has it
 * @returns {Promise<string | undefined>} - Character card data
 */
export async function readCharacterData(inputFile, inputFormat = 'png', precomputedStat = undefined) {
    const cacheKey = getCacheKey(inputFile, precomputedStat);
    if (useDiskCache) {
        try {
            const cache = await diskCache.instance();
            const cachedData = await cache.getItem(cacheKey);
            if (cachedData) {
                return cachedData;
            }
        } catch (error) {
            console.warn('Error while reading from disk cache:', error);
        }
    }

    const result = await parse(inputFile, inputFormat);
    if (useDiskCache) {
        try {
            const cache = await diskCache.instance();
            await cache.setItem(cacheKey, result);
        } catch (error) {
            console.warn('Error while writing to disk cache:', error);
        }
    }
    return result;
}

/**
 * Card JSON from the library store. For a file not yet imported, use readCharacterData().
 * @param {import('../users.js').UserDirectoryList} directories
 * @param {bigint} character
 * @param {{ whole?: boolean }} [o] `whole`: with its main lorebook as `character_book`, as it is exported. Without it,
 *   the card can be written back.
 * @returns {Promise<string|undefined>} undefined if not found
 */
export async function readCardContent(directories, character, { whole = false } = {}) {
    const { lib } = await userStore(directories);
    const read = () => (whole ? lib.wholeCards([character]) : lib.cards([character]));
    const [card] = await lib.character(character, { fields: [], lists: [] }) === null ? [null] : await read();
    return card === null ? undefined : JSON.stringify(withV2FieldsOnTop(card));
}

/**
 * @param {import('../users.js').UserDirectoryList} directories
 * @param {bigint} character
 * @param {'png' | 'webp' | 'jpeg'} [format]
 * @returns {Promise<{ buffer: Buffer, cardJson: string }|null>}
 */
export async function materializeCard(directories, character, format = 'png') {
    const { lib } = await userStore(directories);
    const [avatar] = await lib.avatars([character]);
    const file = avatar === null ? null : await avatarPathOf(lib, directories, avatar);
    const cardJson = await readCardContent(directories, character, { whole: true });
    if (file === null || cardJson === undefined) return null;
    return { buffer: writeInFormat(await cardImage(await fsPromises.readFile(file), format), cardJson), cardJson };
}

/**
 * @param {import('express').Request} request
 * @param {bigint | { avatar: string, lists?: readonly string[] }} target the character, or what to make one with
 * @param {string} data
 * @param {object} [o]
 * @param {string|Buffer|null} [o.image] null: no image and no crop; undefined: keep the stored image
 * @param {Crop | null} [o.crop] undefined with no `image`: keep the stored crop
 * @param {string|null} [o.contentHash]
 * @param {boolean} [o.fav]
 * @param {number} [o.dateAdded]
 * @param {{ from: string, pastChats: boolean }} [o.renamed]
 * @param {import('../greeting-items.js').GreetingModel} [o.greetings]
 * @param {string[]} [o.dropped] out: texts of duplicate greetings, which are not stored
 * @param {string} [o.imageName] the image's, as the user has it
 * @returns {Promise<bigint>} the character
 * @throws {ImageReadError}
 */
async function writeCharacter(request, target, data, { image, crop, contentHash = null, fav, dateAdded, renamed, greetings, dropped, imageName = 'the image' } = {}) {
    const directories = request.user.directories;
    const { lib } = await userStore(directories);
    const options = { contentHash, ...(fav === undefined ? {} : { fav }), ...(dateAdded === undefined ? {} : { dateAdded }), ...(renamed === undefined ? {} : { renamed }), ...(greetings === undefined ? {} : { greetings }) };
    const known = typeof target === 'bigint' ? await lib.character(target) : null;
    if (typeof target === 'bigint' && known === null) throw new Error(`there is no character ${target}`);
    const avatar = typeof target === 'bigint' ? /** @type {import('../library-engine.js').StoredEntity} */ (known).key : target.avatar;
    /** @type {bigint | undefined} */
    let character;
    const write = async (/** @type {string} */ card, /** @type {object} */ more = {}) => {
        const written = await lib.writeCard(target, card, { ...options, ...more });
        dropped?.push(...written.dropped);
        character = written.id;
        return written;
    };
    const written = () => /** @type {bigint} */ (character);
    if (image === undefined) {
        await write(cardWithCrop(data, crop === undefined ? cropOf(known) : crop));
        return written();
    }
    if (image === null) {
        await inAvatarLane(lib, avatar, async () => {
            await write(cardWithCrop(data, null), { avatarIdentityHash: null, animatedHash: null });
            fs.rmSync(avatarFile(directories, avatar), { force: true });
        });
        return written();
    }
    const withCrop = cardWithCrop(data, crop);
    let stored;
    let original;
    try {
        const bytes = Buffer.isBuffer(image) ? image : await fs.promises.readFile(image);
        original = Boolean(nativeCardMime(bytes)) || bytes.subarray(0, 8).equals(PNG_SIGNATURE);
        stored = avatarImage(original ? bytes : await cardImage(bytes));
    } catch (error) {
        throw new ImageReadError(imageName, error);
    }
    if (typeof image === 'string' && original) {
        const { avatarIdentityHash, animatedHash } = stored;
        await linkWithAvatar(lib, directories, avatar, image, () => write(withCrop, { avatarIdentityHash, animatedHash }), undefined, cardExtension(stored.image));
        return written();
    }
    await writeWithAvatar(lib, directories, avatar, stored, () => write(withCrop, {
        avatarIdentityHash: stored.avatarIdentityHash, animatedHash: stored.animatedHash,
    }));
    return written();
}

/**
 * @typedef {Object} Crop
 * @property {number} x X-coordinate
 * @property {number} y Y-coordinate
 * @property {number} width Width
 * @property {number} height Height
 */

/**
 * @param {string} card
 * @param {unknown} crop
 * @returns {string}
 */
function cardWithCrop(card, crop) {
    const parsed = JSON.parse(card);
    parsed.data = parsed.data && typeof parsed.data === 'object' ? parsed.data : {};
    parsed.data.extensions = parsed.data.extensions && typeof parsed.data.extensions === 'object' ? parsed.data.extensions : {};
    const rect = normalizeCrop(crop);
    if (rect) parsed.data.extensions.avatar_crop = rect;
    else delete parsed.data.extensions.avatar_crop;
    return JSON.stringify(parsed);
}

/**
 * Thrown before anything is written when an image can't be decoded. `message` names the file.
 */
class ImageReadError extends Error {
    /**
     * @param {string} name
     * @param {unknown} cause
     */
    constructor(name, cause) {
        const reason = cause instanceof Error ? cause.message : String(cause);
        super(`couldn't read ${name} as an image: ${reason}`);
        this.name = 'ImageReadError';
        this.cause = cause;
    }
}


/**
 * @typedef {object} ImportContext
 * @property {import('express').Request} request
 * @property {string|null} [contentHash] sha256 hex digest of the uploaded file, for bulk-import dedup
 * @property {string[]} [dropped] out: texts of dropped duplicate greetings
 * @property {{ id: bigint, avatar: string } | null} [over] the character whose card the imported one replaces
 * @property {readonly string[]} [lists] `LISTS` values for a new character; default Characters
 * @property {string} [fileName] as the user has it
 */

/**
 * @param {ImportContext} context
 * @param {string} [extension] of a new character's picture
 * @returns {Promise<{ target: bigint | { avatar: string, lists?: readonly string[] }, avatar: string }>} what the import writes
 */
async function importTarget({ request, over, lists }, extension = 'png') {
    if (over) return { target: over.id, avatar: over.avatar };
    const avatar = `${await mintCharacterId(request.user.directories)}.${extension}`;
    return { target: { avatar, ...(lists ? { lists } : {}) }, avatar };
}

/**
 * Import a character from a YAML file.
 * @param {string} uploadPath Path to the uploaded file
 * @param {ImportContext} context
 * @returns {Promise<bigint>} the character
 */
async function importFromYaml(uploadPath, context) {
    const fileText = fs.readFileSync(uploadPath, 'utf8');
    fs.unlinkSync(uploadPath);
    const yamlData = yaml.parse(fileText);
    yamlData.name = sanitize(yamlData.name);
    const { target } = await importTarget(context);
    const char = convertToV2({
        'name': yamlData.name,
        'description': yamlData.context ?? '',
        'first_mes': yamlData.greeting ?? '',
        'create_date': new Date().toISOString(),
        'personality': '',
        'creatorcomment': '',
        'avatar': 'none',
        'mes_example': '',
        'scenario': '',
        'talkativeness': 0.5,
        'creator': '',
        'tags': '',
    });
    omitInstallLocalFields(char);
    return writeCharacter(context.request, target, JSON.stringify(char), { contentHash: context.contentHash ?? null, dropped: context.dropped });
}

/**
 * Imports a character card from CharX (ZIP) file.
 * @param {string} uploadPath
 * @param {ImportContext} context
 * @returns {Promise<bigint>} the character
 */
async function importFromCharX(uploadPath, context) {
    const { request, contentHash, dropped } = context;
    const fileBuffer = fs.readFileSync(uploadPath);
    // Create a properly-sized ArrayBuffer (Node's buffer pool can cause oversized .buffer)
    const data = getArrayBufferSlice(fileBuffer);
    fs.unlinkSync(uploadPath);

    const parser = new CharXParser(data);
    const { card, avatar, auxiliaryAssets, extractedBuffers } = await parser.parse();

    // Apply standard character transformations
    if (card.data?.name) {
        card.data.name = sanitize(card.data.name);
    }
    card.name = sanitize(card.data?.name || card.name);
    let processedCard = readFromV2(card);
    omitInstallLocalFields(processedCard);
    processedCard.create_date = new Date().toISOString();

    const { target } = await importTarget(context, avatar ? cardExtension(avatar) : undefined);
    // Use the actual character name for asset folders, not the unique filename
    // ST's sprite system looks up by character name, not PNG filename
    const characterFolder = processedCard.name;

    if (auxiliaryAssets.length > 0) {
        try {
            const { userImages } = persistCharXAssets(auxiliaryAssets, extractedBuffers, request.user.directories, characterFolder);
            const { lib } = await userStore(request.user.directories);
            for (const file of userImages) {
                await writeUserImage(lib, clientRelativePath(request.user.directories.root, file), await fs.promises.readFile(file));
            }
        } catch (error) {
            console.warn(`CharX: Failed to persist auxiliary assets for ${characterFolder}`, error);
        }
    }

    return writeCharacter(request, target, JSON.stringify(processedCard), { image: avatar ?? undefined, contentHash: contentHash ?? null, dropped });
}

/**
 * @param {string} uploadPath
 * @param {ImportContext} context
 * @returns {Promise<bigint>} the character
 */
async function importFromByaf(uploadPath, context) {
    const { request, contentHash, dropped, over } = context;
    const data = getArrayBufferSlice(await fsPromises.readFile(uploadPath));
    await fsPromises.unlink(uploadPath);

    const byafData = await new ByafParser(data).parse();
    const card = readFromV2(byafData.card);
    omitInstallLocalFields(card);
    const image = byafData.images[0]?.image;
    const { target, avatar: fileName } = await importTarget(context, image ? cardExtension(image) : undefined);
    const character = await writeCharacter(request, target, JSON.stringify(card), { image, contentHash: contentHash ?? null, dropped });

    if (!over) {
        // Upload backgrounds
        for (const bg of byafData.chatBackgrounds) {
            const extension = path.extname(bg.paths?.[0]) || '.png';
            const baseName = `${path.basename(fileName)}_bg`;
            const filePath = path.join(request.user.directories.userImages, fileName);
            if (!fs.existsSync(filePath)) fs.mkdirSync(filePath, { recursive: true });
            const file = getUniqueName(baseName, (name) => fs.existsSync(path.join(filePath, `${name}${extension}`)));
            if (Buffer.isBuffer(bg.data)) {
                const newFile = `${file}${extension}`;
                writeFileAtomicSync(path.join(filePath, newFile), bg.data);
                bg.name = clientRelativePath(request.user.directories.root, path.join(filePath, newFile)); // Update background name to the new file
            }
        }

        if (Array.isArray(byafData.scenarios) && byafData.scenarios.length > 0) {
            const store = await requestStore(request);
            const actor = { user: store.handle, session: sessionHeaderOf(request) ?? null };
            const reasoning = readReasoningFormat(request.user.directories, await settingsContextOf(request.user.directories, { character }));
            for (const scenario of byafData.scenarios) {
                const chatName = sanitize(`${scenario.title || card.name} - ${humanizedDateTime()} imported`, {
                    replacement: sanitizeSafeCharacterReplacements,
                });
                const chatText = ByafParser.getChatFromScenario(
                    scenario,
                    request.body.user_name,
                    card.name,
                    byafData.chatBackgrounds,
                );
                const [header, ...messages] = chatText
                    .split('\n')
                    .map((line) => tryParse(line))
                    .filter((x) => x);
                const saved = await importUpstreamChat(store, {
                    character,
                    header,
                    messages: splitImportedReasoning(messages, reasoning),
                    name: chatName,
                    actor,
                });
                if (!saved.ok) throw new Error(`Couldn't import chat "${chatName}" from the BYAF file.`);
            }
        }

        // Save alternate icons for the character.
        for (const icon of byafData.images.slice(1)) {
            // BYAF does not support character expressions, so using the same structure will not result in conflicts,
            // even if the expression system did not tolerate additional icons that are not mapped to expressions.
            // This will not yet allow changing icons within the UI but at least the icons will be available for manual selection, rather than being lost.
            const altImagesFolder = path.join(request.user.directories.characters, sanitize(card.name));
            if (!fs.existsSync(altImagesFolder)) fs.mkdirSync(altImagesFolder, { recursive: true });
            const extension = path.extname(icon.filename) || '.png';
            const file = getUniqueName(`${sanitize(icon.label, { replacement: sanitizeSafeCharacterReplacements }) || 'alt'}`, (name) => fs.existsSync(path.join(altImagesFolder, `${name}${extension}`)));
            if (Buffer.isBuffer(icon.image)) {
                writeFileAtomicSync(path.join(altImagesFolder, `${file}${extension}`), icon.image);
            }
        }
    }

    return character;
}

/**
 * Import a character from a JSON file.
 * @param {string} uploadPath Path to the uploaded file
 * @param {ImportContext} context
 * @returns {Promise<bigint | null>} the character; null if the file is no card
 */
async function importFromJson(uploadPath, context) {
    const { request, contentHash, dropped } = context;
    const rawText = fs.readFileSync(uploadPath, 'utf8');
    fs.unlinkSync(uploadPath);

    const { target, avatar } = await importTarget(context);
    const data = buildJsonImportData(rawText, request.user.directories, characterBasename(avatar));
    return data === null ? null : writeCharacter(request, target, data, { contentHash: contentHash ?? null, dropped });
}

/**
 * @param {string} rawText
 * @param {import('../users.js').UserDirectoryList} directories
 * @param {string | null} [avatarFileName]
 * @returns {string | null}
 */
export function buildJsonImportData(rawText, directories, avatarFileName = null) {
    let jsonData = JSON.parse(rawText);

    if (jsonData.spec !== undefined) {
        importRisuSprites(directories, jsonData, avatarFileName);
        const rawName = jsonData.data?.name || jsonData.name;
        if (jsonData.data?.name) {
            jsonData.data.name = sanitize(jsonData.data.name);
        }
        jsonData.name = sanitize(String(rawName || ''));
        jsonData = readFromV2(jsonData);
        jsonData.create_date = new Date().toISOString();
        omitInstallLocalFields(jsonData);
        return JSON.stringify(jsonData);
    } else if (jsonData.name !== undefined) {
        jsonData.name = sanitize(jsonData.name);
        if (jsonData.creator_notes) {
            jsonData.creator_notes = jsonData.creator_notes.replace('Creator\'s notes go here.', '');
        }
        let char = {
            'name': jsonData.name,
            'description': jsonData.description ?? '',
            'creatorcomment': jsonData.creatorcomment ?? jsonData.creator_notes ?? '',
            'personality': jsonData.personality ?? '',
            'first_mes': jsonData.first_mes ?? '',
            'avatar': 'none',
            'mes_example': jsonData.mes_example ?? '',
            'scenario': jsonData.scenario ?? '',
            'create_date': new Date().toISOString(),
            'talkativeness': jsonData.talkativeness ?? 0.5,
            'creator': jsonData.creator ?? '',
            'tags': jsonData.tags ?? '',
        };
        char = convertToV2(char);
        omitInstallLocalFields(char);
        return JSON.stringify(char);
    } else if (jsonData.char_name !== undefined) {
        //json Pygmalion notepad
        jsonData.char_name = sanitize(jsonData.char_name);
        if (jsonData.creator_notes) {
            jsonData.creator_notes = jsonData.creator_notes.replace('Creator\'s notes go here.', '');
        }
        let char = {
            'name': jsonData.char_name,
            'description': jsonData.char_persona ?? '',
            'creatorcomment': jsonData.creatorcomment ?? jsonData.creator_notes ?? '',
            'personality': '',
            'first_mes': jsonData.char_greeting ?? '',
            'avatar': 'none',
            'mes_example': jsonData.example_dialogue ?? '',
            'scenario': jsonData.world_scenario ?? '',
            'create_date': new Date().toISOString(),
            'talkativeness': jsonData.talkativeness ?? 0.5,
            'creator': jsonData.creator ?? '',
            'tags': jsonData.tags ?? '',
        };
        char = convertToV2(char);
        omitInstallLocalFields(char);
        return JSON.stringify(char);
    }

    return null;
}

/** @param {string} file @param {string} name */
async function imageFileExtension(file, name) {
    const handle = await fsPromises.open(file, 'r');
    try {
        const header = Buffer.alloc(12);
        await handle.read(header, 0, header.length, 0);
        return cardExtension(header, name);
    } finally {
        await handle.close();
    }
}

/**
 * Import a character from an image with embedded card data.
 * @param {string} uploadPath Path to the uploaded file
 * @param {ImportContext} context
 * @returns {Promise<bigint | null>} the character; null if the image has no card
 */
async function importFromImage(uploadPath, context) {
    const { request, contentHash, dropped } = context;
    const imgData = await readCharacterData(uploadPath);
    if (imgData === undefined) throw new Error('Failed to read character data');

    const extension = await imageFileExtension(uploadPath, context.fileName ?? uploadPath);
    const { target, avatar } = await importTarget(context, extension);
    const data = buildPngImportData(imgData, request.user.directories, characterBasename(avatar));
    if (data === null) return null;

    try {
        return await writeCharacter(request, target, data, { image: uploadPath, contentHash: contentHash ?? null, dropped });
    } finally {
        fs.unlinkSync(uploadPath);
    }
}

/**
 * @param {string} rawText
 * @param {import('../users.js').UserDirectoryList} directories
 * @param {string | null} [avatarFileName]
 * @returns {string | null}
 */
export function buildPngImportData(rawText, directories, avatarFileName = null) {
    let jsonData = JSON.parse(rawText);

    const rawName = jsonData.data?.name || jsonData.name;
    if (jsonData.data?.name) {
        jsonData.data.name = sanitize(jsonData.data.name);
    }
    jsonData.name = sanitize(String(rawName || ''));

    if (jsonData.spec !== undefined) {
        importRisuSprites(directories, jsonData, avatarFileName);
        jsonData = readFromV2(jsonData);
        jsonData.create_date = new Date().toISOString();
        omitInstallLocalFields(jsonData);
        return JSON.stringify(jsonData);
    } else if (jsonData.name !== undefined) {
        if (jsonData.creator_notes) {
            jsonData.creator_notes = jsonData.creator_notes.replace('Creator\'s notes go here.', '');
        }

        let char = {
            'name': jsonData.name,
            'description': jsonData.description ?? '',
            'creatorcomment': jsonData.creatorcomment ?? jsonData.creator_notes ?? '',
            'personality': jsonData.personality ?? '',
            'first_mes': jsonData.first_mes ?? '',
            'avatar': 'none',
            'mes_example': jsonData.mes_example ?? '',
            'scenario': jsonData.scenario ?? '',
            'create_date': new Date().toISOString(),
            'talkativeness': jsonData.talkativeness ?? 0.5,
            'creator': jsonData.creator ?? '',
            'tags': jsonData.tags ?? '',
        };
        char = convertToV2(char);
        omitInstallLocalFields(char);
        return JSON.stringify(char);
    }

    return null;
}

export const router = express.Router();

/**
 * Refuses a request whose body doesn't name a `character` by id.
 * @type {import('express').RequestHandler}
 */
function requireCharacter(request, response, next) {
    if (idIn(request.body?.character) === null) response.status(400).send({ error: true, reason: 'character-required' });
    else next();
}

/** @param {import('express').Request} request one that `requireCharacter` let through */
const characterOf = request => /** @type {bigint} */ (idIn(request.body.character));

/**
 * Makes a character.
 * @param {import('express').Request} request
 * @param {object} o
 * @param {string} o.card JSON
 * @param {readonly string[]} [o.lists] `LISTS` values; default Characters
 * @param {boolean} [o.fav]
 * @param {string | Buffer | null} [o.image] a file, or its bytes
 * @param {string} [o.imageName] the file's, as the user has it
 * @param {Crop | null} [o.crop]
 * @returns {Promise<bigint>} the character
 * @throws {ImageReadError}
 */
export async function makeCharacter(request, { card, lists, fav, image = null, imageName, crop = null }) {
    const extension = image === null ? 'png' : typeof image === 'string' ? await imageFileExtension(image, imageName) : cardExtension(image, imageName);
    const target = { avatar: `${await mintCharacterId(request.user.directories)}.${extension}`, ...(lists === undefined ? {} : { lists }) };
    return writeCharacter(request, target, card, image === null ? { fav } : { image, imageName, crop, fav });
}

/**
 * Work on characters outside a request takes one all the same: this one.
 * @param {{ directories: import('../users.js').UserDirectoryList, handle: string, session?: string | null, userName?: string }} o
 *   `userName`: whose the user's side of imported chats is
 * @returns {import('express').Request}
 */
export const requestOf = ({ directories, handle, session = null, userName = '' }) => /** @type {any} */ ({
    user: { directories, profile: { handle } },
    body: { user_name: userName },
    get: (/** @type {string} */ name) => (name === SESSION_HEADER ? session ?? undefined : undefined),
});

/**
 * @param {import('express').Request} request
 * @param {bigint} character
 * @param {string} name
 * @param {{ pastChats: boolean }} o `pastChats`: chats show the new name on what the character said before, too
 * @returns {Promise<boolean>} false if it is gone
 */
export async function renameCharacter(request, character, name, { pastChats }) {
    const rawData = await readCardContent(request.user.directories, character);
    if (rawData === undefined) return false;
    const data = getCharaCardV2(JSON.parse(rawData));
    const oldName = data.data?.name ?? data.name;
    setAtPath(data, 'data.name', name);
    data.name = name;
    await writeCharacter(request, character, JSON.stringify(data), {
        renamed: typeof oldName === 'string' && oldName !== name ? { from: oldName, pastChats } : undefined,
    });
    return true;
}

/**
 * @param {import('express').Request} request
 * @param {bigint} character
 * @param {{ image?: string | null, name?: string, crop?: unknown }} picture `image`: a file, or null for none; left out, only
 *   the crop is changed. `name`: the file's, as the user has it
 * @returns {Promise<boolean>} false if the character is gone
 * @throws {ImageReadError}
 */
export async function pictureCharacter(request, character, { image, name, crop }) {
    const data = await readCardContent(request.user.directories, character);
    if (data === undefined) return false;
    await writeCharacter(request, character, data, { image, imageName: name, crop });
    return true;
}

/** @typedef {import('../greeting-items.js').GreetingModel} GreetingModel */

/**
 * @param {import('../user-stores.js').UserStore} store
 * @param {import('../users.js').UserDirectoryList} directories
 * @param {bigint} id
 * @param {(model: GreetingModel) => {ok: boolean, reason?: string, same?: number, sameId?: number, model?: GreetingModel, position?: number, id?: number, sourcePosition?: number, targetPosition?: number}} op
 * @returns {Promise<{ok: boolean, reason?: string, status?: number, same?: number, sameId?: number, greetings?: string[], ids?: number[], hashes?: number[], defaultPosition?: number|null, position?: number, id?: number, sourcePosition?: number, targetPosition?: number}>}
 */
async function runGreetingOperation(store, directories, id, op) {
    const { lib } = store;
    const [json, stored] = await Promise.all([readCardContent(directories, id), lib.character(id)]);
    if (json === undefined || stored === null) return { ok: false, reason: 'character not found', status: 404 };

    const model = await lib.greetingModel(id);
    const result = op(model);
    if (!result.ok || !result.model) {
        return { ok: false, reason: result.reason, status: 409, ...(Number.isInteger(result.same) ? { same: result.same, sameId: result.sameId } : {}) };
    }
    const { greetings } = result.model;
    const edited = {
        ok: true,
        greetings: greetings.map(g => g.text),
        ids: greetings.map(g => g.id),
        hashes: greetings.map(g => hashGreetingText(g.text)),
        defaultPosition: defaultPositionOf(result.model),
        position: result.position,
        id: result.id,
        sourcePosition: result.sourcePosition,
        targetPosition: result.targetPosition,
    };
    if (result.model === model) return edited;

    const character = JSON.parse(json);
    applyGreetingsModelToCard(character, { greetings: edited.greetings, defaultIndex: edited.defaultPosition });
    const validator = new TavernCardValidator(character);
    if (!validator.validate()) {
        return { ok: false, reason: validator.lastValidationError ?? 'validation failed', status: 500 };
    }

    await writeCharacter(/** @type {any} */ ({ user: { directories } }), id, JSON.stringify(character), { greetings: result.model });
    await relinkCardFirstMessages(store, id, greetings);
    return edited;
}

/** @type {Map<string, Promise<void>>} */
const greetingQueues = new Map();

/**
 * Serializes greeting changes per character: `run` starts after earlier queued changes settle.
 * @template T
 * @param {{ directories: import('../users.js').UserDirectoryList, character: bigint }} p
 * @param {() => Promise<T>} run
 * @returns {Promise<T>}
 */
function inGreetingQueue({ directories, character }, run) {
    const key = `${directories.root}\0${character}`;
    const task = (greetingQueues.get(key) ?? Promise.resolve()).then(run);
    const tail = task.then(() => {}, () => {});
    greetingQueues.set(key, tail);
    void tail.then(() => { if (greetingQueues.get(key) === tail) greetingQueues.delete(key); });
    return task;
}

/**
 * Changes a character's greetings. Openings of histories that had a changed text follow it.
 * @param {{ directories: import('../users.js').UserDirectoryList, store: import('../user-stores.js').UserStore,
 *   character: bigint, change: import('../greeting-ops.js').GreetingChange }} p
 */
export function changeGreetings(p) {
    return inGreetingQueue(p, async () => {
        const { directories, store, character, change } = p;
        if (change.op !== 'edit') return runGreetingOperation(store, directories, character, greetingOperation(change));
        const result = await store.lib.editGreeting(character, change.id, change.hash, change.text);
        if (result.ok && result.changed) await greetingEdited(store, result.card, { id: change.id, text: change.text });
        return result;
    });
}

/**
 * Writes a greeting via `edit` with history (`LibraryEngine.writeGreeting`) in the character's greeting queue
 * and relinks openings that matched the old text.
 * @template R
 * @param {{ directories: import('../users.js').UserDirectoryList, store: import('../user-stores.js').UserStore,
 *   character: bigint, id: number, edit: (current: string) => { value: string } | { refused: R },
 *   actor: import('../world-info-engine.js').Actor | null }} p
 */
export function writeGreeting(p) {
    return inGreetingQueue(p, async () => {
        const { store, character, id } = p;
        const written = await store.lib.writeGreeting(character, id, p.edit, p.actor);
        if (typeof written === 'string' || !('change' in written) || written.change === null) return written;
        await greetingEdited(store, written.card, { id, text: String(written.value) });
        return written;
    });
}

/**
 * @param {import('../user-stores.js').UserStore} store
 * @param {bigint} card
 * @param {{ id: number, text: string }} edit
 */
async function greetingEdited(store, card, { id, text }) {
    await store.chats.linkGreetingMatches(card, { id, text }, { user: store.handle });
}

const RESCAN_BATCH = 100;
const REPAIRED_AVATAR_EXTENSIONS = 'characters.repairedAvatarExtensions.v1';

/**
 * @param {import('../users.js').UserDirectoryList} directories
 * @param {string[]} avatars
 * @param {{ failed: boolean }} [repairExtensions]
 * @returns {Promise<{ imported: number, skipped: number, failed: string[] }>}
 */
async function importDropped(directories, avatars, repairExtensions = undefined) {
    const { lib } = await userStore(directories);
    const request = /** @type {import('express').Request} */ (/** @type {unknown} */ ({ user: { directories } }));
    let imported = 0;
    let skipped = 0;
    /** @type {string[]} */
    const failed = [];
    const known = await lib.ids(TYPE.character, avatars);
    if (repairExtensions) {
        await Promise.all(avatars.map(async (avatar, i) => {
            if (known[i] === null || !avatar.toLowerCase().endsWith('.png')) return;
            try {
                await repairAvatarExtension(lib, directories, avatar);
            } catch (error) {
                console.warn(`[characters/rescan] Could not repair ${avatar}:`, error);
                repairExtensions.failed = true;
                failed.push(avatar);
            }
        }));
    }
    const fresh = avatars.filter((_, i) => known[i] === null);
    const pictures = await deletedPictures(lib);
    for (const avatar of fresh) {
        const file = path.join(directories.characters, avatar);
        try {
            if (Object.hasOwn(pictures, avatar) && isDeletedPicture(pictures[avatar], await fsPromises.stat(file))) {
                skipped++;
                continue;
            }
            const raw = await readCharacterData(file);
            const data = raw === undefined ? null : buildPngImportData(raw, directories, path.parse(avatar).name);
            if (data === null) {
                failed.push(avatar);
                continue;
            }
            const contentHash = await hashFileContents(file);
            await writeCharacter(request, { avatar }, data, { image: file, contentHash });
            imported++;
        } catch (err) {
            console.warn(`[characters/rescan] failed to import ${avatar}:`, err);
            failed.push(avatar);
        }
    }
    return { imported, skipped, failed };
}

/**
 * @param {import('../users.js').UserDirectoryList} directories
 */
async function rescanCharacters(directories) {
    const { lib } = await userStore(directories);
    const [repaired] = await lib.store.meta([REPAIRED_AVATAR_EXTENSIONS]);
    const repairExtensions = repaired ? undefined : { failed: false };
    const dir = await fsPromises.opendir(directories.characters);
    const total = { imported: 0, skipped: 0, /** @type {string[]} */ failed: [] };
    let batch = [];
    const importBatch = async () => {
        const done = await importDropped(directories, batch, repairExtensions);
        total.imported += done.imported;
        total.skipped += done.skipped;
        total.failed.push(...done.failed);
        batch = [];
        await new Promise(resolve => setTimeout(resolve, 10));
    };
    try {
        for (let entry = await dir.read(); entry !== null; entry = await dir.read()) {
            if (!entry.isFile() || !isCharacterFilename(entry.name)) continue;
            batch.push(entry.name);
            if (batch.length >= RESCAN_BATCH) await importBatch();
        }
        await importBatch();
    } finally {
        await dir.close();
    }
    const { imported, skipped, failed } = total;
    if (repairExtensions && !repairExtensions.failed) {
        await lib.store.commit([{ kind: 'metaValue', key: REPAIRED_AVATAR_EXTENSIONS, json: 'true' }]);
    }
    console.info(`[characters/rescan] imported ${imported}, skipped ${skipped} of deleted characters, failed ${failed.length}${failed.length ? `: ${failed.join(', ')}` : ''}`);
    return total;
}

const DROP_QUIET_MS = 500;

/**
 * @param {import('../users.js').UserDirectoryList} directories
 * @param {number} [quietMs]
 * @returns {{ first: Promise<void>, idle: () => Promise<void>, close: () => Promise<void> }}
 */
export function watchDroppedCharacters(directories, quietMs = DROP_QUIET_MS) {
    let tail = Promise.resolve();
    /** @param {() => Promise<unknown>} work */
    const queue = work => {
        tail = tail.then(work).then(() => {}, err => console.error('[characters/watch] Importing dropped files failed:', err));
        return tail;
    };
    const first = queue(() => rescanCharacters(directories));
    /** @type {Set<string>} */
    const pending = new Set();
    /** @type {NodeJS.Timeout | undefined} */
    let timer;
    let closed = false;
    const flush = () => queue(async () => {
        const names = [...pending].filter(name => fs.existsSync(path.join(directories.characters, name)));
        pending.clear();
        for (let i = 0; i < names.length; i += RESCAN_BATCH) {
            const { failed } = await importDropped(directories, names.slice(i, i + RESCAN_BATCH));
            if (failed.length) console.warn(`[characters/watch] ${failed.length} dropped file(s) not importable: ${failed.join(', ')}`);
            await new Promise(resolve => setTimeout(resolve, 10));
        }
    });
    /** @type {fs.FSWatcher | undefined} */
    let watcher;
    try {
        watcher = fs.watch(directories.characters, (_event, name) => {
            if (closed || !name || !isCharacterFilename(name)) return;
            pending.add(name);
            clearTimeout(timer);
            timer = setTimeout(flush, quietMs);
        });
        watcher.on('error', err => console.error('[characters/watch] watcher failed:', err));
    } catch (err) {
        console.error(`[characters/watch] cannot watch ${directories.characters}; new files are found on next start or rescan:`, err);
    }
    return {
        first,
        idle: async () => {
            clearTimeout(timer);
            if (pending.size) await flush();
            await tail;
        },
        close: () => {
            closed = true;
            clearTimeout(timer);
            watcher?.close();
            return tail;
        },
    };
}

/** @type {Map<string, ReturnType<typeof watchDroppedCharacters>>} */
const droppedWatches = new Map();

/**
 * @param {import('../users.js').UserDirectoryList} directories
 */
export function startDroppedWatch(directories) {
    const root = path.resolve(directories.root);
    const had = droppedWatches.get(root);
    if (had) return had;
    const watch = watchDroppedCharacters(directories);
    droppedWatches.set(root, watch);
    return watch;
}

/**
 * @param {import('../users.js').UserDirectoryList} directories
 */
export async function stopDroppedWatch(directories) {
    const root = path.resolve(directories.root);
    const watch = droppedWatches.get(root);
    droppedWatches.delete(root);
    await watch?.close();
}

export async function stopDroppedWatches() {
    const all = [...droppedWatches.values()];
    droppedWatches.clear();
    await Promise.all(all.map(watch => watch.close()));
}

/**
 * @param {import('../users.js').UserDirectoryList} directories
 * @returns {Promise<string>}
 */
export async function mintCharacterId(directories) {
    const { lib } = await userStore(directories);
    for (let i = 0; i < 5; i++) {
        const id = uuidv7();
        if ((await lib.ids(TYPE.character, characterImageExtensions.map(ext => `${id}.${ext}`))).every(value => value === null)) return id;
    }
    throw new Error('Failed to mint a unique character id after 5 attempts');
}

/**
 * @param {string} filePath
 * @returns {Promise<string>}
 */
export function hashFileContents(filePath) {
    return new Promise((resolve, reject) => {
        const hash = crypto.createHash('sha256');
        const stream = fs.createReadStream(filePath);
        stream.on('error', reject);
        stream.on('data', chunk => hash.update(chunk));
        stream.on('end', () => resolve(hash.digest('hex')));
    });
}

const formatImportFunctions = {
    'yaml': importFromYaml,
    'yml': importFromYaml,
    'json': importFromJson,
    'png': importFromImage,
    'webp': importFromImage,
    'jpg': importFromImage,
    'jpeg': importFromImage,
    'charx': importFromCharX,
    'byaf': importFromByaf,
};

/**
 * @param {string} filePath
 * @param {string} format
 * @param {import('../users.js').UserDirectoryList} directories
 * @param {{ userHandle: string, contentHash: string }} options
 * @returns {Promise<{ character: bigint } | { duplicateOf: bigint } | null>}
 */
export async function importCharacterFileHeadless(filePath, format, directories, { userHandle, contentHash }) {
    const importFunction = formatImportFunctions[format];
    if (!importFunction) return null;

    const duplicateOf = await (await userStore(directories)).lib.findByHash(HASH.content, contentHash);
    if (duplicateOf) return { duplicateOf };

    /** @type {import('express').Request} */
    const fakeRequest = /** @type {any} */ ({
        user: { directories, profile: { handle: userHandle } },
        body: {},
    });

    const character = await importFunction(filePath, { request: fakeRequest, contentHash });
    return character === null ? null : { character };
}

/**
 * Imports a card file, which it may remove, with the card's tags.
 * @param {import('express').Request} request
 * @param {{ path: string, name: string, over?: bigint | null, lists?: readonly string[], sourceUrl?: string | null }} o
 *   `over`: the character whose card it replaces; its former lorebooks stay in the library. `sourceUrl`: named in failures
 * @returns {Promise<{ character: bigint, card: any, tagDefinitions: object[], dropped: string[] } | { duplicateOf: bigint } | 'gone'>}
 *   `duplicateOf`: that file was imported before; 'gone': `over` is; `dropped`: texts of greetings that were there twice
 * @throws {Error} saying which file and why; its `code` is NO_CARD_DATA, or its `cause` an ImageReadError, if the file is at fault
 */
export async function importCard(request, { path: uploadPath, name, over: overId = null, lists, sourceUrl = null }) {
    const importName = sourceUrl ? `${sourceUrl} (${name})` : name;
    try {
        const format = path.extname(name).slice(1).toLowerCase();
        const importFunction = formatImportFunctions[format];
        if (!importFunction) throw new Error(`Unsupported format: ${format}`);

        const contentHash = await hashFileContents(uploadPath);
        const { lib } = await requestStore(request);
        const replaced = overId === null ? null : await lib.character(overId, { fields: [], lists: [] });
        if (overId !== null && replaced === null) return 'gone';
        const over = replaced && { id: replaced.id, avatar: replaced.key };
        const imported = await lib.importLane(contentHash, async () => {
            const duplicateOf = over ? null : await lib.findByHash(HASH.content, contentHash);
            if (duplicateOf) return { duplicateOf };
            const dropped = /** @type {string[]} */ ([]);
            return { character: await importFunction(uploadPath, { request, contentHash, dropped, over, fileName: name, ...(lists ? { lists } : {}) }), dropped };
        });
        if ('duplicateOf' in imported) return imported;
        const { character, dropped } = imported;
        if (character === null) {
            throw Object.assign(new Error('not a recognized character card format'), { code: NO_CARD_DATA });
        }
        /** @type {object[]} */
        let tagDefinitions = [];
        try {
            ({ tagDefinitions } = await lib.tags.seedCardTags(character));
        } catch (err) {
            console.error(`Failed to seed card tags for ${character}:`, err);
        }
        const [card] = await lib.cards([character]);
        return { character, card: withV2FieldsOnTop(card), tagDefinitions, dropped };
    } catch (err) {
        throw importFailure(importName, err);
    }
}

/**
 * @param {import('express').Request} request
 * @param {bigint} id
 * @returns {Promise<{ok: true, character: bigint}|{ok: false, status: number, error: string}>}
 */
export async function duplicateOneCharacter(request, id) {
    const { lib } = await requestStore(request);
    const source = await lib.character(id);
    if (!source) return { ok: false, status: 404, error: 'not found' };
    const avatar = source.key;

    const nameParts = path.basename(avatar, path.extname(avatar)).split('_');
    const lastPart = nameParts[nameParts.length - 1];
    const isStrictInteger = /^\d{1,15}$/.test(lastPart);
    let suffix = isStrictInteger && nameParts.length > 1 ? parseInt(lastPart, 10) + 1 : 1;
    const baseName = isStrictInteger && nameParts.length > 1 ? nameParts.slice(0, -1).join('_') : nameParts.join('_');

    const MAX_DUPLICATE_ATTEMPTS = 10000;
    let newAvatar = `${baseName}_${suffix}${path.extname(avatar)}`;
    // A file no character has may be the picture of one in the recycle bin.
    for (let attempts = 0; (await lib.ids(TYPE.character, [newAvatar]))[0] !== null || fs.existsSync(avatarFile(request.user.directories, newAvatar)); attempts++) {
        if (attempts >= MAX_DUPLICATE_ATTEMPTS) {
            console.error(`Too many duplicate suffixes for ${baseName}, giving up after ${MAX_DUPLICATE_ATTEMPTS} attempts`);
            return { ok: false, status: 500, error: 'Too many duplicates with this name' };
        }
        suffix++;
        newAvatar = `${baseName}_${suffix}${path.extname(avatar)}`;
    }

    const [card] = await lib.cards([source.id]);
    if (!card) return { ok: false, status: 404, error: 'not found' };
    const [tags] = await lib.store.libraryTagIds([source.id]);
    const stated = source.values.find(v => v.field === PLACE_FIELD)?.json;
    const hashOf = (/** @type {number} */ which) => source.hashes.find(h => h.which === which)?.hash.toString('hex') ?? null;
    try {
        const character = await inAvatarLane(lib, newAvatar, async () => {
            const from = avatarFile(request.user.directories, avatar);
            const to = fs.existsSync(from) && path.dirname(from) !== request.user.directories.characters
                ? path.join(request.user.directories.characters, '.avatars', newAvatar, path.basename(from))
                : avatarFile(request.user.directories, newAvatar);
            const copied = fs.existsSync(from);
            if (copied) {
                fs.mkdirSync(path.dirname(to), { recursive: true });
                fs.copyFileSync(from, to, fs.constants.COPYFILE_FICLONE);
            }
            try {
                const { id: copy } = await lib.writeCard({ avatar: newAvatar, lists: listsOf(source) }, JSON.stringify(card), {
                    avatarIdentityHash: hashOf(HASH.avatarIdentity), animatedHash: hashOf(HASH.animated), fav: source.fav, tags,
                    extra: entity => (stated === undefined ? [] : [{ kind: 'jsonValue', entity, field: PLACE_FIELD, json: stated }]),
                });
                await lib.extraLinks(copy, 'set', characterLinks(source).extras);
                await lib.tags.copyTagState(source.id, copy);
                return copy;
            } catch (err) {
                if (copied) fs.rmSync(to, { force: true });
                throw err;
            }
        });
        return { ok: true, character };
    } catch (err) {
        console.error(`failed to save duplicate of "${avatar}":`, err);
        return { ok: false, status: 500, error: 'Couldn\'t save the duplicate.' };
    }
}

router.post('/export', requireCharacter, async function (request, response) {
    try {
        if (!request.body.format) return response.sendStatus(400);
        const character = characterOf(request);
        const { lib } = await requestStore(request);
        const [avatar] = await lib.avatars([character]);
        if (avatar === null) return response.sendStatus(404);
        const tags = await lib.tags.publicTagNames(character);
        const exported = (/** @type {any} */ card) => {
            unsetPrivateFields(card);
            setAtPath(card, 'data.tags', tags);
            if (Object.hasOwn(card, 'tags')) card.tags = tags;
        };

        switch (request.body.format) {
            case 'png':
            case 'webp':
            case 'jpeg': {
                const materialized = await materializeCard(request.user.directories, character, request.body.format);
                if (!materialized) return response.sendStatus(404);
                const mutatedData = mutateJsonString(materialized.cardJson, exported);
                const mutatedBuffer = writeInFormat(materialized.buffer, mutatedData);
                response.setHeader('Content-Type', `image/${request.body.format}`);
                response.setHeader('Content-Disposition', `attachment; filename="${encodeURI(`${characterBasename(avatar)}.${request.body.format}`)}"`);
                return response.send(mutatedBuffer);
            }
            case 'json': {
                const json = await readCardContent(request.user.directories, character, { whole: true });
                if (json === undefined) return response.sendStatus(404);
                try {
                    const jsonObject = getCharaCardV2(JSON.parse(json));
                    exported(jsonObject);
                    return response.type('json').send(JSON.stringify(jsonObject, null, 4));
                } catch {
                    return response.sendStatus(400);
                }
            }
        }

        return response.sendStatus(400);
    } catch (err) {
        if (await sentDamaged(response, err, 'It wasn\'t exported.')) return;
        console.error('Character export failed', err);
        response.sendStatus(500);
    }
});
