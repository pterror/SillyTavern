import { schemaOf } from './setting-schemas.js';

export const GLOBAL_PROMPT_ORDER_ID = 100001;

/** The chat completion prompts' defaults, the setting's (`chat/prompts`); a copy the page may change. */
export const chatCompletionDefaultPrompts = { prompts: structuredClone(schemaOf('chat/prompts')?.default) };

export const promptManagerDefaultPromptOrder = [
    {
        'identifier': 'main',
        'enabled': true,
    },
    {
        'identifier': 'worldInfoBefore',
        'enabled': true,
    },
    {
        'identifier': 'personaDescription',
        'enabled': true,
    },
    {
        'identifier': 'charDescription',
        'enabled': true,
    },
    {
        'identifier': 'charPersonality',
        'enabled': true,
    },
    {
        'identifier': 'scenario',
        'enabled': true,
    },
    {
        'identifier': 'enhanceDefinitions',
        'enabled': false,
    },
    {
        'identifier': 'nsfw',
        'enabled': true,
    },
    {
        'identifier': 'worldInfoAfter',
        'enabled': true,
    },
    {
        'identifier': 'dialogueExamples',
        'enabled': true,
    },
    {
        'identifier': 'chatHistory',
        'enabled': true,
    },
    {
        'identifier': 'jailbreak',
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
 * @param {{ character_id: number | string, order: { identifier: string, enabled: boolean }[] }[] | undefined} promptOrders
 * @param {number | string} characterId
 */
export function promptOrdersWithDefault(promptOrders, characterId) {
    const orders = Array.isArray(promptOrders) ? promptOrders : [];
    const own = orders.find(list => String(list.character_id) === String(characterId));
    if (own && Array.isArray(own.order) && own.order.length > 0) return orders;
    return [...orders.filter(list => list !== own), { character_id: characterId, order: structuredClone(promptManagerDefaultPromptOrder) }];
}

/**
 * The prompt list with the system prompt's texts at its `main` and `jailbreak` markers: none while it is off.
 * @param {Record<string, any>[]} prompts
 * @param {{ enabled?: boolean, content?: string, post_history?: string } | undefined} sysprompt
 * @returns {Record<string, any>[]}
 */
export function withSystemPrompt(prompts, sysprompt) {
    const on = Boolean(sysprompt?.enabled);
    /** @type {Record<string, string>} */
    const texts = { main: on ? sysprompt?.content ?? '' : '', jailbreak: on ? sysprompt?.post_history ?? '' : '' };
    return prompts.map(prompt => (Object.hasOwn(texts, prompt.identifier) ? { ...prompt, content: texts[prompt.identifier] } : prompt));
}
