import { readSettingsFor, settingsContextOf } from './settings-reads.js';
import { personaRecordsOf } from './persona-records.js';
import { presetNamesOf } from './prompt-itemization.js';
import { resolveTextGenBackend } from './textgen-backend-resolve.js';
import { connectionFor, koboldApiOf } from './connection.js';
import { loadChatHistory } from './chat-request.js';
import { readExtraBooks } from './endpoints/characters.js';
import { resolveSpeakers } from './macro-scope.js';
import { resolveWorldInfoCandidates } from './world-info/candidate-resolution.js';
import { worldInfoGlobalsOf } from '../public/scripts/world-info-globals.js';
import { persona_description_defaults, persona_description_positions } from '../public/scripts/constants.js';
import { extension_prompt_roles } from './prompt/injections.js';

/** The injection role of each story string role. */
const STORY_STRING_ROLES = Object.freeze({ system: extension_prompt_roles.SYSTEM, user: extension_prompt_roles.USER, assistant: extension_prompt_roles.ASSISTANT });

/**
 * @typedef {object} ReasoningSettings
 * @property {boolean} [add_to_prompts]
 * @property {number} [max_additions]
 * @property {string} [prefix]
 * @property {string} [separator]
 * @property {string} [suffix]
 */

/**
 * @typedef {object} SyspromptSettings
 * @property {boolean} [enabled]
 * @property {string} [content]
 * @property {string} [post_history]
 */

/**
 * @typedef {object} PowerUserContextSettings
 * @property {import('../public/scripts/story-prompts.js').StoryPrompt[]} [prompts]
 * @property {import('../public/scripts/story-prompts.js').StoryPromptOrderEntry[]} [prompt_order]
 * @property {'in_prompt' | 'in_chat'} [story_string_position]
 * @property {number} [story_string_depth]
 * @property {'system' | 'user' | 'assistant'} [story_string_role]
 * @property {boolean} [names_as_stop_strings]
 */

/**
 * @typedef {object} PowerUserSettingsBundle
 * @property {string} [user_prompt_bias]
 * @property {number} [token_padding]
 * @property {boolean} [request_token_probabilities]
 * @property {string} [custom_stopping_strings]
 * @property {boolean} [custom_stopping_strings_macro]
 * @property {boolean} [strip_examples]
 * @property {boolean} [pin_examples]
 * @property {PowerUserContextSettings} [context]
 * @property {import('./instruct-template-format.js').InstructSettings} [instruct]
 * @property {ReasoningSettings} [reasoning]
 * @property {SyspromptSettings} [sysprompt]
 */

/**
 * @typedef {object} WorldInfoSettingsBundle
 * @property {boolean} [world_info_include_names]
 * @property {number} [world_info_budget]
 * @property {number} [world_info_budget_cap]
 * @property {number} [world_info_depth]
 * @property {boolean} [world_info_recursive]
 * @property {number} [world_info_max_recursion_steps]
 * @property {number} [world_info_min_activations]
 * @property {number} [world_info_min_activations_depth_max]
 * @property {boolean} [world_info_use_group_scoring]
 * @property {WorldInfoSelectionBundle} [world_info]
 * @property {string} [world_info_character_strategy]
 */

/**
 * @typedef {object} WorldInfoSelectionBundle
 * @property {string[]} [globalSelect]
 */

/**
 * @typedef {object} TextGenSettingsBundle
 * @property {string} [banned_tokens]
 * @property {string} [global_banned_tokens]
 * @property {boolean} [send_banned_tokens]
 * @property {import('./token-bans-and-bias.js').LogitBiasEntry[]} [logit_bias]
 */

/**
 * @typedef {object} KoboldSettingsBundle
 * @property {string} [api_server]
 */

/**
 * @typedef {object} CfgSettingsBundle
 * @property {import('./cfg-prompt-resolve.js').CfgSettings} [global]
 * @property {(import('./cfg-prompt-resolve.js').CfgSettings & { name?: string })[]} [chara]
 */

/**
 * @typedef {object} ExtensionSettingsBundle
 * @property {import('./authors-note.js').AuthorsNoteSettings} [note]
 * @property {CfgSettingsBundle} [cfg]
 */

