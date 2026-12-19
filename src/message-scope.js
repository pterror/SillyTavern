import { substituteNames } from './name-substitution.js';
import { withoutBiasMarkers } from './prompt-line-formatting.js';
import { filledMessageText } from '../public/scripts/text-authorship.js';

/**
 * Name-macro scope of a text within its chat or card: `speaker` (null for the user) and `persona` it was written with
 * (null for the chat's current persona).
 * @typedef {{ speaker: string | null, persona: string | null }} TextScope
 */

/**
 * @param {Record<string, any>} message stored message, swipe, or card greeting
 * @returns {TextScope}
 */
export function messageScopeOf(message) {
    return {
        speaker: message?.is_user ? null : String(message?.name ?? ''),
        persona: typeof message?.persona === 'string' && message.persona !== '' ? message.persona : null,
    };
}

/**
 * @param {Readonly<Record<string, { name?: unknown }>>} personas user's personas by avatar (`personaRecordsOf`)
 * @param {string | null} persona
 * @returns {string | null} `persona` if it is a known named persona, else null
 */
export function knownPersona(personas, persona) {
    const name = persona === null || !Object.hasOwn(personas, persona) ? undefined : personas[persona]?.name;
    return typeof name === 'string' && name !== '' ? persona : null;
}

/**
 * Name context for `scope`: speaker as `{{char}}`, persona as `{{user}}`. An unknown persona falls back to `context`'s.
 * @param {import('./name-substitution.js').NameContext} context the chat's or card's
 * @param {TextScope} scope
 * @param {Readonly<Record<string, { name?: unknown }>>} personas user's personas by avatar (`personaRecordsOf`)
 * @param {string | undefined} [ownName2] `{{char}}` in user-written texts
 * @returns {import('./name-substitution.js').NameContext}
 */
export function scopedContext(context, scope, personas, ownName2 = context.name2) {
    const name2 = scope.speaker ?? ownName2;
    const avatar = knownPersona(personas, scope.persona);
    return avatar === null ? { ...context, name2 } : { ...context, name1: String(personas[avatar].name), name2 };
}

/**
 * Messages as sent in a prompt: person-written text gets its scope's names and loses `{{bias}}` markers;
 * model-written text is kept verbatim (`filledMessageText`).
 * @template {Record<string, any>} M
 * @param {M[]} messages
 * @param {import('./name-substitution.js').NameContext} context
 * @param {Readonly<Record<string, { name?: unknown }>>} personas user's personas by avatar (`personaRecordsOf`)
 * @param {string | undefined} ownName2 `{{char}}` in user-written texts
 * @returns {M[]}
 */
export function filledChat(messages, context, personas, ownName2) {
    return messages.map((message) => {
        if (typeof message?.mes !== 'string') return message;
        const scoped = scopedContext(context, messageScopeOf(message), personas, ownName2);
        return { ...message, mes: filledMessageText(message, text => substituteNames(withoutBiasMarkers(text), scoped)) };
    });
}
