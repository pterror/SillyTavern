/**
 * @typedef {object} GreetingSelection
 * @property {string|null} owner Character avatar; null for the create form.
 * @property {number} index Pager position.
 * @property {number|undefined} id Shown greeting's id; undefined if not saved yet.
 */

/**
 * @param {GreetingSelection} selected
 * @param {string|null} owner
 * @param {(number|undefined)[]} ids Greeting ids in pager order.
 * @param {number} length
 * @returns {number} Index of `selected.id` if still present, else `selected.index` clamped to range.
 */
export function selectedGreetingIndex(selected, owner, ids, length) {
    if (selected.owner !== owner) return 0;
    const { index, id } = selected;
    if (Number.isInteger(id)) {
        const at = ids.indexOf(id);
        if (at >= 0) return at;
    }
    return Math.max(0, Math.min(index, length - 1));
}

/**
 * @param {GreetingSelection} current
 * @param {string|null} owner Card the pager is being filled with.
 * @param {{ id: number } | undefined} kept Greeting this tab last showed for `owner`.
 * @returns {GreetingSelection}
 */
export function pagerSelection(current, owner, kept) {
    return current.owner !== owner && kept ? { owner, index: 0, id: kept.id } : current;
}
