import { characterBasename, isCharacterFilename, characterImageExtensions } from '../../public/scripts/character-filename.js';
import path from 'node:path';
import { cardTokenCounts } from '../card-token-counts.js';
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

import { deepMerge, humanizedDateTime, isPlainObject, tryParse, getConfigValue, mutateJsonString, clientRelativePath, getUniqueName, sanitizeSafeCharacterReplacements, getArrayBufferSlice, uuidv7, writeBackpressured } from '../util.js';
import { TavernCardValidator } from '../validator/TavernCardValidator.js';
import { importFailure, NO_CARD_DATA } from '../character-import-error.js';
import { cardExtension, nativeCardMime, parse, writeInFormat } from '../character-card-parser.js';
import { getCharaCardV2, convertToV2, readFromV2, charaFormatData, unsetPrivateFields, omitInstallLocalFields, omitFavField, omitChatField, withV2FieldsOnTop } from '../character-card-normalize.js';
import { calculateDataSize } from '../character-shallow.js';
import { assignThumbnails, cropOf, normalizeCrop, thumbnailsOf } from '../thumbnail-urls.js';
import { importRisuSprites, importChubRelatedLorebooks } from '../card-import-extras.js';
import { ByafParser } from '../byaf.js';
import { CharXParser, persistCharXAssets } from '../charx.js';
import cacheBuster from '../middleware/cacheBuster.js';
import { getAtPath, getStringHash, normalizeFav, setAtPath } from '../../public/scripts/hash-utils.js';
import { DamagedItem, damageMessage, sentDamaged } from '../damaged.js';
import { applyGreetingsModelToCard } from '../greeting-list.js';
import { defaultPositionOf, greetingOperation, hashGreetingText } from '../greeting-ops.js';
import { cardGreetingListOf } from '../first-message-state.js';
import { relinkCardFirstMessages } from '../relink-card-first-messages.js';
import { withSearchTiming } from '../search-timing.js';
import { requestStore, userStore } from '../user-stores.js';
import { FIELD, HASH, listsOf, TYPE } from '../library-engine.js';
import { LISTS } from '../library-codes.js';
import { characterLinks } from '../character-links.js';
import { linkedShown } from '../linked-to-characters.js';
import { alongAsked } from '../library-ports.js';
import { PLACE_FIELD } from '../settings-places.js';
import { deleteCharacters } from '../bin.js';
import { deletedPictures, isDeletedPicture } from '../deleted-pictures.js';
import { avatarFile, avatarImage, avatarPathOf, repairAvatarExtension, inAvatarLane, linkWithAvatar, writeWithAvatar } from '../character-avatars.js';
import { writeUserImage } from '../image-entities.js';
import { requireSessionHeader, SESSION_HEADER, sessionHeaderOf } from '../request-session.js';
import { VIEW_LISTS } from '../saved-views.js';
import { idIn, idsIn, settingsContextOf } from '../settings-reads.js';
import { pageNameStyles, tabs, uiUser } from '../ui-wiring.js';
import { readReasoningFormat, splitImportedReasoning } from '../reply-reasoning.js';
import { importUpstreamChat } from '../upstream-chat.js';
import { tagNameStyles } from './tags.js';
import { CANDIDATE_NAME_STYLES, LIST_NAME_STYLES } from '../../public/scripts/name-scopes.js';

import { FOLDER_ORDERS, isFolderCursor, listLead, shownFolder } from '../list-folders.js';

const DRAWING_LISTS = new Set([LIST_NAME_STYLES, CANDIDATE_NAME_STYLES]);

const FULL_BATCH_MAX = 200;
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
 * @returns {Promise<string|undefined>} undefined if not found
 */
