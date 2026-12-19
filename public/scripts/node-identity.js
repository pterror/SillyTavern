const PROVISIONAL_NODE_PREFIX = 'card:';

/**
 * Server reference to a card greeting: its id on the card of the character with avatar `avatar`.
 * @typedef {{ greeting: number, avatar: string }} CardGreetingRef
 */

/**
 * Uses `extra.greeting_id` and the speaker's `original_avatar` (group member), falling back to `avatar`.
 * @param {{ original_avatar?: unknown, extra?: unknown } | null | undefined} message
 * @param {string | null | undefined} avatar The chat's character; null for a group.
 * @returns {CardGreetingRef | null} Null if the message isn't a card greeting.
 */
export function cardGreetingOf(message, avatar) {
    const greeting = /** @type {{ greeting_id?: unknown } | null | undefined} */ (message?.extra)?.greeting_id;
    const own = message?.original_avatar;
    const card = typeof own === 'string' && own !== '' ? own : avatar;
    if (!Number.isInteger(greeting) || typeof card !== 'string' || card === '') return null;
    return { greeting: /** @type {number} */ (greeting), avatar: card };
}

/**
 * Provisional node id for an unstored card greeting. Deterministic, so every swipe of the same greeting gets the same id.
 * @param {{ original_avatar?: unknown, extra?: unknown } | null | undefined} message Unstored first message.
 * @param {string | null | undefined} avatar The chat's character; null for a group.
 * @returns {string | null} Null if `cardGreetingOf` returns null.
 */
export function unstoredGreetingNodeId(message, avatar) {
    const ref = cardGreetingOf(message, avatar);
    return ref === null ? null : `${PROVISIONAL_NODE_PREFIX}${ref.greeting}:${ref.avatar}`;
}

/**
 * Provisional node id for an unstored first message not from a card greeting. Random on each call.
 * @returns {string}
 */
export function composedFirstMessageNodeId() {
    const bytes = crypto.getRandomValues(new Uint8Array(12));
    return `${PROVISIONAL_NODE_PREFIX}new:${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * @param {unknown} nodeId
 * @returns {nodeId is string}
 */
export function isStoredNodeId(nodeId) {
    return typeof nodeId === 'string' && nodeId.length > 0 && !nodeId.startsWith(PROVISIONAL_NODE_PREFIX);
}

/**
 * @param {unknown} nodeId
 * @returns {nodeId is string}
 */
export function isProvisionalNodeId(nodeId) {
    return typeof nodeId === 'string' && nodeId.startsWith(PROVISIONAL_NODE_PREFIX);
}