/**
 * @typedef {object} TextCompletionSettingsBundle
 * @property {PowerUserSettingsBundle} [power_user]
 * @property {WorldInfoSettingsBundle} [world_info_settings]
 * @property {TextGenSettingsBundle} [textgenerationwebui_settings]
 * @property {KoboldSettingsBundle} [kai_settings]
 * @property {object} [nai_settings]
 * @property {ExtensionSettingsBundle} [extension_settings]
 * @property {string} [username]
 * @property {string} [persona]
 * @property {number} [amount_gen]
 * @property {number} [max_context]
 */

/**
 * @param {string} mainApi
 * @param {number} maxContext
 * @param {number} maxResponse
 * @param {string} [novelModel]
 * @returns {number}
 */
export function promptTokenBudget(mainApi, maxContext, maxResponse, novelModel = '') {
    let context = Number(maxContext);
    if (mainApi === 'novel') {
        if (/clio|kayra|erato/.test(novelModel)) context = Math.min(context, 8192);
        if (novelModel.includes('erato')) context -= 10;
    }
    return context - maxResponse;
}

/**
 * What a text completion connection is sent with any prompt, read from the stored settings alone: no chat is needed.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./settings-reads.js').SettingsContext} settingsContext
 * @param {string} mainApi
 * @param {number} [amountGenOverride] The reply's length when the turn asks for one.
 */
export function readTextCompletionConnection(directories, settingsContext, mainApi, amountGenOverride) {
    const {
        power_user: powerUser = {},
        textgenerationwebui_settings: textgenSettings = {},
        kai_settings: koboldSettings = {},
        nai_settings: novelSettings = {},
        amount_gen: settingsAmountGen,
        max_context: settingsMaxContext,
    } = /** @type {TextCompletionSettingsBundle} */ (readSettingsFor(directories, settingsContext, [
        'power_user', 'textgenerationwebui_settings', 'kai_settings', 'nai_settings', 'amount_gen', 'max_context',
    ]));
    const connection = connectionFor(directories, settingsContext);
    const backend = mainApi === 'textgenerationwebui' ? resolveTextGenBackend(directories, settingsContext) : null;
    const context = powerUser.context;
    const instruct = /** @type {import('./instruct-template-format.js').InstructSettings & { user_alignment_message?: string }} */ (powerUser.instruct);
    const amountGen = amountGenOverride ?? settingsAmountGen;
    const maxContext = settingsMaxContext;
    const object = mainApi === 'kobold' ? 'kai_settings' : mainApi === 'novel' ? 'nai_settings' : 'textgenerationwebui_settings';
    return {
        mainApi,
        settings: mainApi === 'kobold' ? koboldSettings : mainApi === 'novel' ? novelSettings : textgenSettings,
        presetNames: presetNamesOf(directories, settingsContext, [object, 'power_user', 'amount_gen', 'max_context']),
        model: backend ? backend.model : mainApi === 'novel' ? connection.model : undefined,
        textType: backend?.type,
        connection,
        amountGen,
        maxContext,
        thisMaxContext: promptTokenBudget(mainApi, maxContext, amountGen, connection.model),
        requestTokenProbabilities: Boolean(powerUser.request_token_probabilities),
        instructPreset: instruct,
        contextSettings: context,
        namesAsStopStrings: Boolean(context.names_as_stop_strings),
        singleLine: context.single_line === true,
        customStoppingStringsRaw: powerUser.custom_stopping_strings,
        customStoppingStringsMacro: Boolean(powerUser.custom_stopping_strings_macro),
        bannedTokensRaw: textgenSettings.banned_tokens,
        globalBannedTokensRaw: textgenSettings.global_banned_tokens,
        sendBannedTokens: Boolean(textgenSettings.send_banned_tokens),
        logitBiasEntries: textgenSettings.logit_bias,
        apiServer: mainApi === 'kobold' ? koboldApiOf(connection) : undefined,
    };
}

/**
 * @param {import('./chat-request.js').ChatContext | undefined} chat
 * @param {{ nodeId?: string | null }} at
 */
async function resolveChatHistory(chat, { nodeId }) {
    return loadChatHistory(chat, { nodeId });
}

