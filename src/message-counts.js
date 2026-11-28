import { unstoredGreetingNodeId } from '../public/scripts/node-identity.js';
import { tokenCountText } from '../public/scripts/token-count-text.js';

/**
 * @typedef {object} CountSources
 * @property {Record<string, any>[]} [messages]
 * @property {Record<string, any>[]} [swipes]
 * @property {string | null} [avatar] the chat's character, whose card greetings an alternative naming no
 *   `original_avatar` is; null for a group
 */

/**
 * @param {unknown} extra
 * @returns {Record<string, any>}
 */
export function extraOf(extra) {
    return extra && typeof extra === 'object' && !Array.isArray(extra) ? /** @type {Record<string, any>} */ (extra) : {};
}

/**
 * Newest message first; then the alternatives and openings given apart.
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
 * @param {{ first_message?: Record<string, any> | null } | null | undefined} state a first-message state
 * @returns {Record<string, any>[]} the opening it says the session shows
 */
export function shownFirstMessages(state) {
    return state?.first_message ? [state.first_message] : [];
}
