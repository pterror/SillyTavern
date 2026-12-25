import { substituteNames } from './name-substitution.js';
import { withoutBiasMarkers } from './prompt-line-formatting.js';
import { filledMessageText } from '../public/scripts/text-authorship.js';

/**
 * What a text's name macros stand for where it was written. A null falls back to the chat's own.
 * @typedef {object} TextScope
 * @property {string | null} speaker name of who speaks in it (`{{char}}`); null for the user
 * @property {string | null} persona id of the character the user played (`{{user}}`)
 * @property {string | null} user the user's name where they wrote as no character
 */

/** @typedef {Readonly<Record<string, { name?: unknown, avatar?: string }>>} PersonaNames characters the user played, by id */

const isId = (/** @type {unknown} */ value) => typeof value === 'string' && /^\d+$/.test(value);
const textOr = (/** @type {unknown} */ value) => (typeof value === 'string' && value !== '' ? value : null);

/**
 * @param {Record<string, any>} message stored message, swipe, or card greeting
 * @returns {TextScope}
 */
export function messageScopeOf(message) {
    if (!message?.is_user) return { speaker: String(message?.name ?? ''), persona: isId(message?.persona) ? message.persona : null, user: null };
    return isId(message.speaker) ? { speaker: null, persona: message.speaker, user: null } : { speaker: null, persona: null, user: textOr(message.name) };
}

/**
 * @param {Record<string, any>[]} messages
 * @returns {bigint[]} the characters the user played when they were written
 */
export const playedIn = messages => [...new Set(messages.flatMap(message => messageScopeOf(message).persona ?? []))].map(BigInt);

/**
 * @param {import('./chat-engine.js').People} people
 * @param {bigint[]} ids
 * @returns {Promise<PersonaNames>}
 */
export async function personaNames(people, ids) {
    const speakers = ids.length ? await people.speakers(ids, { shown: true }) : new Map();
    return Object.fromEntries([...speakers].map(([id, { name, avatar }]) => [String(id), { name, avatar }]));
}

/**
 * @param {import('./name-substitution.js').NameContext} context the chat's or card's
 * @param {TextScope} scope
 * @param {PersonaNames} personas
 * @param {string | undefined} [ownName2] `{{char}}` in user-written texts
 * @returns {import('./name-substitution.js').NameContext}
 */
export function scopedContext(context, { speaker, persona, user }, personas, ownName2 = context.name2) {
    const played = persona !== null && Object.hasOwn(personas, persona) ? textOr(personas[persona].name) : null;
    return { ...context, name1: played ?? user ?? context.name1, name2: speaker ?? ownName2 };
}

/**
 * Messages as sent in a prompt: person-written text gets its scope's names and loses `{{bias}}` markers;
 * model-written text is kept verbatim (`filledMessageText`).
 * @template {Record<string, any>} M
 * @param {M[]} messages
 * @param {import('./name-substitution.js').NameContext} context
 * @param {PersonaNames} personas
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
