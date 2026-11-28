/**
 * @typedef {object} SiblingPlace a shown message's place among its siblings: a reply's among its parent's replies, an
 *   opening's among the tree's openings, card greetings no stored opening holds counted in
 * @property {number} index
 * @property {number} count
 * @property {true} [draft] the message is a new sibling being written, which only the page holds
 */

/** @type {WeakMap<object, SiblingPlace>} by the page's message object, apart from what the message says */
const places = new WeakMap();

/**
 * @param {object|null|undefined} message
 * @returns {SiblingPlace} the only one of its siblings when the page knows no place for it
 */
export function siblingsOf(message) {
    return (message ? places.get(message) : undefined) ?? { index: 0, count: 1 };
}

/**
 * @param {object} message
 * @param {SiblingPlace} place
 */
export function setSiblingPlace(message, place) {
    places.set(message, place);
}

/**
 * The place of a message the page replaced with a changed copy goes with the copy.
 * @param {object} from
 * @param {object} to
 */
export function carrySiblingPlace(from, to) {
    const place = places.get(from);
    if (place !== undefined) places.set(to, place);
}

/**
 * @param {object|null|undefined} message
 * @returns {boolean} whether it is a new sibling being written (`SiblingPlace.draft`)
 */
export function isDraftSibling(message) {
    return siblingsOf(message).draft === true;
}

/**
 * A message as the server sent it, for the page to show: its place among its siblings (`sibling_index`,
 * `sibling_count`) is kept apart from what it says.
 * @template {Record<string, any>} T
 * @param {T} message
 * @returns {T}
 */
export function takeSiblingPlace(message) {
    const { sibling_index: index, sibling_count: count, ...content } = message;
    if (Number.isInteger(index) && Number.isInteger(count)) places.set(content, { index, count });
    return /** @type {T} */ (content);
}
