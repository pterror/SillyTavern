/**
 * A context template prompt entry: literal `content`, or a marker for a prompt part wrapped in `prefix`/`suffix`.
 * Sent only while `when` holds; a condition's `empty` refers to a marker by identifier.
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
 */

const STORY_MARKERS = Object.freeze({
    system_prompt: 'System Prompt',
    world_info_before: 'World Info (before)',
    world_info_after: 'World Info (after)',
    char_description: 'Char Description',
    char_personality: 'Char Personality',
    scenario: 'Scenario',
    persona_description: 'Persona Description',
    extension_prompts_before: 'Extension Prompts (before)',
    extension_prompts_after: 'Extension Prompts (after)',
    chat_examples: 'Chat Examples',
    chat_examples_raw: 'Chat Examples (unformatted)',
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
 * @returns {StoryPromptOrderEntry[]}
 */
export function storyPromptOrderOf(prompts) {
    return prompts.map(prompt => ({ identifier: prompt.identifier, enabled: true }));
}

/**
 * Returns the prompts of enabled order entries, in order; entries naming no prompt are skipped.
 * @param {StoryPrompt[] | undefined} prompts
 * @param {StoryPromptOrderEntry[] | undefined} promptOrder
 * @returns {StoryPrompt[]}
 */
export function storyPromptsInOrder(prompts, promptOrder) {
    const order = Array.isArray(promptOrder) ? promptOrder : [];
    const byId = new Map((Array.isArray(prompts) ? prompts : []).map(prompt => [prompt.identifier, prompt]));
    return order.filter(entry => entry.enabled).map(entry => byId.get(entry.identifier)).filter(prompt => prompt !== undefined);
}
