import { readCardContent } from './endpoints/characters.js';
import { getGroupsByIds } from './endpoints/groups.js';
import { FIELD, TYPE } from './library-codes.js';
import { isDamage } from './damaged.js';

/**
 * @typedef {object} GroupLike
 * @property {string} [name]
 * @property {string[]} [members]
 * @property {string[]} [disabled_members]
 */

/**
 * @typedef {object} Speakers
 * @property {string} name2
 * @property {Record<string, any> | null} character
 * @property {string[]} groupMembers
 * @property {string[]} groupDisabledMembers
 * @property {Record<string, any>[]} memberCards member cards in group order, muted members included
 */

/**
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {string} avatar
 * @returns {Promise<Record<string, any> | null>}
 */
async function readCard(directories, avatar) {
    try {
        const raw = await readCardContent(directories, avatar);
        return raw === undefined ? null : JSON.parse(raw);
    } catch (error) {
        if (isDamage(error)) throw error;
        return null;
    }
}

/** @param {Record<string, any> | null} card */
const nameOf = card => card?.name || card?.data?.name || '';

/**
 * Text shown for a character mention: `creator_notes`, else `description`.
 * @param {Record<string, any> | null | undefined} card
 * @returns {string}
 */
export function characterAbout(card) {
    const notes = String(card?.data?.creator_notes ?? card?.creatorcomment ?? '').trim();
    return notes || String(card?.data?.description ?? card?.description ?? '').trim();
}

/** @param {import('./users.js').UserDirectoryList} directories @param {string} avatar */
async function readName(directories, avatar) {
    const { userStore } = await import('./user-stores.js');
    const { lib } = await userStore(directories);
    const [id] = await lib.ids(TYPE.character, [avatar]);
    const [entity] = await lib.entities([id], { fields: [FIELD.name, FIELD.creator_notes, FIELD.description], lists: [] });
    if (!entity) return null;
    const text = (/** @type {number} */ field) => entity.values.find(value => value.field === field)?.text ?? '';
    return { avatar, name: text(FIELD.name), data: { creator_notes: text(FIELD.creator_notes), description: text(FIELD.description) } };
}

/**
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {{ avatar?: string | null, groupId?: string | null }} who
 * @param {{ namesOnly?: boolean, shown?: boolean }} [options] `shown`: for display only, so damaged characters are left
 *   out instead of throwing
 * @returns {Promise<Speakers>}
 */
export async function resolveSpeakers(directories, { avatar, groupId }, { namesOnly = false, shown = false } = {}) {
    /** @type {typeof readCard} */
    const read = (...of) => (namesOnly ? readName : readCard)(...of).catch(error => {
        if (shown && isDamage(error)) return null;
        throw error;
    });
    const character = avatar != null ? await read(directories, avatar) : null;
    let name2 = nameOf(character);
    /** @type {string[]} */
    const groupMembers = [];
    /** @type {string[]} */
    const groupDisabledMembers = [];
    /** @type {Record<string, any>[]} */
    const memberCards = [];
    const group = groupId != null ? /** @type {GroupLike | undefined} */ ((await getGroupsByIds(directories, [groupId]))[groupId]) : undefined;
    if (group) {
        if (avatar == null && group.name) name2 = group.name;
        const disabled = new Set(Array.isArray(group.disabled_members) ? group.disabled_members : []);
        for (const memberAvatar of Array.isArray(group.members) ? group.members : []) {
            const card = await read(directories, memberAvatar);
            const name = nameOf(card);
            if (!name || !card) continue;
            groupMembers.push(name);
            memberCards.push({ ...card, avatar: memberAvatar });
            if (disabled.has(memberAvatar)) groupDisabledMembers.push(name);
        }
    }
    return { name2, character, groupMembers, groupDisabledMembers, memberCards };
}
