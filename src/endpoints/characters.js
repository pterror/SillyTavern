import { characterBasename, isCharacterFilename, characterImageExtensions } from '../../public/scripts/character-filename.js';
import path from 'node:path';
import { displayedMacroValues } from '../message-macros.js';
import { cardTokenCounts, greetingTokenCount } from '../card-token-counts.js';
import fs from 'node:fs';
import { promises as fsPromises } from 'node:fs';
import { Buffer } from 'node:buffer';
import crypto from 'node:crypto';

import express from 'express';
import sanitize from 'sanitize-filename';
import { sync as writeFileAtomicSync } from 'write-file-atomic';
import yaml from 'yaml';
import mime from 'mime-types';
import { cardImage, PNG_SIGNATURE } from '../card-image.js';
import storage from 'node-persist';

import { default as validateAvatarUrlMiddleware, getFileNameValidationFunction, forbiddenRegExp } from '../middleware/validateFileName.js';
import { debounce, deepMerge, humanizedDateTime, isPlainObject, tryParse, getConfigValue, mutateJsonString, clientRelativePath, getUniqueName, sanitizeSafeCharacterReplacements, getArrayBufferSlice, uuidv7, writeBackpressured } from '../util.js';
import { TavernCardValidator } from '../validator/TavernCardValidator.js';
import { importFailure, NO_CARD_DATA } from '../character-import-error.js';
import { cardExtension, nativeCardMime, parse, write } from '../character-card-parser.js';
import { getCharaCardV2, convertToV2, readFromV2, charaFormatData, unsetPrivateFields, omitInstallLocalFields, omitFavField, omitChatField, V1_V2_FIELD_MAPPINGS } from '../character-card-normalize.js';
import { calculateDataSize, toShallow } from '../character-shallow.js';
import { touchBrowserPresence, PRESENCE_PING_INTERVAL_MS } from '../browser-presence.js';
import { claimTabSession } from '../session-presence.js';
import { assignThumbnails, cropOf, normalizeCrop, thumbnailsOf } from '../thumbnail-urls.js';
import { avatarRefString } from '../avatar-refs.js';
import { importRisuSprites, importChubRelatedLorebooks } from '../card-import-extras.js';
import { ByafParser } from '../byaf.js';
import { CharXParser, persistCharXAssets } from '../charx.js';
import cacheBuster from '../middleware/cacheBuster.js';
import { savedViewsEvents } from '../saved-views.js';
import { getAtPath, getStringHash, normalizeFav, setAtPath } from '../../public/scripts/hash-utils.js';
import { DamagedItem, damageMessage, idOfDamaged, sentDamaged } from '../damaged.js';
import { applyGreetingsModelToCard } from '../greeting-list.js';
import { defaultPositionOf, greetingOperation, hashGreetingText } from '../greeting-ops.js';
import { cardGreetingListOf, greetingEditOwner, firstMessageState } from '../first-message-state.js';
import { countedFirstMessageState, countSent, MESSAGE_COUNTS_EVENT } from '../message-count-service.js';
import { CHAT_LINKS_EVENT } from '../chat-links.js';
import { showGreeting } from '../tab-views.js';
import { withSearchTiming } from '../search-timing.js';
import { endRequestReading, requestStore, userStore } from '../user-stores.js';
import { reading } from '../../engine/reads.js';
import { FIELD, HASH, TYPE } from '../library-engine.js';
import { TAG_USES_FIELD, convertedFileKey } from '../library-codes.js';
import { avatarFile, avatarImage, avatarPathOf, repairAvatarExtension, inAvatarLane, linkWithAvatar, writeWithAvatar } from '../character-avatars.js';
import { writeUserImage } from '../image-entities.js';
import { droppedOf } from '../chat-request.js';
import { draftFrames } from '../chat-drafts.js';
import { deviceIdOf, requestSession, requireSessionHeader, sessionHeaderOf } from '../request-session.js';
import { settingsContextOf } from '../settings-reads.js';
import { settingsDocumentOf } from '../settings-documents.js';
import { pageNameStyles, tabs, ui, uiUser } from '../ui-wiring.js';
import { tagNameStyles } from './tags.js';
import { CANDIDATE_NAME_STYLES, LIST_NAME_STYLES } from '../../public/scripts/name-scopes.js';

import { groupDigests, groupObjects } from './groups.js';
import { FOLDER_ORDERS, isFolderCursor, listLead, shownFolder } from '../list-folders.js';
import { readReasoningFormat, splitImportedReasoning } from '../reply-reasoning.js';

const DRAWING_LISTS = new Set([LIST_NAME_STYLES, CANDIDATE_NAME_STYLES]);

// Use shallow character data for the character list
const useShallowCharacters = !!getConfigValue('performance.lazyLoadCharacters', false, 'boolean');
export const FULL_BATCH_MAX = 200;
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
 * @param {string} avatar Avatar filename, e.g. `Alice.png`
 * @returns {Promise<string|undefined>} undefined if not found
 */
export async function readCardContent(directories, avatar) {
    const [card] = await (await userStore(directories)).lib.cards([avatar]);
    return card === null || card === undefined ? undefined : JSON.stringify(withV2FieldsOnTop(card));
}

/**
 * @param {import('../users.js').UserDirectoryList} directories
 * @param {string} avatar
 * @returns {Promise<string[]>}
 */
export async function readExtraBooks(directories, avatar) {
    return (await userStore(directories)).lib.extraBookNames(avatar);
}

/**
 * @param {any} card
 * @returns {any}
 */
function withV2FieldsOnTop(card) {
    if (card.spec === undefined || card.data === undefined) return card;
    for (const [charField, v2Path] of Object.entries(V1_V2_FIELD_MAPPINGS)) {
        const v2Value = getAtPath(card.data, v2Path);
        if (v2Value !== undefined) card[charField] = v2Value;
    }
    return card;
}

/**
 * @param {import('../users.js').UserDirectoryList} directories
 * @param {string} avatar
 * @returns {Promise<{ buffer: Buffer, cardJson: string }|null>}
 */
export async function materializeCardPng(directories, avatar) {
    const { lib } = await userStore(directories);
    const file = await avatarPathOf(lib, directories, avatar);
    const cardJson = await readCardContent(directories, avatar);
    if (file === null || cardJson === undefined) return null;
    return { buffer: write(await cardImage(await fsPromises.readFile(file)), cardJson), cardJson };
}

/**
 * @param {import('express').Request} request
 * @param {string} avatar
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
 * @returns {Promise<void>}
 * @throws {ImageReadError}
 */
async function writeCharacter(request, avatar, data, { image, crop, contentHash = null, fav, dateAdded, renamed, greetings, dropped } = {}) {
    const directories = request.user.directories;
    const { lib } = await userStore(directories);
    const options = { contentHash, ...(fav === undefined ? {} : { fav }), ...(dateAdded === undefined ? {} : { dateAdded }), ...(renamed === undefined ? {} : { renamed }), ...(greetings === undefined ? {} : { greetings }) };
    const note = (/** @type {{ dropped: string[] }} */ written) => {
        dropped?.push(...written.dropped);
        return written;
    };
    if (image === undefined) {
        const kept = crop === undefined ? cropOf(await lib.entity(TYPE.character, avatar)) : crop;
        note(await lib.writeCard(directories, avatar, cardWithCrop(data, kept), options));
        return;
    }
    if (image === null) {
        await inAvatarLane(lib, avatar, async () => {
            note(await lib.writeCard(directories, avatar, cardWithCrop(data, null), { ...options, avatarIdentityHash: null, animatedHash: null }));
            fs.rmSync(avatarFile(directories, avatar), { force: true });
        });
        return;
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
        await linkWithAvatar(lib, directories, avatar, image, async () => note(await lib.writeCard(directories, avatar, withCrop, { ...options, avatarIdentityHash, animatedHash })), undefined, cardExtension(stored.image));
        return;
    }
    await writeWithAvatar(lib, directories, avatar, stored, async () => note(await lib.writeCard(directories, avatar, withCrop, {
        ...options, avatarIdentityHash: stored.avatarIdentityHash, animatedHash: stored.animatedHash,
    })));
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
 * @param {import('express').Request} request
 * @param {string[]} avatars
 * @param {{ shallow: boolean, shown?: boolean }} o `shown`: `avatars` may have `damagedId`s, and a damaged character is
 *   given as its `LibraryEngine.damagedItem` instead of throwing
 * @returns {Promise<(Record<string, any> | null)[]>} unless `shallow`, each has `card_greetings` (readCardGreetings())
 */
export async function characterObjects(request, avatars, { shallow, shown = false }) {
    const store = await requestStore(request);
    const { lib } = store;
    const stored = await lib.ids(TYPE.character, avatars);
    const entities = await lib.entities(shown ? avatars.map((avatar, i) => idOfDamaged(avatar) ?? stored[i]) : stored);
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
        character.avatar = e.key;
        character.card_revision = String(e.version);
        character.thing = String(e.id);
        assignThumbnails(character, thumbnailsOf(e, 'avatar'));
        character.avatar_ref = avatarRefString(TYPE.character, e.key);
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
        if (shallow) return toShallow(character);
        const greetings = cardGreetingListOf(e);
        character.card_greetings = { ids: greetings.ids, texts: greetings.texts, default_index: greetings.defaultIndex, revision: String(e.version) };
        return character;
    }));
}

/**
 * Import a character from a YAML file.
 * @param {string} uploadPath Path to the uploaded file
 * @param {{ request: import('express').Request, response?: import('express').Response, contentHash?: string|null, dropped?: string[] }} context `contentHash`: for bulk-import dedup; `dropped`: out, texts of dropped duplicate greetings
 * @param {string|undefined} preservedFileName Preserved file name
 * @returns {Promise<string>} Internal name of the character
 */
