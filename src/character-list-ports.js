import * as v from 'valibot';

import { DEFAULT_SIZE, keptOrder, NOTHING_SELECTED, PAGE_SIZES, parsedSearch, place, rangesOf, rowId, searchOf } from '@st/character-browser/protocol';
import { listKey } from '@st/character-browser/server';
import { charactersThere, firstRowsOf, positionIn, readList, selectedIn } from './character-list.js';
import { changeSavedView, createSavedView, deleteSavedView, getSavedView, listSavedViews, moveSavedView } from './saved-views.js';
import { settingsDocumentOf } from './settings-documents.js';
import { tagSortOf } from './tag-ports.js';
import { userStore } from './user-stores.js';

/** @typedef {import('@st/server-ui').User} User */
/** @typedef {import('@st/server-ui').ViewContext} ViewContext */
/** @typedef {import('@st/character-browser/protocol').ListState} ListState */
/** @typedef {import('@st/character-browser/protocol').Filters} Filters */
/** @typedef {import('@st/character-browser/protocol').CharacterRow} CharacterRow */
/** @typedef {import('@st/character-browser/protocol').Picture} Picture */
/** @typedef {import('@st/character-browser/protocol').RankedTag} RankedTag */
/** @typedef {import('@st/character-browser/protocol').ListTag} ListTag */
/** @typedef {import('./library-engine.js').LibraryEngine} LibraryEngine */

/** @param {User} user */
const libOf = async user => (await userStore(/** @type {any} */ (user.directories), user.handle)).lib;

/** @param {User} user */
function documentOf(user) {
    const document = settingsDocumentOf(user.directories);
    if (!document) throw new Error(`settings not open for ${user.handle}`);
    return document;
}

// ----- The tab's state, in its settings -----

const NAMES = ['search', 'search_sort', 'tag_filters', 'tag_mode', 'ranges', 'folder_case', 'sort_field', 'sort_order', 'sort_rule',
    'random_seed', 'page', 'page_size', 'place', 'view_id', 'view_name', 'view_applied', 'selection', 'grid', 'tag_bar_shown', 'search_form_visible'];
const PREFIX = 'character_list/';

/** @param {ViewContext} context */
async function storedSettings({ user, session, device }) {
    const document = documentOf(user);
    const found = document.resolve(await document.placesOf({ session, device }), NAMES.map(name => `${PREFIX}${name}`));
    return Object.fromEntries(NAMES.map(name => [name, /** @type {any} */ (found[`${PREFIX}${name}`]?.value)]));
}

const strings = (/** @type {unknown} */ list) => (Array.isArray(list) ? list.filter(each => typeof each === 'string') : []);
const FAVORITES = /** @type {const} */ ({ SELECTED: true, EXCLUDED: false });

/**
 * @param {Record<string, any>} stored by name
 * @returns {import('@st/character-browser/protocol').Order}
 */
function orderIn({ sort_field: field = 'name', sort_order: order, random_seed: seed }) {
    if (order === 'random') return { field: 'random', order: 'asc', seed: Number(seed) || 0 };
    return { field: String(field), order: order === 'desc' ? 'desc' : 'asc' };
}

/**
 * @param {Record<string, any>} stored by name
 * @returns {Filters}
 */
function filtersIn(stored) {
    const { search, search_sort: isBySearch, tag_filters: tags, tag_mode: mode, ranges, folder_case: folder } = stored;
    const text = typeof search === 'string' ? search.trim() : '';
    const order = orderIn(stored);
    return {
        ...parsedSearch(text),
        tags: { include: strings(tags?.selected), exclude: strings(tags?.excluded), mode: mode === 'or' ? 'or' : 'and' },
        fav: FAVORITES[/** @type {keyof typeof FAVORITES} */ (tags?.favorites)],
        ranges: rangesOf(ranges ?? undefined),
        sort: isBySearch === true && text !== '' ? { field: 'search', order: 'asc', tie: order } : order,
        folderCase: typeof folder === 'string' && folder !== '' ? folder : 'none',
    };
}