export async function readCardContent(directories, character) {
    const { lib } = await userStore(directories);
    const [card] = await lib.character(character, { fields: [], lists: [] }) === null ? [null] : await lib.cards([character]);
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
    const cardJson = await readCardContent(directories, character);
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
 * @returns {Promise<bigint>} the character
 * @throws {ImageReadError}
 */
async function writeCharacter(request, target, data, { image, crop, contentHash = null, fav, dateAdded, renamed, greetings, dropped } = {}) {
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
        throw new ImageReadError(imageDisplayName(image, request), error);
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
 * Thrown before anything is written when an image can't be decoded. Routes send 400 with `message`, which names the
 * file.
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
 * Display name for an image passed to writeCharacterData(): the upload's original name if `inputFile` is the
 * request's upload, else its basename.
 * @param {string|Buffer} inputFile
 * @param {import('express').Request} request
 * @returns {string}
 */
function imageDisplayName(inputFile, request) {
    if (Buffer.isBuffer(inputFile)) {
        return 'the card\'s image';
    }
    const file = request?.file;
    if (file && path.resolve(path.join(file.destination, file.filename)) === path.resolve(inputFile)) {
        return file.originalname || path.basename(inputFile);
    }
    return path.basename(inputFile);
}

/**
 * Sends 400 with the message for an ImageReadError, else 500.
 * @param {import('express').Response} response
 * @param {unknown} err
 */
async function sendWriteFailure(response, err) {
    if (await sentDamaged(response, err)) return;
    if (err instanceof ImageReadError) {
        return response.status(400).send(err.message);
    }
    return response.sendStatus(500);
}


/**
 * Whole characters, each with `card_greetings` (readCardGreetings()).
 * @param {import('express').Request} request
 * @param {bigint[]} characters
 * @param {{ shown?: boolean }} [o] `shown`: a damaged character is given as its `LibraryEngine.damagedItem` instead of
 *   throwing
 * @returns {Promise<(Record<string, any> | null)[]>} null for one that is gone or in the bin
 */
async function characterObjects(request, characters, { shown = false } = {}) {
    const { lib } = await requestStore(request);
    const entities = (await lib.entities(characters)).map(e => (e && (e.damaged || (!e.binned && e.type === TYPE.character)) ? e : null));
    const readable = /** @type {import('../library-engine.js').StoredEntity[]} */ (entities.filter(e => e !== null && !(shown && e.damaged)));
    const tagKeys = new Map((await lib.tagKeys(readable, { shown })).map((k, i) => [readable[i].id, k]));
    const stats = await lib.chatStats(readable.map(e => e.id));
    return Promise.all(entities.map(async e => {
        if (!e) return null;
        const card = await lib.assembled(e).catch(error => {
            if (shown && error instanceof DamagedItem) return null;
            throw error;
        });
        if (card === null) return lib.damagedItem(e.id);
        const json = JSON.stringify(card);
        const character = getCharaCardV2(JSON.parse(json), false);
        character.id = String(e.id);
        character.lists = listsOf(e);
        character.avatar = e.key;
        character.card_revision = String(e.version);
        assignThumbnails(character, thumbnailsOf(e, 'avatar'));
        character.json_data = json;
        character.date_added = e.added;
        character.chat_size = stats.get(e.id)?.chat_size ?? 0;
        character.date_last_chat = stats.get(e.id)?.date_last_chat ?? 0;
        character.data_size = e.dataSize ?? calculateDataSize(character.data);
        character.fav = e.fav;
        setAtPath(character, 'data.extensions.fav', e.fav);
        character.tag_ids = tagKeys.get(e.id) ?? [];
        const allow = e.values.find(v => v.field === FIELD.allow_global_styles);
        if (allow?.json !== undefined) character.allow_global_styles = !!JSON.parse(allow.json);
        const greetings = cardGreetingListOf(e);
        character.card_greetings = { ids: greetings.ids, texts: greetings.texts, default_index: greetings.defaultIndex, revision: String(e.version) };
        return character;
    }));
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
 * @param {unknown} value a `LISTS` value or absent
 * @returns {{ lists?: string[] } | null} null if there is no such list
 */
function listIn(value) {
    if (value === undefined || value === '') return {};
    return Object.values(LISTS).includes(/** @type {any} */ (value)) ? { lists: [String(value)] } : null;
}

/** Makes a character from the form's fields, in the list `list` (default Characters). Answers `{ character, avatar }`. */
router.post('/create', async function (request, response) {
    try {
        const inList = listIn(request.body?.list);
        if (!request.body || !inList) return response.sendStatus(400);

        request.body.ch_name = sanitize(request.body.ch_name);

        const initialFav = normalizeFav(request.body.fav);
        const charaData = charaFormatData(request.body);
        charaData.create_date = new Date().toISOString();
        omitFavField(charaData);
        const char = JSON.stringify(charaData);
        const extension = request.file ? await imageFileExtension(path.join(request.file.destination, request.file.filename), request.file.originalname) : 'png';
        const target = { avatar: `${await mintCharacterId(request.user.directories)}.${extension}`, ...inList };

        /** @type {bigint} */
        let character;
        if (!request.file) {
            character = await writeCharacter(request, target, char, { fav: initialFav });
        } else {
            const crop = tryParse(request.query.crop);
            const uploadPath = path.join(request.file.destination, request.file.filename);
            try {
                character = await writeCharacter(request, target, char, { image: uploadPath, crop, fav: initialFav });
            } finally {
                fs.unlinkSync(uploadPath);
            }
        }
        const tagIds = [request.body.tag_ids ?? []].flat().filter(id => typeof id === 'string' && id !== '');
        // `tag_uses`: JSON `{ [tag id]: boolean }`, the draft's switched uses of its tags.
        const tagUses = tryParse(request.body.tag_uses);
        if (tagIds.length > 0) {
            const { lib } = await requestStore(request);
            const unassigned = [];
            for (const tagId of tagIds) {
                const result = await lib.tags.assign(character, tagId).catch((error) => {
                    console.error(`[characters/create] Assigning tag ${tagId} to ${character} failed:`, error);
                    return null;
                });
                if (result?.result !== 'ok') unassigned.push(tagId);
                const isPublic = tagUses && typeof tagUses === 'object' ? tagUses[tagId] : undefined;
                if (typeof result?.assigned === 'string' && typeof isPublic === 'boolean') await lib.tags.setUse(character, result.assigned, isPublic);
            }
            if (unassigned.length > 0) response.setHeader('X-Unassigned-Tag-Ids', JSON.stringify(unassigned));
        }
        return response.send({ character: String(character), avatar: target.avatar });
    } catch (err) {
        console.error(err);
        sendWriteFailure(response, err);
    }
});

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
 * @param {{ image?: string | null, crop?: unknown }} picture `image`: a file, or null for none; left out, only the crop is changed
 * @returns {Promise<boolean>} false if the character is gone
 * @throws {ImageReadError}
 */
export async function pictureCharacter(request, character, { image, crop }) {
    const data = await readCardContent(request.user.directories, character);
    if (data === undefined) return false;
    await writeCharacter(request, character, data, { image, crop });
    return true;
}

router.post('/rename', requireCharacter, async function (request, response) {
    if (!request.body.new_name) {
        return response.sendStatus(400);
    }

    try {
        const found = await renameCharacter(request, characterOf(request), sanitize(request.body.new_name), { pastChats: request.body.rename_past_chats === true });
        return response.sendStatus(found ? 204 : 404);
    } catch (err) {
        console.error(err);
        return sendWriteFailure(response, err);
    }
});

router.post('/edit-avatar', requireCharacter, async function (request, response) {
    try {
        if (!request.file) {
            return response.status(400).send('Error: no file uploaded');
        }

        const uploadPath = path.join(request.file.destination, request.file.filename);
        if (!fs.existsSync(uploadPath)) {
            return response.status(400).send('Error: uploaded file does not exist');
        }
        try {
            const found = await pictureCharacter(request, characterOf(request), { image: uploadPath, crop: tryParse(request.query.crop) });
            if (!found) return response.status(404).send('Error: character does not exist');
        } finally {
            fs.unlinkSync(uploadPath);
        }

        // Reset images caches
        cacheBuster.bust(request, response);

        return response.sendStatus(200);
    } catch (err) {
        console.error('An error occurred while editing avatar', err);
        return sendWriteFailure(response, err);
    }
});

router.post('/crop', requireCharacter, async function (request, response) {
    try {
        const found = await pictureCharacter(request, characterOf(request), { crop: normalizeCrop(request.body.crop) });
        if (!found) return response.status(404).send('Error: character does not exist');
        return response.sendStatus(200);
    } catch (err) {
        console.error('An error occurred while cropping an avatar', err);
        return sendWriteFailure(response, err);
    }
});

router.post('/remove-avatar', requireCharacter, async function (request, response) {
    try {
        const found = await pictureCharacter(request, characterOf(request), { image: null });
        if (!found) return response.status(404).send('Error: character does not exist');
        cacheBuster.bust(request, response);
        return response.sendStatus(200);
    } catch (err) {
        console.error('An error occurred while removing an avatar', err);
        return sendWriteFailure(response, err);
    }
});

const UNSET_SENTINEL = '__@@UNSET@@__';

/** Maximum number of characters processed in parallel during bulk merge */
const BULK_MERGE_CONCURRENCY = 10;

/**
 * Removes any key from `target` whose value in `source` is {@link UNSET_SENTINEL}. Called after {@link deepMerge}.
 * @param {object} target The merged character object to clean up
 * @param {object} source The original update payload (pre-merge clone)
 */
function processUnsetSentinels(target, source) {
    for (const key of Object.keys(source)) {
        if (source[key] === UNSET_SENTINEL) {
            delete target[key];
        } else if (isPlainObject(source[key]) && isPlainObject(target[key])) {
            processUnsetSentinels(target[key], source[key]);
        }
    }
}

/**
 * @param {bigint} id
 * @param {object} updateData The merge payload to apply
 * @param {import("express").Request} request Express request object
 * @param {((data: any) => boolean) | null} [shouldSkip] Used for bulk merge filtering.
 * @param {{ destination: string, filename: string } | null} [avatarUpload] uploaded replacement image
 * @returns {Promise<{ok: boolean, error?: string, skipped?: boolean, hashes?: Object<string, number>}>}
 */
export async function mergeCharacterUpdate(id, updateData, request, shouldSkip = null, avatarUpload = null) {
    const pngStringData = await readCardContent(request.user.directories, id);
    if (!pngStringData) {
        return { ok: false, error: 'Invalid character file' };
    }

    let character = JSON.parse(pngStringData);

    if (typeof shouldSkip === 'function' && shouldSkip(character)) {
        return { ok: false, skipped: true };
    }

    const update = structuredClone(updateData);
    delete update.json_data;
    delete character.json_data;

    const forbiddenGreetingPaths = ['data.alternate_greetings', 'data.first_mes', 'alternate_greetings', 'first_mes'];
    const touchedGreetingPaths = forbiddenGreetingPaths.filter(p => getAtPath(update, p) !== undefined);
    if (touchedGreetingPaths.length > 0) {
        return { ok: false, error: 'greeting-fields-forbidden', touchedGreetingPaths };
    }

    const loadedFieldHashes = update._loadedFieldHashes;
    delete update._loadedFieldHashes;
    if (loadedFieldHashes && typeof loadedFieldHashes === 'object') {
        const conflictingFields = [];
        for (const [v2Path, loadedHash] of Object.entries(loadedFieldHashes)) {
            const currentValue = getAtPath(character, v2Path);
            const currentHash = getStringHash(JSON.stringify(currentValue !== undefined ? currentValue : null));
            if (currentHash !== loadedHash) {
                conflictingFields.push(v2Path);
            }
        }
        if (conflictingFields.length > 0) {
            return { ok: false, error: 'conflict', conflictingFields };
        }
    }

    const favRequested = update.fav !== undefined || update.data?.extensions?.fav !== undefined;

    character = deepMerge(character, update);
    processUnsetSentinels(character, update);
    const requestedFav = normalizeFav(character.fav ?? character.data?.extensions?.fav);
    omitFavField(character);
    omitChatField(character);

    const validator = new TavernCardValidator(character);
    if (!validator.validate()) {
        return { ok: false, error: validator.lastValidationError ?? 'Validation failed' };
    }

    const image = avatarUpload ? path.join(avatarUpload.destination, avatarUpload.filename) : undefined;
    const crop = avatarUpload ? tryParse(request.query.crop) : undefined;
    await writeCharacter(request, id, JSON.stringify(character), { image, crop });
    if (favRequested) await (await requestStore(request)).lib.setFav(id, requestedFav);

    let hashes;
    if (loadedFieldHashes && typeof loadedFieldHashes === 'object') {
        hashes = {};
        for (const v2Path of Object.keys(loadedFieldHashes)) {
            const currentValue = getAtPath(character, v2Path);
            hashes[v2Path] = getStringHash(JSON.stringify(currentValue !== undefined ? currentValue : null));
        }
    }

    return { ok: true, hashes };
}

/**
 * Token counts of the saved card's fields, as the character editor shows them.
 * @param {import('express').Request} request
 * @param {bigint} character
 */
async function savedCardCounts(request, character) {
    try {
        const card = await wholeCharacter(request, character);
        return card ? await cardTokenCounts(request, { character, card }) : null;
    } catch (error) {
        console.error('Could not count the saved card:', error);
        return null;
    }
}

/**
 * Merges card data into one character, `character`, or into many: those in `characters`, all if that is empty, of which
 * `filter` can leave some out.
 */
router.post('/merge-attributes', async function (request, response) {
    try {
        if (request.file && typeof request.body.payload === 'string') {
            let parsedBody;
            try {
                parsedBody = JSON.parse(request.body.payload);
            } catch {
                return response.status(400).send({ message: 'Invalid payload JSON' });
            }
            request.body = parsedBody;
        }

        if (Array.isArray(request.body.characters)) {
            const { data, filter } = request.body;
            const named = idsIn(request.body.characters);
            if (named === null) return response.status(400).send({ message: 'characters takes ids.' });

            if (!isPlainObject(data)) {
                return response.status(400).send({ message: 'No valid update data provided.' });
            }

            /** @type {string[]} */
            const updated = [];
            /** @type {string[]} */
            const skipped = [];
            /** @type {string[]} */
            const failed = [];

            const processOne = async (/** @type {bigint} */ id) => {
                try {
                    /** @type {(character: object) => boolean} */
                    let shouldSkip = () => false;

                    if (filter && typeof filter.path === 'string' && 'equals' in filter) {
                        shouldSkip = (character) => getAtPath(character, filter.path) !== filter.equals;
                    } else if (filter && typeof filter.path === 'string') {
                        shouldSkip = (character) => {
                            const value = getAtPath(character, filter.path);
                            return value === undefined;
                        };
                    }

                    const result = await mergeCharacterUpdate(id, data, request, shouldSkip);
                    if (result.ok) {
                        updated.push(String(id));
                    } else if (result.skipped) {
                        skipped.push(String(id));
                    } else {
                        console.warn(`Bulk merge failed for ${id}:`, result.error);
                        failed.push(String(id));
                    }
                } catch (error) {
                    console.error(`Bulk merge failed for ${id}:`, error);
                    failed.push(String(id));
                }
            };

            let batch = [];
            for await (const id of named.length > 0 ? named : everyCharacter(request)) {
                batch.push(id);
                if (batch.length < BULK_MERGE_CONCURRENCY) continue;
                await Promise.allSettled(batch.map(processOne));
                batch = [];
            }
            await Promise.allSettled(batch.map(processOne));

            return response.send({ updated, skipped, failed });
        }

        const { character: named, ...update } = request.body;
        const character = idIn(named);
        if (character === null) return response.status(400).send({ message: 'character takes an id.' });

        let result;
        if (request.file) {
            const uploadPath = path.join(request.file.destination, request.file.filename);
            try {
                result = await mergeCharacterUpdate(character, update, request, null, request.file);
                if (result.ok) cacheBuster.bust(request, response);
            } finally {
                if (fs.existsSync(uploadPath)) fs.unlinkSync(uploadPath);
            }
        } else {
            result = await mergeCharacterUpdate(character, update, request);
        }

        if (result.ok) {
            const counts = await savedCardCounts(request, character);
            response.status(200).json({ ...(result.hashes ? { hashes: result.hashes } : {}), ...(counts ? { card_token_counts: counts } : {}) });
        } else if (result.error === 'conflict' && result.conflictingFields) {
            response.status(409).json({ error: 'conflict', conflictingFields: result.conflictingFields });
        } else if (result.error === 'greeting-fields-forbidden') {
            response.status(400).json({
                error: 'greeting-fields-forbidden',
                touchedGreetingPaths: result.touchedGreetingPaths,
                message: 'first_mes and alternate_greetings cannot be written through /merge-attributes; greetings have operations of their own.',
            });
        } else {
            console.warn(result.error);
            response.status(400).send({ message: `Validation failed for ${character}`, error: result.error });
        }
    } catch (exception) {
        if (await sentDamaged(response, exception)) return;
        response.status(500).send({ message: 'Unexpected error while saving character.', error: exception.toString() });
    }
});


/** @typedef {import('../greeting-items.js').GreetingModel} GreetingModel */

/**
 * @param {import('../user-stores.js').UserStore} store
 * @param {import('../users.js').UserDirectoryList} directories
 * @param {bigint} id
 * @param {(model: GreetingModel) => {ok: boolean, reason?: string, same?: number, sameId?: number, model?: GreetingModel, position?: number, id?: number, sourcePosition?: number, targetPosition?: number}} op
 * @returns {Promise<{ok: boolean, reason?: string, status?: number, same?: number, sameId?: number, greetings?: string[], ids?: number[], hashes?: number[], defaultPosition?: number|null, position?: number, id?: number, sourcePosition?: number, targetPosition?: number, baseRevision?: string, revision?: string}>}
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
    const baseRevision = String(stored.version);
    const { greetings } = result.model;
    const edited = {
        ok: true,
        baseRevision,
        revision: baseRevision,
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
    const written = await lib.character(id, { fields: [], lists: [] });
    return { ...edited, revision: written ? String(written.version) : baseRevision };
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
 * Changes a character's greetings. Openings of histories that had a changed text follow it; an edit emits
 * `greeting-edited`.
 * @param {{ directories: import('../users.js').UserDirectoryList, store: import('../user-stores.js').UserStore,
 *   character: bigint, change: import('../greeting-ops.js').GreetingChange }} p
 */
export function changeGreetings(p) {
    return inGreetingQueue(p, async () => {
        const { directories, store, character, change } = p;
        if (change.op !== 'edit') return runGreetingOperation(store, directories, character, greetingOperation(change));
        const result = await store.lib.editGreeting(character, change.id, change.hash, change.text);
        if (result.ok && result.changed) await greetingEdited(store, result.card, { id: change.id, text: change.text }, { base_revision: result.baseRevision, revision: result.revision });
        return result;
    });
}

/**
 * Writes a greeting via `edit` with history (`LibraryEngine.writeGreeting`) in the character's greeting queue,
 * relinks openings that matched the old text, and emits `greeting-edited`.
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
        await greetingEdited(store, written.card, { id, text: String(written.value) }, { base_revision: written.baseRevision, revision: written.revision });
        return written;
    });
}

/**
 * @param {import('../user-stores.js').UserStore} store
 * @param {bigint} card
 * @param {{ id: number, text: string }} edit
 * @param {{ base_revision: string, revision: string }} revisions
 */
async function greetingEdited(store, card, { id, text }, revisions) {
    const moves = await store.chats.linkGreetingMatches(card, { id, text }, { user: store.handle });
    store.events.emit('greeting-edited', { card, edit: { id, text, hash: hashGreetingText(text) }, ...revisions, moves });
}

/**
 * Yields the characters of every list in name order, paged.
 * @param {import('express').Request} request
 * @returns {AsyncGenerator<bigint, void, undefined>}
 */
async function* everyCharacter(request) {
    const { lib } = await requestStore(request);
    /** @type {string | undefined} */
    let cursor;
    for (;;) {
        const page = await lib.query({ within: { characters: true, personas: true }, sortField: 'name', limit: EVERY_PAGE, cursor, includeRows: false, includeTotal: false, includeHashes: true });
        if (page === 'invalid-cursor') throw new Error('everyCharacter(): cursor refused');
        for (const row of page.hashRows ?? []) yield BigInt(row.id);
        if (typeof page.cursor !== 'string' || !page.hashRows?.length) return;
        cursor = page.cursor;
    }
}

const EVERY_PAGE = 500;

/** Marks a character or history, `id`, as a favorite, or not: `fav`, or with `toggle` the other way around. */
router.post('/fav', async function (request, response) {
    try {
        const { fav, toggle } = request.body ?? {};
        const id = idIn(request.body?.id);
        if (id === null) return response.status(400).send({ error: true, reason: 'id-required' });
        const { lib } = await requestStore(request);
        const now = toggle === true ? !(await lib.entities([id], { fields: [], lists: [] }))[0]?.fav : normalizeFav(fav);
        if (await lib.setFav(id, now) === null) return response.sendStatus(404);
        return response.send({ fav: now });
    } catch (err) {
        if (await sentDamaged(response, err)) return;
        console.error('[characters/fav] Failed to update favorite status:', err);
        return response.status(500).send({ error: true });
    }
});

router.post('/allow-global-styles', requireCharacter, async function (request, response) {
    try {
        const { allowed } = request.body;
        const { lib } = await requestStore(request);
        const updated = await lib.setAllowGlobalStyles(characterOf(request), allowed === true || allowed === 'true');
        return response.sendStatus(updated ? 204 : 404);
    } catch (err) {
        if (await sentDamaged(response, err)) return;
        console.error('[characters/allow-global-styles] Failed to update:', err);
        return response.status(500).send({ error: true });
    }
});

/**
 * Puts characters in the bin together, with what is said to go along. Tabs showing histories that go are closed.
 * @param {import('express').Request} request
 * @param {bigint[]} characters
 * @param {{ along?: import('../bin.js').Along, keepPictures?: boolean }} options
 * @returns {Promise<{ gone: bigint[] } | { linked: import('@st/characters/protocol').Linked } | { error: string }>} `gone`: those
 *   that were there no more, the others are deleted; else nothing was: `linked` could go along, as `deleteCharacters` says
 */
async function deleteTogether(request, characters, { along, keepPictures }) {
    const store = await requestStore(request);
    const actor = { user: store.handle, session: sessionHeaderOf(request) ?? null };
    /** @type {bigint[]} */
    const gone = [];
    for (let left = characters; left.length > 0;) {
        const deleted = await deleteCharacters(store, request.user.directories, left, { along, keepPictures, actor });
        if ('missing' in deleted) {
            if (deleted.missing === 'along') return { error: 'something that was to go along is gone' };
            const missing = new Set(deleted.missing);
            gone.push(...missing);
            left = left.filter(id => !missing.has(id));
            continue;
        }
        if (!('histories' in deleted)) return { linked: linkedShown(deleted.linked, left.length) };
        await tabs
            .historiesDeleted(uiUser(request), deleted.histories.map(String))
            .catch((error) => console.error('[characters/delete] failed to close chat tabs:', error));
        break;
    }
    return { gone };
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

router.post('/metadata/batch-import/begin', async function (request, response) {
    try {
        (await requestStore(request)).lib.beginBatch();
        return response.sendStatus(204);
    } catch (err) {
        console.error('[characters/metadata/batch-import] Failed to begin:', err);
        return response.status(500).send({ error: true });
    }
});

router.post('/metadata/batch-import/end', async function (request, response) {
    try {
        (await requestStore(request)).lib.endBatch();
        return response.sendStatus(204);
    } catch (err) {
        console.error('[characters/metadata/batch-import] Failed to end:', err);
        return response.status(500).send({ error: true });
    }
});

const QUERY_RANGE_FIELDS = new Set(['create_date', 'date_last_chat', 'chat_size', 'data_size', 'closed_folders']);
const QUERY_RANGE_TAG_PREFIX = 'tag:';

/**
 * @param {string} field
 */
function isQueryRangeField(field) {
    return QUERY_RANGE_FIELDS.has(field) || (field.startsWith(QUERY_RANGE_TAG_PREFIX) && field.length > QUERY_RANGE_TAG_PREFIX.length);
}

/** @typedef {Record<string, { min?: number, max?: number }>} QueryRanges */

/**
 * @param {unknown} raw
 * @returns {QueryRanges | undefined | null}
 */
export function parseQueryRanges(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    /** @type {QueryRanges} */
    const ranges = {};
    for (const [field, bound] of Object.entries(raw)) {
        if (!isQueryRangeField(field)) return null;
        if (!bound || typeof bound !== 'object' || Array.isArray(bound)) return null;
        /** @type {{ min?: number, max?: number }} */
        const checked = {};
        for (const end of /** @type {const} */ (['min', 'max'])) {
            const value = /** @type {any} */ (bound)[end];
            if (value === undefined || value === null) continue;
            if (typeof value !== 'number' || !Number.isFinite(value)) return null;
            checked[end] = value;
        }
        if (Object.keys(checked).length > 0) ranges[field] = checked;
    }
    return Object.keys(ranges).length > 0 ? ranges : undefined;
}

/**
 * Leaves out what is in closed folders, for an unsearched list.
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {{ ranges?: QueryRanges }} filter
 */
async function hideClosedFolderMembers(lib, filter) {
    const closed = await lib.store.tagPage({ sort: 0, folders: true, folderType: 'CLOSED', limit: 1 });
    if (closed.ids.length === 0) return;
    filter.ranges = { ...filter.ranges, closed_folders: { max: 0 } };
}

/**
 * Keeps only what carries the folder's tag; an ordinary tag filter, combined with the query's own.
 * @param {{ tags?: { include?: string[], exclude?: string[], mode?: string }, ranges?: QueryRanges }} filter
 * @param {string} folder a folder's tag id
 */
function filterToFolder(filter, folder) {
    const include = Array.isArray(filter.tags?.include) ? filter.tags.include : [];
    if (filter.tags?.mode === 'or' && include.length > 0) {
        filter.ranges = { ...filter.ranges, [`tag:${folder}`]: { min: 1 } };
        return;
    }
    filter.tags = { ...filter.tags, include: [...new Set([...include, folder])], mode: 'and' };
}

const QUERY_SORT_FIELDS = new Set(['name', 'date_added', 'date_last_chat', 'chat_size', 'fav', 'create_date', 'data_size', 'random', 'search']);

const DEFAULT_QUERY_PAGE_SIZE = 500;
const MAX_QUERY_PAGE_SIZE = 2000;
const POSITION_PAGE_SIZE = 20_000;

/** @typedef {{ status: number, body: object } | { hashes: Parameters<typeof serializeQueryHashesBinary>[0] }} QueryReply */

/**
 * @param {number} status
 * @param {object} body
 * @returns {QueryReply}
 */
function queryReply(status, body) {
    return { status, body };
}

/**
 * @param {import('../library-engine.js').LibraryEngine} lib
 */
async function queryVersion(lib) {
    const token = `l${lib.store.durableEnd()}`;
    const seq = await lib.changesEnd();
    return { seq, token };
}

/**
 * What a list shows of the library: `filter.lists` names what to look through, of `characters` (the default),
 * `personas` and `histories`; `filter.folder` leads it with folders. Characters, histories and lorebooks are named by id.
 * @param {import('express').Request} request
 * @param {object} body
 * @param {{ onlyIds?: boolean }} [o] `onlyIds`: for `positionOf`, a body of `folderIds`, `ids` and `cursor`
 * @returns {Promise<QueryReply>}
 */
async function runQuery(request, body, { onlyIds = false } = {}) {
    const filter = { ...(body.filter ?? {}) };
    const sort = body.sort ?? {};
    const include = Array.isArray(body.include) ? body.include : ['rows', 'total'];
    const lists = filter.lists ?? ['characters'];
    if (!Array.isArray(lists) || lists.length === 0 || lists.some(list => !VIEW_LISTS.includes(list))) {
        return queryReply(400, { error: true, reason: 'invalid-lists', message: `filter.lists takes some of: ${VIEW_LISTS.join(', ')}.` });
    }
    const within = Object.fromEntries(lists.map(list => [list, true]));
    const only = filter.ids === undefined ? undefined : idsIn(filter.ids);
    const excluded = filter.excludeIds === undefined ? undefined : idsIn(filter.excludeIds);
    const world = filter.world === undefined ? undefined : idIn(filter.world);
    if (only === null || excluded === null || world === null) {
        return queryReply(400, { error: true, reason: 'invalid-id', message: 'filter.ids, filter.excludeIds and filter.world take ids.' });
    }
    const searchTerm = typeof filter.search === 'string' ? filter.search.trim() : '';
    if (sort.field === 'search' && !searchTerm) {
        return queryReply(400, { error: true, reason: 'search-sort-requires-search', message: 'sort.field "search" requires a non-empty filter.search.' });
    }
    if (sort.field !== undefined && !QUERY_SORT_FIELDS.has(sort.field)) {
        return queryReply(400, { error: true, reason: 'invalid-sort-field' });
    }
    if (filter.ranges !== undefined) {
        const ranges = parseQueryRanges(filter.ranges);
        if (ranges === null) {
            return queryReply(400, { error: true, reason: 'invalid-ranges', message: `filter.ranges takes { field: { min?, max? } } with numbers, for: ${[...QUERY_RANGE_FIELDS].join(', ')}.` });
        }
        filter.ranges = ranges;
    }
    const seed = Number(sort.seed);
    if (sort.field === 'random' && !Number.isFinite(seed)) {
        return queryReply(400, { error: true, reason: 'random-seed-required', message: 'sort.field "random" requires a finite sort.seed - design doc §5.3 decision 10, the client mints and persists this (public/scripts/random-sort.js).' });
    }
    const tie = sort.field === 'search' && sort.tie && typeof sort.tie === 'object' ? sort.tie : undefined;
    if (tie !== undefined && (!QUERY_SORT_FIELDS.has(tie.field) || tie.field === 'search')) {
        return queryReply(400, { error: true, reason: 'invalid-sort-field', message: 'sort.tie.field takes a list sort field.' });
    }
    const tieSeed = Number(tie?.seed);
    if (tie?.field === 'random' && !Number.isFinite(tieSeed)) {
        return queryReply(400, { error: true, reason: 'random-seed-required', message: 'sort.tie.field "random" requires a finite sort.tie.seed.' });
    }
    for (const part of include) {
        if (part !== 'rows' && part !== 'total' && part !== 'hashes' && part !== 'hidden') {
            return queryReply(400, { error: true, reason: 'include-not-supported', message: `include: "${part}" is not implemented yet.` });
        }
    }
    const includeHidden = include.includes('hidden');
    const includeRows = include.includes('rows');
    const includeTotal = include.includes('total') || includeHidden;
    const includeHashes = include.includes('hashes');
    if (includeHashes && includeRows) {
        return queryReply(400, { error: true, reason: 'hashes-and-rows-exclusive', message: 'include cannot have both "rows" and "hashes" in the same request.' });
    }

    const folderCase = filter.folder;
    if (folderCase !== undefined) {
        if (typeof folderCase !== 'string' || folderCase === '') {
            return queryReply(400, { error: true, reason: 'invalid-folder', message: 'filter.folder takes "none" or a folder\'s tag id.' });
        }
    }
    const folderOrder = filter.folderOrder ?? 'manual';
    delete filter.folderOrder;
    if (!FOLDER_ORDERS.has(folderOrder)) {
        return queryReply(400, { error: true, reason: 'invalid-folder-order', message: `filter.folderOrder takes one of: ${[...FOLDER_ORDERS].join(', ')}.` });
    }

    const store = await requestStore(request);
    const { lib } = store;
    // Only an unsearched list has folder rows and hides closed folders' members; a search matches by fields alone, and a
    // folder case is only a tag filter.
    const listsFolders = folderCase === 'none' && searchTerm === '';
    delete filter.folder;
    if (listsFolders) await hideClosedFolderMembers(lib, filter);
    else if (folderCase !== undefined && folderCase !== 'none') filterToFolder(filter, folderCase);

    const page = Number.isFinite(Number(body.page)) && Number(body.page) >= 1 ? Math.trunc(Number(body.page)) : 1;
    const pageSize = Number.isFinite(Number(body.pageSize)) && Number(body.pageSize) > 0
        ? Math.min(Math.trunc(Number(body.pageSize)), onlyIds ? POSITION_PAGE_SIZE : MAX_QUERY_PAGE_SIZE)
        : DEFAULT_QUERY_PAGE_SIZE;

    const { seq, token } = await queryVersion(lib);
    const draws = typeof body.draws === 'string' && DRAWING_LISTS.has(body.draws) ? body.draws : null;
    if (!draws && typeof body.ifToken === 'string' && body.ifToken.length > 0 && body.ifToken === token) {
        return queryReply(200, { seq, token, unchanged: true });
    }

    const cursorIn = typeof body.cursor === 'string' ? body.cursor : undefined;
    const lead = listsFolders
        ? await listLead(lib, { order: folderOrder, offset: (page - 1) * pageSize, limit: pageSize, cursor: cursorIn, includeTotal })
        : folderCase !== undefined && isFolderCursor(cursorIn)
            ? 'invalid-cursor'
            : { rows: [], entities: { offset: (page - 1) * pageSize, limit: pageSize, cursor: cursorIn }, total: undefined };
    if (lead === 'invalid-cursor') {
        return queryReply(400, { error: true, reason: 'invalid-cursor', message: 'Cursor is for a different sort; retry without it.' });
    }
    const leadEndsPage = lead.entities.limit === 0;
    const relevance = sort.field === 'search';
    const folder = onlyIds || folderCase === undefined || folderCase === 'none' ? undefined : await shownFolder(lib, folderCase);
    if (!onlyIds) await lib.withFolderMembers(lead.rows, {
        sortField: relevance ? tie?.field : sort.field,
        sortOrder: relevance ? tie?.order : sort.order,
        seed: relevance ? tieSeed : seed,
        within,
    });

    const result = leadEndsPage && !includeTotal && !includeHidden ? { rows: [], hashRows: [] } : await lib.query({
        within,
        tags: filter.tags,
        fav: typeof filter.fav === 'boolean' ? filter.fav : undefined,
        world,
        ranges: filter.ranges,
        excludeIds: excluded,
        ids: only,
        sortField: sort.field,
        sortOrder: sort.order,
        seed,
        ...(tie ? { tieSortField: tie.field, tieSortOrder: tie.order, tieSeed } : {}),
        offset: lead.entities.cursor === undefined ? lead.entities.offset : 0,
        limit: lead.entities.limit,
        cursor: lead.entities.cursor,
        includeRows: includeRows && !leadEndsPage,
        includeIds: onlyIds,
        includeTotal,
        includeHashes: includeHashes && !leadEndsPage,
        includeHidden,
        ...(searchTerm ? { search: searchTerm } : {}),
    });
    if (result === 'invalid-cursor') {
        return queryReply(400, { error: true, reason: 'invalid-cursor', message: 'Cursor is for a different sort; retry without it.' });
    }

    if (onlyIds) {
        const { cursor } = /** @type {{ cursor?: string }} */ (leadEndsPage ? lead : result);
        const { ids = [] } = /** @type {{ ids?: string[] }} */ (result);
        return queryReply(200, { folderIds: lead.rows.map(row => row.id), ids, ...(cursor === undefined ? {} : { cursor }) });
    }

    const listed = /** @type {{ id: string }[]} */ ((includeHashes ? result.hashRows : result.rows) ?? []);
    const extra = leadEndsPage
        ? (lead.cursor === undefined ? {} : { cursor: lead.cursor })
        : {
            ...(result.more ? { more: true } : {}),
            ...(typeof result.cursor === 'string' ? { cursor: result.cursor } : {}),
        };
    const leadRows = lead.rows;
    const leadThings = [...leadRows.flatMap(r => (r.thing === undefined ? [] : [r.thing])), ...(folder ? [folder.thing] : [])];
    const total = includeTotal
        ? { count: Number(result.total) + (lead.total?.count ?? 0), approx: !!result.approxTotal || !!lead.total?.approx }
        : undefined;

    const nameStyles = draws ? await pageNameStyles(request, draws, [...listed.map(row => row.id), ...leadThings], { adding: body.drawsMore === true }) : undefined;

    if (includeHashes) {
        /** @type {object[] | undefined} */
        let favHashRows;
        if (body.favs && typeof body.favs === 'object' && !Array.isArray(body.favs)) {
            const favs = await runQuery(request, { filter: body.favs.filter, sort: body.favs.sort, page: 1, pageSize: body.favs.pageSize, include: ['hashes'] });
            if (!('hashes' in favs)) return favs;
            favHashRows = favs.hashes.hashRows;
        }
        return {
            hashes: {
                seq, token, total: total?.count, approxTotal: !!total?.approx, hashRows: result.hashRows ?? [],
                ...(leadRows.length > 0 ? { leadRows } : {}),
                ...(folder ? { folder } : {}),
                ...extra,
                ...(nameStyles ? { nameStyles } : {}),
                ...(includeHidden ? { hidden: Number(result.hidden), approxHidden: !!result.approxHidden } : {}),
                ...(favHashRows ? { favHashRows } : {}),
            },
        };
    }
    /** @type {Record<string, unknown>} */
    const payload = { seq, token, ...extra, ...(folder ? { folder } : {}), ...(nameStyles ? { nameStyles } : {}) };
    if (includeRows) {
        payload.rows = [...leadRows.map(item => ({ type: 'folder', item })), ...(result.rows ?? []).map(({ type, item }) => ({ type, item }))];
    }
    if (total && include.includes('total')) payload.total = total.approx ? `~${total.count}` : total.count;
    if (includeHidden) payload.hidden = result.approxHidden ? `~${result.hidden}` : result.hidden;
    return queryReply(200, payload);
}

async function handleQuery(request, response) {
    try {
        const reply = await runQuery(request, request.body ?? {});
        if ('hashes' in reply) return sendHashQueryResponse(response, reply.hashes);
        return response.status(reply.status).send(reply.body);
    } catch (err) {
        console.error('[characters/query] Query failed:', err);
        return response.status(500).send({ error: true });
    }
}

router.post('/query', (request, response) => withSearchTiming(response, () => handleQuery(request, response)));

/**
 * Where `row` is in the list of `query`, from 0; null if it isn't in it.
 * @param {import('express').Request} request
 * @param {{ filter: Record<string, any>, sort?: object }} query as for `runQuery`
 * @param {{ type: string, id: string }} row
 * @returns {Promise<{ position: number | null } | { refused: any }>} `refused`: `runQuery`'s reply to a query it doesn't take
 */
async function positionOf(request, { filter, sort }, row) {
    const isFolder = row.type === 'folder';
    const ask = async (/** @type {object} */ body) => {
        const reply = /** @type {any} */ (await runQuery(request, { sort, include: [], pageSize: POSITION_PAGE_SIZE, ...body }, { onlyIds: true }));
        return reply.status === 200 ? { ...reply.body, refused: null } : { refused: reply };
    };
    if (!isFolder && idIn(row.id) === null) return { position: null };
    if (!isFolder) {
        // Asked alone first, so that the list isn't gone through for a row it doesn't have.
        const ids = Array.isArray(filter.ids) && !filter.ids.map(String).includes(row.id) ? [] : [row.id];
        const alone = await ask({ filter: { ...filter, ids } });
        if (alone.refused) return alone;
        if (!alone.ids.includes(row.id)) return { position: null };
    }
    let before = 0;
    /** @type {string | undefined} */
    let cursor;
    do {
        const page = await ask({ filter, cursor });
        if (page.refused) return page;
        const at = (isFolder ? page.folderIds : page.ids).indexOf(row.id);
        if (at !== -1) return { position: before + (isFolder ? 0 : page.folderIds.length) + at };
        if (isFolder && page.ids.length > 0) break;
        before += page.folderIds.length + page.ids.length;
        cursor = page.cursor;
    } while (cursor !== undefined);
    return { position: null };
}

/** Where `row`, `{ type, id }`, is in the list `/query` gives for `filter` and `sort`: `{ position }`, null if nowhere. */
router.post('/position', async function (request, response) {
    try {
        const { filter, sort, row } = request.body ?? {};
        if (typeof row?.type !== 'string' || typeof row.id !== 'string') return response.sendStatus(400);
        const found = await positionOf(request, { filter: filter ?? {}, sort }, row);
        return 'refused' in found ? response.status(found.refused.status).send(found.refused.body) : response.send(found);
    } catch (err) {
        console.error('[characters/position] Lookup failed:', err);
        return response.status(500).send({ error: true });
    }
});

/** Which of the characters and histories `ids` are in the library: `{ [id]: boolean }`. */
router.post('/exists', async function (request, response) {
    try {
        const ids = idsIn(request.body?.ids);
        if (ids === null) return response.sendStatus(400);
        const { lib } = await requestStore(request);
        const found = await lib.entities(ids, { fields: [], lists: [] });
        return response.send(Object.fromEntries(ids.map((id, i) => [String(id), found[i] !== null && (found[i].damaged || !found[i].binned)])));
    } catch (err) {
        console.error('[characters/exists] Existence check failed:', err);
        return response.status(500).send({ error: true });
    }
});

/** Characters by name, or by the name of their image: `{ ids, capped }`, at most two ids. `lists`: default all. */
router.post('/find', async function (request, response) {
    try {
        const body = request.body ?? {};
        const name = body.name ?? null;
        if (name !== null && typeof name !== 'string') return response.sendStatus(400);
        const { lib } = await requestStore(request);
        const lists = body.lists;
        if (lists !== undefined && (!Array.isArray(lists) || lists.some(list => listIn(list) === null))) return response.sendStatus(400);
        const tags = body.tags ?? null;
        if (tags !== null && (!Array.isArray(tags) || tags.some(tag => typeof tag !== 'string'))) return response.sendStatus(400);
        const { ids, capped } = await lib.findCharacters({
            name,
            lists,
            allowAvatar: body.allowAvatar !== false,
            insensitive: body.insensitive !== false,
            tags,
        });
        return response.send({ ids: ids.map(String), capped });
    } catch (err) {
        console.error('[characters/find] Lookup failed:', err);
        return response.status(500).send({ error: true });
    }
});

const CHANGES_PAGE_SIZE = 500;

router.post('/changes', async function (request, response) {
    try {
        const sinceSeq = Number(request.body?.sinceSeq);
        if (!Number.isFinite(sinceSeq) || sinceSeq < 0) {
            return response.sendStatus(400);
        }
        const { lib } = await requestStore(request);
        return response.send(await lib.changes(sinceSeq, CHANGES_PAGE_SIZE, { revisions: request.body?.revisions === true }));
    } catch (err) {
        console.error('[characters/changes] Change-feed query failed:', err);
        return response.status(500).send({ error: true });
    }
});

/**
 * @param {any} row
 */
function hashRowSize(row) {
    const idBytes = Buffer.byteLength(row.id, 'utf8');
    return 1 + 2 + idBytes + 8 + 4 + 8 + 8 + 8 + 8 + 8;
}

/**
 * @param {Buffer} buf
 * @param {number} offset
 * @param {any} row
 * @returns {number}
 */
function writeHashRow(buf, offset, row) {
    const hasCreateDate = row.create_date !== null && row.create_date !== undefined;
    const flags = (row.type === 'history' ? 0b01 : 0) | (hasCreateDate ? 0b10 : 0);
    buf.writeUInt8(flags, offset); offset += 1;

    const idBytes = Buffer.byteLength(row.id, 'utf8');
    buf.writeUInt16LE(idBytes, offset); offset += 2;
    buf.write(row.id, offset, idBytes, 'utf8'); offset += idBytes;

    buf.writeDoubleLE(row.version, offset); offset += 8;
    buf.writeUInt32LE(row.tagIdsHash >>> 0, offset); offset += 4;

    buf.writeDoubleLE(row.date_added ?? 0, offset); offset += 8;
    buf.writeDoubleLE(hasCreateDate ? row.create_date : 0, offset); offset += 8;
    buf.writeDoubleLE(row.date_last_chat ?? 0, offset); offset += 8;
    buf.writeDoubleLE(row.chat_size ?? 0, offset); offset += 8;
    buf.writeDoubleLE(row.data_size ?? 0, offset); offset += 8;
    return offset;
}

/**
 * @param {{seq:number, token:string|null, total:number|undefined, approxTotal:boolean, hashRows:object[], hidden?:number, approxHidden?:boolean, more?:boolean, cursor?:string, favHashRows?:object[], nameStyles?:import('@st/protocol/name-styles').NameStyles, leadRows?:import('../list-folders.js').FolderRow[], folder?:import('../list-folders.js').ShownFolder}} params
 * `leadRows`: rows sent before `hashRows`, first page only. `folder`: the folder a folder case lists, every page.
 * Both travel in one JSON trailer, `{ leadRows?, folder? }`.
 * @returns {Buffer}
 */
export function serializeQueryHashesBinary({ seq, token, total, approxTotal, hashRows, hidden, approxHidden = false, more = false, cursor, favHashRows, nameStyles, leadRows, folder }) {
    const hasTotal = typeof total === 'number';
    const hasCursor = typeof cursor === 'string' && cursor.length > 0;
    const cursorBytes = hasCursor ? Buffer.byteLength(cursor, 'utf8') : 0;
    const hasHidden = typeof hidden === 'number';
    const hasFavs = Array.isArray(favHashRows);
    const nameStylesJson = nameStyles === undefined ? null : JSON.stringify(nameStyles);
    const nameStylesBytes = nameStylesJson === null ? 0 : Buffer.byteLength(nameStylesJson, 'utf8');
    const hasLeadRows = Array.isArray(leadRows) && leadRows.length > 0;
    const leadJson = hasLeadRows || folder !== undefined
        ? JSON.stringify({ ...(hasLeadRows ? { leadRows } : {}), ...(folder === undefined ? {} : { folder }) })
        : null;
    const leadBytes = leadJson === null ? 0 : Buffer.byteLength(leadJson, 'utf8');

    const tokenBytes = token ? Buffer.byteLength(token, 'utf8') : 0;
    let totalSize = 1 + 8 + 8 + 2;
    for (const row of hashRows) totalSize += hashRowSize(row);
    totalSize += 2 + tokenBytes;
    if (hasCursor) totalSize += 2 + cursorBytes;
    if (hasHidden) totalSize += 1 + 8;
    if (hasFavs) {
        totalSize += 2;
        for (const row of favHashRows) totalSize += hashRowSize(row);
    }
    if (nameStylesJson !== null) totalSize += 4 + nameStylesBytes;
    if (leadJson !== null) totalSize += 4 + leadBytes;

    const buf = Buffer.allocUnsafe(totalSize);
    let offset = 0;

    const headerFlags = (hasTotal ? 0b01 : 0) | (hasTotal && approxTotal ? 0b10 : 0) | (more ? 0b100 : 0) | (hasCursor ? 0b1000 : 0)
        | (hasHidden ? 0b10000 : 0) | (hasFavs ? 0b100000 : 0) | (nameStylesJson !== null ? 0b1000000 : 0) | (leadJson !== null ? 0b10000000 : 0);
    buf.writeUInt8(headerFlags, offset); offset += 1;
    buf.writeDoubleLE(seq ?? 0, offset); offset += 8;
    buf.writeDoubleLE(hasTotal ? total : 0, offset); offset += 8;
    buf.writeUInt16LE(hashRows.length, offset); offset += 2;
    for (const row of hashRows) offset = writeHashRow(buf, offset, row);

    buf.writeUInt16LE(tokenBytes, offset); offset += 2;
    if (tokenBytes > 0) {
        buf.write(token, offset, tokenBytes, 'utf8'); offset += tokenBytes;
    }
    if (hasCursor) {
        buf.writeUInt16LE(cursorBytes, offset); offset += 2;
        buf.write(cursor, offset, cursorBytes, 'utf8'); offset += cursorBytes;
    }
    if (hasHidden) {
        buf.writeUInt8(approxHidden ? 0b1 : 0, offset); offset += 1;
        buf.writeDoubleLE(hidden, offset); offset += 8;
    }
    if (hasFavs) {
        buf.writeUInt16LE(favHashRows.length, offset); offset += 2;
        for (const row of favHashRows) offset = writeHashRow(buf, offset, row);
    }
    if (nameStylesJson !== null) {
        buf.writeUInt32LE(nameStylesBytes, offset); offset += 4;
        buf.write(nameStylesJson, offset, nameStylesBytes, 'utf8'); offset += nameStylesBytes;
    }
    if (leadJson !== null) {
        buf.writeUInt32LE(leadBytes, offset); offset += 4;
        buf.write(leadJson, offset, leadBytes, 'utf8'); offset += leadBytes;
    }

    return buf;
}

/**
 * @param {import("express").Response} response
 * @param {{seq:number, token:string|null, total:number|undefined, approxTotal:boolean, hashRows:object[]}} params
 */
function sendHashQueryResponse(response, params) {
    response.set('Content-Type', 'application/octet-stream');
    return response.send(serializeQueryHashesBinary(params));
}

/**
 * What lists show of the characters and histories `ids`: `{ type, item }` each, without those that are gone. With `full`,
 * whole characters instead.
 */
router.post('/batch', async function (request, response) {
    try {
        const ids = idsIn(request.body?.ids);
        const full = request.body?.full === true;
        if (ids === null) return response.sendStatus(400);
        if (full && ids.length > FULL_BATCH_MAX) return response.status(400).send({ error: `at most ${FULL_BATCH_MAX} ids with full` });
        if (full) return response.send((await characterObjects(request, ids, { shown: true })).filter(Boolean));
        const rows = await (await requestStore(request)).lib.rows(ids);
        return response.send(rows.flatMap(row => (row ? [{ type: row.type, item: row.item }] : [])));
    } catch (err) {
        console.error(err);
        response.status(500).send({ error: true });
    }
});

/**
 * @param {import('express').Request} request
 * @param {bigint} character
 * @returns {Promise<Record<string, any> | null>}
 */
export async function wholeCharacter(request, character) {
    return (await characterObjects(request, [character]))[0];
}

router.post('/get', requireCharacter, async function (request, response) {
    try {
        const id = characterOf(request);
        const data = await wholeCharacter(request, id);
        if (!data) return response.sendStatus(404);
        const { lib } = await requestStore(request);
        return response.send({ ...data, extra_books: await lib.extraBookNames(id) });
    } catch (err) {
        if (await sentDamaged(response, err, '')) return;
        console.error(err);
        response.sendStatus(500);
    }
});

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

const EXCERPT_LENGTH = 40;

/**
 * @param {string} text
 * @returns {string} whitespace collapsed, truncated with an ellipsis
 */
export function greetingExcerpt(text) {
    const line = text.replace(/\s+/g, ' ').trim();
    const chars = [...line];
    return chars.length > EXCERPT_LENGTH ? `${chars.slice(0, EXCERPT_LENGTH).join('').trimEnd()}…` : line;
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
        return { character, card: await wholeCharacter(request, character), tagDefinitions, dropped };
    } catch (err) {
        throw importFailure(importName, err);
    }
}

/**
 * Imports the uploaded card as a character in the list `list` (default Characters), or over the character `over`.
 * Answers `{ character, card, tagDefinitions, tag_name_styles, extra_books?, dropped_greetings? }`, or
 * `{ duplicate: true, duplicate_of }` for a file that was imported before.
 */
router.post('/import', requireSessionHeader, async function (request, response) {
    const inList = listIn(request.body?.list);
    const over = request.body?.over === undefined ? null : idIn(request.body.over);
    if (!request.body || !request.file || !inList || (request.body.over !== undefined && over === null)) return response.sendStatus(400);

    const uploadPath = path.join(request.file.destination, request.file.filename);
    const { originalname } = request.file;
    const name = originalname.toLowerCase().endsWith(`.${request.body.file_type}`) ? originalname : `${originalname}.${request.body.file_type}`;
    const sourceUrl = typeof request.body.source_url === 'string' && request.body.source_url ? request.body.source_url : null;
    try {
        const imported = await importCard(request, { path: uploadPath, name, over, sourceUrl, ...inList });
        if (imported === 'gone') return response.sendStatus(404);
        if ('duplicateOf' in imported) return response.send({ duplicate: true, duplicate_of: String(imported.duplicateOf) });
        const { character, card, tagDefinitions, dropped } = imported;
        const extraBooks = await importChubRelatedLorebooks(request.user.directories, await settingsContextOf(request.user.directories, { request }), character, card);

        response.send({ character: String(character), card, tagDefinitions, tag_name_styles: await tagNameStyles(request, tagDefinitions), ...(extraBooks.length ? { extra_books: extraBooks } : {}), ...(dropped.length ? { dropped_greetings: dropped.map(greetingExcerpt) } : {}) });
    } catch (error) {
        console.error(error);
        response.status(error.code === NO_CARD_DATA || error.cause instanceof ImageReadError ? 400 : 500).send({ error: error.message });
    } finally {
        await fsPromises.rm(uploadPath, { force: true });
    }
});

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

/** @param {import('express').Request} request */
const refusedDuplicate = request => async (/** @type {unknown} */ error) => {
    const message = await damageMessage(request.user.directories, error, 'It wasn\'t duplicated.');
    if (message === null) throw error;
    return /** @type {const} */ ({ ok: false, status: 409, error: message });
};

/** Copies the character, with its lists, tags, lorebooks and settings. Answers `{ character }`, the copy. */
router.post('/duplicate', requireCharacter, async function (request, response) {
    try {
        const result = await duplicateOneCharacter(request, characterOf(request)).catch(refusedDuplicate(request));
        if (!result.ok) return response.status(result.status).send({ error: true, message: result.error });
        return response.send({ character: String(result.character) });
    } catch (error) {
        console.error(error);
        return response.status(500).send({ error: true });
    }
});

const BULK_QUERY_PAGE_SIZE = 1000;
const BULK_MAX_NAMED = 10000;
const BULK_MAX_RANGES = 1000;
const BULK_SAMPLE_SIZE = 30;
const BULK_IDS_PAGE = 500;
const RUN_LIST_CHUNK = 1000;
const BULK_ACTIONS = new Set(['delete', 'fav', 'duplicate', 'tag-add', 'tag-remove', 'tag-reset']);

const bulkPause = () => new Promise(resolve => setImmediate(resolve));

/**
 * @typedef {object} BulkSelection
 * @property {{ filter: object, sort?: object } | null} query
 * @property {boolean} all
 * @property {[number, number][]} ranges
 * @property {[number, number][]} excludeRanges
 * @property {bigint[]} include
 * @property {Set<bigint>} exclude
 */

/**
 * @param {unknown} value
 * @returns {[number, number][] | null}
 */
function parseBulkRanges(value) {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > BULK_MAX_RANGES) return null;
    /** @type {[number, number][]} */
    const ranges = [];
    for (const range of value) {
        if (!Array.isArray(range) || range.length !== 2) return null;
        const [a, b] = range.map(Number);
        if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0) return null;
        ranges.push([Math.min(a, b), Math.max(a, b)]);
    }
    ranges.sort((x, y) => x[0] - y[0]);
    /** @type {[number, number][]} */
    const merged = [];
    for (const r of ranges) {
        const last = merged[merged.length - 1];
        if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1]);
        else merged.push([r[0], r[1]]);
    }
    return merged;
}

