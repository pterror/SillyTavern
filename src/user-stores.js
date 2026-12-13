import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';

import { LibraryEngine } from './library-engine.js';
import { ChatEngine } from './chat-engine.js';
import { libraryPeople } from './chat-people.js';
import { TokenCache } from './token-cache-engine.js';
import { markUpstreamImportPending } from './upstream-import.js';
import { countCommits } from './store-revision.js';
import { openReading } from '../engine/reads.js';
import { flushTabUse } from './tab-use.js';

export const STORE_DIR = 'store';
export const GREETINGS_BY_ID = 'greetings-by-id';
export const GREETING_LINKS = 'greeting-links';
export const GREETINGS_UNIQUE = 'greetings-unique';
export const WORLDBUILDING_INDEXED = 'worldbuilding-indexed';
export const WORLDBUILDING_KEYS_AND_NAMES_INDEXED = 'worldbuilding-keys-and-names-indexed';
export const WORLDBUILDING_ENTRIES_COUNTED = 'worldbuilding-entries-counted';
export const WORLDBUILDING_ENTRIES_SORTED = 'worldbuilding-entries-sorted';
export const WORLDBUILDING_VERSIONS_AND_DELETE_SETS = 'worldbuilding-versions-and-delete-sets';
export const CARD_BOOK_COPIES_DELETED = 'card-lorebook-copies-deleted';
export const MESSAGE_ORDER = 'message-order';
export const GREETING_LINKS_EXACT = 'greeting-links-exact';
export const STORED_NAMES_SETTINGS = 'stored-names-settings';
export const STORED_NAMES_WORLDBUILDING = 'stored-names-worldbuilding';
export const STORED_NAMES_ACTIVATIONS = 'stored-names-activations';
export const STORED_NAMES_NAME_STYLES = 'stored-names-name-styles';
export const STORED_NAMES_IMAGES = 'stored-names-images';
export const STORED_NAMES_BACKGROUND_LOCKS = 'stored-names-background-locks';
// A store the stored-names conversion has run on has every marker; one it hasn't finished is converted again.
export const STORED_NAMES_MARKERS = Object.freeze([STORED_NAMES_SETTINGS, STORED_NAMES_WORLDBUILDING, STORED_NAMES_ACTIVATIONS, STORED_NAMES_NAME_STYLES, STORED_NAMES_IMAGES, STORED_NAMES_BACKGROUND_LOCKS]);
// A store the lorebook conversion has run on has every marker; one marked only by an earlier run is converted again.
export const WORLDBUILDING_MARKERS = Object.freeze([WORLDBUILDING_INDEXED, WORLDBUILDING_KEYS_AND_NAMES_INDEXED, WORLDBUILDING_ENTRIES_COUNTED, WORLDBUILDING_ENTRIES_SORTED, WORLDBUILDING_VERSIONS_AND_DELETE_SETS]);

const CONVERSIONS = Object.freeze([
    { markers: [GREETINGS_BY_ID, GREETING_LINKS], script: 'convert-greeting-choices.mjs', why: 'has chats whose greetings aren\'t kept by greeting id yet' },
    { markers: [GREETINGS_UNIQUE], script: 'convert-greeting-duplicates.mjs', why: 'has cards with the same greeting twice' },
    { markers: WORLDBUILDING_MARKERS, script: 'convert-lorebooks-to-worldbuilding.mjs', why: 'has lorebooks whose entries aren\'t yet ordered, linked, counted and sorted for worldbuilding, or were counted before every entry was' },
    { markers: [CARD_BOOK_COPIES_DELETED], script: 'convert-card-lorebook-copies.mjs', why: 'has lorebooks made from a character\'s own lorebook (by "Import Card Lore")' },
    { markers: [MESSAGE_ORDER], script: 'convert-message-order.mjs', why: 'has chats whose alternatives aren\'t yet kept in an order of their own' },
    { markers: [GREETING_LINKS_EXACT], script: 'convert-greeting-links-exact.mjs', why: 'has chats whose openings may hold a card greeting whose text differs from theirs in whitespace' },
    { markers: STORED_NAMES_MARKERS, script: 'convert-stored-names.mjs', why: 'has data stored under names this version renamed' },
]);

/**
 * @param {string} dir a new store
 */
function markConverted(dir) {
    for (const { markers } of CONVERSIONS) for (const marker of markers) fs.writeFileSync(path.join(dir, marker), '');
}
const OLD_LIBRARY = 'character-metadata.sqlite';
const OLD_CHATS = 'message-tree.sqlite';
export const NAMED_THUMBNAILS = Object.freeze(['bg', 'avatar', 'persona'].map(d => path.join('thumbnails', d)));

