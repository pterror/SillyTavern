import { characterBasename, isCharacterFilename, characterImageExtensions } from '../public/scripts/character-filename.js';
import { CARD_COLUMNS, assembleCard, splitCard } from './character-card-storage.js';
import { withV2FieldsOnTop } from './character-card-normalize.js';
import { computeContentIdentityHash } from './card-identity-hash.js';
import { LIST_EXTRA_PATHS, cardListValues } from './card-list-values.js';
import { calculateDataSize } from './character-shallow.js';
import { parseCreateDateToEpochMs } from './util.js';
import { tagDerivedColumns } from './tag-order.js';
import { TAG_COLOR_KEYS, tagNameStyleForWrite } from './tag-name-styles.js';
import { LibraryTags } from './library-engine-tags.js';
import { hashGreetingText } from './greeting-ops.js';
import { textEdit, wtf8Length } from './text-edit.js';
import {
    basedOn, historyWrites, itemField, pushAll, storedValues, valueRecords, withoutNameStyle, withoutOwnFields,
} from './entity-values.js';
import { GREETING_LIST, collapseGreetings, greetingModelOf, greetingRecords, greetingTextsOf, hasSameGreetings, matchedGreetings } from './greeting-items.js';
import { SPACE, actorIds } from './actor-ids.js';
import { LINKS, characterLinks, linkList, linkListRecords, linkedBooks } from './character-links.js';
import { FIELD, HASH, HISTORY_PICTURE_FIELD, LISTS, LISTS_FIELD, NAME_STYLE_FIELD, NAME_HISTORY, TAG_KEY_PREFIX, TYPE, isOwnField, renameItem, renamesOf } from './library-codes.js';
import { assignThumbnails, cropOf, thumbnailsOf } from './thumbnail-urls.js';
import { imageThumbnails } from './image-entities.js';
import { committing } from './action-memory.js';
import { BrokenCard, DamagedItem, readableOf } from './damaged.js';
import { bookKey } from './world-info-keys.js';
import { wellFormed } from './well-formed.js';
import { LIBRARY_LABELS, cursorWeights, cursorWeightsOf, searchClauses } from './search-clauses.js';
import { WorldInfoEngine, isEntryList, newBookRecords } from './world-info-engine.js';
import { wrote } from '../engine/reads.js';
import { changing } from '../engine/changes.js';
import { groupDigestTagIdsHash, normalizeFav, normalizeTagIds, tagNameKey } from '../public/scripts/hash-utils.js';

export { FIELD, HASH, TAG_KEY_PREFIX, TYPE, textEdit, wtf8Length, itemField, valueRecords };

/** @typedef {import('./entity-values.js').StoredEntity} StoredEntity */

export const LIST = Object.freeze({ alternate_greetings: 0, group_only_greetings: 1, tags: 2, nameHistory: NAME_HISTORY, links: LINKS });

const TAG_READ_KEYS = new Set(['id', 'thing', ...TAG_COLOR_KEYS]);

/**
 * @param {string} avatar
 */
export function ownerKeyOf(avatar) {
    return characterBasename(String(avatar));
}

/**
 * @param {string} cursor
 * @param {string} order
 * @returns {({ score: number, doc: bigint } | { tied: number, cursor: Buffer } | { below: number }) & { weights?: number[] } | 'invalid' | null}
 */
function parseRelevanceCursor(cursor, order) {
    const at = (/** @type {object} */ after, /** @type {string | undefined} */ list) => {
        if (list === undefined) return after;
        const weights = cursorWeights(list);
        return weights ? { ...after, weights } : null;
    };
    const s = /^s([^:]+):(\d+)(?::([^:]*))?$/.exec(cursor);
    if (s) {
        const score = Number(s[1]);
        return Number.isFinite(score) ? at({ score, doc: BigInt(s[2]) }, s[3]) : null;
    }
    const t = /^t([^:]+):([^.]*)\.([^:]*)(?::([^:]*))?$/.exec(cursor);
    if (t) {
        const tied = Number(t[1]);
        if (t[2] !== order) return 'invalid';
        return Number.isFinite(tied) ? at({ tied, cursor: Buffer.from(t[3], 'base64url') }, t[4]) : null;
    }
    const b = /^b([^:]+)(?::([^:]*))?$/.exec(cursor);
    if (b) {
        const below = Number(b[1]);
        return Number.isFinite(below) ? at({ below }, b[2]) : null;
    }
    return null;
}

/**
 * @param {{ score?: number, doc?: bigint, tied?: number, cursor?: Buffer, below?: number, weights?: number[] }} next
 * @param {string} order
 * @returns {string}
 */
function relevanceCursorOf(next, order) {
    const weights = cursorWeightsOf(next);
    if (next.tied !== undefined) return `t${next.tied}:${order}.${/** @type {Buffer} */ (next.cursor).toString('base64url')}${weights}`;
    if (next.below !== undefined) return `b${next.below}${weights}`;
    return `s${next.score}:${next.doc}${weights}`;
}

/**
 * @param {string | undefined} field
 * @param {string | undefined} order
 * @param {number | undefined} seed
 * @returns {Record<string, unknown>}
 */
function listSort(field, order, seed) {
    const desc = order === 'desc';
    if (field === 'random') return { seed: Number(seed) || 0, desc };
    if (field === 'fav') return { fav: true, desc };
    if (Object.hasOwn(SORT_KEYS, field ?? '')) return { key: SORT_KEYS[/** @type {keyof typeof SORT_KEYS} */ (field)], desc };
    return { key: SORT_KEYS.name, desc: false };
}

const PAIRS = Object.freeze({ indexing: 4, indexed: 5 });

export const SORT_KEYS = Object.freeze({ name: 0, create_date: 1, date_added: 2, date_last_chat: 3, chat_size: 4, data_size: 5 });

const EXTENSION_PREFIX = 'ext:';

/**
 * Card fields `LibraryEngine.editCardField` can edit with history: a numeric `code` is a text field; a string `code`
 * is an `ext:` JSON field, optionally narrowed to its `key`.
 * @typedef {{ code: number | string, key?: string }} CardField
 * @type {Readonly<Record<string, CardField>>}
 */
export const CARD_FIELDS = Object.freeze({
    description: { code: FIELD.description },
    personality: { code: FIELD.personality },
    scenario: { code: FIELD.scenario },
    mes_example: { code: FIELD.mes_example },
    creator_notes: { code: FIELD.creator_notes },
    system_prompt: { code: FIELD.system_prompt },
    post_history_instructions: { code: FIELD.post_history_instructions },
    creator: { code: FIELD.creator },
    character_version: { code: FIELD.character_version },
    depth_prompt: { code: `${EXTENSION_PREFIX}depth_prompt`, key: 'prompt' },
    depth_prompt_depth: { code: `${EXTENSION_PREFIX}depth_prompt`, key: 'depth' },
    depth_prompt_role: { code: `${EXTENSION_PREFIX}depth_prompt`, key: 'role' },
    talkativeness: { code: `${EXTENSION_PREFIX}talkativeness` },
});

/** @typedef {string | number | boolean | null} CardValue */
/**
 * @typedef {{ change: bigint | null, previous: bigint | null, value: CardValue, before?: CardValue }} CardFieldWritten
 */

/**
 * '' for a missing text field, null for a missing JSON value.
 * @param {CardField} spec
 * @param {{ text?: string, json?: string } | undefined} stored
 * @returns {CardValue}
 */
export function cardFieldValue(spec, stored) {
    if (typeof spec.code === 'number') {
        return stored?.text ?? (stored?.json === undefined ? '' : String(JSON.parse(stored.json)));
    }
    const whole = stored?.json === undefined ? null : JSON.parse(stored.json);
    if (spec.key === undefined) return whole;
    const value = whole !== null && typeof whole === 'object' ? whole[spec.key] : undefined;
    return value === undefined ? null : value;
}

/**
 * Stored form of `value`; for a keyed JSON field, the other keys of `stored` are kept.
 * @param {CardField} spec
 * @param {{ text?: string, json?: string } | undefined} stored
 * @param {CardValue} value
 * @returns {{ text: string } | { json: string }}
 */
function cardFieldStored(spec, stored, value) {
    if (typeof spec.code === 'number') return { text: String(value ?? '') };
    if (spec.key === undefined) return { json: JSON.stringify(value) };
    const whole = stored?.json === undefined ? null : JSON.parse(stored.json);
    const object = whole !== null && typeof whole === 'object' && !Array.isArray(whole) ? whole : {};
    return { json: JSON.stringify({ ...object, [spec.key]: value }) };
}

/**
 * @returns {{ fields: (number | string)[], lists: number[] }}
 */
export function listRowValues() {
    return {
        fields: [
            FIELD.name, FIELD.creator, FIELD.character_version, FIELD.world, FIELD.create_date, FIELD.allow_global_styles, FIELD.creator_notes,
            LISTS_FIELD, HISTORY_PICTURE_FIELD,
            `${EXTENSION_PREFIX}world`, `${EXTENSION_PREFIX}avatar_crop`, ...LIST_EXTRA_PATHS,
        ],
        lists: [LIST.tags],
    };
}

const NO_VALUES = Object.freeze({ fields: [], lists: [] });

const COLLAGE_MEMBERS = 4;
/** Above it, a folder's count is a lower bound. */
const FOLDER_COUNT_CAP = 20_000;

const CROP = `${EXTENSION_PREFIX}avatar_crop`;

// Entities the change feed and the library queries give.
const LISTED_TYPES = new Map([[TYPE.character, 'character'], [TYPE.history, 'history']]);

const NO_CHATS = Object.freeze({ date_last_chat: 0, chat_size: 0 });

/** @param {{ values: { field: number | string, text?: string, json?: string }[] }} entity */
function nameOf(entity) {
    const v = entity.values.find(x => x.field === FIELD.name);
    return v === undefined ? '' : String(v.text !== undefined ? v.text : JSON.parse(/** @type {string} */ (v.json)));
}

/**
 * @param {{ values: { field: number | string, json?: string }[] }} entity a character
 * @returns {string[]} `LISTS` values
 */
export function listsOf(entity) {
    const json = entity.values.find(v => v.field === LISTS_FIELD)?.json;
    return json === undefined ? [LISTS.characters] : JSON.parse(json);
}

/**
 * @param {bigint} entity
 * @param {readonly string[]} lists `LISTS` values
 */
export function listsRecord(entity, lists) {
    const known = Object.values(LISTS).filter(list => lists.includes(list));
    if (known.length === 0) throw new Error('A character is in at least one list');
    return { kind: 'jsonValue', entity, field: LISTS_FIELD, json: JSON.stringify(known) };
}

/**
 * What a write to a card without all of it at hand has to go with: its identity hash is then worked out when an import
 * asks for it (`refreshIdentityHash`).
 * @param {StoredEntity} stored
 * @returns {object[]}
 */
