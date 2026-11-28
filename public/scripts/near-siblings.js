import { chat } from './chat-state.js';
import { getRequestHeaders } from './request-headers.js';
import { takeMacroValues } from './macro-values.js';
import { takeChatLinks } from './chat-links.js';
import { siblingsOf } from './sibling-places.js';
import { cardGreetingOf, isStoredNodeId, unstoredGreetingNodeId } from './node-identity.js';

/**
 * @typedef {'before' | 'after'} Side before: the previous sibling, or for the first the last, as the left arrow goes
 *   round; after: the next one
 */

/**
 * @typedef {Record<string, any>[]} NearLine a move to a sibling as the page shows it: the sibling, then the line under
 *   it, as the server sent them (each with its place among its siblings)
 */

/**
 * @typedef {object} Near what a move from a message to one of its siblings shows, as the page holds it
 * @property {Record<string, any>} sibling as the server sent it, with its place among its siblings
 * @property {NearLine | null} line the sibling and the line under it; null while the page doesn't hold the line
 */

/** @typedef {{ avatar_url: string } | { group_id: string }} ChatOwner */

const HELD_MAX = 2000;

/**
 * Every sibling of the messages the page showed, by chat and message: each message's key holds the list it is in, in
 * their order, as the server sent them
 * @type {Map<string, Record<string, any>[]>}
 */
const siblingLists = new Map();

/** @type {Map<string, NearLine>} the line under a sibling, by chat and sibling */
const lines = new Map();

/** @type {Set<string>} the messages whose siblings are being read */
const readingSiblings = new Set();

/** @type {Map<string, Promise<void>>} the siblings whose lines are being read, each settled once its read ends */
const readingLines = new Map();

/**
 * @param {ChatOwner} owner
 * @param {string} id a message's, as the page names it (`idOf`)
 */
const keyOf = (owner, id) => `${JSON.stringify(owner)}\n${id}`;

/**
 * @param {ChatOwner} owner
 * @param {Record<string, any>} message as the page holds it, or as the server sent it
 * @returns {string | null} its node id as the page names it: a card greeting no stored opening holds by its provisional
 *   one; null for one with none (a sibling being written)
 */
function idOf(owner, message) {
    if (message.node_id != null) return typeof message.node_id === 'string' ? message.node_id : null;
    return unstoredGreetingNodeId(message, 'avatar_url' in owner ? owner.avatar_url : null);
}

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
 * @template T
 * @param {Map<string, T>} map
 * @param {string} key
 * @param {T} value
 */
function hold(map, key, value) {
    map.delete(key);
    map.set(key, value);
    while (map.size > HELD_MAX) map.delete(/** @type {string} */ (map.keys().next().value));
}

/**
 * @param {ChatOwner} owner
 * @param {Record<string, any>} message as the page shows it
 * @returns {Record<string, any>[] | undefined} its siblings, while the page holds them as they are at its place
 */
function siblingListOf(owner, message) {
    const id = idOf(owner, message);
    if (id === null || siblingsOf(message).draft) return undefined;
    const list = siblingLists.get(keyOf(owner, id));
    const { index, count } = siblingsOf(message);
    if (!list || list.length !== count || idOf(owner, list[index] ?? {}) !== id) return undefined;
    return list;
}

/**
 * @param {ChatOwner} owner
 * @param {Record<string, any>} sibling as the server sent it
 * @returns {NearLine | null} the line held under it, while it starts at the sibling's place
 */
function lineUnder(owner, sibling) {
    const id = idOf(owner, sibling);
    const line = id === null ? undefined : lines.get(keyOf(owner, id));
    if (!line || line[0]?.sibling_index !== sibling.sibling_index || line[0]?.sibling_count !== sibling.sibling_count) return null;
    return line;
}

/**
 * @param {ChatOwner} owner
 * @param {Record<string, any>[]} list
 * @param {number | null} index
 * @returns {Near | null}
 */
function nearAt(owner, list, index) {
    const sibling = index === null ? undefined : list[index];
    if (sibling === undefined) return null;
    const line = lineUnder(owner, sibling);
    return { sibling: structuredClone(sibling), line: line === null ? null : structuredClone(line) };
}

