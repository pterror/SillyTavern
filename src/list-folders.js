import { searchTokens } from '@st/protocol/search';
import { LIBRARY_LABELS } from './search-clauses.js';

/**
 * Leading rows of the character list: folders, open and closed, when `folderCase` is "none", else a single back row
 * (`RestRow`). They precede all characters and groups and count as rows for paging, totals and cursors. A closed
 * folder's characters are listed only inside it; an open folder's are listed outside it too.
 */

export const FOLDER_ORDERS = new Set(['alphabetical', 'by_entries', 'manual']);

/** Prefix of a cursor for a page ending inside the folders; followed by the tag query's cursor. */
const FOLDER_CURSOR = 'f';
const SCAN_BATCH = 200;
/** Folder count cap; above it the folders' share of a total is a lower bound. */
const COUNT_CAP = 20_000;

/**
 * `members` and the thumbnails are a group row's (`LibraryEngine.withFolderMembers`): the folder's first characters in
 * the list's sort, drawn as a group's collage.
 * @typedef {{ id: string, name: string, thing?: string, count: number, countApprox: boolean, open?: true, members?: string[], avatar_thumbnail?: null, member_thumbnails?: Record<string, string | null>, member_thumbnails_still?: Record<string, string> }} FolderRow
 * @typedef {{ id: 'none' }} RestRow back to the "none" case
 * @typedef {FolderRow | RestRow} LeadRow
 */

/**
 * Tokenizes like engine/src/search/text.rs `for_each_token`: runs of letters and digits, case- and accent-folded.
 * @param {string} text
 * @returns {string[]}
 */
function searchWords(text) {
    return (String(text).match(/[\p{Alphabetic}\p{N}]+/gu) ?? []).map(word => word.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()).filter(Boolean);
}

/**
 * @param {string[]} words name tokens
 * @param {string[]} phrase
 * @param {boolean} prefix allow the phrase's last word to match a word prefix
 */
function containsPhrase(words, phrase, prefix) {
    const last = phrase.length - 1;
    return words.some((_, start) => phrase.every((part, i) => {
        const word = words[start + i];
        return word !== undefined && (i === last && prefix ? word.startsWith(part) : word === part);
    }));
}

/**
 * Matches folder names like engine/src/search/brute.rs matches names: every word or quoted phrase must appear word for
 * word; the last term, if unquoted and at least two letters, may be a prefix. `name:` is a plain term and `-name:`
 * excludes. Returns null if the search uses any other label, since folders have no other fields.
 * @param {string} search
 * @returns {{ contains: string | undefined, matches: (name: string) => boolean } | null}
 */
export function folderNameMatcher(search) {
    const tokens = searchTokens(search, LIBRARY_LABELS);
    if (tokens.some(token => token.label !== null && token.label !== 'name')) return null;
    const clauses = tokens.map(token => ({ words: searchWords(token.text), negate: token.negate, quoted: token.quoted })).filter(clause => clause.words.length > 0);
    const lastIndex = clauses.length - 1;
    const shaped = clauses.map((clause, i) => ({
        ...clause,
        prefix: i === lastIndex && !clause.quoted && [...clause.words[clause.words.length - 1]].length >= 2,
    }));
    const longest = shaped.filter(clause => !clause.negate).flatMap(clause => clause.words).reduce((a, b) => (b.length > a.length ? b : a), '');
    return {
        contains: longest || undefined,
        matches: (name) => {
            const words = searchWords(name);
            return shaped.every(clause => containsPhrase(words, clause.words, clause.prefix) !== clause.negate);
        },
    };
}

/**
 * Folders in `order` after cursor `after`: skips `skip` matches, then takes up to `take`.
 * @param {any} lib
 * @param {{ order: string, matcher: NonNullable<ReturnType<typeof folderNameMatcher>>, after: string | null, skip: number, take: number }} o
 * @returns {Promise<{ rows: FolderRow[], skipped: number, cursor: string | null, exhausted: boolean } | 'invalid-cursor'>}
 */
