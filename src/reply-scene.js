import { definitionsOf } from './character-card-fields.js';
import { loadChatHistory } from './chat-request.js';
import { timedEffectsAt } from './chat-timed-effects.js';
import { personaNames, playedIn as playedInMessages } from './message-scope.js';
import { notesHeld } from './notes.js';
import { playedAt } from './played.js';
import { REPLY_RULE_SETTINGS, presentAt, replyRulesOf } from './present.js';
import { readSettingsFor, resolveSettingsFor, settingsContextOf } from './settings-reads.js';
import { userStore } from './user-stores.js';
import { candidateTexts, resolveWorldInfoCandidates } from './world-info/candidate-resolution.js';
import { lorebooksAt } from './world-info/lorebooks-at.js';
import { noTimedEffects } from './world-info/timed-effects.js';
import { PERSONA_DESCRIPTION_DEPTH, PERSONA_DESCRIPTION_POSITION, PERSONA_DESCRIPTION_ROLE } from '../packages/features/personas/settings.js';
import { persona_description_positions as POSITION } from '../public/scripts/constants.js';
import { worldInfoGlobalsOf } from '../public/scripts/world-info-globals.js';

/**
 * Whom a reply is written for, `{{user}}`. The last three are upstream's numbers, which the prompt builders use.
 * @typedef {object} Played
 * @property {bigint | null} id null where the user plays no character
 * @property {string} name
 * @property {string} description
 * @property {number} position
 * @property {number} depth
 * @property {number} role
 */

const POSITIONS = Object.freeze({
    prompt: POSITION.IN_PROMPT, before_note: POSITION.TOP_AN, after_note: POSITION.BOTTOM_AN, chat: POSITION.AT_DEPTH, none: POSITION.NONE,
});
const ROLES = Object.freeze(['system', 'user', 'assistant']);
const DESCRIPTION_SETTINGS = [PERSONA_DESCRIPTION_POSITION, PERSONA_DESCRIPTION_DEPTH, PERSONA_DESCRIPTION_ROLE].map(({ name }) => name);

/**
 * Whom a reply is written for, with what their description's place in the prompt is.
 * @param {object} of
 * @param {import('./users.js').UserDirectoryList} of.directories
 * @param {import('./library-engine.js').LibraryEngine} of.lib
 * @param {Record<string, any>[]} of.above messages above the reply
 * @param {bigint | null} of.speaker who replies
 * @param {import('./held.js').Point | null} of.point
 * @param {{ actsFor: string, device: string | null } | null} of.tab
 * @param {string} of.name where they play no character
 * @returns {Promise<Played>}
 */
async function playedIn({ directories, lib, above, speaker, point, tab, name }) {
    const { id } = await playedAt(directories, { point, character: speaker, tab, ...(point === null ? {} : { above }) });
    const [card] = id === null ? [] : await lib.cardsWith([id], ['description']);
    const answers = resolveSettingsFor(directories, await settingsContextOf(directories, { character: id, point, tab }), DESCRIPTION_SETTINGS);
    const [position, depth, role] = DESCRIPTION_SETTINGS.map(name => /** @type {any} */ (answers[name]?.value));
    return {
        id, description: String(card?.card.data?.description ?? ''),
        name: String(card?.card.data?.name ?? '') || name,
        position: POSITIONS[/** @type {keyof typeof POSITIONS} */ (position)] ?? POSITION.IN_PROMPT,
        depth: Number(depth ?? 2), role: Math.max(0, ROLES.indexOf(role)),
    };
}

/**
 * @typedef {object} SceneOf
 * @property {bigint | null} [speaker] who replies
 * @property {import('./chat-request.js').ChatContext | null} [chatContext]
 * @property {{ actsFor: string, device: string | null } | null} [tab] whose settings apply; default the chat's
 * @property {string | null} [nodeId]
 * @property {boolean} [isSwipe] the reply takes the place of the last message
 * @property {boolean} [isImpersonate] the reply is the user's next message
 * @property {Record<string, any> | null} [userMessage] message sent with the request, not stored yet
 * @property {Record<string, any>} [chatMetadata] in place of what the point holds
 * @property {any[]} [worldInfoCandidates] in place of those of the lorebooks read there
 * @property {boolean} [skipWorldInfoAndNote]
 */