/**
 * @param {unknown} value
 * @returns {bigint[] | null}
 */
function parseBulkIds(value) {
    if (value === undefined) return [];
    return Array.isArray(value) && value.length <= BULK_MAX_NAMED ? idsIn(value) : null;
}

/**
 * @param {unknown} raw
 * @returns {BulkSelection | string}
 */
function parseBulkSelection(raw) {
    if (!raw || typeof raw !== 'object') return 'selection-required';
    const r = /** @type {Record<string, any>} */ (raw);
    const query = r.query && typeof r.query === 'object' ? { filter: r.query.filter ?? {}, sort: r.query.sort } : null;
    const ranges = parseBulkRanges(r.ranges);
    const excludeRanges = parseBulkRanges(r.excludeRanges);
    const include = parseBulkIds(r.include);
    const exclude = parseBulkIds(r.exclude);
    if (ranges === null || excludeRanges === null || include === null || exclude === null) return 'invalid-selection';
    const all = r.all === true;
    if ((all || ranges.length > 0 || excludeRanges.length > 0) && !query) return 'query-required';
    return { query, all, ranges, excludeRanges, include, exclude: new Set(exclude) };
}

/**
 * @param {import('express').Request} request
 * @param {{ filter: object, sort?: object }} query
 * @param {number} start
 * @returns {AsyncGenerator<{ position: number, id: bigint | null }, void, undefined>} `id`: null for a folder or history
 */
