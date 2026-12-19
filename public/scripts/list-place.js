/**
 * Scroll position of a row list. `row` is the `data-search-result-id` of the first visible row, `position` its
 * `data-list-position` (index in the full list). `offset` is the row top minus the view top in CSS px, negative when
 * partly scrolled past. `height` is the row height in CSS px, 0 if unknown; if the row is redrawn at another height,
 * the same fraction of it stays scrolled past.
 * @typedef {{ row: string, position: number, offset: number, height: number }} ListPlace
 */

/**
 * @param {unknown} value
 * @returns {ListPlace | null}
 */
export function listPlaceOf(value) {
    if (!value || typeof value !== 'object') return null;
    const { row, position, offset, height } = /** @type {Record<string, unknown>} */ (value);
    if (typeof row !== 'string' || !Number.isSafeInteger(position) || Number(position) < 0 || !Number.isFinite(offset)) return null;
    if (!Number.isFinite(height) || Number(height) < 0) return null;
    return { row, position: Number(position), offset: Number(offset), height: Number(height) };
}

/**
 * @param {HTMLElement} list
 * @returns {HTMLElement[]}
 */
function rowsOf(list) {
    return /** @type {HTMLElement[]} */ ([...list.querySelectorAll('[data-search-result-id]')]);
}

/** @param {HTMLElement} list */
function viewTop(list) {
    return list.getBoundingClientRect().top + list.clientTop;
}

/**
 * @param {HTMLElement} list
 * @returns {ListPlace | null} Null if no row is rendered.
 */
export function placeInView(list) {
    const top = viewTop(list);
    const row = rowsOf(list).find(r => r.getBoundingClientRect().bottom > top);
    if (!row) return null;
    const box = row.getBoundingClientRect();
    return { row: String(row.dataset.searchResultId), position: Number(row.dataset.listPosition), offset: Math.round(box.top - top), height: Math.round(box.height) };
}

/**
 * @param {HTMLElement} list
 * @param {ListPlace} place
 * @returns {HTMLElement | null} Row matching `place.row`, else the row at `place.position`.
 */
export function placeRow(list, place) {
    const rows = rowsOf(list);
    return rows.find(r => r.dataset.searchResultId === place.row)
        ?? rows.find(r => Number(r.dataset.listPosition) === place.position)
        ?? null;
}

/**
 * @param {HTMLElement} list
 * @param {HTMLElement} row
 * @param {ListPlace} place
 * @returns {number} Unclamped scrollTop that restores `place` for `row`.
 */
export function placeScrollTop(list, row, place) {
    const box = row.getBoundingClientRect();
    const offset = place.offset < 0 && place.height > 0 && Math.round(box.height) !== place.height ? place.offset * box.height / place.height : place.offset;
    return list.scrollTop + box.top - viewTop(list) - offset;
}
