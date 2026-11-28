import { CHAT_COMPLETION_SOURCES, TEXTGEN_TYPES } from './constants.js';
import { substituteParams } from './macro-substitution.js';
import { cleanUpReply } from './reply-cleanup.js';
import { readSettingsFor, settingsContextOf } from './settings-reads.js';
import { ReasoningType, reasoningOf, splitReasoningBlock, withReasoning } from '../public/scripts/reasoning-block.js';
import { continuedText } from '../public/scripts/continued-text.js';
import { chatCompletionSettingsWithDefaults } from '../public/scripts/chat-completion-defaults.js';

export { ReasoningType };

const HIDDEN_REASONING_MODELS = ['gpt-4.5', 'o1', 'o3', 'gemini-2.0-flash-thinking-exp', 'gemini-2.0-pro-exp'];

/**
 * @typedef {object} ReplyFinishBase
 * @property {string} mainApi
 * @property {string|null} source
 * @property {boolean} showThoughts
 * @property {boolean} hiddenReasoningModel
 * @property {boolean} autoParse
 * @property {string} prefix
 * @property {string} suffix
 * @property {string} promptPrefix
 * @property {boolean} trimSpaces
 * @property {string} replyBias
 * @property {string} continuePostfix what a continue's new text is joined onto the message's text with; '' but for chat completion
 * @property {{name1: string, name2: string}} macroContext
 * @property {string} api
 * @property {string|null|Promise<string|null>} model
 * @typedef {ReplyFinishBase & import('./reply-cleanup.js').ReplyCleanupSettings} ReplyFinishSettings
 */

/**
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {object} params
 * @param {string} params.mainApi
 * @param {string|null} [params.source]
 * @param {string|null|Promise<string|null>} [params.model]
 * @param {string|null} [params.avatar]
 * @param {string|null} [params.groupId]
 * @param {string} [params.name1]
 * @param {string} [params.name2]
 * @returns {Promise<ReplyFinishSettings>}
 */
export async function readReplyFinishSettings(directories, { mainApi, source = null, model = null, avatar = null, groupId = null, name1 = '', name2 = '' }) {
    const paths = ['power_user', 'oai_settings.show_thoughts', 'oai_settings.continue_postfix'];
    /** @type {any} */
    const settings = readSettingsFor(directories, await settingsContextOf(directories, { avatar, groupId }), paths);
    const powerUser = settings.power_user ?? {};
    const macroContext = { name1, name2 };

    /** @type {string[]} */
    const groupMemberNames = [];
    if (groupId) {
        try {
            const { getGroupsByIds } = await import('./endpoints/groups.js');
            const { readCardContent } = await import('./endpoints/characters.js');
            const group = /** @type {any} */ ((await getGroupsByIds(directories, [groupId]))[groupId]);
            for (const member of Array.isArray(group?.members) ? group.members : []) {
                const raw = await readCardContent(directories, member);
                const card = raw === undefined ? null : JSON.parse(raw);
                const memberName = card?.name || card?.data?.name;
                if (memberName) groupMemberNames.push(memberName);
            }
        } catch (error) {
            console.warn('Could not read the group\'s members for cleaning up the reply:', error);
        }
    }
    const context = powerUser.context ?? {};

    const format = reasoningFormatOf(powerUser);
    const userPromptBias = typeof powerUser.user_prompt_bias === 'string' ? powerUser.user_prompt_bias : '';
    return {
        mainApi,
        source,
        showThoughts: settings['oai_settings.show_thoughts'] !== false,
        hiddenReasoningModel: mainApi === 'openai' && typeof model === 'string' && HIDDEN_REASONING_MODELS.some(name => model.startsWith(name)),
        ...format,
        promptPrefix: substituteParams(format.prefix, macroContext),
        replyBias: userPromptBias.length ? substituteParams(userPromptBias, macroContext) : '',
        continuePostfix: mainApi === 'openai' ? String(chatCompletionSettingsWithDefaults({ continue_postfix: settings['oai_settings.continue_postfix'] }).continue_postfix ?? '') : '',
        macroContext,
        api: mainApi === 'openai' ? (source || 'openai') : mainApi === 'textgenerationwebui' ? (source === 'ooba' ? 'textgenerationwebui' : String(source ?? '')) : mainApi,
        model,
        name1, name2,
        stoppingStringsParams: {
            namesAsStopStrings: context.names_as_stop_strings !== false,
            name1, name2,
            isGroup: Boolean(groupId),
            groupMemberNames: groupMemberNames.map(name => ({ name })),
            singleLine: Boolean(powerUser.single_line),
            instructPreset: powerUser.instruct ?? {},
            contextSettings: context,
            customStoppingStringsRaw: powerUser.custom_stopping_strings ?? '',
            customStoppingStringsMacro: powerUser.custom_stopping_strings_macro !== false,
            macroContext,
        },
        collapseNewlines: Boolean(powerUser.collapse_newlines),
        allowName1Display: Boolean(powerUser.allow_name1_display),
        allowName2Display: Boolean(powerUser.allow_name2_display),
        instruct: powerUser.instruct ?? {},
        isGroup: Boolean(groupId),
        groupMemberNames,
        disableGroupTrimming: Boolean(powerUser.disable_group_trimming),
        trimSentences: Boolean(powerUser.trim_sentences),
    };
}

