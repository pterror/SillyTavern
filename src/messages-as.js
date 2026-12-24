import { avatarRefString } from './avatar-refs.js';
import { TYPE } from './library-codes.js';
import { peopleOf } from './present.js';
import { extractMessageBias } from './prompt-line-formatting.js';
import { tagNameKey } from '../public/scripts/hash-utils.js';

export const NARRATOR_NAME_KEY = 'narrator_name';
const NARRATOR_NAME_DEFAULT = 'System';
const COMMENT_NAME = 'Note';
const DEFAULT_AVATAR = 'img/ai4.png';
const NARRATOR_AVATAR = 'img/five.png';
const COMMENT_AVATAR = 'img/quill.png';

/**
 * True when `text` is only a `{{bias}}` macro; such messages are left out of prompts.
 * @param {string} text
 */
function onlyBias(text) {
    return extractMessageBias(text) !== '' && text.replace(/\{\{[\s\S]*?\}\}/gm, '').trim() === '';
}

/**
 * @param {boolean} compact
 * @param {Record<string, unknown>} [more]
 */
function extraOf(compact, more = {}) {
    return { ...more, gen_id: Date.now(), isSmallSys: compact, api: 'manual' };
}

/**
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {string} name character name or avatar
 * @returns {Promise<import('./chat-codec.js').Speaker | null>} the chat's own characters match first, then the library
 */
export async function characterNamed(chat, name) {
    const { people, lib } = chat.store;
    const present = await peopleOf(lib, chat);
    const own = [...(await people.speakers((present?.people ?? []).map(person => person.id))).values()];
    const key = tagNameKey(name);
    const ownMatch = own.find(s => s.avatar === name || tagNameKey(s.name) === key);
    if (ownMatch) return ownMatch;
    const [avatar] = (await lib.findCharacters({ name })).ids;
    return avatar === undefined ? null : (await people.byAvatar([avatar])).get(avatar) ?? null;
}

/**
 * @param {object} p
 * @param {string} p.text
 * @param {string} p.name
 * @param {import('./chat-codec.js').Speaker | null} p.character
 * @param {import('./chat-codec.js').Speaker | null} p.avatarCharacter character whose avatar the message shows
 * @param {string | null} p.chatAvatar the chat's character; null in a group chat
 * @param {boolean} p.compact
 */
export function characterMessage({ text, name, character, avatarCharacter, chatAvatar, compact }) {
    const mes = text.trim();
    /** @type {{ force_avatar?: string, original_avatar?: string }} */
    let avatar = {};
    if (avatarCharacter && avatarCharacter.avatar !== chatAvatar) {
        avatar = { force_avatar: avatarRefString(TYPE.character, avatarCharacter.avatar), original_avatar: avatarCharacter.avatar };
    } else if (!avatarCharacter) {
        avatar = { force_avatar: DEFAULT_AVATAR, original_avatar: DEFAULT_AVATAR };
    }
    return {
        name: character?.name || name,
        is_user: false,
        is_system: onlyBias(mes),
        send_date: new Date().toISOString(),
        mes,
        ...avatar,
        extra: extraOf(compact),
    };
}

/**
 * @param {object} p
 * @param {string} p.text
 * @param {string | null} p.name
 * @param {Record<string, unknown>} p.chatMetadata
 * @param {boolean} p.compact
 */
export function narratorMessage({ text, name, chatMetadata, compact }) {
    const stored = chatMetadata[NARRATOR_NAME_KEY];
    return {
        name: name ?? (typeof stored === 'string' && stored !== '' ? stored : NARRATOR_NAME_DEFAULT),
        is_user: false,
        is_system: onlyBias(text),
        send_date: new Date().toISOString(),
        mes: text.trim(),
        force_avatar: NARRATOR_AVATAR,
        extra: extraOf(compact, { type: 'narrator' }),
    };
}

/**
 * @param {object} p
 * @param {string} p.text
 * @param {boolean} p.compact
 */
export function commentMessage({ text, compact }) {
    return {
        name: COMMENT_NAME,
        is_user: false,
        is_system: true,
        send_date: new Date().toISOString(),
        mes: text.trim(),
        force_avatar: COMMENT_AVATAR,
        extra: extraOf(compact, { type: 'comment' }),
    };
}
