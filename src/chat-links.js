import { CHAT_TEXT_LINK_READS_PER_RESPONSE } from '@st/worldbuilding/protocol';
import { storedImageUrl } from '@st/name-styles/name-style';

import { getStringHash } from '../public/scripts/hash-utils.js';
import { character_world_link } from '../public/scripts/character-world-link.js';
import { worldInfoGlobalsOf } from '../public/scripts/world-info-globals.js';
import { CHAT_LINKS_NAME_STYLES } from '../public/scripts/name-scopes.js';
import { TYPE } from './library-codes.js';
import { readSettingsFor, settingsContextOf } from './settings-reads.js';
import { personaRecordsOf } from './persona-records.js';
import { onUserStoreOpened, userStore } from './user-stores.js';
import { reading } from '../engine/reads.js';
import { getCharacterWorldLink } from './world-info-files.js';
import { matchDefaultsOf } from './world-info/key-matching.js';
import { characterOfBook } from './world-info-engine.js';
import { References, linksAmong } from './world-info/references.js';

const WORLD_INFO_METADATA_KEY = 'world_info';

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
 * The worlds a reply in the chat reads, as generation chooses them (`resolveWorldInfoCandidates`): the ones used in
 * every chat, the character's own world (unless its card's book stands in for it) and its extra books, the chat's and
 * the persona's. A group's chat reads its members'. A card's own book is not among them: none of its entries can be
 * opened on the worldbuilding page, so none is linked.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./user-stores.js').UserStore} store
 * @param {bigint} tree
 * @param {Record<string, unknown>} metadata the chat's, where it is shown
 * @returns {Promise<bigint[]>}
 */
export async function chatWorlds(directories, store, tree, metadata) {
    const taking = await chatMembers(store, tree);
    if (!taking) return [];
    const { group, members } = taking;
    const settings = readSettingsFor(directories, await settingsContextOf(directories, { avatar: group === null ? members[0] : null, groupId: group, chat: { tree } }), ['world_info_settings', 'persona']);
    const persona = typeof settings.persona === 'string' ? personaRecordsOf(directories)[settings.persona]?.lorebook : undefined;
    /** @type {Set<string>} */
    const names = new Set(settings.world_info_settings?.world_info?.globalSelect ?? []);
    const cards = members.length ? await store.lib.cardWorlds(members) : [];
    for (const [i, avatar] of members.entries()) {
        const own = cards[i]?.world;
        const card = { data: { extensions: { world: own }, ...(cards[i]?.book ? { character_book: {} } : {}) } };
        if (typeof own === 'string' && own && getCharacterWorldLink(directories, card) !== character_world_link.EMBEDDED) names.add(own);
        for (const extra of await store.lib.extraBookNames(avatar)) names.add(extra);
    }
    const chatWorld = metadata?.[WORLD_INFO_METADATA_KEY];
    if (typeof chatWorld === 'string' && chatWorld) names.add(chatWorld);
    if (typeof persona === 'string' && persona) names.add(persona);
    /** @type {bigint[]} */
    const books = [];
    for (const name of names) {
        if (typeof name !== 'string' || !name) continue;
        const found = await store.lib.books.find(name);
        if (found?.defined && !books.includes(found.id)) books.push(found.id);
    }
    return books;
}

/**
 * The characters taking part in the chat (their avatars) and its group's id, null for a character's chat; null when the
 * chat has no owner.
 * @param {import('./user-stores.js').UserStore} store
 * @param {bigint} tree
 * @returns {Promise<{ group: string | null, members: string[] } | null>}
 */
async function chatMembers(store, tree) {
    const [owner] = await store.lib.store.libraryKeys([tree]);
    if (!owner) return null;
    const group = owner.type === TYPE.group ? owner.key : null;
    const members = group === null
        ? [owner.key]
        : (await store.lib.groups([group]))[0]?.members?.filter((/** @type {unknown} */ m) => typeof m === 'string') ?? [];
    return { group, members };
}

