import { chat } from './chat-state.js';
import { getRequestHeaders } from './request-headers.js';
import { takeMacroValues } from './macro-values.js';
import { takeChatLinks } from './chat-links.js';
import { siblingsOf } from './sibling-places.js';
import { cardGreetingOf, isStoredNodeId } from './node-identity.js';

/**
 * @typedef {'before' | 'after'} Side `before` is the previous sibling, wrapping from the first to the last like the
 *   left arrow; `after` is the next one.
 */

/**
 * @typedef {Record<string, any>[]} NearLine Messages shown after moving to a sibling: the sibling, then the branch below
 *   it, as the server sent them (each with its sibling position).
 */

/** @typedef {{ avatar_url: string } | { group_id: string }} ChatOwner */

const HELD_MAX = 2000;

/**
 * LRU cache of neighboring siblings, keyed by `keyOf(owner, node_id)`. `place` is the message's `placeKey` when
 * fetched; a different place now means the siblings changed and the entry is stale.
 * @type {Map<string, { place: string, before: NearLine | null, after: NearLine | null }>}
 */
const held = new Map();

/** @type {Set<string>} Keys with a fetch in flight. */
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
 * @returns {{ node_id: string } | { greeting_id: number, avatar: string } | null} Server reference; null for messages
 *   the server can't address (a swipe being generated, a first message composed on the page).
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
 * @param {ChatOwner} owner
 * @param {Record<string, any>} message
 * @param {Side} side
 * @returns {NearLine | null | undefined} A copy of the cached line; null if there is no sibling on `side`; undefined
 *   if not cached or stale.
 */
export function nearSibling(owner, message, side) {
    if (typeof message?.node_id !== 'string') return undefined;
    const entry = held.get(keyOf(owner, message.node_id));
    if (!entry || entry.place !== placeKey(message)) return undefined;
    const line = entry[side];
    return line === null ? null : structuredClone(line);
}

/**
 * After moving to a sibling, caches the line just left as `reached`'s neighbor on the opposite side, so moving back is
 * instant. No-op unless `reached` already has a fresh entry.
 * @param {ChatOwner} owner
 * @param {Record<string, any>} reached Sibling moved to.
 * @param {Side} side Side `reached` was on, relative to the message left.
 * @param {NearLine} left The message left and the branch below it.
 */
export function keepNearSibling(owner, reached, side, left) {
    if (typeof reached?.node_id !== 'string') return;
    const key = keyOf(owner, reached.node_id);
    const entry = held.get(key);
    if (!entry || entry.place !== placeKey(reached)) return;
    hold(key, { ...entry, [side === 'before' ? 'after' : 'before']: structuredClone(left) });
}

/**
 * Drops cached siblings for `owner`. Call when the chat is (re)opened.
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
 * Prefetches neighboring siblings of every shown message that has siblings and no fresh cache entry, so swipes render
 * without a round trip.
 * @param {ChatOwner | null} owner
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
        console.warn('[siblings] holdNearSiblings failed:', error);
    } finally {
        for (const { key } of wanted) reading.delete(key);
    }
}