/**
 * What a prompt is built from, for any backend: who is present and replies, to whom, the chat above the reply, and the
 * definitions and lorebook entries they bring.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {SceneOf} of
 */
export async function replySceneOf(directories, {
    speaker = null, chatContext = null, tab = chatContext?.tab ?? null, nodeId, isSwipe = false, isImpersonate = false,
    userMessage = null, chatMetadata: givenMetadata, worldInfoCandidates: givenCandidates, skipWorldInfoAndNote = false,
}) {
    const { lib, people } = await userStore(directories);
    const loaded = await loadChatHistory(chatContext, { nodeId, replacesLast: isSwipe });
    const { point } = loaded;
    const present = await presentAt(lib, point, { speaker });

    const settingsContext = await settingsContextOf(directories, { character: speaker, point, tab });
    const settings = /** @type {Record<string, any>} */ (readSettingsFor(directories, settingsContext, ['username', 'power_user', 'world_info_settings']));
    const rules = replyRulesOf(resolveSettingsFor(directories, settingsContext, [...REPLY_RULE_SETTINGS]));

    const metadata = givenMetadata ?? loaded.metadata;
    const chat = userMessage === null ? loaded.chat : [...loaded.chat, userMessage];
    const above = isSwipe ? chat.slice(0, -1) : chat;
    const unplayed = [isImpersonate ? null : above.findLast(message => message.is_user)?.name, settings.username].find(name => typeof name === 'string' && name !== '') ?? 'User';
    const persona = await playedIn({ directories, lib, above, speaker, point, tab, name: unplayed });

    const name1 = persona.name;
    const name2 = present.speaker?.name ?? present.title;
    const presentNames = present.people.map(person => person.name).filter(Boolean);
    /** @type {import('./name-substitution.js').NameContext} */
    const macroContext = { name1, name2, severalPresent: present.several, presentNames };
    const definitions = await definitionsOf(lib, present, rules.definitions, {
        preferCharacterPrompt: Boolean(settings.power_user?.prefer_character_prompt),
        preferCharacterJailbreak: Boolean(settings.power_user?.prefer_character_jailbreak),
        personaDescription: persona.description,
        chatMetadata: metadata,
        macroContext,
    });

    const worldInfoSettings = settings.world_info_settings ?? {};
    const worldInfoGlobals = worldInfoGlobalsOf(worldInfoSettings);
    const worldInfoCandidates = skipWorldInfoAndNote ? [] : givenCandidates ?? await resolveWorldInfoCandidates(
        lib,
        await lorebooksAt(lib, point, { selected: worldInfoSettings.world_info?.globalSelect ?? [], played: persona.id, speaker }),
        worldInfoGlobals.world_info_character_strategy,
    );

    return {
        settingsContext, present, persona, personas: await personaNames(people, playedInMessages(chat)),
        speaker: speaker === null ? null : String(speaker),
        name1, name2, presentNames, severalPresent: present.several, macroContext,
        // In text the user wrote, `{{char}}` is everyone present.
        ownName2: present.several ? present.title : name2,
        hasCharacterOrGroup: present.speaker !== null || present.people.length > 0,
        chat, sentMessage: userMessage, chatMetadata: metadata,
        notes: point === null ? [] : await notesHeld(lib.store, point),
        timedEffects: point === null ? noTimedEffects() : await timedEffectsAt(lib.store, point),
        textsOf: candidateTexts(lib.store),
        resolvedNodeId: loaded.resolvedNodeId,
        fields: definitions.fields, depthPromptsOfPresent: definitions.depthPrompts,
        worldInfoGlobals, worldInfoCandidates,
        /** @param {string} trigger */
        entryFilterContext: trigger => (present.speaker === null
            ? { trigger }
            : { trigger, characterFilename: present.speaker.avatar.replace(/\.[^/.]+$/, ''), characterTags: definitions.speaker.tagKeys }),
    };
}
