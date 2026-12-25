/**
 * The recycle bin: characters, histories, lines, lorebooks and entries the user deleted, until they are restored or the
 * bin is emptied. An item is one deletion, named by the thing that was deleted; what went along is in it.
 */
import fs from 'node:fs';
import path from 'node:path';

import { TOP } from './chat-codec.js';
import { avatarFile, inAvatarLane } from './character-avatars.js';
import { deletedPicture, deletedPictures, isDeletedPicture, picturesRecord } from './deleted-pictures.js';
import { ENTRY_TITLE_FIELD, FIELD, TYPE } from './library-codes.js';
import { presentIds } from './present.js';
import { CROP_FIELDS } from './thumbnail-urls.js';
import { filesLeftBy, removeUnusedFiles } from './unused-files.js';
import { uuidv7 } from './util.js';

/** @typedef {import('./user-stores.js').UserStore} UserStore */
/** @typedef {import('./library-engine.js').LibraryEngine} LibraryEngine */
/** @typedef {import('./world-info-engine.js').Actor} Actor */
/** @typedef {import('@st/bin/protocol').Kind} Kind */
/** @typedef {{ entity: bigint } | { message: bigint }} Thing `message`: the first of a line */

const ENTRY_CONTENT_FIELD = 104;
const START_LENGTH = 200;
const PAGE = 500;
const LANE = -2;

/** @type {Readonly<Record<number, Kind>>} */
const KINDS = Object.freeze({ [TYPE.character]: 'character', [TYPE.history]: 'history', [TYPE.book]: 'lorebook', [TYPE.entry]: 'entry' });

const startOf = (/** @type {string} */ text) => (text.length > START_LENGTH ? `${text.slice(0, START_LENGTH).trimEnd()}…` : text);

/**
 * @template T
 * @param {UserStore} store
 * @param {() => Promise<T>} write
 */
const inLane = ({ lib }, write) => lib.serialized(LANE, 'bin', write);

/**
 * @param {LibraryEngine} lib
 * @param {bigint[]} ids
 * @returns {Promise<(bigint | null)[]>} null for those that aren't characters outside the bin
 */
async function deletable(lib, ids) {
    const found = await lib.entities(ids, { fields: [], lists: [] });
    return Promise.all(ids.map(async (id, i) => {
        const e = found[i];
        if (!e) return null;
        const there = e.damaged ? await lib.store.chatQuery('binContents', { entity: id, limit: 1 }) === null : !e.binned && e.type === TYPE.character;
        return there ? id : null;
    }));
}

/**
 * @param {LibraryEngine} lib
 * @param {(bigint | null)[]} ids
 * @returns {Promise<({ type: number, key: string } | null)[]>} null for one that doesn't exist or whose key can't be read
 */
async function readableKeys(lib, ids) {
    const present = ids.filter(id => id !== null);
    const found = present.length > 0 ? await lib.store.libraryKeys(present) : [];
    const keys = new Map(present.map((id, i) => [id, found[i]]));
    return ids.map((id) => {
        const k = id === null ? null : keys.get(id);
        return k && !k.damaged ? k : null;
    });
}

/**
 * Adds the images of deleted characters to `pictures`.
 * @param {LibraryEngine} lib
 * @param {{ characters: string }} directories
 * @param {bigint[]} characters
 * @param {{ pictures: Record<string, import('./deleted-pictures.js').DeletedPicture>, keep: boolean }} o
 * @returns {Promise<bigint[]>} those whose file name can't be read
 */
async function addPictures(lib, directories, characters, { pictures, keep }) {
    const [found, keys] = await Promise.all([lib.entities(characters, { fields: [...CROP_FIELDS], lists: [] }), readableKeys(lib, characters)]);
    const unknown = [];
    for (const [i, id] of characters.entries()) {
        const key = keys[i]?.key;
        if (key === undefined) unknown.push(id);
        else {
            const picture = await deletedPicture(/** @type {any} */ (found[i]), avatarFile(directories, key), keep);
            if (picture) pictures[key] = picture;
        }
    }
    return unknown;
}