function staleIdentity(stored) {
    return stored.hashes.some(h => h.which === HASH.identity) ? [{ kind: 'cardHash', entity: stored.id, which: HASH.identity }] : [];
}

/**
 * @param {bigint} id
 * @param {StoredEntity | null} stored
 * @param {bigint | null} book
 * @returns {object[]}
 */
function mainLinkRecords(id, stored, book) {
    const { items, extras } = characterLinks(stored);
    return linkListRecords(id, items, linkList(book, extras));
}

/**
 * @param {Record<string, any>} card in the V2 layout; its lorebook doesn't count, as it is an item of its own
 */
function cardDataSize({ data = {} }) {
    const { character_book: _, ...own } = data;
    return calculateDataSize(own);
}

/**
 * @param {import('./character-card-storage.js').CardParts} parts
 * @returns {{ values: Map<number | string, { text?: string, json?: string }>, lists: Map<number, string[]> }}
 */
export function cardValues(parts) {
    /** @type {Map<number | string, { text?: string, json?: string }>} */
    const values = new Map();
    const put = (/** @type {number | string} */ field, /** @type {unknown} */ value) => {
        values.set(field, typeof value === 'string' ? { text: value } : { json: JSON.stringify(value) });
    };
    for (const key of /** @type {const} */ (['name', 'creator', 'character_version', 'world', 'create_date'])) {
        if (parts.columns[key] !== undefined) put(FIELD[key], parts.columns[key]);
    }
    for (const [key, value] of Object.entries(parts.card)) put(FIELD[/** @type {keyof typeof FIELD} */ (key)], value);
    for (const { key, value } of parts.extensions) values.set(EXTENSION_PREFIX + key, { json: value });
    for (const { path, value } of parts.extra) values.set(path, { json: value ?? '' });
    /** @type {Map<number, string[]>} */
    const lists = new Map();
    for (const list of /** @type {const} */ (['alternate_greetings', 'group_only_greetings'])) {
        const rows = parts.greetings.filter(g => g.list === list).sort((a, b) => a.position - b.position);
        if (rows.length > 0) lists.set(LIST[list], rows.map(g => g.text));
    }
    if (parts.tags.length > 0) lists.set(LIST.tags, [...parts.tags].sort((a, b) => a.position - b.position).map(t => t.name));
    return { values, lists };
}

const CHARACTER_BOOK_PATH = 'data:character_book';

/**
 * @param {StoredEntity | null} entity
 * @returns {StoredEntity | null}
 */
function withoutGreetingItems(entity) {
    return entity && { ...entity, items: entity.items.filter(i => i.list !== GREETING_LIST) };
}

/**
 * @param {string[]} items
 * @param {{ from: string, pastChats: boolean, at?: number }} renamed
 * @returns {string[]}
 */
function renamedHistory(items, { from, pastChats, at = Date.now() }) {
    if (pastChats) return [];
    const until = Math.max(at, renamesOf(items.slice(-1))[0]?.until ?? 0);
    return [...items, renameItem({ until, name: from })];
}

const CODE_NAMES = new Map(Object.entries(FIELD).map(([k, v]) => [v, k]));
const LIST_NAMES = new Map(Object.entries(LIST).map(([k, v]) => [v, k]));

/**
 * Assembles the card from `entity`'s stored values, with `book` as its `character_book`.
 * @param {StoredEntity} entity
 * @param {Record<string, unknown> | undefined} book
 * @returns {Record<string, any>}
 * @throws {DamagedItem} `BrokenCard` when they make none
 */
function cardWithBook(entity, book) {
    // Not in the `try`: a damaged entity throws its own error.
    const { id } = entity;
    if (entity.damaged) void entity.values;
    try {
        const parts = cardParts(entity);
        if (book !== undefined) parts.extra.push({ path: CHARACTER_BOOK_PATH, value: JSON.stringify(book) });
        return /** @type {Record<string, any>} */ (assembleCard(parts));
    } catch (error) {
        throw new BrokenCard(id, error);
    }
}

/**
 * `read()`, or null when it needs something damaged.
 * @template T
 * @param {() => T} read
 * @returns {T | null}
 */
function unlessDamaged(read) {
    try {
        return read();
    } catch (error) {
        if (!(error instanceof DamagedItem)) throw error;
        console.warn(error.message);
        return null;
    }
}

/**
 * @param {StoredEntity} entity
 * @returns {import('./character-card-storage.js').CardParts}
 */
export function cardParts(entity) {
    /** @type {import('./character-card-storage.js').CardParts} */
    const parts = { columns: {}, card: {}, greetings: [], tags: [], extensions: [], extra: [] };
    const { values, lists } = storedValues(entity);
    for (const [field, v] of values) {
        if (typeof field === 'string') {
            if (isOwnField(field)) continue;
            if (field.startsWith(EXTENSION_PREFIX)) parts.extensions.push({ key: field.slice(EXTENSION_PREFIX.length), value: /** @type {string} */ (v.json) });
            else parts.extra.push({ path: field, value: v.json === '' ? null : /** @type {string} */ (v.json) });
            continue;
        }
        const name = CODE_NAMES.get(field);
        const value = v.text !== undefined ? v.text : JSON.parse(/** @type {string} */ (v.json));
        if (name === 'name' || name === 'creator' || name === 'character_version' || name === 'world' || name === 'create_date') {
            /** @type {any} */ (parts.columns)[name] = value;
        } else if (name !== undefined && Object.hasOwn(CARD_COLUMNS, name)) {
            parts.card[name] = value;
        }
    }
    for (const [list, texts] of lists) {
        const name = LIST_NAMES.get(list);
        if (name === 'tags') texts.forEach((text, position) => parts.tags.push({ position, name: text }));
        else if (name === 'alternate_greetings' || name === 'group_only_greetings') texts.forEach((text, position) => parts.greetings.push({ list: name, position, text }));
    }
    if (parts.columns.world === undefined && entity.link?.name) parts.columns.world = entity.link.name;
    parts.columns.fav = entity.fav;
    return parts;
}

// What `assembleCard` needs to put any value back in its place.
const CARD_SHAPE = Object.freeze([
    FIELD.name, 'whole', 'present:data', 'present:extensions', 'name:data', 'name:top', 'data:name', 'top:name', 'mirror:name', 'top:spec', 'top:data', 'data:extensions',
]);

/**
 * Stored fields that hold a card's `keys`, each wherever `splitCard` may have put it.
 * @param {readonly string[]} keys card `data` keys, or `extensions.<key>`
 * @returns {(number | string)[]}
 */
function cardFieldsHolding(keys) {
    /** @type {Set<number | string>} */
    const fields = new Set(CARD_SHAPE);
    for (const key of keys) {
        const extension = key.startsWith('extensions.') ? key.slice('extensions.'.length) : null;
        if (extension !== null) fields.add(`${EXTENSION_PREFIX}${extension}`);
        else if (Object.hasOwn(CARD_COLUMNS, key)) fields.add(FIELD[/** @type {keyof typeof FIELD} */ (key)]);
        for (const place of ['data', 'top', 'mirror']) fields.add(`${place}:${extension ?? key}`);
        if (extension === 'world') fields.add(FIELD.world);
        if (key === 'creator_notes') fields.add('top:creatorcomment').add('mirror:creatorcomment');
    }
    return [...fields];
}

export const FIND_WORK_CAP = 20000;

const IMPORT_LANE = -1;

const GROUP_RECORDS = 4000;

class GroupedCommits {
    /** @param {any} store */
    constructor(store) {
        this.store = store;
        /** @type {{ records: object[], resolve: () => void, reject: (err: unknown) => void }[]} */
        this.waiting = [];
        this.sending = false;
    }

    /**
     * @param {object[]} records
     * @returns {Promise<void>}
     */
    commit(records) {
        return committing(this.store, /** @type {any} */ (records), withMark => new Promise((/** @type {(value?: void) => void} */ resolve, reject) => {
            this.waiting.push({ records: withMark, resolve, reject });
            this.next();
        })).finally(() => wrote(this.store));
    }

    next() {
        if (this.sending || this.waiting.length === 0) return;
        let n = 0;
        let size = 0;
        while (n < this.waiting.length && (n === 0 || size + this.waiting[n].records.length <= GROUP_RECORDS)) size += this.waiting[n++].records.length;
        const group = this.waiting.splice(0, n);
        this.sending = true;
        this.send(group).finally(() => {
            this.sending = false;
            this.next();
        });
    }

    /** @param {GroupedCommits['waiting']} group */
    async send(group) {
        try {
            await this.store.commit(group.flatMap(w => w.records));
            for (const w of group) w.resolve();
            return;
        } catch (err) {
            if (group.length === 1) return group[0].reject(err);
        }
        for (const w of group) {
            try {
                await this.store.commit(w.records);
                w.resolve();
            } catch (err) {
                w.reject(err);
            }
        }
    }
}

export class LibraryEngine {
    /**
     * @param {any} store
     * @param {bigint} nextId
     */
    constructor(store, nextId) {
        this.store = store;
        this.nextId = nextId;
        /** @type {Map<string, Promise<unknown>>} */
        this.writing = new Map();
        /** @type {Promise<unknown>} `writeTag` takes new tags' ids on this lane, in call order */
        this.tagIdLane = Promise.resolve();
        this.tags = new LibraryTags(this);
        this.books = new WorldInfoEngine(this);
        this.batches = 0;
        this.cardCommits = new GroupedCommits(store);
        /** @type {Promise<import('./actor-ids.js').NextIds> | null} */
        this.counters = null;
    }

    /**
     * @returns {Promise<import('./actor-ids.js').NextIds>}
     */
    nextIds() {
        this.counters ??= this.store.chatQuery('nextIds', {});
        return /** @type {Promise<import('./actor-ids.js').NextIds>} */ (this.counters);
    }

    beginBatch() {
        this.batches++;
    }

    endBatch() {
        this.batches = Math.max(0, this.batches - 1);
    }

    /**
     * @template T
     * @param {string} contentHash
     * @param {() => Promise<T>} write
     * @returns {Promise<T>}
     */
    importLane(contentHash, write) {
        return this.serialized(IMPORT_LANE, contentHash, write);
    }

    /**
     * @param {any} engine
     * @param {string} dir
     */
    static async open(engine, dir) {
        const store = await engine.Store.open(dir);
        try {
            return new LibraryEngine(store, await store.libraryNextId());
        } catch (error) {
            await store.close();
            throw error;
        }
    }

    async close() {
        await this.tags.stopPass();
        await this.books.jobs.close();
        return this.store.close();
    }

    /**
     * @returns {Promise<boolean>}
     */
    async pairsBuilt() {
        return await this.store.pairsMode() === PAIRS.indexed;
    }

