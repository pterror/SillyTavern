import fs from 'node:fs';
import path from 'node:path';

import { storedImageUrl } from '@st/name-styles/name-style';
import { TYPE } from '../library-codes.js';
import { WORLD_PICTURE_FIELD, nameSuggestionVisible } from '../world-info-engine.js';
import { bookKey } from '../world-info-keys.js';
import { CHOICE, chooseRecord } from '../settings-model/book-choices.js';
import { selectedOf } from '../settings-model/user-store.js';
import { WORLD_INFO_LAST_OPENED } from './settings.js';
import { entryEdited } from './entry-edited.js';
import { worldFromFile } from './world-files.js';
import { fontRecords, fontsOfBook, putFontsOfFile, storeImage, worldFontsForFile } from '../name-styles-store.js';

export const NAME_ERROR = 'A world\'s name can\'t have / \\ ? < > : * | " or control characters in it, or be a name Windows keeps for itself (like CON).';
export const LENGTH_ERROR = 'A world\'s name can be at most 250 bytes long.';
const MAX_NAME_BYTES = 250;
// Book field; world files and card books carry it as `description`.
const DESCRIPTION_FIELD = 'description';

/**
 * @param {string} name
 * @returns {string | null}
 */
export function worldNameError(name) {
    if (Buffer.byteLength(name) > MAX_NAME_BYTES) return LENGTH_ERROR;
    return bookKey(name) === name ? null : NAME_ERROR;
}

/**
 * @typedef {import('../settings-documents.js').BookChooser} BookChooser
 * @typedef {<T extends { choosers: BookChooser[] }>(user: import('@st/server-ui').User, change: () => Promise<T>) => Promise<T>} BooksChanged
 */

/**
 * @typedef {object} WorldPortsWiring
 * @property {(user: import('@st/server-ui').User) => Promise<import('../library-engine.js').LibraryEngine>} libOf
 * @property {(user: import('@st/server-ui').User, name: string) => Promise<unknown>} userSetting resolved at user level
 * @property {(user: import('@st/server-ui').User, name: string, value: unknown) => Promise<void>} stateUserSetting
 * @property {BooksChanged} booksChanged
 * @property {(user: import('@st/server-ui').User, texts: string[]) => Promise<{ counts: number[], key: string } | null>} countTokens
 */

/**
 * @param {import('../entity-values.js').StoredEntity | null | undefined} book
 * @returns {string | null}
 */
function pictureOf(book) {
    if (book?.damaged) return null;
    const id = book?.values.find(v => v.field === WORLD_PICTURE_FIELD)?.text;
    return id ? storedImageUrl(id) : null;
}

/**
 * @param {import('../entity-values.js').StoredEntity | null | undefined} book
 * @returns {string}
 */
function descriptionOf(book) {
    return book?.values.find(v => v.field === DESCRIPTION_FIELD)?.text ?? '';
}

/**
 * Strips entry pictures from a world file on import/export: image ids are only valid in one user's image store.
 * @param {Record<string, unknown>} world
 * @returns {Record<string, unknown>}
 */
function withoutPictures(world) {
    const entries = world.entries;
    if (typeof entries !== 'object' || entries === null) return world;
    const out = Array.isArray(entries) ? [] : {};
    for (const [key, entry] of Object.entries(entries)) {
        const extensions = /** @type {any} */ (entry)?.extensions;
        if (typeof extensions === 'object' && extensions !== null && !Array.isArray(extensions) && 'picture' in extensions) {
            const rest = { ...extensions };
            delete rest.picture;
            /** @type {any} */ (out)[key] = { ...entry, extensions: rest };
        } else {
            /** @type {any} */ (out)[key] = entry;
        }
    }
    return { ...world, entries: out };
}

/**
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {bigint | null} owner
 * @returns {Promise<string[]>} ids
 */
const globalWorlds = async (lib, owner) => (owner === null ? [] : selectedOf(lib, owner));

/**
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {bigint} book
 * @returns {Promise<number>}
 */
