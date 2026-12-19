import { unstoredGreetingNodeId } from '../public/scripts/node-identity.js';
import { tokenCountText } from '../public/scripts/token-count-text.js';

/**
 * @typedef {object} CountSources
 * @property {Record<string, any>[]} [messages]
 * @property {Record<string, any>[]} [swipes]
 * @property {string | null} [avatar] the chat's character, owner of swipes without `original_avatar`; null
 *   for a group
 */

/**
 * @param {unknown} extra
 * @returns {Record<string, any>}
 */
export function extraOf(extra) {
    return extra && typeof extra === 'object' && !Array.isArray(extra) ? /** @type {Record<string, any>} */ (extra) : {};
}

/**
 * Messages newest first, then `swipes` in order.
 * @param {CountSources} sources
 * @returns {{ holder: Record<string, any>, text: string, key: string | null }[]}
 */
export function targetsOf({ messages = [], swipes = [], avatar = null }) {
    const targets = [];
    for (const message of [...messages].reverse()) {
        if (!message || typeof message !== 'object') continue;
        targets.push({ holder: message, text: tokenCountText(message.extra, message.mes), key: typeof message.node_id === 'string' ? message.node_id : null });
    }
    for (const swipe of swipes) {
        if (!swipe || typeof swipe !== 'object') continue;
        const key = typeof swipe.node_id === 'string' && swipe.node_id !== ''
            ? swipe.node_id
            : unstoredGreetingNodeId(swipe, avatar);
        targets.push({ holder: swipe, text: tokenCountText(swipe.extra, swipe.mes), key });
    }
    return targets;
}

/**
 * @param {{ first_message?: Record<string, any> | null } | null | undefined} state `firstMessageState` result
 * @returns {Record<string, any>[]} the shown opening, if any
 */
export function shownFirstMessages(state) {
    return state?.first_message ? [state.first_message] : [];
}
