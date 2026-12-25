import { THEME_FIELDS } from '../public/scripts/theme-fields.js';
import { presetsGivingFor } from './settings-reads.js';

export const ITEMIZED_PROMPT_FLAG = 'has_itemized_prompt';

/**
 * Counts for the prompt that was actually sent. Never includes prompt text or sampler settings.
 * @param {{ itemize: () => Promise<any>, promptManagerParts?: () => { parts: { identifier: string, tokens: number }[], overridden: string[] } }} built
 */
export async function promptSummaryOf(built) {
    const { total, tokenizer } = await built.itemize();
    const manager = built.promptManagerParts?.();
    return {
        itemization: { total, tokenizer },
        prompt_manager: manager ? {
            parts: manager.parts.map(({ identifier, tokens }) => ({ identifier, tokens })),
            overridden: manager.overridden,
        } : null,
    };
}

/**
 * @typedef {object} PromptItemization
 * @property {string} api
 * @property {string|null} preset names of the presets that supplied the prompt's settings, closest first
 * @property {Record<string, unknown>} sampler_config request parameters as sent, minus the prompt
 * @property {object|null} tokenizer `describeTokenizer()` of the counter
 * @property {number} max_context
 * @property {number} padding
 * @property {string|object[]} rawPrompt
 * @property {number} messages_count
 * @property {number} examples_count
 * @property {number} total
 * @property {PromptPart[]} parts in order of first appearance; none empty
 * @property {LeftOutPart[]} [left_out] what would have been sent, but the context template has no place for; absent if
 *   nothing
 */

/**
 * @typedef {{ part: PromptPartName, count: number }} LeftOutPart `count`: how many texts of that part
 */

/**
 * @typedef {'main'|'system_prompt'|'story_string'|'description'|'personality'|'scenario'|'persona'|'world_info'
 *   |'examples'|'chat_start'|'chat_history'|'injections'|'post_history'|'auxiliary'|'nudge'|'impersonate'
 *   |'extensions'|'summary'|'authors_note'|'smart_context'|'chat_vectors'|'data_bank_vectors'|'bias'|'other_prompts'} PromptPartName
 */

/**
 * @typedef {object} PromptPart
 * @property {PromptPartName} part
 * @property {number} tokens
 */

/**
 * @param {[PromptPartName, number][]} counted in prompt order; a part may repeat
 * @returns {PromptPart[]}
 */
export function promptParts(counted) {
    /** @type {Map<PromptPartName, number>} */
    const parts = new Map();
    for (const [part, tokens] of counted) parts.set(part, (parts.get(part) ?? 0) + (Number(tokens) || 0));
    return [...parts].filter(([, tokens]) => tokens > 0).map(([part, tokens]) => ({ part, tokens }));
}

/**
 * `PromptItemization.preset`: names of the presets active in `context` that set anything at or under `paths`,
 * excluding the theme preset.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./settings-reads.js').SettingsContext} context
 * @param {string[]} paths
 * @returns {string|null}
 */
export function presetNamesOf(directories, context, paths) {
    const names = presetsGivingFor(directories, context, paths, THEME_FIELDS.map(field => `power_user.${field}`));
    return names.length > 0 ? names.join(', ') : null;
}

/**
 * @param {() => Promise<PromptItemization>} itemize
 * @returns {Promise<PromptItemization>}
 */
export function startItemizing(itemize) {
    const itemization = itemize();
    itemization.catch(() => {});
    return itemization;
}

/**
 * @param {Record<string, unknown>|null|undefined} params
 * @param {string[]} promptKeys
 * @returns {Record<string, unknown>}
 */
export function samplerConfigOf(params, promptKeys) {
    const config = { ...(params ?? {}) };
    for (const key of promptKeys) delete config[key];
    return config;
}
