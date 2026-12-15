import { substituteNames } from './name-substitution.js';
import { formatInstructModeChat, formatInstructModePrompt, formatInstructModeStoryString, writesPlainLines, storyStringEndsLine } from './instruct-template-format.js';

/**
 * @typedef {object} RawPromptInput
 * @property {string | { role: string, content: string, name?: string }[]} prompt The text, or messages, to answer.
 * @property {string} [systemPrompt]
 * @property {string} [prefill] How the reply starts.
 * @property {boolean} [instruct] False to leave out the template: plain `Name: text` lines.
 * @property {boolean} [quietToLoud] The reply is the character's, not the system's.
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
 * The prompt for a reply to given text, not to a chat: messages for chat completion, one text otherwise.
 * @param {string} api The connection's kind (its `main_api`).
 * @param {RawPromptInput} input
 * @param {{ macroContext: import('./name-substitution.js').NameContext, powerUser: Record<string, any> }} context
 * @returns {string | { role: string, content: string }[]}
 */
export function rawPrompt(api, { prompt, systemPrompt = '', prefill = '', instruct = true, quietToLoud = false }, { macroContext, powerUser }) {
    const name1 = String(macroContext.name1 ?? '');
    const name2 = String(macroContext.name2 ?? '');
    const isGroup = Boolean(macroContext.isGroup);
    const preset = powerUser.instruct ?? {};
    // A template writing plain lines writes upstream's instruct-off lines, as without one.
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
                ? formatInstructModeChat(name, content, message.role === 'user', message.role === 'system', isGroup, undefined, name1, name2, undefined, preset, macroContext)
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
        ? formatInstructModePrompt(name2, false, filledPrefill, name1, name2, true, quietToLoud, isGroup, preset, macroContext)
        : `\n${filledPrefill}`);
}