async function* listRows(request, query, start) {
    const filter = /** @type {Record<string, any>} */ (query.filter ?? {});
    let page = Math.floor(start / BULK_QUERY_PAGE_SIZE) + 1;
    let position = (page - 1) * BULK_QUERY_PAGE_SIZE;
    /** @type {string | undefined} */
    let cursor;
    for (;;) {
        const reply = await runQuery(request, { filter, sort: query.sort, page, pageSize: BULK_QUERY_PAGE_SIZE, include: ['hashes'], cursor });
        if (!('hashes' in reply)) throw new Error(`cannot read list: status ${reply.status}`);
        const { hashRows, leadRows = [] } = reply.hashes;
        for (let i = 0; i < leadRows.length; i++) {
            if (position >= start) yield { position, id: null };
            position++;
        }
        for (const row of /** @type {{ id: string, type: string }[]} */ (hashRows)) {
            if (position >= start) yield { position, id: row.type === 'history' ? null : BigInt(row.id) };
            position++;
        }
        if (typeof reply.hashes.cursor !== 'string' || leadRows.length + hashRows.length === 0) return;
        cursor = reply.hashes.cursor;
        page++;
        await bulkPause();
    }
}

/**
 * @param {import('express').Request} request
 * @param {BulkSelection} selection
 * @param {string} [from]
 * @param {{ missing?: boolean }} [o] `missing`: also those named that are gone
 * @returns {AsyncGenerator<{ id: bigint, next: string }, void, undefined>}
 */
