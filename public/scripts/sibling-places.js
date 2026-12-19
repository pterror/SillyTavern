/**
 * @typedef {object} SiblingPlace position among siblings: replies to the same parent, or the tree's openings (counting
 *   card greetings not yet stored as openings)
 * @property {number} index
 * @property {number} count
 * @property {true} [draft] a new sibling being written, not yet on the server
 */

/** @type {WeakMap<object, SiblingPlace>} keyed by message object, so the place stays out of the message content */
const places = new WeakMap();

/**
 * @param {object|null|undefined} message
 * @returns {SiblingPlace} `{ index: 0, count: 1 }` when unknown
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
 * Copies the place from `from` to its replacement `to`.
 * @param {object} from
 * @param {object} to
 */
export function carrySiblingPlace(from, to) {
    const place = places.get(from);
    if (place !== undefined) places.set(to, place);
}

/**
 * @param {object|null|undefined} message
 * @returns {boolean} `SiblingPlace.draft`
 */
export function isDraftSibling(message) {
    return siblingsOf(message).draft === true;
}

/**
 * Strips `sibling_index` and `sibling_count` from a server message and records them as its SiblingPlace.
 * @template {Record<string, any>} T
 * @param {T} message
 * @returns {T}
 */
export function takeSiblingPlace(message) {
    const { sibling_index: index, sibling_count: count, ...content } = message;
    if (Number.isInteger(index) && Number.isInteger(count)) places.set(content, { index, count });
    return /** @type {T} */ (content);
}