/**
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {object} params
 * @param {string} [params.avatar]
 * @param {string} [params.groupId]
 * @param {string} [params.mainApi]
 * @param {import('./chat-request.js').ChatContext} [params.chatContext]
 * @param {string|null} [params.nodeId]
 * @param {string} [params.type]
 * @param {boolean} [params.isImpersonate]
 * @param {boolean} [params.isContinue]
 * @param {boolean} [params.isSwipe]
 * @param {string} [params.textareaText]
 * @param {ChatMetadata} [params.chatMetadata]
 * @param {string} [params.userMessageText]
 * @param {object} [params.userMessageExtra]
 * @param {import('./world-info/activation.js').WIEntry[]} [params.worldInfoCandidates]
 * @param {(text: string) => Promise<number>} [params.countTokens]
 * @param {(text: string) => number[]} [params.encodeTokens]
 * @param {(text: string) => Promise<number>} [params.countPromptTokens]
 * @param {number} [params.amountGen]
 * @param {object} [params.macroExtras]
 * @param {boolean} [params.skipWorldInfoAndNote] No lorebook entries and no author's note go in.
 * @param {boolean} [params.forceName2] The reply's line starts with the character's name, whatever the template says.
 * @returns {Promise<import('./prompt/text-prompt.js').TextCompletionPromptInput>}
 */
