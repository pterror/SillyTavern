/**
 * @typedef {{ type: 'character'|'group', id: string }} ChatOwner
 */

/** @type {Map<string, (owner: ChatOwner) => unknown>} */
const askers = new Map();

/** The parts the latest chat open answered; `open` counts the opens. */
let opened = { open: 0, parts: new Map() };

/**
 * @param {string} name A part src/chat-open-parts.js answers
 * @param {(owner: ChatOwner) => unknown} ask undefined: this open doesn't need the part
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
    opened = { open: opened.open + 1, parts: new Map(parts && typeof parts === 'object' ? Object.entries(parts) : []) };
}

/**
 * Which chat open the page shows: a different number after each.
 * @returns {number}
 */
export function chatOpenCount() {
    return opened.open;
}

/**
 * @param {string} name
 * @returns {any}
 */
export function chatOpenPart(name) {
    return opened.parts.get(name) ?? null;
}

/**
 * @param {string} name
 * @returns {any}
 */
export function takeChatOpenPart(name) {
    const part = chatOpenPart(name);
    opened.parts.delete(name);
    return part;
}