/**
 * @param {{ index: number, count: number }} place
 * @param {Side} side
 * @returns {number | null} the place of the sibling on that side; null when there is none
 */
function besideIndex({ index, count }, side) {
    const beside = side === 'after' ? (index + 1 < count ? index + 1 : null) : index === 0 ? count - 1 : index - 1;
    return beside === index ? null : beside;
}

/**
 * What a move from `message` to the sibling on `side` shows, while the page holds its siblings as they are at its place
 * @param {ChatOwner} owner the chat it is shown in
 * @param {Record<string, any>} message
 * @param {Side} side
 * @returns {Near | null | undefined} copies; null when there is no sibling there; undefined when the page doesn't hold
 *   the message's siblings
 */
export function nearSibling(owner, message, side) {
    const list = siblingListOf(owner, message);
    return list === undefined ? undefined : nearAt(owner, list, besideIndex(siblingsOf(message), side));
}

/**
 * What a move from `message` to its sibling `to` shows, while the page holds its siblings as they are at its place
 * @param {ChatOwner} owner
 * @param {Record<string, any>} message
 * @param {{ node_id: string } | { greeting_id: number, avatar: string }} to as `nameOf` names it
 * @returns {Near | null | undefined} copies; null when `to` is none of them; undefined when the page doesn't hold the
 *   message's siblings
 */
export function heldSibling(owner, message, to) {
    const list = siblingListOf(owner, message);
    if (list === undefined) return undefined;
    const index = list.findIndex(m => JSON.stringify(nameOf(owner, m)) === JSON.stringify(to));
    return nearAt(owner, list, index < 0 ? null : index);
}

/**
 * @param {ChatOwner} owner
 * @param {Record<string, any>} message
 * @param {number} index
 * @returns {Record<string, any> | null | undefined} a copy of its sibling at `index`, while the page holds its siblings
 *   as they are at its place; null when there is none there; undefined when the page doesn't hold them
 */
export function siblingAt(owner, message, index) {
    const list = siblingListOf(owner, message);
    if (list === undefined) return undefined;
    return list[index] === undefined ? null : structuredClone(list[index]);
}

/**
 * The line under a sibling, once the page holds it: read when it isn't being read
 * @param {ChatOwner} owner
 * @param {Record<string, any>} sibling as `nearSibling` gave it
 * @returns {Promise<NearLine | null>} a copy; null when it couldn't be read
 */
export async function lineArriving(owner, sibling) {
    const id = idOf(owner, sibling);
    const name = nameOf(owner, sibling);
    if (id === null || name === null) return null;
    if (lineUnder(owner, sibling) === null) await (readingLines.get(keyOf(owner, id)) ?? readNear(owner, [], [{ key: keyOf(owner, id), name }]));
    const line = lineUnder(owner, sibling);
    return line === null ? null : structuredClone(line);
}

/**
 * The page moved away from a message: the line it showed from there is the line under it.
 * @param {ChatOwner} owner
 * @param {NearLine} left the message moved from and its line, each with its place among its siblings
 */
export function keepNearSibling(owner, left) {
    const id = left[0] ? idOf(owner, left[0]) : null;
    if (id !== null && Number.isInteger(left[0].sibling_index)) hold(lines, keyOf(owner, id), structuredClone(left));
}

/**
 * Forgets the siblings held for a chat, which the server is read again for: when the chat is opened.
 * @param {ChatOwner | null} owner
 */
export function forgetNearSiblings(owner) {
    if (!owner) return;
    const prefix = `${JSON.stringify(owner)}\n`;
    for (const map of [siblingLists, lines]) {
        for (const key of [...map.keys()]) {
            if (key.startsWith(prefix)) map.delete(key);
        }
    }
}

