import { baseChatReplace, substituteParams } from './macro-substitution.js';
import { filledMessageText } from '../public/scripts/text-authorship.js';

/**
 * The scope a text's macros are filled in from, besides the chat or card it is in: the speaker it is from (null for the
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
 * @param {Record<string, any>} powerUser the settings the personas are in (`power_user`)
 * @param {string | null} persona
 * @returns {string | null} the persona, when it is one of the person's
 */
export function knownPersona(powerUser, persona) {
    const name = persona === null ? undefined : powerUser?.personas?.[persona];
    return typeof name === 'string' && name !== '' ? persona : null;
}

/**
 * A context macros are filled in with, for a text of the given scope: with the scope's speaker as `{{char}}` and the
 * scope's persona as `{{user}}` and `{{persona}}`. A persona no longer among the person's is the chat's now.
 * @param {import('./macro-substitution.js').SubstituteParamsContext} context the chat's or card's, for its persona now
 * @param {TextScope} scope
 * @param {Record<string, any>} powerUser the settings the personas are in (`power_user`)
 * @param {string | undefined} [ownName2] `{{char}}` for the person's texts: the chat's or card's own
 * @returns {import('./macro-substitution.js').SubstituteParamsContext}
 */
export function scopedContext(context, scope, powerUser, ownName2 = context.name2) {
    const name2 = scope.speaker ?? ownName2;
    const avatar = knownPersona(powerUser, scope.persona);
    if (avatar === null) return { ...context, name2 };
    const name1 = powerUser.personas[avatar];
    const description = powerUser.persona_data?.[avatar]?.description;
    const persona = baseChatReplace(typeof description === 'string' ? description.trim() : '', { ...context, name1, name2 });
    return { ...context, name1, name2, characterCard: { ...(context.characterCard ?? {}), persona: persona ?? '' } };
}

/**
 * A chat's messages as a prompt sends them: each one's text with the macros a person wrote filled in from its scope,
 * what a model wrote as written (`filledMessageText`)
 * @template {Record<string, any>} M
 * @param {M[]} messages
 * @param {import('./macro-substitution.js').SubstituteParamsContext} context the prompt's
 * @param {Record<string, any>} powerUser the settings the personas are in (`power_user`)
 * @param {string | undefined} ownName2 `{{char}}` for the person's texts: the chat's own
 * @returns {M[]}
 */
export function filledChat(messages, context, powerUser, ownName2) {
    return messages.map((message) => {
        if (typeof message?.mes !== 'string') return message;
        const scoped = scopedContext(context, messageScopeOf(message), powerUser, ownName2);
        const mes = filledMessageText(message, (text, values) => substituteParams(text, { ...scoped, dynamicMacros: { ...scoped.dynamicMacros, ...values } }));
        return { ...message, mes };
    });
}