async function* selectedCharacters(request, selection, from, { missing = false } = {}) {
    const at = typeof from === 'string' ? /^([pi])(\d+)$/.exec(from) : null;
    if (at === null || at[1] === 'p') {
        const start = at === null ? 0 : Number(at[2]);
        const spans = selection.all ? [[0, Infinity]] : selection.ranges;
        const excluded = (/** @type {number} */ p) => selection.excludeRanges.some(([a, b]) => p >= a && p <= b);
        for (const [a, b] of spans) {
            if (b < start || !selection.query) continue;
            for await (const row of listRows(request, selection.query, Math.max(a, start))) {
                if (row.position > b) break;
                if (row.id === null || excluded(row.position) || selection.exclude.has(row.id)) continue;
                yield { id: row.id, next: `p${row.position + 1}` };
            }
        }
    }
    const first = at?.[1] === 'i' ? Number(at[2]) : 0;
    const { lib } = await requestStore(request);
    for (let i = first; i < selection.include.length; i += BULK_IDS_PAGE) {
        const slice = selection.include.slice(i, i + BULK_IDS_PAGE);
        const gone = await goneOf(lib, slice);
        for (const [j, id] of slice.entries()) {
            if (!selection.exclude.has(id) && (missing || !gone.has(id))) yield { id, next: `i${i + j + 1}` };
        }
    }
}

