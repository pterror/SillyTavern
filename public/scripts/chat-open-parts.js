/**
 * @typedef {{ type: 'character'|'group', id: string }} ChatOwner
 */

/** @type {Map<string, (owner: ChatOwner) => unknown>} */
const askers = new Map();

/** Parts from the latest chat open response. */
let opened = new Map();

/**
 * @param {string} name a part defined in src/chat-open-parts.js
 * @param {(owner: ChatOwner) => unknown} ask returns the part's query, or undefined to skip the part
 */
export function askOnChatOpen(name, ask) {
    askers.set(name, ask);
}

/**
 * @param {ChatOwner} owner
 * @returns {Record<string, unknown>}
 */
export function chatOpenAsks(owner) {
    /** @type {Record<string, unknown>} */
    const asks = {};
    for (const [name, ask] of askers) {
        const partQuery = ask(owner);
        if (partQuery !== undefined) asks[name] = partQuery;
    }
    return asks;
}

/**
 * @param {unknown} parts
 */
export function takeChatOpenParts(parts) {
    opened = new Map(parts && typeof parts === 'object' ? Object.entries(parts) : []);
}

/**
 * @param {string} name
 * @returns {any}
 */
export function chatOpenPart(name) {
    return opened.get(name) ?? null;
}