export async function resolveTextCompletionGenerationInput(directories, {
    avatar, groupId, mainApi = 'textgenerationwebui', chatContext, nodeId,
    type, isImpersonate = false, isContinue = false, isSwipe = false,
    textareaText = '', chatMetadata: chatMetadataOverride, userMessageText, userMessageExtra,
    worldInfoCandidates: worldInfoCandidatesOverride, countTokens, encodeTokens, countPromptTokens, amountGen, macroExtras = {},
    skipWorldInfoAndNote = false, forceName2 = false,
} = {}) {
    if (typeof countTokens !== 'function') {
        throw new Error('resolveTextCompletionGenerationInput: countTokens is required (real tokenizer resolution is caller-owned - see module doc comment)');
    }
    if (typeof encodeTokens !== 'function') {
        throw new Error('resolveTextCompletionGenerationInput: encodeTokens is required (real tokenizer resolution is caller-owned - see module doc comment)');
    }
    if (!['textgenerationwebui', 'kobold', 'novel'].includes(mainApi)) {
        throw new Error(`resolveTextCompletionGenerationInput: unsupported mainApi '${mainApi}' (koboldhorde is deliberately not supported here - see module doc comment)`);
    }

    const settingsContext = await settingsContextOf(directories, { avatar, groupId, chat: chatContext, nodeId });
    const {
        power_user: powerUser = {},
        world_info_settings: worldInfoSettings = {},
        extension_settings: extensionSettings = {},
        username,
        persona: userAvatar,
    } = /** @type {TextCompletionSettingsBundle} */ (readSettingsFor(directories, settingsContext, [
        'power_user', 'world_info_settings', 'extension_settings', 'username', 'persona',
    ]));
    const connection = readTextCompletionConnection(directories, settingsContext, mainApi, amountGen);
    const personas = personaRecordsOf(directories);
    const activePersona = (typeof userAvatar === 'string' && Object.hasOwn(personas, userAvatar) ? personas[userAvatar] : null) ?? {};
    const worldInfoSelection = worldInfoSettings.world_info ?? {};
    const worldInfoGlobals = worldInfoGlobalsOf(worldInfoSettings);

    const isGroup = Boolean(groupId);
    const hasCharacterOrGroup = Boolean(avatar) || Boolean(groupId);

    const { chat: loadedChat, metadata: loadedChatMetadata, resolvedNodeId, ambiguous: chatResolutionAmbiguous } =
        await resolveChatHistory(chatContext, { nodeId });
    const chatMetadata = chatMetadataOverride ?? loadedChatMetadata;

    const { name2, character, groupMembers: groupMemberNames } = await resolveSpeakers(directories, { avatar, groupId });
    const ownName2 = typeof groupId === 'string' && groupId !== '' ? (await resolveSpeakers(directories, { avatar: null, groupId }, { namesOnly: true })).name2 : name2;
    const name1 = (username != null && username !== '') ? username : 'User';

    const sentMessage = typeof userMessageText === 'string'
        ? { is_user: true, name: name1, mes: userMessageText, extra: userMessageExtra && typeof userMessageExtra === 'object' ? userMessageExtra : {}, send_date: Date.now() }
        : null;
    const chat = sentMessage ? [...loadedChat, sentMessage] : loadedChat;

    const WORLD_INFO_METADATA_KEY = 'world_info';
    let worldInfoCandidates = skipWorldInfoAndNote ? [] : worldInfoCandidatesOverride;
    if (worldInfoCandidates === undefined) {
        const characterExtraBooks = avatar != null ? await readExtraBooks(directories, avatar) : [];
        worldInfoCandidates = /** @type {import('./world-info/activation.js').WIEntry[]} */ (await resolveWorldInfoCandidates({
            directories,
            selectedWorldInfo: worldInfoSelection.globalSelect ?? [],
            character,
            characterExtraBooks,
            chatWorldName: chatMetadata[WORLD_INFO_METADATA_KEY] ?? null,
            personaWorldLorebook: activePersona.lorebook ?? null,
            worldInfoCharacterStrategy: worldInfoGlobals.world_info_character_strategy,
        }));
    }

    const context = connection.contextSettings;
    const instruct = connection.instructPreset;
    const reasoning = powerUser.reasoning;
    const sysprompt = powerUser.sysprompt;
    const noteSettings = extensionSettings.note ?? {};
    const cfgSettings = extensionSettings.cfg ?? {};
    const globalCfg = cfgSettings.global;
    const charaCfg = Array.isArray(cfgSettings.chara) ? cfgSettings.chara.find(e => e.name === avatar) : undefined;

    const resolved = {
        ...connection,
        type, isImpersonate, isContinue, isSwipe, isGroup,
        name1, name2, ownName2, macroPersonas: personas,

        directories, avatar, groupId,
        resolvedNodeId,
        chatResolutionAmbiguous: Boolean(chatResolutionAmbiguous),
        personaDescription: activePersona.description,
        chatMetadata, chat, sentMessage, textareaText,
        userPromptBias: powerUser.user_prompt_bias,
        forceName2Override: forceName2,
        skipWorldInfoAndNote,

        reasoningAddToPrompts: Boolean(reasoning.add_to_prompts),
        reasoningMaxAdditions: reasoning.max_additions,
        reasoningPrefix: reasoning.prefix,
        reasoningSeparator: reasoning.separator,
        reasoningSuffix: reasoning.suffix,

        tokenPadding: powerUser.token_padding,
        countTokens, encodeTokens, countPromptTokens,

        chatGuidanceScale: chatMetadata.cfg_guidance_scale,
        groupchatIndividualChars: Boolean(chatMetadata.cfg_groupchat_individual_chars ?? false),
        charaCfg, globalCfg,
        promptCombine: chatMetadata.cfg_prompt_combine ?? [],
        promptSeparator: chatMetadata.cfg_prompt_separator,
        promptInsertionDepth: chatMetadata.cfg_prompt_insertion_depth ?? 1,
        chatMetadataPrompts: {
            negativePrompt: chatMetadata.cfg_negative_prompt,
            positivePrompt: chatMetadata.cfg_positive_prompt,
        },

        worldInfoCandidates,
        worldInfoGlobals,

        noteSettings, hasCharacterOrGroup,

        prompts: context.prompts, promptOrder: context.prompt_order,
        storyStringPosition: context.story_string_position,
        storyStringDepth: context.story_string_depth,
        storyStringRole: STORY_STRING_ROLES[context.story_string_role ?? 'system'],
        sysPromptEnabled: Boolean(sysprompt.enabled),
        sysPromptContent: sysprompt.content,
        personaDescriptionPosition: activePersona.position ?? persona_description_positions.IN_PROMPT,
        personaDescriptionDepth: activePersona.depth ?? persona_description_defaults.depth,
        personaDescriptionRole: activePersona.role ?? persona_description_defaults.role,
        stripExamples: Boolean(powerUser.strip_examples),
        instructUserAlignmentMessage: instruct.user_alignment_message,
        instructWrap: Boolean(instruct.wrap),
        pinExamples: Boolean(powerUser.pin_examples),

        sysPromptPostHistory: sysprompt.post_history,

        chatStart: context.chat_start,
        naiPreamble: mainApi === 'novel' ? /** @type {any} */ (connection.settings).preamble : '',

        groupMemberNames,
    };

    return { ...resolved, ...macroExtras };
}
