import { getRequestHeaders } from './request-headers.js';
import { charactersStore } from './character-store.js';
import { isFetchedTagIdsCurrent, tagFetchStamp } from './tag-fetch-stamps.js';
import { readRows, keepRows, characterRowKey, groupRowKey, getCacheUserHandle } from './character-cache.js';
import { readQueryCache, readQueryCursor, writeQueryCache, writeQueryCursor, setQueryCacheUser, pinQueryCache } from './query-result-cache.js';
import { deserializeQueryHashesBinary } from './query-hashes-binary.js';

/** @typedef {import('../script.js').Character} Character */

/**
 * @typedef {object} CharacterQueryFilter
 * @property {string} [search]
 * @property {{include: string[], exclude: string[], mode: 'and'|'or'}} [tags]
 * @property {Record<string, { min?: number, max?: number }>} [ranges]
 * @property {boolean} [fav]
 * @property {string} [world]
 * @property {string[]} [excludeIds]
 * @property {string[]} [ids]
 * @property {('characters'|'personas')[]} [lists] default Characters
 * @property {boolean} [includeGroups]
 * @property {boolean} [group]
 * @property {string} [folder] 'none' (characters outside closed folders) or a closed folder's tag id; results then
 *   start with folder rows
 * @property {'alphabetical'|'by_entries'|'manual'} [folderOrder] tag sort applied to the folder rows
 */

/**
 * @typedef {object} CharacterQuerySort
 * @property {'name'|'date_added'|'date_last_chat'|'chat_size'|'fav'|'random'|'search'} field
 * @property {'asc'|'desc'} [order]
 * @property {number} [seed]
 * @property {{ field: string, order: 'asc'|'desc', seed?: number }} [tie]
 */

/**
 * @typedef {object} CharacterQueryResult
 * @property {Character[]|Array<{type: 'character', item: Character}|{type: 'group', item: object}|{type: 'folder', item: import('./query-hashes-binary.js').LeadRow}>} [rows] with `filter.folder`, folder rows come first
 * @property {number|string} [total]
 * @property {number} rev
 * @property {string|null} [token]
 * @property {number|string} [hidden]
 * @property {string} [cursor]
 * @property {Array<{type: 'character', item: Character}|{type: 'group', item: object}>} [favs]
 * @property {import('@st/protocol/name-styles').NameStyles} [nameStyles] name styles for the rows; only when queried with `draws`
 * @property {import('./query-hashes-binary.js').ShownFolder} [folder] the folder `filter.folder` lists, unless "none"
 */

/**
 * @typedef {object} FavsQuery
 * @property {CharacterQueryFilter} filter
 * @property {CharacterQuerySort|undefined} sort
 * @property {number} pageSize
 */

const DEFAULT_QUERY_INCLUDE = /** @type {const} */ (['rows', 'total']);

/** @type {Map<string, any>} */
const queryResponseCache = new Map();
const QUERY_RESPONSE_CACHE_LIMIT = 100;

const resultHashRows = new WeakMap();
const resultFavHashRows = new WeakMap();
/** @type {WeakMap<object, import('./query-hashes-binary.js').LeadRow[]>} */
const resultLeadRows = new WeakMap();

/**
 * @param {import('./query-hashes-binary.js').LeadRow[] | undefined} leadRows
 * @returns {{ type: 'folder', item: import('./query-hashes-binary.js').LeadRow }[]}
 */
function folderRows(leadRows) {
    return (leadRows ?? []).map(item => ({ type: 'folder', item }));
}

const QUERY_ALL_PAGE_SIZE = 2000;
const FULL_BATCH_SIZE = 200;

/**
 * @typedef {object} CharacterQueryStateInput
 * @property {string} [searchTerm]
 * @property {string[]} [tagsInclude]
 * @property {string[]} [tagsExclude]
 * @property {'and'|'or'} [tagsMode]
 * @property {Record<string, { min?: number, max?: number }>} [ranges]
 * @property {boolean} [fav]
 * @property {string} [sortField]
 * @property {'asc'|'desc'} [sortOrder]
 * @property {number} [randomSeed]
 * @property {{ field: string, order: 'asc'|'desc', seed?: number }} [sortTie]
 * @property {boolean} [includeGroups]
 * @property {boolean} [group]
 * @property {string} [folder]
 * @property {'alphabetical'|'by_entries'|'manual'} [folderOrder]
 */

