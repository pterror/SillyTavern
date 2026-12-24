import { substituteNames } from './name-substitution.js';
import { formatInstructModeChat, formatInstructModePrompt, formatInstructModeStoryString, writesPlainLines, storyStringEndsLine } from './instruct-template-format.js';

/**
 * @typedef {object} RawPromptInput
 * @property {string | { role: string, content: string, name?: string }[]} prompt text or messages to reply to
 * @property {string} [systemPrompt]
 * @property {string} [prefill] start of the reply
 * @property {boolean} [instruct] false: no template, plain `Name: text` lines
 * @property {boolean} [quietToLoud] reply as the character, not the system
 */

/**
 * @param {string} text
 * @returns {string}
 */
function novelInstruction(text) {
    const stripped = text.replace(/[[\]]/g, '').trim();
    return stripped.includes('{ ') ? stripped : `{ ${stripped} }`;
}

/**
 * Prompt for replying to given text rather than a chat: messages for chat completion, a string otherwise.
 * @param {string} api `main_api`
 * @param {RawPromptInput} input
 * @param {{ macroContext: import('./name-substitution.js').NameContext, powerUser: Record<string, any> }} context
 * @returns {string | { role: string, content: string }[]}
 */
export function rawPrompt(api, { prompt, systemPrompt = '', prefill = '', instruct = true, quietToLoud = false }, { macroContext, powerUser }) {
    const name1 = String(macroContext.name1 ?? '');
    const name2 = String(macroContext.name2 ?? '');
    const severalPresent = Boolean(macroContext.severalPresent);
    const preset = powerUser.instruct ?? {};
    // A template that writes plain lines gets upstream's instruct-off format, same as no template.
    const templated = api !== 'openai' && api !== 'novel' && instruct && !writesPlainLines(preset);
    const substitute = (/** @type {string} */ text) => substituteNames(text ?? '', macroContext);

    const given = typeof prompt === 'string' ? [{ role: 'user', content: prompt.trim() }] : prompt;
    if (given.length === 0 && !systemPrompt) throw new Error('No messages provided');
    const filledPrefill = substitute(prefill);

    const messages = given.map((message) => {
        const name = message.role === 'user' ? (message.name ?? name1) : message.role === 'assistant' ? (message.name ?? name2) : (message.name ?? '');
        const prefix = templated || api === 'openai' ? '' : (name ? `${name}: ` : '');
        const content = prefix + substitute(message.content);
        return {
            role: message.role,
            content: templated
                ? formatInstructModeChat(name, content, message.role === 'user', message.role === 'system', severalPresent, undefined, name1, name2, undefined, preset, macroContext)
                : content,
        };
    });

    if (systemPrompt) {
        let system = substitute(systemPrompt);
        system = templated ? formatInstructModeStoryString(system, preset, { name1, name2, macroContext }) : system.trim();
        if (templated && system.length > 0 && !system.endsWith('\n') && storyStringEndsLine(preset)) system += '\n';
        messages.unshift({ role: 'system', content: system });
    }

    if (api === 'openai') {
        if (filledPrefill) messages.push({ role: 'assistant', content: filledPrefill });
        return messages;
    }

    let text = messages.map(message => message.content).join(templated ? '' : '\n');
    if (api === 'novel') text = novelInstruction(text);
    return text + (templated
        ? formatInstructModePrompt(name2, false, filledPrefill, name1, name2, true, quietToLoud, severalPresent, preset, macroContext)
        : `\n${filledPrefill}`);
}
