import { nameMacrosIn } from '../public/scripts/name-macros.js';
import { messageScopeOf } from './message-scope.js';
import { scopedMacroSources, macroAuthorshipOf } from '../public/scripts/text-authorship.js';

/** @typedef {import('./message-scope.js').TextScope} TextScope */
/** @typedef {import('./endpoints/macros.js').MacroPlace} MacroPlace */

/**
 * Name macro values for one scope, by macro source, with mention details in `about`. Computed per scope, not per text,
 * and never stored.
 * @typedef {TextScope & { values: Record<string, string | null>, about?: import('./endpoints/macros.js').MentionAbout }} ScopeValues
 */

/**
 * Macro sources to fill, with the scope of the text they are in.
 * @typedef {{ sources: string[], scope: TextScope }} DisplayedMacros
 */

/** @type {TextScope} what the user types now */
const TYPED = Object.freeze({ speaker: null, persona: null, user: null });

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
        scope: messageScopeOf(message),
    };
}

/**
 * @param {DisplayedMacros[]} wanted
 * @returns {DisplayedMacros[]} one per scope that has macros, each source once
 */
export function byScope(wanted) {
    /** @type {Map<string, { scope: TextScope, sources: Set<string> }>} */
    const scopes = new Map();
    for (const { sources, scope } of wanted) {
        if (!sources.length) continue;
        const key = JSON.stringify([scope.speaker, scope.persona, scope.user]);
        const same = scopes.get(key) ?? { scope, sources: new Set() };
        for (const source of sources) same.sources.add(source);
        scopes.set(key, same);
    }
    return [...scopes.values()].map(({ scope, sources }) => ({ scope, sources: [...sources] }));
}

/**
 * @param {Record<string, any>[]} messages stored messages, swipes or greetings
 * @returns {DisplayedMacros[]} as `byScope`
 */
export const macrosIn = messages => byScope(messages.map(displayedMessage));

/**
 * Fills macros once per distinct scope.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {MacroPlace} place
 * @param {DisplayedMacros[]} wanted
 * @returns {Promise<ScopeValues[]>} one per scope that has macros
 */
export async function scopeMacroValues(directories, place, wanted) {
    const scopes = byScope(wanted);
    if (!scopes.length) return [];
    const { macroValuesIn } = await import('./endpoints/macros.js');
    /** @type {ScopeValues[]} */
    const scopeValues = [];
    for (const { scope, sources } of scopes) {
        const { values, about } = await macroValuesIn(directories, place, scope, sources);
        scopeValues.push({ ...scope, values: Object.fromEntries(sources.map((source, i) => [source, values[i] ?? null])), ...(Object.keys(about).length ? { about } : {}) });
    }
    return scopeValues;
}

/**
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {MacroPlace} place
 * @param {(Record<string, any> | null | undefined)[]} messages stored messages, swipes or greetings
 * @returns {Promise<ScopeValues[] | undefined>} undefined when there are no macros
 */
export async function sentMacroValues(directories, place, messages) {
    const scopeValues = await scopeMacroValues(directories, place, messages.flatMap(message => (message && typeof message === 'object' ? [displayedMessage(message)] : [])));
    return scopeValues.length ? scopeValues : undefined;
}

/**
 * Adds `macro_values` to `draft`, filled as a user message at the end of the chat.
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {import('./chat-drafts.js').WireDraft | undefined} draft
 * @returns {Promise<import('./chat-drafts.js').WireDraft | undefined>}
 */
export async function draftWithMacros(chat, draft) {
    const sources = draft ? nameMacrosIn(draft.text) : [];
    if (!draft || !sources.length) return draft;
    const [{ values, about }] = await scopeMacroValues(chat.directories, { chat }, [{ sources, scope: TYPED }]);
    return { ...draft, macro_values: { values, ...(about ? { about } : {}) } };
}