/**
 * @param {CharacterQueryStateInput} [state]
 * @returns {{filter: CharacterQueryFilter, sort: CharacterQuerySort|undefined}}
 */
export function buildCharacterQuery({
    searchTerm = '',
    tagsInclude = [],
    tagsExclude = [],
    tagsMode = 'and',
    ranges = undefined,
    fav = undefined,
    sortField = undefined,
    sortOrder = 'asc',
    randomSeed = undefined,
    sortTie = undefined,
    includeGroups = false,
    group = undefined,
    folder = undefined,
    folderOrder = undefined,
} = {}) {
    /** @type {CharacterQueryFilter} */
    const filter = {};
    const search = String(searchTerm ?? '').trim();
    if (search) filter.search = search;
    if (tagsInclude.length > 0 || tagsExclude.length > 0) {
        filter.tags = { include: tagsInclude, exclude: tagsExclude, mode: tagsMode === 'or' ? 'or' : 'and' };
    }
    if (ranges && Object.keys(ranges).length > 0) filter.ranges = ranges;
    if (typeof fav === 'boolean') filter.fav = fav;
    if (includeGroups) filter.includeGroups = true;
    if (typeof group === 'boolean') filter.group = group;
    if (typeof folder === 'string' && folder) {
        filter.folder = folder;
        if (folderOrder) filter.folderOrder = folderOrder;
    }

    /** @type {CharacterQuerySort|undefined} */
    let sort;
    if (sortField === 'random') {
        sort = { field: 'random', order: sortOrder === 'desc' ? 'desc' : 'asc', seed: randomSeed };
    } else if (sortField) {
        sort = { field: /** @type {CharacterQuerySort['field']} */ (sortField), order: sortOrder === 'desc' ? 'desc' : 'asc' };
        if (sortField === 'search' && sortTie) sort.tie = sortTie;
    }

    return { filter, sort };
}

/**
 * @param {string|undefined} sortField
 * @returns {boolean}
 */
export function isServerQueryableSort(sortField) {
    return sortField !== 'search';
}

/**
 * @param {Character|{type: 'character'|'group'|'folder', item: Character|object}} row
 * @returns {{type: 'character'|'group'|'folder', item: Character|object}}
 */
export function normalizeQueryRow(row) {
    if (row && typeof row === 'object' && (row.type === 'character' || row.type === 'group' || row.type === 'folder') && 'item' in row) {
        return row;
    }
    return { type: 'character', item: row };
}

/**
 * @param {CharacterQueryResult|undefined} result
 * @param {number} fetchStamp
 */
function stampRowsTagFetch(result, fetchStamp) {
    if (!Array.isArray(result?.rows)) return;
    for (const row of result.rows) {
        const { item } = normalizeQueryRow(row);
        if (item && typeof item === 'object') {
            Object.defineProperty(item, 'tagFetchStamp', { value: fetchStamp, writable: true, configurable: true, enumerable: false });
        }
    }
}

export class CharacterQueryError extends Error {
    /**
     * @param {string} message
     * @param {object} param1
     * @param {number} param1.status
     * @param {string} [param1.reason]
     * @param {any} [param1.body]
     */
    constructor(message, { status, reason, body }) {
        super(message);
        this.name = 'CharacterQueryError';
        this.status = status;
        this.reason = reason;
        this.body = body;
    }
}

/**
 * @param {unknown} error
 * @returns {boolean}
 */
export function isInvalidSortFieldError(error) {
    return error instanceof CharacterQueryError && error.reason === 'invalid-sort-field';
}

/**
 * @param {string} url
 * @param {object} body
 * @returns {Promise<any>}
 */
