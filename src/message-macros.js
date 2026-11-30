import { nameMacrosIn } from '../public/scripts/name-macros.js';
import { chatContext } from './chat-request.js';
import { messageScopeOf } from './message-scope.js';
import { scopedMacroSources, macroAuthorshipOf } from '../public/scripts/text-authorship.js';

/**
 * The values of the name macros of texts the page draws, as an answer carries them: by the speaker the texts are from
 * and the persona they were written with (none for the chat's now), each macro's source to its value, and what the
 * mentions among them say. They are the scope's (the chat or card the answer is about, the speaker and the persona),
 * not any one text's, and derived, never stored.
 * @typedef {{ speaker: string | null, persona?: string, values: Record<string, string | null>, about?: import('./endpoints/macros.js').MentionAbout }} ScopeValues
 */

/**
 * @typedef {object} MacroOwner
 * @property {string | null} avatar
 * @property {string | null} groupId
 * @property {import('./chat-request.js').ChatContext | null} [chat] the chat the messages are in, whose settings name the persona
 * @property {string | null} [at] the message the chat is read up to; its end when none
 */

/**
 * Macros the page draws and the scope they are filled in for: the speaker (null for the user) and the persona (null
 * for the chat's now)
 * @typedef {{ sources: string[], speaker: string | null, persona?: string | null }} DisplayedMacros
 */

/**
 * @param {unknown} extra
 * @returns {Record<string, any>}
 */
const extraOf = extra => (extra && typeof extra === 'object' && !Array.isArray(extra) ? /** @type {Record<string, any>} */ (extra) : {});

/**
 * @param {Record<string, any>} message
 * @returns {DisplayedMacros} the name macros the page draws of a message: those a person wrote in its text, and its
 *   bias's; its reasoning is the model's, drawn as written
 */
function displayedMessage(message) {
    const bias = extraOf(message.extra).bias;
    return {
        sources: [...scopedMacroSources(String(message.mes ?? ''), macroAuthorshipOf(message)), ...(typeof bias === 'string' ? nameMacrosIn(bias) : [])],
        ...messageScopeOf(message),
    };
}

/**
 * Each message, alternative and opening the page is sent, as the page draws its macros
 * @param {import('./message-counts.js').CountSources} sources
 * @returns {DisplayedMacros[]}
 */
function displayedMacrosOf({ messages = [], swipes = [] }) {
    /** @type {DisplayedMacros[]} */
    const messageMacros = [];
    for (const message of messages) {
        if (!message || typeof message !== 'object') continue;
        messageMacros.push(displayedMessage(message));
    }
    for (const swipe of swipes) {
        if (swipe && typeof swipe === 'object') messageMacros.push(displayedMessage(swipe));
    }
    return messageMacros;
}

/**
 * The values of macros, filled in once for each scope
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {MacroOwner} owner
 * @param {DisplayedMacros[]} wanted
 * @returns {Promise<ScopeValues[]>} for each scope with macros
 */
export async function scopeMacroValues(directories, owner, macroRequests) {
    /** @type {Map<string, { speaker: string | null, persona: string | null, sources: Set<string> }>} */
    const byScope = new Map();
    for (const { sources, speaker, persona = null } of macroRequests) {
        if (!sources.length) continue;
        const key = JSON.stringify([speaker, persona]);
        const scope = byScope.get(key) ?? { speaker, persona, sources: new Set() };
        for (const source of sources) scope.sources.add(source);
        byScope.set(key, scope);
    }
    if (!byScope.size) return [];
    const { macroValuesIn } = await import('./endpoints/macros.js');
    /** @type {ScopeValues[]} */
    const scopeValues = [];
    for (const { speaker, persona, sources } of byScope.values()) {
        const list = [...sources];
        const { values, about } = await macroValuesIn(directories, { ...owner, name2: speaker, persona }, list);
        scopeValues.push({ speaker, ...(persona === null ? {} : { persona }), values: Object.fromEntries(list.map((source, i) => [source, values[i] ?? null])), ...(Object.keys(about).length ? { about } : {}) });
    }
    return scopeValues;
}

/**
 * The values of the macros each sent message, alternative and opening draws
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {MacroOwner} owner
 * @param {import('./message-counts.js').CountSources} sources
 * @returns {Promise<ScopeValues[] | undefined>} none when they draw none
 */
export async function sentMacroValues(directories, owner, sources) {
    const scopeValues = await scopeMacroValues(directories, owner, displayedMacrosOf(sources));
    return scopeValues.length ? scopeValues : undefined;
}

