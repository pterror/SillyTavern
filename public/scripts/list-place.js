/**
 * Where a scrolled list of rows is: the row at the top of its view, how far that row's top is below the view's top
 * (negative when the row is partly scrolled past), and the row's height then, in CSS pixels (0 when not known). A row
 * drawn at another height keeps the same share of itself scrolled past. Rows carry `data-search-result-id`, their
 * identity, and `data-list-position`, their index in the whole list.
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
 * @returns {ListPlace | null} null when no row is drawn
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
 * @returns {HTMLElement | null} the place's row, or when it isn't drawn, the row drawn at its position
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
 * @returns {number} the scrollTop that puts `row` at the place, before the list clamps it
 */
export function placeScrollTop(list, row, place) {
    const box = row.getBoundingClientRect();
    const offset = place.offset < 0 && place.height > 0 && Math.round(box.height) !== place.height ? place.offset * box.height / place.height : place.offset;
    return list.scrollTop + box.top - viewTop(list) - offset;
}
