/**
 * Leading rows of the unsearched main character list (folder case "none"): its folders, open and closed. They precede
 * all characters and groups and count as rows for paging, totals and cursors. That list leaves out closed folders'
 * characters; an open folder's are listed there too. A search or a folder case has no leading rows.
 */

export const FOLDER_ORDERS = new Set(['alphabetical', 'by_entries', 'manual']);

/** Prefix of a cursor for a page ending inside the folders; followed by the tag query's cursor. */
const FOLDER_CURSOR = 'f';

/**
 * @param {string | undefined} cursor
 * @returns {boolean} true for a cursor that `listLead` gave, ending inside the folders
 */
export function isFolderCursor(cursor) {
    return typeof cursor === 'string' && cursor.startsWith(FOLDER_CURSOR);
}
const SCAN_BATCH = 200;
/** Folder count cap; above it the folders' share of a total is a lower bound. */
const COUNT_CAP = 20_000;

/**
 * `members` and the thumbnails are a group row's (`LibraryEngine.withFolderMembers`): the folder's first characters in
 * the list's sort, drawn as a group's collage.
 * @typedef {{ id: string, name: string, thing?: string, count: number, countApprox: boolean, open?: true, members?: string[], avatar_thumbnail?: null, member_thumbnails?: Record<string, string | null>, member_thumbnails_still?: Record<string, string> }} FolderRow
 * @typedef {{ id: string, name: string, thing: string }} ShownFolder the folder a folder case lists
 */

/**
 * Folders in `order` after cursor `after`: skips `skip`, then takes up to `take`.
 * @param {any} lib
 * @param {{ order: string, after: string | null, skip: number, take: number }} o
 * @returns {Promise<{ rows: FolderRow[], skipped: number, cursor: string | null, exhausted: boolean } | 'invalid-cursor'>}
 */
async function scanFolders(lib, { order, after, skip, take }) {
    /** @type {FolderRow[]} */
    const rows = [];
    let skipped = 0;
    let cursor = after;
    for (;;) {
        const rowsNeeded = (skip - skipped) + (take - rows.length);
        if (rowsNeeded <= 0) return { rows, skipped, cursor, exhausted: false };
        // Page size never exceeds what is still needed, so every folder is used and the cursor is exact.
        const tagPage = await lib.tags.query({
            sort: order,
            folders: true,
            counts: take > rows.length,
            pageSize: Math.min(rowsNeeded, SCAN_BATCH),
            cursor,
        });
        if (tagPage === 'invalid-cursor') return tagPage;
        for (const row of tagPage.rows) {
            if (skipped < skip) {
                skipped++;
                continue;
            }
            rows.push({
                id: String(row.id),
                name: String(row.name ?? ''),
                ...(row.thing === undefined ? {} : { thing: String(row.thing) }),
                count: Number(tagPage.counts?.[row.id] ?? 0),
                countApprox: Boolean(tagPage.approximate?.includes(row.id)),
                ...(row.folder_type === 'OPEN' ? { open: /** @type {const} */ (true) } : {}),
            });
        }
        if (tagPage.cursor === null) return { rows, skipped, cursor: null, exhausted: true };
        cursor = tagPage.cursor;
    }
}

/**
 * @param {any} lib
 * @param {string} order
 * @returns {Promise<{ count: number, approx: boolean }>}
 */
async function countFolders(lib, order) {
    const scanned = await scanFolders(lib, { order, after: null, skip: COUNT_CAP, take: 0 });
    if (scanned === 'invalid-cursor') throw new Error('scanFolders(): invalid-cursor with no cursor');
    return { count: scanned.skipped, approx: !scanned.exhausted };
}

/**
 * @param {any} lib
 * @param {string} id a tag id
 * @returns {Promise<ShownFolder | undefined>} undefined if the tag is not a live folder
 */
export async function shownFolder(lib, id) {
    const [status] = await lib.tags.status([id]);
    if (status?.state !== 'live') return undefined;
    const [tag] = await lib.tags.definitions([status.id]);
    if (tag?.folder_type !== 'OPEN' && tag?.folder_type !== 'CLOSED') return undefined;
    return { id, name: String(tag.name ?? ''), thing: String(tag.thing) };
}

/**
 * @typedef {object} ListLead
 * @property {FolderRow[]} rows leading rows of the page
 * @property {{ offset: number, limit: number, cursor: string | undefined }} entities offset, room and cursor for the page's characters and groups
 * @property {string} [cursor] next page cursor, when the page ends inside the folders
 * @property {{ count: number, approx: boolean }} [total] leading row count for the whole list, if `includeTotal`
 */

/**
 * @param {any} lib
 * @param {object} o
 * @param {string} o.order a tag sort
 * @param {number} o.offset first row position; ignored when `cursor` is given
 * @param {number} o.limit
 * @param {string | undefined} o.cursor
 * @param {boolean} o.includeTotal
 * @returns {Promise<ListLead | 'invalid-cursor'>}
 */
export async function listLead(lib, { order, offset, limit, cursor, includeTotal }) {
    const inFolders = isFolderCursor(cursor);
    const entityCursor = typeof cursor === 'string' && !inFolders ? cursor : undefined;
    const counted = () => (includeTotal ? countFolders(lib, order) : Promise.resolve(undefined));
    if (entityCursor !== undefined) {
        return { rows: [], entities: { offset: 0, limit, cursor: entityCursor }, total: await counted() };
    }
    const scanned = await scanFolders(lib, {
        order,
        after: inFolders ? cursor.slice(FOLDER_CURSOR.length) : null,
        skip: inFolders ? 0 : offset,
        take: limit,
    });
    if (scanned === 'invalid-cursor') return scanned;
    if (!scanned.exhausted) {
        return {
            rows: scanned.rows,
            entities: { offset: 0, limit: 0, cursor: undefined },
            ...(scanned.cursor === null ? {} : { cursor: `${FOLDER_CURSOR}${scanned.cursor}` }),
            total: await counted(),
        };
    }
    const entities = { offset: inFolders ? 0 : offset - scanned.skipped, limit: limit - scanned.rows.length, cursor: undefined };
    const total = !includeTotal ? undefined : inFolders ? await counted() : { count: scanned.skipped + scanned.rows.length, approx: false };
    return { rows: scanned.rows, entities, total };
}
