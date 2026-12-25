import { substituteNames } from './name-substitution.js';
import { formatInstructModeChat, formatInstructModePrompt, writesPlainLines, replyIsNamed } from './instruct-template-format.js';

const system_message_types = {
    NARRATOR: 'narrator',
};

export const IGNORE_SYMBOL = 'ignore';

/** `{{bias "text"}}`, `{{bias 'text'}}` or `{{bias 12}}`; captures the reply prefix */
const BIAS = /\{\{~?\s*bias\s+(?:"((?:\\"|[^"])*)"|'((?:\\'|[^'])*)'|(-?\d+(?:\.\d+)?)(?=[\s~}]))[^{}]*\}\}/g;
/** Any `{{bias …}}` marker; it renders as nothing */
const BIAS_MARKER = /\{\{~?\s*bias(?:\s[^{}]*|::[^{}]*)?\}\}/gi;

/**
 * @param {string} message
 * @returns {string} the `{{bias}}` texts, each prefixed with a space; '' if none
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
 * @property {{is_user?: boolean, is_system?: boolean, mes?: string, extra?: {type?: string}}[]} [chat] bias comes from
 *   the `{{bias}}` in the last user (or narrator) message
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
 * @property {boolean} [severalPresent]
 * @property {string} name1
 * @property {string} name2
 * @property {import('./instruct-template-format.js').InstructSettings} instructPreset
 */

/**
 * @typedef {{name?: string, mes?: string, is_user?: boolean, byAnother?: boolean, extra?: {type?: string, [IGNORE_SYMBOL]?: boolean}}} HistoryItem
 */

/**
 * @param {HistoryItem} chatItem
 * @param {boolean|number|undefined} forceOutputSequence
 * @param {FormatMessageHistoryItemContext} context
 * @returns {string}
 */
export function formatMessageHistoryItem(chatItem, forceOutputSequence, { severalPresent = false, name1, name2, instructPreset, macroContext = {} }) {
    if (chatItem.extra?.[IGNORE_SYMBOL]) return '';
    const isNarratorType = chatItem?.extra?.type === system_message_types.NARRATOR;
    const itemName = chatItem.is_user ? chatItem.name : (chatItem?.name || name2);
    return formatInstructModeChat(itemName, chatItem.mes, chatItem.is_user, isNarratorType, severalPresent, Boolean(chatItem.byAnother), name1, name2, forceOutputSequence, instructPreset, macroContext);
}

/**
 * Formats as `Name: text` for chat completion to continue.
 * @param {HistoryItem} chatItem
 * @param {string} name2 used when the message has no name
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
 * @property {boolean} [severalPresent]
 * @property {boolean} [forceName] name the reply even where the template omits names
 * @property {import('./instruct-template-format.js').InstructSettings} instructPreset
 */

/**
 * Reply prefix in template form, as parts appended to the prompt's last chat item. `trimNewline`: continue the last
 * item's line.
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
    severalPresent = false,
    forceName = false,
    instructPreset,
    macroContext = {},
}) {
    /** @type {{ text: string, breakBefore?: boolean, trimNewline?: boolean }[]} */
    const parts = [];
    if (quiet_prompt && quiet_prompt.length) {
        parts.push({ text: formatInstructModeChat(name1, quiet_prompt, false, true, severalPresent, false, name1, name2, false, instructPreset, macroContext) });
    }

    if (!isContinue) {
        const name = (quiet_prompt && !quietToLoud && !isImpersonate) ? (quietName ?? 'System') : (isImpersonate ? name1 : name2);
        const isQuiet = Boolean(quiet_prompt) && type == 'quiet';
        const named = replyIsNamed({ name, isImpersonate, isQuiet, isQuietToLoud: quietToLoud, severalPresent, forceName }, instructPreset);
        if (writesPlainLines(instructPreset) && !named) {
            // Upstream's instruct-off format: an unnamed reply continues the last line after a space.
            const last = parts.at(-1);
            if (last) last.text = last.text.replace(/\n$/, '');
            parts.push({ text: !isImpersonate && promptBias ? ` ${promptBias.trimStart()}` : '', trimNewline: !last });
        } else {
            parts.push({ text: formatInstructModePrompt(name, isImpersonate, promptBias, name1, name2, isQuiet, quietToLoud, severalPresent, instructPreset, macroContext, forceName) });
        }
    }

    return parts;
}
