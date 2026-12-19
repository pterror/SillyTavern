import { CHAT_PROMPTS } from './settings.js';

export const GLOBAL_PROMPT_ORDER_ID = 100001;

/** Copy of the `chat/prompts` schema default; callers may mutate it. */
export const chatCompletionDefaultPrompts = { prompts: structuredClone(CHAT_PROMPTS.schema.default) };

export const promptManagerDefaultPromptOrder = [
    {
        'identifier': 'system_prompt',
        'enabled': true,
    },
    {
        'identifier': 'world_info_before',
        'enabled': true,
    },
    {
        'identifier': 'persona_description',
        'enabled': true,
    },
    {
        'identifier': 'char_description',
        'enabled': true,
    },
    {
        'identifier': 'char_personality',
        'enabled': true,
    },
    {
        'identifier': 'scenario',
        'enabled': true,
    },
    {
        'identifier': 'enhance_definitions',
        'enabled': false,
    },
    {
        'identifier': 'auxiliary_prompt',
        'enabled': true,
    },
    {
        'identifier': 'world_info_after',
        'enabled': true,
    },
    {
        'identifier': 'chat_examples',
        'enabled': true,
    },
    {
        'identifier': 'chat_history',
        'enabled': true,
    },
    {
        'identifier': 'post_history_instructions',
        'enabled': true,
    },
];

/**
 * @param {object[] | undefined} prompts
 * @returns {object[]}
 */
export function promptsWithDefaults(prompts) {
    if (!Array.isArray(prompts) || prompts.length === 0) return structuredClone(chatCompletionDefaultPrompts.prompts);
    const missing = chatCompletionDefaultPrompts.prompts.filter(d => !prompts.some(p => p?.identifier === d.identifier));
    return [...prompts, ...structuredClone(missing)];
}

/**
 * @param {{ identifier: string, enabled: boolean }[] | undefined} promptOrder
 * @returns {{ identifier: string, enabled: boolean }[]} `promptOrder`, or a copy of the default order if it is empty
 */
export function promptOrderWithDefault(promptOrder) {
    return Array.isArray(promptOrder) && promptOrder.length > 0 ? promptOrder : structuredClone(promptManagerDefaultPromptOrder);
}

/**
 * Returns `prompts` with the `system_prompt` and `post_history_instructions` contents taken from `sysprompt`, or ''
 * when `sysprompt.enabled` is false.
 * @param {Record<string, any>[]} prompts
 * @param {{ enabled?: boolean, content?: string, post_history?: string } | undefined} sysprompt
 * @returns {Record<string, any>[]}
 */
export function withSystemPrompt(prompts, sysprompt) {
    const on = Boolean(sysprompt?.enabled);
    /** @type {Record<string, string>} */
    const texts = { system_prompt: on ? sysprompt?.content ?? '' : '', post_history_instructions: on ? sysprompt?.post_history ?? '' : '' };
    return prompts.map(prompt => (Object.hasOwn(texts, prompt.identifier) ? { ...prompt, content: texts[prompt.identifier] } : prompt));
}