    /**
     * Enables search word pairs on an empty store; later writes maintain them, so no backfill is ever needed.
     * @returns {Promise<void>}
     */
    async keepPairs() {
        await this.store.commit([{ kind: 'searchPairs', on: true }]);
    }

    /**
     * Runs `write` after earlier writes queued for the same `type`/`key`, via `changing`: it reads the store when its turn
     * comes and is retried on commit conflict.
     * @template T
     * @param {number} type
     * @param {string} key
     * @param {() => Promise<T>} write
     * @returns {Promise<T>}
     */
    serialized(type, key, write) {
        const id = `${type}:${key}`;
        const before = this.writing.get(id) ?? Promise.resolve();
        const run = before.then(() => changing(write), () => changing(write));
        const settled = run.then(() => {}, () => {});
        this.writing.set(id, settled);
        settled.then(() => {
            if (this.writing.get(id) === settled) this.writing.delete(id);
        });
        return run;
    }

    /**
     * @param {import('./world-info-engine.js').Actor | null | undefined} actor
     * @param {object[]} records
     * @returns {Promise<() => import('./entity-values.js').Stamp>}
     */
    async stamper(actor, records) {
        const next = await this.nextIds();
        /** @type {{ user: bigint | null, session: bigint | null }} */
        let ids = { user: null, session: null };
        if (actor) {
            let session = actor.session && actor.session !== 'none' ? actor.session : null;
            if (session !== null) {
                const [state] = await this.store.chatQuery('keyStates', { space: SPACE.session, keys: [session] });
                if (state === 'deleted') session = null;
            }
            ids = await actorIds(this.store, next, { user: actor.user, session }, records);
        }
        const time = Date.now();
        return () => ({
            id: next.change++,
            time,
            ...(ids.user === null ? {} : { user: ids.user }),
            ...(ids.session === null ? {} : { session: ids.session }),
        });
    }

    /**
     * @param {number} type
     * @param {string[]} keys
     * @returns {Promise<(bigint | null)[]>}
     */
    ids(type, keys) {
        return this.store.libraryIds(keys.map(k => [type, k]));
    }

    /**
     * @param {(bigint | null)[]} ids
     * @param {{ fields: (number | string)[], lists: number[] }} [only]
     * @returns {Promise<(StoredEntity | null)[]>}
     */
    async entities(ids, only) {
        const present = ids.filter(id => id !== null);
        const found = present.length > 0 ? await this.store.libraryEntities(present, only) : [];
        const byId = new Map(present.map((id, i) => [id, found[i]]));
        return ids.map(id => (id === null ? null : byId.get(id) ?? null));
    }

    /**
     * @param {number} type
     * @param {string} key
     */
    async entity(type, key) {
        const [id] = await this.ids(type, [key]);
        return id === null ? null : (await this.entities([id]))[0];
    }

    /**
     * Runs `write` after earlier writes to the stored character or history `id`.
     * @template T
     * @param {bigint} id
     * @param {() => Promise<T>} write
     * @returns {Promise<T>}
     */
    inLane(id, write) {
        return this.serialized(TYPE.character, String(id), write);
    }

    /**
     * @param {bigint} id
     * @param {{ fields: (number | string)[], lists: number[] }} [only]
     * @returns {Promise<StoredEntity | null>} null if `id` is no character, or one in the bin
     */
    async character(id, only) {
        const [e] = await this.entities([id], only);
        return e && !e.binned && e.type === TYPE.character ? e : null;
    }

    /**
     * @param {bigint[]} ids
     * @returns {Promise<(string | null)[]>} the image names of characters, also of those in the bin
     */
    async avatars(ids) {
        const found = ids.length > 0 ? await this.store.libraryKeys(ids) : [];
        return found.map((/** @type {{ type: number, key: string } | null} */ k) => (k?.type === TYPE.character ? k.key : null));
    }

    /**
     * @param {bigint | { avatar: string, lists?: readonly string[] }} target a stored character, or a new one: the name
     *   of its image, and the lists it goes in (`LISTS`; default: Characters)
     * @param {string} cardJson its `character_book` becomes a new lorebook that the character links to; without one, the
     *   links beside the main one stay as they are
     * @param {object} [options]
     * @param {string | null} [options.contentHash]
     * @param {string | null} [options.avatarIdentityHash] null: no image; omitted: keep the stored hash
     * @param {string | null} [options.animatedHash] null: not animated; omitted: keep the stored hash
     * @param {number} [options.dateAdded]
     * @param {boolean} [options.fav]
     * @param {{ from: string, pastChats: boolean, at?: number }} [options.renamed]
     * @param {bigint[]} [options.tags]
     * @param {import('./greeting-items.js').GreetingModel} [options.greetings] the card's greetings with ids, in card order
     * @param {(id: bigint) => object[]} [options.extra] further records of the same commit
     * @returns {Promise<{ id: bigint, records: number, unreachableLoops: import('./world-info-engine.js').UnreachableLoop[], dropped: string[] }>} `dropped`: duplicate greeting texts removed from the card
     */
    writeCard(target, cardJson, { contentHash = null, avatarIdentityHash, animatedHash, dateAdded = Date.now(), fav, renamed, tags = [], greetings, extra } = {}) {
        const created = typeof target === 'bigint' ? null : target;
        const write = async () => {
            const { card, dropped } = collapseGreetings(wellFormed(JSON.parse(cardJson)));
            const stored = typeof target === 'bigint' ? await this.character(target) : null;
            if (!created && !stored) throw new Error(`writeCard(): there is no character ${target}`);
            /** @type {object[]} */
            const records = [];
            const id = stored ? stored.id : this.nextId++;
            if (!stored) {
                const seeded = fav ?? normalizeFav(card?.fav ?? card?.data?.extensions?.fav);
                if (seeded) records.push({ kind: 'fav', entity: id, fav: true });
                if (created?.lists) records.push(listsRecord(id, created.lists));
            }
            const { getCharaCardV2 } = await import('./character-card-normalize.js');
            const normalized = getCharaCardV2(structuredClone(card), false);
            const parts = splitCard(card);
            const bookAt = parts.extra.findIndex(x => x.path === CHARACTER_BOOK_PATH);
            const given = bookAt === -1 ? undefined : JSON.parse(/** @type {string} */ (parts.extra[bookAt].value));
            const book = isEntryList(given) ? /** @type {Record<string, unknown>} */ (given) : null;
            if (book) parts.extra.splice(bookAt, 1);
            const next = cardValues(parts);
            const storedLists = stored ? storedValues(stored).lists : new Map();
            const kept = storedLists.get(NAME_HISTORY) ?? [];
            const history = renamed ? renamedHistory(kept, renamed) : kept;
            if (history.length > 0) next.lists.set(NAME_HISTORY, history);
            if (storedLists.has(LIST.links)) next.lists.set(LIST.links, storedLists.get(LIST.links));
            const world = next.values.get(FIELD.world)?.text;
            const linkName = world ? bookKey(world) : '';
            if (book || (linkName && world === linkName)) next.values.delete(FIELD.world);
            const written = greetingTextsOf(parts);
            const model = greetings ?? matchedGreetings(greetingModelOf(stored), written);
            if (model.greetings.length !== written.texts.length || model.greetings.some((g, i) => g.text !== written.texts[i]) || (model.defaultId === null) !== (written.defaultIndex === null)) {
                throw new Error(`writeCard(): the greetings given for ${id} aren't the card's`);
            }
            if (hasSameGreetings(model)) throw new Error(`writeCard(): the greetings given for ${id} have the same text twice`);
            const byId = greetingRecords(id, stored, model);
            next.lists.delete(GREETING_LIST);
            for (const [field, value] of byId.values) next.values.set(field, value);
            records.push(...basedOn(stored, valueRecords(id, withoutGreetingItems(withoutOwnFields(stored)), next)));
            records.push(...basedOn(stored, byId.records));
            const size = cardDataSize(normalized);
            if (stored?.dataSize !== size) records.push(...basedOn(stored, [{ kind: 'dataSize', entity: id, size }]));
            const ms = parseCreateDateToEpochMs(normalized.create_date);
            if (!stored || (stored.createMs ?? null) !== ms) records.push(...basedOn(stored, [{ kind: 'createDate', entity: id, ...(ms === null ? {} : { ms }) }]));
            /** @type {[number, string | null | undefined][]} */
            const hashes = [
                [HASH.content, contentHash ?? undefined],
                [HASH.avatarIdentity, avatarIdentityHash],
                [HASH.animated, animatedHash],
                // Of a card whose lorebook isn't at hand it is worked out when it is asked for (`refreshIdentityHash`).
                [HASH.identity, book || !linkName ? computeContentIdentityHash(card) : records.length > 0 ? null : undefined],
            ];
            for (const [which, hex] of hashes) {
                const had = stored?.hashes.find(h => h.which === which)?.hash.toString('hex') ?? null;
                if (hex === undefined || (hex === had && stored)) continue;
                records.push(...basedOn(stored, [{ kind: 'cardHash', entity: id, which, ...(hex === null ? {} : { hash: Buffer.from(hex, 'hex') }) }]));
            }
            records.push(...this.tags.addRecords(stored ?? { id, tags: [] }, tags));
            if (created) records.push({ kind: 'entityCreate', entity: id, type: TYPE.character, key: created.avatar, added: dateAdded });
            if (extra) records.push(...extra(id));
            const commit = async () => {
                if (records.length === 0) return;
                if (this.batches > 0) await this.cardCommits.commit(records);
                else await this.store.commit(records);
            };
            if (book) {
                const name = typeof book.name === 'string' && book.name ? book.name : world || `${normalized.data?.name ?? ''}'s Lorebook`;
                const { unreachableLoops } = await this.books.addCardBook(book, name, async (bookId, bookRecords) => {
                    pushAll(records, bookRecords);
                    pushAll(records, mainLinkRecords(id, stored, bookId));
                    await commit();
                });
                return { id, records: records.length, unreachableLoops, dropped };
            }
            const commitLinked = async () => {
                pushAll(records, await this.linkRecords(id, stored, linkName));
                await commit();
            };
            if (linkName) await this.books.nameLane(linkName, commitLinked);
            else await commitLinked();
            return { id, records: records.length, unreachableLoops: [], dropped };
        };
        return created ? this.serialized(TYPE.character, created.avatar, write) : this.inLane(/** @type {bigint} */ (target), write);
    }

    /**
     * Records that make the lorebook a card names its character's main one. If there is none, a placeholder holds the link.
     * @param {bigint} id
     * @param {StoredEntity | null} stored
     * @param {string} name
     * @returns {Promise<object[]>}
     */
    async linkRecords(id, stored, name) {
        if (!name) return mainLinkRecords(id, stored, null);
        if (stored?.link?.name === name) return [];
        const records = [];
        let book = (await this.books.find(name, linkedBooks(stored)))?.id ?? await this.books.placeholder(name);
        if (book === null) {
            book = this.nextId++;
            records.push(...newBookRecords(book, name));
        }
        pushAll(records, mainLinkRecords(id, stored, book));
        return records;
    }

