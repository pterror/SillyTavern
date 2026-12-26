import { FOLDER_ORDERS, listLead, shownFolder } from './list-folders.js';
import { TYPE } from './library-engine.js';

/** @typedef {import('./library-engine.js').LibraryEngine} LibraryEngine */
/** @typedef {import('@st/character-browser/protocol').Query} Query */
/** @typedef {import('@st/character-browser/protocol').Selection} Selection */
/** @typedef {Record<string, { min?: number, max?: number }>} Ranges */

const POSITION_PAGE = 20_000;
const SELECTION_PAGE = 500;
const NAMED_PAGE = 500;

const pause = () => new Promise(resolve => setImmediate(resolve));

/**
 * A query as `LibraryEngine.query` and `listLead` take it. Only an unsearched list outside folders has folder rows and
 * leaves out what is in closed ones: a search matches by fields alone, and a folder shown is only a filter on its tag.
 * @param {LibraryEngine} lib
 * @param {Query} query
 */
async function prepared(lib, { filter, sort }) {
    const { search = '', folder, folderOrder = 'manual' } = filter;
    let { tags } = filter;
    /** @type {Ranges | undefined} */
    let ranges = filter.ranges;
    const leads = folder === 'none' && search === '';
    if (leads) {
        const closed = await lib.store.tagPage({ sort: 0, folders: true, folderType: 'CLOSED', limit: 1 });
        if (closed.ids.length > 0) ranges = { ...ranges, closed_folders: { max: 0 } };
    } else if (folder !== undefined && folder !== 'none') {
        if (tags?.mode === 'or' && tags.include.length > 0) ranges = { ...ranges, [`tag:${folder}`]: { min: 1 } };
        else tags = { include: [...new Set([...tags?.include ?? [], folder])], exclude: tags?.exclude ?? [], mode: 'and' };
    }
    const { tie } = sort;
    return {
        folderOrder: leads ? (FOLDER_ORDERS.has(folderOrder) ? folderOrder : 'manual') : null,
        asked: {
            within: { characters: true },
            tags,
            fav: filter.fav,
            ranges,
            sortField: sort.field,
            sortOrder: sort.order,
            seed: sort.seed,
            ...(tie ? { tieSortField: tie.field, tieSortOrder: tie.order, tieSeed: tie.seed } : {}),
            ...(search === '' ? {} : { search }),
        },
        members: sort.field === 'search' ? { sortField: tie?.field, sortOrder: tie?.order, seed: tie?.seed } : { sortField: sort.field, sortOrder: sort.order, seed: sort.seed },
    };
}

const noFolders = (/** @type {{ offset: number, limit: number, cursor?: string }} */ { offset, limit, cursor }) => ({ rows: [], entities: { offset, limit, cursor }, cursor: undefined, total: undefined });

/**
 * A page of the list, folders first.
 * @param {LibraryEngine} lib
 * @param {Query} query
 * @param {{ offset: number, limit: number }} o
 */
export async function readList(lib, query, { offset, limit }) {
    const { folderOrder, asked, members } = await prepared(lib, query);
    const lead = folderOrder === null ? noFolders({ offset, limit })
        : await listLead(lib, { order: folderOrder, offset, limit, cursor: undefined, includeTotal: true });
    if (lead === 'invalid-cursor') throw new Error('invalid cursor without a cursor');
    const [folders, page, folder] = await Promise.all([
        lib.withFolderMembers(lead.rows, { ...members, within: asked.within }),
        lib.query({ ...asked, offset: lead.entities.offset, limit: lead.entities.limit, includeRows: lead.entities.limit > 0 }),
        query.filter.folder === undefined || query.filter.folder === 'none' ? undefined : shownFolder(lib, query.filter.folder),
    ]);
    if (page === 'invalid-cursor') throw new Error('invalid cursor without a cursor');
    return {
        folders,
        rows: page.rows ?? [],
        total: Number(page.total) + (lead.total?.count ?? 0),
        approximate: !!page.approxTotal || !!lead.total?.approx,
        folder: folder ?? null,
    };
}

/**
 * The ids of the list's rows from `offset` on, a page at a time.
 * @param {LibraryEngine} lib
 * @param {Query} query
 * @param {{ offset?: number, limit: number }} o
 * @returns {AsyncGenerator<{ position: number, folders: string[], ids: string[] }, void, undefined>} `position`: of the first of them
 */