/**
 * Whether a reply in the chat reads `book`: one of `chatWorlds`, or the own book of a character taking part in it whose
 * card names no world that stands in for it (`getCharacterLore`).
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./user-stores.js').UserStore} store
 * @param {bigint} tree
 * @param {{ user: string, session: string | null }} actor whose place in the chat it is read at
 * @param {bigint} book
 * @returns {Promise<boolean>}
 */
export async function chatReadsBook(directories, store, tree, actor, book) {
    const [entity] = await store.lib.entities([book]);
    const character = entity ? characterOfBook(entity) : null;
    if (character !== null) {
        const [owner] = await store.lib.entities([character]);
        if (!owner || !((await chatMembers(store, tree))?.members.includes(owner.key) ?? false)) return false;
        const [card] = await store.lib.cards([owner.key]);
        return getCharacterWorldLink(directories, card) !== character_world_link.FILE;
    }
    return (await chatWorlds(directories, store, tree, await landingMetadata(store, tree, actor))).includes(book);
}

/**
 * Where each text writes a name of an entry of `books`, newest first: the texts share `maxReads` reads. A text that
 * the reads left can't look through whole is answered only when it is the first, which had them all (`complete`
 * false: the links found are right, a later word may be a name it didn't reach); the rest are not answered, so the
 * page asks for them again when it shows them. Every name is matched as the entry's world matches it.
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
 * The looks area's resolution, which the server's wiring hands in.
 * @param {NameStylesOf} resolve
 */
export function resolveChatLinkNameStyles(resolve) {
    nameStylesOf = resolve;
}

/**
 * Forgets the links tracked for the sessions of the user `handle`, as for an account closed.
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
 * @param {{ session: string, tree: bigint, metadata: Record<string, unknown> }} chat
 * @param {LinkedText[]} texts newest first
 * @param {{ adding: boolean, handle: string }} o
 * @returns {Promise<ChatLinks>}
 */
async function linksFor(directories, store, chat, texts, { adding, handle }) {
    const books = await chatWorlds(directories, store, chat.tree, chat.metadata);
    const found = books.length && texts.length
        ? await linksOfTexts(referencesOf(directories, store), books, texts)
        : { messages: Object.fromEntries(texts.map(({ nodeId, text }) => [nodeId, { of: getStringHash(text), links: [], complete: true }])), things: [] };
    const foundIds = Object.keys(found.messages);
    const before = trackedBySession.get(chat.session);
    const kept = adding && before?.tree === chat.tree ? before.nodeIds.filter(id => !foundIds.includes(id)) : [];
    track(chat.session, { directories, handle, tree: chat.tree, nodeIds: [...foundIds, ...kept].slice(0, TRACKED_MESSAGES_MAX) });
    const nameStyles = await nameStylesOf({ user: { handle, directories: /** @type {any} */ (directories) }, session: chat.session, actsFor: chat.session, device: null, chat: null }, CHAT_LINKS_NAME_STYLES, found.things, { adding });
    return { messages: found.messages, entries: await linkedEntries(store, found.things), nameStyles: nameStyles };
}

/**
 * Each linked entry's world, where it opens, and its own picture, which its look may place beside its name.
 * @param {import('./user-stores.js').UserStore} store
 * @param {string[]} things
 * @returns {Promise<Record<string, LinkedEntry>>}
 */
