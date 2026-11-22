/**
 * @typedef {object} FirstMessageSwipe
 * @property {string} mes
 * @property {string} [name]
 * @property {boolean} [is_user]
 * @property {boolean} [is_system]
 * @property {string} [original_avatar] the character who says it, when it is not the chat's own (a group member)
 * @property {string} [force_avatar] the avatar it is drawn with, with `original_avatar`
 * @property {string|number} [send_date]
 * @property {Record<string, unknown>} [extra]
 * @property {string|null} [node_id]
 * @property {number} [index] its place among the tree's openings, in a list of the card's unstored greetings
 * @property {{ id: number, hash: number } | null} [greeting] the card greeting it is, while it is that greeting with
 *   its current text
 */

/**
 * @typedef {object} FirstMessageSwipesWindow
 * @property {number} [total]
 * @property {number} [stored]
 * @property {number} [offset]
 * @property {number} [default_index]
 * @property {FirstMessageSwipe[]} [swipes]
 */

/**
 * @typedef {object} FirstMessageState
 * @property {any[]} [first_message_layout]
 * @property {FirstMessageSwipesWindow|null} first_message_swipes the tree's openings around the one the session shows
 * @property {FirstMessageSwipesWindow|null} [unstored_greetings] the card's greetings that no stored opening holds
 */

/**
 * @typedef {object} PageFirstMessage
 * @property {Record<string, any>|undefined} first the page's first message
 * @property {number} count how many messages the page shows
 * @property {string} speaker the name of an alternative that names none
 * @property {string|number} sendDate
 * @property {(alt: FirstMessageSwipe) => string | null} greetingNodeId the node id of an unstored card greeting
 * @property {(nodeId: unknown) => boolean} isStored
 * @property {(nodeId: unknown) => boolean} isProvisional
 */

/**
 * @typedef {{ kind: 'keep' }
 *   | { kind: 'clear' }
 *   | { kind: 'show', message: Record<string, any> }
 *   | { kind: 'update', updates: Record<string, any>, displayedChanged: boolean }} FirstMessageView
 */

/**
 * @param {FirstMessageState} state
 * @param {PageFirstMessage} page
 * @returns {FirstMessageView}
 */
export function firstMessageView(state, page) {
    const head = state.first_message_swipes;
    if (!head) return { kind: 'keep' };
    const total = head.total ?? 0;
    const { first } = page;

    /** @type {(string|null)[]} */
    const swipes = new Array(total).fill(null);
    /** @type {(Record<string, any>|null)[]} */
    const info = new Array(total).fill(null);
    /**
     * @param {FirstMessageSwipesWindow|null|undefined} window
     * @param {number} start
     */
    const place = (window, start) => (window?.swipes ?? []).forEach((alt, k) => {
        const at = Number.isInteger(alt.index) ? /** @type {number} */ (alt.index) : start + k;
        if (at < 0 || at >= total) return;
        const name = alt.name ?? page.speaker;
        swipes[at] = alt.mes;
        info[at] = {
            send_date: alt.send_date ?? page.sendDate,
            extra: alt.extra ?? {},
            name,
            is_user: !!alt.is_user,
            is_system: !!alt.is_system,
            ...(typeof alt.original_avatar === 'string' ? { original_avatar: alt.original_avatar } : {}),
            ...(typeof alt.force_avatar === 'string' ? { force_avatar: alt.force_avatar } : {}),
            node_id: page.isStored(alt.node_id) ? alt.node_id : page.greetingNodeId(alt),
            greeting: alt.greeting ?? null,
        };
    });
    place(head, head.offset ?? 0);
    place(state.unstored_greetings, state.unstored_greetings?.offset ?? head.stored ?? 0);

    /** @param {number} at */
    const messageAt = (at) => {
        const swipeInfo = info[at];
        if (!swipeInfo || typeof swipes[at] !== 'string') return null;
        return {
            name: swipeInfo.name,
            is_user: swipeInfo.is_user,
            is_system: swipeInfo.is_system,
            ...(typeof swipeInfo.original_avatar === 'string' ? { original_avatar: swipeInfo.original_avatar } : {}),
            ...(typeof swipeInfo.force_avatar === 'string' ? { force_avatar: swipeInfo.force_avatar } : {}),
            send_date: swipeInfo.send_date,
            mes: swipes[at],
            extra: swipeInfo.extra,
            node_id: swipeInfo.node_id,
            swipes,
            swipe_info: info,
            swipe_id: at,
        };
    };

    if (first === undefined) {
        if (total === 0) return { kind: 'keep' };
        const message = messageAt(head.default_index ?? 0);
        return message ? { kind: 'show', message } : { kind: 'keep' };
    }

    const sameSwipes = () => Array.isArray(first.swipes)
        && first.swipes.length === total
        && swipes.every((text, k) => text === first.swipes[k])
        && info.every((entry, k) => (entry?.node_id ?? null) === (first.swipe_info?.[k]?.node_id ?? null)
            && JSON.stringify(entry?.greeting ?? null) === JSON.stringify(first.swipe_info?.[k]?.greeting ?? null));

    if (page.isStored(first.node_id) || (page.isProvisional(first.node_id) && page.count > 1)) {
        const at = info.findIndex(entry => entry?.node_id === first.node_id);
        // A card greeting the page shows with replies after it stays the text they follow, even as its card's changes.
        if (at < 0 || (!page.isStored(first.node_id) && swipes[at] !== first.mes)) return { kind: 'keep' };
        if (sameSwipes() && first.swipe_id === at) return { kind: 'keep' };
        return { kind: 'update', updates: { swipes, swipe_info: info, swipe_id: at }, displayedChanged: false };
    }
    if (!page.isProvisional(first.node_id)) return { kind: 'keep' };

    if (total === 0) return { kind: 'clear' };
    const message = messageAt(head.default_index ?? 0);
    if (!message) return { kind: 'keep' };
    const displayedChanged = message.node_id !== first.node_id || message.mes !== first.mes;
    if (!displayedChanged && sameSwipes() && first.swipe_id === message.swipe_id) return { kind: 'keep' };
    return { kind: 'update', updates: message, displayedChanged };
}