/**
 * Deletes characters with the chats that only they are in; what the user played there doesn't count.
 * @param {UserStore} store
 * @param {{ characters: string }} directories
 * @param {bigint[]} characters
 * @param {{ keepPictures?: boolean, actor: Actor }} options `keepPictures`: chats that stay go on showing the characters' pictures
 * @returns {Promise<{ histories: bigint[] } | { missing: bigint[] }>} the histories deleted along; `missing`: these aren't in
 *   the library, so nothing was deleted
 */
export function deleteCharacters(store, directories, characters, { keepPictures = true, actor }) {
    const { lib, chats } = store;
    const deleted = [...new Set(characters)];
    return inLane(store, async () => {
        const found = await deletable(lib, deleted);
        const missing = deleted.filter((_, i) => found[i] === null);
        if (missing.length > 0) return { missing };
        /** @type {{ histories: bigint[], lines: bigint[] }[]} */
        const along = await lib.store.chatQuery('soleChats', { characters: deleted });
        /** @type {object[]} */
        const records = [];
        const by = await chats.actorIds(actor, records);
        const stamp = { time: chats.now(), user: by.user, ...(by.session === null ? {} : { session: by.session }) };
        const pictures = await deletedPictures(lib);
        for (const [i, id] of deleted.entries()) {
            records.push(
                { kind: 'binned', entity: id, ...stamp },
                ...along[i].histories.map(entity => ({ kind: 'binned', entity, withEntity: id, ...stamp })),
                ...along[i].lines.map(message => ({ kind: 'binned', message, withEntity: id, ...stamp })),
            );
        }
        const unknown = await addPictures(lib, directories, deleted, { pictures, keep: keepPictures });
        await lib.store.commit([...records, picturesRecord(pictures)]);
        if (unknown.length > 0) {
            // Deleting stored their file names again.
            await addPictures(lib, directories, unknown, { pictures, keep: keepPictures });
            await lib.store.commit([picturesRecord(pictures)]);
        }
        return { histories: along.flatMap(each => each.histories) };
    });
}

/**
 * @param {UserStore} store
 * @param {Thing[]} things in the bin or not
 * @returns {Promise<{ kind: Kind, name: string | null, people: string[], start: string }[]>} `name`: null for one without or
 *   that can't be read; `people`: names of those present where a history or line starts; `start`: how a line's or entry's
 *   text starts
 */
async function described({ lib }, things) {
    const messages = things.flatMap(thing => ('message' in thing ? [thing.message] : []));
    const lines = new Map((messages.length > 0 ? await lib.store.chatQuery('messages', { ids: messages, binned: true }) : []).map((/** @type {any} */ m, /** @type {number} */ i) => [messages[i], m]));
    const ownOf = (/** @type {Thing} */ thing) => ('entity' in thing ? thing.entity : lines.get(thing.message)?.owner ?? null);
    const owners = things.map(ownOf);
    const [entities, keys] = await Promise.all([lib.entities(owners, { fields: [FIELD.name, ENTRY_TITLE_FIELD, ENTRY_CONTENT_FIELD], lists: [] }), readableKeys(lib, owners)]);
    const held = await Promise.all(things.map(async (thing, i) => (keys[i]?.type === TYPE.history
        ? presentIds(lib.store, { tree: /** @type {bigint} */ (ownOf(thing)), at: 'entity' in thing ? null : lines.get(thing.message)?.parent ?? null })
        : [])));
    const ids = [...new Set(held.flat().map(person => person.id))];
    const people = await lib.entities(ids, { fields: [FIELD.name], lists: [] });
    const erased = ids.length > 0 ? await lib.store.chatQuery('erased', { ids }) : [];
    const names = new Map(ids.map((id, i) => [id, textOf(people[i], FIELD.name) ?? erased[i]?.name ?? null]));
    return things.map((thing, i) => {
        const e = entities[i];
        const own = keys[i] && KINDS[keys[i].type];
        const line = 'message' in thing ? lines.get(thing.message) : undefined;
        const text = line
            ? (line.damaged ? null : line.texts.find((/** @type {any} */ t) => t.field === TOP.mes)?.text)
            : own === 'entry' ? textOf(e, ENTRY_CONTENT_FIELD) : null;
        return {
            kind: line ? 'line' : own ?? 'entry',
            name: textOf(e, own === 'entry' ? ENTRY_TITLE_FIELD : FIELD.name) || null,
            people: held[i].flatMap(person => names.get(person.id) ?? []),
            start: startOf(text ?? ''),
        };
    });
}