async function* idsOf(lib, query, { offset = 0, limit }) {
    const { folderOrder, asked } = await prepared(lib, query);
    let position = offset;
    /** @type {string | undefined} */
    let cursor;
    do {
        const lead = folderOrder === null ? noFolders({ offset, limit, cursor })
            : await listLead(lib, { order: folderOrder, offset, limit, cursor, includeTotal: false });
        if (lead === 'invalid-cursor') throw new Error('the list’s own cursor is invalid');
        const { entities } = lead;
        const page = entities.limit === 0 ? { ids: [], cursor: lead.cursor }
            : await lib.query({ ...asked, offset: entities.cursor === undefined ? entities.offset : 0, limit: entities.limit, cursor: entities.cursor, includeIds: true, includeRows: false, includeTotal: false });
        if (page === 'invalid-cursor') throw new Error('the list’s own cursor is invalid');
        const folders = lead.rows.map(row => row.id);
        const ids = page.ids ?? [];
        yield { position, folders, ids };
        position += folders.length + ids.length;
        cursor = page.cursor;
    } while (cursor !== undefined);
}

/**
 * Where a row is in the list, from 0; null if it isn't in it.
 * @param {LibraryEngine} lib
 * @param {Query} query
 * @param {{ type: string, id: string }} row
 * @returns {Promise<number | null>}
 */
export async function positionIn(lib, query, { type, id }) {
    const isFolder = type === 'folder';
    if (!isFolder) {
        if (!/^[1-9]\d*$/.test(id)) return null;
        // Asked alone first, so that the list isn't gone through for a row it doesn't have.
        const { asked } = await prepared(lib, query);
        const alone = await lib.query({ ...asked, ids: [BigInt(id)], limit: 1, includeIds: true, includeRows: false, includeTotal: false });
        if (alone === 'invalid-cursor' || !alone.ids?.includes(id)) return null;
    }
    for await (const { position, folders, ids } of idsOf(lib, query, { limit: POSITION_PAGE })) {
        const at = (isFolder ? folders : ids).indexOf(id);
        if (at !== -1) return position + (isFolder ? 0 : folders.length) + at;
        if (isFolder && ids.length > 0) return null;
    }
    return null;
}

/**
 * The first rows of the list, in its order.
 * @param {LibraryEngine} lib
 * @param {Query} query
 * @param {number} limit
 * @returns {Promise<{ folders: string[], ids: string[] }>}
 */
export async function firstRowsOf(lib, query, limit) {
    /** @type {{ folders: string[], ids: string[] }} */
    const first = { folders: [], ids: [] };
    for await (const { folders, ids } of idsOf(lib, query, { limit })) {
        first.folders.push(...folders);
        first.ids.push(...ids);
        if (first.folders.length + first.ids.length >= limit) break;
    }
    return first;
}

/**
 * Those of `ids` that are characters in the library, in that order.
 * @param {LibraryEngine} lib
 * @param {bigint[]} ids
 * @returns {Promise<bigint[]>}
 */
export async function charactersThere(lib, ids) {
    const found = ids.length > 0 ? await lib.entities(ids, { fields: [], lists: [] }) : [];
    return ids.filter((_, i) => {
        const entity = found[i];
        return entity && (entity.damaged || (!entity.binned && entity.type === TYPE.character));
    });
}

/**
 * The selected characters that are there, page by page. A page read when the list has changed since the last one may
 * miss one or have one again, as positions are all a selection keeps of most of them.
 * @param {LibraryEngine} lib
 * @param {Query} query of the list it was made in
 * @param {Selection} selection
 * @param {string | null} [after] a `next`
 * @returns {AsyncGenerator<{ ids: string[], next: string }, void, undefined>} `next`: continues after them
 */
export async function* selectedIn(lib, query, selection, after = null) {
    const [, part = 'p', at = '0'] = /^([pi])(\d+)$/.exec(after ?? '') ?? [];
    if (part === 'p') {
        const start = Number(at);
        /** @type {[number, number][]} */
        const spans = selection.all ? [[0, Infinity]] : selection.ranges;
        const isLeftOut = (/** @type {number} */ position) => selection.excludeRanges.some(([from, to]) => position >= from && position <= to);
        for (const [from, to] of spans) {
            if (to < start) continue;
            for await (const { position, folders, ids } of idsOf(lib, query, { offset: Math.max(from, start), limit: SELECTION_PAGE })) {
                const first = position + folders.length;
                const chosen = ids.filter((id, i) => first + i <= to && !isLeftOut(first + i) && !Object.hasOwn(selection.exclude, id) && !Object.hasOwn(selection.include, id));
                const next = Math.min(first + ids.length, to + 1);
                yield { ids: chosen, next: `p${next}` };
                if (first + ids.length > to) break;
                await pause();
            }
        }
    }
    const named = Object.keys(selection.include);
    for (let i = part === 'i' ? Number(at) : 0; i < named.length; i += NAMED_PAGE) {
        const there = await charactersThere(lib, named.slice(i, i + NAMED_PAGE).map(BigInt));
        yield { ids: there.map(String), next: `i${i + NAMED_PAGE}` };
    }
}
