import { cardGreetingOf, isStoredNodeId } from './node-identity.js';

/**
 * The message a draft replies to. Same shape as in `src/chat-drafts.js`.
 * @typedef {{ message: string } | { greeting: number, avatar: string } | { root: true }} DraftOwner
 */

/**
 * Owner for a new draft: the last stored message, else the last card greeting shown, else the chat root.
 * @param {readonly { node_id?: unknown, original_avatar?: unknown, extra?: object }[]} messages oldest first
 * @param {string | null} avatar character whose greetings to match; null for a group chat
 * @returns {DraftOwner}
 */
export function endOwnerOf(messages, avatar) {
    for (let i = messages.length - 1; i >= 0; i--) {
        if (isStoredNodeId(messages[i].node_id)) return { message: /** @type {string} */ (messages[i].node_id) };
    }
    for (let i = messages.length - 1; i >= 0; i--) {
        const greeting = cardGreetingOf(messages[i], avatar);
        if (greeting !== null) return greeting;
    }
    return { root: true };
}

/**
 * @param {DraftOwner | null | undefined} a
 * @param {DraftOwner | null | undefined} b
 * @returns {boolean}
 */
export function sameOwner(a, b) {
    if (!a || !b) return false;
    if ('message' in a || 'message' in b) return 'message' in a && 'message' in b && a.message === b.message;
    if ('root' in a || 'root' in b) return 'root' in a && 'root' in b;
    return a.greeting === b.greeting && a.avatar === b.avatar;
}
