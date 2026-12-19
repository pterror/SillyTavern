/**
 * @typedef {object} ShownFirstMessage root message of the chat tree, as returned by the server
 * @property {string} mes
 * @property {string} [name]
 * @property {boolean} [is_user]
 * @property {boolean} [is_system]
 * @property {string} [original_avatar] speaking group member's avatar, when not the chat's own character
 * @property {string} [force_avatar] avatar to render; set together with `original_avatar`
 * @property {string|number} [send_date]
 * @property {Record<string, unknown>} [extra]
 * @property {string|null} node_id null for an unstored card greeting
 * @property {number} sibling_index index among the tree's root siblings
 * @property {number} sibling_count
 * @property {{ id: number, hash: number, avatar: string } | null} [greeting] source card greeting; absent or null once
 *   `mes` no longer matches that greeting's current text
 */

/**
 * @typedef {object} PageFirstMessage
 * @property {Record<string, any>|undefined} first `chat[0]`
 * @property {number} count `chat.length`
 * @property {(alt: ShownFirstMessage) => string | null} greetingNodeId provisional node id for an unstored card greeting
 * @property {(nodeId: unknown) => boolean} isStored
 * @property {(nodeId: unknown) => boolean} isProvisional
 */

/**
 * @typedef {{ index: number, count: number }} Place
 * @typedef {{ id: number, hash: number, avatar: string } | null} GreetingLink
 * @typedef {{ kind: 'keep' }
 *   | { kind: 'clear' }
 *   | { kind: 'place', place: Place, nodeId: string | null, greeting: GreetingLink }
 *   | { kind: 'show', message: Record<string, any>, place: Place, nodeId: string | null, greeting: GreetingLink }
 *   | { kind: 'update', message: Record<string, any>, place: Place, nodeId: string | null, greeting: GreetingLink, displayedChanged: boolean }} FirstMessageView
 */

/**
 * Reconciles `chat[0]` with the server's root message. A chat holding only a provisional greeting takes the server's
 * message; a stored root, or one with replies under it, keeps its text and updates only its swipe `place`.
 * @param {ShownFirstMessage | null} shown null when the tree has no root message
 * @param {PageFirstMessage} page
 * @returns {FirstMessageView}
 */
export function firstMessageView(shown, page) {
    const { first } = page;
    if (shown === null) return first !== undefined && page.isProvisional(first.node_id) && page.count === 1 ? { kind: 'clear' } : { kind: 'keep' };
    const { sibling_index: index, sibling_count: count, greeting = null, ...content } = shown;
    const nodeId = page.isStored(content.node_id) ? content.node_id : page.greetingNodeId(shown);
    const message = { ...content, node_id: nodeId };
    const place = { index, count };
    if (first === undefined) return { kind: 'show', message, place, nodeId, greeting };
    const same = first.node_id === nodeId;
    if (page.isStored(first.node_id) || (page.isProvisional(first.node_id) && page.count > 1)) {
        return same ? { kind: 'place', place, nodeId, greeting } : { kind: 'keep' };
    }
    if (!page.isProvisional(first.node_id)) return { kind: 'keep' };
    if (same && message.mes === first.mes) return { kind: 'place', place, nodeId, greeting };
    return { kind: 'update', message, place, nodeId, greeting, displayedChanged: true };
}