async function scanFolders(lib, { order, matcher, after, skip, take }) {
    /** @type {FolderRow[]} */
    const rows = [];
    let skipped = 0;
    let cursor = after;
    for (;;) {
        const rowsNeeded = (skip - skipped) + (take - rows.length);
        if (rowsNeeded <= 0) return { rows, skipped, cursor, exhausted: false };
        // Page size never exceeds what is still needed, so every match is used and the cursor is exact.
        const tagPage = await lib.tags.query({
            sort: order,
            folders: true,
            contains: matcher.contains,
            counts: take > rows.length,
            pageSize: Math.min(rowsNeeded, SCAN_BATCH),
            cursor,
        });
        if (tagPage === 'invalid-cursor') return tagPage;
        for (const row of tagPage.rows) {
            const name = String(row.name ?? '');
            if (!matcher.matches(name)) continue;
            if (skipped < skip) {
                skipped++;
                continue;
            }
            rows.push({
                id: String(row.id),
                name,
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
 * @param {NonNullable<ReturnType<typeof folderNameMatcher>>} matcher
 * @returns {Promise<{ count: number, approx: boolean }>}
 */
async function countFolders(lib, order, matcher) {
    const scanned = await scanFolders(lib, { order, matcher, after: null, skip: COUNT_CAP, take: 0 });
    if (scanned === 'invalid-cursor') throw new Error('scanFolders(): invalid-cursor with no cursor');
    return { count: scanned.skipped, approx: !scanned.exhausted };
}

/**
 * @typedef {object} ListLead
 * @property {LeadRow[]} rows leading rows of the page
 * @property {{ offset: number, limit: number, cursor: string | undefined }} entities offset, room and cursor for the page's characters and groups
 * @property {string} [cursor] next page cursor, when the page ends inside the folders
 * @property {{ count: number, approx: boolean }} [total] leading row count for the whole list, if `includeTotal`
 */

/**
 * @param {any} lib
 * @param {object} o
 * @param {string} o.folderCase "none", or a folder's tag id
 * @param {string} o.search
 * @param {string} o.order a tag sort
 * @param {number} o.offset first row position; ignored when `cursor` is given
 * @param {number} o.limit
 * @param {string | undefined} o.cursor
 * @param {boolean} o.includeTotal
 * @returns {Promise<ListLead | 'invalid-cursor'>}
 */
export async function listLead(lib, { folderCase, search, order, offset, limit, cursor, includeTotal }) {
    const inFolders = typeof cursor === 'string' && cursor.startsWith(FOLDER_CURSOR);
    const entityCursor = typeof cursor === 'string' && !inFolders ? cursor : undefined;
    if (folderCase !== 'none') {
        if (inFolders) return 'invalid-cursor';
        const total = includeTotal ? { count: 1, approx: false } : undefined;
        if (entityCursor !== undefined) return { rows: [], entities: { offset: 0, limit, cursor: entityCursor }, total };
        if (offset > 0) return { rows: [], entities: { offset: offset - 1, limit, cursor: undefined }, total };
        return { rows: [{ id: 'none' }], entities: { offset: 0, limit: limit - 1, cursor: undefined }, total };
    }
    const matcher = folderNameMatcher(search);
    if (matcher === null) {
        if (inFolders) return 'invalid-cursor';
        return { rows: [], entities: { offset, limit, cursor: entityCursor }, total: includeTotal ? { count: 0, approx: false } : undefined };
    }
    const counted = () => (includeTotal ? countFolders(lib, order, matcher) : Promise.resolve(undefined));
    if (entityCursor !== undefined) {
        return { rows: [], entities: { offset: 0, limit, cursor: entityCursor }, total: await counted() };
    }
    const scanned = await scanFolders(lib, {
        order,
        matcher,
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