async function postJson(url, body) {
    const response = await fetch(url, {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify(body),
    });
    if (!response.ok) {
        /** @type {any} */
        let errorBody;
        try {
            errorBody = await response.json();
        } catch {
            // Response body wasn't JSON (or was empty) - fall through with just the status.
        }
        const reason = errorBody?.reason;
        const detail = errorBody?.message ?? reason ?? '';
        throw new CharacterQueryError(`${url} failed with ${response.status}${detail ? `: ${detail}` : ''}`, { status: response.status, reason, body: errorBody });
    }
    return response.json();
}

/**
 * @param {object} body
 * @returns {Promise<{unchanged: true}|ReturnType<typeof deserializeQueryHashesBinary>>}
 */
async function postHashQuery(body) {
    const response = await fetch('/api/characters/query', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify(body),
    });
    if (!response.ok) {
        /** @type {any} */
        let errorBody;
        try {
            errorBody = await response.json();
        } catch {
            // Response body wasn't JSON (or was empty) - fall through with just the status.
        }
        const reason = errorBody?.reason;
        const detail = errorBody?.message ?? reason ?? '';
        throw new CharacterQueryError(`/api/characters/query (hashes) failed with ${response.status}${detail ? `: ${detail}` : ''}`, { status: response.status, reason, body: errorBody });
    }
    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) {
        return response.json();
    }
    return deserializeQueryHashesBinary(await response.arrayBuffer());
}

/** `filter.lists` for characters named by id, whichever list they are in. */
const EVERY_LIST = ['characters', 'personas'];

const BATCH_FIELDS_CHUNK_SIZE = 500;

const HASH_MODE_BATCH_FIELDS = /** @type {const} */ (['id', 'avatar', 'name', 'thing', 'fav', 'tags', 'tag_ids', 'data', 'thumbnail', 'avatar_ref']);

/**
 * @param {string[]} ids of characters and histories
 * @returns {Promise<Record<string, any>[]>} without those that aren't there
 */
async function fetchRows(ids) {
    const chunks = [];
    for (let i = 0; i < ids.length; i += BATCH_FIELDS_CHUNK_SIZE) {
        chunks.push(ids.slice(i, i + BATCH_FIELDS_CHUNK_SIZE));
    }
    const rows = await Promise.all(chunks.map(chunk => postJson('/api/characters/batch', { ids: chunk })));
    return rows.flat().map(({ item }) => item);
}

/**
 * @param {{chat:string|null, date_added:number, create_date:number|null, date_last_chat:number, chat_size:number, data_size:number}} hashRow
 */
function liveFieldsFromHashRow(hashRow) {
    return {
        chat: hashRow.chat,
        date_added: hashRow.date_added,
        create_date: hashRow.create_date,
        date_last_chat: hashRow.date_last_chat,
        chat_size: hashRow.chat_size,
        data_size: hashRow.data_size,
    };
}

/**
 * @param {Record<string, any>} character
 * @returns {Record<string, any>}
 */
function projectCachedCharacter(character) {
    /** @type {Record<string, any>} */
    const row = {};
    for (const field of HASH_MODE_BATCH_FIELDS) {
        if (character[field] !== undefined) row[field] = character[field];
    }
    return row;
}

/**
 * @param {CharacterQueryFilter} filter
 * @param {CharacterQuerySort|undefined} sort
 * @param {number} page
 * @param {number} pageSize
 * @param {readonly string[]} include
 * @param {FavsQuery} [favs]
 * @returns {{filter: CharacterQueryFilter, sort: CharacterQuerySort|undefined, page: number, pageSize: number, include: string[], favs?: FavsQuery}}
 */
function normalizedQueryRequest(filter, sort, page, pageSize, include, favs, draws = null) {
    const search = typeof filter.search === 'string' ? filter.search.trim() : '';
    const normalizedFilter = search ? { ...filter, search } : (() => {
        const rest = { ...filter };
        delete rest.search;
        return rest;
    })();
    const normalizedSort = sort?.field === 'search' && !search ? undefined : sort;
    const shape = { filter: normalizedFilter, sort: normalizedSort, page, pageSize, include: [...include], ...(draws ? { draws } : {}) };
    if (!favs) return shape;
    const { filter: favsFilter, sort: favsSort } = normalizedQueryRequest(favs.filter, favs.sort, 1, favs.pageSize, []);
    return { ...shape, favs: { filter: favsFilter, sort: favsSort, pageSize: favs.pageSize } };
}

