import { tokenCountText } from '../public/scripts/token-count-text.js';

/**
 * @typedef {object} CountSources
 * @property {Record<string, any>[]} [messages]
 * @property {Record<string, any>[]} [swipes]
 */

/**
 * @param {unknown} extra
 * @returns {Record<string, any>}
 */
export function extraOf(extra) {
    return extra && typeof extra === 'object' && !Array.isArray(extra) ? /** @type {Record<string, any>} */ (extra) : {};
}

/**
 * What a greeting that isn't stored as a message goes by where messages go by their node ids.
 * @param {{ speaker: string, id: number }} greeting
 */
export const greetingKey = ({ speaker, id }) => `greeting:${speaker}:${id}`;

/**
 * Messages newest first, then `swipes` in order.
 * @param {CountSources} sources
 * @returns {{ holder: Record<string, any>, text: string, key: string | null }[]}
 */
export function targetsOf({ messages = [], swipes = [] }) {
    const targets = [];
    for (const message of [...messages].reverse()) {
        if (!message || typeof message !== 'object') continue;
        targets.push({ holder: message, text: tokenCountText(message.extra, message.mes), key: typeof message.node_id === 'string' ? message.node_id : null });
    }
    for (const swipe of swipes) {
        if (!swipe || typeof swipe !== 'object') continue;
        const key = typeof swipe.node_id === 'string' && swipe.node_id !== ''
            ? swipe.node_id
            : swipe.greeting ? greetingKey(swipe.greeting) : null;
        targets.push({ holder: swipe, text: tokenCountText(swipe.extra, swipe.mes), key });
    }
    return targets;
}

