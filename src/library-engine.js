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
    basedOn, historyWrites, itemField, pushAll, storedValues, valueRecords, withoutNameStyle, withoutStatements, withoutTagUses,
} from './entity-values.js';
import { GREETING_LIST, collapseGreetings, removedGreetings, greetingModelOf, greetingRecords, greetingTextsOf, hasSameGreetings, matchedGreetings } from './greeting-items.js';
import { SPACE, actorIds } from './actor-ids.js';
import { LINKS, characterLinks, linkList, linkListRecords } from './character-links.js';
import { FIELD, HASH, NAME_STYLE_FIELD, NAME_HISTORY, STATEMENT_PREFIX, TAG_KEY_PREFIX, TAG_ORDER_FIELD, TAG_USES_FIELD, TYPE, renameItem, renamesOf } from './library-codes.js';
import { assignThumbnails, cropOf, thumbnailsOf } from './thumbnail-urls.js';
import { imageThumbnails, userImageKey } from './image-entities.js';
import { committing } from './action-memory.js';
import { avatarRefString } from './avatar-refs.js';
import { damagedId, readableOf } from './damaged.js';
import { bookKey } from './world-info-keys.js';
import { wellFormed } from './well-formed.js';
import { LIBRARY_LABELS, cursorWeights, cursorWeightsOf, searchClauses } from './search-clauses.js';
import { SLOT, WorldInfoEngine, isEntryList } from './world-info-engine.js';
import { wrote } from '../engine/reads.js';
import { changing } from '../engine/changes.js';
import { groupDigestContentHash, groupDigestFavHash, groupDigestTagIdsHash, normalizeFav, normalizeTagIds, tagNameKey } from '../public/scripts/hash-utils.js';

export { FIELD, HASH, TAG_KEY_PREFIX, TYPE, textEdit, wtf8Length, itemField, valueRecords };

/** @typedef {import('./entity-values.js').StoredEntity} StoredEntity */

export const LIST = Object.freeze({ alternate_greetings: 0, group_only_greetings: 1, tags: 2, nameHistory: NAME_HISTORY, links: LINKS });

export const GROUP_FIELD = Object.freeze({
    name: 1,
    avatar_url: 50,
    allow_self_responses: 51,
    activation_strategy: 52,
    generation_mode: 53,
    auto_mode_delay: 54,
    generation_mode_join_prefix: 55,
    generation_mode_join_suffix: 56,
    /** Retired Visual Novel `hideMutedSprites`; kept so stored groups decode. Never reuse 57. */
    retiredHideMutedSprites: 57,
});

export const GROUP_LIST = Object.freeze({ members: 3, disabled_members: 4 });

const GROUP_KEY_PREFIX = 'group:';

const GROUP_READ_KEYS = new Set(['id', 'thing', 'fav', 'tag_ids', 'date_added', 'create_date', 'date_last_chat', 'chat_size', 'chat_id', 'chats']);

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
            `${EXTENSION_PREFIX}world`, `${EXTENSION_PREFIX}avatar_crop`, ...LIST_EXTRA_PATHS,
        ],
        lists: [LIST.tags],
    };
}

const NO_VALUES = Object.freeze({ fields: [], lists: [] });

const THUMBNAIL_FIELDS = Object.freeze(['member_thumbnails', 'member_thumbnails_still', 'avatar_thumbnail', 'avatar_thumbnail_still']);

const COLLAGE_MEMBERS = 4;

/**
 * Members shown in a group's avatar collage.
 * @param {Record<string, any>} group
 * @returns {string[]}
 */
const collageMembers = group => (Array.isArray(group.members) ? group.members.filter(m => typeof m === 'string').slice(0, COLLAGE_MEMBERS) : []);

/**
 * Image keys a group's `avatar_url` may be stored under: raw and URI-decoded.
 * @param {Record<string, any>} group
 * @returns {string[]}
 */
function groupAvatarKeys(group) {
    if (typeof group.avatar_url !== 'string' || !group.avatar_url) return [];
    const key = userImageKey(group.avatar_url);
    try {
        return [...new Set([key, decodeURIComponent(key)])];
    } catch {
        return [key];
    }
}

// Change-feed type name per entity type; characters have none.
const FEED_TYPE = new Map([[TYPE.character, undefined], [TYPE.group, 'group'], [TYPE.persona, 'persona']]);

const FEED_GROUP_PAGE = 500;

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
 * @returns {object}
 */