/**
 * @param {any} data
 * @param {ReplyFinishSettings} settings
 * @returns {string}
 */
export function extractReasoningFromData(data, { mainApi, source, showThoughts }) {
    switch (mainApi) {
        case 'textgenerationwebui':
            switch (source) {
                case TEXTGEN_TYPES.OPENROUTER:
                    return data?.choices?.[0]?.reasoning ?? '';
                case TEXTGEN_TYPES.OLLAMA:
                    return data?.thinking ?? '';
            }
            break;
        case 'openai':
            if (!showThoughts) break;
            switch (source) {
                case CHAT_COMPLETION_SOURCES.DEEPSEEK:
                case CHAT_COMPLETION_SOURCES.XAI:
                    return data?.choices?.[0]?.message?.reasoning_content ?? '';
                case CHAT_COMPLETION_SOURCES.OPENROUTER:
                    return data?.choices?.[0]?.message?.reasoning ?? data?.choices?.[0]?.message?.reasoning_content ?? '';
                case CHAT_COMPLETION_SOURCES.MAKERSUITE:
                case CHAT_COMPLETION_SOURCES.VERTEXAI:
                    return data?.responseContent?.parts?.filter(part => part.thought)?.map(part => part.text)?.join('\n\n') ?? '';
                case CHAT_COMPLETION_SOURCES.CLAUDE:
                    return data?.content?.filter(part => part.type === 'thinking')?.map(part => part.thinking)?.join('\n\n') ?? '';
                case CHAT_COMPLETION_SOURCES.MISTRALAI:
                    return data?.choices?.[0]?.message?.content?.[0]?.thinking?.map(part => part.text)?.filter(x => x)?.join('\n\n') ?? '';
                case CHAT_COMPLETION_SOURCES.AIMLAPI:
                case CHAT_COMPLETION_SOURCES.POLLINATIONS:
                case CHAT_COMPLETION_SOURCES.MOONSHOT:
                case CHAT_COMPLETION_SOURCES.COMETAPI:
                case CHAT_COMPLETION_SOURCES.CHUTES:
                case CHAT_COMPLETION_SOURCES.ELECTRONHUB:
                case CHAT_COMPLETION_SOURCES.NANOGPT:
                case CHAT_COMPLETION_SOURCES.SILICONFLOW:
                case CHAT_COMPLETION_SOURCES.ZAI:
                case CHAT_COMPLETION_SOURCES.WORKERS_AI:
                case CHAT_COMPLETION_SOURCES.FIREWORKS:
                case CHAT_COMPLETION_SOURCES.CUSTOM:
                    return data?.choices?.[0]?.message?.reasoning_content ?? data?.choices?.[0]?.message?.reasoning ?? '';
            }
            break;
    }
    return '';
}

/**
 * @param {any} data
 * @param {ReplyFinishSettings} settings
 * @returns {string|null}
 */
export function extractReasoningSignatureFromData(data, { mainApi, source }) {
    if (mainApi !== 'openai' || source !== CHAT_COMPLETION_SOURCES.OPENROUTER) return null;
    const details = data?.choices?.[0]?.message?.reasoning_details;
    if (!Array.isArray(details)) return null;
    for (const detail of details) {
        if (!/^tool_/.test(detail?.id) && detail?.type === 'reasoning.encrypted' && detail.data) return detail.data;
    }
    return null;
}

/**
 * @param {string} text
 * @param {boolean} trimSpaces
 */
function trimIf(text, trimSpaces) {
    return trimSpaces ? text.trim() : text;
}