    /**
     * @param {bigint[]} books
     * @returns {Promise<Map<bigint, string | null>>}
     */
    async bookNames(books) {
        const distinct = [...new Set(books)];
        const found = distinct.length ? await this.store.worldQuery('resolved', { ids: distinct }) : [];
        return new Map(distinct.map((b, i) => [b, found[i]?.name ?? null]));
    }

    /**
     * The names of the lorebooks `e` links to beside its main one.
     * @param {StoredEntity} e
     * @returns {Promise<string[]>}
     */
    async extraBooksOf(e) {
        const { main, extras } = characterLinks(e);
        if (extras.length === 0) return [];
        /** @type {({ id: bigint, name: string } | null)[]} */
        const found = await this.store.worldQuery('resolved', { ids: main === null ? extras : [main, ...extras] });
        const mainBook = main === null ? null : found.shift();
        const books = new Map(found.flatMap(book => (book && book.id !== mainBook?.id ? [[book.id, book.name]] : [])));
        return [...books.values()];
    }

    /**
     * @param {bigint} id
     * @returns {Promise<string[]>}
     */
    async extraBookNames(id) {
        const e = await this.character(id, { fields: [], lists: [LIST.links] });
        return e ? this.extraBooksOf(e) : [];
    }

    /**
     * @returns {Promise<{ name: string, extraBooks: string[] }[]>}
     */
    async charLore() {
        const out = [];
        let after;
        for (;;) {
            const page = await this.store.worldQuery('multiLinks', { after, limit: 256 });
            const entities = await this.entities(page.ids, { fields: [], lists: [LIST.links] });
            for (const e of entities) {
                if (!e) continue;
                const extraBooks = await this.extraBooksOf(e);
                if (extraBooks.length > 0) out.push({ name: e.key.replace(/\.[^/.]+$/, ''), extraBooks });
            }
            if (!page.more || page.ids.length === 0) break;
            after = page.ids[page.ids.length - 1];
        }
        return out;
    }

    /**
     * @param {unknown} charLore
     * @returns {Promise<boolean>}
     */
    async charLoreDiffers(charLore) {
        if (!Array.isArray(charLore)) return true;
        for (let i = 0; i < charLore.length; i += 256) {
            const batch = charLore.slice(i, i + 256);
            const shaped = batch.every(x => x && typeof x.name === 'string' && Array.isArray(x.extraBooks) && x.extraBooks.every(b => typeof b === 'string'));
            if (!shaped) return true;
            const candidates = await this.ids(TYPE.character, batch.flatMap(x => characterImageExtensions.map(ext => `${x.name}.${ext}`)));
            const count = characterImageExtensions.length;
            const ids = batch.map((_, n) => candidates.slice(n * count, (n + 1) * count).find(id => id !== null) ?? null);
            const entities = await this.entities(ids, { fields: [], lists: [LIST.links] });
            for (const [n, e] of entities.entries()) {
                if (!e) return true;
                const extra = await this.extraBooksOf(e);
                if (JSON.stringify(extra) !== JSON.stringify(batch[n].extraBooks)) return true;
            }
        }
        return false;
    }

    /**
     * Changes which lorebooks character `id` links to beside its main one.
     * @param {bigint} id
     * @param {'add' | 'remove' | 'set'} op
     * @param {bigint[]} books
     * @returns {Promise<bigint[] | null>} those it links to now; null if there is no such character
     */
    extraLinks(id, op, books) {
        return this.inLane(id, async () => {
            const stored = await this.character(id);
            if (!stored) return null;
            const { items, main, extras } = characterLinks(stored);
            /** @type {({ id: bigint } | null)[]} */
            const found = await this.store.worldQuery('resolved', { ids: [...books, ...extras] });
            const known = found.slice(0, books.length).flatMap(book => (book ? [book.id] : []));
            const linked = extras.map((book, i) => found[books.length + i]?.id ?? book);
            const rest = op === 'remove' ? linked.filter(book => !known.includes(book) && !books.includes(book)) : op === 'set' ? known : [...linked, ...known];
            const after = linkList(main, rest.filter(book => book !== stored.link?.book));
            const records = linkListRecords(id, items, after);
            if (records.length > 0) await this.store.commit(records);
            return /** @type {bigint[]} */ (after.slice(1));
        });
    }

    /**
     * Makes `book` the main lorebook of character `id`; null: none.
     * @param {bigint} id
     * @param {bigint | null} book
     * @returns {Promise<boolean>} whether there is such a character
     */
    linkBook(id, book) {
        return this.inLane(id, async () => {
            const stored = await this.character(id);
            if (!stored) return false;
            if ((stored.link?.book ?? null) === book) return true;
            const records = mainLinkRecords(id, stored, book);
            if (stored.values.some(v => v.field === FIELD.world)) records.push({ kind: 'valueDelete', entity: id, field: FIELD.world });
            await this.store.commit([...records, ...staleIdentity(stored)]);
            return true;
        });
    }

    /**
     * Makes `lists` the lists character `id` is in.
     * @param {bigint} id
     * @param {readonly string[]} lists `LISTS` values, at least one
     * @returns {Promise<boolean>} whether there is such a character
     */
    setLists(id, lists) {
        return this.inLane(id, async () => {
            const stored = await this.character(id, { fields: [LISTS_FIELD], lists: [] });
            if (!stored) return false;
            const record = listsRecord(id, lists);
            if (stored.values[0]?.json !== record.json) await this.store.commit([record]);
            return true;
        });
    }

    /**
     * What a page shows for a damaged character or history. One whose type can't be read either is given as a character.
     * @param {bigint} id
     * @returns {Promise<{ damaged: true, type: 'character' | 'history', id: string, name: string, avatar: string | null }>}
     */
    async damagedItem(id) {
        const { type, key, name } = await readableOf(this.store, id);
        const history = type === TYPE.history;
        return { damaged: true, type: history ? 'history' : 'character', id: String(id), name: name ?? '', avatar: history ? null : key };
    }

    /**
     * Gives each folder row the first characters it holds in the list's sort as `members`, for a collage, and how many
     * it holds of what the list shows as `count`; a tag's own count has everything the tag is on. One store read for
     * all folders.
     * @param {Record<string, any>[]} folders rows with `id`, a tag key
     * @param {{ sortField?: string, sortOrder?: 'asc' | 'desc', seed?: number, within?: { characters?: boolean, personas?: boolean, histories?: boolean } }} list
     * @returns {Promise<Record<string, any>[]>} `members`: `{ id, avatar, thumbnail, thumbnail_still? }` each
     */
    async withFolderMembers(folders, { sortField, sortOrder, seed, within = { characters: true } }) {
        if (folders.length === 0) return folders;
        // Tag ids as `query()` resolves them: a tag merged away stands for the tag it went into.
        const statuses = /** @type {({ id: bigint, state: string, into?: string } | null)[]} */ (await this.store.tagStatus(folders.map(f => String(f.id))));
        const intoKeys = [...new Set(statuses.flatMap(s => (s?.state === 'deleted' && s.into !== undefined ? [s.into] : [])))];
        const intoIds = new Map(/** @type {any[]} */ (intoKeys.length > 0 ? await this.store.tagStatus(intoKeys) : []).map((s, i) => [intoKeys[i], s?.id ?? 0n]));
        const tagIds = statuses.map(s => (!s ? 0n : s.state !== 'deleted' ? s.id : s.into === undefined ? 0n : intoIds.get(s.into) ?? 0n));
        const sort = listSort(sortField, sortOrder, seed);
        const pictured = { characters: within.characters === true, personas: within.characters !== true };
        const read = await this.store.libraryPages(tagIds.flatMap(id => [
            { ...pictured, count: false, offset: 0, limit: COLLAGE_MEMBERS, cap: 0, sort, allTags: [id] },
            { ...within, count: true, offset: 0, limit: 0, cap: FOLDER_COUNT_CAP, sort, allTags: [id] },
        ]));
        const pages = tagIds.map((_, i) => read[2 * i]);
        const totals = tagIds.map((_, i) => read[2 * i + 1]);
        const ids = [...new Set(pages.flatMap(p => p.ids))];
        const shown = new Map((await this.entities(ids, { fields: [CROP], lists: [] })).flatMap(e => (e && !e.damaged
            ? [[e.id, { id: String(e.id), avatar: e.key, ...thumbnailsOf(e, 'avatar') }]] : [])));
        folders.forEach((f, i) => {
            f.members = pages[i].ids.flatMap(id => shown.get(id) ?? []);
            f.count = Number(totals[i].total);
            f.countApprox = !totals[i].totalExact;
        });
        return folders;
    }

    /**
     * @param {number} sinceSeq
     * @param {number} limit
     * @param {{ revisions?: boolean }} [options]
     * @returns {Promise<{ seq: number, changes: FeedChange[], truncated: false, hasMore: boolean }>}
     */
    async changes(sinceSeq, limit, { revisions = false } = {}) {
        const page = await this.store.chatQuery('entityChanges', { after: BigInt(Math.max(0, Math.trunc(sinceSeq))), limit });
        const changes = await this.feedOf(page.entries, { revisions });
        const last = page.entries.length ? Number(page.entries[page.entries.length - 1].pos) : null;
        return { seq: last ?? Math.max(Math.trunc(sinceSeq), Number(page.end)), changes, truncated: false, hasMore: page.more };
    }

    /**
     * Whether the feed has changes in `(from, to]`.
     * @param {number} from
     * @param {number} to
     */
    async feedChanged(from, to) {
        let after = BigInt(from);
        for (;;) {
            const page = await this.store.chatQuery('entityChanges', { after, limit: 256 });
            const entries = page.entries.filter((/** @type {any} */ e) => Number(e.pos) <= to);
            if ((await this.feedOf(entries)).length > 0) return true;
            if (!page.more || entries.length < page.entries.length || entries.length === 0) return false;
            after = entries[entries.length - 1].pos;
        }
    }