function cardWithBook(entity, book) {
    const parts = cardParts(entity);
    if (book !== undefined) parts.extra.push({ path: CHARACTER_BOOK_PATH, value: JSON.stringify(book) });
    return assembleCard(parts);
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
            if (field.startsWith(STATEMENT_PREFIX) || field === NAME_STYLE_FIELD || field === TAG_USES_FIELD || field === TAG_ORDER_FIELD) continue;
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
    if (parts.columns.world === undefined && entity.link) parts.columns.world = entity.link.key;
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

const GROUP_CODE_NAMES = new Map(Object.entries(GROUP_FIELD).map(([k, v]) => [v, k]));
const GROUP_LIST_NAMES = new Map(Object.entries(GROUP_LIST).map(([k, v]) => [v, k]));

/**
 * @param {Record<string, unknown>} group
 * @returns {{ values: Map<number | string, { text?: string, json?: string }>, lists: Map<number, string[]> }}
 */
export function groupValues(group) {
    /** @type {Map<number | string, { text?: string, json?: string }>} */
    const values = new Map();
    /** @type {Map<number, string[]>} */
    const lists = new Map();
    for (const [key, value] of Object.entries(group)) {
        if (value === undefined || GROUP_READ_KEYS.has(key)) continue;
        const list = Object.hasOwn(GROUP_LIST, key) ? GROUP_LIST[/** @type {keyof typeof GROUP_LIST} */ (key)] : undefined;
        if (list !== undefined && Array.isArray(value) && value.length > 0 && value.every(v => typeof v === 'string')) {
            lists.set(list, value);
            continue;
        }
        const field = Object.hasOwn(GROUP_FIELD, key) ? GROUP_FIELD[/** @type {keyof typeof GROUP_FIELD} */ (key)] : GROUP_KEY_PREFIX + key;
        values.set(field, typeof value === 'string' ? { text: value } : { json: JSON.stringify(value) });
    }
    return { values, lists };
}

/**
 * @param {bigint} id
 * @param {StoredEntity | null} stored
 * @param {Record<string, unknown>} group
 */
function groupRecords(id, stored, group) {
    const records = [];
    const fav = normalizeFav(group.fav);
    if (stored ? stored.fav !== fav : fav) records.push({ kind: 'fav', entity: id, fav });
    records.push(...valueRecords(id, withoutNameStyle(withoutStatements(stored)), groupValues(group)));
    return records;
}

/**
 * @param {StoredEntity} entity
 * @returns {Record<string, unknown>}
 */
export function groupObject(entity) {
    const { values, lists } = storedValues(entity);
    /** @type {Record<string, unknown>} */
    const group = { id: entity.key };
    const set = (/** @type {string} */ key, /** @type {unknown} */ value) => Object.defineProperty(group, key, { value, enumerable: true, writable: true, configurable: true });
    for (const [field, v] of values) {
        const key = typeof field === 'number' ? GROUP_CODE_NAMES.get(field) : field.startsWith(GROUP_KEY_PREFIX) ? field.slice(GROUP_KEY_PREFIX.length) : undefined;
        if (key !== undefined) set(key, v.text !== undefined ? v.text : JSON.parse(/** @type {string} */ (v.json)));
    }
    for (const [list, texts] of lists) {
        const key = GROUP_LIST_NAMES.get(list);
        if (key !== undefined) set(key, texts);
    }
    return group;
}

/** @typedef {Awaited<ReturnType<LibraryEngine['damagedItem']>>} DamagedListItem */

/**
 * @param {DamagedListItem} item
 * @param {{ date_last_chat: number, chat_size: number }} stats
 */
function damagedRow(item, stats) {
    return { type: item.id === undefined ? 'character' : 'group', id: item.id ?? item.avatar, fav: false, date_added: 0, ...stats, item };
}

/**
 * @param {DamagedListItem} item
 * @param {{ date_last_chat: number, chat_size: number }} stats
 */
function damagedHashRow(item, stats) {
    const isGroup = item.id !== undefined;
    return {
        id: item.id ?? item.avatar, isGroup, chat: null, date_added: 0, create_date: null, ...stats, data_size: 0,
        version: isGroup ? null : 0, favHash: 0, tagIdsHash: 0, contentHash: 0,
    };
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
     * @param {import('./users.js').UserDirectoryList} directories
     * @param {string} avatar
     * @param {string} cardJson
     * @param {object} [options]
     * @param {string | null} [options.contentHash]
     * @param {string | null} [options.avatarIdentityHash] null: no image; omitted: keep the stored hash
     * @param {string | null} [options.animatedHash] null: not animated; omitted: keep the stored hash
     * @param {number} [options.dateAdded]
     * @param {boolean} [options.fav]
     * @param {{ from: string, pastChats: boolean, at?: number }} [options.renamed]
     * @param {bigint[]} [options.tags]
     * @param {import('./greeting-items.js').GreetingModel} [options.greetings] the card's greetings with ids, in card order
     * @returns {Promise<{ id: bigint, records: number, unreachableLoops: import('./world-info-engine.js').UnreachableLoop[], dropped: string[] }>} `dropped`: duplicate greeting texts removed from the card
     */
    writeCard(directories, avatar, cardJson, { contentHash = null, avatarIdentityHash, animatedHash, dateAdded = Date.now(), fav, renamed, tags = [], greetings } = {}) {
        return this.serialized(TYPE.character, avatar, async () => {
            const { card, dropped } = collapseGreetings(wellFormed(JSON.parse(cardJson)));
            const stored = await this.entity(TYPE.character, avatar);
            const records = [];
            const id = stored ? stored.id : await this.newId(ownerKeyOf(avatar), records);
            const based = stored ?? (await this.entities([id]))[0];
            if (!stored) {
                const seeded = fav ?? normalizeFav(card?.fav ?? card?.data?.extensions?.fav);
                if (seeded) records.push({ kind: 'fav', entity: id, fav: true });
            }
            const parts = splitCard(card);
            const bookAt = parts.extra.findIndex(x => x.path === 'data:character_book');
            const book = bookAt === -1 ? undefined : JSON.parse(/** @type {string} */ (parts.extra[bookAt].value));
            if (isEntryList(book)) parts.extra.splice(bookAt, 1);
            pushAll(records, (await this.books.ownedRecords(id, SLOT.characterBook, isEntryList(book) ? book : undefined)));
            const next = cardValues(parts);
            const storedLists = stored ? storedValues(stored).lists : new Map();
            const kept = storedLists.get(NAME_HISTORY) ?? [];
            const history = renamed ? renamedHistory(kept, renamed) : kept;
            if (history.length > 0) next.lists.set(NAME_HISTORY, history);
            if (storedLists.has(LIST.links)) next.lists.set(LIST.links, storedLists.get(LIST.links));
            const world = next.values.get(FIELD.world)?.text;
            const linkKey = world ? bookKey(world) : '';
            if (linkKey && world === linkKey) next.values.delete(FIELD.world);
            const written = greetingTextsOf(parts);
            const model = greetings ?? matchedGreetings(greetingModelOf(stored), written);
            if (model.greetings.length !== written.texts.length || model.greetings.some((g, i) => g.text !== written.texts[i]) || (model.defaultId === null) !== (written.defaultIndex === null)) {
                throw new Error(`writeCard(): the greetings given for ${avatar} aren't the card's`);
            }
            if (hasSameGreetings(model)) throw new Error(`writeCard(): the greetings given for ${avatar} have the same text twice`);
            const byId = greetingRecords(id, stored, model);
            next.lists.delete(GREETING_LIST);
            for (const [field, value] of byId.values) next.values.set(field, value);
            records.push(...basedOn(based, valueRecords(id, withoutGreetingItems(withoutTagUses(withoutNameStyle(withoutStatements(stored)))), next)));
            records.push(...basedOn(based, byId.records));
            for (const greeting of removedGreetings(stored, model)) {
                if (await this.store.chatQuery('draft', { tree: id, greeting }) !== null) records.push({ kind: 'draftValue', tree: id, greeting, text: '' });
            }
            const { getCharaCardV2 } = await import('./character-card-normalize.js');
            const normalized = getCharaCardV2(structuredClone(card), false);
            const size = calculateDataSize(normalized.data ?? {});
            if (stored?.dataSize !== size) records.push(...basedOn(based, [{ kind: 'dataSize', entity: id, size }]));
            const ms = parseCreateDateToEpochMs(normalized.create_date);
            if (!stored || (stored.createMs ?? null) !== ms) records.push(...basedOn(based, [{ kind: 'createDate', entity: id, ...(ms === null ? {} : { ms }) }]));
            const hashes = [[HASH.identity, computeContentIdentityHash(card)], [HASH.content, contentHash]];
            for (const [which, hex] of hashes) {
                if (hex === null) continue;
                const had = stored?.hashes.find(h => h.which === which);
                if (had && had.hash.toString('hex') === hex) continue;
                records.push(...basedOn(based, [{ kind: 'cardHash', entity: id, which, hash: Buffer.from(hex, 'hex') }]));
            }
            for (const [which, hex] of [[HASH.avatarIdentity, avatarIdentityHash], [HASH.animated, animatedHash]]) {
                if (hex === undefined) continue;
                const had = stored?.hashes.find(h => h.which === which);
                if ((had ? had.hash.toString('hex') : null) === hex) continue;
                records.push(...basedOn(based, [hex === null
                    ? { kind: 'cardHash', entity: id, which }
                    : { kind: 'cardHash', entity: id, which, hash: Buffer.from(hex, 'hex') }]));
            }
            records.push(...this.tags.addRecords(stored ?? { id, tags: [] }, tags));
            if (!stored) records.push({ kind: 'entityCreate', entity: id, type: TYPE.character, key: avatar, added: dateAdded });
            const commit = async () => {
                records.push(...(await this.linkRecords(id, stored, linkKey)));
                if (records.length === 0) return;
                if (this.batches > 0) await this.cardCommits.commit(records);
                else await this.store.commit(records);
            };
            if (linkKey) await this.serialized(TYPE.book, linkKey, commit);
            else await commit();
            const [embeddedBook] = this.batches > 0 ? [null] : await this.ids(TYPE.ownedBook, [`${id}:${SLOT.characterBook}`]);
            const unreachableLoops = embeddedBook === null ? [] : await this.books.unreachableLoops(embeddedBook, records);
            return { id, records: records.length, unreachableLoops, dropped };
        });
    }

    /**
     * @param {bigint} id
     * @param {StoredEntity | null} stored
     * @param {string} key
     * @returns {Promise<object[]>}
     */
    async linkRecords(id, stored, key) {
        const { items, extras } = characterLinks(stored);
        if (!key) return linkListRecords(id, items, linkList(null, extras));
        if (stored?.link?.key === key) return [];
        const records = [];
        let [book] = await this.ids(TYPE.book, [key]);
        if (book === null) {
            book = this.nextId++;
            records.push({ kind: 'entityCreate', entity: book, type: TYPE.book, key, added: Date.now() });
        }
        pushAll(records, linkListRecords(id, items, linkList(book, extras)));
        return records;
    }

    /**
     * @param {bigint[]} books
     * @returns {Promise<Map<bigint, string | null>>}
     */
    async bookNames(books) {
        const distinct = [...new Set(books)];
        const found = distinct.length ? await this.store.worldQuery('resolved', { ids: distinct }) : [];
        return new Map(distinct.map((b, i) => [b, found[i]?.key ?? null]));
    }

    /**
     * Distinct names of `extras`, excluding any that resolve to `main`.
     * @param {bigint | null} main
     * @param {bigint[]} extras
     * @returns {Promise<string[]>}
     */
    async extraNames(main, extras) {
        const names = await this.bookNames(main === null ? extras : [main, ...extras]);
        const seen = new Set(main === null ? [] : [names.get(main)]);
        /** @type {string[]} */
        const out = [];
        for (const b of extras) {
            const name = names.get(b);
            if (typeof name !== 'string' || seen.has(name)) continue;
            seen.add(name);
            out.push(name);
        }
        return out;
    }

    /**
     * @param {StoredEntity} e
     * @returns {Promise<string[]>}
     */
    extraBooksOf(e) {
        const { main, extras } = characterLinks(e);
        return this.extraNames(main, extras);
    }

    /**
     * @param {string} avatar
     * @returns {Promise<string[]>}
     */
    async extraBookNames(avatar) {
        const [id] = await this.ids(TYPE.character, [avatar]);
        const [e] = await this.entities([id], { fields: [], lists: [LIST.links] });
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
     * @param {string} avatar
     * @param {'add' | 'remove' | 'set'} op
     * @param {string[]} names
     * @returns {Promise<string[] | null>}
     */
    extraLinks(avatar, op, names) {
        return this.serialized(TYPE.character, avatar, async () => {
            const stored = await this.entity(TYPE.character, avatar);
            if (!stored) return null;
            const { items, main, extras } = characterLinks(stored);
            const namesByBook = await this.bookNames(main === null ? extras : [main, ...extras]);
            const keys = [...new Set(names.map(n => bookKey(n)))];
            const ids = await this.ids(TYPE.book, keys);
            const byKey = new Map(keys.map((k, i) => [k, ids[i]]));
            const nameOf = (/** @type {bigint} */ b) => namesByBook.get(b) ?? null;
            const mainName = main === null ? null : nameOf(main);
            /** @type {(bigint | null | undefined)[]} */
            let rest;
            if (op === 'remove') {
                rest = extras.filter(b => !keys.includes(/** @type {string} */ (nameOf(b))));
            } else if (op === 'set') {
                const keptByName = new Map(extras.filter(b => keys.includes(/** @type {string} */ (nameOf(b)))).map(b => [nameOf(b), b]));
                rest = keys.filter(k => k !== mainName).map(k => keptByName.get(k) ?? byKey.get(k));
            } else {
                const there = new Set([mainName, ...extras.map(nameOf)]);
                rest = [...extras, ...keys.filter(k => !there.has(k)).map(k => byKey.get(k))];
            }
            const kept = /** @type {bigint[]} */ (rest.filter(b => b !== null && b !== undefined));
            const after = linkList(main, kept);
            const records = linkListRecords(stored.id, items, after);
            if (records.length > 0) await this.store.commit(records);
            return this.extraNames(main, kept);
        });
    }

    /**
     * @param {Record<string, unknown> & { id: string }} group
     * @param {object} [options]
     * @param {number} [options.dateAdded]
     * @returns {Promise<{ id: bigint, records: number }>}
     */
    writeGroup(group, { dateAdded = Date.now() } = {}) {
        const key = String(group.id);
        return this.serialized(TYPE.group, key, async () => {
            const stored = await this.entity(TYPE.group, key);
            const records = [];
            const id = stored ? stored.id : await this.newId(key, records);
            const based = stored ?? (await this.entities([id]))[0];
            records.push(...basedOn(based, groupRecords(id, stored, group)));
            if (!stored) records.push({ kind: 'entityCreate', entity: id, type: TYPE.group, key, added: dateAdded });
            if (records.length > 0) await this.store.commit(records);
            return { id, records: records.length };
        });
    }

    /**
     * @param {string} key
     * @param {(group: Record<string, any>) => void} change
     * @returns {Promise<boolean>}
     */
    updateGroup(key, change) {
        return this.serialized(TYPE.group, key, async () => {
            const stored = await this.entity(TYPE.group, key);
            if (!stored) return false;
            const group = { ...groupObject(stored), fav: stored.fav };
            change(group);
            const records = groupRecords(stored.id, stored, { ...group, id: key });
            if (records.length > 0) await this.store.commit(records);
            return true;
        });
    }

    /**
     * Reuses the id of `ownerKey`'s orphaned tree (pushing its delete onto `records`), else allocates a new id.
     * @param {string} ownerKey
     * @param {object[]} records
     * @returns {Promise<bigint>}
     */
    async newId(ownerKey, records) {
        const [tree] = await this.ids(TYPE.tree, [ownerKey]);
        if (tree === null) return this.nextId++;
        records.push({ kind: 'entityDelete', entity: tree });
        return tree;
    }

    /**
     * What a page shows for a damaged character or group. One whose type can't be read either is given as a character.
     * @param {bigint} id
     * @returns {Promise<{ damaged: true, name: string, thing: string, avatar?: string, id?: string }>} `avatar` for a
     *   character and `id` for a group is its key, or a `damagedId` if that can't be read
     */
    async damagedItem(id) {
        const { type, key, name } = await readableOf(this.store, id);
        return { damaged: true, name: name ?? '', thing: String(id), [type === TYPE.group ? 'id' : 'avatar']: key ?? damagedId(id) };
    }

    /**
     * @param {string[]} keys
     * @param {{ shown?: boolean }} [o] `shown`: a damaged group is given as its `damagedItem` instead of throwing
     * @returns {Promise<(Record<string, unknown> | null)[]>}
     */
    async groups(keys, { shown = false } = {}) {
        const entities = await this.entities(await this.ids(TYPE.group, keys));
        const readable = /** @type {StoredEntity[]} */ (entities.filter(e => e !== null && !(shown && e.damaged)));
        const tagKeys = await this.tagKeys(readable, { shown });
        const groups = new Map(readable.map((e, i) => [e.id, { ...groupObject(e), id: e.key, thing: String(e.id), fav: e.fav, tag_ids: tagKeys[i] }]));
        await this.withMembersByAvatar([...groups.values()]);
        await this.withMemberThumbnails([...groups.values()]);
        return Promise.all(entities.map(e => (e === null ? null : groups.get(e.id) ?? this.damagedItem(e.id))));
    }

    /**
     * Older upstream groups list members by character name; resolve those to avatars by exact name match on read,
     * without rewriting the stored group.
     * @param {Record<string, any>[]} groups
     */
    async withMembersByAvatar(groups) {
        const listed = (/** @type {unknown} */ m) => (Array.isArray(m) ? m.filter(x => typeof x === 'string') : []);
        const entries = [...new Set(groups.flatMap(g => [...listed(g.members), ...listed(g.disabled_members)]))];
        if (!entries.length) return;
        const ids = await this.ids(TYPE.character, entries);
        /** @type {Map<string, string>} */
        const byName = new Map();
        for (const [i, entry] of entries.entries()) {
            if (ids[i] !== null) continue;
            const [avatar] = (await this.findCharacters({ name: entry, allowAvatar: false, insensitive: false })).ids;
            if (avatar !== undefined) byName.set(entry, avatar);
        }
        if (!byName.size) return;
        const resolve = (/** @type {unknown} */ m) => (Array.isArray(m) ? m.map(x => (typeof x === 'string' ? byName.get(x) ?? x : x)) : m);
        for (const g of groups) {
            g.members = resolve(g.members);
            if ('disabled_members' in g) g.disabled_members = resolve(g.disabled_members);
        }
    }

    /**
     * Gives each folder row the first characters it holds in the list's sort as `members`, so its picture is a
     * collage built as a group's (`withMemberThumbnails`). One store read for all folders.
     * @param {Record<string, any>[]} folders rows with `id`, a tag key
     * @param {{ sortField?: string, sortOrder?: 'asc' | 'desc', seed?: number }} sort
     */
    async withFolderMembers(folders, { sortField, sortOrder, seed }) {
        if (folders.length === 0) return folders;
        // Tag ids as `query()` resolves them: a tag merged away stands for the tag it went into.
        const statuses = /** @type {({ id: bigint, state: string, into?: string } | null)[]} */ (await this.store.tagStatus(folders.map(f => String(f.id))));
        const intoKeys = [...new Set(statuses.flatMap(s => (s?.state === 'deleted' && s.into !== undefined ? [s.into] : [])))];
        const intoIds = new Map(/** @type {any[]} */ (intoKeys.length > 0 ? await this.store.tagStatus(intoKeys) : []).map((s, i) => [intoKeys[i], s?.id ?? 0n]));
        const tagIds = statuses.map(s => (!s ? 0n : s.state !== 'deleted' ? s.id : s.into === undefined ? 0n : intoIds.get(s.into) ?? 0n));
        const sort = listSort(sortField, sortOrder, seed);
        const pages = await this.store.libraryPages(tagIds.map(id => ({
            characters: true, groups: false, count: false, offset: 0, limit: COLLAGE_MEMBERS, cap: 0, sort, allTags: [id],
        })));
        const ids = pages.flatMap(p => p.ids);
        const keyOf = new Map((await this.entities(ids, NO_VALUES)).flatMap(e => (e && !e.damaged ? [[e.id, e.key]] : [])));
        folders.forEach((f, i) => { f.members = pages[i].ids.flatMap(id => keyOf.get(id) ?? []); });
        return this.withMemberThumbnails(folders);
    }

    /**
     * @param {Record<string, any>[]} groups
     */
    async withMemberThumbnails(groups) {
        const listedMembers = collageMembers;
        const members = [...new Set(groups.flatMap(listedMembers))];
        const found = members.length ? await this.entities(await this.ids(TYPE.character, members), { fields: [`${EXTENSION_PREFIX}avatar_crop`], lists: [] }) : [];
        const thumbnailsOfMember = new Map(members.map((m, i) => [m, thumbnailsOf(found[i], 'avatar')]));
        const avatars = groups.map(g => groupAvatarKeys(g)[0] ?? null);
        const decodedAvatars = groups.map(g => groupAvatarKeys(g).at(-1) ?? null);
        const avatarThumbnails = await imageThumbnails(this, TYPE.userImage, /** @type {string[]} */ ([...avatars, ...decodedAvatars].filter(Boolean)), 'avatar');
        for (const [i, g] of groups.entries()) {
            const decoded = decodedAvatars[i] === null ? undefined : avatarThumbnails.get(decodedAvatars[i]);
            const own = decoded?.thumbnail ? decoded : avatars[i] === null ? undefined : avatarThumbnails.get(avatars[i]);
            if (own?.thumbnail) assignThumbnails(g, own, 'avatar_thumbnail');
            else assignThumbnails(g, { thumbnail: null, thumbnail_still: null }, 'avatar_thumbnail');
        }
        for (const g of groups) {
            g.member_thumbnails = Object.fromEntries(listedMembers(g).map(m => [m, thumbnailsOfMember.get(m)?.thumbnail ?? null]));
            const stills = listedMembers(g).flatMap(m => (thumbnailsOfMember.get(m)?.thumbnail_still ? [[m, thumbnailsOfMember.get(m)?.thumbnail_still]] : []));
            if (stills.length) g.member_thumbnails_still = Object.fromEntries(stills);
            else delete g.member_thumbnails_still;
        }
        return groups;
    }

    /**
     * @param {number} sinceSeq
     * @param {number} limit
     * @param {{ revisions?: boolean }} [options]
     * @returns {Promise<{ seq: number, changes: { id: string, op: 'upsert' | 'delete', fields?: null, type?: 'group' }[], truncated: false, hasMore: boolean }>}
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
     * Change feed entries: a record is reported when it, or anything it displays, changed. Each record appears once, in
     * its latest state.
     * @param {{ pos: bigint, id: bigint, deletedEntity: { kind: number, key: string } | null }[]} entries
     * @param {{ revisions?: boolean }} [options]
     * @returns {Promise<{ id: string, op: 'upsert' | 'delete', fields?: null, type?: 'group' | 'persona', revision?: string }[]>}
     */
    async feedOf(entries, { revisions = false } = {}) {
        const live = entries.filter(e => e.deletedEntity === null);
        const keys = live.length ? await this.store.libraryKeys(live.map(e => e.id)) : [];
        const keyOf = new Map(live.map((e, i) => [e.id, keys[i]]));
        const changed = entries.flatMap(e => {
            if (e.deletedEntity !== null) return [{ type: e.deletedEntity.kind, key: e.deletedEntity.key, deleted: true, pos: e.pos }];
            const k = keyOf.get(e.id);
            return k ? [{ type: k.type, key: k.key, deleted: false, pos: e.pos }] : [];
        });
        const displayers = await this.displayersOf(changed);
        /** @type {Map<string, { id: string, op: 'upsert' | 'delete', fields?: null, type?: 'group' | 'persona', revision?: string }>} */
        const feed = new Map();
        const put = (/** @type {number} */ type, /** @type {string} */ id, /** @type {boolean} */ deleted, /** @type {bigint | null} */ pos) => {
            const named = FEED_TYPE.get(type);
            const change = { id, op: deleted ? /** @type {const} */ ('delete') : /** @type {const} */ ('upsert'), ...(named ? { type: named } : {}) };
            if (type === TYPE.character && !deleted) Object.assign(change, { fields: null }, revisions && pos !== null ? { revision: String(pos) } : {});
            const at = `${type}:${id}`;
            feed.delete(at);
            feed.set(at, change);
        };
        for (const c of changed) {
            if (FEED_TYPE.has(c.type)) put(c.type, c.key, c.deleted, c.pos);
            for (const shown of displayers.get(`${c.type}:${c.key}`) ?? []) put(shown.type, shown.key, false, null);
        }
        return [...feed.values()];
    }

    /**
     * For each of `changed`, the records displaying it: groups whose avatar or collage shows it, and the persona whose
     * image it is.
     * @param {{ type: number, key: string }[]} changed
     * @returns {Promise<Map<string, { type: number, key: string }[]>>} keyed by `type:key` of the changed record
     */
    async displayersOf(changed) {
        /** @type {Map<string, { type: number, key: string }[]>} */
        const displayers = new Map();
        const add = (/** @type {number} */ type, /** @type {string} */ key, /** @type {{ type: number, key: string }} */ shown) => {
            const at = `${type}:${key}`;
            if (!displayers.has(at)) displayers.set(at, []);
            displayers.get(at)?.push(shown);
        };
        for (const c of changed) if (c.type === TYPE.personaImage) add(c.type, c.key, { type: TYPE.persona, key: c.key });
        const shownByGroups = new Set(changed.filter(c => c.type === TYPE.character || c.type === TYPE.userImage).map(c => `${c.type}:${c.key}`));
        if (shownByGroups.size === 0) return displayers;
        for (const group of await this.allGroups()) {
            const shows = [...collageMembers(group).map(m => `${TYPE.character}:${m}`), ...groupAvatarKeys(group).map(k => `${TYPE.userImage}:${k}`)];
            for (const at of new Set(shows)) if (shownByGroups.has(at)) {
                const [type, ...key] = at.split(':');
                add(Number(type), key.join(':'), { type: TYPE.group, key: String(group.id) });
            }
        }
        return displayers;
    }

    /**
     * Every group's avatar and members, with members resolved to avatars.
     * @returns {Promise<Record<string, any>[]>}
     */
    async allGroups() {
        /** @type {Record<string, any>[]} */
        const groups = [];
        /** @type {string | null} */
        let after = null;
        for (;;) {
            const { entities, more } = await this.store.libraryOfType(TYPE.group, after, FEED_GROUP_PAGE);
            const stored = await this.entities(entities.map((/** @type {{ id: bigint }} */ e) => e.id), { fields: [GROUP_FIELD.avatar_url], lists: [GROUP_LIST.members] });
            for (const e of stored) if (e) groups.push(groupObject(e));
            if (!more || entities.length === 0) break;
            after = entities[entities.length - 1].key;
        }
        await this.withMembersByAvatar(groups);
        return groups;
    }

    /**
     * @returns {Promise<number>}
     */
    async changesEnd() {
        return Number((await this.store.chatQuery('entityChanges', { after: 0n, limit: 0 })).end);
    }

    /**
     * @param {{ name?: string | null, allowAvatar?: boolean, insensitive?: boolean, tags?: string[] | null }} q
     * @returns {Promise<{ ids: string[], capped: boolean }>}
     */
    async findCharacters({ name = null, allowAvatar = true, insensitive = true, tags = null }) {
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
            for (const avatar of isCharacterFilename(name) ? [name] : [name, ...characterImageExtensions.map(ext => `${name}.${ext}`)]) {
                const [id] = await this.ids(TYPE.character, [avatar]);
                if (id !== null && (await withTags([id])).length > 0) return { ids: [avatar], capped: false };
            }
        }
        if (hasName) {
            const nameKey = tagNameKey(name);
            const candidates = await this.store.chatQuery('libraryNamed', { type: TYPE.character, name, limit: FIND_WORK_CAP + 1 });
            const capped = candidates.length > FIND_WORK_CAP;
            const firstCandidates = candidates.slice(0, FIND_WORK_CAP);
            const entities = await this.entities(firstCandidates.map((/** @type {any} */ c) => c.id), { fields: [FIELD.name], lists: [] });
            const named = entities.filter(e => {
                if (!e) return false;
                const v = e.values.find(x => x.field === FIELD.name);
                const candidate = v === undefined ? '' : String(v.text !== undefined ? v.text : JSON.parse(/** @type {string} */ (v.json)));
                return insensitive && candidate !== '' ? tagNameKey(candidate) === nameKey : candidate === name;
            }).map(e => /** @type {StoredEntity} */ (e));
            const kept = new Set(await withTags(named.map(e => e.id)));
            const found = named.filter(e => kept.has(e.id)).map(e => e.key).sort();
            return { ids: found.slice(0, 2), capped: capped && found.length < 2 };
        }
        const page = await this.query({ tags: tagNames ? { include: tagKeys } : undefined, sortField: 'name', sortOrder: 'asc', limit: FIND_WORK_CAP, includeRows: false, includeHashes: true, groupsOnly: false, includeGroups: false });
        const found = /** @type {{ id: string }[]} */ (page.hashRows).map(r => r.id).sort();
        return { ids: found.slice(0, 2), capped: Boolean(page.more) && found.length < 2 };
    }

    /**
     * @param {string} name
     * @returns {Promise<string[]>}
     */
    async findGroups(name) {
        const key = tagNameKey(String(name));
        const candidates = await this.store.chatQuery('libraryNamed', { type: TYPE.group, name: String(name), limit: FIND_WORK_CAP });
        const groups = await this.groups((await this.store.libraryKeys(candidates.map((/** @type {any} */ c) => c.id))).filter(Boolean).map((/** @type {any} */ k) => k.key));
        return groups.filter(g => g && tagNameKey(String(g.name)) === key).map(g => /** @type {any} */ (g).id).sort().slice(0, 2);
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
     * @param {string | null} [duplicateOf]
     */
    async setLocalImportMtime(path, mtimeMs, duplicateOf = null) {
        const dup = duplicateOf === null ? null : (await this.ids(TYPE.character, [duplicateOf]))[0];
        const [now] = await this.store.chatQuery('localImportMtimes', { paths: [path] });
        if (now && now.mtime === mtimeMs && (now.duplicateOf ?? null) === dup) return;
        await this.store.commit([{ kind: 'localImportMtime', path, mtime: mtimeMs, ...(dup === null ? {} : { duplicateOf: dup }) }]);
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
        const { owners } = await this.store.chatQuery('stats', { owners: ids });
        ids.forEach((id, i) => out.set(id, { date_last_chat: owners[i]?.lastAt ?? 0, chat_size: owners[i]?.chatSize ?? 0 }));
        return out;
    }

    /**
     * @param {string} avatar
     * @param {boolean} allowed
     * @returns {Promise<boolean>}
     */
    setAllowGlobalStyles(avatar, allowed) {
        return this.serialized(TYPE.character, avatar, async () => {
            const stored = await this.entity(TYPE.character, avatar);
            if (!stored) return false;
            const json = JSON.stringify(!!allowed);
            if (stored.values.find(v => v.field === FIELD.allow_global_styles)?.json !== json) {
                await this.store.commit([{ kind: 'jsonValue', entity: stored.id, field: FIELD.allow_global_styles, json }]);
            }
            return true;
        });
    }

    /**
     * @param {number} type
     * @param {string} key
     * @param {{ key?: string, dateAdded?: number }} change
     * @returns {Promise<boolean>}
     */
    updateEntity(type, key, change) {
        return this.serialized(type, key, async () => {
            const stored = await this.entity(type, key);
            if (!stored) return false;
            const next = { key: change.key ?? stored.key, added: change.dateAdded ?? stored.added };
            if (next.key === stored.key && next.added === stored.added) return true;
            if (next.key !== stored.key && (await this.ids(type, [next.key]))[0] !== null) return false;
            await this.store.commit([{ kind: 'entityUpdate', entity: stored.id, type, key: next.key, added: next.added }]);
            return true;
        });
    }

    /**
     * @param {number} which
     * @param {string | null} hex
     * @returns {Promise<string | null>}
     */
    async findByHash(which, hex) {
        if (hex === null) return null;
        let [id] = await this.store.libraryByHash(which, Buffer.from(hex, 'hex'), 1);
        if (id === undefined && which === HASH.identity) {
            for (const dirty of await this.store.chatQuery('dirtyCardIdentities', {})) await this.refreshIdentityHash(dirty);
            [id] = await this.store.libraryByHash(which, Buffer.from(hex, 'hex'), 1);
        }
        return id === undefined ? null : (await this.entities([id]))[0]?.key ?? null;
    }

    /** @param {bigint} id */
    async refreshIdentityHash(id) {
        const [key] = await this.store.libraryKeys([id]);
        if (!key || key.type !== TYPE.character) return;
        await this.serialized(TYPE.character, key.key, async () => {
            const [metadata] = await this.entities([id], { fields: [], lists: [] });
            if (!metadata || metadata.hashes.some(h => h.which === HASH.identity)) return;
            const [e] = await this.entities([id]);
            if (!e) return;
            const record = await this.identityHashRecord(e);
            if (record) await this.store.commit([record]);
        });
    }

    /**
     * @param {number} type
     * @param {string} key
     * @param {boolean} fav
     * @returns {Promise<boolean | null>}
     */
    setFav(type, key, fav) {
        return this.serialized(type, key, async () => {
            const stored = await this.entity(type, key);
            if (!stored) return null;
            if (stored.fav === fav) return false;
            await this.store.commit([{ kind: 'fav', entity: stored.id, fav }]);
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
     * @param {number} type
     * @param {string} key
     * @param {string} tagKey
     * @param {boolean} assigned
     * @returns {Promise<boolean>}
     */
    async assignTag(type, key, tagKey, assigned) {
        const [entity] = await this.ids(type, [key]);
        const [tag] = await this.ids(TYPE.tag, [tagKey]);
        if (entity === null || tag === null) return false;
        await this.store.commit([{ kind: 'tagAssign', entity, tag, assigned }]);
        return true;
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

    /**
     * @param {number} type
     * @param {string} key
     * @param {{ keepChats?: boolean }} [options]
     */
    deleteEntity(type, key, { keepChats = false } = {}) {
        return this.serialized(type, key, async () => {
            const [id] = await this.ids(type, [key]);
            if (id === null) return false;
            const book = type === TYPE.character ? await this.books.ownedRecords(id, SLOT.characterBook, undefined) : [];
            /** @type {object[]} */
            const records = [...book, { kind: 'entityDelete', entity: id }];
            if (keepChats && (type === TYPE.character || type === TYPE.group) && await this.hasChats(id)) {
                records.push({ kind: 'entityCreate', entity: id, type: TYPE.tree, key: type === TYPE.character ? ownerKeyOf(key) : key, added: Date.now() });
            }
            await this.store.commit(records);
            return true;
        });
    }

    /**
     * @param {bigint} tree
     */
    async hasChats(tree) {
        if ((await this.store.chatQuery('rootGroups', { tree })).length > 0) return true;
        return (await this.store.chatQuery('treeBookmarks', { tree, limit: 1 })).length > 0;
    }

    /** @param {string} avatar @param {number} id */
    async readGreeting(avatar, id) {
        const [card] = await this.ids(TYPE.character, [avatar]);
        if (card === null || !Number.isSafeInteger(id) || id < 0) return null;
        const field = await this.store.chatQuery('greetingField', { card, id });
        if (field === null) return null;
        const [entity] = await this.entities([card], { fields: [field], lists: [] });
        return entity ? { id, text: entity.values.find(value => value.field === field)?.text ?? '' } : null;
    }

    /**
     * Edit one stored greeting in the character lane. Whole-card validation belongs to card imports/writes.
     * @param {string} avatar
     * @param {number} greetingId
     * @param {number} expectedHash
     * @param {string} text
     */
    editGreeting(avatar, greetingId, expectedHash, text) {
        return this.serialized(TYPE.character, avatar, async () => {
            if (typeof text !== 'string' || text === '') return { ok: false, status: 400, reason: 'refused to blank stored greeting text' };
            if (!Number.isSafeInteger(greetingId) || greetingId < 0 || !Number.isFinite(expectedHash)) return { ok: false, status: 400, reason: 'greeting_id and expected_hash are required' };
            const [id] = await this.ids(TYPE.character, [avatar]);
            if (id === null) return { ok: false, status: 404, reason: 'character not found' };
            const field = await this.store.chatQuery('greetingField', { card: id, id: greetingId });
            if (field === null) return { ok: false, status: 409, reason: 'the greeting is gone' };
            const [e] = await this.entities([id], { fields: [field, FIELD.first_mes_item], lists: [] });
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

    /** @param {string} avatar @returns {Promise<import('./greeting-items.js').GreetingModel>} */
    async greetingModel(avatar) {
        return greetingModelOf(await this.entity(TYPE.character, avatar));
    }

    /**
     * Each card's `data.extensions.world` and whether it has a `data.character_book`, without reading the whole card.
     * @param {string[]} avatars
     * @returns {Promise<({ world: unknown, book: boolean } | null)[]>}
     */
    async cardWorlds(avatars) {
        const ids = await this.ids(TYPE.character, avatars);
        const entities = await this.entities(ids, { fields: [FIELD.world, CHARACTER_BOOK_PATH], lists: [] });
        const owned = await this.ids(TYPE.ownedBook, ids.map(id => `${id}:${SLOT.characterBook}`));
        return entities.map((e, i) => {
            if (!e) return null;
            const named = e.values.find(v => v.field === FIELD.world);
            const world = named === undefined ? e.link?.key : named.text !== undefined ? named.text : JSON.parse(/** @type {string} */ (named.json));
            return { world, book: owned[i] !== null || e.values.some(v => v.field === CHARACTER_BOOK_PATH) };
        });
    }

    /**
     * @param {string[]} avatars
     * @returns {Promise<(unknown | null)[]>}
     */
    async cards(avatars) {
        const entities = await this.entities(await this.ids(TYPE.character, avatars));
        return Promise.all(entities.map(e => (e ? this.assembled(e) : null)));
    }

    /**
     * Cards with only `keys` and the name, reading nothing else of them. `lore` adds the character book and world link,
     * the names of the extra books, and the tag keys.
     * @param {(bigint | null)[]} ids
     * @param {readonly string[]} keys as `cardFieldsHolding` takes them
     * @param {{ lore?: boolean, shown?: boolean }} [o] `shown`: null for a damaged character instead of throwing
     * @returns {Promise<({ card: Record<string, any>, extraBooks: string[], tagKeys: string[] } | null)[]>}
     */
    async cardsWith(ids, keys, { lore = false, shown = false } = {}) {
        const entities = await this.entities(ids, {
            fields: cardFieldsHolding(lore ? [...keys, 'extensions.world', 'character_book'] : keys),
            lists: lore ? [LIST.links] : [],
        });
        return Promise.all(entities.map(async e => {
            if (!e || (shown && e.damaged)) return null;
            const book = lore ? await this.books.owned(e.id, SLOT.characterBook) : undefined;
            const card = withV2FieldsOnTop(cardWithBook(e, book));
            return { card, extraBooks: lore ? await this.extraBooksOf(e) : [], tagKeys: lore ? (await this.tagKeys([e]))[0] : [] };
        }));
    }

    /**
     * @param {string} key
     * @returns {Promise<Record<string, any> | null>} the group's own values, members as avatars
     */
    async groupValuesOf(key) {
        const entity = await this.entity(TYPE.group, key);
        if (!entity) return null;
        const group = groupObject(entity);
        await this.withMembersByAvatar([group]);
        return group;
    }

    /**
     * @param {StoredEntity} e
     */
    async assembled(e) {
        return cardWithBook(e, await this.books.owned(e.id, SLOT.characterBook));
    }

    /**
     * @param {StoredEntity} e
     * @param {string} world
     * @returns {Promise<object | null>}
     */
    async identityRecord(e, world) {
        const values = e.link ? e.values : e.values.filter(v => v.field !== FIELD.world);
        return this.identityHashRecord({ ...e, values, link: { book: e.link?.book ?? 0n, version: e.link?.version ?? 0n, key: world } });
    }

    /**
     * Applies `edit` to the current value of a `CARD_FIELDS` field in the character's lane, recording the change in the
     * store's history with `actor`, like world entry writes.
     * @template R
     * @param {string} avatar
     * @param {string} field
     * @param {(current: CardValue) => { value: CardValue } | { refused: R }} edit
     * @param {import('./world-info-engine.js').Actor | null} actor
     * @returns {Promise<'missing' | { refused: R } | CardFieldWritten>}
     *   `change`: history id of the write, null if the value was unchanged. `previous`: history id of the overwritten
     *   value, null when the history doesn't end at it (no history yet, or a write without history since). `before`:
     *   the overwritten value in that case, since `cardFieldChange` can't recover it (the store rejects no-op changes,
     *   so it can't be recorded first).
     */
    editCardField(avatar, field, edit, actor) {
        const { store } = this;
        const spec = CARD_FIELDS[field];
        if (!spec) throw new Error(`editCardField(): no card field ${field}`);
        return this.serialized(TYPE.character, avatar, async () => {
            const stored = await this.entity(TYPE.character, avatar);
            if (!stored) return 'missing';
            const raw = stored.values.find(v => v.field === spec.code);
            const current = cardFieldValue(spec, raw);
            const decided = edit(current);
            if ('refused' in decided) return decided;
            const { id } = stored;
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
            await this.commitWithCardFigures(id, [...keyed, ...basedOn(stored, records)]);
            return ends
                ? { change, previous: last?.id ?? null, value: decided.value }
                : { change, previous: null, value: decided.value, before: current };
        });
    }

    /**
     * The field's value after history entry `change`, and its value before `from` (defaults to `change`).
     * @param {string} avatar
     * @param {string} field
     * @param {bigint} change
     * @param {bigint} [from]
     * @returns {Promise<{ before: CardValue, after: CardValue } | null>} null when the character or the history entry is
     *   gone
     */
    async cardFieldChange(avatar, field, change, from = change) {
        const spec = CARD_FIELDS[field];
        const [id] = await this.ids(TYPE.character, [avatar]);
        if (!spec || id === null) return null;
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
     * @param {string} avatar
     * @param {number} greetingId
     * @param {(current: string) => { value: string } | { refused: R }} edit
     * @param {import('./world-info-engine.js').Actor | null} actor
     * @returns {Promise<'missing' | 'gone' | { refused: R } | { blank: true } | { same: number }
     *   | CardFieldWritten & { card: bigint, baseRevision: string, revision: string }>}
     *   `gone`: no such greeting. `same`: id of the greeting that already has the text. Otherwise as `editCardField`,
     *   plus the revisions before and after the write.
     */
    writeGreeting(avatar, greetingId, edit, actor) {
        const { store } = this;
        return this.serialized(TYPE.character, avatar, async () => {
            const [id] = await this.ids(TYPE.character, [avatar]);
            if (id === null) return 'missing';
            const field = await store.chatQuery('greetingField', { card: id, id: greetingId });
            if (field === null) return 'gone';
            const [stored] = await this.entities([id], { fields: [field, FIELD.first_mes_item], lists: [] });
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
            const records = [...keyed, ...basedOn(stored, [record])];
            // Chat views learn of the edit from the caller's `greeting-edited` event.
            Object.assign(records, { greetingEdit: true });
            await this.commitWithCardFigures(id, records);
            const revision = String(await store.version(id));
            return ends
                ? { change, previous: last?.id ?? null, value: text, card: id, baseRevision, revision }
                : { change, previous: null, value: text, before: current, card: id, baseRevision, revision };
        });
    }

    /**
     * `cardFieldChange` for a greeting's text.
     * @param {string} avatar
     * @param {number} greetingId
     * @param {bigint} change
     * @param {bigint} [from]
     * @returns {Promise<{ before: string, after: string } | null>} null when the character, greeting or history
     *   entry is gone
     */
    async greetingChange(avatar, greetingId, change, from = change) {
        const [id] = await this.ids(TYPE.character, [avatar]);
        if (id === null) return null;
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
     * Commits `records` (writes to the character's own book) together with the card's updated identity hash and data
     * size, in one commit so they always match the book. Call from the character's lane.
     * @param {bigint} id
     * @param {object[]} records
     */
    async commitWithCardFigures(id, records) {
        const { character, book } = await this.books.ownedAfter(id, SLOT.characterBook, records);
        if (!character || character.type !== TYPE.character) return this.store.commit(records);
        const card = cardWithBook(character, book);
        const figures = [];
        const hex = computeContentIdentityHash(card);
        if (character.hashes.find(h => h.which === HASH.identity)?.hash.toString('hex') !== hex) figures.push({ kind: 'cardHash', entity: id, which: HASH.identity, hash: Buffer.from(hex, 'hex') });
        const { getCharaCardV2 } = await import('./character-card-normalize.js');
        const size = calculateDataSize(getCharaCardV2(card, false).data ?? {});
        if (character.dataSize !== size) figures.push({ kind: 'dataSize', entity: id, size });
        return this.store.commit([...records, ...figures]);
    }

    /**
     * Removes the card's embedded `character_book`.
     * @param {bigint} id
     * @returns {Promise<'ok' | 'missing' | 'none'>}
     */
    async removeCharacterBook(id) {
        const [found] = await this.entities([id]);
        if (!found || found.type !== TYPE.character) return 'missing';
        return this.serialized(TYPE.character, found.key, async () => {
            const [e] = await this.entities([id]);
            if (!e || e.type !== TYPE.character) return 'missing';
            const records = await this.books.ownedRecords(id, SLOT.characterBook, undefined);
            if (records.length === 0) return 'none';
            await this.commitWithCardFigures(id, records);
            return 'ok';
        });
    }

    /**
     * @param {StoredEntity} e
     * @returns {Promise<object | null>}
     */
    async identityHashRecord(e) {
        const hex = computeContentIdentityHash(await this.assembled(e));
        if (e.hashes.find(h => h.which === HASH.identity)?.hash.toString('hex') === hex) return null;
        return { kind: 'cardHash', entity: e.id, which: HASH.identity, hash: Buffer.from(hex, 'hex') };
    }

    /**
     * Leaves out damaged characters, which keep their links, as nothing may be written from what is left of them.
     * @param {bigint[]} ids
     * @param {Set<bigint>} gone
     * @returns {Promise<{ records: object[], changed: bigint[] }>}
     */
    async unlinkRecords(ids, gone) {
        const records = [];
        const changed = [];
        for (let i = 0; i < ids.length; i += 256) {
            for (const e of await this.entities(ids.slice(i, i + 256))) {
                if (!e || e.damaged || e.type !== TYPE.character) continue;
                const { items, main, extras } = characterLinks(e);
                const mainRemoved = main !== null && gone.has(main);
                const kept = extras.filter(b => !gone.has(b));
                if (!mainRemoved && kept.length === extras.length) continue;
                changed.push(e.id);
                pushAll(records, linkListRecords(e.id, items, linkList(mainRemoved ? null : main, kept)));
                if (!mainRemoved) continue;
                const values = e.values.filter(v => v.field !== FIELD.world);
                if (values.length !== e.values.length) records.push({ kind: 'valueDelete', entity: e.id, field: FIELD.world });
                const r = await this.identityHashRecord({ ...e, values, link: undefined });
                if (r) records.push(r);
            }
        }
        return { records, changed };
    }

    /**
     * Leaves out damaged characters, whose identity can't be computed.
     * @param {bigint[]} ids
     * @param {string} world
     * @param {string[]} reading
     * @returns {Promise<object[]>}
     */
    async identityRecords(ids, world, reading) {
        const records = [];
        for (let i = 0; i < ids.length; i += 256) {
            const entities = await this.entities(ids.slice(i, i + 256));
            for (const e of entities) {
                if (!e || e.damaged || e.type !== TYPE.character || !e.link || !reading.includes(e.link.key)) continue;
                const r = await this.identityRecord(e, world);
                if (r) records.push(r);
            }
        }
        return records;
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
     * @param {StoredEntity[]} entities
     */
    async listRows(entities) {
        const tagKeys = await this.tagKeys(entities, { shown: true });
        const stats = await this.chatStats(entities.map(e => e.id));
        return entities.map((e, i) => {
            const card = assembleCard(cardParts(e));
            const values = cardListValues(card);
            /** @type {Record<string, unknown>} */
            const row = { shallow: true };
            if (values.name !== undefined) row.name = values.name;
            row.avatar = e.key;
            assignThumbnails(row, thumbnailsOf(e, 'avatar'));
            row.avatar_ref = avatarRefString(TYPE.character, e.key);
            row.fav = e.fav;
            row.date_added = e.added;
            if (values.create_date !== undefined) row.create_date = values.create_date;
            row.date_last_chat = stats.get(e.id)?.date_last_chat ?? 0;
            row.chat_size = stats.get(e.id)?.chat_size ?? 0;
            row.data_size = e.dataSize ?? 0;
            if (values.tags !== undefined) row.tags = values.tags;
            row.tag_ids = tagKeys[i];
            const { world, ...dataValues } = values.data;
            const avatarCrop = cropOf(e);
            row.data = { ...dataValues, extensions: { fav: e.fav, world, ...(avatarCrop ? { avatar_crop: avatarCrop } : {}) } };
            const allow = e.values.find(v => v.field === FIELD.allow_global_styles);
            if (allow?.json !== undefined) row.allow_global_styles = !!JSON.parse(allow.json);
            return row;
        });
    }

    /**
     * @param {object} params
     * @param {{ include?: string[], exclude?: string[], mode?: 'and' | 'or' }} [params.tags]
     * @param {boolean} [params.fav]
     * @param {string} [params.world]
     * @param {Record<string, { min?: number, max?: number }>} [params.ranges]
     * @param {string[]} [params.excludeIds]
     * @param {string[]} [params.ids]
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
     * @param {boolean} [params.includeTotal]
     * @param {boolean} [params.includeHashes]
     * @param {boolean} [params.groupsOnly]
     * @param {boolean} [params.includeGroups]
     * @param {boolean} [params.includeHidden]
     * @param {{ characters: boolean, groups: boolean }} [params.hiddenKinds]
     * @param {number} [params.cap]
     * @param {string} [params.search]
     */
    async query(params) {
        const { tags, fav, world, ranges, excludeIds, ids, sortField, sortOrder, seed, tieSortField, tieSortOrder, tieSeed, offset = 0, limit = 500, cursor, includeRows = true, includeTotal = true, includeHashes = false, includeHidden = false, groupsOnly = false, includeGroups = true, cap = 20_000, search } = params;
        const hiddenKinds = params.hiddenKinds ?? { characters: !groupsOnly, groups: groupsOnly || includeGroups };
        const clauses = typeof search === 'string' ? searchClauses(search, LIBRARY_LABELS) : [];
        const hiddenOf = async (/** @type {number} */ listedCount) => {
            if (!includeHidden) return {};
            const all = await this.store.libraryPage({ ...hiddenKinds, count: true, limit: 0, cap, sort: { key: SORT_KEYS.name, desc: false } });
            return { hidden: Math.max(0, Number(all.total) - listedCount), approxHidden: !all.totalExact };
        };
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
            characters: !groupsOnly,
            groups: groupsOnly || includeGroups,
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
        if (typeof world === 'string' && world) q.world = bookKey(world);
        const keyIds = async (/** @type {string[]} */ keys) => {
            const types = groupsOnly ? [TYPE.group] : includeGroups ? [TYPE.character, TYPE.group] : [TYPE.character];
            const out = [];
            for (const type of types) out.push(...(await this.ids(type, keys)).filter(id => id !== null));
            return out;
        };
        if (Array.isArray(ids)) {
            if (ids.length === 0) return { rows: includeRows ? [] : undefined, hashRows: includeHashes ? [] : undefined, total: includeTotal ? 0 : undefined, approxTotal: false, ...(await hiddenOf(0)) };
            q.ids = await keyIds(ids.map(String));
            if (q.ids.length === 0) q.ids = [0n];
        }
        if (Array.isArray(excludeIds) && excludeIds.length > 0) q.notIds = await keyIds(excludeIds.map(String));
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
        const wantedValues = includeRows && !includeHashes ? listRowValues() : NO_VALUES;
        const pageEntities = /** @type {StoredEntity[]} */ ((await this.entities(page.ids, wantedValues)).filter(e => e !== null));
        const out = {
            total: includeTotal ? page.total : undefined,
            approxTotal: includeTotal ? !page.totalExact : false,
            ...(page.cursor ? { cursor: `e${order}.${page.cursor.toString('base64url')}` } : {}),
            ...(page.relevanceCursor ? { cursor: page.relevanceCursor } : {}),
            ...(page.more ? { more: true } : {}),
        };
        const pageGroups = /** @type {StoredEntity[]} */ ((await this.entities(pageEntities.filter(e => !e.damaged && e.type === TYPE.group).map(e => e.id))).filter(e => e !== null));
        const damaged = new Map(await Promise.all([...pageEntities, ...pageGroups].filter(e => e.damaged).map(async e => /** @type {const} */ ([e.id, await this.damagedItem(e.id)]))));
        const groups = pageGroups.filter(e => !e.damaged);
        const groupOf = new Map(groups.map(g => [g.id, g]));
        const listed = pageEntities.filter(e => damaged.has(e.id) || e.type !== TYPE.group || groupOf.has(e.id));
        const entities = listed.filter(e => !damaged.has(e.id));
        const groupTags = new Map((await this.tagKeys(groups, { shown: true })).map((t, i) => [groups[i].id, t]));
        const pageCharacters = entities.filter(e => e.type !== TYPE.group);
        const characterTags = includeHashes ? new Map((await this.tagKeys(pageCharacters, { shown: true })).map((t, i) => [pageCharacters[i].id, t])) : new Map();
        const stats = await this.chatStats(listed.map(e => e.id));
        const statsOf = (/** @type {bigint} */ id) => stats.get(id) ?? { date_last_chat: 0, chat_size: 0 };
        if (includeHashes) {
            const thumbnailFields = (/** @type {Record<string, any>} */ g) => Object.fromEntries(Object.entries(g).filter(([k]) => THUMBNAIL_FIELDS.includes(k)));
            const memberThumbnails = new Map((await this.withMemberThumbnails(groups.map(groupObject))).map((g, i) => [groups[i].id, thumbnailFields(g)]));
            const hashRows = listed.map(e => damaged.has(e.id) ? damagedHashRow(/** @type {any} */ (damaged.get(e.id)), statsOf(e.id)) : this.hashRow(groupOf.get(e.id) ?? e, groupTags.get(e.id) ?? characterTags.get(e.id) ?? [], statsOf(e.id), memberThumbnails.get(e.id)));
            return { ...out, rows: undefined, hashRows, ...(await hiddenOf(hashRows.length)) };
        }
        if (!includeRows) return { ...out, rows: undefined, hashRows: undefined, ...(await hiddenOf(0)) };
        const characters = entities.filter(e => e.type === TYPE.character);
        const listRows = new Map((await this.listRows(characters)).map((r, i) => [characters[i].id, r]));
        const rows = listed.map(e => damaged.has(e.id) ? damagedRow(/** @type {any} */ (damaged.get(e.id)), statsOf(e.id)) : ({
            type: e.type === TYPE.group ? 'group' : 'character',
            id: e.key,
            fav: e.fav,
            date_added: e.added,
            ...statsOf(e.id),
            item: e.type === TYPE.group
                ? { ...groupObject(groupOf.get(e.id) ?? e), fav: e.fav, date_added: e.added, ...statsOf(e.id), tag_ids: groupTags.get(e.id) ?? [] }
                : listRows.get(e.id) ?? null,
        }));
        await this.withMemberThumbnails(rows.filter(r => r.type === 'group' && !r.item?.damaged).map(r => /** @type {Record<string, any>} */ (r.item)));
        return { ...out, hashRows: undefined, rows, ...(await hiddenOf(rows.length)) };
    }

    /**
     * @param {StoredEntity} e
     * @param {string[]} tagKeys
     * @param {{ date_last_chat: number, chat_size: number }} stats
     * @param {Record<string, unknown>} [thumbnails]
     */
    hashRow(e, tagKeys, stats, thumbnails = { member_thumbnails: {}, avatar_thumbnail: null }) {
        const row = {
            id: e.key,
            isGroup: e.type === TYPE.group,
            chat: null,
            date_added: e.added,
            create_date: e.type === TYPE.group ? e.added : (e.createMs ?? null),
            date_last_chat: stats.date_last_chat,
            chat_size: stats.chat_size,
            data_size: e.dataSize ?? 0,
            version: e.type === TYPE.group ? null : Number(e.link && e.link.version > e.version ? e.link.version : e.version),
            favHash: 0,
            tagIdsHash: 0,
            contentHash: 0,
        };
        if (e.type === TYPE.group) {
            const group = { ...groupObject(e), id: e.key, fav: e.fav, tag_ids: tagKeys, ...thumbnails };
            row.favHash = groupDigestFavHash(group) >>> 0;
            row.tagIdsHash = groupDigestTagIdsHash(group) >>> 0;
            row.contentHash = groupDigestContentHash(group) >>> 0;
        } else {
            row.tagIdsHash = groupDigestTagIdsHash({ tag_ids: tagKeys }) >>> 0;
        }
        return row;
    }
}