/**
 * @param {import('./entity-values.js').StoredEntity | null} e
 * @param {number} field
 * @returns {string | null} null for a damaged one
 */
const textOf = (e, field) => (e?.damaged ? null : e?.values.find(v => v.field === field)?.text ?? null);

/**
 * @param {UserStore} store
 * @param {Thing} item
 * @returns {AsyncGenerator<Thing[], void, undefined>} what went along with it, a page at a time
 */
async function* along({ lib }, item) {
    for (let after = {}; ;) {
        const page = await lib.store.chatQuery('binContents', { ...item, ...after, limit: PAGE });
        if (!page || page.length === 0) return;
        yield page;
        const last = page[page.length - 1];
        after = 'entity' in last ? { afterEntity: last.entity } : { afterMessage: last.message };
    }
}

/**
 * @param {UserStore} store
 * @param {{ after?: Buffer, limit: number }} o
 * @returns {Promise<any[]>} as the engine lists them, newest first
 */
const itemsOf = ({ lib }, { after, limit }) => lib.store.chatQuery('bin', { limit, ...(after === undefined ? {} : { after }) });

const publicThing = (/** @type {Thing} */ thing) => ('entity' in thing ? { entity: String(thing.entity) } : { message: String(thing.message) });

/**
 * @param {UserStore} store
 * @param {{ after?: string | null, limit: number }} o `after`: the `cursor` of the last one seen
 * @returns {Promise<import('@st/bin/protocol').Item[]>} newest first
 */
export async function listBin(store, { after = null, limit }) {
    const items = await itemsOf(store, { limit, ...(after === null ? {} : { after: Buffer.from(after, 'base64url') }) });
    const own = await described(store, items.map(item => item.thing));
    return Promise.all(items.map(async (item, i) => {
        /** @type {Partial<Record<Kind, number>>} */
        const inside = {};
        for await (const things of along(store, item.thing)) {
            const entities = things.flatMap(thing => ('entity' in thing ? [thing.entity] : []));
            const keys = entities.length > 0 ? await store.lib.store.libraryKeys(entities) : [];
            for (const kind of [...keys.map((/** @type {any} */ k) => KINDS[k?.type]), ...Array(things.length - entities.length).fill('line')]) inside[/** @type {Kind} */ (kind)] = (inside[/** @type {Kind} */ (kind)] ?? 0) + 1;
        }
        return {
            thing: publicThing(item.thing), ...own[i], time: item.time, inside,
            bytes: item.bytes, counting: !item.settled, cursor: item.cursor.toString('base64url'),
        };
    }));
}

/**
 * @param {UserStore} store
 * @param {Thing} item
 * @param {{ after?: Thing | null, limit: number }} o `after`: the last one seen
 * @returns {Promise<import('@st/bin/protocol').Inside[] | null>} what went along with it; null if it isn't in the bin
 */
export async function insideBin(store, item, { after = null, limit }) {
    const from = after === null ? {} : 'entity' in after ? { afterEntity: after.entity } : { afterMessage: after.message };
    /** @type {Thing[] | null} */
    const things = await store.lib.store.chatQuery('binContents', { ...item, ...from, limit });
    if (things === null) return null;
    const about = await described(store, things);
    return things.map((thing, i) => ({ thing: publicThing(thing), ...about[i] }));
}

/**
 * New keys for the characters of an item whose file name another took meanwhile.
 * @param {LibraryEngine} lib
 * @param {bigint[]} entities
 */