    /**
     * Characters and histories among change feed entries, each once, in its latest state. One that goes to the bin is a
     * `delete`.
     * @typedef {{ id: string, type: 'character' | 'history', op: 'upsert' | 'delete', revision?: string }} FeedChange
     * @param {{ pos: bigint, id: bigint, deletedEntity: { kind: number, key: string } | null }[]} entries
     * @param {{ revisions?: boolean }} [options]
     * @returns {Promise<FeedChange[]>}
     */
    async feedOf(entries, { revisions = false } = {}) {
        const live = entries.filter(e => e.deletedEntity === null);
        const keys = live.length ? await this.store.libraryKeys(live.map(e => e.id)) : [];
        const typeOf = new Map(live.map((e, i) => [e.id, keys[i]?.type]));
        /** @type {Map<bigint, FeedChange>} */
        const feed = new Map();
        for (const { pos, id, deletedEntity } of entries) {
            const type = /** @type {FeedChange['type'] | undefined} */ (LISTED_TYPES.get(deletedEntity ? deletedEntity.kind : typeOf.get(id)));
            if (type === undefined) continue;
            feed.delete(id);
            feed.set(id, {
                id: String(id),
                type,
                op: deletedEntity ? 'delete' : 'upsert',
                ...(revisions && !deletedEntity ? { revision: String(pos) } : {}),
            });
        }
        return [...feed.values()];
    }

    /**
     * @returns {Promise<number>}
     */
    async changesEnd() {
        return Number((await this.store.chatQuery('entityChanges', { after: 0n, limit: 0 })).end);
    }

    /**
     * Characters by exact name, or by the name of their image.
     * @param {{ name?: string | null, allowAvatar?: boolean, insensitive?: boolean, tags?: string[] | null, lists?: readonly string[] }} q
     *   `lists`: `LISTS` values to look in; default: all
     * @returns {Promise<{ ids: bigint[], capped: boolean }>} at most two, enough to tell that it isn't unique
     */
    async findCharacters({ name = null, allowAvatar = true, insensitive = true, tags = null, lists = Object.values(LISTS) }) {
        const within = { characters: lists.includes(LISTS.characters), personas: lists.includes(LISTS.personas) };
        const hasName = typeof name === 'string' && name !== '';
        const tagNames = Array.isArray(tags) && tags.length > 0 ? tags.map(String) : null;
        /** @type {string[]} */
        let tagKeys = [];
        /** @type {(bigint | null)[]} */
        let filterTagIds = [];
        if (tagNames) {
            const byName = new Map((await this.tags.findByNames(tagNames)).map(f => [f.name, f.tag]));
            const tags = tagNames.map(n => byName.get(n));
            if (tags.some((t, i) => !t || t.name !== tagNames[i])) return { ids: [], capped: false };
            tagKeys = tags.map(t => /** @type {{ id: string }} */ (t).id);
            filterTagIds = await this.ids(TYPE.tag, tagKeys);
            if (filterTagIds.some(t => t === null)) return { ids: [], capped: false };
        }
        /** @param {bigint[]} ids */
        const withTags = async ids => {
            if (!tagNames || ids.length === 0) return ids;
            const carried = await this.store.libraryTagIds(ids);
            return ids.filter((_, i) => filterTagIds.every(t => (carried[i] ?? []).includes(t)));
        };
        if (allowAvatar && hasName) {
            const avatars = isCharacterFilename(name) ? [name] : [name, ...characterImageExtensions.map(ext => `${name}.${ext}`)];
            for (const id of await this.ids(TYPE.character, avatars)) {
                if (id !== null && (await withTags([id])).length > 0) return { ids: [id], capped: false };
            }
        }
        if (hasName) {
            const nameKey = tagNameKey(name);
            const candidates = await this.store.chatQuery('libraryNamed', { ...within, name, limit: FIND_WORK_CAP + 1 });
            const capped = candidates.length > FIND_WORK_CAP;
            const firstCandidates = candidates.slice(0, FIND_WORK_CAP);
            const entities = await this.entities(firstCandidates.map((/** @type {any} */ c) => c.id), { fields: [FIELD.name], lists: [] });
            const named = /** @type {StoredEntity[]} */ (entities.filter(e => {
                if (!e) return false;
                const candidate = nameOf(e);
                return insensitive && candidate !== '' ? tagNameKey(candidate) === nameKey : candidate === name;
            }));
            const found = await withTags(named.map(e => e.id));
            return { ids: found.slice(0, 2), capped: capped && found.length < 2 };
        }
        const page = await this.store.libraryPage({
            ...within, allTags: filterTagIds, count: false, offset: 0, limit: 2, cap: FIND_WORK_CAP, sort: { key: SORT_KEYS.name, desc: false },
        });
        return { ids: page.ids, capped: false };
    }

    /**
     * @param {string[]} paths
     * @returns {Promise<Map<string, number>>}
     */
    async localImportMtimes(paths) {
        /** @type {Map<string, number>} */
        const out = new Map();
        if (paths.length === 0) return out;
        const found = await this.store.chatQuery('localImportMtimes', { paths });
        paths.forEach((p, i) => {
            if (found[i]) out.set(p, found[i].mtime);
        });
        return out;
    }

    /**
     * @param {string} path
     * @param {number} mtimeMs
     * @param {bigint | null} [duplicateOf]
     */
    async setLocalImportMtime(path, mtimeMs, duplicateOf = null) {
        const [now] = await this.store.chatQuery('localImportMtimes', { paths: [path] });
        if (now && now.mtime === mtimeMs && (now.duplicateOf ?? null) === duplicateOf) return;
        await this.store.commit([{ kind: 'localImportMtime', path, mtime: mtimeMs, ...(duplicateOf === null ? {} : { duplicateOf }) }]);
    }

    /** @param {string} path */
    async clearLocalImportMtime(path) {
        const [now] = await this.store.chatQuery('localImportMtimes', { paths: [path] });
        if (now) await this.store.commit([{ kind: 'localImportMtime', path }]);
    }

    /**
     * @param {string} after
     * @param {number} limit
     * @returns {Promise<string[]>}
     */
    localImportPathsAfter(after, limit) {
        return this.store.chatQuery('localImportPaths', { ...(after === '' ? {} : { after }), limit });
    }

    /**
     * @param {string} path
     * @returns {Promise<{ mtimeMs: number, reason: string } | null>}
     */
    async localImportSkip(path) {
        const found = await this.store.chatQuery('localImportSkip', { path });
        return found === null ? null : { mtimeMs: found.mtime, reason: found.reason };
    }

    /**
     * @param {string} path
     * @param {number} mtimeMs
     * @param {string} reason
     */
    async setLocalImportSkip(path, mtimeMs, reason) {
        const now = await this.localImportSkip(path);
        if (now && now.mtimeMs === mtimeMs && now.reason === reason) return;
        await this.store.commit([{ kind: 'localImportSkip', path, mtime: mtimeMs, reason, checked: Date.now() }]);
    }

    /** @param {string} path */
    async clearLocalImportSkip(path) {
        if (await this.localImportSkip(path)) await this.store.commit([{ kind: 'localImportSkip', path }]);
    }

    /**
     * @param {bigint[]} ids
     * @returns {Promise<Map<bigint, { date_last_chat: number, chat_size: number }>>}
     */
    async chatStats(ids) {
        /** @type {Map<bigint, { date_last_chat: number, chat_size: number }>} */
        const out = new Map();
        if (ids.length === 0) return out;
        const { characters } = await this.store.chatQuery('stats', { characters: ids });
        ids.forEach((id, i) => out.set(id, { date_last_chat: characters[i]?.lastAt ?? 0, chat_size: characters[i]?.chatSize ?? 0 }));
        return out;
    }

    /**
     * @param {bigint} id
     * @param {boolean} allowed
     * @returns {Promise<boolean>}
     */
    setAllowGlobalStyles(id, allowed) {
        return this.inLane(id, async () => {
            const stored = await this.character(id, { fields: [FIELD.allow_global_styles], lists: [] });
            if (!stored) return false;
            const json = JSON.stringify(!!allowed);
            if (stored.values[0]?.json !== json) await this.store.commit([{ kind: 'jsonValue', entity: id, field: FIELD.allow_global_styles, json }]);
            return true;
        });
    }

    /**
     * @param {bigint} id
     * @param {{ avatar?: string, dateAdded?: number }} change
     * @returns {Promise<boolean>} false if there is no such character, or another one's image has that name
     */
    updateCharacter(id, { avatar, dateAdded }) {
        return this.inLane(id, async () => {
            const stored = await this.character(id, NO_VALUES);
            if (!stored) return false;
            const next = { key: avatar ?? stored.key, added: dateAdded ?? stored.added };
            if (next.key === stored.key && next.added === stored.added) return true;
            if (next.key !== stored.key && (await this.ids(TYPE.character, [next.key]))[0] !== null) return false;
            await this.store.commit([{ kind: 'entityUpdate', entity: id, type: TYPE.character, ...next }]);
            return true;
        });
    }

    /**
     * @param {number} which
     * @param {string | null} hex
     * @returns {Promise<bigint | null>}
     */
    async findByHash(which, hex) {
        if (hex === null) return null;
        let [id] = await this.store.libraryByHash(which, Buffer.from(hex, 'hex'), 1);
        if (id === undefined && which === HASH.identity) {
            for (const dirty of await this.store.chatQuery('dirtyCardIdentities', {})) await this.refreshIdentityHash(dirty);
            [id] = await this.store.libraryByHash(which, Buffer.from(hex, 'hex'), 1);
        }
        return id ?? null;
    }

    /** @param {bigint} id */
    refreshIdentityHash(id) {
        return this.inLane(id, async () => {
            const metadata = await this.character(id, NO_VALUES);
            if (!metadata || metadata.hashes.some(h => h.which === HASH.identity)) return;
            const e = await this.character(id);
            if (!e) return;
            const hash = Buffer.from(computeContentIdentityHash(await this.assembled(e)), 'hex');
            await this.store.commit(basedOn(e, [{ kind: 'cardHash', entity: id, which: HASH.identity, hash }]));
        });
    }

    /**
     * @param {bigint} id a character or history
     * @param {boolean} fav
     * @returns {Promise<boolean | null>} whether that changed it; null if there is no such thing
     */
    setFav(id, fav) {
        return this.inLane(id, async () => {
            const [stored] = await this.entities([id], NO_VALUES);
            if (!stored || stored.binned || !LISTED_TYPES.has(stored.type)) return null;
            if (stored.fav === fav) return false;
            await this.store.commit([{ kind: 'fav', entity: id, fav }]);
            return true;
        });
    }

    /**
     * @param {{ id: string, name?: string, folder_type?: string, [key: string]: unknown }} tag
     * @param {object} [options]
     * @param {(id: bigint) => object[]} [options.extra]
     * @returns {Promise<bigint>} a new tag's id is taken in call order, so tags created together sort ties (equal
     *   names or orders, broken by id) in the order they were written
     */
    writeTag(tag, { extra } = {}) {
        // `tagRecords` looks the tag up again and keeps its stored id: the key may be created or deleted between. A
        // reserved id it doesn't use (two writes creating one key at once) is left as a gap.
        const reserved = this.tagIdLane.then(async () => {
            const [found] = await this.ids(TYPE.tag, [tag.id]);
            return found === null ? this.nextId++ : undefined;
        });
        this.tagIdLane = reserved.catch(() => {});
        return this.serialized(TYPE.tag, tag.id, async () => {
            const { id, records } = await this.tagRecords(tag, await reserved);
            if (extra) records.push(...extra(id));
            if (records.length > 0) await this.store.commit(records);
            return id;
        });
    }

