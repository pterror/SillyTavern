import express from 'express';
import { requireSessionHeader } from '../request-session.js';

import { chatContext, loadChatHistory } from '../chat-request.js';
import { getCharacterCardFields } from '../character-card-fields.js';
import { getChatCompletionModel } from '../chat-completion-model.js';
import { apiTokenLimits, generationMacroContext, readPageMacroContext } from '../macro-context.js';
import { resolveSpeakers } from '../macro-scope.js';
import { knownPersona, scopedContext } from '../message-scope.js';
import { baseChatReplace, substituteParams } from '../macro-substitution.js';
import { readSettingsFor, settingsContextOf } from '../settings-reads.js';
import { resolveTextGenBackend } from '../textgen-backend-resolve.js';
import { storeRoute } from '../user-stores.js';
import { carriedSettings } from './settings.js';
import { isSafeMacro, macrosIn, withMacroValues } from '../../public/scripts/safe-macros.js';

export const router = express.Router();
router.use(requireSessionHeader);

const MAX_MACROS = 1000;
const MAX_MACRO_LENGTH = 100_000;

// These macros need names, mention notes, persona text, or the base environment. Nested/unknown macros
// keep the complete context; a greeting containing {{char}} must not load every other greeting.
const BASE_MACROS = new Set(['char', 'user', 'group', 'groupnotmuted', 'notchar', 'charifnotgroup',
    'newline', 'space', 'noop', 'trim', 'date', 'time', 'weekday', 'isodate', 'isotime', 'datetimeformat',
    'timediff', 'model', 'maxcontext', 'maxcontexttokens', 'maxprompt', 'maxprompttokens', 'maxresponse', 'maxresponsetokens', 'ismobile',
    'charcreatornotes', 'creatornotes', 'persona']);

/** @param {string[]} macros */
function needsOnlyBase(macros) {
    return macros.every(source => {
        const name = /^\{\{\s*([\w_-]+)(?:[^{}]*)\}\}$/.exec(source)?.[1]?.toLowerCase();
        return name !== undefined && (BASE_MACROS.has(name) || /^time_utc[-+]\d+$/.test(name));
    });
}

/**
 * @param {import('../users.js').UserDirectoryList} directories
 * @param {import('../settings-reads.js').SettingsContext} settingsContext
 * @param {string} mainApi
 * @param {Record<string, any>} oaiSettings
 */
function modelOf(directories, settingsContext, mainApi, oaiSettings) {
    if (mainApi === 'openai') return getChatCompletionModel(oaiSettings) ?? undefined;
    if (mainApi !== 'textgenerationwebui') return undefined;
    try {
        return resolveTextGenBackend(directories, settingsContext).model;
    } catch {
        return undefined;
    }
}

/**
 * @param {any} request
 * @param {Record<string, any>} [body]
 * @param {{ withChat?: boolean, namesOnly?: boolean }} [options] Without the chat, the context has the character and no messages.
 * @returns {Promise<import('../macro-substitution.js').SubstituteParamsContext>}
 */
export async function previewContext(request, body = request.body ?? {}, { withChat = true, namesOnly = false } = {}) {
    const avatar = typeof body.avatar_url === 'string' && body.avatar_url !== '' ? body.avatar_url : null;
    const groupId = typeof body.group_id === 'string' && body.group_id !== '' ? body.group_id : null;
    const chat = withChat && (avatar !== null || groupId !== null) ? await chatContext(request, { avatar, group: groupId }) : null;
    return macroContextOf(request.user.directories, {
        avatar, groupId, chat,
        at: typeof body.at === 'string' && body.at !== '' ? body.at : null,
        name2: typeof body.name2 === 'string' ? body.name2 : null,
        persona: typeof body.persona === 'string' && body.persona !== '' ? body.persona : null,
        pageContext: body.page_macro_context,
    }, { namesOnly });
}

/**
 * What macros are filled in from, for a character or group, read from the chat when one is given, in the scope of a
 * speaker (`name2`, none for the person) and a persona (none for the one the chat is with now)
 * @param {import('../users.js').UserDirectoryList} directories
 * @param {{ avatar: string | null, groupId: string | null, chat?: import('../chat-request.js').ChatContext | null, at?: string | null, name2?: string | null, persona?: string | null, pageContext?: unknown }} owner
 * @param {{ namesOnly?: boolean }} [options]
 * @returns {Promise<import('../macro-substitution.js').SubstituteParamsContext>}
 */