async function importFromYaml(uploadPath, context, preservedFileName) {
    const fileText = fs.readFileSync(uploadPath, 'utf8');
    fs.unlinkSync(uploadPath);
    const yamlData = yaml.parse(fileText);
    yamlData.name = sanitize(yamlData.name);
    const fileName = preservedFileName || `${await mintCharacterId(context.request.user.directories)}.png`;
    let char = convertToV2({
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
    await writeCharacter(context.request, fileName, JSON.stringify(char), { contentHash: context.contentHash ?? null, dropped: context.dropped });
    return fileName;
}

/**
 * Imports a character card from CharX (ZIP) file.
 * @param {string} uploadPath
 * @param {object} params
 * @param {import('express').Request} params.request
 * @param {string|null} [params.contentHash] sha256 hex digest of the uploaded .charx file's raw bytes (bulk-import dedup)
 * @param {string|undefined} preservedFileName Preserved file name
 * @returns {Promise<string>} Internal name of the character
 */
async function importFromCharX(uploadPath, { request, contentHash, dropped }, preservedFileName) {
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

    const fileName = preservedFileName || `${await mintCharacterId(request.user.directories)}.${avatar ? cardExtension(avatar) : 'png'}`;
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

    await writeCharacter(request, fileName, JSON.stringify(processedCard), { image: avatar ?? undefined, contentHash: contentHash ?? null, dropped });
    return fileName;
}

/**
 * @param {string} uploadPath
 * @param {object} params
 * @param {import('express').Request} params.request
 * @param {string|null} [params.contentHash]
 * @param {string|undefined} preservedFileName
 * @returns {Promise<string>}
 */
async function importFromByaf(uploadPath, { request, contentHash, dropped }, preservedFileName) {
    const data = getArrayBufferSlice(await fsPromises.readFile(uploadPath));
    await fsPromises.unlink(uploadPath);

    const byafData = await new ByafParser(data).parse();
    const card = readFromV2(byafData.card);
    omitInstallLocalFields(card);
    const image = byafData.images[0]?.image;
    const fileName = preservedFileName || `${await mintCharacterId(request.user.directories)}.${image ? cardExtension(image) : 'png'}`;

    await writeCharacter(request, fileName, JSON.stringify(card), { image, contentHash: contentHash ?? null, dropped });

    if (!preservedFileName) {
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
            const avatar = fileName;
            const [tree] = await store.people.trees([{ avatar }]);
            const treeSpeaker = (await store.people.byAvatar([avatar])).get(avatar) ?? null;
            const actor = (await requestSession(store.chats, request, /** @type {bigint} */ (tree))).actor();
            /** @type {string | null | undefined} */
            let firstChatEnd;
            for (const scenario of byafData.scenarios) {
                const chatName = sanitize(`${scenario.title || card.name} - ${humanizedDateTime()} imported`, { replacement: sanitizeSafeCharacterReplacements });
                const chatText = ByafParser.getChatFromScenario(scenario, request.body.user_name, card.name, byafData.chatBackgrounds);
                const [header, ...lines] = chatText.split('\n').map(line => tryParse(line)).filter(x => x);
                const messages = splitImportedReasoning(lines, await readReasoningFormat(request.user.directories, { avatar }));
                const saved = await store.chats.importChat({
                    tree: /** @type {bigint} */ (tree), treeSpeaker, name: chatName, messages, metadata: header?.chat_metadata, actor,
                });
                if (!saved.ok) throw new Error(`Couldn't import chat "${chatName}" from the BYAF file.`);
                if (firstChatEnd === undefined) firstChatEnd = saved.node_ids.length ? saved.node_ids[saved.node_ids.length - 1] : null;
            }
            if (firstChatEnd !== undefined) {
                await store.chats.rememberUserPosition({ tree: /** @type {bigint} */ (tree), at: firstChatEnd, user: actor.user });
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

    return fileName;
}

/**
 * Import a character from a JSON file.
 * @param {string} uploadPath Path to the uploaded file
 * @param {{ request: import('express').Request, response?: import('express').Response, contentHash?: string|null, dropped?: string[] }} context `contentHash`: for bulk-import dedup; `dropped`: out, texts of dropped duplicate greetings
 * @param {string|undefined} preservedFileName Preserved file name
 * @returns {Promise<string>} Internal name of the character
 */
async function importFromJson(uploadPath, { request, contentHash, dropped }, preservedFileName) {
    const rawText = fs.readFileSync(uploadPath, 'utf8');
    fs.unlinkSync(uploadPath);

    const pngName = preservedFileName || `${await mintCharacterId(request.user.directories)}.png`;
    const data = buildJsonImportData(rawText, request.user.directories, characterBasename(pngName));
    if (data === null) return '';

    await writeCharacter(request, pngName, data, { contentHash: contentHash ?? null, dropped });
    return pngName;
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
 * @param {{ request: import('express').Request, response?: import('express').Response, contentHash?: string|null, dropped?: string[] }} context `contentHash`: for bulk-import dedup; `dropped`: out, texts of dropped duplicate greetings
 * @param {string|undefined} preservedFileName Preserved file name
 * @returns {Promise<string>} Internal name of the character
 */
async function importFromImage(uploadPath, { request, contentHash, dropped }, preservedFileName) {
    const imgData = await readCharacterData(uploadPath);
    if (imgData === undefined) throw new Error('Failed to read character data');

    const extension = await imageFileExtension(uploadPath, request.file?.originalname ?? uploadPath);
    const pngName = preservedFileName || `${await mintCharacterId(request.user.directories)}.${extension}`;
    const data = buildPngImportData(imgData, request.user.directories, characterBasename(pngName));
    if (data === null) return '';

    try {
        await writeCharacter(request, pngName, data, { image: uploadPath, contentHash: contentHash ?? null, dropped });
    } finally {
        fs.unlinkSync(uploadPath);
    }
    return pngName;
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

router.post('/create', getFileNameValidationFunction('file_name'), async function (request, response) {
    try {
        if (!request.body) return response.sendStatus(400);

        request.body.ch_name = sanitize(request.body.ch_name);

        const initialFav = normalizeFav(request.body.fav);
        const charaData = charaFormatData(request.body);
        charaData.create_date = new Date().toISOString();
        omitFavField(charaData);
        const char = JSON.stringify(charaData);
        const internalName = request.body.file_name || await mintCharacterId(request.user.directories);
        const extension = request.file ? await imageFileExtension(path.join(request.file.destination, request.file.filename), request.file.originalname) : 'png';
        const avatarName = `${internalName}.${extension}`;

        if (!request.file) {
            await writeCharacter(request, avatarName, char, { fav: initialFav });
        } else {
            const crop = tryParse(request.query.crop);
            const uploadPath = path.join(request.file.destination, request.file.filename);
            try {
                await writeCharacter(request, avatarName, char, { image: uploadPath, crop, fav: initialFav });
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
                const result = await lib.tags.assign(avatarName, tagId).catch((error) => {
                    console.error(`[characters/create] Assigning tag ${tagId} to ${avatarName} failed:`, error);
                    return null;
                });
                if (result?.result !== 'ok') unassigned.push(tagId);
                const isPublic = tagUses && typeof tagUses === 'object' ? tagUses[tagId] : undefined;
                if (typeof result?.assigned === 'string' && typeof isPublic === 'boolean') await lib.tags.setUse(avatarName, result.assigned, isPublic);
            }
            if (unassigned.length > 0) response.setHeader('X-Unassigned-Tag-Ids', JSON.stringify(unassigned));
        }
        return response.send(avatarName);
    } catch (err) {
        console.error(err);
        sendWriteFailure(response, err);
    }
});

router.post('/rename', validateAvatarUrlMiddleware, async function (request, response) {
    if (!request.body.avatar_url || !request.body.new_name) {
        return response.sendStatus(400);
    }

    const avatarName = request.body.avatar_url;
    const newName = sanitize(request.body.new_name);

    try {
        const rawData = await readCardContent(request.user.directories, avatarName);
        if (rawData === undefined) throw new Error('Failed to read character file');

        const data = getCharaCardV2(JSON.parse(rawData));
        const oldName = data.data?.name ?? data.name;
        setAtPath(data, 'data.name', newName);
        data.name = newName;
        const renamed = typeof oldName === 'string' && oldName !== newName
            ? { from: oldName, pastChats: request.body.rename_past_chats === true }
            : undefined;
        await writeCharacter(request, avatarName, JSON.stringify(data), { renamed });

        const macroValues = await displayedMacroValues(request, request.body.displayed_macros);
        if (request.body.rename_past_chats === true) {
            return response.send({ avatar: avatarName, past_chats_renamed: 0, ...macroValues });
        }
        return response.send({ avatar: avatarName, ...macroValues });
    } catch (err) {
        console.error(err);
        return sendWriteFailure(response, err);
    }
});

router.post('/edit-avatar', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        if (!request.file) {
            return response.status(400).send('Error: no file uploaded');
        }

        if (!request.body || !request.body.avatar_url) {
            return response.status(400).send('Error: no avatar_url in request body');
        }

        const uploadPath = path.join(request.file.destination, request.file.filename);
        if (!fs.existsSync(uploadPath)) {
            return response.status(400).send('Error: uploaded file does not exist');
        }
        const data = await readCardContent(request.user.directories, request.body.avatar_url);
        if (data === undefined) {
            fs.unlinkSync(uploadPath);
            return response.status(400).send('Error: character does not exist');
        }

        const crop = tryParse(request.query.crop);
        try {
            await writeCharacter(request, request.body.avatar_url, data, { image: uploadPath, crop });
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

router.post('/crop', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const avatar = request.body?.avatar_url;
        if (typeof avatar !== 'string' || !avatar) {
            return response.status(400).send('Error: no avatar_url in request body');
        }
        const data = await readCardContent(request.user.directories, avatar);
        if (data === undefined) {
            return response.status(404).send('Error: character does not exist');
        }
        await writeCharacter(request, avatar, data, { crop: normalizeCrop(request.body.crop) });
        return response.sendStatus(200);
    } catch (err) {
        console.error('An error occurred while cropping an avatar', err);
        return sendWriteFailure(response, err);
    }
});

router.post('/remove-avatar', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const avatar = request.body?.avatar_url;
        if (typeof avatar !== 'string' || !avatar) {
            return response.status(400).send('Error: no avatar_url in request body');
        }
        const data = await readCardContent(request.user.directories, avatar);
        if (data === undefined) {
            return response.status(404).send('Error: character does not exist');
        }
        await writeCharacter(request, avatar, data, { image: null });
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
 * @param {string} avatar     Avatar filename (e.g. "char.png")
 * @param {object} updateData The merge payload to apply
 * @param {import("express").Request} request Express request object
 * @param {((data: any) => boolean) | null} [shouldSkip] Used for bulk merge filtering.
 * @param {{ destination: string, filename: string } | null} [avatarUpload] uploaded replacement image
 * @param {import("express").Response | null} [response] gets the tab's session when `chat` moves it
 * @returns {Promise<{ok: boolean, error?: string, skipped?: boolean, hashes?: Object<string, number>}>}
 */
async function mergeCharacterUpdate(avatar, updateData, request, shouldSkip = null, avatarUpload = null, response = null) {
    const pngStringData = await readCardContent(request.user.directories, avatar);
    if (!pngStringData) {
        return { ok: false, error: 'Invalid character file' };
    }

    let character = JSON.parse(pngStringData);

    if (typeof shouldSkip === 'function' && shouldSkip(character)) {
        return { ok: false, skipped: true };
    }

    const update = structuredClone(updateData);
    delete update.json_data;
    delete update.thing;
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
    await writeCharacter(request, avatar, JSON.stringify(character), { image, crop });
    if (favRequested) {
        await (await requestStore(request)).lib.setFav(TYPE.character, avatar, requestedFav);
    }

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
 * Single mode (`avatar` string) merges one character; bulk mode (`avatars` array) merges many in parallel, optionally filtered.
 * @param {import("express").Request} request - The HTTP request object
 * @param {import("express").Response} response - The HTTP response object
 * @returns {void}
 */
/**
 * Token counts of the saved card's fields, as the character editor shows them.
 * @param {import('express').Request} request
 * @param {string} avatar
 */
async function savedCardCounts(request, avatar) {
    try {
        const card = await wholeCharacter(request, avatar);
        return card ? await cardTokenCounts(request, { avatar, card }) : null;
    } catch (error) {
        console.error('Could not count the saved card:', error);
        return null;
    }
}

router.post('/merge-attributes', getFileNameValidationFunction('avatar'), async function (request, response) {
    try {
        if (request.file && typeof request.body.payload === 'string') {
            let parsedBody;
            try {
                parsedBody = JSON.parse(request.body.payload);
            } catch {
                return response.status(400).send({ message: 'Invalid payload JSON' });
            }
            if (typeof parsedBody.avatar !== 'string' || forbiddenRegExp.test(parsedBody.avatar)) {
                return response.status(400).send({ message: 'Invalid avatar filename' });
            }
            request.body = parsedBody;
        }

        // ── Bulk mode: avatars array is present ──────────────────
        if (Array.isArray(request.body.avatars)) {
            const { avatars, data, filter } = request.body;

            if (!isPlainObject(data)) {
                return response.status(400).send({ message: 'No valid update data provided.' });
            }

            let targetAvatars;
            if (avatars.length > 0) {
                for (const avatar of avatars) {
                    if (typeof avatar !== 'string' || forbiddenRegExp.test(avatar) || !isCharacterFilename(avatar)) {
                        return response.status(400).send({ message: `Invalid avatar filename: ${avatar}` });
                    }
                }
                targetAvatars = avatars;
            } else {
                targetAvatars = everyCharacter(request);
            }

            const updated = [];
            const skipped = [];
            const failed = [];

            const processOne = async (avatar) => {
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

                    const result = await mergeCharacterUpdate(avatar, data, request, shouldSkip);
                    if (result.ok) {
                        updated.push(avatar);
                    } else if (result.skipped) {
                        skipped.push(avatar);
                    } else {
                        console.warn(`Bulk merge failed for ${avatar}:`, result.error);
                        failed.push(avatar);
                    }
                } catch (error) {
                    console.error(`Bulk merge failed for ${avatar}:`, error);
                    failed.push(avatar);
                }
            };

            let batch = [];
            for await (const avatar of targetAvatars) {
                batch.push(avatar);
                if (batch.length < BULK_MERGE_CONCURRENCY) continue;
                await Promise.allSettled(batch.map(processOne));
                batch = [];
            }
            await Promise.allSettled(batch.map(processOne));

            return response.send({ updated, skipped, failed });
        }

        // ── Single mode (default behavior) ───────────────────────
        const { displayed_macros: displayedMacros, ...update } = request.body;

        let result;
        if (request.file) {
            const uploadPath = path.join(request.file.destination, request.file.filename);
            try {
                result = await mergeCharacterUpdate(update.avatar, update, request, null, request.file, response);
                if (result.ok) cacheBuster.bust(request, response);
            } finally {
                if (fs.existsSync(uploadPath)) fs.unlinkSync(uploadPath);
            }
        } else {
            result = await mergeCharacterUpdate(update.avatar, update, request, null, null, response);
        }

        if (result.ok) {
            const counts = await savedCardCounts(request, update.avatar);
            response.status(200).json({ ...(result.hashes ? { hashes: result.hashes } : {}), ...(counts ? { card_token_counts: counts } : {}), ...await displayedMacroValues(request, displayedMacros) });
        } else if (result.error === 'conflict' && result.conflictingFields) {
            response.status(409).json({ error: 'conflict', conflictingFields: result.conflictingFields });
        } else if (result.error === 'greeting-fields-forbidden') {
            response.status(400).json({
                error: 'greeting-fields-forbidden',
                touchedGreetingPaths: result.touchedGreetingPaths,
                message: 'first_mes and alternate_greetings can no longer be written through /merge-attributes - use the /greetings/* operations instead.',
            });
        } else {
            console.warn(result.error);
            response.status(400).send({ message: `Validation failed for ${update.avatar}`, error: result.error });
        }
    } catch (exception) {
        if (await sentDamaged(response, exception)) return;
        response.status(500).send({ message: 'Unexpected error while saving character.', error: exception.toString() });
    }
});


/**
 * @param {import('../users.js').UserDirectoryList} directories
 * @param {string} avatar
 * @param {(model: import('../greeting-items.js').GreetingModel) => {ok: boolean, reason?: string, same?: number, sameId?: number, model?: import('../greeting-items.js').GreetingModel, position?: number, id?: number, sourcePosition?: number, targetPosition?: number}} op
 * @returns {Promise<{ok: boolean, reason?: string, status?: number, same?: number, sameId?: number, greetings?: string[], ids?: number[], hashes?: number[], defaultPosition?: number|null, position?: number, id?: number, sourcePosition?: number, targetPosition?: number, baseRevision?: string, revision?: string}>}
 */
export function applyGreetingOperation(directories, avatar, op) {
    const key = `${directories.root}\u0000${avatar}`;
    const run = (greetingOperationQueues.get(key) ?? Promise.resolve()).then(() => runGreetingOperation(directories, avatar, op));
    const tail = run.then(() => {}, () => {});
    greetingOperationQueues.set(key, tail);
    void tail.then(() => {
        if (greetingOperationQueues.get(key) === tail) greetingOperationQueues.delete(key);
    });
    return run;
}

/** @type {Map<string, Promise<void>>} */
const greetingOperationQueues = new Map();

/**
 * @param {import('../users.js').UserDirectoryList} directories
 * @param {string} avatar
 * @param {Parameters<typeof applyGreetingOperation>[2]} op
 * @returns {ReturnType<typeof applyGreetingOperation>}
 */
async function runGreetingOperation(directories, avatar, op) {
    const pngStringData = await readCardContent(directories, avatar);
    if (!pngStringData) {
        return { ok: false, reason: 'character not found', status: 404 };
    }

    const character = JSON.parse(pngStringData);
    const lib = (await userStore(directories)).lib;
    const baseRevision = String((await lib.entity(TYPE.character, avatar)).version);
    const model = await lib.greetingModel(avatar);
    const result = op(model);
    if (!result.ok) {
        return { ok: false, reason: result.reason, status: 409, ...(Number.isInteger(result.same) ? { same: result.same, sameId: result.sameId } : {}) };
    }
    const editedGreetings = {
        ok: true,
        baseRevision,
        revision: baseRevision,
        greetings: result.model.greetings.map(g => g.text),
        ids: result.model.greetings.map(g => g.id),
        hashes: result.model.greetings.map(g => hashGreetingText(g.text)),
        defaultPosition: defaultPositionOf(result.model),
        position: result.position,
        id: result.id,
        sourcePosition: result.sourcePosition,
        targetPosition: result.targetPosition,
    };
    if (result.model === model) return editedGreetings;

    applyGreetingsModelToCard(character, { greetings: editedGreetings.greetings, defaultIndex: editedGreetings.defaultPosition });

    const validator = new TavernCardValidator(character);
    if (!validator.validate()) {
        return { ok: false, reason: validator.lastValidationError ?? 'validation failed', status: 500 };
    }

    await writeCharacter(/** @type {any} */ ({ user: { directories } }), avatar, JSON.stringify(character), { greetings: result.model });
    const store = await userStore(directories);
    const [card] = await store.people.trees([{ avatar }]);
    if (card !== null && card !== undefined) {
        const { relinkCardFirstMessages } = await import('../relink-card-first-messages.js');
        await relinkCardFirstMessages(store, card, editedGreetings.greetings.map((text, i) => ({ id: editedGreetings.ids[i], text })));
    }
    editedGreetings.revision = String((await lib.entity(TYPE.character, avatar)).version);
    return editedGreetings;
}

/**
 * @typedef {object} GreetingChangeRequest
 * @property {import('../users.js').UserDirectoryList} directories
 * @property {import('../user-stores.js').UserStore} store
 * @property {import('../chat-engine.js').Actor | null} actor
 * @property {string} avatar
 * @property {import('../greeting-ops.js').GreetingChange} change
 * @property {{ tree: bigint, groupId: string }} [group] group chat (with the character as member) whose openings the
 *   answer carries; absent: the character's own chat
 */
const greetingChangeQueues = new Map();

/**
 * Serializes greeting changes per character: `run` starts after earlier queued changes settle.
 * @template T
 * @param {{ directories: import('../users.js').UserDirectoryList, avatar: string }} p
 * @param {() => Promise<T>} run
 * @returns {Promise<T>}
 */
function inGreetingQueue({ directories, avatar }, run) {
    const key = directories.root + '\0' + avatar;
    const task = (greetingChangeQueues.get(key) ?? Promise.resolve()).then(run);
    const tail = task.then(() => {}, () => {});
    greetingChangeQueues.set(key, tail);
    void tail.then(() => { if (greetingChangeQueues.get(key) === tail) greetingChangeQueues.delete(key); });
    return task;
}

/** @param {GreetingChangeRequest} p */
export function changeGreetings(p) {
    return inGreetingQueue(p, () => changeGreetingsNow(p));
}

/**
 * Writes a greeting via `edit` with history (`LibraryEngine.writeGreeting`) in the character's greeting queue,
 * relinks openings that matched the old text, and emits `greeting-edited`.
 * @template R
 * @param {{ directories: import('../users.js').UserDirectoryList, store: import('../user-stores.js').UserStore,
 *   avatar: string, id: number, edit: (current: string) => { value: string } | { refused: R },
 *   actor: import('../world-info-engine.js').Actor | null }} p
 */
export function writeGreeting(p) {
    return inGreetingQueue(p, async () => {
        const { store, avatar, id } = p;
        const written = await store.lib.writeGreeting(avatar, id, p.edit, p.actor);
        if (typeof written === 'string' || !('change' in written) || written.change === null) return written;
        const text = String(written.value);
        const moves = await store.chats.linkGreetingMatches(written.card, { id, text }, { user: store.handle });
        store.events.emit('greeting-edited', {
            avatar, card: written.card, edit: { id, text, hash: hashGreetingText(text) },
            base_revision: written.baseRevision, revision: written.revision, moves,
        });
        return written;
    });
}

/** @param {GreetingChangeRequest} p */
async function changeGreetingsNow({ directories, store, actor, avatar, change, group }) {
    if (change.op === 'edit') {
        const result = await store.lib.editGreeting(avatar, change.id, change.hash, change.text);
        if (!result.ok) return { result, firstMessage: null };
        const moves = result.changed ? await store.chats.linkGreetingMatches(result.card, { id: change.id, text: change.text }, { user: store.handle }) : [];
        const event = { avatar, card: result.card, edit: result.edit, base_revision: result.baseRevision, revision: result.revision, moves };
        if (result.changed) store.events.emit('greeting-edited', event);
        const tree = group?.tree ?? result.card;
        const firstMessage = actor === null ? null : { greeting_edit: { owner: await greetingEditOwner(store, tree), revision: result.revision } };
        return { result, firstMessage };
    }
    const result = await applyGreetingOperation(directories, avatar, greetingOperation(change));
    const [tree] = actor === null ? [null] : group ? [group.tree] : await store.people.trees([{ avatar }]);
    if (!result.ok || tree === null || tree === undefined || actor === null) return { result, firstMessage: null };
    const owner = group ? { groupId: group.groupId } : { avatar };
    return { result, firstMessage: await countedFirstMessageState(directories, { store, tree, actor, owner }) };
}

/**
 * @param {import('express').Request} request
 * @param {import('express').Response} response
 * @param {import('../greeting-ops.js').GreetingChange} change
 */
async function sendGreetingChange(request, response, change) {
    const avatar = String(request.body.avatar_url || '');
    const store = await requestStore(request);
    const actor = await sessionActorOf(request, store, avatar);
    const { result, firstMessage } = await changeGreetings({ directories: request.user.directories, store, actor, avatar, change });
    if (!result.ok) {
        return response.status(result.status ?? 409).send({ ok: false, reason: result.reason, ...(Number.isInteger(result.sameId) ? { same_id: result.sameId, ...(Number.isInteger(result.same) ? { same_position: result.same } : {}), ...('revision' in result ? { revision: result.revision } : {}) } : {}) });
    }
    if ('edit' in result) {
        return response.send({ ok: true, edit: result.edit, base_revision: result.baseRevision, revision: result.revision, ...(firstMessage ?? {}) });
    }
    const counts = await savedCardCounts(request, avatar);
    /** @type {Record<string, unknown>} */
    const body = { ok: true, delta: { ...change, ...(result.id !== undefined ? { id: result.id } : {}),
        ...(change.op === 'add' ? { position: result.position, hash: hashGreetingText(change.text) } : {}),
        default_position: result.defaultPosition }, base_revision: result.baseRevision, revision: result.revision,
    ...(counts ? { card_token_counts: counts } : {}), ...(firstMessage ?? {}) };
    if (result.position !== undefined) body.position = result.position;
    if (result.id !== undefined) body.id = result.id;
    if (result.sourcePosition !== undefined) body.source_position = result.sourcePosition;
    if (result.targetPosition !== undefined) body.target_position = result.targetPosition;
    return response.status(200).send(body);
}

/**
 * @param {import('express').Request} request
 * @param {import('../user-stores.js').UserStore} store
 * @param {string} avatar
 * @returns {Promise<import('../chat-engine.js').Actor | null>}
 */
async function sessionActorOf(request, store, avatar) {
    if (sessionHeaderOf(request) === undefined) return null;
    const [tree] = await store.people.trees([{ avatar }]);
    if (tree === null || tree === undefined) return null;
    return (await requestSession(store.chats, request, tree)).reader();
}

router.post('/greetings/count', validateAvatarUrlMiddleware, async (request, response) => {
    try {
        const { avatar_url: avatar, greeting_id: id, expected_hash: hash } = request.body;
        if (typeof avatar !== 'string' || !Number.isInteger(id) || !Number.isFinite(hash)) return response.sendStatus(400);
        const { lib } = await requestStore(request);
        const greeting = await lib.readGreeting(avatar, id);
        if (!greeting) return response.sendStatus(404);
        const { text } = greeting;
        if (hashGreetingText(text) !== hash) return response.sendStatus(409);
        const owner = request.body.first_message_owner;
        const message_counts = await countSent(request, { avatar: owner?.group_id ? null : avatar, groupId: owner?.group_id ?? null }, {
            swipes: [{ mes: text, is_user: false, original_avatar: avatar, extra: { greeting_id: id } }],
        });
        return response.send({ ...await greetingTokenCount(request, avatar, text), message_counts });
    } catch (error) {
        console.error('Could not count the edited greeting:', error);
        return response.sendStatus(500);
    }
});

router.post('/greetings/get', validateAvatarUrlMiddleware, async (request, response) => {
    try {
        const store = await requestStore(request);
        const avatar = String(request.body.avatar_url || '');
        const e = await store.lib.entity(TYPE.character, avatar);
        if (!e) return response.sendStatus(404);
        const model = cardGreetingListOf(e);
        let firstMessage;
        const owner = request.body.first_message_owner;
        if (owner && sessionHeaderOf(request) !== undefined) {
            const [tree] = await store.people.trees([owner.group_id ? { group: owner.group_id } : { avatar: owner.avatar_url }]);
            if (tree !== null && tree !== undefined) {
                const actor = (await requestSession(store.chats, request, tree)).reader();
                firstMessage = await firstMessageState({ store, tree, actor });
            }
        }
        return response.send({ greetings: model.texts, ids: model.ids, hashes: model.texts.map(hashGreetingText), default_position: model.defaultIndex, revision: String(e.version), ...(firstMessage ? { first_message_state: firstMessage } : {}) });
    } catch (error) {
        console.error('Could not refresh greetings:', error);
        return response.sendStatus(500);
    }
});

router.post('/greetings/add', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const avatar = String(request.body.avatar_url || '');
        const text = request.body.text;
        if (!avatar) return response.status(400).send({ ok: false, reason: 'avatar_url is required' });
        if (typeof text !== 'string') return response.status(400).send({ ok: false, reason: 'text is required' });
        if (text === '') return response.status(400).send({ ok: false, reason: 'refused to add empty greeting text' });
        if (request.body.append === true) {
            if (request.body.position !== undefined || request.body.expected_length !== undefined) {
                return response.status(400).send({ ok: false, reason: 'append takes no position or expected_length' });
            }
            return await sendGreetingChange(request, response, { op: 'add', text });
        }
        const position = Number(request.body.position);
        const expectedLength = Number(request.body.expected_length);
        if (!Number.isInteger(position)) return response.status(400).send({ ok: false, reason: 'position must be an integer' });
        if (!Number.isInteger(expectedLength)) return response.status(400).send({ ok: false, reason: 'expected_length is required' });
        return await sendGreetingChange(request, response, { op: 'add', text, position, expectedLength });
    } catch (error) {
        if (await sentDamaged(response, error)) return;
        console.error('Error adding greeting:', error);
        return response.status(500).send({ ok: false, reason: 'internal error' });
    }
});

router.post('/greetings/edit', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const avatar = String(request.body.avatar_url || '');
        const { greeting_id: id, expected_hash: expectedHash, text } = request.body;
        if (!avatar) return response.status(400).send({ ok: false, reason: 'avatar_url is required' });
        if (typeof text !== 'string') return response.status(400).send({ ok: false, reason: 'text is required' });
        if (text === '') return response.status(400).send({ ok: false, reason: 'refused to blank stored greeting text' });
        if (!Number.isInteger(id)) return response.status(400).send({ ok: false, reason: 'greeting_id must be an integer' });
        if (!Number.isFinite(expectedHash)) return response.status(400).send({ ok: false, reason: 'expected_hash is required' });
        return await sendGreetingChange(request, response, { op: 'edit', id, hash: expectedHash, text });
    } catch (error) {
        if (await sentDamaged(response, error)) return;
        console.error('Error editing greeting:', error);
        return response.status(500).send({ ok: false, reason: 'internal error' });
    }
});

router.post('/greetings/delete', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const avatar = String(request.body.avatar_url || '');
        const { greeting_id: id, expected_hash: expectedHash } = request.body;
        if (!avatar) return response.status(400).send({ ok: false, reason: 'avatar_url is required' });
        if (!Number.isInteger(id)) return response.status(400).send({ ok: false, reason: 'greeting_id must be an integer' });
        if (!Number.isFinite(expectedHash)) return response.status(400).send({ ok: false, reason: 'expected_hash is required' });
        return await sendGreetingChange(request, response, { op: 'delete', id, hash: expectedHash });
    } catch (error) {
        if (await sentDamaged(response, error)) return;
        console.error('Error deleting greeting:', error);
        return response.status(500).send({ ok: false, reason: 'internal error' });
    }
});

router.post('/greetings/select', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const avatar = String(request.body.avatar_url || '');
        const { greeting_id: id, expected_hash: expectedHash, order } = request.body;
        if (!avatar || !Number.isInteger(id) || !Number.isFinite(expectedHash) || !Number.isSafeInteger(order)) return response.status(400).send({ ok: false, reason: 'avatar_url, greeting_id, expected_hash and order are required' });
        const tab = sessionHeaderOf(request);
        if (tab === undefined || tab === 'none') return response.status(400).send({ ok: false, reason: 'the tab has no session' });
        const store = await requestStore(request);
        const greeting = await store.lib.readGreeting(avatar, id);
        if (!greeting || hashGreetingText(greeting.text) !== expectedHash) return response.status(409).send({ ok: false, reason: 'the greeting changed or is gone' });
        const document = settingsDocumentOf(request.user.directories);
        if (!document) throw new Error('settings not open');
        await showGreeting(document, { user: request.user.profile.handle, session: tab }, avatar, id, order);
        return response.send({ ok: true, greeting_selected: { id } });
    } catch (error) {
        console.error('Error saving the selected greeting:', error);
        return response.status(500).send({ ok: false, reason: 'internal error' });
    }
});