    /**
     * Upstream's `color` and `color2` are stored in the tag's name style, not as separate fields.
     * @param {{ id: string, [key: string]: unknown }} tag
     * @param {bigint} [newId] the id to create the tag with if it is not stored; default: the next free id
     * @returns {Promise<{ id: bigint, records: object[], rejected: number }>} `rejected`: count of color declarations
     *   the name-style sanitizer dropped
     */
    async tagRecords(tag, newId) {
        const stored = await this.entity(TYPE.tag, tag.id);
        const id = stored ? stored.id : (newId ?? this.nextId++);
        const { nameStyle, changed, rejected } = tagNameStyleForWrite(stored, tag);
        /** @type {Map<number | string, { text?: string, json?: string }>} */
        const values = new Map();
        for (const [k, v] of Object.entries(tag)) {
            if (TAG_READ_KEYS.has(k) || v === undefined) continue;
            const field = k === 'name' ? FIELD.name : k === 'folder_type' ? FIELD.folder_type : `${TAG_KEY_PREFIX}${k}`;
            values.set(field, typeof v === 'string' && typeof field === 'number' ? { text: v } : { json: JSON.stringify(v) });
        }
        values.set(FIELD.defined, { json: '' });
        const records = valueRecords(id, withoutNameStyle(stored), { values, lists: new Map() });
        if (changed) records.push({ kind: 'jsonValue', entity: id, field: NAME_STYLE_FIELD, json: JSON.stringify(nameStyle) });
        const marker = records.findIndex(r => /** @type {any} */ (r).field === FIELD.defined);
        const order = tagDerivedColumns(tag).sortOrder;
        if ((stored?.tagOrder ?? null) !== order) {
            records.splice(marker === -1 ? records.length : marker, 0, { kind: 'tagOrder', tag: id, ...(order === null ? {} : { order }) });
        }
        if (!stored) records.push({ kind: 'entityCreate', entity: id, type: TYPE.tag, key: tag.id, added: Date.now() });
        return { id, records, rejected };
    }

    /**
     * @param {string} tagKey
     * @param {string | null} intoKey
     */
    async deleteTag(tagKey, intoKey = null) {
        const [tag] = await this.ids(TYPE.tag, [tagKey]);
        if (tag === null) return false;
        const into = intoKey === null ? null : (await this.ids(TYPE.tag, [intoKey]))[0];
        await this.store.commit([
            { kind: 'tagMerge', tag, ...(into === null ? {} : { into }) },
            { kind: 'entityDelete', entity: tag },
        ]);
        return true;
    }

    /** @param {bigint} card @param {number} id */
    async readGreeting(card, id) {
        if (!Number.isSafeInteger(id) || id < 0) return null;
        const field = await this.store.chatQuery('greetingField', { card, id });
        if (field === null) return null;
        const entity = await this.character(card, { fields: [field], lists: [] });
        return entity ? { id, text: entity.values.find(value => value.field === field)?.text ?? '' } : null;
    }

    /**
     * Edit one stored greeting in the character lane. Whole-card validation belongs to card imports/writes.
     * @param {bigint} id
     * @param {number} greetingId
     * @param {number} expectedHash
     * @param {string} text
     */
    editGreeting(id, greetingId, expectedHash, text) {
        return this.inLane(id, async () => {
            if (typeof text !== 'string' || text === '') return { ok: false, status: 400, reason: 'refused to blank stored greeting text' };
            if (!Number.isSafeInteger(greetingId) || greetingId < 0 || !Number.isFinite(expectedHash)) return { ok: false, status: 400, reason: 'greeting_id and expected_hash are required' };
            const field = await this.store.chatQuery('greetingField', { card: id, id: greetingId });
            if (field === null) return { ok: false, status: 409, reason: 'the greeting is gone' };
            const e = await this.character(id, { fields: [field, FIELD.first_mes_item], lists: [] });
            if (!e) return { ok: false, status: 404, reason: 'character not found' };
            const old = e.values.find(v => v.field === field)?.text ?? '';
            if (hashGreetingText(old) !== expectedHash && old !== text) return { ok: false, status: 409, reason: 'the greeting changed since it was loaded' };
            const same = (await this.store.chatQuery('greetingsMatchingText', { card: id, text })).find(f => f !== field);
            if (same !== undefined) {
                const defaultId = JSON.parse(e.values.find(value => value.field === FIELD.first_mes_item)?.json ?? '0');
                const duplicate = same === FIELD.first_mes ? defaultId : (same - 1024) / 8;
                return { ok: false, status: 409, reason: 'same as another greeting', sameId: duplicate, revision: String(e.version) };
            }
            const baseRevision = String(e.version);
            if (old !== text) {
                /** @type {object[]} */
                const records = basedOn(e, [
                    { kind: 'textEdit', entity: id, field, ...textEdit(old, text) },
                    // The whole-card identity is computed only when needed for import deduplication.
                    { kind: 'cardHash', entity: id, which: HASH.identity },
                    ...(e.dataSize === undefined ? [] : [{ kind: 'dataSize', entity: id, size: e.dataSize + text.length - old.length }]),
                ]);
                Object.assign(records, { greetingEdit: true });
                await this.store.commit(records);
            }
            return { ok: true, card: id, edit: { id: greetingId, text, hash: hashGreetingText(text) }, baseRevision, revision: String(await this.store.version(id)), changed: old !== text };
        });
    }

    /** @param {bigint} id @returns {Promise<import('./greeting-items.js').GreetingModel>} */
    async greetingModel(id) {
        return greetingModelOf(await this.character(id));
    }

    /**
     * The main lorebook each character links to, without reading the whole card.
     * @param {bigint[]} ids
     * @returns {Promise<({ world: unknown, book: bigint | null } | null)[]>} `world`: what the card names it
     */
    async cardWorlds(ids) {
        const entities = await this.entities(ids, { fields: [FIELD.world], lists: [LIST.links] });
        return entities.map(e => {
            if (!e) return null;
            const named = e.values.find(v => v.field === FIELD.world);
            const world = named === undefined ? e.link?.name ?? undefined : named.text !== undefined ? named.text : JSON.parse(/** @type {string} */ (named.json));
            return { world, book: e.link?.book ?? null };
        });
    }

    /**
     * Cards without the lorebooks they link to. `writeCard` takes them back changed.
     * @param {bigint[]} ids
     * @returns {Promise<(Record<string, any> | null)[]>}
     */
    async cards(ids) {
        return (await this.entities(ids)).map(e => (e ? cardWithBook(e, undefined) : null));
    }

    /**
     * Cards as they are exported, each with its main lorebook as its `character_book`.
     * @param {bigint[]} ids
     * @returns {Promise<(Record<string, any> | null)[]>}
     */
    async wholeCards(ids) {
        return Promise.all((await this.entities(ids)).map(e => (e ? this.assembled(e) : null)));
    }

    /**
     * Cards with only `keys` and the name, reading nothing else of them. `lore` adds the world link, the names of the
     * extra books, and the tag keys.
     * @param {(bigint | null)[]} ids
     * @param {readonly string[]} keys as `cardFieldsHolding` takes them
     * @param {{ lore?: boolean, shown?: boolean }} [o] `shown`: null for a damaged character or a broken card instead of throwing
     * @returns {Promise<({ card: Record<string, any>, extraBooks: string[], tagKeys: string[] } | null)[]>}
     */
    async cardsWith(ids, keys, { lore = false, shown = false } = {}) {
        const entities = await this.entities(ids, {
            fields: cardFieldsHolding(lore ? [...keys, 'extensions.world'] : keys),
            lists: lore ? [LIST.links] : [],
        });
        return Promise.all(entities.map(async e => {
            if (!e || (shown && e.damaged)) return null;
            const stored = shown ? unlessDamaged(() => cardWithBook(e, undefined)) : cardWithBook(e, undefined);
            if (stored === null) return null;
            const card = withV2FieldsOnTop(stored);
            return { card, extraBooks: lore ? await this.extraBooksOf(e) : [], tagKeys: lore ? (await this.tagKeys([e]))[0] : [] };
        }));
    }

    /**
     * @param {StoredEntity} e
     * @returns {Promise<Record<string, any>>}
     */
    async assembled(e) {
        const { main } = characterLinks(e);
        return cardWithBook(e, main === null ? undefined : await this.books.cardBook(main));
    }

    /**
     * Applies `edit` to the current value of a `CARD_FIELDS` field in the character's lane, recording the change in the
     * store's history with `actor`, like world entry writes.
     * @template R
     * @param {bigint} id
     * @param {string} field
     * @param {(current: CardValue) => { value: CardValue } | { refused: R }} edit
     * @param {import('./world-info-engine.js').Actor | null} actor
     * @returns {Promise<'missing' | { refused: R } | CardFieldWritten>}
     *   `change`: history id of the write, null if the value was unchanged. `previous`: history id of the overwritten
     *   value, null when the history doesn't end at it (no history yet, or a write without history since). `before`:
     *   the overwritten value in that case, since `cardFieldChange` can't recover it (the store rejects no-op changes,
     *   so it can't be recorded first).
     */
    editCardField(id, field, edit, actor) {
        const { store } = this;
        const spec = CARD_FIELDS[field];
        if (!spec) throw new Error(`editCardField(): no card field ${field}`);
        return this.inLane(id, async () => {
            const stored = await this.character(id);
            if (!stored) return 'missing';
            const raw = stored.values.find(v => v.field === spec.code);
            const current = cardFieldValue(spec, raw);
            const decided = edit(current);
            if ('refused' in decided) return decided;
            const { changes: [last] } = await store.worldQuery('history', { entity: id, field: spec.code, limit: 1 });
            if (JSON.stringify(decided.value) === JSON.stringify(current)) {
                return { change: null, previous: last?.id ?? null, value: current };
            }
            /** @type {object[]} */
            const keyed = [];
            /** @type {object[]} */
            const records = [];
            /** @type {{ value: string } | null} */
            const had = last
                ? await store.worldQuery('historyValue', { entity: id, field: spec.code, id: last.id })
                : null;
            const ends = (had?.value ?? undefined) === (raw?.text ?? raw?.json);
            const stamp = await this.stamper(actor, keyed);
            /** @type {bigint | null} */
            let change = null;
            const writes = historyWrites(() => {
                const made = stamp();
                change = made.id;
                return made;
            });
            const next = cardFieldStored(spec, raw, decided.value);
            // Diff against the history's last value when it is the current value; otherwise write the whole value.
            const over = ends && had !== null ? raw : undefined;
            if (!('text' in next)) pushAll(records, writes.json(id, spec.code, next.json, over?.json));
            else if (over?.text === undefined) records.push(writes.text(id, spec.code, next.text));
            else records.push(writes.edit(id, spec.code, textEdit(over.text, next.text)));
            const written = { ...stored, values: [...stored.values.filter(v => v.field !== spec.code), { field: spec.code, ...next }] };
            const { getCharaCardV2 } = await import('./character-card-normalize.js');
            const size = cardDataSize(getCharaCardV2(cardWithBook(written, undefined), false));
            if (size !== stored.dataSize) records.push({ kind: 'dataSize', entity: id, size });
            await this.store.commit([...keyed, ...basedOn(stored, [...records, ...staleIdentity(stored)])]);
            return ends
                ? { change, previous: last?.id ?? null, value: decided.value }
                : { change, previous: null, value: decided.value, before: current };
        });
    }