const spans = (/** @type {unknown} */ list) => (Array.isArray(list) ? list.filter(span => Array.isArray(span) && span.length === 2 && span.every(Number.isSafeInteger)) : []);
const positions = (/** @type {unknown} */ list) => Object.fromEntries((Array.isArray(list) ? list : [])
    .filter(pair => Array.isArray(pair) && /^[1-9]\d*$/.test(pair[0]) && Number.isSafeInteger(pair[1])));

/**
 * @param {any} stored
 * @returns {import('@st/character-browser/protocol').Selection}
 */
function selectionIn(stored) {
    if (typeof stored !== 'object' || stored === null) return NOTHING_SELECTED;
    const { selecting, all, ranges, excludeRanges, include, exclude, last } = stored;
    return {
        selecting: selecting === true,
        all: all === true,
        ranges: spans(ranges),
        excludeRanges: spans(excludeRanges),
        include: positions(include),
        exclude: positions(exclude),
        last: Number.isSafeInteger(last?.position) ? { position: last.position, selected: last.selected === true } : null,
    };
}

/**
 * @param {Record<string, any>} stored by name
 * @returns {ListState}
 */
function stateIn(stored) {
    const { view_id: id, view_applied: applied } = stored;
    const size = Number(stored.page_size);
    const at = v.safeParse(place, stored.place);
    const filters = filtersIn(stored);
    return {
        filters,
        page: Math.max(1, Math.trunc(Number(stored.page)) || 1),
        size: Number.isSafeInteger(size) && size > 0 ? Math.min(size, PAGE_SIZES[PAGE_SIZES.length - 1]) : DEFAULT_SIZE,
        place: at.success ? at.output : null,
        grid: stored.grid !== false,
        tagBar: stored.tag_bar_shown === true,
        searchForm: stored.search_form_visible === true,
        saved: typeof id === 'string' && applied?.id === id
            ? { id, name: String(applied.name ?? stored.view_name ?? ''), filters: savedFilters(applied.view, filters.sort) } : null,
        selection: selectionIn(stored.selection),
    };
}

/**
 * A stored view, of which any part may be missing or not as expected.
 * @param {any} view
 * @returns {Partial<Filters>}
 */
function viewIn(view) {
    const { text, conditions, tags, fav, ranges, sort, folderCase } = view ?? {};
    return {
        ...(typeof text === 'string' ? { text } : {}),
        ...(Array.isArray(conditions) ? { conditions } : {}),
        tags: { include: strings(tags?.include), exclude: strings(tags?.exclude), mode: tags?.mode === 'or' ? 'or' : 'and' },
        ...(typeof fav === 'boolean' ? { fav } : {}),
        ranges: rangesOf(ranges ?? undefined),
        ...(typeof sort?.field === 'string' ? { sort } : {}),
        ...(typeof folderCase === 'string' && folderCase !== '' ? { folderCase } : {}),
    };
}

/**
 * @param {any} view
 * @param {import('@st/character-browser/protocol').Sort} sort where it has none
 * @returns {Filters}
 */
const savedFilters = (view, sort) => ({ text: '', conditions: [], tags: { include: [], exclude: [], mode: 'and' }, sort: keptOrder(sort), folderCase: 'none', ...viewIn(view) });

/**
 * By name; undefined for what is as if nothing was stored.
 * @param {ListState} state
 * @returns {Record<string, unknown>}
 */
function settingsOf({ filters, page, size, place, grid, tagBar, searchForm, saved, selection }) {
    const { include, exclude, mode } = filters.tags;
    const { field, order, seed } = keptOrder(filters.sort);
    const isRandom = field === 'random';
    const { selecting, all, ranges, excludeRanges, last } = selection;
    const isSelected = selecting || all || ranges.length > 0 || Object.keys(selection.include).length > 0;
    return {
        search: searchOf(filters) || undefined,
        search_sort: filters.sort.field === 'search' || undefined,
        tag_filters: include.length + exclude.length === 0 && filters.fav === undefined ? undefined
            : { selected: include, excluded: exclude, ...(filters.fav === undefined ? {} : { favorites: filters.fav ? 'SELECTED' : 'EXCLUDED' }) },
        tag_mode: mode === 'or' ? 'or' : undefined,
        ranges: filters.ranges,
        folder_case: filters.folderCase === 'none' ? undefined : filters.folderCase,
        sort_field: isRandom ? 'name' : field,
        sort_order: isRandom ? 'random' : order,
        sort_rule: field === 'fav' ? 'boolean' : undefined,
        random_seed: isRandom ? seed : undefined,
        page: page === 1 ? undefined : page,
        page_size: size,
        place: place ?? undefined,
        view_id: saved?.id,
        view_name: saved?.name,
        view_applied: saved ? { id: saved.id, name: saved.name, view: saved.filters } : undefined,
        selection: isSelected ? { selecting, all, ranges, excludeRanges, include: Object.entries(selection.include), exclude: Object.entries(selection.exclude), last } : undefined,
        grid,
        tag_bar_shown: tagBar,
        search_form_visible: searchForm,
    };
}

