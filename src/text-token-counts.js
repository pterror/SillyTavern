import { readSettingsFor } from './settings-reads.js';
import { personaOf } from './persona-records.js';
import { playedAt } from './played.js';
import { userStore } from './user-stores.js';
import { countWithConnection } from './connection-counts.js';
import { textCountKey } from '../public/scripts/text-count-key.js';

/**
 * Token counts by `textCountKey`, using the selected connection's tokenizer.
 * @typedef {object} TextCounts
 * @property {Record<string, number>} counts
 * @property {object|null} tokenizer
 * @property {string} key tokenizer `countingKey`
 * @property {object[]} [warnings]
 */

/** Settings roots whose texts appear in page text boxes; every string under them is counted. */
const SETTINGS_TEXT_ROOTS = Object.freeze([
    'power_user.context',
    'power_user.instruct',
    'power_user.sysprompt',
    'power_user.reasoning',
    'power_user.user_prompt_bias',
    'nai_settings.preamble',
    'extension_settings.note',
    'extension_settings.cfg',
]);

/** Chat metadata keys shown in text boxes. */
const CHAT_TEXT_KEYS = Object.freeze([
    'note_prompt',
    'cfg_negative_prompt',
    'cfg_positive_prompt',
    'scenario',
    'mes_example',
    'system_prompt',
]);

/**
 * @param {unknown} value
 * @param {string[]} into
 * @returns {string[]}
 */
function textsIn(value, into = []) {
    if (typeof value === 'string') into.push(value);
    else if (Array.isArray(value)) value.forEach(item => textsIn(item, into));
    else if (value && typeof value === 'object') Object.values(value).forEach(item => textsIn(item, into));
    return into;
}

/**
 * Text-box settings texts.
 * @param {Record<string, any>} settings as stored
 * @returns {string[]}
 */
function settingsTexts(settings) {
    const read = (/** @type {string} */ path) => path.split('.').reduce((at, key) => at?.[key], settings);
    const prompts = Array.isArray(settings.oai_settings?.prompts) ? settings.oai_settings.prompts.map((/** @type {any} */ prompt) => prompt?.content) : [];
    return [...SETTINGS_TEXT_ROOTS.flatMap(path => textsIn(read(path))), ...textsIn(prompts)];
}

/**
 * @param {Record<string, any> | null | undefined} metadata
 * @returns {string[]}
 */
export function chatTexts(metadata) {
    return CHAT_TEXT_KEYS.map(key => metadata?.[key]).filter(text => typeof text === 'string');
}

/**
 * Counts `texts` with the selected connection's tokenizer, keyed by `textCountKey`; empty strings are skipped.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./settings-reads.js').SettingsContext} settingsContext
 * @param {string[]} texts
 * @returns {Promise<TextCounts|null>} null if nothing to count or no connection
 */
export async function textCounts(directories, settingsContext, texts) {
    const counted = [...new Set(texts.filter(text => text !== ''))];
    if (counted.length === 0) return null;
    const answer = await countWithConnection(directories, settingsContext, counted);
    if (!answer) return null;
    return {
        counts: Object.fromEntries(counted.map((text, i) => [textCountKey(text), answer.counts[i]])),
        tokenizer: answer.tokenizer,
        key: answer.key,
        ...(answer.warnings ? { warnings: answer.warnings } : {}),
    };
}

/**
 * `textCounts` of the text boxes' settings and the description of whom the user plays there, plus `more`.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./settings-reads.js').SettingsContext & { session?: string | null, device?: string | null }} settingsContext
 * @param {string[]} [more] e.g. the open chat's texts
 * @returns {Promise<TextCounts|null>}
 */
export async function shownTextCounts(directories, settingsContext, more = []) {
    const roots = [...new Set([...SETTINGS_TEXT_ROOTS.map(path => path.split('.')[0]), 'oai_settings'])];
    const { character, point, session, device = null } = settingsContext;
    const { id } = await playedAt(directories, { character, point, tab: session ? { actsFor: session, device } : null });
    const persona = id === null ? null : await personaOf((await userStore(directories)).lib, id);
    return textCounts(directories, settingsContext, [...settingsTexts(readSettingsFor(directories, settingsContext, roots)), ...(persona ? [persona.description] : []), ...more]);
}
