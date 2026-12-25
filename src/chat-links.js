import { CHAT_TEXT_LINK_READS_PER_RESPONSE } from '@st/worldbuilding/protocol';
import { storedImageUrl } from '@st/name-styles/name-style';

import { getStringHash } from '../public/scripts/hash-utils.js';
import { worldInfoGlobalsOf } from '../public/scripts/world-info-globals.js';
import { CHAT_LINKS_NAME_STYLES } from '../public/scripts/name-scopes.js';
import { TYPE } from './library-codes.js';
import { LOREBOOK, PRESENT, lorebookKey, lorebookValue } from './held.js';
import { readSettingsFor, settingsContextOf } from './settings-reads.js';
import { onUserStoreOpened, userStore } from './user-stores.js';
import { reading } from '../engine/reads.js';
import { matchDefaultsOf } from './world-info/key-matching.js';
import { everyLorebook, lorebooksAt } from './world-info/lorebooks-at.js';
import { References, linksAmong } from './world-info/references.js';

const TRACKED_MESSAGES_MAX = 256;
const TRACKED_SESSIONS_MAX = 256;

/**
 * @typedef {{ of: number, links: [number, number, string][], complete: boolean }} MessageLinks
 * @typedef {{ world: string, picture: string | null }} LinkedEntry
 * @typedef {{ messages: Record<string, MessageLinks>, entries: Record<string, LinkedEntry>, nameStyles: import('@st/protocol/name-styles').NameStyles }} ChatLinks
 * @typedef {{ nodeId: string, text: string }} LinkedText
 * @typedef {{ directories: import('./users.js').UserDirectoryList, handle: string, tree: bigint, nodeIds: string[] }} TrackedLinks
 */

/**
 * The lorebooks a reply after `point` reads.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./user-stores.js').UserStore} store
 * @param {import('./held.js').Point} point
 * @returns {Promise<bigint[]>}
 */
export async function chatLorebooks(directories, store, point) {
    const [nodeId] = point.at === null ? [null] : await store.chats.externalIds([point.at]);
    const settings = readSettingsFor(directories, await settingsContextOf(directories, { chat: { tree: point.tree }, nodeId }), ['world_info_settings', 'persona']);
    const selected = settings.world_info_settings?.world_info?.globalSelect ?? [];
    const played = /^\d+$/.test(settings.persona) ? BigInt(settings.persona) : null;
    return everyLorebook(await lorebooksAt(store.lib, point, { selected, played }));
}

/**
 * What to state at a point so that `book` is in use from there on, or no longer is.
 * @param {bigint} book
 * @param {boolean} used
 * @returns {{ key: string, value: string | null }} `value` null: the key is unset
 */
export const lorebookChange = (book, used) => ({ key: lorebookKey(book), value: used ? lorebookValue(book) : null });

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
    const globals = worldInfoGlobalsOf(readSettingsFor(directories, { avatar: null, groupId: null, tree: null, nodeId: null }, ['world_info_settings']).world_info_settings);
    return new References(store.lib, { defaults: matchDefaultsOf(globals) });
}

/** @type {Map<string, TrackedLinks>} */
const trackedBySession = new Map();

/** @typedef {(context: import('@st/server-ui').ViewContext, scope: string, things: string[], o: { adding: boolean }) => Promise<import('@st/protocol/name-styles').NameStyles>} NameStylesOf */

/** @type {NameStylesOf} */
let nameStylesOf = async () => ({ styles: {}, things: {} });

/**
 * Sets the name-style resolver; called by the server wiring.
 * @param {NameStylesOf} resolve
 */
export function resolveChatLinkNameStyles(resolve) {
    nameStylesOf = resolve;
}

/**
 * Drops tracked links for all sessions of user `handle` (e.g. account closed).
 * @param {string} handle
 */
export function forgetChatLinks(handle) {
    for (const [session, sessionLinks] of [...trackedBySession]) {
        if (sessionLinks.handle === handle) trackedBySession.delete(session);
    }
}