/**
 * @typedef {object} ReplyStream
 * @property {string} reasoning
 * @property {number|null} reasoningEndedAt
 * @property {string|null} signature
 * @property {boolean} parseOff
 * @property {number} suffixFrom
 */

/**
 * @param {object|null|undefined} pending
 * @param {string} text
 */
export function noteReplyReasoning(pending, text) {
    if (!pending || !text) return;
    const settings = pending.finish;
    if (settings?.mainApi === 'openai' && !settings.showThoughts) return;
    const stream = replyStreamOf(pending);
    stream.reasoning += text;
}

/**
 * @param {object|null|undefined} pending
 * @param {string} text
 */
export function noteReplyText(pending, text) {
    if (!pending) return;
    const stream = replyStreamOf(pending);
    if (stream.reasoningEndedAt !== null || !text) return;
    const settings = pending.finish;
    if (stream.reasoning || settings?.hiddenReasoningModel) {
        stream.reasoningEndedAt = Date.now();
        return;
    }
    if (!settings?.autoParse || !settings.prefix || !settings.suffix || stream.parseOff) return;
    const { prefix, suffix } = settings;
    const target = parseTarget(pending, text);
    if (target.length <= prefix.length) return;
    if (!target.toLowerCase().startsWith(prefix.toLowerCase())) {
        stream.parseOff = true;
        return;
    }
    const end = target.toLowerCase().indexOf(suffix.toLowerCase(), Math.max(prefix.length, stream.suffixFrom));
    if (end < 0) {
        stream.suffixFrom = Math.max(prefix.length, target.length - suffix.length + 1);
        return;
    }
    if (trimIf(target.slice(end + suffix.length), settings.trimSpaces)) stream.reasoningEndedAt = Date.now();
}

/**
 * A streamed reply's choices, each its own text and reasoning: the first is the reply, noted on its pending as it
 * comes; the others are its alternatives.
 */
export class StreamedChoices {
    /** @type {string[]} */
    #texts = [''];
    /** @type {string[]} */
    #reasonings = [''];

    /**
     * @param {object|null|undefined} pending
     */
    constructor(pending) {
        this.pending = pending;
    }