export class CharacterRepository {
    /** @type {import('./entity-store.js').EntityStore<Character>} */
    store;

    /**
     * @param {import('./entity-store.js').EntityStore<Character>} [store]
     */
    constructor(store = charactersStore) {
        this.store = store;
    }

    /**
     * @param {string} id
     * @returns {Character|undefined}
     */
    peek(id) {
        return this.store.get(id);
    }

    /**
     * @param {string} id
     * @returns {Promise<Character|undefined>} undefined also for a damaged character
     */
    async get(id) {
        const resident = this.peek(id);
        if (resident) return resident;

        const result = await this.query({ ids: [id], lists: EVERY_LIST }, undefined, 1, 1, ['rows']);
        return result.rows?.map(row => normalizeQueryRow(row).item).find(item => !item.damaged);
    }

    /**
     * @param {string[]} ids
     * @returns {Promise<Map<string, Character>>} without missing and damaged characters
     */
    async getMany(ids) {
        /** @type {Map<string, Character>} */
        const result = new Map();
        /** @type {string[]} */
        const missing = [];
        for (const id of ids) {
            const resident = this.peek(id);
            if (resident) result.set(id, resident);
            else missing.push(id);
        }

        for (let start = 0; start < missing.length; start += QUERY_ALL_PAGE_SIZE) {
            const chunk = missing.slice(start, start + QUERY_ALL_PAGE_SIZE);
            const fetched = await this.query({ ids: chunk, lists: EVERY_LIST }, undefined, 1, chunk.length, ['rows']);
            for (const row of fetched.rows ?? []) {
                const { item } = normalizeQueryRow(row);
                if (!item.damaged) result.set(item.id, item);
            }
        }
        return result;
    }