/**
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {bigint[]} ids
 * @returns {Promise<Set<bigint>>} those that are no character in the library
 */
async function goneOf(lib, ids) {
    const found = ids.length > 0 ? await lib.entities(ids, { fields: [], lists: [] }) : [];
    return new Set(ids.filter((_, i) => !found[i] || (!found[i].damaged && (found[i].binned || found[i].type !== TYPE.character))));
}

router.post('/bulk/prepare', async function (request, response) {
    const body = request.body ?? {};
    const selection = parseBulkSelection(body.selection);
    if (typeof selection === 'string') return response.status(400).send({ error: true, reason: selection });
    try {
        const current = idIn(body.current);
        let count = 0;
        let containsCurrent = false;
        /** @type {string[]} */
        const sample = [];
        for await (const { id } of selectedCharacters(request, selection)) {
            count++;
            if (id === current) containsCurrent = true;
            if (sample.length < BULK_SAMPLE_SIZE) sample.push(String(id));
        }
        const { lib } = await requestStore(request);
        const missing = await goneOf(lib, selection.include);
        return response.send({ count, containsCurrent, sample, missing: [...missing].map(String) });
    } catch (err) {
        console.error('[characters/bulk/prepare] cannot read selection:', err);
        return response.status(500).send({ error: true, reason: 'selection-failed' });
    }
});

