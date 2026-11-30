import { substituteNames } from './name-substitution.js';
import { formatInstructModeChat, formatInstructModePrompt } from './instruct-template-format.js';

const system_message_types = {
    NARRATOR: 'narrator',
};

export const IGNORE_SYMBOL = 'ignore';

/** `{{bias "text"}}`, `{{bias 'text'}}` or `{{bias 12}}`: what the reply starts with */
const BIAS = /\{\{~?\s*bias\s+(?:"((?:\\"|[^"])*)"|'((?:\\'|[^'])*)'|(-?\d+(?:\.\d+)?)(?=[\s~}]))[^{}]*\}\}/g;
/** Any `{{bias …}}`, which sends nothing where it is written */
const BIAS_MARKER = /\{\{~?\s*bias(?:\s[^{}]*|::[^{}]*)?\}\}/gi;

/**
 * @param {string} message
 * @returns {string} what its `{{bias}}` markers say the reply starts with, each after a space; empty when it has none
 */
export function extractMessageBias(message) {
    if (!message) return '';
    const texts = [...message.matchAll(BIAS)].map(([, double, single, number]) => double?.replace(/\\"/g, '"') ?? single?.replace(/\\'/g, '\'') ?? number);
    return texts.length ? ` ${texts.join(' ')}` : '';
}

/**
 * @param {string} text
 * @returns {string}
 */
export function withoutBiasMarkers(text) {
    return text.replace(BIAS_MARKER, '');
}

/**
 * @typedef {object} GetBiasStringsParams
 * @property {string} textareaText
 * @property {string} [type]
 * @property {{is_user?: boolean, is_system?: boolean, mes?: string, extra?: {type?: string}}[]} [chat] the bias is read from the
 *   `{{bias}}` the last message by the user (or a narrator) wrote
 * @property {string} [userPromptBias]
 * @property {import('./name-substitution.js').NameContext} [macroContext]
 */

/**
 * @typedef {object} BiasStrings
 * @property {string} messageBias
 * @property {string} promptBias
 * @property {boolean} isUserPromptBias
 */

/**
 * @param {GetBiasStringsParams} params
 * @returns {BiasStrings}
 */
export function getBiasStrings({ textareaText, type, chat = [], userPromptBias = '', macroContext = {} }) {
    if (type == 'impersonate' || type == 'continue') {
        return { messageBias: '', promptBias: '', isUserPromptBias: false };
    }

    let promptBias = '';
    let messageBias = extractMessageBias(textareaText);

    if (!textareaText) {
        for (let i = chat.length - 1; i >= 0; i--) {
            const mes = chat[i];
            if ((type === 'swipe' || type === 'regenerate') && chat.length - 1 === i) {
                continue;
            }
            if (mes && (mes.is_user || mes.is_system || mes.extra?.type === system_message_types.NARRATOR)) {
                promptBias = extractMessageBias(String(mes.mes ?? ''));
                break;
            }
        }
    }

    promptBias = messageBias || promptBias || userPromptBias || '';
    const isUserPromptBias = promptBias === userPromptBias;

    messageBias = substituteNames(messageBias, macroContext);
    promptBias = substituteNames(promptBias, macroContext);

    return { messageBias, promptBias, isUserPromptBias };
}

/**
 * @typedef {object} FormatMessageHistoryItemContext
 * @property {boolean} [isGroup]
 * @property {string} name1
 * @property {string} name2
 * @property {import('./instruct-template-format.js').InstructSettings} instructPreset
 */

/**
 * @param {{name?: string, mes?: string, is_user?: boolean, force_avatar?: string, extra?: {type?: string, [IGNORE_SYMBOL]?: boolean}}} chatItem
 * @param {boolean} isInstruct
 * @param {boolean|number|undefined} forceOutputSequence
 * @param {FormatMessageHistoryItemContext} context
 * @returns {string}
 */
export function formatMessageHistoryItem(chatItem, isInstruct, forceOutputSequence, { isGroup = false, name1, name2, instructPreset, macroContext = {} }) {
    const isNarratorType = chatItem?.extra?.type === system_message_types.NARRATOR;
    const characterName = chatItem?.name ? chatItem.name : name2;
    const itemName = chatItem.is_user ? chatItem.name : characterName;
    const shouldPrependName = !isNarratorType;

    if (chatItem.extra?.[IGNORE_SYMBOL]) {
        return '';
    }

    let textResult = chatItem?.name && shouldPrependName ? `${itemName}: ${chatItem.mes}\n` : `${chatItem.mes}\n`;

    if (isInstruct) {
        textResult = formatInstructModeChat(itemName, chatItem.mes, chatItem.is_user, isNarratorType, isGroup, chatItem.force_avatar, name1, name2, forceOutputSequence, instructPreset, macroContext);
    }

    return textResult;
}

/**
 * @typedef {object} ModifyLastPromptLineParams
 * @property {string} [quiet_prompt]
 * @property {string} name1
 * @property {string} name2
 * @property {boolean} isInstruct
 * @property {boolean} [quietToLoud]
 * @property {string} [type]
 * @property {string} [quietName]
 * @property {boolean} [isImpersonate]
 * @property {string} [promptBias]
 * @property {{is_user?: boolean}[]} chat
 * @property {boolean} [force_name2]
 * @property {boolean} [isContinue]
 * @property {boolean} [isGroup]
 * @property {import('./instruct-template-format.js').InstructSettings} instructPreset
 */

/**
 * The reply's start, as the parts that join the prompt's last chat item; `breakBefore` parts get a newline first
 * unless the item already ends with one.
 * @param {ModifyLastPromptLineParams} params
 * @returns {{ text: string, breakBefore?: boolean }[]}
 */
export function lastPromptLineParts({
    quiet_prompt,
    name1,
    name2,
    isInstruct,
    quietToLoud,
    type,
    quietName,
    isImpersonate,
    promptBias,
    chat,
    force_name2,
    isContinue,
    isGroup = false,
    instructPreset,
    macroContext = {},
}) {
    /** @type {{ text: string, breakBefore?: boolean }[]} */
    const parts = [];
    if (quiet_prompt && quiet_prompt.length) {
        parts.push({ text: isInstruct ? formatInstructModeChat(name1, quiet_prompt, false, true, isGroup, '', name1, name2, false, instructPreset, macroContext) : `\n${quiet_prompt}` });
        if (!isInstruct && !quietToLoud) {
            return parts;
        }
    }

    if (isInstruct && !isContinue) {
        const name = (quiet_prompt && !quietToLoud && !isImpersonate) ? (quietName ?? 'System') : (isImpersonate ? name1 : name2);
        const isQuiet = Boolean(quiet_prompt) && type == 'quiet';
        parts.push({ text: formatInstructModePrompt(name, isImpersonate, promptBias, name1, name2, isQuiet, quietToLoud, isGroup, instructPreset, macroContext) });
    }

    if (!isInstruct && isImpersonate && !isContinue) {
        parts.push({ text: name1 + ':', breakBefore: true });
    }

    // A continued message is in the history with its own name already
    const isContinuingOnFirstMessage = chat.length === 1 && isContinue;
    if (!isInstruct && force_name2 && !isContinuingOnFirstMessage) {
        parts.push({ text: isContinue ? '' : `${name2}:`, breakBefore: true });
    }

    return parts;
}
