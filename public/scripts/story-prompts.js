import { GLOBAL_PROMPT_ORDER_ID } from './prompt-manager-defaults.js';

/**
 * One entry of a context template's prompt list: literal text (`content`), or a marker standing for a part of the
 * prompt, sent between `prefix` and `suffix`. It is sent while its condition holds; a condition's `empty` names a
 * marker by its identifier.
 * @typedef {object} StoryPrompt
 * @property {string} identifier
 * @property {string} name
 * @property {boolean} [marker]
 * @property {string} [content]
 * @property {string} [prefix]
 * @property {string} [suffix]
 * @property {import('../../src/prompt/model.js').Condition} [when]
 */

/**
 * @typedef {{ identifier: string, enabled: boolean }} StoryPromptOrderEntry
 * @typedef {{ character_id: number | string, order: StoryPromptOrderEntry[] }} StoryPromptOrder
 */

const STORY_MARKERS = Object.freeze({
    main: 'System Prompt',
    worldInfoBefore: 'World Info (before)',
    worldInfoAfter: 'World Info (after)',
    charDescription: 'Char Description',
    charPersonality: 'Char Personality',
    scenario: 'Scenario',
    personaDescription: 'Persona Description',
    anchorBefore: 'Extension Prompts (before)',
    anchorAfter: 'Extension Prompts (after)',
    dialogueExamples: 'Chat Examples',
    dialogueExamplesRaw: 'Chat Examples (unformatted)',
});

/**
 * @param {string} identifier
 * @param {string} [prefix]
 * @param {string} [suffix]
 * @param {import('../../src/prompt/model.js').Condition} [when]
 * @returns {StoryPrompt}
 */
export function storyMarker(identifier, prefix = '', suffix = '', when = undefined) {
    const marker = { identifier, name: STORY_MARKERS[/** @type {keyof typeof STORY_MARKERS} */ (identifier)], marker: true, prefix, suffix };
    return when ? { ...marker, when } : marker;
}

/**
 * @param {StoryPrompt[]} prompts
 * @returns {StoryPromptOrder[]}
 */
export function storyPromptOrderOf(prompts) {
    return [{ character_id: GLOBAL_PROMPT_ORDER_ID, order: prompts.map(prompt => ({ identifier: prompt.identifier, enabled: true })) }];
}

/**
 * The enabled entries of the global order that name a prompt, in order.
 * @param {StoryPrompt[] | undefined} prompts
 * @param {StoryPromptOrder[] | undefined} promptOrder
 * @returns {StoryPrompt[]}
 */
export function storyPromptsInOrder(prompts, promptOrder) {
    const order = (Array.isArray(promptOrder) ? promptOrder : []).find(list => String(list.character_id) === String(GLOBAL_PROMPT_ORDER_ID))?.order ?? [];
    const byId = new Map((Array.isArray(prompts) ? prompts : []).map(prompt => [prompt.identifier, prompt]));
    return order.filter(entry => entry.enabled).map(entry => byId.get(entry.identifier)).filter(prompt => prompt !== undefined);
}

/** @returns {{ prompts: StoryPrompt[], prompt_order: StoryPromptOrder[] }} the app's own list, before a context template is chosen */
export function defaultStoryPrompts() {
    const filled = (/** @type {string} */ identifier, /** @type {string} */ prefix) => storyMarker(identifier, prefix, '\n', { not: { empty: identifier } });
    const prompts = [
        filled('main', ''),
        filled('charDescription', ''),
        filled('charPersonality', '{{char}}\'s personality: '),
        filled('scenario', 'Scenario: '),
        filled('personaDescription', ''),
    ];
    return { prompts, prompt_order: storyPromptOrderOf(prompts) };
}
