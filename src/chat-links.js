import { CHAT_TEXT_LINK_READS_PER_RESPONSE } from '@st/worldbuilding/protocol';
import { storedImageUrl } from '@st/name-styles/name-style';

import { getStringHash } from '../public/scripts/hash-utils.js';
import { worldInfoGlobalsOf } from '../public/scripts/world-info-globals.js';
import { lorebookKey, lorebookValue } from './held.js';
import { readSettingsFor, settingsContextOf } from './settings-reads.js';
import { matchDefaultsOf } from './world-info/key-matching.js';
import { everyLorebook, lorebooksAt } from './world-info/lorebooks-at.js';
import { References, linksAmong } from './world-info/references.js';

/**
 * @typedef {{ of: number, links: [number, number, string][], complete: boolean }} MessageLinks
 * @typedef {{ world: string, picture: string | null }} LinkedEntry
 * @typedef {{ messages: Record<string, MessageLinks>, entries: Record<string, LinkedEntry> }} ChatLinks `entries` by place
 * @typedef {{ nodeId: string, text: string }} LinkedText
 */

/**
 * The lorebooks a reply after `point` reads.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./user-stores.js').UserStore} store
 * @param {import('./held.js').Point} point
 * @returns {Promise<bigint[]>}
 */
export async function chatLorebooks(directories, store, point) {
    const settings = readSettingsFor(directories, await settingsContextOf(directories, { point }), ['world_info_settings', 'persona']);
    const selected = settings.world_info_settings?.world_info?.globalSelect ?? [];
    const played = /^\d+$/.test(settings.persona) ? BigInt(settings.persona) : null;
    return everyLorebook(await lorebooksAt(store.lib, point, { selected, played }));
}

/**
 * What to state at a point so that `book` is in use from there on, or no longer is.
 * @param {bigint} book
 * @param {boolean} used
 * @returns {import('./chat-engine.js').StateOp}
 */
export const lorebookChange = (book, used) => ({ key: lorebookKey(book), ...(used ? { value: lorebookValue(book) } : {}) });

/**
 * Whether a reply in the chat reads `book`.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./user-stores.js').UserStore} store
 * @param {bigint} tree
 * @param {import('./chat-engine.js').Actor} actor whose chat position is read
 * @param {bigint} book
 * @returns {Promise<boolean>}
 */
export async function chatReadsBook(directories, store, tree, actor, book) {
    return (await chatLorebooks(directories, store, await landingPoint(store, tree, actor))).includes(book);
}

/**
 * Entry-name matches in `texts` (newest first) for entries of `books`, using each world's matching rules. The texts
 * share a budget of `maxReads`. If the budget runs out mid-text, only the first text is answered, with
 * `complete: false` (found links are correct, later names may be missed); the others are omitted and the page
 * requests them again when shown.
 * @param {References} references
 * @param {bigint[]} books
 * @param {LinkedText[]} texts
 * @param {number} [maxReads]
 * @returns {Promise<{ messages: Record<string, MessageLinks>, things: string[] }>}
 */
export async function linksOfTexts(references, books, texts, maxReads = CHAT_TEXT_LINK_READS_PER_RESPONSE) {
    /** @type {Record<string, MessageLinks>} */
    const messages = {};
    /** @type {Set<string>} */
    const things = new Set();
    let left = maxReads;
    for (const [i, { nodeId, text }] of texts.entries()) {
        /** @type {import('./world-info/references.js').Link[]} */
        const spans = [];
        let complete = true;
        for (const book of books) {
            const found = await references.spans(book, 0n, text, { maxReads: left });
            if (found === null) continue;
            left -= found.reads;
            spans.push(...found.spans);
            if (!found.complete) {
                complete = false;
                break;
            }
        }
        if (!complete && i > 0) break;
        const links = linksAmong(spans).map(/** @returns {[number, number, string]} */ link => [link.from, link.to, String(link.entry)]);
        links.forEach(([, , thing]) => things.add(thing));
        messages[nodeId] = { of: getStringHash(text), links, complete };
        if (!complete) break;
    }
    return { messages, things: [...things] };
}

/**
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./user-stores.js').UserStore} store
 */
function referencesOf(directories, store) {
    const globals = worldInfoGlobalsOf(readSettingsFor(directories, {}, ['world_info_settings']).world_info_settings);
    return new References(store.lib, { defaults: matchDefaultsOf(globals) });
}

/**
 * World, open location and picture of each linked entry; the name style may show the picture beside the name.
 * @param {import('./user-stores.js').UserStore} store
 * @param {string[]} things ids of places in lorebooks
 * @returns {Promise<Record<string, LinkedEntry>>} by place
 */
async function linkedEntries(store, things) {
    if (!things.length) return {};
    /** @type {({ place: bigint, book: bigint } | null)[]} */
    const places = await store.lib.store.worldQuery('places', { ids: things.map(BigInt) });
    const byWorld = Map.groupBy(places.filter(at => at !== null), at => at.book);
    /** @type {Record<string, LinkedEntry>} */
    const linked = {};
    for (const [world, inWorld] of byWorld) {
        /** @type {(string | null)[]} */
        const pictures = await store.lib.store.worldQuery('worldbuildingPictures', { book: world, entities: inWorld.map(at => at.place) });
        inWorld.forEach(({ place }, i) => {
            const picture = pictures[i];
            linked[String(place)] = { world: String(world), picture: picture ? storedImageUrl(picture) : null };
        });
    }
    return linked;
}

/**
 * @param {Record<string, any> | null | undefined} message
 * @returns {string | null}
 */
const displayedText = message => (message && typeof message.mes === 'string' ? message.mes : null);

/**
 * Links in the texts of `messages`, to entries of the lorebooks a reply after `point` reads.
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {(Record<string, any> | null | undefined)[]} messages newest first; those that aren't stored are left out
 * @param {import('./held.js').Point} point
 * @returns {Promise<ChatLinks>}
 */
export async function chatLinks({ directories, store }, messages, point) {
    const texts = messages.flatMap(message => {
        const text = displayedText(message);
        return typeof message?.node_id === 'string' && message.node_id !== '' && text !== null ? [{ nodeId: message.node_id, text }] : [];
    });
    const books = texts.length ? await chatLorebooks(directories, store, point) : [];
    if (!books.length) return { messages: Object.fromEntries(texts.map(({ nodeId, text }) => [nodeId, { of: getStringHash(text), links: [], complete: true }])), entries: {} };
    const found = await linksOfTexts(referencesOf(directories, store), books, texts);
    return { messages: found.messages, entries: await linkedEntries(store, found.things) };
}

/**
 * @param {import('./user-stores.js').UserStore} store
 * @param {bigint} tree
 * @param {import('./chat-engine.js').Actor} actor
 * @returns {Promise<import('./held.js').Point>}
 */
async function landingPoint(store, tree, actor) {
    const nodeId = await store.chats.landingOf(tree, actor);
    const [at] = nodeId === null ? [null] : await store.chats.messageIds([nodeId]);
    return { tree, at };
}
