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
 * Newest message first, each before its alternatives; then the alternatives and openings given apart.
 * @param {CountSources} sources
 * @returns {{ holder: Record<string, any>, text: string, key: string | null }[]}
 */
export function targetsOf({ messages = [], swipes = [], avatar = null }) {
    const targets = [];
    for (const message of [...messages].reverse()) {
        if (!message || typeof message !== 'object') continue;
        targets.push({ holder: message, text: tokenCountText(message.extra, message.mes), key: typeof message.node_id === 'string' ? message.node_id : null });
        if (!Array.isArray(message.swipes) || !Array.isArray(message.swipe_info)) continue;
        message.swipe_info.forEach((/** @type {any} */ info, /** @type {number} */ k) => {
            const text = message.swipes[k];
            if (!info || typeof info !== 'object' || typeof text !== 'string') return;
            targets.push({ holder: info, text: tokenCountText(info.extra, text), key: typeof info.node_id === 'string' ? info.node_id : null });
        });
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
 * @param {{ first_message_swipes?: { swipes?: any[] } | null, unstored_greetings?: { swipes?: any[] } | null } | null | undefined} state
 * @returns {Record<string, any>[]}
 */
export function firstMessageSwipes(state) {
    return [...(state?.first_message_swipes?.swipes ?? []), ...(state?.unstored_greetings?.swipes ?? [])];
}