/** @type {import('@st/character-browser/server').Ports['state']} */
const statePorts = {
    read: async context => stateIn(await storedSettings(context)),
    async write(context, state) {
        const stored = await storedSettings(context);
        const before = settingsOf(stateIn(stored));
        const after = settingsOf(state);
        const isStored = (/** @type {string} */ name) => stored[name] !== undefined && stored[name] !== null;
        const altered = NAMES.filter(name => JSON.stringify(before[name]) !== JSON.stringify(after[name]) || (after[name] === undefined && isStored(name)));
        if (altered.length === 0) return;
        await documentOf(context.user).statePlace({ level: 'tab', id: context.session }, {
            set: Object.fromEntries(altered.flatMap(name => (after[name] === undefined ? [] : [[`${PREFIX}${name}`, after[name]]]))),
            delete: altered.filter(name => after[name] === undefined).map(name => `${PREFIX}${name}`),
        }, { actor: { user: context.user.handle, session: context.session } });
    },
};

// ----- Rows -----

// More than the most a row shows of it.
const DESCRIPTION_MAX = 400;

const pictureOf = (/** @type {any} */ { thumbnail, thumbnail_still: still }) => /** @type {Picture} */ ({ url: thumbnail ?? null, ...(still ? { still } : {}) });

/**
 * @param {{ id: bigint, fav: boolean, item: Record<string, unknown> }} row
 * @returns {CharacterRow}
 */
function characterRow({ id, fav, item }) {
    const { name, avatar, damaged, data, tag_ids: tags } = /** @type {any} */ (item);
    const notes = String(data?.creator_notes ?? '');
    return {
        id: String(id),
        name: String(name ?? ''),
        file: String(avatar ?? ''),
        picture: pictureOf(item),
        favorite: fav,
        damaged: damaged === true,
        description: notes.length > DESCRIPTION_MAX ? `${notes.slice(0, DESCRIPTION_MAX)}…` : notes,
        creator: String(data?.creator ?? ''),
        version: String(data?.character_version ?? ''),
        tags: strings(tags),
    };
}

/**
 * @param {import('./list-folders.js').FolderRow} folder
 * @returns {import('@st/character-browser/protocol').FolderRow}
 */
const folderRow = ({ id, name, thing = '', open = false, count = 0, countApprox = false, members = [] }) => ({
    id, name, thing, open, count: `${countApprox ? '~' : ''}${count}`, pictures: members.map(pictureOf),
});

const rowAt = (/** @type {string} */ row) => {
    const [, type = '', id = ''] = /^([^:]*):(.*)$/s.exec(row) ?? [];
    return { type, id };
};

// ----- Tags -----

const listTag = (/** @type {import('@st/tags/protocol').Tag} */ { id, name, thing }) => /** @type {ListTag} */ ({ id, name, thing });

const TAG_IDS_PAGE = 500;

