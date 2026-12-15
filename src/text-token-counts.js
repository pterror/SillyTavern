import { readSettingsFor } from './settings-reads.js';
import { personaRecordsOf } from './persona-records.js';
import { countWithConnection } from './connection-counts.js';
import { textCountKey } from '../public/scripts/text-count-key.js';

/**
 * Counts of texts by their `textCountKey`, as the chosen connection counts them.
 * @typedef {object} TextCounts
 * @property {Record<string, number>} counts
 * @property {object|null} tokenizer
 * @property {string} key the `countingKey` of the tokenizer that counted them
 * @property {object[]} [warnings]
 */

/** The settings holding texts the page shows in its text boxes: every text under them is counted */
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

/** The chat's own texts the page shows in text boxes, by their metadata keys */
const CHAT_TEXT_KEYS = Object.freeze([
    'note_prompt',
    'cfg_negative_prompt',
    'cfg_positive_prompt',
    'scenario',
    'mes_example',
    'system_prompt',
]);

/** A group's texts the page shows in text boxes */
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
 * The texts of settings the page shows in its text boxes, and the description of the persona in use
 * @param {Record<string, any>} settings as stored
 * @param {Readonly<Record<string, { description?: unknown }>>} personas the person's, by avatar (`personaRecordsOf`)
 * @returns {string[]}
 */
export function settingsTexts(settings, personas) {
    const read = (/** @type {string} */ path) => path.split('.').reduce((at, key) => at?.[key], settings);
    const persona = typeof settings.persona === 'string' && Object.hasOwn(personas, settings.persona) ? personas[settings.persona]?.description : undefined;
    const prompts = Array.isArray(settings.oai_settings?.prompts) ? settings.oai_settings.prompts.map((/** @type {any} */ prompt) => prompt?.content) : [];
    return [...SETTINGS_TEXT_ROOTS.flatMap(path => textsIn(read(path))), ...textsIn(prompts), ...(typeof persona === 'string' ? [persona] : [])];
}

/**
 * The texts of a chat's metadata the page shows in its text boxes
 * @param {Record<string, any> | null | undefined} metadata
 * @returns {string[]}
 */
export function chatTexts(metadata) {
    return CHAT_TEXT_KEYS.map(key => metadata?.[key]).filter(text => typeof text === 'string');
}

/**
 * The texts of a group the page shows in its text boxes
 * @param {Record<string, any> | null | undefined} group
 * @returns {string[]}
 */
export function groupTexts(group) {
    return GROUP_TEXT_FIELDS.map(key => group?.[key]).filter(text => typeof text === 'string');
}

/**
 * Counts texts as the chosen connection counts them, by their keys; an empty text needs no count.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./settings-reads.js').SettingsContext} settingsContext
 * @param {string[]} texts
 * @returns {Promise<TextCounts|null>} null when there is nothing to count or no connection to count with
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
 * Counts of the settings texts the page shows, as the settings stored in a context make them
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./settings-reads.js').SettingsContext} settingsContext
 * @param {string[]} [more] other texts shown with them, as an open chat's
 * @returns {Promise<TextCounts|null>}
 */
export async function shownTextCounts(directories, settingsContext, more = []) {
    const roots = [...new Set([...SETTINGS_TEXT_ROOTS.map(path => path.split('.')[0]), 'persona', 'power_user', 'oai_settings'])];
    const settings = readSettingsFor(directories, settingsContext, roots);
    return textCounts(directories, settingsContext, [...settingsTexts(settings, personaRecordsOf(directories)), ...more]);
}