/**
 * Yields every character avatar in name order, paged.
 * @param {import('express').Request} request
 * @returns {AsyncGenerator<string, void, undefined>}
 */
async function* everyCharacter(request) {
    const { lib } = await requestStore(request);
    /** @type {string | undefined} */
    let cursor;
    for (;;) {
        const page = await lib.query({ sortField: 'name', limit: EVERY_PAGE, cursor, includeRows: false, includeTotal: false, includeHashes: true, includeGroups: false });
        const rows = /** @type {{ id: string }[]} */ (page.hashRows);
        for (const row of rows) yield row.id;
        if (typeof page.cursor !== 'string' || rows.length === 0) return;
        cursor = page.cursor;
    }
}

const EVERY_PAGE = 500;

router.post('/fav', getFileNameValidationFunction('avatar'), async function (request, response) {
    try {
        const { avatar, fav, bulk, toggle } = request.body ?? {};
        const { lib } = await requestStore(request);
        const flip = async (/** @type {string} */ key) => {
            const e = await lib.entity(TYPE.character, key);
            if (!e) return null;
            await lib.setFav(TYPE.character, key, !e.fav);
            return !e.fav;
        };

        if (Array.isArray(bulk)) {
            const results = [];
            for (const entry of bulk) {
                if (typeof entry?.avatar !== 'string' || !entry.avatar) {
                    results.push({ avatar: entry?.avatar, ok: false });
                    continue;
                }
                if (entry.toggle === true) {
                    const next = await flip(entry.avatar);
                    results.push(next === null ? { avatar: entry.avatar, ok: false } : { avatar: entry.avatar, ok: true, fav: next });
                    continue;
                }
                const updated = await lib.setFav(TYPE.character, entry.avatar, normalizeFav(entry.fav));
                results.push({ avatar: entry.avatar, ok: updated !== null });
            }
            return response.send({ results });
        }

        if (typeof avatar !== 'string' || !avatar) {
            return response.status(400).send({ error: true, reason: 'avatar-required' });
        }
        if (toggle === true) {
            const next = await flip(avatar);
            if (next === null) {
                return response.status(404).send({ error: true, reason: 'not-tracked' });
            }
            return response.send({ fav: next });
        }
        const updated = await lib.setFav(TYPE.character, avatar, normalizeFav(fav));
        if (updated === null) {
            return response.status(404).send({ error: true, reason: 'not-tracked' });
        }
        return response.sendStatus(204);
    } catch (err) {
        if (await sentDamaged(response, err)) return;
        console.error('[characters/fav] Failed to update favorite status:', err);
        return response.status(500).send({ error: true });
    }
});