/** @type {import('@st/character-browser/server').Ports['tags']} */
const tagsPorts = {
    async now(user, ids, order) {
        if (ids.length === 0) return new Map();
        const { tags } = await libOf(user);
        const into = new Map((await tags.status(ids)).map((status, i) => [ids[i], status?.state === 'deleted' ? status.into ?? null : status ? ids[i] : null]));
        const wanted = [...new Set([...into.values()].flatMap(id => id ?? []))];
        /** @type {Map<string, RankedTag>} */
        const found = new Map();
        /** @type {string | null} */
        let cursor = null;
        do {
            const page = await tags.query({ sort: /** @type {any} */ (order), ids: wanted, pageSize: TAG_IDS_PAGE, cursor });
            if (page === 'invalid-cursor') throw new Error('the tags’ own cursor is invalid');
            for (const { id, name, thing, folder_type: type, is_hidden_on_character_card: hidden } of /** @type {any[]} */ (page.rows)) {
                found.set(id, { id, name: typeof name === 'string' ? name : id, thing: String(thing), folder: type === 'OPEN' || type === 'CLOSED', hidden: hidden === true, rank: found.size });
            }
            cursor = page.cursor;
        } while (cursor !== null);
        return new Map(ids.map(id => [id, found.get(into.get(id) ?? '') ?? null]));
    },
    async used(user, order, { limit, cursor }) {
        const page = await (await libOf(user)).tags.query({ sort: /** @type {any} */ (order), used: true, pageSize: limit, cursor });
        if (page === 'invalid-cursor') return { rows: [], next: null };
        return { rows: /** @type {any[]} */ (page.rows).map(listTag), next: page.cursor };
    },
    async folders(user, order, { search, limit, cursor }) {
        const page = await (await libOf(user)).tags.query({ sort: /** @type {any} */ (order), folderType: 'OPEN', pageSize: limit, cursor, ...(search === '' ? {} : { contains: search }) });
        if (page === 'invalid-cursor') return { rows: [], next: null };
        return { rows: /** @type {any[]} */ (page.rows).map(listTag), next: page.cursor };
    },
    async on(user, characters) {
        const carried = await (await libOf(user)).tags.tagIdsFor(characters.map(BigInt));
        return characters.map(id => carried[id] ?? []);
    },
};

// ----- Saved views -----

const named = (/** @type {{ id: string, name: string }} */ { id, name }) => ({ id, name });
const storedFilters = (/** @type {Filters} */ filters) => ({ ...filters, ranges: filters.ranges, fav: filters.fav });

/** @type {import('@st/character-browser/server').Ports['saved']} */
const savedPorts = {
    async list(user, search, { limit, cursor }) {
        const { views, more, last } = await listSavedViews(user.directories, { contains: search, limit, after: cursor === null ? null : Number(cursor) });
        return { rows: views.map(named), next: more && last !== null ? String(last) : null };
    },
    async get(user, id) {
        const saved = await getSavedView(user.directories, id);
        return saved && { ...named(saved), view: viewIn(saved.view) };
    },
    create: async (user, name, filters) => named(await createSavedView(user.directories, { name, view: storedFilters(filters) })),
    async change(user, id, { name, filters }) {
        const saved = await changeSavedView(user.directories, id, { ...(name === undefined ? {} : { name }), ...(filters === undefined ? {} : { view: storedFilters(filters) }) });
        return saved && named(saved);
    },
    delete: async (user, id) => void await deleteSavedView(user.directories, id),
    move: async (user, id, anchor, side) => await moveSavedView(user.directories, id, { anchor, side }) !== 'missing',
};

// ----- What was seen of lists -----

const SEEN = 'characterList.seen';
const SEEN_LANE = -3;
const LISTS_KEPT = 30;
const ROWS_KEPT = 5000;
const OLD_SEEN = 'character_list/search_read_progress';

const seenKey = (/** @type {string} */ key) => `${SEEN}.${key}`;
const meta = (/** @type {string} */ key, /** @type {unknown} */ value) => ({ kind: 'metaValue', key, ...(value === undefined ? {} : { json: JSON.stringify(value) }) });

/**
 * @param {LibraryEngine} lib
 * @param {string} key
 * @returns {Promise<string[]>} the rows, those seen last at the end
 */
async function seenIn(lib, key) {
    const [json] = await lib.store.meta([seenKey(key)]);
    return json ? JSON.parse(json) : [];
}

/**
 * Takes over what a setting kept of all lists together.
 * @param {User} user
 * @param {LibraryEngine} lib
 */