    /**
     * The field's value after history entry `change`, and its value before `from` (defaults to `change`).
     * @param {bigint} id
     * @param {string} field
     * @param {bigint} change
     * @param {bigint} [from]
     * @returns {Promise<{ before: CardValue, after: CardValue } | null>} null when the character or the history entry is
     *   gone
     */
    async cardFieldChange(id, field, change, from = change) {
        const spec = CARD_FIELDS[field];
        if (!spec || !(await this.character(id, NO_VALUES))) return null;
        const at = async (/** @type {bigint} */ c) => {
            /** @type {{ json: boolean, value: string } | null} */
            const got = await this.store.worldQuery('historyValue', { entity: id, field: spec.code, id: c });
            if (got === null) return cardFieldValue(spec, undefined);
            return cardFieldValue(spec, got.json ? { json: got.value } : { text: got.value });
        };
        let after;
        try {
            after = await at(change);
        } catch {
            return null;
        }
        const page = { entity: id, field: spec.code, before: from, limit: 1 };
        const { changes: [before] } = await this.store.worldQuery('history', page);
        return { before: before ? await at(before.id) : cardFieldValue(spec, undefined), after };
    }

    /**
     * `editCardField` for one greeting's text. Refuses blank text and text another greeting of the card already has.
     * @template R
     * @param {bigint} id
     * @param {number} greetingId
     * @param {(current: string) => { value: string } | { refused: R }} edit
     * @param {import('./world-info-engine.js').Actor | null} actor
     * @returns {Promise<'missing' | 'gone' | { refused: R } | { blank: true } | { same: number }
     *   | CardFieldWritten & { card: bigint, baseRevision: string, revision: string }>}
     *   `gone`: no such greeting. `same`: id of the greeting that already has the text. Otherwise as `editCardField`,
     *   plus the revisions before and after the write.
     */
    writeGreeting(id, greetingId, edit, actor) {
        const { store } = this;
        return this.inLane(id, async () => {
            if (!(await this.character(id, NO_VALUES))) return 'missing';
            const field = await store.chatQuery('greetingField', { card: id, id: greetingId });
            if (field === null) return 'gone';
            const stored = await this.character(id, { fields: [field, FIELD.first_mes_item], lists: [] });
            if (!stored) return 'missing';
            const raw = stored.values.find(v => v.field === field);
            const current = raw?.text ?? '';
            const decided = edit(current);
            if ('refused' in decided) return decided;
            const text = decided.value;
            const baseRevision = String(stored.version);
            const { changes: [last] } = await store.worldQuery('history', { entity: id, field, limit: 1 });
            if (text === current) {
                const previous = last?.id ?? null;
                return { change: null, previous, value: current, card: id, baseRevision, revision: baseRevision };
            }
            if (text === '') return { blank: true };
            const same = (await store.chatQuery('greetingsMatchingText', { card: id, text })).find(f => f !== field);
            if (same !== undefined) {
                const defaultId = JSON.parse(stored.values.find(v => v.field === FIELD.first_mes_item)?.json ?? '0');
                return { same: same === FIELD.first_mes ? defaultId : (same - 1024) / 8 };
            }
            /** @type {{ value: string } | null} */
            const had = last ? await store.worldQuery('historyValue', { entity: id, field, id: last.id }) : null;
            const ends = had !== null && had.value === raw?.text;
            /** @type {object[]} */
            const keyed = [];
            const stamp = await this.stamper(actor, keyed);
            /** @type {bigint | null} */
            let change = null;
            const writes = historyWrites(() => {
                const made = stamp();
                change = made.id;
                return made;
            });
            // Diff against the history's last value when it is the current text; otherwise write the whole text.
            const record = ends ? writes.edit(id, field, textEdit(current, text)) : writes.text(id, field, text);
            const size = stored.dataSize === undefined ? [] : [{ kind: 'dataSize', entity: id, size: stored.dataSize + text.length - current.length }];
            const records = [...keyed, ...basedOn(stored, [record, ...size, ...staleIdentity(stored)])];
            // Chat views learn of the edit from the caller's `greeting-edited` event.
            Object.assign(records, { greetingEdit: true });
            await store.commit(records);
            const revision = String(await store.version(id));
            return ends
                ? { change, previous: last?.id ?? null, value: text, card: id, baseRevision, revision }
                : { change, previous: null, value: text, before: current, card: id, baseRevision, revision };
        });
    }

    /**
     * `cardFieldChange` for a greeting's text.
     * @param {bigint} id
     * @param {number} greetingId
     * @param {bigint} change
     * @param {bigint} [from]
     * @returns {Promise<{ before: string, after: string } | null>} null when the character, greeting or history
     *   entry is gone
     */
    async greetingChange(id, greetingId, change, from = change) {
        if (!(await this.character(id, NO_VALUES))) return null;
        const field = await this.store.chatQuery('greetingField', { card: id, id: greetingId });
        if (field === null) return null;
        const at = async (/** @type {bigint} */ c) => {
            /** @type {{ value: string } | null} */
            const got = await this.store.worldQuery('historyValue', { entity: id, field, id: c });
            return got?.value ?? '';
        };
        let after;
        try {
            after = await at(change);
        } catch {
            return null;
        }
        const page = { entity: id, field, before: from, limit: 1 };
        const { changes: [before] } = await this.store.worldQuery('history', page);
        return { before: before ? await at(before.id) : '', after };
    }

    /**
     * Records that unlink `gone` from characters `ids`. Leaves out damaged characters, which keep their links, as
     * nothing may be written from what is left of them.
     * @param {bigint[]} ids
     * @param {Set<bigint>} gone
     * @returns {Promise<{ records: object[], changed: bigint[] }>}
     */
    async unlinkRecords(ids, gone) {
        const records = [];
        const changed = [];
        for (let i = 0; i < ids.length; i += 256) {
            for (const e of await this.entities(ids.slice(i, i + 256), { fields: [FIELD.world], lists: [LIST.links] })) {
                if (!e || e.damaged || e.type !== TYPE.character) continue;
                const { items, main, extras } = characterLinks(e);
                const mainRemoved = main !== null && gone.has(main);
                const kept = extras.filter(b => !gone.has(b));
                if (!mainRemoved && kept.length === extras.length) continue;
                changed.push(e.id);
                pushAll(records, linkListRecords(e.id, items, linkList(mainRemoved ? null : main, kept)));
                if (!mainRemoved) continue;
                if (e.values.some(v => v.field === FIELD.world)) records.push({ kind: 'valueDelete', entity: e.id, field: FIELD.world });
                pushAll(records, staleIdentity(e));
            }
        }
        return { records, changed };
    }

    /**
     * @param {StoredEntity[]} entities
     * @param {{ shown?: boolean }} [o] `shown`: leave out tags with a damaged key instead of throwing
     * @returns {Promise<string[][]>}
     */
    async tagKeys(entities, { shown = false } = {}) {
        const tagIds = [...new Set(entities.flatMap(e => e.tags))];
        const tags = tagIds.length > 0 ? await this.store.libraryKeys(tagIds) : [];
        const keyOf = new Map(tagIds.map((t, i) => [t, shown && tags[i]?.damaged ? undefined : tags[i]?.key]));
        return entities.map(e => normalizeTagIds(e.tags.map(t => keyOf.get(t)).filter(k => k !== undefined)));
    }

    /**
     * @param {StoredEntity[]} entities characters
     * @returns {Promise<Record<string, unknown>[]>} a `damagedItem` for one whose card is broken
     */
    async characterRows(entities) {
        const tagKeys = await this.tagKeys(entities, { shown: true });
        const stats = await this.chatStats(entities.map(e => e.id));
        return Promise.all(entities.map((e, i) => {
            const card = unlessDamaged(() => cardWithBook(e, undefined));
            if (card === null) return this.damagedItem(e.id);
            const values = cardListValues(card);
            /** @type {Record<string, unknown>} */
            const row = { shallow: true, id: String(e.id), avatar: e.key };
            if (values.name !== undefined) row.name = values.name;
            assignThumbnails(row, thumbnailsOf(e, 'avatar'));
            row.lists = listsOf(e);
            row.fav = e.fav;
            row.date_added = e.added;
            if (values.create_date !== undefined) row.create_date = values.create_date;
            Object.assign(row, stats.get(e.id) ?? NO_CHATS);
            row.data_size = e.dataSize ?? 0;
            if (values.tags !== undefined) row.tags = values.tags;
            row.tag_ids = tagKeys[i];
            const { world, ...dataValues } = values.data;
            const avatarCrop = cropOf(e);
            row.data = { ...dataValues, extensions: { fav: e.fav, world, ...(avatarCrop ? { avatar_crop: avatarCrop } : {}) } };
            const allow = e.values.find(v => v.field === FIELD.allow_global_styles);
            if (allow?.json !== undefined) row.allow_global_styles = !!JSON.parse(allow.json);
            return row;
        }));
    }

    /**
     * @param {StoredEntity[]} entities histories
     * @returns {Promise<Record<string, unknown>[]>} `picture`: the `TYPE.userImage` key, or null
     */
    async historyRows(entities) {
        const tagKeys = await this.tagKeys(entities, { shown: true });
        const stats = await this.chatStats(entities.map(e => e.id));
        const pictures = entities.map(e => e.values.find(v => v.field === HISTORY_PICTURE_FIELD)?.text || null);
        const thumbnails = await imageThumbnails(this, TYPE.userImage, pictures.filter(p => p !== null), 'avatar');
        return entities.map((e, i) => {
            const row = {
                id: String(e.id), name: nameOf(e), picture: pictures[i], fav: e.fav, date_added: e.added, tag_ids: tagKeys[i],
                ...(stats.get(e.id) ?? NO_CHATS),
            };
            const shown = pictures[i] === null ? undefined : thumbnails.get(/** @type {string} */ (pictures[i]));
            return shown ? assignThumbnails(row, shown) : row;
        });
    }