router.post('/allow-global-styles', async function (request, response) {
    try {
        const { avatar, allowed, bulk } = request.body ?? {};
        const { lib } = await requestStore(request);

        if (Array.isArray(bulk)) {
            for (const entry of bulk) {
                if (typeof entry.avatar === 'string' && entry.avatar) {
                    await lib.setAllowGlobalStyles(entry.avatar, entry.allowed === true || entry.allowed === 'true');
                }
            }
            return response.sendStatus(204);
        }

        if (typeof avatar !== 'string' || !avatar) {
            return response.status(400).send({ error: true, reason: 'avatar-required' });
        }
        const updated = await lib.setAllowGlobalStyles(avatar, allowed === true || allowed === 'true');
        if (!updated) {
            return response.status(404).send({ error: true, reason: 'not-tracked' });
        }
        return response.sendStatus(204);
    } catch (err) {
        if (await sentDamaged(response, err)) return;
        console.error('[characters/allow-global-styles] Failed to update:', err);
        return response.status(500).send({ error: true });
    }
});

/**
 * @param {import('express').Request} request
 * @param {string} avatarUrl
 * @param {boolean} deleteChats
 * @returns {Promise<{ok: true, dropped: any}|{ok: false, status: number, message?: string|null}>}
 */
async function deleteOneCharacter(request, avatarUrl, deleteChats) {
    if (avatarUrl !== sanitize(avatarUrl)) {
        console.error('Malicious filename prevented');
        return { ok: false, status: 403 };
    }
    const store = await requestStore(request);
    const e = await store.lib.entity(TYPE.character, avatarUrl);
    if (!e) return { ok: false, status: 400 };
    if (e.damaged) {
        const message = await damageMessage(request.user.directories, new DamagedItem(e, 'entity'), 'It wasn\'t deleted.');
        return { ok: false, status: 409, message };
    }

    /** @type {any} */
    let dropped = null;
    try {
        if (deleteChats) {
            const session = await requestSession(store.chats, request, e.id);
            const deleted = await store.chats.deleteTree({ tree: e.id, actor: session.actor() });
            dropped = droppedOf(deleted);
            if (dropped) console.warn(`[characters/delete] Deleting ${avatarUrl} with its chats dropped:`, JSON.stringify(dropped));
        }
        await store.lib.deleteEntity(TYPE.character, avatarUrl, { keepChats: !deleteChats });
    } catch (err) {
        console.error('[characters/delete] Failed to delete the character:', err);
        return { ok: false, status: 500 };
    }
    await tabs.treeDeleted(uiUser(request), String(e.id)).catch(error => console.error('[characters/delete] failed to close chat tabs:', error));
    await inAvatarLane(store.lib, avatarUrl, async () => fs.rmSync(avatarFile(request.user.directories, avatarUrl), { force: true }));
    return { ok: true, dropped };
}