async function takeOldSeen(user, lib) {
    const [index] = await lib.store.meta([SEEN]);
    if (index !== null) return;
    const document = documentOf(user);
    const old = document.resolve([], [OLD_SEEN])[OLD_SEEN]?.value;
    /** @type {Map<string, string[]>} */
    const lists = new Map();
    for (const entry of Array.isArray(old) ? old.slice(-LISTS_KEPT) : []) {
        const [key, rows] = Array.isArray(entry) ? entry : [];
        if (typeof key !== 'string' || !Array.isArray(rows)) continue;
        try {
            lists.set(listKey(JSON.parse(key)), rows.flatMap(row => (typeof row?.[0] === 'string' ? [row[0]] : [])).slice(-ROWS_KEPT));
        } catch {
            // Not the key of a list.
        }
    }
    await lib.store.commit([...[...lists].map(([key, rows]) => meta(seenKey(key), rows)), meta(SEEN, [...lists.keys()])]);
    if (old !== undefined) await document.statePlace({ level: 'user' }, { set: {}, delete: [OLD_SEEN] }, { actor: { user: user.handle, session: null } });
}

/**
 * @param {User} user
 * @param {string} key
 * @param {(rows: string[]) => string[]} change
 */
async function changeSeen(user, key, change) {
    const lib = await libOf(user);
    await lib.serialized(SEEN_LANE, SEEN, async () => {
        await takeOldSeen(user, lib);
        const rows = change(await seenIn(lib, key)).slice(-ROWS_KEPT);
        const [index] = await lib.store.meta([SEEN]);
        /** @type {string[]} */
        const before = index ? JSON.parse(index) : [];
        const keys = [...before.filter(each => each !== key), key];
        const dropped = keys.splice(0, Math.max(0, keys.length - LISTS_KEPT));
        await lib.store.commit([meta(seenKey(key), rows), meta(SEEN, keys), ...dropped.map(each => meta(seenKey(each), undefined))]);
    });
}

/** @type {import('@st/character-browser/server').Ports['seen']} */
const seenPorts = {
    async unread(user, key, rows) {
        const lib = await libOf(user);
        if ((await lib.store.meta([SEEN]))[0] === null) await lib.serialized(SEEN_LANE, SEEN, () => takeOldSeen(user, lib));
        const seen = new Set(await seenIn(lib, key));
        return rows.filter(row => !seen.has(row));
    },
    read: (user, key, rows) => changeSeen(user, key, (seen) => {
        const now = new Set(rows);
        return [...seen.filter(row => !now.has(row)), ...rows];
    }),
    forget: (user, key, rows) => changeSeen(user, key, (seen) => {
        const now = new Set(rows);
        return seen.filter(row => !now.has(row));
    }),
};

/**
 * @param {Pick<import('@st/character-browser/server').Ports, 'nameStylesOf' | 'run' | 'namesRoles'>} o
 * @returns {import('@st/character-browser/server').Ports}
 */
export const characterListPorts = ({ nameStylesOf, run, namesRoles }) => ({
    nameStylesOf,
    run,
    namesRoles,
    state: statePorts,
    tagOrder: tagSortOf,
    async auxiliary({ user, session, device }) {
        const document = documentOf(user);
        return document.resolve(await document.placesOf({ session, device }), ['aux_field']).aux_field?.value === 'creator' ? 'creator' : 'version';
    },
    async list(user, query, page) {
        const { folders, rows, total, approximate, folder } = await readList(await libOf(user), query, page);
        return { folders: folders.map(folderRow), rows: rows.map(characterRow), total, approximate, folder };
    },
    position: async (user, query, row) => positionIn(await libOf(user), query, rowAt(row)),
    async firstRows(user, query, limit) {
        const { folders, ids } = await firstRowsOf(await libOf(user), query, limit);
        return [...folders.map(id => rowId('folder', id)), ...ids.map(id => rowId('character', id))];
    },
    async byIds(user, ids) {
        const rows = await (await libOf(user)).rows(ids.map(BigInt));
        return rows.flatMap(row => (row === null ? [] : [characterRow(row)]));
    },
    async* selected(user, query, selection, after) {
        yield* selectedIn(await libOf(user), query, selection, after);
    },
    gone: async (user, ids) => ids.length - (await charactersThere(await libOf(user), ids.map(BigInt))).length,
    tags: tagsPorts,
    saved: savedPorts,
    seen: seenPorts,
});