export class OldFormatError extends Error {}

/**
 * @typedef {object} UserStore
 * @property {LibraryEngine} lib
 * @property {ChatEngine} chats
 * @property {ReturnType<typeof libraryPeople>} people
 * @property {TokenCache} tokens
 * @property {string} handle
 * @property {EventEmitter} events
 */

/** @type {Map<string, Promise<UserStore>>} */
const open = new Map();
/** @type {Map<string, any>} */
const openedHere = new Map();
const createdHere = new Set();
/** Roots whose account was closed (`closeUserStore`): their store is not opened again until `admitUserStore`. */
const closed = new Set();

export class UserStoreClosedError extends Error {}

/** @type {((opened: { lib: any, events: EventEmitter, root: string, handle: string }) => void)[]} */
const openedListeners = [];

/**
 * @param {(opened: { lib: any, events: EventEmitter, root: string, handle: string }) => void} listener
 */
export function onUserStoreOpened(listener) {
    openedListeners.push(listener);
}
/** @type {() => any} */
let engineOf = () => {
    throw new Error('user-stores: no engine set');
};

/**
 * @param {() => any} getBinding
 */
export function setStoreEngine(getBinding) {
    engineOf = getBinding;
}

/**
 * @param {{ root: string }} directories
 * @returns {Promise<string | null>}
 */
export async function oldFormatLine(directories) {
    return oldFormatLineHere(directories);
}

/**
 * @param {{ root: string }} directories
 * @returns {string | null}
 */
function oldFormatLineHere(directories) {
    const store = path.join(directories.root, STORE_DIR);
    if (fs.existsSync(store)) {
        if (fs.readdirSync(store).length === 0) return null;
        const due = CONVERSIONS.find(c => !c.markers.every(marker => fs.existsSync(path.join(store, marker))));
        if (!due) return null;
        return `${directories.root} ${due.why}: run node scripts/${due.script} --data-root <the folder holding it> once, with the server stopped`;
    }
    const old = [OLD_LIBRARY, OLD_CHATS].filter(f => fs.existsSync(path.join(directories.root, f)));
    if (!old.length) return null;
    return `${directories.root} holds data in the format before the engine (${old.join(', ')}) and no ${STORE_DIR}/: this version can't open it`;
}

/**
 * @param {string} root
 */
function dropNamedThumbnails(root) {
    for (const d of NAMED_THUMBNAILS) fs.rmSync(path.join(root, d), { recursive: true, force: true });
}

/**
 * @param {{ root: string }[]} directoriesList
 */
export async function assertConverted(directoriesList) {
    for (const d of directoriesList) {
        const line = await oldFormatLine(d);
        if (line) throw new OldFormatError(line);
    }
}

/**
 * @param {{ root: string }} directories
 * @param {string} [handle]
 * @returns {Promise<UserStore>}
 */
export function userStore(directories, handle = path.basename(directories.root)) {
    const key = path.resolve(directories.root);
    if (closed.has(key)) return Promise.reject(new UserStoreClosedError(`the account at ${key} is closed`));
    let found = open.get(key);
    if (!found) {
        found = openStore(key, handle);
        open.set(key, found);
        found.catch(() => {
            if (open.get(key) === found) open.delete(key);
        });
    }
    return found;
}

/**
 * @param {string} root
 * @param {string} handle
 * @returns {Promise<UserStore>}
 */
async function openStore(root, handle) {
    const dir = path.join(root, STORE_DIR);
    if (!fs.existsSync(dir)) dropNamedThumbnails(root);
    const line = await oldFormatLine({ root });
    if (line) throw new OldFormatError(line);
    const made = createdHere.delete(root) || !fs.existsSync(dir);
    const lib = await LibraryEngine.open(engineOf(), dir);
    try {
        if (made) {
            markConverted(dir);
            await lib.keepPairs();
            await lib.tags.markSeedPending();
            await markUpstreamImportPending(lib);
        }
        const events = new EventEmitter();
        events.setMaxListeners(0);
        countCommits(lib.store);
        const commit = lib.store.commit.bind(lib.store);
        lib.store.commit = async (/** @type {object[]} */ records) => {
            const done = await commit(records);
            events.emit('commit', records);
            return done;
        };
        lib.books.jobs.onStepDone = (/** @type {bigint} */ book, /** @type {string} */ touched) => events.emit('worldbuildingJobStep', book, touched);
        for (const listener of openedListeners) listener({ lib, events, root, handle });
        lib.books.jobs.resume().catch(error => console.error('Resuming worldbuilding jobs failed.', error));
        const people = libraryPeople(lib);
        const chats = await ChatEngine.open(lib.store, people, await lib.nextIds());
        return { lib, chats, people, tokens: new TokenCache(lib.store), handle, events };
    } catch (err) {
        await lib.close();
        throw err;
    }
}

