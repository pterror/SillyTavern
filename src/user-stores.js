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
import { actionsOf, rememberActions } from './action-memory.js';
import { flushTabUse } from './tab-use.js';
import { sentDamaged } from './damaged.js';
import { logDamagedFiles } from './damaged-log-files.js';

export const STORE_DIR = 'store';
export const NAMED_THUMBNAILS = Object.freeze(['bg', 'avatar', 'persona'].map(d => path.join('thumbnails', d)));

/**
 * @typedef {object} UserStore
 * @property {LibraryEngine} lib
 * @property {ChatEngine} chats
 * @property {ReturnType<typeof libraryPeople>} people
 * @property {TokenCache} tokens
 * @property {string} handle
 * @property {EventEmitter} events
 * @property {() => void} stopDamageLog
 */

/** @type {Map<string, Promise<UserStore>>} */
const open = new Map();
/** @type {Map<string, any>} */
const openedHere = new Map();
const createdHere = new Set();
/** Roots closed by `closeUserStore`; `userStore` refuses them until `admitUserStore`. */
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
 * @param {string} root
 */
function dropNamedThumbnails(root) {
    for (const d of NAMED_THUMBNAILS) fs.rmSync(path.join(root, d), { recursive: true, force: true });
}

/**
 * @param {{ root: string }} directories
 * @param {string} [handle] passed to `onUserStoreOpened` listeners; defaults to the root's basename, which
 * `getUserDirectories` derives from the handle
 * @returns {Promise<UserStore>}
 */
export function userStore(directories, handle = path.basename(directories.root)) {
    const key = path.resolve(directories.root);
    if (closed.has(key)) return Promise.reject(new UserStoreClosedError(`account closed: ${key}`));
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
    const made = createdHere.delete(root) || !fs.existsSync(dir);
    const lib = await LibraryEngine.open(engineOf(), dir);
    try {
        if (made) {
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
        await rememberActions(lib.store);
        lib.books.jobs.onStepDone = (/** @type {bigint} */ book, /** @type {string} */ touched) => events.emit('worldbuildingJobStep', book, touched);
        for (const listener of openedListeners) listener({ lib, events, root, handle });
        lib.books.jobs.resume().catch(error => console.error('[user-stores] cannot resume worldbuilding jobs:', error));
        const people = libraryPeople(lib);
        const chats = await ChatEngine.open(lib.store, people, await lib.nextIds());
        return { lib, chats, people, tokens: new TokenCache(lib.store), handle, events, stopDamageLog: logDamagedFiles(lib.store, handle) };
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
            console.error(`[user-stores] cannot resume store work for ${d.root}:`, err);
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
    if (closed.has(key)) throw new UserStoreClosedError(`account closed: ${key}`);
    const dir = path.join(key, STORE_DIR);
    if (!open.has(key)) {
        if (!fs.existsSync(dir)) {
            dropNamedThumbnails(key);
            createdHere.add(key);
        }
    }
    const store = engineOf().Store.openSync(dir);
    openedHere.set(key, store);
    return store;
}

/**
 * Closes an account's store: emits 'close' on its `events` first so subscribers stop serving it, then refuses to
 * reopen the root until `admitUserStore`.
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
            store.stopDamageLog();
            await store.tokens.idle?.();
            await flushTabUse(store.lib).catch(err => console.error('[user-stores] cannot flush tab use:', err));
            await actionsOf(store.lib.store).flush().catch(err => console.error('[user-stores] cannot store the last answers:', err));
            await store.lib.close();
        }
    }
    if (here) await here.close();
}

/**
 * Allows reopening a root closed by `closeUserStore`, for an account recreated there.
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
            s.stopDamageLog();
            await s.tokens.idle?.();
            await flushTabUse(s.lib).catch(err => console.error('[user-stores] cannot flush tab use:', err));
            await actionsOf(s.lib.store).flush().catch(err => console.error('[user-stores] cannot store the last answers:', err));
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
 * Middleware: runs each request's reads in one reading (`engine/reads.js`), ended when the response closes.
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
 * Ends a request's reading early, for long-lived requests such as push streams, so later reads see current state.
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
            if (await sentDamaged(response, error, 'Nothing was changed.')) return;
            console.error(`Error ${what}:`, error);
            if (!response.headersSent) response.status(500).send({ error: true });
        }
    };
}
