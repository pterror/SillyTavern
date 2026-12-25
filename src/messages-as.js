/**
 * Messages a person writes: as whom they play, as a character, or as nobody.
 */
import { TYPE } from './library-codes.js';
import { extractMessageBias } from './prompt-line-formatting.js';
import { readSettingsFor, idIn, settingsContextOf } from './settings-reads.js';
import { sanitizeUserMessageExtra } from './user-message-extra.js';

/** Held at a point: the name narration has there. */
export const NARRATOR_NAME_KEY = 'narrator_name';
const NARRATOR_NAME_DEFAULT = 'System';
const COMMENT_NAME = 'Note';

/** The character asked to speak isn't in the library. */
export class NoSuchSpeaker extends Error {}

/**
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {string[]} ids
 * @returns {Promise<boolean>} whether all are characters outside the recycle bin
 */
export async function areCharacters(lib, ids) {
    const found = ids.length ? await lib.entities(ids.map(BigInt), { fields: [], lists: [] }) : [];
    return found.every((/** @type {any} */ entity) => entity?.type === TYPE.character && !entity.binned);
}

/**
 * True when `text` is only a `{{bias}}` macro; such messages are left out of prompts.
 * @param {string} text
 */
function onlyBias(text) {
    return extractMessageBias(text) !== '' && text.replace(/\{\{[\s\S]*?\}\}/gm, '').trim() === '';
}

/**
 * @param {import('./user-stores.js').UserStore} store
 * @param {bigint} id
 * @returns {Promise<string>} the character's name
 * @throws {NoSuchSpeaker}
 */
async function nameOf({ lib, people }, id) {
    if (await lib.character(id, { fields: [], lists: [] }) === null) throw new NoSuchSpeaker(`Character not found: ${id}`);
    return (await people.speakers([id])).get(id)?.name ?? '';
}

/**
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {object} p
 * @param {string} p.text
 * @param {unknown} [p.extra] files and media; anything else in it is left out
 * @param {string} [p.speaker] a character's id or `'nobody'`; default: whom the tab plays
 * @returns {Promise<Record<string, any>>}
 * @throws {NoSuchSpeaker}
 */
export async function userMessage(chat, { text, extra, speaker }) {
    const { persona } = speaker === undefined ? await chat.writer() : { persona: speaker };
    const id = idIn(persona);
    const character = id !== null && (speaker !== undefined || await chat.store.lib.character(id, { fields: [], lists: [] }) !== null) ? id : null;
    const bias = extractMessageBias(text);
    return {
        name: character === null ? await username(chat) : await nameOf(chat.store, character),
        speaker: character === null ? 'nobody' : String(character),
        is_user: true,
        is_system: onlyBias(text),
        send_date: new Date().toISOString(),
        mes: text,
        extra: { ...sanitizeUserMessageExtra(extra), ...(bias ? { bias } : {}) },
    };
}

/** @param {import('./chat-request.js').ChatContext} chat */
async function username({ directories, tab, tree }) {
    const { username: name } = /** @type {Record<string, any>} */ (readSettingsFor(directories, await settingsContextOf(directories, { point: { tree, at: null }, tab }), ['username']));
    return typeof name === 'string' && name !== '' ? name : 'User';
}

/**
 * @param {import('./user-stores.js').UserStore} store
 * @param {{ text: string, speaker: bigint, compact?: boolean }} p
 * @returns {Promise<Record<string, any>>}
 * @throws {NoSuchSpeaker}
 */
export async function characterMessage(store, { text, speaker, compact = false }) {
    const mes = text.trim();
    return {
        name: await nameOf(store, speaker),
        speaker: String(speaker),
        is_user: false,
        is_system: onlyBias(mes),
        send_date: new Date().toISOString(),
        mes,
        extra: { isSmallSys: compact, api: 'manual' },
    };
}

/**
 * @param {object} p
 * @param {string} p.text
 * @param {string | null} [p.name]
 * @param {Record<string, unknown>} p.held what the point holds
 * @param {boolean} [p.compact]
 */
export function narratorMessage({ text, name = null, held, compact = false }) {
    const stated = held[NARRATOR_NAME_KEY];
    return {
        name: name ?? (typeof stated === 'string' && stated !== '' ? stated : NARRATOR_NAME_DEFAULT),
        speaker: 'nobody',
        is_user: false,
        is_system: onlyBias(text),
        send_date: new Date().toISOString(),
        mes: text.trim(),
        extra: { type: 'narrator', isSmallSys: compact, api: 'manual' },
    };
}

/**
 * A message prompts leave out.
 * @param {{ text: string, compact?: boolean }} p
 */
export function commentMessage({ text, compact = false }) {
    return {
        name: COMMENT_NAME,
        speaker: 'nobody',
        is_user: false,
        is_system: true,
        send_date: new Date().toISOString(),
        mes: text.trim(),
        extra: { type: 'comment', isSmallSys: compact, api: 'manual' },
    };
}
