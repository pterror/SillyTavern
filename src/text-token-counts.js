import { readSettingsFor } from './settings-reads.js';
import { personaRecordsOf } from './persona-records.js';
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

/** Group fields shown in text boxes. */
const GROUP_TEXT_FIELDS = Object.freeze(['generation_mode_join_prefix', 'generation_mode_join_suffix']);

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
 * Text-box settings texts plus the active persona's description.
 * @param {Record<string, any>} settings as stored
 * @param {Readonly<Record<string, { description?: unknown }>>} personas by avatar (`personaRecordsOf`)
 * @returns {string[]}
 */
export function settingsTexts(settings, personas) {
    const read = (/** @type {string} */ path) => path.split('.').reduce((at, key) => at?.[key], settings);
    const persona = typeof settings.persona === 'string' && Object.hasOwn(personas, settings.persona) ? personas[settings.persona]?.description : undefined;
    const prompts = Array.isArray(settings.oai_settings?.prompts) ? settings.oai_settings.prompts.map((/** @type {any} */ prompt) => prompt?.content) : [];
    return [...SETTINGS_TEXT_ROOTS.flatMap(path => textsIn(read(path))), ...textsIn(prompts), ...(typeof persona === 'string' ? [persona] : [])];
}

/**
 * @param {Record<string, any> | null | undefined} metadata
 * @returns {string[]}
 */
export function chatTexts(metadata) {
    return CHAT_TEXT_KEYS.map(key => metadata?.[key]).filter(text => typeof text === 'string');
}

/**
 * @param {Record<string, any> | null | undefined} group
 * @returns {string[]}
 */
export function groupTexts(group) {
    return GROUP_TEXT_FIELDS.map(key => group?.[key]).filter(text => typeof text === 'string');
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
 * `textCounts` of `settingsTexts` for the context, plus `more`.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./settings-reads.js').SettingsContext} settingsContext
 * @param {string[]} [more] e.g. the open chat's texts
 * @returns {Promise<TextCounts|null>}
 */
export async function shownTextCounts(directories, settingsContext, more = []) {
    const roots = [...new Set([...SETTINGS_TEXT_ROOTS.map(path => path.split('.')[0]), 'persona', 'power_user', 'oai_settings'])];
    const settings = readSettingsFor(directories, settingsContext, roots);
    return textCounts(directories, settingsContext, [...settingsTexts(settings, personaRecordsOf(directories)), ...more]);
}
