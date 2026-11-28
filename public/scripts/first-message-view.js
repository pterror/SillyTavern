/**
 * @typedef {object} ShownFirstMessage the opening a session shows, as the server sends it
 * @property {string} mes
 * @property {string} [name]
 * @property {boolean} [is_user]
 * @property {boolean} [is_system]
 * @property {string} [original_avatar] the character who says it, when it is not the chat's own (a group member)
 * @property {string} [force_avatar] the avatar it is drawn with, with `original_avatar`
 * @property {string|number} [send_date]
 * @property {Record<string, unknown>} [extra]
 * @property {string|null} node_id null for a card greeting no stored opening holds
 * @property {number} sibling_index its place among the tree's openings
 * @property {number} sibling_count
 * @property {{ id: number, hash: number, avatar: string } | null} [greeting] the card greeting it is, while it is that
 *   greeting with its current text
 */

/**
 * @typedef {object} PageFirstMessage
 * @property {Record<string, any>|undefined} first the page's first message
 * @property {number} count how many messages the page shows
 * @property {(alt: ShownFirstMessage) => string | null} greetingNodeId the node id of an unstored card greeting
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
 * What the page does with the opening its session shows: a page showing only an opening from the card shows the one
 * the server names; a page showing a line under an opening keeps its text and takes only its place.
 * @param {ShownFirstMessage | null} shown null when the tree has no opening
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
