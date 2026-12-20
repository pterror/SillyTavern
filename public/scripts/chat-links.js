import { getStringHash } from './hash-utils.js';
import { isStoredNodeId } from './node-identity.js';
import { newUi } from './new-ui-page.js';
import { CHAT_LINKS_NAME_STYLES } from './name-scopes.js';

/**
 * @typedef {{ of: number, links: [number, number, string][], complete: boolean }} MessageLinks
 * @typedef {{ world: string, picture: string | null }} LinkedEntry
 * @typedef {{ messages: Record<string, MessageLinks>, entries: Record<string, LinkedEntry>, nameStyles: import('@st/protocol/name-styles').NameStyles }} ChatLinks
 */

/** @type {Map<string, MessageLinks>} by node id */
const linksByNode = new Map();
/** @type {Map<string, LinkedEntry>} */
const linked = new Map();
/** @type {Map<() => void, Element>} listener to the element it renders into; dropped once the element is detached */
const listeners = new Map();

/**
 * Pass `replace` for a chat open or push, which carry the full set; other responses add to the held links.
 * @param {ChatLinks | null | undefined} links
 * @param {{ replace?: boolean }} [o]
 */
export function takeChatLinks(links, { replace = false } = {}) {
    if (!links || typeof links !== 'object') return;
    if (replace) {
        linksByNode.clear();
        linked.clear();
        newUi().names.set(CHAT_LINKS_NAME_STYLES, links.nameStyles);
    } else {
        newUi().names.add(CHAT_LINKS_NAME_STYLES, links.nameStyles);
    }
    for (const [nodeId, message] of Object.entries(links.messages ?? {})) linksByNode.set(nodeId, message);
    for (const [thing, entry] of Object.entries(links.entries ?? {})) linked.set(thing, entry);
    for (const [listener, displayedIn] of listeners) {
        if (displayedIn.isConnected) listener();
        else listeners.delete(listener);
    }
}

/**
 * @param {string} thing entity id
 * @returns {LinkedEntry | null}
 */
export const linkedEntry = thing => linked.get(thing) ?? null;

/**
 * Overlay that styles and links entry names in a message. Applies only while the text's hash equals
 * `MessageLinks.of`. The listener is dropped once `displayedIn` is detached.
 * @param {Element} displayedIn
 * @param {() => Record<string, any> | undefined} message
 * @returns {import('@pterror/interact-text/viewer').Overlay}
 */
export function chatLinkOverlay(displayedIn, message) {
    return {
        ranges(from, to, { slice }) {
            const nodeId = message()?.node_id;
            if (typeof nodeId !== 'string' || !isStoredNodeId(nodeId)) return [];
            const found = linksByNode.get(nodeId);
            if (!found || from !== 0) return [];
            const text = slice(from, to);
            if (getStringHash(text) !== found.of) return [];
            return found.links.flatMap(([start, end, thing]) => {
                if (!(Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end <= text.length && start < end)) return [];
                const [box, name] = newUi().names.inline(thing, linked.get(thing)?.picture ?? null);
                return [
                    { from: start, to: end, class: `${box.class} chat-name`, attributes: { ...box.attributes, tabindex: '0', role: 'link' } },
                    { from: start, to: end, class: name.class, attributes: name.attributes },
                ];
            });
        },
        watch(listener) {
            listeners.set(listener, displayedIn);
            return () => listeners.delete(listener);
        },
    };
}