router.post('/bulk/ids', async function (request, response) {
    const body = request.body ?? {};
    const selection = parseBulkSelection(body.selection);
    if (typeof selection === 'string') return response.status(400).send({ error: true, reason: selection });
    try {
        /** @type {string[]} */
        const ids = [];
        let after;
        let more = false;
        for await (const { id, next } of selectedCharacters(request, selection, typeof body.after === 'string' ? body.after : undefined)) {
            if (ids.length === BULK_IDS_PAGE) {
                more = true;
                break;
            }
            ids.push(String(id));
            after = next;
        }
        return response.send({ ids, more, ...(more ? { after } : {}) });
    } catch (err) {
        console.error('[characters/bulk/ids] cannot read selection:', err);
        return response.status(500).send({ error: true, reason: 'selection-failed' });
    }
});

const RUNS_KEY = 'bulk.runs';
const runKey = (/** @type {string} */ run) => `bulk.run.${run}`;
const chunkKey = (/** @type {string} */ run, /** @type {number} */ n) => `bulk.run.${run}.${n}`;

/**
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {(runs: string[]) => string[]} change
 * @param {object[]} [records]
 */
function changeRuns(lib, change, records = []) {
    return lib.serialized(RUNS_LANE, RUNS_KEY, async () => {
        const [runs] = await lib.store.meta([RUNS_KEY]);
        const next = change(runs ? JSON.parse(runs) : []);
        await lib.store.commit([...records, next.length ? { kind: 'metaValue', key: RUNS_KEY, json: JSON.stringify(next) } : { kind: 'metaValue', key: RUNS_KEY }]);
    });
}