router.post('/delete', requireSessionHeader, validateAvatarUrlMiddleware, async function (request, response) {
    if (!request.body) {
        return response.sendStatus(400);
    }

    if (Array.isArray(request.body.avatar_urls)) {
        const avatarUrls = request.body.avatar_urls;
        const deleteChats = request.body.delete_chats == true;
        const results = [];
        for (const avatarUrl of avatarUrls) {
            if (typeof avatarUrl !== 'string' || !avatarUrl || forbiddenRegExp.test(avatarUrl)) {
                results.push({ avatar_url: avatarUrl, ok: false });
                continue;
            }
            const result = await deleteOneCharacter(request, avatarUrl, deleteChats);
            results.push(result.ok ? { avatar_url: avatarUrl, ok: true, ...(result.dropped ? { dropped: result.dropped } : {}) } : { avatar_url: avatarUrl, ok: false, ...(result.message ? { error: result.message } : {}) });
        }
        return response.send({ results });
    }

    if (!request.body.avatar_url) {
        return response.sendStatus(400);
    }

    const result = await deleteOneCharacter(request, request.body.avatar_url, request.body.delete_chats == true);
    if (!result.ok) {
        if (result.message) return response.status(result.status).send({ error: result.message, message: result.message });
        return response.sendStatus(result.status);
    }

    return result.dropped ? response.send({ dropped: result.dropped }) : response.sendStatus(200);
});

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
    const converted = fresh.length ? await lib.store.meta(fresh.map(convertedFileKey)) : [];
    for (const [i, avatar] of fresh.entries()) {
        const file = path.join(directories.characters, avatar);
        try {
            if (converted[i] !== null) {
                const st = await fsPromises.stat(file);
                if (converted[i] === JSON.stringify([st.size, st.mtimeMs])) {
                    skipped++;
                    continue;
                }
            }
            const raw = await readCharacterData(file);
            const data = raw === undefined ? null : buildPngImportData(raw, directories, path.parse(avatar).name);
            if (data === null) {
                failed.push(avatar);
                continue;
            }
            const contentHash = await hashFileContents(file);
            await writeCharacter(request, avatar, data, { image: file, contentHash });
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
    console.info(`[characters/rescan] imported ${imported}, skipped ${skipped} converted, failed ${failed.length}${failed.length ? `: ${failed.join(', ')}` : ''}`);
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
 * Leaves out the characters and groups in closed folders, for the unsearched main list.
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
 * @param {import('express').Request} request
 * @param {object} body
 * @param {{ compat?: boolean }} [o]
 * @returns {Promise<QueryReply>}
 */
async function runQuery(request, body, { compat = true } = {}) {
    const filter = { ...(body.filter ?? {}) };
    const sort = body.sort ?? {};
    const include = Array.isArray(body.include) ? body.include : ['rows', 'total'];
    const includeGroups = filter.includeGroups === true;
    const group = typeof filter.group === 'boolean' ? filter.group : undefined;
    if (group === true && !includeGroups) {
        return queryReply(400, { error: true, reason: 'group-requires-include-groups', message: 'filter.group true requires filter.includeGroups.' });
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
        if (!includeGroups) {
            return queryReply(400, { error: true, reason: 'folder-requires-include-groups', message: 'filter.folder requires filter.includeGroups: its list leads with folder rows.' });
        }
    }
    const folderOrder = filter.folderOrder ?? 'manual';
    delete filter.folderOrder;
    if (!FOLDER_ORDERS.has(folderOrder)) {
        return queryReply(400, { error: true, reason: 'invalid-folder-order', message: `filter.folderOrder takes one of: ${[...FOLDER_ORDERS].join(', ')}.` });
    }

    const store = await requestStore(request);
    const { lib } = store;
    // Only the unsearched main list has folder rows and hides closed folders' members; a search matches characters and
    // groups by their fields alone, and a folder case is only a tag filter.
    const listsFolders = folderCase === 'none' && searchTerm === '';
    delete filter.folder;
    if (listsFolders) await hideClosedFolderMembers(lib, filter);
    else if (folderCase !== undefined && folderCase !== 'none') filterToFolder(filter, folderCase);

    const page = Number.isFinite(Number(body.page)) && Number(body.page) >= 1 ? Math.trunc(Number(body.page)) : 1;
    const pageSize = Number.isFinite(Number(body.pageSize)) && Number(body.pageSize) > 0
        ? Math.min(Math.trunc(Number(body.pageSize)), MAX_QUERY_PAGE_SIZE)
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
    const folder = folderCase === undefined || folderCase === 'none' ? undefined : await shownFolder(lib, folderCase);
    await lib.withFolderMembers(lead.rows, {
        sortField: relevance ? tie?.field : sort.field,
        sortOrder: relevance ? tie?.order : sort.order,
        seed: relevance ? tieSeed : seed,
    });

    const result = leadEndsPage && !includeTotal && !includeHidden ? { rows: [], hashRows: [] } : await lib.query({
        tags: filter.tags,
        fav: typeof filter.fav === 'boolean' ? filter.fav : undefined,
        world: filter.world,
        ranges: filter.ranges,
        excludeIds: filter.excludeIds,
        ids: filter.ids,
        sortField: sort.field,
        sortOrder: sort.order,
        seed,
        ...(tie ? { tieSortField: tie.field, tieSortOrder: tie.order, tieSeed } : {}),
        offset: lead.entities.cursor === undefined ? lead.entities.offset : 0,
        limit: lead.entities.limit,
        cursor: lead.entities.cursor,
        includeRows: includeRows && !leadEndsPage,
        includeTotal,
        includeHashes: includeHashes && !leadEndsPage,
        includeHidden,
        groupsOnly: includeGroups && group === true,
        includeGroups: includeGroups && group !== false,
        hiddenKinds: { characters: true, groups: includeGroups },
        ...(searchTerm ? { search: searchTerm } : {}),
    });
    if (result === 'invalid-cursor') {
        return queryReply(400, { error: true, reason: 'invalid-cursor', message: 'Cursor is for a different sort; retry without it.' });
    }

    const listed = /** @type {{ id: string, isGroup?: boolean, type?: string }[]} */ ((includeHashes ? result.hashRows : result.rows) ?? []);
    const keys = listed.map(r => ({ key: r.id, group: includeHashes ? !!r.isGroup : r.type === 'group' }));
    const ids = compat ? await Promise.all(keys.map(async k => (await lib.ids(k.group ? TYPE.group : TYPE.character, [k.key]))[0])) : keys.map(() => null);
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

    const groupKeys = keys.filter(k => k.group).map(k => k.key);
    const groups = new Map((compat && groupKeys.length ? await groupObjects(request, groupKeys, { shown: true }) : []).filter(g => g !== null && !g.damaged).map(g => [(g).id, g]));
    const nameStyles = draws ? await listNameStyles(request, draws, lib, [...ids, ...leadThings], [...groups.values()], body.drawsMore === true) : undefined;

    if (includeHashes) {
        const hashRows = /** @type {any[]} */ (result.hashRows ?? []).map((r, i) => {
            const group = r.isGroup ? groups.get(r.id) : undefined;
            return { ...r, ...(group ? groupDigests(group) : {}) };
        });
        /** @type {object[] | undefined} */
        let favHashRows;
        if (body.favs && typeof body.favs === 'object' && !Array.isArray(body.favs)) {
            const favs = await runQuery(request, { filter: body.favs.filter, sort: body.favs.sort, page: 1, pageSize: body.favs.pageSize, include: ['hashes'] }, { compat });
            if (!('hashes' in favs)) return favs;
            favHashRows = favs.hashes.hashRows;
        }
        return {
            hashes: {
                seq, token, total: total?.count, approxTotal: !!total?.approx, hashRows,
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
        const rows = /** @type {any[]} */ (result.rows ?? []).map((r, i) => {
            const thing = ids[i] === null ? {} : { thing: String(ids[i]) };
            const item = { ...r.item, ...thing };
            return { type: r.type, item };
        });
        payload.rows = includeGroups ? [...leadRows.map(item => ({ type: 'folder', item })), ...rows] : rows.map(r => r.item);
    }
    if (total && include.includes('total')) payload.total = total.approx ? `~${total.count}` : total.count;
    if (includeHidden) payload.hidden = result.approxHidden ? `~${result.hidden}` : result.hidden;
    return queryReply(200, payload);
}

/**
 * Name styles for a list page's folders, characters, groups and group members.
 * @param {import('express').Request} request
 * @param {string} scope
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {(bigint | string | null)[]} ids folder, character and group ids on the page
 * @param {any[]} groups
 * @param {boolean} more continues a page already partly sent
 */
async function listNameStyles(request, scope, lib, ids, groups, more) {
    const members = [...new Set(groups.flatMap(g => (Array.isArray(g?.members) ? g.members.filter(m => typeof m === 'string') : [])))];
    const memberIds = members.length ? await lib.ids(TYPE.character, members) : [];
    return pageNameStyles(request, scope, [...ids, ...memberIds], { adding: more });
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

router.post('/exists', async function (request, response) {
    try {
        const ids = Array.isArray(request.body?.ids) ? request.body.ids : null;
        if (!ids || ids.some(id => typeof id !== 'string')) {
            return response.sendStatus(400);
        }
        const { lib } = await requestStore(request);
        const found = await lib.ids(TYPE.character, ids);
        /** @type {Record<string, boolean>} */
        const result = {};
        ids.forEach((id, i) => { result[id] = found[i] !== null; });
        return response.send(result);
    } catch (err) {
        console.error('[characters/exists] Existence check failed:', err);
        return response.status(500).send({ error: true });
    }
});

router.post('/find', async function (request, response) {
    try {
        const body = request.body ?? {};
        const name = body.name ?? null;
        if (name !== null && typeof name !== 'string') return response.sendStatus(400);
        const { lib } = await requestStore(request);
        if (body.type === 'group') {
            if (!name) return response.sendStatus(400);
            return response.send({ ids: await lib.findGroups(name) });
        }
        if (body.type !== undefined && body.type !== 'character') return response.sendStatus(400);
        const tags = body.tags ?? null;
        if (tags !== null && (!Array.isArray(tags) || tags.some(tag => typeof tag !== 'string'))) return response.sendStatus(400);
        return response.send(await lib.findCharacters({
            name,
            allowAvatar: body.allowAvatar !== false,
            insensitive: body.insensitive !== false,
            tags,
        }));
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
    const chatBytes = row.chat ? Buffer.byteLength(row.chat, 'utf8') : 0;
    return 1 + 2 + idBytes + (row.isGroup ? 4 + 4 + 4 : 8 + 4) + 8 + 8 + 8 + 8 + 8 + 2 + chatBytes;
}

/**
 * @param {Buffer} buf
 * @param {number} offset
 * @param {any} row
 * @returns {number}
 */
function writeHashRow(buf, offset, row) {
    const hasCreateDate = row.create_date !== null && row.create_date !== undefined;
    const flags = (row.isGroup ? 0b01 : 0) | (hasCreateDate ? 0b10 : 0);
    buf.writeUInt8(flags, offset); offset += 1;

    const idBytes = Buffer.byteLength(row.id, 'utf8');
    buf.writeUInt16LE(idBytes, offset); offset += 2;
    buf.write(row.id, offset, idBytes, 'utf8'); offset += idBytes;

    if (row.isGroup) {
        buf.writeUInt32LE(row.favHash >>> 0, offset); offset += 4;
        buf.writeUInt32LE(row.tagIdsHash >>> 0, offset); offset += 4;
        buf.writeUInt32LE(row.contentHash >>> 0, offset); offset += 4;
    } else {
        buf.writeDoubleLE(row.version, offset); offset += 8;
        buf.writeUInt32LE(row.tagIdsHash >>> 0, offset); offset += 4;
    }

    buf.writeDoubleLE(row.date_added ?? 0, offset); offset += 8;
    buf.writeDoubleLE(hasCreateDate ? row.create_date : 0, offset); offset += 8;
    buf.writeDoubleLE(row.date_last_chat ?? 0, offset); offset += 8;
    buf.writeDoubleLE(row.chat_size ?? 0, offset); offset += 8;
    buf.writeDoubleLE(row.data_size ?? 0, offset); offset += 8;

    const chatBytes = row.chat ? Buffer.byteLength(row.chat, 'utf8') : 0;
    buf.writeUInt16LE(chatBytes, offset); offset += 2;
    if (chatBytes > 0) {
        buf.write(row.chat, offset, chatBytes, 'utf8'); offset += chatBytes;
    }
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

router.get('/changes/stream', async function (request, response) {
    let store;
    try {
        store = await requestStore(request);
    } catch (err) {
        console.error('[characters/changes/stream] cannot open store:', err);
        return response.sendStatus(500);
    }
    const { lib } = store;
    response.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
    });
    response.write(':ok\n\n');
    touchBrowserPresence();

    const send = (/** @type {object} */ frame) => response.write(`data: ${JSON.stringify(frame)}\n\n`);
    const tab = await tabStreamSession(request, store, send);
    /** @type {Map<string, { actsFor: string | null, detach: () => void }>} the sessions whose views this stream carries, each with the session it acts for and its detach */
    const carried = new Map();
    let closed = false;
    /** @type {(() => void) | null} */
    let unwatchWindow = null;
    /** @type {import('@st/server-ui').Connection | null} */
    let connection = null;
    if (tab) {
        const user = uiUser(request);
        const device = deviceIdOf(request.query.device);
        const windowConnection = connection = ui.connect(user, tab.home, device, send);
        // Keep the stream attached to every session the window's tabs show.
        let syncing = Promise.resolve();
        const sync = () => syncing = syncing.then(async () => {
            const { all, chat } = await tabs.sessionsOf(user, tab.home);
            if (closed) return;
            for (const [session, { detach }] of carried) {
                if (all.some(each => each.session === session)) continue;
                detach();
                carried.delete(session);
            }
            // Reattach when `actsFor` changes so the views follow it.
            for (const { session, actsFor } of all) {
                if (carried.get(session)?.actsFor === actsFor) continue;
                carried.set(session, { actsFor, detach: windowConnection.attach(session, actsFor) });
            }
            tab.follow(chat ?? tab.home);
        }).catch(error => console.error('[characters/changes/stream] failed to sync window sessions:', error));
        unwatchWindow = tabs.watch(user, tab.home, () => void sync());
        await sync();
    }

    const presenceInterval = setInterval(() => {
        response.write(':ping\n\n');
        touchBrowserPresence();
    }, PRESENCE_PING_INTERVAL_MS);

    const writeChanged = debounce(() => response.write('data: {}\n\n'), 500, 2000);
    const writeGroupsChanged = debounce(() => send({ type: 'groups-changed' }), 500, 2000);
    const writeTagsChanged = debounce(() => send({ type: 'tags-changed' }), 500, 2000);
    const writeViewsChanged = debounce(() => send({ type: 'views-changed' }), 200, 1000);

    let entityEnd = await lib.changesEnd();
    let assignmentEnd = (await lib.tags.entityChangesEnd()).seq;
    let tagEnd = await lib.tags.changesSeq();
    const onCommit = (/** @type {object[]} */ records) => reading(async () => {
        try {
            const nextEntity = await lib.changesEnd();
            const nextAssignment = (await lib.tags.entityChangesEnd()).seq;
            const nextTag = await lib.tags.changesSeq();
            if (nextEntity !== entityEnd && await lib.feedChanged(entityEnd, nextEntity)) writeChanged();
            if (nextAssignment !== assignmentEnd || records.some(r => /** @type {any} */ (r).kind === 'entityCreate' && /** @type {any} */ (r).type === TYPE.group)) writeGroupsChanged();
            if (nextTag !== tagEnd) writeTagsChanged();
            // A switched use changes no tag feed; the tabs showing that character reread its uses.
            const switched = [...new Set(records.flatMap(r => (/** @type {any} */ (r).field === TAG_USES_FIELD ? [(r).entity] : [])))];
            if (switched.length > 0) {
                const keys = (await lib.store.libraryKeys(switched)).flatMap((/** @type {any} */ k) => (k?.type === TYPE.character ? [k.key] : []));
                if (keys.length > 0) send({ type: 'tag-uses', ids: keys });
            }
            entityEnd = nextEntity;
            assignmentEnd = nextAssignment;
            tagEnd = nextTag;
            await tab?.told(records);
        } catch (err) {
            console.error('[characters/changes/stream] failed to send change:', err);
        }
    });
    let greetingPushChain = Promise.resolve();
    const onGreetingEdited = (event) => {
        greetingPushChain = greetingPushChain.then(() => reading(async () => {
            try {
                let firstMessage;
                if (tab) {
                    const here = await store.chats.pointer(tab.chat());
                    if (here && (here.tree === event.card || (await store.people.members(here.tree)).some(member => member.id === event.card))) {
                        firstMessage = { owner: await greetingEditOwner(store, here.tree), revision: event.revision };
                    }
                }
                send({ type: 'greeting-edit', avatar: event.avatar, edit: event.edit, base_revision: event.base_revision, revision: event.revision, greeting_edit: firstMessage });
            } catch (error) { console.error('Could not push the greeting edit:', error); }
        }));
    };
    const onTagChanges = () => writeTagsChanged();
    const onMessageCounts = (/** @type {object[]} */ counts) => send({ type: 'message-counts', counts });
    const onChatLinks = (/** @type {{ session: string, links: object }} */ pushed) => {
        if (tab && pushed.session === tab.chat()) send({ type: 'chat-links', links: pushed.links });
    };
    const onTagOrderSettled = () => send({ type: 'tag-order-settled' });
    const onTagMoveFailed = (/** @type {object} */ payload, /** @type {{ delivered?: boolean }} */ ack) => {
        send({ type: 'tag-move-failed', ...payload });
        if (ack) ack.delivered = true;
    };
    const onViewsChanged = (/** @type {string} */ handle) => {
        if (handle === store.handle) writeViewsChanged();
    };

    store.events.on('commit', onCommit);
    store.events.on('greeting-edited', onGreetingEdited);
    store.events.on(MESSAGE_COUNTS_EVENT, onMessageCounts);
    store.events.on(CHAT_LINKS_EVENT, onChatLinks);
    lib.tags.on('tag-changes', onTagChanges);
    lib.tags.on('tag-order-settled', onTagOrderSettled);
    lib.tags.on('tag-move-failed', onTagMoveFailed);
    savedViewsEvents.on('changed', onViewsChanged);
    const onStoreClosed = () => response.end();
    store.events.once('close', onStoreClosed);
    endRequestReading(request);

    request.on('close', () => {
        store.events.off('commit', onCommit);
        store.events.off('greeting-edited', onGreetingEdited);
        store.events.off(MESSAGE_COUNTS_EVENT, onMessageCounts);
        store.events.off(CHAT_LINKS_EVENT, onChatLinks);
        lib.tags.off('tag-changes', onTagChanges);
        lib.tags.off('tag-order-settled', onTagOrderSettled);
        lib.tags.off('tag-move-failed', onTagMoveFailed);
        savedViewsEvents.off('changed', onViewsChanged);
        store.events.off('close', onStoreClosed);
        for (const f of [writeChanged, writeGroupsChanged, writeTagsChanged, writeViewsChanged]) f.cancel();
        clearInterval(presenceInterval);
        closed = true;
        unwatchWindow?.();
        for (const { detach } of carried.values()) detach();
        connection?.close();
        tab?.release();
    });
});

const SESSION_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TAB_TOKEN = /^[0-9A-Za-z_-]{8,64}$/;
const STATE_KINDS = new Set(['stateChange', 'stateUnset']);

/**
 * @param {import('express').Request} request
 * @param {import('../user-stores.js').UserStore} store
 * @param {(frame: object) => void} send
 * @returns {Promise<{ home: string, chat(): string, follow(session: string): void, told(records: object[]): Promise<void>, release(): void } | null>}
 *   `home`: the window's home session, held by the stream; `chat`: the session whose chat the legacy page shows,
 *   which frames track (`follow` changes it)
 */
async function tabStreamSession(request, store, send) {
    const token = typeof request.query.token === 'string' && TAB_TOKEN.test(request.query.token) ? request.query.token : null;
    if (token === null) return null;
    const requestedSession = typeof request.query.session === 'string' && SESSION_KEY.test(request.query.session) ? request.query.session : null;
    if (requestedSession === null) return null;
    const { chats } = store;
    let closed = false;
    request.once('close', () => closed = true);
    const claim = await claimTabSession({ root: request.user.directories.root, session: requestedSession, token });
    if (closed) {
        claim.release();
        return null;
    }
    const home = claim.session;
    let session = home;
    const ownerOf = async (/** @type {bigint} */ tree) => {
        const [key] = await store.lib.store.libraryKeys([tree]);
        if (!key) return null;
        return key.type === TYPE.group ? { group: key.key } : { avatar: key.key };
    };
    send({ type: 'session', session: home, held: claim.held });
    if (claim.held) return null;
    /** @type {bigint | null} */
    let sid = null;
    /** @type {{ chatAt: string, hash: number } | null} */
    let statePushed = null;
    let stateChain = Promise.resolve();
    const pushState = async (/** @type {any[]} */ records) => {
        const changes = records.filter(r => STATE_KINDS.has(r.kind));
        if (!changes.length) return;
        sid ??= await chats.sessionId(session);
        const theirs = changes.filter(r => r.session !== sid);
        if (!theirs.length) return;
        const here = await chats.pointer(session);
        if (here === null) return;
        let touched = false;
        for (const r of theirs) {
            const where = await chats.stateChangeTarget(r);
            if (where !== null && (where.tree === null || where.tree === here.tree)) {
                touched = true;
                break;
            }
        }
        if (!touched) return;
        const chatState = await chats.stateAt({ tree: here.tree, at: here.at, session });
        if (chatState === null || !('state' in chatState)) return;
        const chatAt = `${here.tree}:${here.at ?? ''}`;
        if (statePushed?.chatAt === chatAt && statePushed.hash === chatState.hash) return;
        const tree = await ownerOf(here.tree);
        if (!tree) return;
        statePushed = { chatAt, hash: chatState.hash };
        send({ type: 'state', tree, at: here.at, state: chatState.state });
    };
    /** @type {{ tree: bigint, json: string } | null} */
    let firstMessageStatePushed = null;
    const pushFirstMessageState = async (/** @type {any[]} */ records) => {
        if (/** @type {any} */ (records).greetingEdit) return;
        const here = await chats.pointer(session);
        if (here === null) return;
        const owner = await ownerOf(here.tree);
        if (!owner) return;
        const cards = 'group' in owner ? [here.tree, ...(await store.people.members(here.tree)).map(m => m.id)] : [here.tree];
        if (!records.some(r => cards.includes(r.entity))) return;
        const named = 'group' in owner ? { group_id: owner.group } : { avatar: owner.avatar };
        const firstMessageStateWithCounts = await countedFirstMessageState(request.user.directories, { store, tree: here.tree, actor: { user: request.user.profile.handle, session }, owner: 'group' in owner ? { groupId: owner.group } : { avatar: owner.avatar } });
        const json = JSON.stringify(firstMessageStateWithCounts);
        if (firstMessageStatePushed?.tree === here.tree && firstMessageStatePushed.json === json) return;
        firstMessageStatePushed = { tree: here.tree, json };
        send({ type: 'first-message-state', ...named, ...firstMessageStateWithCounts });
    };
    const pushDrafts = async (/** @type {any[]} */ records) => {
        if (!records.some(r => r.kind === 'draftValue' || r.kind === 'draftEdit')) return;
        for (const frame of await draftFrames(store, records)) send(frame);
    };
    return {
        home,
        chat: () => session,
        follow(next) {
            if (next === session) return;
            session = next;
            sid = null;
            statePushed = null;
            firstMessageStatePushed = null;
        },
        async told(records) {
            stateChain = stateChain.then(() => pushState(/** @type {any[]} */ (records))).catch(error => console.error('[characters/changes/stream] failed to push chat state:', error));
            stateChain = stateChain.then(() => pushFirstMessageState(/** @type {any[]} */ (records))).catch(error => console.error('[characters/changes/stream] failed to push openings:', error));
            stateChain = stateChain.then(() => pushDrafts(/** @type {any[]} */ (records))).catch(error => console.error('[characters/changes/stream] failed to push drafts:', error));
        },
        release: claim.release,
    };
}

router.post('/batch', async function (request, response) {
    try {
        const avatars = Array.isArray(request.body?.avatars) ? request.body.avatars : [];
        const fields = Array.isArray(request.body?.fields) ? request.body.fields : null;

        for (const avatar of avatars) {
            if (typeof avatar !== 'string' || forbiddenRegExp.test(avatar)) {
                return response.sendStatus(400);
            }
        }

        if (fields) {
            const rows = (await characterObjects(request, avatars, { shallow: true, shown: true })).filter(Boolean);
            return response.send(rows.map(row => {
                if (/** @type {any} */ (row).damaged) return row;
                /** @type {Record<string, any>} */
                const filtered = { avatar: /** @type {any} */ (row).avatar };
                for (const field of fields) {
                    if (field in /** @type {any} */ (row)) filtered[field] = /** @type {any} */ (row)[field];
                }
                return filtered;
            }));
        }

        const full = request.body?.full === true;
        if (full && avatars.length > FULL_BATCH_MAX) {
            return response.status(400).send({ error: `at most ${FULL_BATCH_MAX} avatars with full` });
        }
        const data = /** @type {Record<string, any>[]} */ ((await characterObjects(request, avatars, { shallow: full ? false : useShallowCharacters, shown: true })).filter(Boolean));
        return response.send(data);
    } catch (err) {
        console.error(err);
        response.status(500).send({ error: true });
    }
});

/**
 * @param {import('express').Request} request
 * @param {string} avatar
 * @returns {Promise<Record<string, any> | null>}
 */
export async function wholeCharacter(request, avatar) {
    const [data] = await characterObjects(request, [avatar], { shallow: false });
    if (!data) return null;
    return data;
}

router.post('/get', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        if (!request.body) return response.sendStatus(400);
        const data = await wholeCharacter(request, request.body.avatar_url);
        if (!data) return response.sendStatus(404);
        return response.send(data);
    } catch (err) {
        if (await sentDamaged(response, err, '')) return;
        console.error(err);
        response.sendStatus(500);
    }
});

const CHATS_PAGE = 500;

router.post('/chats', requireSessionHeader, validateAvatarUrlMiddleware, async function (request, response) {
    try {
        if (!request.body) return response.sendStatus(400);
        const store = await requestStore(request);
        const [tree] = await store.people.trees([{ avatar: request.body.avatar_url }]);
        if (tree === null || tree === undefined) return response.send([]);
        const rows = [];
        /** @type {string | undefined} */
        let after;
        for (;;) {
            const page = await store.chats.chatList({ tree, after, limit: CHATS_PAGE, withMetadata: request.body.metadata === true });
            rows.push(...page.rows);
            if (!page.more || page.next === undefined) break;
            after = page.next;
        }
        return response.send(rows.map(r => ({
            node_id: r.at,
            label: r.name,
            bookmark: r.bookmark,
            chat_items: r.message_count,
            mes: r.last_mes || '[No messages]',
            last_mes: r.last_activity,
            chat_metadata: request.body.metadata ? r.chat_metadata : undefined,
        })));
    } catch (error) {
        console.error(error);
        return response.send({ error: true });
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
 * @param {import("express").Request} request
 * @returns {string | undefined}
 */
function getPreservedName(request) {
    return typeof request.body.preserved_name === 'string' && request.body.preserved_name.length > 0
        ? (isCharacterFilename(request.body.preserved_name) ? path.basename(request.body.preserved_name) : `${path.parse(request.body.preserved_name).name}.png`)
        : undefined;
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
 * @returns {Promise<{ fileName: string, avatar: string } | { duplicateOf: string } | null>}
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

    const fileName = await importFunction(filePath, { request: fakeRequest, contentHash }, undefined);
    return fileName ? { fileName: characterBasename(fileName), avatar: fileName } : null;
}

router.post('/import', requireSessionHeader, async function (request, response) {
    if (!request.body || !request.file) return response.sendStatus(400);

    const uploadPath = path.join(request.file.destination, request.file.filename);
    const format = request.body.file_type;
    const preservedFileName = getPreservedName(request);
    const sourceUrl = typeof request.body.source_url === 'string' && request.body.source_url ? request.body.source_url : null;
    const importName = sourceUrl ? `${sourceUrl} (${request.file.originalname})` : request.file.originalname;

    try {
        const importFunction = formatImportFunctions[format];

        if (!importFunction) {
            throw new Error(`Unsupported format: ${format}`);
        }

        const contentHash = await hashFileContents(uploadPath);
        const { lib } = await requestStore(request);
        const imported = await lib.importLane(contentHash, async () => {
            if (!preservedFileName) {
                const duplicateOf = await lib.findByHash(HASH.content, contentHash);
                if (duplicateOf) {
                    await fsPromises.unlink(uploadPath).catch(() => {});
                    return { duplicateOf };
                }
            }
            const dropped = /** @type {string[]} */ ([]);
            return { fileName: await importFunction(uploadPath, { request, response, contentHash, dropped }, preservedFileName), dropped };
        });
        if ('duplicateOf' in imported) return response.send({ duplicate: true, duplicate_of: imported.duplicateOf });
        const fileName = imported.fileName;

        if (!fileName) {
            const error = importFailure(importName, 'not a recognized character card format');
            console.warn(error.message);
            return response.status(400).send({ error: error.message });
        }

        /** @type {object[]} */
        let tagDefinitions = [];
        try {
            ({ tagDefinitions } = await (await requestStore(request)).lib.tags.seedCardTags(fileName));
        } catch (err) {
            console.error(`Failed to seed card tags for ${fileName}:`, err);
        }

        const [character] = await characterObjects(request, [fileName], { shallow: false });
        const extraBooks = await importChubRelatedLorebooks(request.user.directories, await settingsContextOf(request.user.directories, { request }), fileName, character);

        response.send({ file_name: characterBasename(fileName), avatar: fileName, character, tagDefinitions, tag_name_styles: await tagNameStyles(request, tagDefinitions), ...(extraBooks.length ? { extra_books: extraBooks } : {}), ...(imported.dropped.length ? { dropped_greetings: imported.dropped.map(greetingExcerpt) } : {}) });
    } catch (err) {
        const error = importFailure(importName, err);
        console.error(error);
        response.status(error.code === NO_CARD_DATA || err instanceof ImageReadError ? 400 : 500).send({ error: error.message });
    }
});

/**
 * @param {import('express').Request} request
 * @param {string} avatarUrl
 * @returns {Promise<{ok: true, newAvatar: string}|{ok: false, status: number, error: string}>}
 */
async function duplicateOneCharacter(request, avatarUrl) {
    const avatar = sanitize(avatarUrl);
    const { lib } = await requestStore(request);
    const source = await lib.entity(TYPE.character, avatar);
    if (!source) {
        console.error('character for dupe not found', avatar);
        return { ok: false, status: 404, error: 'not found' };
    }

    const nameParts = path.basename(avatar, path.extname(avatar)).split('_');
    const lastPart = nameParts[nameParts.length - 1];
    const isStrictInteger = /^\d{1,15}$/.test(lastPart);
    let suffix = isStrictInteger && nameParts.length > 1 ? parseInt(lastPart, 10) + 1 : 1;
    const baseName = isStrictInteger && nameParts.length > 1 ? nameParts.slice(0, -1).join('_') : nameParts.join('_');

    const MAX_DUPLICATE_ATTEMPTS = 10000;
    let newAvatar = `${baseName}_${suffix}${path.extname(avatar)}`;
    for (let attempts = 0; (await lib.ids(TYPE.character, [newAvatar]))[0] !== null; attempts++) {
        if (attempts >= MAX_DUPLICATE_ATTEMPTS) {
            console.error(`Too many duplicate suffixes for ${baseName}, giving up after ${MAX_DUPLICATE_ATTEMPTS} attempts`);
            return { ok: false, status: 500, error: 'Too many duplicates with this name' };
        }
        suffix++;
        newAvatar = `${baseName}_${suffix}${path.extname(avatar)}`;
    }

    const [card] = await lib.cards([avatar]);
    if (!card) return { ok: false, status: 404, error: 'not found' };
    const [tags] = await lib.store.libraryTagIds([source.id]);
    const hashOf = (/** @type {number} */ which) => source.hashes.find(h => h.which === which)?.hash.toString('hex') ?? null;
    try {
        await inAvatarLane(lib, newAvatar, async () => {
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
                await lib.writeCard(request.user.directories, newAvatar, JSON.stringify(card), { avatarIdentityHash: hashOf(HASH.avatarIdentity), animatedHash: hashOf(HASH.animated), fav: source.fav, tags });
                await lib.tags.copyTagState(avatar, newAvatar);
            } catch (err) {
                if (copied) fs.rmSync(to, { force: true });
                throw err;
            }
        });
    } catch (err) {
        console.error(`failed to save duplicate of "${avatar}":`, err);
        return { ok: false, status: 500, error: `Couldn't save the duplicate of "${avatar}".` };
    }
    return { ok: true, newAvatar };
}

/** @param {import('express').Request} request */
const refusedDuplicate = request => async (/** @type {unknown} */ error) => {
    const message = await damageMessage(request.user.directories, error, 'It wasn\'t duplicated.');
    if (message === null) throw error;
    return /** @type {const} */ ({ ok: false, status: 409, error: message });
};

router.post('/duplicate', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        if (Array.isArray(request.body.avatar_urls)) {
            const avatarUrls = request.body.avatar_urls;
            const results = [];
            for (const avatarUrl of avatarUrls) {
                if (typeof avatarUrl !== 'string' || !avatarUrl || forbiddenRegExp.test(avatarUrl)) {
                    results.push({ avatar_url: avatarUrl, ok: false, error: 'invalid avatar_url' });
                    continue;
                }
                const result = await duplicateOneCharacter(request, avatarUrl).catch(refusedDuplicate(request));
                if (result.ok) {
                    results.push({ avatar_url: avatarUrl, ok: true, path: result.newAvatar });
                } else {
                    results.push({ avatar_url: avatarUrl, ok: false, error: result.error });
                }
            }
            return response.send({ results });
        }

        if (!request.body.avatar_url) {
            console.warn('avatar URL not found in request body');
            return response.sendStatus(400);
        }

        const result = await duplicateOneCharacter(request, request.body.avatar_url).catch(refusedDuplicate(request));
        if (!result.ok) {
            return response.status(result.status).send({ error: true, message: result.error });
        }

        response.send({ path: result.newAvatar });
    } catch (error) {
        console.error(error);
        return response.send({ error: true });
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
 * @property {string[]} include
 * @property {Set<string>} exclude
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
 * @returns {string[] | null}
 */
function parseBulkAvatars(value) {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > BULK_MAX_NAMED) return null;
    if (!value.every(avatar => typeof avatar === 'string' && avatar && !forbiddenRegExp.test(avatar))) return null;
    return /** @type {string[]} */ (value);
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
    const include = parseBulkAvatars(r.include);
    const exclude = parseBulkAvatars(r.exclude);
    if (ranges === null || excludeRanges === null || include === null || exclude === null) return 'invalid-selection';
    const all = r.all === true;
    if ((all || ranges.length > 0 || excludeRanges.length > 0) && !query) return 'query-required';
    return { query, all, ranges, excludeRanges, include, exclude: new Set(exclude) };
}

/**
 * @param {import('express').Request} request
 * @param {{ filter: object, sort?: object }} query
 * @param {number} start
 * @returns {AsyncGenerator<{ position: number, avatar: string | null }, void, undefined>}
 */
async function* listRows(request, query, start) {
    const filter = /** @type {Record<string, any>} */ (query.filter ?? {});
    if (filter.group === true) return;
    let page = Math.floor(start / BULK_QUERY_PAGE_SIZE) + 1;
    let position = (page - 1) * BULK_QUERY_PAGE_SIZE;
    /** @type {string | undefined} */
    let cursor;
    for (;;) {
        const reply = await runQuery(request, { filter, sort: query.sort, page, pageSize: BULK_QUERY_PAGE_SIZE, include: ['hashes'], cursor }, { compat: false });
        if (!('hashes' in reply)) throw new Error(`cannot read list: status ${reply.status}`);
        const { hashRows, leadRows = [] } = reply.hashes;
        for (let i = 0; i < leadRows.length; i++) {
            if (position >= start) yield { position, avatar: null };
            position++;
        }
        for (const row of hashRows) {
            if (position >= start) yield { position, avatar: row.isGroup ? null : row.id };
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
 * @param {{ missing?: boolean }} [o]
 * @returns {AsyncGenerator<{ avatar: string, next: string, missing?: true }, void, undefined>}
 */
async function* selectedAvatars(request, selection, from, { missing = false } = {}) {
    const at = typeof from === 'string' ? /^([pi])(\d+)$/.exec(from) : null;
    if (at === null || at[1] === 'p') {
        const start = at === null ? 0 : Number(at[2]);
        const spans = selection.all ? [[0, Infinity]] : selection.ranges;
        const excluded = (/** @type {number} */ p) => selection.excludeRanges.some(([a, b]) => p >= a && p <= b);
        for (const [a, b] of spans) {
            if (b < start || !selection.query) continue;
            for await (const row of listRows(request, selection.query, Math.max(a, start))) {
                if (row.position > b) break;
                if (row.avatar === null || excluded(row.position) || selection.exclude.has(row.avatar)) continue;
                yield { avatar: row.avatar, next: `p${row.position + 1}` };
            }
        }
    }
    const first = at?.[1] === 'i' ? Number(at[2]) : 0;
    const { lib } = await requestStore(request);
    for (let i = first; i < selection.include.length; i += BULK_IDS_PAGE) {
        const slice = selection.include.slice(i, i + BULK_IDS_PAGE);
        const found = await lib.ids(TYPE.character, slice);
        for (const [j, avatar] of slice.entries()) {
            if (selection.exclude.has(avatar)) continue;
            if (found[j] !== null) yield { avatar, next: `i${i + j + 1}` };
            else if (missing) yield { avatar, next: `i${i + j + 1}`, missing: true };
        }
    }
}

router.post('/bulk/prepare', async function (request, response) {
    const body = request.body ?? {};
    const selection = parseBulkSelection(body.selection);
    if (typeof selection === 'string') return response.status(400).send({ error: true, reason: selection });
    try {
        const current = typeof body.current === 'string' ? body.current : undefined;
        let count = 0;
        let containsCurrent = false;
        const sample = [];
        for await (const { avatar } of selectedAvatars(request, selection)) {
            count++;
            if (avatar === current) containsCurrent = true;
            if (sample.length < BULK_SAMPLE_SIZE) sample.push(avatar);
        }
        const { lib } = await requestStore(request);
        const found = selection.include.length > 0 ? await lib.ids(TYPE.character, selection.include) : [];
        const missing = selection.include.filter((_, i) => found[i] === null);
        return response.send({ count, containsCurrent, sample, missing });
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
        const avatars = [];
        let after;
        let more = false;
        for await (const { avatar, next } of selectedAvatars(request, selection, typeof body.after === 'string' ? body.after : undefined)) {
            if (avatars.length === BULK_IDS_PAGE) {
                more = true;
                break;
            }
            avatars.push(avatar);
            after = next;
        }
        return response.send({ avatars, more, ...(more ? { after } : {}) });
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
        const ids = await lib.ids(TYPE.character, chunk);
        const entries = chunk.map((avatar, i) => [ids[i] === null ? null : String(ids[i]), avatar]);
        await lib.store.commit([{ kind: 'metaValue', key: chunkKey(run, chunks++), json: JSON.stringify(entries) }]);
        chunk = [];
    };
    for await (const { avatar } of selectedAvatars(request, selection, undefined, { missing: true })) {
        chunk.push(avatar);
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
 * @returns {Promise<{ avatar: string, gone: boolean }[]>}
 */
async function runListChunk(lib, run, n) {
    const [json] = await lib.store.meta([chunkKey(run, n)]);
    /** @type {[string | null, string][]} */
    const entries = json ? JSON.parse(json) : [];
    const ids = entries.flatMap(([id]) => (id === null ? [] : [BigInt(id)]));
    const keys = ids.length > 0 ? await lib.store.libraryKeys(ids) : [];
    let k = 0;
    return entries.map(([id, avatar]) => {
        const key = id === null ? null : keys[k++];
        return key && key.type === TYPE.character ? { avatar: key.key, gone: false } : { avatar, gone: true };
    });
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
            const avatars = (await runListChunk(lib, list.run, n)).filter(e => !e.gone).map(e => e.avatar);
            const carried = await lib.tags.tagIdsFor(avatars);
            for (const avatar of avatars) {
                const tags = new Set(carried[avatar] ?? []);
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
 * @param {string} action
 * @param {string} avatar
 * @param {Record<string, any>} options
 * @returns {Promise<{ ok: boolean, error?: string, extra?: object }>}
 */
async function applyBulkAction(request, action, avatar, options) {
    const { lib } = await requestStore(request);
    const tagIds = Array.isArray(options.tagIds) ? options.tagIds.filter(id => typeof id === 'string' && id) : [];
    switch (action) {
        case 'delete': {
            const result = await deleteOneCharacter(request, avatar, options.deleteChats === true);
            return result.ok ? { ok: true } : { ok: false, error: result.message ?? `status ${result.status}` };
        }
        case 'fav': {
            const e = await lib.entity(TYPE.character, avatar);
            if (!e) return { ok: false, error: 'not found' };
            await lib.setFav(TYPE.character, avatar, !e.fav);
            return { ok: true, extra: { fav: !e.fav } };
        }
        case 'duplicate': {
            const result = await duplicateOneCharacter(request, avatar);
            return result.ok ? { ok: true, extra: { path: result.newAvatar } } : { ok: false, error: result.error };
        }
        case 'tag-add': {
            for (const tagId of tagIds) {
                const result = await lib.tags.assign(avatar, tagId);
                if (result.result !== 'ok') return { ok: false, error: 'not found' };
            }
            return { ok: true };
        }
        case 'tag-remove': {
            for (const tagId of tagIds) await lib.tags.unassign(avatar, tagId);
            return { ok: true };
        }
        case 'tag-reset': {
            const carried = await lib.tags.tagIdsFor([avatar]);
            for (const tagId of carried[avatar] ?? []) await lib.tags.unassign(avatar, tagId);
            return { ok: true };
        }
    }
    return { ok: false, error: 'unknown action' };
}

router.post('/bulk/run', requireSessionHeader, async function (request, response) {
    const { action, options, watch } = request.body ?? {};
    if (typeof action !== 'string' || !BULK_ACTIONS.has(action)) {
        return response.status(400).send({ error: true, reason: 'invalid-action' });
    }
    const selection = parseBulkSelection(request.body?.selection);
    if (typeof selection === 'string') return response.status(400).send({ error: true, reason: selection });
    const watched = new Set(Array.isArray(watch) ? watch.filter(avatar => typeof avatar === 'string').slice(0, BULK_MAX_NAMED) : []);
    const actionOptions = options && typeof options === 'object' ? options : {};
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
        for (let n = 0; n < list.chunks; n++) {
            for (const { avatar, gone } of await runListChunk(lib, list.run, n)) {
                /** @type {{ ok: boolean, error?: string, extra?: object }} */
                let outcome;
                try {
                    outcome = gone ? { ok: false, error: 'not found' } : await applyBulkAction(request, action, avatar, actionOptions);
                } catch (err) {
                    console.error(`[characters/bulk/run] ${action} failed for ${avatar}:`, err);
                    outcome = { ok: false, error: await damageMessage(request.user.directories, err) ?? (err instanceof Error ? err.message : String(err)) };
                }
                if (outcome.ok) {
                    done++;
                    if (watched.has(avatar)) await send({ type: 'item', avatar, ...(outcome.extra ?? {}) });
                } else {
                    failed++;
                    await send({ type: 'failed', avatar, error: outcome.error ?? 'failed' });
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

router.post('/export', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        if (!request.body.format || !request.body.avatar_url) {
            return response.sendStatus(400);
        }
        const avatar = sanitize(request.body.avatar_url);
        const tags = await (await userStore(request.user.directories)).lib.tags.publicTagNames(avatar);
        const exported = (/** @type {any} */ card) => {
            unsetPrivateFields(card);
            setAtPath(card, 'data.tags', tags);
            if (Object.hasOwn(card, 'tags')) card.tags = tags;
        };

        switch (request.body.format) {
            case 'png': {
                const materialized = await materializeCardPng(request.user.directories, avatar);
                if (!materialized) return response.sendStatus(404);
                const mutatedData = mutateJsonString(materialized.cardJson, exported);
                const mutatedBuffer = write(materialized.buffer, mutatedData);
                response.setHeader('Content-Type', mime.lookup(avatar) || 'image/png');
                response.setHeader('Content-Disposition', `attachment; filename="${encodeURI(avatar)}"`);
                return response.send(mutatedBuffer);
            }
            case 'json': {
                const json = await readCardContent(request.user.directories, avatar);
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
