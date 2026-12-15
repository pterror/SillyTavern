import { substituteNames } from './name-substitution.js';
import { withoutBiasMarkers } from './prompt-line-formatting.js';
import { filledMessageText } from '../public/scripts/text-authorship.js';

/**
 * The scope a text's names are filled in from, besides the chat or card it is in: the speaker it is from (null for the
 * person) and the persona it was written with (null for the one the chat is with now)
 * @typedef {{ speaker: string | null, persona: string | null }} TextScope
 */

/**
 * @param {Record<string, any>} message a stored message, an alternative, or a card's greeting drawn as one
 * @returns {TextScope} a person's message's persona is the one it was sent as; a character's, the one a person wrote it
 *   with; one that records none is the chat's now
 */
export function messageScopeOf(message) {
    return {
        speaker: message?.is_user ? null : String(message?.name ?? ''),
        persona: typeof message?.persona === 'string' && message.persona !== '' ? message.persona : null,
    };
}

/**
 * @param {Readonly<Record<string, { name?: unknown }>>} personas the person's, by avatar (`personaRecordsOf`)
 * @param {string | null} persona
 * @returns {string | null} the persona, when it is one of the person's
 */
export function knownPersona(personas, persona) {
    const name = persona === null || !Object.hasOwn(personas, persona) ? undefined : personas[persona]?.name;
    return typeof name === 'string' && name !== '' ? persona : null;
}

/**
 * The names a text of the given scope is filled in with: the scope's speaker as `{{char}}` and the scope's persona as
 * `{{user}}`. A persona no longer among the person's is the chat's now.
 * @param {import('./name-substitution.js').NameContext} context the chat's or card's, for its persona now
 * @param {TextScope} scope
 * @param {Readonly<Record<string, { name?: unknown }>>} personas the person's, by avatar (`personaRecordsOf`)
 * @param {string | undefined} [ownName2] `{{char}}` for the person's texts: the chat's or card's own
 * @returns {import('./name-substitution.js').NameContext}
 */
export function scopedContext(context, scope, personas, ownName2 = context.name2) {
    const name2 = scope.speaker ?? ownName2;
    const avatar = knownPersona(personas, scope.persona);
    return avatar === null ? { ...context, name2 } : { ...context, name1: String(personas[avatar].name), name2 };
}

/**
 * A chat's messages as a prompt sends them: what a person wrote with its names filled in from its scope and its
 * `{{bias}}` markers left out, what a model wrote as written (`filledMessageText`)
 * @template {Record<string, any>} M
 * @param {M[]} messages
 * @param {import('./name-substitution.js').NameContext} context the prompt's
 * @param {Readonly<Record<string, { name?: unknown }>>} personas the person's, by avatar (`personaRecordsOf`)
 * @param {string | undefined} ownName2 `{{char}}` for the person's texts: the chat's own
 * @returns {M[]}
 */
export function filledChat(messages, context, personas, ownName2) {
    return messages.map((message) => {
        if (typeof message?.mes !== 'string') return message;
        const scoped = scopedContext(context, messageScopeOf(message), personas, ownName2);
        return { ...message, mes: filledMessageText(message, text => substituteNames(withoutBiasMarkers(text), scoped)) };
    });
}