const RUNS_LANE = -2;

/**
 * @param {import('express').Request} request
 * @param {BulkSelection} selection
 * @param {string} action
 * @returns {Promise<{ run: string, chunks: number, total: number }>}
 */
async function writeRunList(request, selection, action) {
    const { lib } = await requestStore(request);
    const run = crypto.randomUUID();
    await changeRuns(lib, runs => [...runs, run]);
    let chunks = 0;
    let total = 0;
    /** @type {string[]} */
    let chunk = [];
    const flush = async () => {
        if (chunk.length === 0) return;
        await lib.store.commit([{ kind: 'metaValue', key: chunkKey(run, chunks++), json: JSON.stringify(chunk) }]);
        chunk = [];
    };
    for await (const { id } of selectedCharacters(request, selection, undefined, { missing: true })) {
        chunk.push(String(id));
        total++;
        if (chunk.length >= RUN_LIST_CHUNK) await flush();
    }
    await flush();
    await lib.store.commit([{ kind: 'metaValue', key: runKey(run), json: JSON.stringify({ action, total, done: 0, chunks }) }]);
    return { run, chunks, total };
}

/**
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {string} run
 * @param {number} n
 * @returns {Promise<{ id: bigint, gone: boolean }[]>}
 */
async function runListChunk(lib, run, n) {
    const [json] = await lib.store.meta([chunkKey(run, n)]);
    /** @type {bigint[]} */
    const ids = json ? JSON.parse(json).map(BigInt) : [];
    const gone = await goneOf(lib, ids);
    return ids.map(id => ({ id, gone: gone.has(id) }));
}

/**
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {string} run
 * @param {number} chunks
 */
async function endRunList(lib, run, chunks) {
    const records = [];
    for (let n = 0; n < chunks; n++) records.push({ kind: 'metaValue', key: chunkKey(run, n) });
    records.push({ kind: 'metaValue', key: runKey(run) });
    await changeRuns(lib, runs => runs.filter(r => r !== run), records);
}

/**
 * @param {import('../library-engine.js').LibraryEngine} lib
 */
export async function dropStoppedRuns(lib) {
    const [runs] = await lib.store.meta([RUNS_KEY]);
    for (const run of runs ? JSON.parse(runs) : []) {
        const [state] = await lib.store.meta([runKey(run)]);
        const s = state ? JSON.parse(state) : null;
        console.warn(s
            ? `[characters/bulk] "${s.action}" interrupted by server stop after ${s.done}/${s.total} characters; rest unchanged`
            : '[characters/bulk] bulk action interrupted by server stop before start; nothing changed');
        let chunks = s?.chunks ?? 0;
        while ((await lib.store.meta([chunkKey(run, chunks)]))[0] !== null) chunks++;
        await endRunList(lib, run, chunks);
    }
}

router.post('/bulk/mutual-tags', async function (request, response) {
    const selection = parseBulkSelection(request.body?.selection);
    if (typeof selection === 'string') return response.status(400).send({ error: true, reason: selection });
    const { lib } = await requestStore(request);
    let list;
    try {
        list = await writeRunList(request, selection, 'mutual-tags');
        /** @type {Set<string> | null} */
        let mutual = null;
        for (let n = 0; n < list.chunks && (mutual === null || mutual.size > 0); n++) {
            const ids = (await runListChunk(lib, list.run, n)).filter(e => !e.gone).map(e => e.id);
            const carried = await lib.tags.tagIdsFor(ids);
            for (const id of ids) {
                const tags = new Set(carried[String(id)] ?? []);
                mutual = mutual === null ? tags : new Set([...mutual].filter(t => tags.has(t)));
            }
        }
        return response.send({ tagIds: [...(mutual ?? [])] });
    } catch (err) {
        console.error('[characters/bulk/mutual-tags] cannot read selection:', err);
        return response.status(500).send({ error: true, reason: 'selection-failed' });
    } finally {
        if (list) await endRunList(lib, list.run, list.chunks);
    }
});

/**
 * @param {import('express').Request} request
 * @param {string} action other than 'delete', which takes all characters at once
 * @param {bigint} id
 * @param {Record<string, any>} options
 * @returns {Promise<{ ok: boolean, error?: string, extra?: object }>}
 */
async function applyBulkAction(request, action, id, options) {
    const { lib } = await requestStore(request);
    const tagIds = Array.isArray(options.tagIds) ? options.tagIds.filter(id => typeof id === 'string' && id) : [];
    switch (action) {
        case 'fav': {
            const e = await lib.character(id, { fields: [], lists: [] });
            if (!e) return { ok: false, error: 'not found' };
            await lib.setFav(id, !e.fav);
            return { ok: true, extra: { fav: !e.fav } };
        }
        case 'duplicate': {
            const result = await duplicateOneCharacter(request, id);
            return result.ok ? { ok: true, extra: { character: String(result.character) } } : { ok: false, error: result.error };
        }
        case 'tag-add': {
            for (const tagId of tagIds) {
                const result = await lib.tags.assign(id, tagId);
                if (result.result !== 'ok') return { ok: false, error: 'not found' };
            }
            return { ok: true };
        }
        case 'tag-remove': {
            for (const tagId of tagIds) await lib.tags.unassign(id, tagId);
            return { ok: true };
        }
        case 'tag-reset': {
            const carried = await lib.tags.tagIdsFor([id]);
            for (const tagId of carried[String(id)] ?? []) await lib.tags.unassign(id, tagId);
            return { ok: true };
        }
    }
    return { ok: false, error: 'unknown action' };
}

/**
 * Applies `action` to the selected characters, answering a line of JSON at a time: `{ type: 'item', id, … }` for those in
 * `watch`, `{ type: 'failed', id, error }`, `{ type: 'progress' | 'done' | 'error', done, failed }`. 'delete' takes them all
 * together, with the options of the `characters.delete` action: without `along`, it deletes nothing and answers
 * `{ type: 'linked', linked }` if they are in any states.
 */
router.post('/bulk/run', requireSessionHeader, async function (request, response) {
    const { action, options, watch } = request.body ?? {};
    if (typeof action !== 'string' || !BULK_ACTIONS.has(action)) {
        return response.status(400).send({ error: true, reason: 'invalid-action' });
    }
    const selection = parseBulkSelection(request.body?.selection);
    if (typeof selection === 'string') return response.status(400).send({ error: true, reason: selection });
    const watched = new Set(Array.isArray(watch) ? watch.filter(id => typeof id === 'string').slice(0, BULK_MAX_NAMED) : []);
    const actionOptions = options && typeof options === 'object' ? options : {};
    const goingAlong = alongAsked(actionOptions.along);
    if (goingAlong === null) return response.status(400).send({ error: true, reason: 'invalid-along' });
    const { lib } = await requestStore(request);

    response.status(200);
    response.set('Content-Type', 'application/x-ndjson');
    response.set('Cache-Control', 'no-cache');
    const send = async (/** @type {object} */ line) => {
        await writeBackpressured(response, JSON.stringify(line) + '\n');
        /** @type {any} */ (response).flush?.();
    };

    let done = 0;
    let failed = 0;
    let list;
    try {
        list = await writeRunList(request, selection, action);
        /** @type {Set<bigint>} */
        const deleted = new Set();
        if (action === 'delete') {
            for (let n = 0; n < list.chunks; n++) {
                for (const { id, gone } of await runListChunk(lib, list.run, n)) if (!gone) deleted.add(id);
            }
            const outcome = await deleteTogether(request, [...deleted], {
                along: goingAlong,
                keepPictures: actionOptions.keepPictures !== false,
            });
            if (!('gone' in outcome)) {
                await send(
                    'linked' in outcome
                        ? { type: 'linked', linked: outcome.linked }
                        : { type: 'error', error: outcome.error, done, failed },
                );
                return;
            }
            for (const id of outcome.gone) deleted.delete(id);
        }
        for (let n = 0; n < list.chunks; n++) {
            for (const { id, gone } of await runListChunk(lib, list.run, n)) {
                /** @type {{ ok: boolean, error?: string, extra?: object }} */
                let outcome;
                try {
                    if (deleted.has(id)) outcome = { ok: true };
                    else outcome = gone ? { ok: false, error: 'not found' } : await applyBulkAction(request, action, id, actionOptions);
                } catch (err) {
                    console.error(`[characters/bulk/run] ${action} failed for ${id}:`, err);
                    outcome = { ok: false, error: await damageMessage(request.user.directories, err) ?? (err instanceof Error ? err.message : String(err)) };
                }
                if (outcome.ok) {
                    done++;
                    if (watched.has(String(id))) await send({ type: 'item', id: String(id), ...(outcome.extra ?? {}) });
                } else {
                    failed++;
                    await send({ type: 'failed', id: String(id), error: outcome.error ?? 'failed' });
                }
            }
            await lib.store.commit([{ kind: 'metaValue', key: runKey(list.run), json: JSON.stringify({ action, total: list.total, done: done + failed, chunks: list.chunks }) }]);
            await send({ type: 'progress', done, failed });
            await bulkPause();
        }
        await send({ type: 'done', done, failed });
    } catch (err) {
        console.error(`[characters/bulk/run] ${action} stopped:`, err);
        try {
            await send({ type: 'error', done, failed });
        } catch {
            // Client disconnected.
        }
    } finally {
        if (list) await endRunList(lib, list.run, list.chunks).catch(err => console.error('[characters/bulk/run] failed to remove run list:', err));
        response.end();
    }
});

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
                const json = await readCardContent(request.user.directories, character);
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
