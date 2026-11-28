import { chat } from './chat-state.js';
import { getRequestHeaders } from './request-headers.js';
import { takeMacroValues } from './macro-values.js';
import { takeChatLinks } from './chat-links.js';
import { siblingsOf } from './sibling-places.js';
import { cardGreetingOf, isStoredNodeId } from './node-identity.js';

/**
 * @typedef {'before' | 'after'} Side before: the previous sibling, or for the first the last, as the left arrow goes
 *   round; after: the next one
 */

/**
 * @typedef {Record<string, any>[]} NearLine a move to a sibling as the page shows it: the sibling, then the line under
 *   it, as the server sent them (each with its place among its siblings)
 */

/** @typedef {{ avatar_url: string } | { group_id: string }} ChatOwner */

const HELD_MAX = 2000;

/**
 * The siblings beside messages the page showed, by chat and message, with the message's place when they were read: a
 * place changed since means its siblings did.
 * @type {Map<string, { place: string, before: NearLine | null, after: NearLine | null }>}
 */
const held = new Map();

/** @type {Set<string>} the keys being read */
const reading = new Set();

/**
 * @param {ChatOwner} owner
 * @param {string} nodeId
 */
const keyOf = (owner, nodeId) => `${JSON.stringify(owner)}\n${nodeId}`;

/** @param {object} message */
const placeKey = message => {
    const { index, count } = siblingsOf(message);
    return `${index}/${count}`;
};

/**
 * @param {ChatOwner} owner
 * @param {Record<string, any>} message
 * @returns {{ node_id: string } | { greeting_id: number, avatar: string } | null} how the server names it; null for
 *   one it has no name for (a sibling being written, an opening written on the page)
 */
export function nameOf(owner, message) {
    if (isStoredNodeId(message.node_id)) return { node_id: message.node_id };
    const greeting = cardGreetingOf(message, 'avatar_url' in owner ? owner.avatar_url : null);
    return greeting === null ? null : { greeting_id: greeting.greeting, avatar: greeting.avatar };
}

/**
 * @param {string} key
 * @param {{ place: string, before: NearLine | null, after: NearLine | null }} entry
 */
function hold(key, entry) {
    held.delete(key);
    held.set(key, entry);
    while (held.size > HELD_MAX) held.delete(/** @type {string} */ (held.keys().next().value));
}

/**
 * What a move from `message` to the sibling on `side` shows, while the page holds it at the message's place
 * @param {ChatOwner} owner the chat it is shown in
 * @param {Record<string, any>} message
 * @param {Side} side
 * @returns {NearLine | null | undefined} a copy; null when there is no sibling there; undefined when the page doesn't
 *   hold it
 */
export function nearSibling(owner, message, side) {
    if (typeof message?.node_id !== 'string') return undefined;
    const entry = held.get(keyOf(owner, message.node_id));
    if (!entry || entry.place !== placeKey(message)) return undefined;
    const line = entry[side];
    return line === null ? null : structuredClone(line);
}

/**
 * The page moved from a message to its sibling on `side`, at `place` among them: the sibling holds, on the other side,
 * the line the page showed.
 * @param {ChatOwner} owner
 * @param {Record<string, any>} reached the sibling, as the page holds it
 * @param {Side} side the side of the message moved from the sibling is on
 * @param {NearLine} left the message moved from and its line, each with its place among its siblings
 */
export function keepNearSibling(owner, reached, side, left) {
    if (typeof reached?.node_id !== 'string') return;
    const key = keyOf(owner, reached.node_id);
    const entry = held.get(key);
    if (!entry || entry.place !== placeKey(reached)) return;
    hold(key, { ...entry, [side === 'before' ? 'after' : 'before']: structuredClone(left) });
}

/**
 * Forgets the siblings held for a chat, which the server is read again for: when the chat is opened.
 * @param {ChatOwner | null} owner
 */
export function forgetNearSiblings(owner) {
    if (!owner) return;
    const prefix = `${JSON.stringify(owner)}\n`;
    for (const key of [...held.keys()]) {
        if (key.startsWith(prefix)) held.delete(key);
    }
}

/**
 * Reads the siblings beside each shown message that has any, which the page doesn't hold at its place yet, so a left or
 * right move shows at once.
 * @param {ChatOwner | null} owner the chat shown
 * @returns {Promise<void>}
 */
export async function holdNearSiblings(owner) {
    if (!owner) return;
    /** @type {{ key: string, place: string, of: object }[]} */
    const wanted = [];
    for (const message of chat) {
        if (siblingsOf(message).count < 2 || typeof message?.node_id !== 'string') continue;
        const key = keyOf(owner, message.node_id);
        const place = placeKey(message);
        if (held.get(key)?.place === place || reading.has(key)) continue;
        const of = nameOf(owner, message);
        if (of !== null) wanted.push({ key, place, of });
    }
    if (!wanted.length) return;
    for (const { key } of wanted) reading.add(key);
    try {
        const response = await fetch('/api/chats/near-siblings', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ ...owner, of: wanted.map(w => w.of) }),
        });
        if (!response.ok) return;
        const answer = await response.json();
        takeMacroValues(owner, answer.macro_values);
        takeChatLinks(answer.links);
        wanted.forEach(({ key, place }, i) => {
            const near = answer.near?.[i];
            if (near) hold(key, { place, before: near.before ?? null, after: near.after ?? null });
        });
    } catch (error) {
        console.warn('[siblings] Could not read the siblings beside the messages shown:', error);
    } finally {
        for (const { key } of wanted) reading.delete(key);
    }
}