    /**
     * What lists show of characters and histories, in the order of `ids`.
     * @param {bigint[]} ids
     * @returns {Promise<(ListRow | null)[]>} null for one that isn't there, or is in the bin
     */
    async rows(ids) {
        return this.rowsOf(await this.entities(ids, listRowValues()));
    }

    /**
     * @typedef {{ type: 'character' | 'history', id: string, fav: boolean, date_added: number, date_last_chat: number,
     *   chat_size: number, item: Record<string, unknown> }} ListRow `item`: a `characterRows` or `historyRows` row, or a
     *   `damagedItem`
     * @param {(StoredEntity | null)[]} entities with `listRowValues`
     * @returns {Promise<(ListRow | null)[]>}
     */
    async rowsOf(entities) {
        const listed = entities.filter(e => e !== null && (e.damaged || (!e.binned && LISTED_TYPES.has(e.type))));
        const whole = /** @type {StoredEntity[]} */ (listed.filter(e => !e?.damaged));
        const ofType = (/** @type {number} */ type) => whole.filter(e => e.type === type);
        /** @type {Map<string, any>} */
        const items = new Map([
            ...await this.characterRows(ofType(TYPE.character)),
            ...await this.historyRows(ofType(TYPE.history)),
            ...await Promise.all(listed.filter(e => e?.damaged).map(e => this.damagedItem(/** @type {StoredEntity} */ (e).id))),
        ].map(item => [String(item.id), item]));
        return entities.map(e => {
            const item = e ? items.get(String(e.id)) : undefined;
            if (!e || !item) return null;
            const type = /** @type {ListRow['type']} */ (item.damaged ? item.type : LISTED_TYPES.get(e.type));
            const { id, date_last_chat = 0, chat_size = 0 } = item;
            const { fav = false, added = 0 } = e.damaged ? {} : e;
            return { type, id, fav, date_added: added, date_last_chat, chat_size, item };
        });
    }

    /**
     * @typedef {{ characters?: boolean, personas?: boolean, histories?: boolean }} Within what to look through; a
     *   character in both lists comes up once
     */

    /**
     * @param {object} params
     * @param {Within} [params.within] default: Characters
     * @param {{ include?: string[], exclude?: string[], mode?: 'and' | 'or' }} [params.tags]
     * @param {boolean} [params.fav]
     * @param {bigint} [params.world] characters whose main lorebook this is
     * @param {Record<string, { min?: number, max?: number }>} [params.ranges]
     * @param {bigint[]} [params.excludeIds]
     * @param {bigint[]} [params.ids]
     * @param {string} [params.sortField]
     * @param {'asc' | 'desc'} [params.sortOrder]
     * @param {number} [params.seed]
     * @param {string} [params.tieSortField]
     * @param {'asc' | 'desc'} [params.tieSortOrder]
     * @param {number} [params.tieSeed]
     * @param {number} [params.offset]
     * @param {number} [params.limit]
     * @param {string} [params.cursor]
     * @param {boolean} [params.includeRows]
     * @param {boolean} [params.includeIds] adds `ids`, reading nothing of the characters themselves
     * @param {boolean} [params.includeTotal]
     * @param {boolean} [params.includeHashes]
     * @param {boolean} [params.includeHidden] adds `hidden`: how many of `within` the query leaves out
     * @param {number} [params.cap]
     * @param {string} [params.search]
     */
    async query(params) {
        const { within = { characters: true }, tags, fav, world, ranges, excludeIds, ids, sortField, sortOrder, seed, tieSortField, tieSortOrder, tieSeed, offset = 0, limit = 500, cursor, includeRows = true, includeIds = false, includeTotal = true, includeHashes = false, includeHidden = false, cap = 20_000, search } = params;
        const clauses = typeof search === 'string' ? searchClauses(search, LIBRARY_LABELS) : [];
        const hiddenOf = async (/** @type {number} */ listedCount) => {
            if (!includeHidden) return {};
            const all = await this.store.libraryPage({ ...within, count: true, limit: 0, cap, sort: { key: SORT_KEYS.name, desc: false } });
            return { hidden: Math.max(0, Number(all.total) - listedCount), approxHidden: !all.totalExact };
        };
        if (Array.isArray(ids) && ids.length === 0) {
            return { ...(includeIds ? { ids: [] } : {}), rows: includeRows ? [] : undefined, hashRows: includeHashes ? [] : undefined, total: includeTotal ? 0 : undefined, approxTotal: false, ...(await hiddenOf(0)) };
        }
        const include = (tags?.include ?? []).filter(Boolean).map(String);
        const exclude = (tags?.exclude ?? []).filter(Boolean).map(String);
        const tagIds = new Map();
        const tagKeys = [...new Set([...include, ...exclude, ...Object.keys(ranges ?? {}).filter(k => k.startsWith('tag:')).map(k => k.slice(4))])];
        const statuses = /** @type {({ id: bigint, state: string, into?: string } | null)[]} */ (tagKeys.length > 0 ? await this.store.tagStatus(tagKeys) : []);
        const intoKeys = [...new Set(statuses.flatMap(s => (s?.state === 'deleted' && s.into !== undefined ? [s.into] : [])))];
        const intoIds = new Map(/** @type {any[]} */ (intoKeys.length > 0 ? await this.store.tagStatus(intoKeys) : []).map((s, i) => [intoKeys[i], s?.id ?? null]));
        statuses.forEach((s, i) => tagIds.set(tagKeys[i], s?.state === 'deleted' ? (s.into === undefined ? null : intoIds.get(s.into) ?? null) : s?.id ?? null));
        const known = (/** @type {string[]} */ keys) => keys.map(k => tagIds.get(k)).filter(t => t !== null && t !== undefined);
        /** @type {Record<string, unknown>} */
        const q = {
            ...within,
            count: includeTotal,
            offset: Math.max(0, Math.trunc(Number(offset) || 0)),
            limit: Math.max(0, Math.trunc(Number(limit) || 0)),
            cap,
        };
        if (typeof fav === 'boolean') q.fav = fav;
        if (include.length > 0) {
            const found = known(include);
            if (tags?.mode === 'or') q.anyTags = found.length > 0 ? found : [0n];
            else q.allTags = found.length === include.length ? found : [0n];
        }
        if (exclude.length > 0) q.noTags = known(exclude);
        if (world !== undefined) q.world = world;
        if (Array.isArray(ids)) q.ids = ids;
        if (Array.isArray(excludeIds) && excludeIds.length > 0) q.notIds = excludeIds;
        if (ranges) {
            q.ranges = Object.entries(ranges).map(([field, b]) => ({
                field: field.startsWith('tag:') ? (tagIds.get(field.slice(4)) ?? 0n) : field,
                ...(typeof b.min === 'number' ? { min: b.min } : {}),
                ...(typeof b.max === 'number' ? { max: b.max } : {}),
            }));
        }
        const relevance = clauses.length > 0 && sortField === 'search';
        q.sort = relevance ? listSort(tieSortField, tieSortOrder, tieSeed) : listSort(sortField, sortOrder, seed);
        const order = Buffer.from(JSON.stringify(q.sort)).toString('base64url');
        if (typeof cursor === 'string' && cursor.startsWith('e')) {
            const dot = cursor.indexOf('.');
            if (relevance || dot === -1 || cursor.slice(1, dot) !== order) return 'invalid-cursor';
            q.cursor = Buffer.from(cursor.slice(dot + 1), 'base64url');
        } else if (typeof cursor === 'string' && /^[stb]/.test(cursor) && !relevance) {
            return 'invalid-cursor';
        }
        let page;
        if (clauses.length > 0) {
            const after = relevance && typeof cursor === 'string' ? parseRelevanceCursor(cursor, order) : null;
            if (after === 'invalid') return 'invalid-cursor';
            let s;
            try {
                s = await this.store.librarySearch({ ...q, clauses, relevance, ...(after ? { after } : {}) });
            } catch (err) {
                if (after && /^invalid cursor/.test(String(/** @type {any} */ (err)?.message))) return 'invalid-cursor';
                throw err;
            }
            const relevanceCursor = relevance && s.more && s.next ? relevanceCursorOf(s.next, order) : undefined;
            page = { ...s, cursor: relevance ? undefined : s.cursor, relevanceCursor, more: relevance ? false : s.more };
        } else {
            page = await this.store.libraryPage(q);
        }
        const out = {
            ...(includeIds ? { ids: page.ids.map(String) } : {}),
            total: includeTotal ? page.total : undefined,
            approxTotal: includeTotal ? !page.totalExact : false,
            ...(page.cursor ? { cursor: `e${order}.${page.cursor.toString('base64url')}` } : {}),
            ...(page.relevanceCursor ? { cursor: page.relevanceCursor } : {}),
            ...(page.more ? { more: true } : {}),
        };
        if (includeHashes) {
            const hashRows = await this.hashRows(page.ids);
            return { ...out, rows: undefined, hashRows, ...(await hiddenOf(hashRows.length)) };
        }
        if (!includeRows) return { ...out, rows: undefined, hashRows: undefined, ...(await hiddenOf(0)) };
        const rows = (await this.rows(page.ids)).filter(r => r !== null);
        return { ...out, hashRows: undefined, rows, ...(await hiddenOf(rows.length)) };
    }

    /**
     * What tells whether a page still has a character or history as it is.
     * @typedef {{ id: string, type: 'character' | 'history', date_added: number, create_date: number | null, date_last_chat: number,
     *   chat_size: number, data_size: number, version: number, tagIdsHash: number }} HashRow
     * @param {bigint[]} ids
     * @returns {Promise<HashRow[]>}
     */
    async hashRows(ids) {
        const listed = /** @type {StoredEntity[]} */ ((await this.entities(ids, NO_VALUES)).filter(e => e !== null));
        const whole = listed.filter(e => !e.damaged);
        const tagKeys = new Map((await this.tagKeys(whole, { shown: true })).map((t, i) => [whole[i].id, t]));
        const stats = await this.chatStats(listed.map(e => e.id));
        return Promise.all(listed.map(async e => {
            const chats = stats.get(e.id) ?? NO_CHATS;
            if (e.damaged) {
                const { id, type } = await this.damagedItem(e.id);
                return { id, type, date_added: 0, create_date: null, ...chats, data_size: 0, version: 0, tagIdsHash: 0 };
            }
            const history = e.type === TYPE.history;
            return {
                id: String(e.id),
                type: history ? 'history' : 'character',
                date_added: e.added,
                create_date: history ? e.added : e.createMs ?? null,
                ...chats,
                data_size: e.dataSize ?? 0,
                version: Number(e.link && e.link.version > e.version ? e.link.version : e.version),
                tagIdsHash: groupDigestTagIdsHash({ tag_ids: tagKeys.get(e.id) ?? [] }) >>> 0,
            };
        }));
    }
}