async function entryCount(lib, book) {
    return (await lib.store.worldQuery('bookStats', { book, entries: [] })).entries;
}

/**
 * @param {import('../world-info-engine.js').NameSuggestionStatus} nameSuggestion
 * @returns {import('@st/worldbuilding/protocol').NameSuggestion | null}
 */
function nameSuggestionOf(nameSuggestion) {
    const running = nameSuggestion.state === 'marking' || nameSuggestion.state === 'undoing' ? nameSuggestion.state : null;
    if (running === null && !nameSuggestionVisible(nameSuggestion)) return null;
    return { entries: nameSuggestion.suggestedEntries, example: nameSuggestion.example, running, marked: nameSuggestion.marks };
}

/**
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {string} handle
 * @returns {Promise<bigint | null>}
 */
async function ownerOf(lib, handle) {
    const [id] = await lib.ids(TYPE.user, [handle]);
    return id;
}

/**
 * A name for a copy, so that lists tell it from the original.
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {string} original
 * @returns {Promise<string>}
 */
async function nameOfCopy(lib, original) {
    const stem = original.replace(/\s*\(\d+\)$/, '');
    for (let n = 1; ; n++) {
        const name = `${stem} (${n})`;
        if (await lib.books.find(name) === null) return name;
    }
}

/**
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {bigint} book
 * @param {{ id: string, name: string }[]} fonts
 */
async function withFonts(lib, book, fonts) {
    if (fonts.length > 0) await lib.books.inWorld(book, () => lib.store.commit(fontRecords(book, fonts)));
}

/**
 * @param {WorldPortsWiring} wiring
 * @returns {Pick<import('@st/worldbuilding/server').Ports, 'readWorlds' | 'readWorld' | 'worldName' | 'characterBook' | 'worldNamed' | 'entryOfUid' | 'setWorldDescription' | 'setPicture' | 'openWorld' | 'createWorld' | 'renameWorld' | 'duplicateWorld' | 'deleteWorld' | 'restoreWorld' | 'importWorld' | 'exportWorld' | 'setGlobal' | 'markTitleKeysAsNames' | 'declineNameSuggestion' | 'undoMarkTitleKeysAsNames'>}
 */