    /**
     * @param {number} index the choice's
     * @param {string|undefined} text
     */
    addText(index, text) {
        if (!text) return;
        this.#texts[index] = (this.#texts[index] ?? '') + text;
        if (index === 0) noteReplyText(this.pending, this.#texts[0]);
    }

    /**
     * @param {number} index the choice's
     * @param {string|undefined} text
     */
    addReasoning(index, text) {
        if (!text) return;
        if (index === 0) {
            noteReplyReasoning(this.pending, text);
            return;
        }
        const settings = this.pending?.finish;
        if (settings?.mainApi === 'openai' && !settings.showThoughts) return;
        this.#reasonings[index] = (this.#reasonings[index] ?? '') + text;
    }

    /** The first choice's text: the reply's */
    get text() {
        return this.#texts[0];
    }

    /** @returns {{text: string, reasoning: string}[]} the other choices, in order */
    alternatives() {
        return Array.from({ length: Math.max(this.#texts.length, this.#reasonings.length) - 1 }, (_, i) => ({
            text: this.#texts[i + 1] ?? '',
            reasoning: this.#reasonings[i + 1] ?? '',
        }));
    }
}

/** @returns {ReplyStream} */
function replyStreamOf(pending) {
    pending.replyStream ??= { reasoning: '', reasoningEndedAt: null, signature: null, parseOff: false, suffixFrom: 0 };
    return pending.replyStream;
}

/**
 * @param {object} pending
 * @param {string} generatedText
 */
function parseTarget(pending, generatedText) {
    const settings = pending.finish;
    if (!pending.isContinue) return (settings?.replyBias ?? '') + generatedText;
    const anchor = pending.anchorContent ?? {};
    const oldText = typeof anchor.mes === 'string' ? anchor.mes : '';
    return continuedReasoningPrefix(pending) + oldText + generatedText;
}

/**
 * @param {object} pending
 * @returns {string}
 */
function continuedReasoningPrefix(pending) {
    const settings = pending.finish;
    const anchor = pending.anchorContent ?? {};
    const reasoning = reasoningOf(anchor.extra);
    if (!settings?.autoParse || !settings.prefix || !settings.suffix || anchor.mes || reasoning === null) return '';
    return settings.promptPrefix + reasoning;
}

/**
 * @param {object} pending
 * @param {string} generatedText
 * @param {{data?: any}} [completion]
 * @returns {{mes: string, extra: {reasoning: string, reasoning_duration: number|null, reasoning_signature: string|null, reasoning_type?: string, api?: string, model?: string}}}
 */
export function finishReply(pending, generatedText, completion = {}) {
    /** @type {any} */
    const settings = pending.finish ?? {
        mainApi: '', source: null, showThoughts: false, hiddenReasoningModel: false, autoParse: false, prefix: '', suffix: '', promptPrefix: '',
        trimSpaces: false, replyBias: '', macroContext: { name1: '', name2: '' },
    };
    const stream = pending.replyStream ?? null;
    const streamed = stream !== null;
    const anchorExtra = pending.isContinue ? (pending.anchorContent?.extra ?? {}) : {};
    const startedAt = pending.generationStop?.startedAt;
    const endedAt = stream?.reasoningEndedAt ?? Date.now();
    const measured = streamed && Number.isFinite(startedAt) ? Math.max(0, endedAt - startedAt) : null;

    let native = streamed ? stream.reasoning : (completion.data !== undefined ? extractReasoningFromData(completion.data, settings) : '');
    native = typeof native === 'string' ? native : '';
    const signature = streamed ? stream.signature : (completion.data !== undefined ? extractReasoningSignatureFromData(completion.data, settings) : null);

    const continuedPrefix = pending.isContinue ? continuedReasoningPrefix(pending) : '';
    let mes;
    if (pending.finish) {
        const oldText = pending.isContinue ? continuedText(typeof pending.anchorContent?.mes === 'string' ? pending.anchorContent.mes : '', settings.continuePostfix ?? '') : '';
        mes = continuedPrefix + cleanUpReply(oldText + generatedText, settings, {
            isContinue: Boolean(pending.isContinue),
            lastIsUser: Boolean(pending.isContinue && pending.anchorContent?.is_user),
            keepSpaces: Boolean(continuedPrefix),
        });
    } else {
        mes = parseTarget(pending, generatedText);
    }
    const anchorReasoning = reasoningOf(anchorExtra);
    /** @type {{reasoning: string, reasoning_duration: number|null, reasoning_signature: string|null, reasoning_type?: string, api?: string, model?: string}} */
    let extra = {
        reasoning: anchorReasoning ?? '',
        reasoning_duration: anchorExtra.reasoning_duration ?? null,
        reasoning_signature: signature ?? anchorExtra.reasoning_signature ?? null,
    };
    if (anchorExtra.reasoning_type) extra.reasoning_type = anchorExtra.reasoning_type;

    if (native) {
        const reasoning = trimIf(native, settings.trimSpaces);
        if (pending.isContinue && anchorReasoning !== null && !continuedPrefix) {
            extra.reasoning = anchorReasoning + reasoning;
        } else {
            extra.reasoning = reasoning;
            extra.reasoning_duration = streamed ? measured : null;
            if (streamed) extra.reasoning_type = ReasoningType.Model;
        }
        if (pending.isContinue && continuedPrefix) mes = mes.slice(continuedPrefix.length);
    } else if (settings.autoParse && (anchorReasoning === null || continuedPrefix)) {
        const block = splitReasoningBlock(mes, settings, { streamed: streamed || Boolean(continuedPrefix) });
        if (block) {
            mes = block.content;
            extra = withReasoning(extra, block.reasoning, ReasoningType.Parsed);
            if (streamed) extra.reasoning_duration = measured;
        } else if (continuedPrefix) {
            mes = mes.slice(continuedPrefix.length);
        }
    } else if (continuedPrefix) {
        mes = mes.slice(continuedPrefix.length);
    }

    if (!native && streamed && settings.hiddenReasoningModel && !pending.isContinue && reasoningOf(extra) === null) {
        extra.reasoning_duration = measured;
        extra.reasoning_type = ReasoningType.Model;
    }

    return { mes, extra };
}

/**
 * A reply that isn't stored (an impersonation, a quiet or a raw generation), its reasoning block split off its text
 * with auto-parse on; an unclosed block is left in the text, streamed or not.
 * @param {{finish?: ReasoningFormat}} pending
 * @param {string} generatedText
 * @returns {{mes: string, extra: {reasoning?: string, reasoning_type?: string}}}
 */
export function finishUnstoredReply(pending, generatedText) {
    const settings = pending.finish;
    const block = settings?.autoParse ? splitReasoningBlock(generatedText, settings) : null;
    if (!block) return { mes: generatedText, extra: {} };
    return { mes: block.content, extra: withReasoning({}, block.reasoning, ReasoningType.Parsed) };
}

/**
 * @typedef {{autoParse: boolean, prefix: string, suffix: string, trimSpaces: boolean}} ReasoningFormat autoParse: whether a
 *   model's replies have their reasoning block split off; a card's greetings and the messages a person writes or sends
 *   with /sendas never do
 */

/**
 * The reasoning format the owner's settings split stored text with.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {{ avatar?: string | null, groupId?: string | null, request?: { get(name: string): string | undefined } | null }} owner
 * @returns {Promise<ReasoningFormat>}
 */
export async function readReasoningFormat(directories, { avatar = null, groupId = null, request = null }) {
    /** @type {any} */
    const settings = readSettingsFor(directories, await settingsContextOf(directories, { avatar, groupId, request }), ['power_user']);
    return reasoningFormatOf(settings.power_user ?? {});
}

/**
 * @param {any} powerUser
 * @returns {ReasoningFormat}
 */
function reasoningFormatOf(powerUser) {
    const reasoning = powerUser.reasoning ?? {};
    return {
        autoParse: Boolean(reasoning.auto_parse),
        prefix: typeof reasoning.prefix === 'string' ? reasoning.prefix : '<think>',
        suffix: typeof reasoning.suffix === 'string' ? reasoning.suffix : '</think>',
        trimSpaces: powerUser.trim_spaces !== false,
    };
}

/**
 * Messages of a chat being imported, each character message's and swipe's reasoning block split off its text into
 * its `extra` with auto-parse on. A text whose `extra` holds reasoning already is left as it is.
 * @template {Record<string, any>} T
 * @param {T[]} messages upstream's chat format
 * @param {ReasoningFormat} format
 * @returns {T[]}
 */
export function splitImportedReasoning(messages, format) {
    if (!format.autoParse) return messages;
    return messages.map(message => splitMessageReasoning(message, format));
}

/**
 * @param {unknown} extra
 * @returns {Record<string, any>}
 */
function extraOf(extra) {
    return extra && typeof extra === 'object' ? /** @type {Record<string, any>} */ (extra) : {};
}

/**
 * A message's texts as the store reads them: the message's own, or each swipe's, whose `extra` is the message's with
 * its swipe_info entry's over it.
 * @template {Record<string, any>} T
 * @param {T} message
 * @param {ReasoningFormat} format
 * @returns {T}
 */
function splitMessageReasoning(message, format) {
    if (!message || typeof message !== 'object') return message;
    const swipes = Array.isArray(message.swipes) && message.swipes.length ? message.swipes : null;
    if (!swipes) {
        if (message.is_user || typeof message.mes !== 'string' || reasoningOf(message.extra) !== null) return message;
        const block = splitReasoningBlock(message.mes, format);
        return block ? /** @type {T} */ ({ ...message, mes: block.content, extra: withReasoning(extraOf(message.extra), block.reasoning, ReasoningType.Parsed) }) : message;
    }
    const selected = Number.isInteger(message.swipe_id) ? message.swipe_id : 0;
    const info = Array.isArray(message.swipe_info) ? message.swipe_info : [];
    const defaultIsUser = message.swipe_speaker_default ? Boolean(message.swipe_speaker_default.is_user) : Boolean(message.is_user);
    /** @type {any[] | null} */
    let nextSwipes = null;
    /** @type {any[] | null} */
    let nextInfo = null;
    let mes = message.mes;
    for (let i = 0; i < swipes.length; i++) {
        const entry = info[i] && typeof info[i] === 'object' ? info[i] : null;
        const isUser = entry && entry.is_user !== undefined ? Boolean(entry.is_user) : defaultIsUser;
        const text = i === selected && typeof message.mes === 'string' ? message.mes : swipes[i];
        if (isUser || typeof text !== 'string' || reasoningOf({ ...extraOf(message.extra), ...extraOf(entry?.extra) }) !== null) continue;
        const block = splitReasoningBlock(text, format);
        if (!block) continue;
        nextSwipes ??= [...swipes];
        nextInfo ??= [...info];
        nextSwipes[i] = block.content;
        nextInfo[i] = { ...(entry ?? {}), extra: withReasoning(extraOf(entry?.extra), block.reasoning, ReasoningType.Parsed) };
        if (i === selected) mes = block.content;
    }
    return nextSwipes ? /** @type {T} */ ({ ...message, mes, swipes: nextSwipes, swipe_info: nextInfo }) : message;
}
