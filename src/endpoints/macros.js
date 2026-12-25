import express from 'express';
import { requireSessionHeader } from '../request-session.js';

import { chatContext } from '../chat-request.js';
import { presentIn } from '../present.js';
import { knownPersona, scopedContext } from '../message-scope.js';
import { baseChatReplace, substituteNames } from '../name-substitution.js';
import { readSettingsFor, settingsContextOf } from '../settings-reads.js';
import { personaRecordsOf } from '../persona-records.js';
import { storeRoute, userStore } from '../user-stores.js';
import { carriedSettings } from './settings.js';
import { nameMacroOf, nameMacrosIn } from '../../public/scripts/name-macros.js';

export const router = express.Router();
router.use(requireSessionHeader);

const MAX_MACROS = 1000;
const MAX_MACRO_LENGTH = 100_000;

/**
 * @typedef {{ avatar: string, name: string, about: string }} CharacterAboutCard
 */

/**
 * Descriptions shown in a name macro's pill. `user`: the persona description. `group`: each member's card (the
 * character's in a solo chat). `char`: `characterAbout` of the named character, or the members' cards when `{{char}}`
 * names a group.
 * @typedef {{ user?: string, char?: string | CharacterAboutCard[], group?: CharacterAboutCard[] }} MentionAbout
 */

/**
 * Name macro values for a character or group, and their pill descriptions.
 * @typedef {object} ScopeNames
 * @property {import('../name-substitution.js').NameContext} names
 * @property {Required<MentionAbout>} about
 */

/**
 * @param {any} request
 * @param {Record<string, any>} [body]
 * @param {{ withChat?: boolean }} [options] false: read the character's or group's settings, ignoring the chat's
 * @returns {Promise<ScopeNames>}
 */
export async function previewNames(request, body = request.body ?? {}, { withChat = true } = {}) {
    const avatar = typeof body.avatar_url === 'string' && body.avatar_url !== '' ? body.avatar_url : null;
    const groupId = typeof body.group_id === 'string' && body.group_id !== '' ? body.group_id : null;
    const chat = withChat && (avatar !== null || groupId !== null) ? await chatContext(request, { avatar, group: groupId }) : null;
    return scopeNamesOf(request.user.directories, {
        avatar, groupId, chat,
        at: typeof body.at === 'string' && body.at !== '' ? body.at : null,
        name2: typeof body.name2 === 'string' ? body.name2 : null,
        persona: typeof body.persona === 'string' && body.persona !== '' ? body.persona : null,
    });
}

/**
 * Text shown for a character mention: `creator_notes`, else `description`.
 * @param {Record<string, any> | null | undefined} card
 * @returns {string}
 */
function characterAbout(card) {
    const notes = String(card?.data?.creator_notes ?? card?.creatorcomment ?? '').trim();
    return notes || String(card?.data?.description ?? card?.description ?? '').trim();
}

/**
 * Names for a character or group, using `chat`'s settings when given. `name2`: the speaker (null: the user);
 * `persona`: null for the chat's current persona.
 * @param {import('../users.js').UserDirectoryList} directories
 * @param {{ avatar: string | null, groupId: string | null, chat?: import('../chat-request.js').ChatContext | null, at?: string | null, name2?: string | null, persona?: string | null }} owner
 * @returns {Promise<ScopeNames>}
 */
export async function scopeNamesOf(directories, { avatar, groupId, chat = null, at = null, name2: speaker = null, persona = null }) {
    const { lib } = await userStore(directories);
    const present = await presentIn(lib, { avatar, groupId }, { shown: true });
    const settingsContext = await settingsContextOf(directories, { avatar, groupId, chat, nodeId: at });
    const { username, persona: userAvatar } = /** @type {Record<string, any>} */ (readSettingsFor(directories, settingsContext, ['username', 'persona']));
    const name1 = typeof username === 'string' && username !== '' ? username : 'User';
    const own = { name1, name2: present.speaker?.name ?? present.title, severalPresent: present.several, presentNames: present.people.map(person => person.name).filter(Boolean) };
    const personas = personaRecordsOf(directories);
    const names = scopedContext(own, { speaker: typeof speaker === 'string' ? speaker : null, persona }, personas);
    const personaAvatar = knownPersona(personas, persona) ?? userAvatar;
    const shown = present.speaker && !present.people.some(person => person.id === present.speaker?.id) ? [...present.people, present.speaker] : present.people;
    const cards = shown.length ? await lib.cardsWith(shown.map(person => person.id), ['creator_notes', 'description'], { shown: true }) : [];
    const abouts = new Map(shown.map((person, i) => [person.id, baseChatReplace(characterAbout(cards[i]?.card), { ...names, name2: person.name || undefined }) ?? '']));
    const character = present.people.find(person => person.name === names.name2) ?? present.speaker;
    const members = present.people.map(({ id, avatar: theirs, name }) => ({ avatar: theirs, name, about: abouts.get(id) ?? '' }));
    const charIsTitle = present.speaker === null && typeof speaker !== 'string';
    return {
        names,
        about: {
            user: baseChatReplace(personas[personaAvatar]?.description?.trim(), { ...names, name2: character?.name || undefined }) ?? '',
            char: charIsTitle ? members : character ? abouts.get(character.id) ?? '' : '',
            group: members,
        },
    };
}

/**
 * @param {ScopeNames} scope
 * @param {string[]} macros
 * @returns {{ values: (string | null)[], about: MentionAbout }} value per name macro (null for other macros), and
 *   descriptions for the ones present
 */
function macroValues({ names, about }, macros) {
    const named = macros.map(nameMacroOf);
    return {
        values: macros.map((macro, i) => (named[i] ? substituteNames(macro, names) : null)),
        about: {
            ...(named.includes('user') ? { user: about.user } : {}),
            ...(named.includes('char') ? { char: about.char } : {}),
            ...(named.includes('group') ? { group: about.group } : {}),
        },
    };
}

/**
 * @param {import('../users.js').UserDirectoryList} directories
 * @param {Parameters<typeof scopeNamesOf>[1]} owner
 * @param {string[]} macros
 * @returns {Promise<{ values: (string | null)[], about: MentionAbout }>}
 */
export async function macroValuesIn(directories, owner, macros) {
    return macros.length ? macroValues(await scopeNamesOf(directories, owner), macros) : { values: [], about: {} };
}

/**
 * @param {any} request
 * @param {{ avatar_url?: string, group_id?: string, at?: string | null }} scope
 * @param {string[]} texts
 * @returns {Promise<string[]>} `texts` with name macros substituted
 */
export async function withNamesFilled(request, scope, texts) {
    if (!texts.some(text => nameMacrosIn(text).length)) return texts;
    const { names } = await previewNames(request, scope);
    return texts.map(text => substituteNames(text, names));
}

router.post('/values', carriedSettings('macros weren\'t filled in'), storeRoute('filling in macros', async (request, response) => {
    const macros = request.body?.macros;
    if (!Array.isArray(macros) || macros.length > MAX_MACROS || !macros.every(m => typeof m === 'string' && m.length <= MAX_MACRO_LENGTH)) {
        return response.status(400).send({ error: `macros must be a list of at most ${MAX_MACROS} texts` });
    }
    return response.send(macroValues(await previewNames(request), macros));
}));
