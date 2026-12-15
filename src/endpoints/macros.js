import express from 'express';
import { requireSessionHeader } from '../request-session.js';

import { chatContext } from '../chat-request.js';
import { characterAbout, resolveSpeakers } from '../macro-scope.js';
import { knownPersona, scopedContext } from '../message-scope.js';
import { baseChatReplace, substituteNames } from '../name-substitution.js';
import { readSettingsFor, settingsContextOf } from '../settings-reads.js';
import { personaRecordsOf } from '../persona-records.js';
import { storeRoute } from '../user-stores.js';
import { carriedSettings } from './settings.js';
import { nameMacroOf, nameMacrosIn } from '../../public/scripts/name-macros.js';

export const router = express.Router();
router.use(requireSessionHeader);

const MAX_MACROS = 1000;
const MAX_MACRO_LENGTH = 100_000;

/**
 * What a character's card says about them, with who they are
 * @typedef {{ avatar: string, name: string, about: string }} CharacterAboutCard
 */

/**
 * What the people a name macro's pill shows say about themselves on their cards: the persona's description for
 * `{{user}}`; for `{{group}}` each member's card (the character's in a chat with one); for `{{char}}` what the card of
 * the character it names says (`characterAbout`), or the members' cards when it names a group
 * @typedef {{ user?: string, char?: string | CharacterAboutCard[], group?: CharacterAboutCard[] }} MentionAbout
 */

/**
 * The names a character's or group's texts are filled in with, and what their mentions say
 * @typedef {object} ScopeNames
 * @property {import('../name-substitution.js').NameContext} names
 * @property {Required<MentionAbout>} about
 */

/**
 * @param {any} request
 * @param {Record<string, any>} [body]
 * @param {{ withChat?: boolean }} [options] Without the chat, the settings are the character's or group's own.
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
 * The names for a character or group, with the settings of the chat when one is given, in the scope of a speaker
 * (`name2`, none for the person) and a persona (none for the one the chat is with now)
 * @param {import('../users.js').UserDirectoryList} directories
 * @param {{ avatar: string | null, groupId: string | null, chat?: import('../chat-request.js').ChatContext | null, at?: string | null, name2?: string | null, persona?: string | null }} owner
 * @returns {Promise<ScopeNames>}
 */
export async function scopeNamesOf(directories, { avatar, groupId, chat = null, at = null, name2: speaker = null, persona = null }) {
    const speakers = await resolveSpeakers(directories, { avatar, groupId }, { namesOnly: true });
    const settingsContext = await settingsContextOf(directories, { avatar, groupId, chat, nodeId: at });
    const { username, persona: userAvatar } = /** @type {Record<string, any>} */ (readSettingsFor(directories, settingsContext, ['username', 'persona']));
    const name1 = typeof username === 'string' && username !== '' ? username : 'User';
    const own = { name1, name2: speakers.name2, isGroup: groupId !== null, groupMembers: speakers.groupMembers };
    const personas = personaRecordsOf(directories);
    const names = scopedContext(own, { speaker: typeof speaker === 'string' ? speaker : null, persona }, personas);
    const personaAvatar = knownPersona(personas, persona) ?? userAvatar;
    /** @param {Record<string, any> | null | undefined} card */
    const aboutOf = card => baseChatReplace(characterAbout(card), { ...names, name2: card?.name || undefined }) ?? '';
    const member = speakers.memberCards.find(card => card.name === names.name2);
    const character = member ?? speakers.character;
    const members = (groupId !== null ? speakers.memberCards : speakers.character ? [{ ...speakers.character, avatar }] : [])
        .map(card => ({ avatar: String(card.avatar ?? ''), name: String(card.name ?? ''), about: aboutOf(card) }));
    const charNamesGroup = groupId !== null && avatar === null && typeof speaker !== 'string';
    return {
        names,
        about: {
            user: baseChatReplace(personas[personaAvatar]?.description?.trim(), { ...names, name2: character?.name || undefined }) ?? '',
            char: charNamesGroup ? members : aboutOf(character),
            group: members,
        },
    };
}

/**
 * @param {ScopeNames} scope
 * @param {string[]} macros
 * @returns {{ values: (string | null)[], about: MentionAbout }} each name macro's value, null for anything else; what
 *   the mentions among them say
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
 * The values of name macros for a character or group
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
 * @returns {Promise<string[]>} the texts with their names filled in
 */
export async function withNamesFilled(request, scope, texts) {
    if (!texts.some(text => nameMacrosIn(text).length)) return texts;
    const { names } = await previewNames(request, scope);
    return texts.map(text => substituteNames(text, names));
}

router.post('/values', carriedSettings('no macros were filled in'), storeRoute('filling in macros', async (request, response) => {
    const macros = request.body?.macros;
    if (!Array.isArray(macros) || macros.length > MAX_MACROS || !macros.every(m => typeof m === 'string' && m.length <= MAX_MACRO_LENGTH)) {
        return response.status(400).send({ error: `macros must be a list of at most ${MAX_MACROS} texts` });
    }
    return response.send(macroValues(await previewNames(request), macros));
}));