async function rekeyed(lib, entities) {
    const keys = /** @type {({ type: number, key: string } | null)[]} */ (entities.length > 0 ? await lib.store.libraryKeys(entities) : []);
    /** @type {object[]} */
    const records = [];
    /** @type {string[]} */
    const avatars = [];
    for (const [i, k] of keys.entries()) {
        if (k?.type !== TYPE.character) continue;
        const [taken] = await lib.ids(k.type, [k.key]);
        avatars.push(k.key);
        if (taken === null) continue;
        const [entity] = await lib.entities([entities[i]], { fields: [], lists: [] });
        records.push({ kind: 'entityUpdate', entity: entities[i], type: k.type, key: `${uuidv7()}.png`, added: entity && !entity.damaged ? entity.added : 0 });
    }
    return { records, avatars };
}

/**
 * @param {UserStore} store
 * @returns {AsyncGenerator<{ message: bigint, history: bigint }, void, undefined>} the lines deleted on their own, newest first
 */
async function* linesOf(store) {
    for (let after; ;) {
        const page = await itemsOf(store, { after, limit: PAGE });
        for (const { thing } of page) if ('message' in thing) yield thing;
        if (page.length < PAGE) return;
        after = page[page.length - 1].cursor;
    }
}

/**
 * @param {UserStore} store
 * @param {bigint[]} messages first messages of lines in the bin
 * @returns {Promise<boolean>} whether what one of them was in is in the bin too: the store refuses to restore it before that
 */
async function insideAnother({ lib, chats }, messages) {
    if (messages.length === 0) return false;
    /** @type {any[]} */
    const lines = await lib.store.chatQuery('messages', { ids: messages, binned: true });
    const [histories, above] = await Promise.all([
        lib.entities(lines.map(line => line.owner), { fields: [], lists: [] }),
        chats.stored(lines.flatMap(line => (line.parent === null ? [] : [line.parent]))),
    ]);
    return histories.some(history => !history || (!history.damaged && history.binned)) || lines.some(line => line.parent !== null && !above.has(line.parent));
}

/**
 * Everything comes back as it was, also a line that has an equal message beside it now.
 * @param {UserStore} store
 * @param {Thing} item
 * @returns {Promise<'ok' | 'gone' | 'inside'>} `gone`: it isn't in the bin; `inside`: what it or a line that went along
 *   was in is there too, and has to come back first
 */
export function restoreFromBin(store, item) {
    const { lib } = store;
    return inLane(store, async () => {
        if (await lib.store.chatQuery('binContents', { ...item, limit: 1 }) === null) return 'gone';
        const entities = 'entity' in item ? [item.entity] : [];
        const [own] = await readableKeys(lib, entities);
        if (own?.type === TYPE.book) return await lib.books.undelete(entities[0]) === 'missing' ? 'gone' : 'ok';
        const messages = 'message' in item ? [item.message] : [];
        for await (const things of along(store, item)) {
            for (const thing of things) {
                if ('entity' in thing) entities.push(thing.entity);
                else messages.push(thing.message);
            }
        }
        if (await insideAnother(store, messages)) return 'inside';
        const { records, avatars } = await rekeyed(lib, entities);
        const pictures = await deletedPictures(lib);
        const back = avatars.filter(avatar => entities.some(id => String(id) === pictures[avatar]?.id));
        for (const avatar of back) delete pictures[avatar];
        await lib.store.commit([...records, { kind: 'binRestored', ...item }, ...(back.length > 0 ? [picturesRecord(pictures)] : [])]);
        return 'ok';
    });
}

/**
 * The items to delete for good with `item`, in the order it takes: lines deleted earlier from what is in it go first.
 * @param {UserStore} store
 * @param {Thing} item
 * @returns {Promise<{ items: Thing[], histories: bigint[], messages: bigint[] }>} `histories`, `messages`: what is erased then,
 *   other ids among the histories, and lines by their first messages
 */
async function withEarlierLines(store, item) {
    const histories = new Set('entity' in item ? [item.entity] : []);
    const lines = 'message' in item ? [item.message] : [];
    for await (const things of along(store, item)) {
        for (const thing of things) {
            if ('entity' in thing) histories.add(thing.entity);
            else lines.push(thing.message);
        }
    }
    /** @type {Thing[]} */
    const first = [];
    for await (const { message: at, history } of linesOf(store)) {
        if ('message' in item && item.message === at) continue;
        let earlier = histories.has(history);
        for (const message of lines) earlier ||= await store.lib.store.chatQuery('within', { message, at });
        if (earlier) first.push({ message: at });
    }
    return { items: [...first.reverse(), item], histories: [...histories], messages: lines };
}