/**
 * @param {{ root: string }[]} directoriesList
 * @param {(store: UserStore, directories: { root: string }) => Promise<void>} [also]
 */
export async function resumeStoreWork(directoriesList, also) {
    for (const d of directoriesList) {
        try {
            const store = await userStore(d);
            const { lib } = store;
            lib.tags.startPass();
            await lib.tags.importSettingsTags(d);
            if (also) await also(store, d);
        } catch (err) {
            console.error(`[user-stores] Resuming the store work of ${d.root} failed:`, err);
        }
    }
}

/**
 * @param {{ root: string }} directories
 * @returns {any}
 */
export function engineStoreHere(directories) {
    const key = path.resolve(directories.root);
    const found = openedHere.get(key);
    if (found) return found;
    if (closed.has(key)) throw new UserStoreClosedError(`the account at ${key} is closed`);
    const dir = path.join(key, STORE_DIR);
    if (!open.has(key)) {
        if (!fs.existsSync(dir)) dropNamedThumbnails(key);
        const line = oldFormatLineHere({ root: key });
        if (line) throw new OldFormatError(line);
        if (!fs.existsSync(dir)) createdHere.add(key);
    }
    const store = engineOf().Store.openSync(dir);
    if (createdHere.has(key)) {
        markConverted(dir);
    }
    openedHere.set(key, store);
    return store;
}

/**
 * Closes one account's store for good: its `events` say 'close' first, so what serves the account from it ends, and
 * from then on it is not opened, until `admitUserStore` is called for the same root.
 * @param {{ root: string }} directories
 */
export async function closeUserStore(directories) {
    const key = path.resolve(directories.root);
    closed.add(key);
    const found = open.get(key);
    open.delete(key);
    const here = openedHere.get(key);
    openedHere.delete(key);
    createdHere.delete(key);
    if (found) {
        /** @type {UserStore | null} */
        let store = null;
        try {
            store = await found;
        } catch {
            // A store that failed to open has nothing to close.
        }
        if (store) {
            store.events.emit('close');
            await store.tokens.idle?.();
            await flushTabUse(store.lib).catch(err => console.error('Recording the tab used last failed:', err));
            await store.lib.close();
        }
    }
    if (here) await here.close();
}

/**
 * Lets the store at a root closed by `closeUserStore` be opened again, for an account made there anew.
 * @param {{ root: string }} directories
 */
export function admitUserStore(directories) {
    closed.delete(path.resolve(directories.root));
}

export async function closeUserStores() {
    const here = [...openedHere.values()];
    openedHere.clear();
    createdHere.clear();
    const all = [...open.values()];
    open.clear();
    for (const p of all) {
        try {
            const s = await p;
            await s.tokens.idle?.();
            await flushTabUse(s.lib).catch(err => console.error('Recording the tab used last failed:', err));
            await s.lib.close();
        } catch {
            // A store that failed to open has nothing to close.
        }
    }
    for (const store of here) await store.close();
}

/**
 * @param {{ user: { directories: { root: string }, profile: { handle: string } } }} request
 */
export function requestStore(request) {
    return userStore(request.user.directories, request.user.profile.handle);
}

/** @type {WeakMap<object, () => void>} */
const requestReadings = new WeakMap();

/**
 * Makes each request's reads one reading (`engine/reads.js`), which ends when its response closes.
 * @param {import('express').Request} request
 * @param {import('express').Response} response
 * @param {import('express').NextFunction} next
 */
export function readingPerRequest(request, response, next) {
    const r = openReading();
    requestReadings.set(request, r.end);
    response.once('close', r.end);
    r.run(next);
}

/**
 * Ends a request's reading before its response closes, for a request that stays open after its own reads, as a stream
 * of pushes does: reads it makes later each see the state when they run.
 * @param {import('express').Request} request
 */
export function endRequestReading(request) {
    requestReadings.get(request)?.();
}

/**
 * @param {string} what
 * @param {(request: any, response: any) => Promise<unknown>} handler
 */
export function storeRoute(what, handler) {
    return async (/** @type {any} */ request, /** @type {any} */ response) => {
        try {
            await handler(request, response);
        } catch (error) {
            console.error(`Error ${what}:`, error);
            if (!response.headersSent) response.status(500).send({ error: true });
        }
    };
}