/**
 * The owner a chat's sent messages fill their macros in for, read up to the last of them
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {Record<string, any>[]} [messages]
 * @returns {MacroOwner}
 */
export function chatMacroOwner(chat, messages = []) {
    const last = messages.at(-1)?.node_id;
    return { avatar: chat.avatar, groupId: chat.groupId, chat, at: typeof last === 'string' ? last : null };
}

/**
 * The values of the macros stored messages draw, for the answer to an action that wrote them
 * @param {import('express').Request} request
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {unknown[]} nodeIds
 * @returns {Promise<ScopeValues[] | undefined>} none when they draw none
 */
export async function storedMessageMacros(request, chat, nodeIds) {
    const ids = [...new Set(nodeIds.filter(id => typeof id === 'string' && id !== ''))].map(String);
    const chatMessages = await Promise.all(ids.map(id => chat.store.chats.displayedMessage(chat.tree, id)));
    const messages = chatMessages.filter(message => message !== null && message !== undefined);
    return sentMacroValues(request.user.directories, chatMacroOwner(chat), { messages });
}

/**
 * The draft of where an answer leaves the chat ending, with the values of the name macros it draws (`macro_values`): as
 * the person's message after where the chat ends
 * @param {import('express').Request} request
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {import('./chat-drafts.js').WireDraft | undefined} draft
 * @returns {Promise<import('./chat-drafts.js').WireDraft | undefined>}
 */
export async function draftWithMacros(request, chat, draft) {
    const sources = draft ? nameMacrosIn(draft.text) : [];
    if (!draft || !sources.length) return draft;
    const [{ values, about }] = await scopeMacroValues(request.user.directories, chatMacroOwner(chat), [{ sources, speaker: null }]);
    return { ...draft, macro_values: { values, ...(about ? { about } : {}) } };
}

/**
 * @param {unknown} value
 * @returns {string | null}
 */
const named = value => (typeof value === 'string' && value !== '' ? value : null);

/**
 * The answer's part for an action that may have changed the values of every macro the page holds: their values now, by
 * the scope the page listed each in
 * @param {import('express').Request} request
 * @param {unknown} displayedMacros the macros the page holds, as `displayedMessageMacros` lists them (page): the open chat
 *   (`avatar_url` or `group_id`) with where it is read up to (`at`), and `scopes`: `[{ avatar_url?, group_id?, speaker,
 *   persona?, sources }]`
 * @returns {Promise<{ macro_values?: (ScopeValues & { avatar_url?: string, group_id?: string })[] }>}
 */
export async function displayedMacroValues(request, displayedMacros) {
    if (!displayedMacros || typeof displayedMacros !== 'object') return {};
    const { avatar_url: openAvatar, group_id: openGroup, at, scopes } = /** @type {Record<string, unknown>} */ (displayedMacros);
    if (!Array.isArray(scopes)) return {};
    /** @type {Map<string, { avatar: string | null, groupId: string | null, macroRequests: DisplayedMacros[] }>} */
    const byOwner = new Map();
    for (const each of scopes.slice(0, 1000)) {
        if (!each || typeof each !== 'object' || !Array.isArray(each.sources)) continue;
        const avatar = named(each.avatar_url);
        const groupId = named(each.group_id);
        const key = JSON.stringify([avatar, groupId]);
        const owner = byOwner.get(key) ?? { avatar, groupId, macroRequests: [] };
        owner.macroRequests.push({
            speaker: typeof each.speaker === 'string' ? each.speaker : null,
            persona: named(each.persona),
            sources: each.sources.filter((/** @type {unknown} */ source) => typeof source === 'string').slice(0, 1000),
        });
        byOwner.set(key, owner);
    }
    try {
        /** @type {(ScopeValues & { avatar_url?: string, group_id?: string })[]} */
        const scopeValues = [];
        for (const { avatar, groupId, macroRequests } of byOwner.values()) {
            const chat = avatar !== null || groupId !== null ? await chatContext(request, { avatar, group: groupId }) : null;
            const isOpen = avatar === named(openAvatar) && groupId === named(openGroup);
            const owner = { avatar, groupId, chat, at: isOpen && typeof at === 'string' && at !== '' ? at : null };
            for (const each of await scopeMacroValues(request.user.directories, owner, macroRequests)) {
                scopeValues.push({ ...(avatar ? { avatar_url: avatar } : {}), ...(groupId ? { group_id: groupId } : {}), ...each });
            }
        }
        return { macro_values: scopeValues };
    } catch (error) {
        console.warn('Could not fill in the macros the page shows:', error);
        return {};
    }
}