/**
 * @param {string} session
 * @param {TrackedLinks} sessionLinks
 */
function track(session, sessionLinks) {
    trackedBySession.delete(session);
    trackedBySession.set(session, sessionLinks);
    for (const old of trackedBySession.keys()) {
        if (trackedBySession.size <= TRACKED_SESSIONS_MAX) break;
        trackedBySession.delete(old);
    }
}

/**
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./user-stores.js').UserStore} store
 * @param {{ session: string, point: import('./held.js').Point }} chat
 * @param {LinkedText[]} texts newest first
 * @param {{ adding: boolean, handle: string }} o
 * @returns {Promise<ChatLinks>}
 */
async function linksFor(directories, store, chat, texts, { adding, handle }) {
    const books = await chatLorebooks(directories, store, chat.point);
    const found = books.length && texts.length
        ? await linksOfTexts(referencesOf(directories, store), books, texts)
        : { messages: Object.fromEntries(texts.map(({ nodeId, text }) => [nodeId, { of: getStringHash(text), links: [], complete: true }])), things: [] };
    const foundIds = Object.keys(found.messages);
    const before = trackedBySession.get(chat.session);
    const kept = adding && before?.tree === chat.point.tree ? before.nodeIds.filter(id => !foundIds.includes(id)) : [];
    track(chat.session, { directories, handle, tree: chat.point.tree, nodeIds: [...foundIds, ...kept].slice(0, TRACKED_MESSAGES_MAX) });
    const nameStyles = await nameStylesOf({ user: { handle, directories: /** @type {any} */ (directories) }, session: chat.session, actsFor: chat.session, device: null, chat: null }, CHAT_LINKS_NAME_STYLES, found.things, { adding });
    return { messages: found.messages, entries: await linkedEntries(store, found.things), nameStyles };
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
 * Links for `messages` (newest last, path order). Tracked per tab session so a name change pushes them again;
 * undefined without a tab session.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {(Record<string, any> | null | undefined)[]} messages
 * @param {{ adding?: boolean, at?: bigint | null }} [o] adding: add to the tab's tracked messages instead of
 *   replacing them; at: the message whose lorebooks apply, null for the start; without it, where the tab is
 * @returns {Promise<ChatLinks | undefined>}
 */
export async function chatLinks(directories, chat, messages, { adding = true, at } = {}) {
    const session = chat.session.header;
    if (!session || session === 'none') return undefined;
    const texts = [...messages].reverse().flatMap(message => {
        const text = displayedText(message);
        return typeof message?.node_id === 'string' && message.node_id !== '' && text !== null ? [{ nodeId: message.node_id, text }] : [];
    });
    const point = at === undefined ? await landingPoint(chat.store, chat.tree, chat.session.reader()) : { tree: chat.tree, at };
    return linksFor(directories, chat.store, { session, point }, texts, { adding, handle: chat.session.user });
}

/**
 * `chatLinks` for stored messages by node id, as displayed.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {unknown[]} nodeIds newest last
 * @returns {Promise<ChatLinks | undefined>}
 */
export async function storedChatLinks(directories, chat, nodeIds) {
    return chatLinks(directories, chat, await displayedMessages(chat.store, chat.tree, nodeIds));
}

/**
 * @param {import('./user-stores.js').UserStore} store
 * @param {bigint} tree
 * @param {unknown[]} nodeIds
 */
async function displayedMessages(store, tree, nodeIds) {
    const ids = [...new Set(nodeIds.filter(id => typeof id === 'string' && id !== ''))].map(String);
    const storedMessages = await Promise.all(ids.map(id => store.chats.displayedMessage(tree, id)));
    return storedMessages.flatMap((message, i) => (message ? [{ ...message, node_id: ids[i] }] : []));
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

export const CHAT_LINKS_EVENT = 'chat-links';

// Record kinds that can change entry names or which books a chat reads.
const KINDS_OF_ENTITIES = new Set(['textValue', 'jsonValue', 'valueDelete', 'itemPlace', 'itemDelete', 'histSet', 'histDelete', 'histEdit', 'histPlace', 'textEdit']);
const KINDS_ALWAYS = new Set(['entityDelete', 'histEntityDelete', 'histRestore', 'histRevert', 'nameSuggestionMark', 'bookChoose', 'entryCopy', 'binned', 'binRestored']);
const NAMED_TYPES = new Set(/** @type {number[]} */ ([TYPE.entry, TYPE.place, TYPE.book, TYPE.character]));
const STATE_KINDS = new Set(['stateChange', 'stateUnset']);
const ENTITIES_CHECKED_AT_MOST = 64;

/**
 * @param {import('./user-stores.js').UserStore['lib']} lib
 * @param {any[]} records
 */
async function touchesNames(lib, records) {
    if (records.some(r => KINDS_ALWAYS.has(r?.kind)
        || ((r?.kind === 'entityCreate' || r?.kind === 'entityUpdate') && (r.type === TYPE.place || r.type === TYPE.book))
        // An unset names the change it hides, not its key.
        || (STATE_KINDS.has(r?.kind) && (typeof r.key !== 'string' || r.key.startsWith(LOREBOOK) || r.key.startsWith(PRESENT))))) return true;
    const ids = [...new Set(records.filter(r => KINDS_OF_ENTITIES.has(r?.kind) && typeof r.entity === 'bigint').map(r => r.entity))];
    if (ids.length > ENTITIES_CHECKED_AT_MOST) return true;
    if (!ids.length) return false;
    return (await lib.entities(ids)).some(e => e && NAMED_TYPES.has(e.type));
}

/**
 * @param {string} session
 * @param {TrackedLinks} sessionLinks
 * @param {import('./user-stores.js').UserStore} store
 */
async function relink(session, sessionLinks, store) {
    const messages = await displayedMessages(store, sessionLinks.tree, [...sessionLinks.nodeIds].reverse());
    const texts = [...messages].reverse().flatMap(m => (typeof m.mes === 'string' ? [{ nodeId: m.node_id, text: m.mes }] : []));
    const point = await landingPoint(store, sessionLinks.tree, { user: sessionLinks.handle, session });
    const links = await linksFor(sessionLinks.directories, store, { session, point }, texts, { adding: false, handle: sessionLinks.handle });
    store.events.emit(CHAT_LINKS_EVENT, { session, links });
}

/** @type {Set<Promise<void>>} */
const relinking = new Set();

/**
 * Resolves when no relink push is running or queued.
 * @returns {Promise<void>}
 */
export async function chatLinksSettled() {
    while (relinking.size > 0) await Promise.all(relinking);
}

// One relink at a time per store, each reading after all commits it covers, so pushes go out in commit order and a
// tab never receives an older push after a newer one.
onUserStoreOpened(({ events, lib, handle }) => {
    let pending = /** @type {any[] | null} */ (null);
    let running = /** @type {Promise<void> | null} */ (null);
    const drain = async () => {
        await new Promise(resolve => setImmediate(resolve));
        while (pending) {
            const seen = pending;
            pending = null;
            await reading(async () => {
                if (!await touchesNames(lib, seen)) return;
                for (const [session, sessionLinks] of [...trackedBySession]) {
                    if (sessionLinks.handle !== handle) continue;
                    await relink(session, sessionLinks, await userStore(sessionLinks.directories, sessionLinks.handle));
                }
            });
        }
    };
    const start = () => {
        const run = drain().catch(error => console.error('[chat links] not pushed:', error)).finally(() => {
            relinking.delete(run);
            running = null;
            if (pending) start();
        });
        running = run;
        relinking.add(run);
    };
    events.on('commit', (/** @type {any[]} */ records) => {
        if (![...trackedBySession.values()].some(h => h.handle === handle)) return;
        if (pending) pending.push(...records);
        else pending = [...records];
        if (!running) start();
    });
});
