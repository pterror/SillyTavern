import { definitionsOf } from './character-card-fields.js';
import { loadChatHistory } from './chat-request.js';
import { knownPersona } from './message-scope.js';
import { personaRecordsOf } from './persona-records.js';
import { presentIn } from './present.js';
import { readSettingsFor, settingsContextOf } from './settings-reads.js';
import { userStore } from './user-stores.js';
import { resolveWorldInfoCandidates } from './world-info/candidate-resolution.js';
import { worldInfoGlobalsOf } from '../public/scripts/world-info-globals.js';

const WORLD_INFO_METADATA_KEY = 'world_info';

/**
 * Whom a reply is written for. `name` is `{{user}}`; `record` has the persona's description and lorebook.
 * @typedef {{ name: string, record: import('./persona-records.js').PersonaRecord }} ReplyPersona
 */

/**
 * The persona recorded on the last user message above the reply. Without one there, or once it is deleted, it is the
 * tab's selected persona.
 * @param {object} of
 * @param {Record<string, any>[]} of.above messages above the reply
 * @param {ReplyPersona & { avatar: string | null }} of.selected
 * @param {Readonly<Record<string, import('./persona-records.js').PersonaRecord>>} of.personas
 * @returns {ReplyPersona}
 */
export function personaAnswered({ above, selected, personas }) {
    const recorded = [...above].reverse().find(message => message.is_user)?.persona;
    const avatar = typeof recorded === 'string' ? knownPersona(personas, recorded) : null;
    if (avatar === null || avatar === selected.avatar) return { name: selected.name, record: selected.record };
    return { name: String(personas[avatar].name), record: personas[avatar] };
}

/**
 * @typedef {object} SceneOf
 * @property {string | null} [avatar] who replies
 * @property {string | null} [groupId]
 * @property {import('./chat-request.js').ChatContext | null} [chatContext]
 * @property {string | null} [nodeId]
 * @property {boolean} [isSwipe] the reply takes the place of the last message
 * @property {boolean} [isImpersonate] the reply is the user's next message, so it is the selected persona's
 * @property {string} [userMessageText] message sent with the request, not stored yet
 * @property {object} [userMessageExtra]
 * @property {string | null} [userMessagePersona] persona that message will be stored with
 * @property {Record<string, any>} [chatMetadata] in place of the chat's own
 * @property {any[]} [worldInfoCandidates] in place of those of the people present
 * @property {boolean} [skipWorldInfoAndNote]
 */

/**
 * What a prompt is built from, for any backend: who is present and replies, for which persona, the chat above the reply,
 * and the definitions and lorebook entries they bring.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {SceneOf} of
 */
export async function replySceneOf(directories, {
    avatar = null, groupId = null, chatContext = null, nodeId, isSwipe = false, isImpersonate = false,
    userMessageText, userMessageExtra, userMessagePersona = null, chatMetadata: givenMetadata, worldInfoCandidates: givenCandidates, skipWorldInfoAndNote = false,
}) {
    if (!avatar && !groupId) throw new Error('character_avatar or group_id is required');
    const { lib } = await userStore(directories);
    const present = await presentIn(lib, { avatar: avatar || null, groupId: groupId || null });

    const settingsContext = await settingsContextOf(directories, { avatar, groupId, chat: chatContext, nodeId });
    const settings = /** @type {Record<string, any>} */ (readSettingsFor(directories, settingsContext, ['username', 'persona', 'power_user', 'world_info_settings']));
    const personas = personaRecordsOf(directories);
    const selectedAvatar = typeof settings.persona === 'string' ? settings.persona : null;
    const selected = {
        avatar: selectedAvatar,
        name: settings.username != null && settings.username !== '' ? String(settings.username) : 'User',
        record: (selectedAvatar !== null && Object.hasOwn(personas, selectedAvatar) ? personas[selectedAvatar] : null) ?? {},
    };

    const loaded = await loadChatHistory(chatContext, { nodeId, replacesLast: isSwipe });
    const metadata = givenMetadata ?? loaded.metadata;
    /** @type {Record<string, any> | null} */
    const sentMessage = typeof userMessageText === 'string'
        ? {
            is_user: true, name: selected.name, mes: userMessageText, extra: userMessageExtra && typeof userMessageExtra === 'object' ? userMessageExtra : {},
            send_date: Date.now(), persona: userMessagePersona ?? selected.avatar ?? undefined,
        }
        : null;
    const chat = sentMessage === null ? loaded.chat : [...loaded.chat, sentMessage];
    const persona = isImpersonate ? selected : personaAnswered({ above: isSwipe ? chat.slice(0, -1) : chat, selected, personas });

    const name1 = persona.name;
    const name2 = present.speaker?.name ?? present.title;
    const presentNames = present.people.map(person => person.name).filter(Boolean);
    /** @type {import('./name-substitution.js').NameContext} */
    const macroContext = { name1, name2, severalPresent: present.several, presentNames };
    const definitions = await definitionsOf(lib, present, {
        preferCharacterPrompt: Boolean(settings.power_user?.prefer_character_prompt),
        preferCharacterJailbreak: Boolean(settings.power_user?.prefer_character_jailbreak),
        personaDescription: persona.record.description,
        chatMetadata: metadata,
        macroContext,
    });

    const worldInfoSettings = settings.world_info_settings ?? {};
    const worldInfoGlobals = worldInfoGlobalsOf(worldInfoSettings);
    const worldInfoCandidates = skipWorldInfoAndNote ? [] : givenCandidates ?? await resolveWorldInfoCandidates({
        directories,
        selectedWorldInfo: worldInfoSettings.world_info?.globalSelect ?? [],
        character: definitions.speaker.character,
        characterExtraBooks: definitions.speaker.extraBooks,
        chatWorldName: metadata[WORLD_INFO_METADATA_KEY] ?? null,
        personaWorldLorebook: persona.record.lorebook ?? null,
        worldInfoCharacterStrategy: worldInfoGlobals.world_info_character_strategy,
    });

    return {
        settingsContext, present, personas, persona: persona.record,
        name1, name2, presentNames, severalPresent: present.several, macroContext,
        // In text the user wrote, `{{char}}` is the chat's own title.
        ownName2: present.several ? present.title : name2,
        hasCharacterOrGroup: present.speaker !== null || present.people.length > 0,
        chat, sentMessage, chatMetadata: metadata,
        resolvedNodeId: loaded.resolvedNodeId, chatResolutionAmbiguous: Boolean(loaded.ambiguous),
        fields: definitions.fields, depthPromptsOfPresent: definitions.depthPrompts,
        worldInfoGlobals, worldInfoCandidates,
        /** @param {string} trigger */
        entryFilterContext: trigger => (present.speaker === null
            ? { trigger }
            : { trigger, characterFilename: present.speaker.avatar.replace(/\.[^/.]+$/, ''), characterTags: definitions.speaker.tagKeys }),
    };
}