export async function macroContextOf(directories, { avatar, groupId, chat = null, at = null, name2: speaker = null, persona = null, pageContext: sentPageContext }, { namesOnly = false } = {}) {
    const speakers = await resolveSpeakers(directories, { avatar, groupId }, { namesOnly });
    const settingsContext = await settingsContextOf(directories, { avatar, groupId, chat, nodeId: at });
    const {
        power_user: powerUser = {}, extension_settings: extensionSettings = {}, oai_settings: oaiSettings = {},
        username, user_avatar: userAvatar, main_api: mainApi = 'textgenerationwebui', ...limits
    } = /** @type {Record<string, any>} */ (readSettingsFor(directories, settingsContext, [
        'power_user', 'extension_settings', 'oai_settings', 'username', 'user_avatar', 'main_api', 'max_context', 'amount_gen',
    ]));
    const { chat: messages, metadata } = await loadChatHistory(chat, { nodeId: at });
    const chatMetadata = structuredClone(metadata);
    const pageContext = readPageMacroContext(sentPageContext);
    const generationContext = generationMacroContext({
        powerUser, extensionSettings: structuredClone(extensionSettings), mainApi, pageContext,
        lastGenerationType: pageContext.lastGenerationType ?? '',
        ...apiTokenLimits({ ...limits, oai_settings: oaiSettings }, mainApi),
    });
    const name1 = typeof username === 'string' && username !== '' ? username : 'User';
    const isGroup = groupId !== null;
    const scope = { speaker: typeof speaker === 'string' ? speaker : null, persona };
    const own = scopedContext({ ...generationContext, name1, name2: speakers.name2 }, scope, powerUser);
    const personaAvatar = knownPersona(powerUser, persona) ?? userAvatar;
    const base = { ...own, isGroup, groupMembers: speakers.groupMembers, groupDisabledMembers: speakers.groupDisabledMembers, chat: messages, chatMetadata };
    if (namesOnly) {
        const names = { ...base, name2: speakers.character?.name || undefined };
        return { ...base, model: modelOf(directories, settingsContext, mainApi, oaiSettings), characterCard: {
            creatorNotes: baseChatReplace(speakers.character?.data?.creator_notes?.trim(), names),
            persona: baseChatReplace(powerUser.persona_data?.[personaAvatar]?.description?.trim(), names),
        } };
    }
    const characterCard = await getCharacterCardFields(directories, {
        avatar: avatar ?? undefined,
        groupId: groupId ?? undefined,
        preferCharacterPrompt: Boolean(powerUser.prefer_character_prompt),
        preferCharacterJailbreak: Boolean(powerUser.prefer_character_jailbreak),
        personaDescription: powerUser.persona_data?.[personaAvatar]?.description,
        chatMetadata,
        macroContext: base,
    });
    return { ...base, characterCard, model: modelOf(directories, settingsContext, mainApi, oaiSettings) };
}

/**
 * @param {import('../macro-substitution.js').SubstituteParamsContext} context
 * @param {string[]} macros
 * @param {boolean} all
 * @returns {(string | null)[]}
 */
function macroValues(context, macros, all) {
    return macros.map((macro) => {
        if (!all && (!/^\{\{[\s\S]*\}\}$/.test(macro) || !isSafeMacro(macro))) return null;
        try {
            return substituteParams(macro, context);
        } catch (error) {
            console.warn('A macro could not be filled in:', error);
            return null;
        }
    });
}

/**
 * The values of macros for a character or group, the safe ones only
 * @param {import('../users.js').UserDirectoryList} directories
 * @param {Parameters<typeof macroContextOf>[1]} owner
 * @param {string[]} macros
 * @returns {Promise<(string | null)[]>}
 */
export async function macroValuesIn(directories, owner, macros) {
    return macros.length ? macroValues(await macroContextOf(directories, owner, { namesOnly: needsOnlyBase(macros) }), macros, false) : [];
}

/**
 * @param {any} request
 * @param {{ avatar_url?: string, group_id?: string, at?: string | null, page_macro_context?: unknown }} scope
 * @param {string[]} texts
 * @returns {Promise<string[]>}
 */
export async function withSafeMacrosFilled(request, scope, texts) {
    const macros = [...new Set(texts.flatMap(text => macrosIn(text)))];
    if (macros.length === 0) return texts.map(text => withMacroValues(text, () => null));
    const values = new Map(macroValues(await previewContext(request, scope, { namesOnly: needsOnlyBase(macros) }), macros, false).map((value, i) => [macros[i], value]));
    return texts.map(text => withMacroValues(text, source => values.get(source)));
}

router.post('/values', carriedSettings('no macros were filled in'), storeRoute('filling in macros', async (request, response) => {
    const macros = request.body?.macros;
    if (!Array.isArray(macros) || macros.length > MAX_MACROS || !macros.every(m => typeof m === 'string' && m.length <= MAX_MACRO_LENGTH)) {
        return response.status(400).send({ error: `macros must be a list of at most ${MAX_MACROS} texts` });
    }
    return response.send({ values: macroValues(await previewContext(request), macros, request.body.all === true) });
}));