/**
 * @typedef {object} NearAnswer what the server sends beside messages the page shows: each one's siblings and the lines
 *   under those beside it (`near`), with the values of the macros they draw and their links; a line's answer carries
 *   it as `beside`
 * @property {({ siblings: Record<string, any>[], before: NearLine | null, after: NearLine | null } | null)[]} [near]
 * @property {import('./macro-values.js').ScopeValues[]} [macro_values]
 * @property {import('./chat-links.js').ChatLinks} [links]
 */

/**
 * Holds what the server sent beside messages the page shows
 * @param {ChatOwner} owner
 * @param {NearAnswer | null | undefined} answer
 */
export function takeNearSiblings(owner, answer) {
    if (!answer) return;
    takeMacroValues(owner, answer.macro_values);
    takeChatLinks(answer.links);
    for (const near of Array.isArray(answer.near) ? answer.near : []) {
        if (!near || !Array.isArray(near.siblings)) continue;
        for (const sibling of near.siblings) {
            const id = idOf(owner, sibling);
            if (id !== null) hold(siblingLists, keyOf(owner, id), near.siblings);
        }
        for (const line of [near.before, near.after]) {
            const id = Array.isArray(line) && line[0] ? idOf(owner, line[0]) : null;
            if (id !== null) hold(lines, keyOf(owner, id), line);
        }
    }
}

/**
 * Reads, for each shown message that has siblings, the siblings the page doesn't hold at its place, and the lines under
 * those beside it the page doesn't hold, so a left or right move shows at once.
 * @param {ChatOwner | null} owner the chat shown
 * @returns {Promise<void>}
 */
export async function holdNearSiblings(owner) {
    if (!owner) return;
    /** @type {{ key: string, name: object }[]} */
    const ofWanted = [];
    /** @type {{ key: string, name: object }[]} */
    const linesWanted = [];
    for (const message of chat) {
        const place = siblingsOf(message);
        const id = idOf(owner, message);
        if (place.count < 2 || place.draft || id === null) continue;
        const list = siblingListOf(owner, message);
        if (list === undefined) {
            const key = keyOf(owner, id);
            const name = nameOf(owner, message);
            if (name !== null && !readingSiblings.has(key)) ofWanted.push({ key, name });
            continue;
        }
        for (const side of /** @type {Side[]} */ (['before', 'after'])) {
            const index = besideIndex(place, side);
            const sibling = index === null ? undefined : list[index];
            const siblingId = sibling === undefined ? null : idOf(owner, sibling);
            const name = sibling === undefined ? null : nameOf(owner, sibling);
            if (siblingId === null || name === null || lineUnder(owner, sibling) !== null) continue;
            const key = keyOf(owner, siblingId);
            if (!readingLines.has(key) && !linesWanted.some(w => w.key === key)) linesWanted.push({ key, name });
        }
    }
    await readNear(owner, ofWanted, linesWanted);
}

/**
 * @param {ChatOwner} owner
 * @param {{ key: string, name: object }[]} ofWanted messages whose siblings, and the lines beside them, to read
 * @param {{ key: string, name: object }[]} linesWanted siblings whose lines to read
 * @returns {Promise<void>}
 */
function readNear(owner, ofWanted, linesWanted) {
    if (!ofWanted.length && !linesWanted.length) return Promise.resolve();
    const read = (async () => {
        try {
            const response = await fetch('/api/chats/near-siblings', {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify({ ...owner, of: ofWanted.map(w => w.name), lines: linesWanted.map(w => w.name) }),
            });
            if (!response.ok) return;
            const answer = await response.json();
            takeNearSiblings(owner, answer);
            linesWanted.forEach(({ key }, i) => {
                const line = answer.lines?.[i];
                if (Array.isArray(line) && line.length) hold(lines, key, line);
            });
        } catch (error) {
            console.warn('[siblings] Could not read the siblings beside the messages shown:', error);
        }
    })();
    for (const { key } of ofWanted) readingSiblings.add(key);
    for (const { key } of linesWanted) readingLines.set(key, read);
    return read.finally(() => {
        for (const { key } of ofWanted) readingSiblings.delete(key);
        for (const { key } of linesWanted) {
            if (readingLines.get(key) === read) readingLines.delete(key);
        }
    });
}
