import { nameMacrosIn } from '../public/scripts/name-macros.js';
import { chatContext } from './chat-request.js';
import { messageScopeOf } from './message-scope.js';
import { scopedMacroSources, macroAuthorshipOf } from '../public/scripts/text-authorship.js';

/**
 * Name macro values for one scope (`speaker`, plus `persona`; absent means the chat's current persona), mapping macro
 * source to value, with mention details in `about`. Computed per scope, not per text, and never stored.
 * @typedef {{ speaker: string | null, persona?: string, values: Record<string, string | null>, about?: import('./endpoints/macros.js').MentionAbout }} ScopeValues
 */

/**
 * @typedef {object} MacroOwner
 * @property {string | null} avatar
 * @property {string | null} groupId
 * @property {import('./chat-request.js').ChatContext | null} [chat] chat whose settings select the persona
 * @property {string | null} [at] node id to read the chat up to; null for its end
 */

/**
 * Macro sources to fill, with their scope: `speaker` null for the user, `persona` null for the chat's current one.
 * @typedef {{ sources: string[], speaker: string | null, persona?: string | null }} DisplayedMacros
 */

/**
 * @param {unknown} extra
 * @returns {Record<string, any>}
 */
const extraOf = extra => (extra && typeof extra === 'object' && !Array.isArray(extra) ? /** @type {Record<string, any>} */ (extra) : {});

/**
 * @param {Record<string, any>} message
 * @returns {DisplayedMacros} name macros in person-written text and in `extra.bias`;
 *   reasoning is model-written and drawn verbatim
 */
function displayedMessage(message) {
    const bias = extraOf(message.extra).bias;
    return {
        sources: [...scopedMacroSources(String(message.mes ?? ''), macroAuthorshipOf(message)), ...(typeof bias === 'string' ? nameMacrosIn(bias) : [])],
        ...messageScopeOf(message),
    };
}

/**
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
 * Fills macros once per distinct scope.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {MacroOwner} owner
 * @param {DisplayedMacros[]} wanted
 * @returns {Promise<ScopeValues[]>} one per scope that has macros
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
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {MacroOwner} owner
 * @param {import('./message-counts.js').CountSources} sources
 * @returns {Promise<ScopeValues[] | undefined>} undefined when there are no macros
 */
export async function sentMacroValues(directories, owner, sources) {
    const scopeValues = await scopeMacroValues(directories, owner, displayedMacrosOf(sources));
    return scopeValues.length ? scopeValues : undefined;
}

/**
 * `MacroOwner` for `chat`, read up to the last of `messages`.
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {Record<string, any>[]} [messages]
 * @returns {MacroOwner}
 */
export function chatMacroOwner(chat, messages = []) {
    const last = messages.at(-1)?.node_id;
    return { avatar: chat.avatar, groupId: chat.groupId, chat, at: typeof last === 'string' ? last : null };
}

/**
 * Macro values for stored messages, for the response to the action that wrote them.
 * @param {import('express').Request} request
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {unknown[]} nodeIds
 * @returns {Promise<ScopeValues[] | undefined>} undefined when there are no macros
 */
export async function storedMessageMacros(request, chat, nodeIds) {
    const ids = [...new Set(nodeIds.filter(id => typeof id === 'string' && id !== ''))].map(String);
    const chatMessages = await Promise.all(ids.map(id => chat.store.chats.displayedMessage(chat.tree, id)));
    const messages = chatMessages.filter(message => message !== null && message !== undefined);
    return sentMacroValues(request.user.directories, chatMacroOwner(chat), { messages });
}

/**
 * Adds `macro_values` to `draft`, filled as a user message at the end of the chat.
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
 * Recomputes every macro the page displays, per the scopes it listed; for actions that may change any macro value.
 * @param {import('express').Request} request
 * @param {unknown} displayedMacros the page's `displayedMessageMacros`: the open chat (`avatar_url` or
 *   `group_id`), `at`, and `scopes`: `[{ avatar_url?, group_id?, speaker, persona?, sources }]`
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
        console.warn('cannot fill displayed macros:', error);
        return {};
    }
}

