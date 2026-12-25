import { readSettingsFor } from './settings-reads.js';
import { replySceneOf } from './reply-scene.js';
import { presetNamesOf } from './prompt-itemization.js';
import { resolveTextGenBackend } from './textgen-backend-resolve.js';
import { connectionFor, koboldApiOf } from './connection.js';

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
 * @property {import('./notes.js').DefaultNote} [note]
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
 * @property {import('@st/settings/prompt-layout').LayoutSection[]} prompt_layout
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
 * Prompt-independent text completion connection settings, from stored settings only (no chat needed).
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./settings-reads.js').SettingsContext} settingsContext
 * @param {string} mainApi
 * @param {number} [amountGenOverride] reply length requested by the turn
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
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {object} params
 * @param {bigint | null} [params.speaker] who replies
 * @param {string} [params.mainApi]
 * @param {import('./chat-request.js').ChatContext} [params.chatContext]
 * @param {string|null} [params.nodeId]
 * @param {string} [params.type]
 * @param {boolean} [params.isImpersonate]
 * @param {boolean} [params.isContinue]
 * @param {boolean} [params.isSwipe]
 * @param {string} [params.textareaText]
 * @param {ChatMetadata} [params.chatMetadata]
 * @param {{ actsFor: string, device: string | null } | null} [params.tab] default the chat's
 * @param {Record<string, any> | null} [params.userMessage] sent with the request, not stored yet
 * @param {import('./world-info/activation.js').WIEntry[]} [params.worldInfoCandidates]
 * @param {(text: string) => Promise<number>} [params.countTokens]
 * @param {(text: string) => number[]} [params.encodeTokens]
 * @param {(text: string) => Promise<number>} [params.countPromptTokens]
 * @param {number} [params.amountGen]
 * @param {object} [params.macroExtras]
 * @param {boolean} [params.skipWorldInfoAndNote] omit lorebook entries and the author's note
 * @param {boolean} [params.forceName2] start the reply line with the character's name regardless of template
 * @returns {Promise<import('./prompt/text-prompt.js').TextCompletionPromptInput>}
 */
export async function resolveTextCompletionGenerationInput(directories, {
    speaker = null, mainApi = 'textgenerationwebui', chatContext, tab, nodeId,
    type, isImpersonate = false, isContinue = false, isSwipe = false,
    textareaText = '', chatMetadata: chatMetadataOverride, userMessage,
    worldInfoCandidates: worldInfoCandidatesOverride, countTokens, encodeTokens, countPromptTokens, amountGen, macroExtras = {},
    skipWorldInfoAndNote = false, forceName2 = false,
} = {}) {
    if (typeof countTokens !== 'function') {
        throw new Error('resolveTextCompletionGenerationInput: countTokens is required');
    }
    if (typeof encodeTokens !== 'function') {
        throw new Error('resolveTextCompletionGenerationInput: encodeTokens is required');
    }
    if (!['textgenerationwebui', 'kobold', 'novel'].includes(mainApi)) {
        throw new Error(`resolveTextCompletionGenerationInput: unsupported mainApi '${mainApi}'`);
    }

    const scene = await replySceneOf(directories, {
        speaker, chatContext, tab, nodeId, isSwipe, isImpersonate, userMessage,
        chatMetadata: chatMetadataOverride, worldInfoCandidates: worldInfoCandidatesOverride, skipWorldInfoAndNote,
    });
    const { settingsContext, chatMetadata, persona } = scene;
    const {
        power_user: powerUser = {},
        extension_settings: extensionSettings = {},
        prompt_layout: layout,
    } = /** @type {TextCompletionSettingsBundle} */ (readSettingsFor(directories, settingsContext, ['power_user', 'extension_settings', 'prompt_layout']));
    const avatar = scene.present.speaker?.avatar;
    const connection = readTextCompletionConnection(directories, settingsContext, mainApi, amountGen);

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
        type, isImpersonate, isContinue, isSwipe, severalPresent: scene.severalPresent,
        name1: scene.name1, name2: scene.name2, ownName2: scene.ownName2, macroPersonas: scene.personas,

        directories, avatar, speaker: scene.speaker,
        fields: scene.fields, depthPromptsOfPresent: scene.depthPromptsOfPresent, entryFilterContext: scene.entryFilterContext,
        resolvedNodeId: scene.resolvedNodeId,
        personaDescription: persona.description,
        chat: scene.chat, sentMessage: scene.sentMessage, textareaText,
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

        worldInfoCandidates: scene.worldInfoCandidates,
        worldInfoGlobals: scene.worldInfoGlobals,
        timedEffects: scene.timedEffects, textsOf: scene.textsOf,

        notes: scene.notes, noteSettings, hasCharacterOrGroup: scene.hasCharacterOrGroup,

        layout, sysprompt,
        personaDescriptionPosition: persona.position,
        personaDescriptionDepth: persona.depth,
        personaDescriptionRole: persona.role,
        stripExamples: Boolean(powerUser.strip_examples),
        instructUserAlignmentMessage: instruct.user_alignment_message,
        instructWrap: Boolean(instruct.wrap),
        pinExamples: Boolean(powerUser.pin_examples),

        chatStart: context.chat_start,
        naiPreamble: mainApi === 'novel' ? /** @type {any} */ (connection.settings).preamble : '',

        presentNames: scene.presentNames,
    };

    return { ...resolved, ...macroExtras };
}
