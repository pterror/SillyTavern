import { substituteNames } from './name-substitution.js';
import { formatInstructModeChat, formatInstructModePrompt, writesPlainLines, replyIsNamed } from './instruct-template-format.js';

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
 * @typedef {{name?: string, mes?: string, is_user?: boolean, force_avatar?: string, extra?: {type?: string, [IGNORE_SYMBOL]?: boolean}}} HistoryItem
 */

/**
 * A chat message as the template writes it.
 * @param {HistoryItem} chatItem
 * @param {boolean|number|undefined} forceOutputSequence
 * @param {FormatMessageHistoryItemContext} context
 * @returns {string}
 */
export function formatMessageHistoryItem(chatItem, forceOutputSequence, { isGroup = false, name1, name2, instructPreset, macroContext = {} }) {
    if (chatItem.extra?.[IGNORE_SYMBOL]) return '';
    const isNarratorType = chatItem?.extra?.type === system_message_types.NARRATOR;
    const itemName = chatItem.is_user ? chatItem.name : (chatItem?.name || name2);
    return formatInstructModeChat(itemName, chatItem.mes, chatItem.is_user, isNarratorType, isGroup, chatItem.force_avatar, name1, name2, forceOutputSequence, instructPreset, macroContext);
}

/**
 * A chat message as a line of plain text, `Name: text`, which chat completion continues.
 * @param {HistoryItem} chatItem
 * @param {string} name2 the character's name, for a message naming none
 * @returns {string}
 */
export function plainHistoryLine(chatItem, name2) {
    if (chatItem.extra?.[IGNORE_SYMBOL]) return '';
    const isNarratorType = chatItem?.extra?.type === system_message_types.NARRATOR;
    const itemName = chatItem.is_user ? chatItem.name : (chatItem?.name || name2);
    return chatItem?.name && !isNarratorType ? `${itemName}: ${chatItem.mes}\n` : `${chatItem.mes}\n`;
}

/**
 * @typedef {object} ModifyLastPromptLineParams
 * @property {string} [quiet_prompt]
 * @property {string} name1
 * @property {string} name2
 * @property {boolean} [quietToLoud]
 * @property {string} [type]
 * @property {string} [quietName]
 * @property {boolean} [isImpersonate]
 * @property {string} [promptBias]
 * @property {boolean} [isContinue]
 * @property {boolean} [isGroup]
 * @property {boolean} [forceName] the character's reply is named even where the template leaves its name out
 * @property {import('./instruct-template-format.js').InstructSettings} instructPreset
 */

/**
 * The reply's start as the template writes it, as the parts that join the prompt's last chat item. `trimNewline`: the
 * part continues the last item's line.
 * @param {ModifyLastPromptLineParams} params
 * @returns {{ text: string, breakBefore?: boolean, trimNewline?: boolean }[]}
 */
export function lastPromptLineParts({
    quiet_prompt,
    name1,
    name2,
    quietToLoud,
    type,
    quietName,
    isImpersonate,
    promptBias,
    isContinue,
    isGroup = false,
    forceName = false,
    instructPreset,
    macroContext = {},
}) {
    /** @type {{ text: string, breakBefore?: boolean, trimNewline?: boolean }[]} */
    const parts = [];
    if (quiet_prompt && quiet_prompt.length) {
        parts.push({ text: formatInstructModeChat(name1, quiet_prompt, false, true, isGroup, '', name1, name2, false, instructPreset, macroContext) });
    }

    if (!isContinue) {
        const name = (quiet_prompt && !quietToLoud && !isImpersonate) ? (quietName ?? 'System') : (isImpersonate ? name1 : name2);
        const isQuiet = Boolean(quiet_prompt) && type == 'quiet';
        const named = replyIsNamed({ name, isImpersonate, isQuiet, isQuietToLoud: quietToLoud, isGroup, forceName }, instructPreset);
        if (writesPlainLines(instructPreset) && !named) {
            // Upstream's instruct-off format: an unnamed reply goes on from the last line, after a space.
            const last = parts.at(-1);
            if (last) last.text = last.text.replace(/\n$/, '');
            parts.push({ text: !isImpersonate && promptBias ? ` ${promptBias.trimStart()}` : '', trimNewline: !last });
        } else {
            parts.push({ text: formatInstructModePrompt(name, isImpersonate, promptBias, name1, name2, isQuiet, quietToLoud, isGroup, instructPreset, macroContext, forceName) });
        }
    }

    return parts;
}