    /**
     * @param {string} id
     * @returns {Promise<Character|undefined>}
     */
    async full(id) {
        if (this.store.has(id)) {
            return this.store.get(id);
        }
        const response = await fetch('/api/characters/get', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ character: id }),
        });
        if (response.status === 404) {
            return undefined;
        }
        if (!response.ok) {
            throw new CharacterQueryError(`/api/characters/get failed with ${response.status}`, { status: response.status, reason: undefined, body: undefined });
        }
        const character = await response.json();
        character.shallow = false;
        return character;
    }

    /**
     * @param {string[]} ids
     * @returns {Promise<Map<string, Character>>}
     */
    async fullMany(ids) {
        /** @type {Map<string, Character>} */
        const result = new Map();
        /** @type {string[]} */
        const missing = [];
        for (const id of ids) {
            const cachedCharacter = this.peek(id);
            if (cachedCharacter) result.set(id, cachedCharacter);
            else missing.push(id);
        }
        for (const [id, character] of await this.readFull(missing)) {
            result.set(id, character);
        }
        return result;
    }

    /**
     * @param {string[]} ids
     * @returns {Promise<Map<string, Character>>} a damaged character has `damaged: true` and no content
     */
    async readFull(ids) {
        /** @type {Map<string, Character>} */
        const result = new Map();
        for (let start = 0; start < ids.length; start += FULL_BATCH_SIZE) {
            const chunk = ids.slice(start, start + FULL_BATCH_SIZE);
            const fetchStamp = tagFetchStamp();
            const response = await fetch('/api/characters/batch', {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify({ ids: chunk, full: true }),
            });
            if (!response.ok) {
                throw new CharacterQueryError(`/api/characters/batch failed with ${response.status}`, { status: response.status, reason: undefined, body: undefined });
            }
            /** @type {Character[]} */
            const characters = await response.json();
            for (const character of characters) {
                character.shallow = false;
                if (!isFetchedTagIdsCurrent(character.id, fetchStamp)) {
                    delete character.tag_ids;
                }
                result.set(character.id, character);
            }
        }
        return result;
    }

    /**
     * @param {CharacterQueryFilter} [filter]
     * @param {CharacterQuerySort} [sort]
     * @param {number} [page]
     * @param {number} [pageSize]
     * @param {('rows'|'total'|'hidden'|'facets'|'rank')[]} [include]
     * @param {object} [options]
     * @param {(result: CharacterQueryResult) => void} [options.onFresh]
     * @param {FavsQuery} [options.favs] favorites to return in the same response; rows mode only
     * @param {string | null} [options.draws] page region that renders the rows; makes the response include `nameStyles`
     * @returns {Promise<CharacterQueryResult>}
     */
    async query(filter = {}, sort = undefined, page = 1, pageSize = 100, include = DEFAULT_QUERY_INCLUDE, { onFresh, favs, draws = null } = {}) {
        const requestShape = normalizedQueryRequest(filter, sort, page, pageSize, include, include.includes('rows') ? favs : undefined, draws);
        const { filter: normalizedFilter } = requestShape;
        const signature = JSON.stringify(requestShape);

        const useHashMode = include.includes('rows');
        const includeGroups = normalizedFilter.includeGroups === true;

        const cached = useHashMode ? undefined : queryResponseCache.get(signature);
        setQueryCacheUser(getCacheUserHandle());
        const storedQuery = !cached && useHashMode ? await readQueryCache(signature) : null;
        if (storedQuery && onFresh) {
            const stale = await this.#resultFromStoredQuery(storedQuery, includeGroups);
            void this.#fetchQuery(requestShape, signature, stale, storedQuery, useHashMode, includeGroups)
                .then(fresh => {
                    if (fresh !== stale) onFresh(fresh);
                })
                .catch(error => console.warn('[query] revalidating cached page failed:', error));
            return stale;
        }
        return this.#fetchQuery(requestShape, signature, cached ?? (storedQuery ? { token: storedQuery.token } : undefined), storedQuery, useHashMode, includeGroups);
    }

    /**
     * @param {CharacterQueryFilter} filter
     * @param {CharacterQuerySort|undefined} sort
     * @param {{ type: string, id: string }} row
     * @returns {Promise<number | null>} where the row is in the list, from 0; null if it isn't in it
     */
    async position(filter, sort, row) {
        const query = normalizedQueryRequest(filter, sort, 1, 1, []);
        return (await postJson('/api/characters/position', { filter: query.filter, sort: query.sort, row })).position;
    }

    /**
     * @param {string} owner
     * @param {CharacterQueryFilter} filter
     * @param {CharacterQuerySort|undefined} sort
     * @param {number} page
     * @param {number} pageSize
     * @param {readonly string[]} include
     */
    async pinPage(owner, filter, sort, page, pageSize, include) {
        setQueryCacheUser(getCacheUserHandle());
        await pinQueryCache(owner, [JSON.stringify(normalizedQueryRequest(filter, sort, page, pageSize, include))]);
    }

    /**
     * @param {string} owner
     */
    async unpinPages(owner) {
        setQueryCacheUser(getCacheUserHandle());
        await pinQueryCache(owner, []);
    }

    /**
     * @param {import('./query-result-cache.js').QueryCacheEntry} storedQuery
     * @param {boolean} includeGroups
     * @returns {Promise<CharacterQueryResult>}
     */
    async #resultFromStoredQuery(storedQuery, includeGroups) {
        /** @type {CharacterQueryResult} */
        const [rows, favs] = await this.#resolveHashRowSets([storedQuery.hashRows, storedQuery.favHashRows], includeGroups);
        /** @type {CharacterQueryResult} */
        const result = { seq: storedQuery.seq, token: storedQuery.token, rows: [...folderRows(storedQuery.leadRows), ...rows] };
        if (storedQuery.leadRows) resultLeadRows.set(result, storedQuery.leadRows);
        for (const field of /** @type {const} */ (['total', 'hidden', 'cursor', 'folder'])) {
            if (storedQuery[field] !== undefined) result[field] = storedQuery[field];
        }
        resultHashRows.set(result, storedQuery.hashRows);
        if (favs) {
            result.favs = favs;
            resultFavHashRows.set(result, storedQuery.favHashRows);
        }
        return result;
    }

    /**
     * @param {{filter: object, sort: object|undefined, page: number, pageSize: number, include: string[]}} requestShape
     * @param {string} signature
     * @param {CharacterQueryResult | { token: string } | undefined} cached
     * @param {import('./query-result-cache.js').QueryCacheEntry | null} storedQuery
     * @param {boolean} useHashMode
     * @param {boolean} includeGroups
     * @returns {Promise<CharacterQueryResult>}
     */
    async #fetchQuery(requestShape, signature, cached, storedQuery, useHashMode, includeGroups) {
        const { page } = requestShape;

        const fetchStamp = tagFetchStamp();
        const previousKey = page > 1 ? JSON.stringify({ ...requestShape, page: page - 1 }) : null;
        const start = previousKey === null ? null : await readQueryCursor(previousKey);
        const firstShape = start === null ? requestShape : { ...requestShape, cursor: start };
        const ask = (/** @type {typeof requestShape & { cursor?: string }} */ shape) => (useHashMode
            ? this.#queryHashMode(shape, cached, includeGroups)
            : postJson('/api/characters/query', cached ? { ...shape, ifToken: cached.token } : shape));
        let result;
        try {
            result = await ask(firstShape);
        } catch (error) {
            if (firstShape === requestShape || !(error instanceof CharacterQueryError) || error.reason !== 'invalid-cursor') throw error;
            await writeQueryCursor(/** @type {string} */ (previousKey), undefined);
            result = await ask(requestShape);
        }

        if (result?.unchanged === true && cached) {
            const queryPage = 'rows' in cached || !storedQuery ? /** @type {CharacterQueryResult} */ (cached) : await this.#resultFromStoredQuery(storedQuery, includeGroups);
            stampRowsTagFetch(queryPage, fetchStamp);
            return queryPage;
        }

        if (result?.more === true) {
            result = await this.#fillPage(result, requestShape, useHashMode, includeGroups);
        }
        let usedStoredPage = false;
        if (result && typeof result.token === 'string' && result.token.length > 0) {
            if (!useHashMode) {
                if (queryResponseCache.size >= QUERY_RESPONSE_CACHE_LIMIT) queryResponseCache.clear();
                queryResponseCache.set(signature, result);
            }
            const hashRows = resultHashRows.get(result);
            if (hashRows) {
                /** @type {import('./query-result-cache.js').QueryCacheEntry} */
                const entry = { hashRows, token: result.token, seq: result.seq };
                for (const field of /** @type {const} */ (['total', 'hidden', 'cursor', 'folder'])) {
                    if (result[field] !== undefined) entry[field] = result[field];
                }
                const favHashRows = resultFavHashRows.get(result);
                if (favHashRows) entry.favHashRows = favHashRows;
                const leadRows = resultLeadRows.get(result);
                if (leadRows) entry.leadRows = leadRows;
                void writeQueryCache(signature, entry);
                usedStoredPage = true;
            }
        }
        if (result && !usedStoredPage) void writeQueryCursor(signature, typeof result.cursor === 'string' ? result.cursor : undefined);

        stampRowsTagFetch(result, fetchStamp);
        return result;
    }

    /**
     * @param {CharacterQueryResult & {more?: boolean}} first
     * @param {{filter: object, sort: object|undefined, page: number, pageSize: number, include: string[]}} requestShape
     * @param {boolean} useHashMode
     * @param {boolean} includeGroups
     * @returns {Promise<CharacterQueryResult>}
     */
    async #fillPage(first, requestShape, useHashMode, includeGroups) {
        const rows = [...(first.rows ?? [])];
        const hashRows = [...(resultHashRows.get(first) ?? [])];
        let nameStyles = first.nameStyles;
        let last = first;
        const include = requestShape.include.filter(part => part !== 'hidden');
        const continued = { ...requestShape, ...(requestShape.draws ? { drawsMore: true } : {}) };
        delete continued.favs;
        while (last.more === true && typeof last.cursor === 'string' && rows.length < requestShape.pageSize) {
            const shape = { ...continued, include, pageSize: requestShape.pageSize - rows.length, cursor: last.cursor };
            last = useHashMode ? await this.#queryHashMode(shape, undefined, includeGroups) : await postJson('/api/characters/query', shape);
            rows.push(...(last.rows ?? []));
            hashRows.push(...(resultHashRows.get(last) ?? []));
            if (last.nameStyles) nameStyles = { styles: { ...nameStyles?.styles, ...last.nameStyles.styles }, things: { ...nameStyles?.things, ...last.nameStyles.things } };
        }
        /** @type {CharacterQueryResult} */
        const result = { ...first, rows, seq: last.seq, token: last.token, ...(nameStyles ? { nameStyles } : {}) };
        if (useHashMode) resultHashRows.set(result, hashRows);
        const favHashRows = resultFavHashRows.get(first);
        if (favHashRows) resultFavHashRows.set(result, favHashRows);
        const leadRows = resultLeadRows.get(first);
        if (leadRows) resultLeadRows.set(result, leadRows);
        delete result.more;
        if (last.total !== undefined) result.total = last.total;
        if (typeof last.cursor === 'string') result.cursor = last.cursor;
        else delete result.cursor;
        if (first.hidden !== undefined) {
            const approx = typeof first.hidden === 'string' && first.hidden.startsWith('~');
            const hidden = Math.max(0, Number(approx ? String(first.hidden).slice(1) : first.hidden) - (rows.length - (first.rows?.length ?? 0)));
            result.hidden = approx ? `~${hidden}` : hidden;
        }
        return result;
    }

    /**
     * @param {{filter: object, sort: object|undefined, page: number, pageSize: number, include: string[]}} requestShape
     * @param {CharacterQueryResult|undefined} cached
     * @param {boolean} includeGroups
     * @returns {Promise<CharacterQueryResult|{unchanged: true}>}
     */
    async #queryHashMode(requestShape, cached, includeGroups) {
        const hashInclude = requestShape.include.map(part => part === 'rows' ? 'hashes' : part);
        const body = { ...requestShape, include: hashInclude };
        if (cached) body.ifToken = cached.token;

        const decoded = await postHashQuery(body);
        if (decoded?.unchanged === true) {
            return decoded;
        }

        /** @type {CharacterQueryResult} */
        const result = { seq: decoded.seq, token: decoded.token };
        if (decoded.total !== undefined) result.total = decoded.totalApprox ? `~${decoded.total}` : decoded.total;
        if (decoded.hidden !== undefined) result.hidden = decoded.hiddenApprox ? `~${decoded.hidden}` : decoded.hidden;
        if (decoded.more) result.more = true;
        if (decoded.cursor !== undefined) result.cursor = decoded.cursor;
        if (decoded.nameStyles !== undefined) result.nameStyles = decoded.nameStyles;
        if (decoded.folder !== undefined) result.folder = decoded.folder;
        const [rows, favs] = await this.#resolveHashRowSets([decoded.hashRows, decoded.favHashRows], includeGroups);
        result.rows = [...folderRows(decoded.leadRows), ...rows];
        resultHashRows.set(result, decoded.hashRows);
        if (decoded.leadRows.length > 0) resultLeadRows.set(result, decoded.leadRows);
        if (favs) {
            result.favs = favs;
            resultFavHashRows.set(result, decoded.favHashRows);
        }
        return result;
    }

    /**
     * @param {[ReturnType<typeof deserializeQueryHashesBinary>['hashRows'], ReturnType<typeof deserializeQueryHashesBinary>['hashRows'] | undefined]} sets page rows, then favorites (which always include groups)
     * @param {boolean} includeGroups
     * @returns {Promise<[Array<Character|{type: 'character'|'group', item: Character|object}>, Array<{type: 'character'|'group', item: Character|object}> | undefined]>}
     */
    async #resolveHashRowSets([hashRows, favHashRows], includeGroups) {
        const all = favHashRows ? [...hashRows, ...favHashRows] : hashRows;
        const charHashRows = all.filter(r => !r.isGroup);
        const groupHashRows = all.filter(r => r.isGroup && (includeGroups || favHashRows?.includes(r)));

        const [resolvedChars, resolvedGroups] = await Promise.all([
            charHashRows.length > 0 ? this.#resolveCharacterHashRows(charHashRows) : new Map(),
            groupHashRows.length > 0 ? this.#resolveGroupHashRows(groupHashRows) : new Map(),
        ]);

        const resolve = (/** @type {typeof hashRows} */ rows, /** @type {boolean} */ withGroups) => rows.map(hr => {
            if (hr.isGroup) {
                const group = resolvedGroups.get(hr.id);
                if (!group) return undefined;
                return withGroups ? { type: 'group', item: group } : undefined;
            }
            const character = resolvedChars.get(hr.id);
            if (!character) return undefined;
            return withGroups ? { type: 'character', item: character } : character;
        }).filter(Boolean);

        return [resolve(hashRows, includeGroups), favHashRows ? /** @type {any} */ (resolve(favHashRows, true)) : undefined];
    }

    /**
     * @param {ReturnType<typeof deserializeQueryHashesBinary>['hashRows']} hashRows
     * @returns {Promise<Map<string, Character>>}
     */
    async #resolveCharacterHashRows(hashRows) {
        const result = new Map();
        if (hashRows.length === 0) return result;

        const keys = hashRows.map(characterRowKey);
        const storedQuery = await readRows(/** @type {string[]} */ (keys.filter(key => key !== null)));
        const staleRows = [];

        hashRows.forEach((hr, i) => {
            const row = keys[i] === null ? undefined : storedQuery.get(/** @type {string} */ (keys[i]));
            if (row) {
                result.set(hr.id, { ...projectCachedCharacter(row), ...liveFieldsFromHashRow(hr), shallow: true });
            } else {
                staleRows.push(hr);
            }
        });

        if (staleRows.length > 0) {
            const fetched = await fetchRows(staleRows.map(hr => hr.id));
            const fetchedById = new Map(fetched.map(c => [String(c.id), c]));
            /** @type {{ key: string, row: Record<string, any> }[]} */
            const toKeep = [];
            for (const hr of staleRows) {
                const partial = fetchedById.get(hr.id);
                if (!partial) continue;
                const merged = { ...partial, ...liveFieldsFromHashRow(hr), shallow: true };
                result.set(hr.id, merged);
                const key = characterRowKey(hr);
                if (key !== null && !partial.damaged) toKeep.push({ key, row: projectCachedCharacter(merged) });
            }
            await keepRows(toKeep);
        }

        return result;
    }

    /**
     * @param {ReturnType<typeof deserializeQueryHashesBinary>['hashRows']} hashRows
     * @returns {Promise<Map<string, object>>}
     */
    async #resolveGroupHashRows(hashRows) {
        const result = new Map();
        if (hashRows.length === 0) return result;

        const keys = hashRows.map(groupRowKey);
        const storedQuery = await readRows(keys);
        const staleRows = [];

        hashRows.forEach((hr, i) => {
            const row = storedQuery.get(keys[i]);
            if (row) {
                result.set(hr.id, { ...row, ...liveFieldsFromHashRow(hr), id: hr.id });
            } else {
                staleRows.push(hr);
            }
        });

        if (staleRows.length > 0) {
            const fetched = await fetchRows(staleRows.map(hr => hr.id));
            const fetchedById = new Map(fetched.map(g => [g.id, g]));
            /** @type {{ key: string, row: Record<string, any> }[]} */
            const toKeep = [];
            for (const hr of staleRows) {
                const partial = fetchedById.get(hr.id);
                if (!partial) continue;
                result.set(hr.id, { ...partial, ...liveFieldsFromHashRow(hr), id: hr.id });
                if (!partial.damaged) toKeep.push({ key: groupRowKey(hr), row: partial });
            }
            await keepRows(toKeep);
        }

        return result;
    }

    /**
     * @param {string[]} ids
     * @returns {Promise<Record<string, boolean>>}
     */
    async exists(ids) {
        return postJson('/api/characters/exists', { ids });
    }

    /**
     * @param {(change: import('./entity-store.js').EntityChange<Character>) => void} fn
     * @returns {() => void}
     */
    onChange(fn) {
        return this.store.onChange(fn);
    }
}

export const characterRepository = new CharacterRepository();