export function worldbuildingWorldPorts({ libOf, booksChanged, countTokens, userSetting, stateUserSetting }) {
    const actorOf = (/** @type {import('@st/worldbuilding/server').Who} */ who) => ({ user: who.user.handle, session: who.session });

    /**
     * @param {import('@st/worldbuilding/server').Who} who
     * @param {string} name
     * @param {Record<string, unknown>} data
     * @returns {Promise<import('@st/worldbuilding/server').NewWorld>}
     */
    const writeNew = async (who, name, data) => {
        const rejection = worldNameError(name);
        if (rejection) return { rejected: rejection };
        return { book: String((await (await libOf(who.user)).books.create(name, data, actorOf(who))).book) };
    };

    /**
     * @param {import('@st/server-ui').User} user
     * @param {bigint} book
     */
    const isGlobalWorld = async (user, book) => {
        const lib = await libOf(user);
        return (await globalWorlds(lib, await ownerOf(lib, user.handle))).includes(String(book));
    };

    return {
        async readWorlds(user) {
            const lib = await libOf(user);
            const used = new Set(await globalWorlds(lib, await ownerOf(lib, user.handle)));
            const worlds = await lib.books.all();
            const entities = await lib.entities(worlds.map(({ id }) => id));
            return Promise.all(worlds.map(async ({ id, name }, at) => ({ id: String(id), name, entries: await entryCount(lib, id), isGlobal: used.has(String(id)), picture: pictureOf(entities[at]) })));
        },
        async readWorld(user, book) {
            const lib = await libOf(user);
            const id = BigInt(book);
            const name = await lib.books.nameOf(id);
            if (name === null) return null;
            const [entity] = await lib.entities([id]);
            const description = descriptionOf(entity);
            const counted = description === '' ? null : await countTokens(user, [description]);
            return {
                id: book, name, entries: await entryCount(lib, id), isGlobal: await isGlobalWorld(user, id),
                nameSuggestion: nameSuggestionOf(await lib.books.nameSuggestion(id)),
                picture: pictureOf(entity), description,
                descriptionTokens: description === '' ? 0 : counted?.counts[0] ?? null, descriptionTokensKey: counted?.key ?? null,
            };
        },
        async characterBook(user, character) {
            const lib = await libOf(user);
            const [linked] = await lib.cardWorlds([BigInt(character)]);
            const book = linked?.book ?? null;
            return book !== null && await lib.books.nameOf(book) !== null ? String(book) : null;
        },
        async worldName(user, book) {
            return (await libOf(user)).books.nameOf(BigInt(book));
        },
        async worldNamed(user, name) {
            const found = await (await libOf(user)).books.find(name);
            return found && String(found.id);
        },
        async entryOfUid(user, book, uid) {
            const lib = await libOf(user);
            const [id] = await lib.ids(TYPE.place, [`${book}:${uid}`]);
            return id === null || !(await lib.books.entryIn(BigInt(book), id)) ? null : String(id);
        },
        async setWorldDescription({ user }, book, description) {
            const lib = await libOf(user);
            const id = BigInt(book);
            const done = await lib.books.inWorld(id, () => lib.store.commit([description === ''
                ? { kind: 'valueDelete', entity: id, field: DESCRIPTION_FIELD }
                : { kind: 'textValue', entity: id, field: DESCRIPTION_FIELD, text: description }]));
            return done === 'missing' ? 'missing' : 'ok';
        },
        async setPicture(who, book, entry, file, scope) {
            const lib = await libOf(who.user);
            const id = BigInt(book);
            /** @type {string | null} */
            let picture = null;
            if (file !== null) {
                const stored = await storeImage(who.user.directories.root, file);
                if ('rejected' in stored) return stored;
                picture = stored.id;
            }
            if (entry === null) {
                const done = await lib.books.inWorld(id, () => lib.store.commit([picture === null
                    ? { kind: 'valueDelete', entity: id, field: WORLD_PICTURE_FIELD }
                    : { kind: 'textValue', entity: id, field: WORLD_PICTURE_FIELD, text: picture }]));
                return done === 'missing' ? 'missing' : 'ok';
            }
            return entryEdited(book, entry, await lib.books.editEntryById(id, BigInt(entry), current => {
                const extensions = { ...(typeof current.extensions === 'object' && current.extensions !== null ? /** @type {Record<string, unknown>} */ (current.extensions) : {}) };
                if (picture === null) delete extensions.picture;
                else extensions.picture = picture;
                return { ...current, extensions };
            }, actorOf(who), null, scope));
        },
        async openWorld({ user }, book) {
            const lib = await libOf(user);
            const last = await userSetting(user, WORLD_INFO_LAST_OPENED.name);
            const there = async (/** @type {unknown} */ id) => (typeof id === 'string' && /^\d+$/.test(id) && await lib.books.nameOf(BigInt(id)) !== null ? id : null);
            const opened = book !== null ? await there(book) : await there(last) ?? (await lib.books.all())[0]?.id.toString() ?? null;
            if (opened !== null && last !== opened) await stateUserSetting(user, WORLD_INFO_LAST_OPENED.name, opened);
            return opened;
        },
        createWorld: (who, name) => writeNew(who, name, { entries: {} }),
        async renameWorld(who, book, name) {
            const rejection = worldNameError(name);
            if (rejection) return { rejected: rejection };
            const lib = await libOf(who.user);
            const id = BigInt(book);
            const { renamed } = await booksChanged(who.user, async () => {
                const done = await lib.books.rename(id, name);
                return { renamed: done, choosers: done === 'ok' ? await lib.books.choosers(id) : [] };
            });
            return renamed;
        },
        async duplicateWorld(who, book) {
            const lib = await libOf(who.user);
            const name = await lib.books.nameOf(BigInt(book));
            const data = await lib.books.read(BigInt(book));
            if (name === null || data === null) return 'missing';
            const made = await writeNew(who, await nameOfCopy(lib, name), data);
            if ('book' in made) {
                const [original] = await lib.entities([BigInt(book)]);
                const copy = BigInt(made.book);
                await withFonts(lib, copy, fontsOfBook(original));
                const picture = original?.values.find(v => v.field === WORLD_PICTURE_FIELD)?.text;
                if (picture) await lib.books.inWorld(copy, () => lib.store.commit([{ kind: 'textValue', entity: copy, field: WORLD_PICTURE_FIELD, text: picture }]));
            }
            return made;
        },
        async deleteWorld(who, book) {
            const lib = await libOf(who.user);
            const { deleted } = await booksChanged(who.user, async () => {
                const gone = await lib.books.delete(BigInt(book), actorOf(who));
                return gone === 'missing' ? { deleted: false, choosers: [] } : { deleted: true, choosers: gone.choosers };
            });
            return deleted ? 'ok' : 'missing';
        },
        async restoreWorld(who, book) {
            const lib = await libOf(who.user);
            const { restored } = await booksChanged(who.user, async () => {
                const back = await lib.books.undelete(BigInt(book));
                return back === 'missing' ? { restored: false, choosers: [] } : { restored: true, choosers: back.choosers };
            });
            return restored ? 'ok' : 'missing';
        },
        async importWorld(who, file) {
            const imported = worldFromFile(await fs.promises.readFile(file.path));
            if ('rejected' in imported) return imported;
            const name = path.parse(file.name).name.trim();
            if (name === '') return { rejected: 'The file needs a name to use as the world name.' };
            const { fonts, ...world } = withoutPictures(imported.world);
            const kept = await putFontsOfFile(who.user.directories.root, fonts);
            const made = await writeNew(who, name, world);
            if ('book' in made) await withFonts(await libOf(who.user), BigInt(made.book), kept);
            return made;
        },
        async exportWorld(user, book) {
            const lib = await libOf(user);
            const id = BigInt(book);
            const name = await lib.books.nameOf(id);
            const worldFile = await lib.books.read(id);
            if (name === null || worldFile === null) return null;
            const data = withoutPictures(worldFile);
            const fonts = await worldFontsForFile(lib, user.directories.root, id);
            // Files of lorebooks that share a name land in one folder: all but the first made have their id in the name.
            const first = await lib.books.find(name);
            return { fileName: first?.id === id ? `${name}.json` : `${name} (${id}).json`, json: JSON.stringify(fonts.length > 0 ? { ...data, fonts } : data) };
        },
        async markTitleKeysAsNames({ user }, book) {
            return (await libOf(user)).books.markTitleKeysAsNames(BigInt(book));
        },
        async declineNameSuggestion({ user }, book) {
            return (await libOf(user)).books.declineNameSuggestion(BigInt(book));
        },
        async undoMarkTitleKeysAsNames({ user }, book) {
            return (await libOf(user)).books.undoMarkTitleKeysAsNames(BigInt(book));
        },
        async setGlobal({ user }, changes) {
            const lib = await libOf(user);
            /** @type {Map<string, boolean>} */
            const asked = new Map();
            for (const { book, isGlobal } of changes) {
                if (await lib.books.nameOf(BigInt(book)) === null) return 'missing';
                asked.set(String(BigInt(book)), isGlobal);
            }
            const owner = await ownerOf(lib, user.handle);
            if (owner === null) throw new Error(`no settings owner for user ${user.handle}`);
            await booksChanged(user, async () => {
                const before = await globalWorlds(lib, owner);
                const kept = before.filter(book => asked.get(book) !== false);
                const added = [...asked].filter(([book, isGlobal]) => isGlobal && !before.includes(book)).map(([book]) => book);
                if (kept.length === before.length && added.length === 0) return { choosers: [] };
                await lib.store.commit([chooseRecord(owner, CHOICE.selected, [...kept, ...added])]);
                return { choosers: [{ owner, slot: CHOICE.selected, type: TYPE.user, key: user.handle }] };
            });
            return 'ok';
        },
    };
}