async function linkedEntries(store, things) {
    if (!things.length) return {};
    const described = await store.lib.books.describeEntries(things.map(BigInt));
    /** @type {Map<string, string[]>} */
    const byWorld = new Map();
    things.forEach((thing, i) => {
        const world = described[i]?.world;
        if (world) byWorld.set(world, [...(byWorld.get(world) ?? []), thing]);
    });
    /** @type {Record<string, LinkedEntry>} */
    const linked = {};
    for (const [world, inWorld] of byWorld) {
        /** @type {(string | null)[]} */
        const pictures = await store.lib.store.worldQuery('worldbuildingPictures', { book: BigInt(world), entities: inWorld.map(BigInt) });
        inWorld.forEach((thing, i) => {
            const picture = pictures[i];
            linked[thing] = { world, picture: picture ? storedImageUrl(picture) : null };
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
 * The links an old answer carries for the messages it carries (`messages`, newest last, as a chat's path is), kept as
 * what the tab's chat draws, so a change of a name pushes them again. A request with no tab gets none.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {(Record<string, any> | null | undefined)[]} messages
 * @param {{ adding?: boolean, metadata?: Record<string, unknown> }} [o] adding: more of what the tab shows, kept with
 * what it held; metadata: the chat's where it is shown, when the answer has it
 * @returns {Promise<ChatLinks | undefined>}
 */
export async function chatLinks(directories, chat, messages, { adding = true, metadata } = {}) {
    const session = chat.session.header;
    if (!session || session === 'none') return undefined;
    const texts = [...messages].reverse().flatMap(message => {
        const text = displayedText(message);
        return typeof message?.node_id === 'string' && message.node_id !== '' && text !== null ? [{ nodeId: message.node_id, text }] : [];
    });
    const chatMetadata = metadata ?? await landingMetadata(chat.store, chat.tree, chat.session.reader());
    return linksFor(directories, chat.store, { session, tree: chat.tree, metadata: chatMetadata }, texts, { adding, handle: chat.session.user });
}

/**
 * The links of stored messages by their ids, read as the chat shows them.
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
 * @param {{ user: string, session: string | null }} actor
 * @returns {Promise<Record<string, unknown>>}
 */
async function landingMetadata(store, tree, actor) {
    const at = await store.chats.landingOf(tree, actor);
    const [atId] = at === null ? [null] : await store.chats.messageIds([at]);
    return (await store.chats.metadata(tree, atId ?? null, null)) ?? {};
}

export const CHAT_LINKS_EVENT = 'chat-links';

// The records that can change which words are an entry's name or which worlds a chat reads.
const KINDS_OF_ENTITIES = new Set(['textValue', 'jsonValue', 'valueDelete', 'itemPlace', 'itemDelete', 'histSet', 'histDelete', 'histEdit']);
const KINDS_ALWAYS = new Set(['entityDelete', 'histEntityDelete', 'histRestore', 'histRevert', 'nameSuggestionMark', 'bookChoose', 'stateUnset']);
const NAMED_TYPES = new Set([TYPE.entry, TYPE.book, TYPE.character]);
const ENTITIES_CHECKED_AT_MOST = 64;

/**
 * @param {import('./user-stores.js').UserStore['lib']} lib
 * @param {any[]} records
 */
async function touchesNames(lib, records) {
    if (records.some(r => KINDS_ALWAYS.has(r?.kind)
        || ((r?.kind === 'entityCreate' || r?.kind === 'entityUpdate') && (r.type === TYPE.entry || r.type === TYPE.book))
        || (r?.kind === 'stateChange' && r.key === WORLD_INFO_METADATA_KEY))) return true;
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
    const metadata = await landingMetadata(store, sessionLinks.tree, { user: sessionLinks.handle, session });
    const links = await linksFor(sessionLinks.directories, store, { session, tree: sessionLinks.tree, metadata }, texts, { adding: false, handle: sessionLinks.handle });
    store.events.emit(CHAT_LINKS_EVENT, { session, links });
}

/** @type {Set<Promise<void>>} */
const relinking = new Set();

/**
 * Resolves once no push of relinked chats is running or waiting.
 * @returns {Promise<void>}
 */
export async function chatLinksSettled() {
    while (relinking.size > 0) await Promise.all(relinking);
}

// One relink at a time per store, each reading the store after every commit it covers: pushes leave in the order of
// the commits they answer, so the last one a tab gets is never older than one before it.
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