/** JSON string that differs after each deletion for good. */
const ERASED_META = 'last_erased';

/**
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @returns {Promise<string>} differs after each deletion for good
 */
export async function lastErased(lib) {
    const [json] = await lib.store.meta([ERASED_META]);
    return typeof json === 'string' ? JSON.parse(json) : '';
}

/**
 * Deletes for good, but leaves the files to `removeLeftFiles`.
 * @param {UserStore} store
 * @param {Thing} item
 * @returns {Promise<boolean>} false if it isn't in the bin
 */
async function erase(store, item) {
    const { lib, chats } = store;
    if (await lib.store.chatQuery('binContents', { ...item, limit: 1 }) === null) return false;
    const { items, histories, messages } = await withEarlierLines(store, item);
    await lib.store.commit([
        ...await filesLeftBy(lib, { histories, messages }),
        ...items.map(each => ({ kind: 'binEmptied', ...each, time: chats.now() })),
        { kind: 'metaValue', key: ERASED_META, json: JSON.stringify(crypto.randomUUID()) },
    ]);
    return true;
}

/**
 * Deletes for good, with the images of characters that no chat shows any more and the files of messages that nothing uses
 * any more.
 * @param {UserStore} store
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {Thing} item
 * @returns {Promise<boolean>} false if it isn't in the bin
 */
export function emptyFromBin(store, directories, item) {
    return inLane(store, async () => {
        if (!await erase(store, item)) return false;
        await removeFiles(store, directories);
        return true;
    });
}

/**
 * @param {UserStore} store
 * @param {import('./users.js').UserDirectoryList} directories
 */
async function removeFiles(store, directories) {
    await removePictures(store, directories);
    await removeUnusedFiles(store.lib, directories);
}

/**
 * Deletes the files of what was deleted for good; needed at startup only if the server stopped in between.
 * @param {UserStore} store
 * @param {import('./users.js').UserDirectoryList} directories
 */
export const removeLeftFiles = (store, directories) => inLane(store, () => removeFiles(store, directories));

/**
 * @param {UserStore} store
 * @param {{ characters: string }} directories
 */
async function removePictures({ lib }, directories) {
    const pictures = await deletedPictures(lib);
    const entries = Object.entries(pictures);
    if (entries.length === 0) return;
    const ids = entries.map(([, { id }]) => BigInt(id));
    const [there, erased] = await Promise.all([lib.store.libraryKeys(ids), lib.store.chatQuery('erased', { ids })]);
    const over = entries.filter(([, { keep }], i) => there[i] === null && !(keep && erased[i] !== null));
    if (over.length === 0) return;
    for (const [avatar, picture] of over) {
        await inAvatarLane(lib, avatar, async () => {
            const file = avatarFile(directories, avatar);
            const now = await fs.promises.stat(file).catch(() => null);
            if (now === null || !isDeletedPicture(picture, now)) return;
            await fs.promises.rm(file, { force: true });
            if (path.dirname(file) !== path.resolve(directories.characters)) await fs.promises.rmdir(path.dirname(file)).catch(() => {});
        });
        delete pictures[avatar];
    }
    await lib.store.commit([picturesRecord(pictures)]);
}

/**
 * @param {UserStore} store
 * @param {import('./users.js').UserDirectoryList} directories
 */
export async function emptyBin(store, directories) {
    // Oldest first, since a line deleted earlier from inside another goes before it. What is deleted meanwhile stays.
    /** @type {Thing[]} */
    const items = [];
    for (let after; ;) {
        const page = await itemsOf(store, { after, limit: PAGE });
        items.push(...page.map(({ thing }) => ('entity' in thing ? { entity: thing.entity } : { message: thing.message })));
        if (page.length < PAGE) break;
        after = page[page.length - 1].cursor;
    }
    for (const item of items.reverse()) await inLane(store, () => erase(store, item));
    await removeLeftFiles(store, directories);
}
