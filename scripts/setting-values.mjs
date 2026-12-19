// The setting values stored in upstream's forms, as the app's own (public/scripts/upstream-values.js), for the one-off
// converters: convert-setting-values.mjs, and convert-settings-statements.mjs, which converts the former format to them.
import { CONVERTED_SETTINGS, valueFromUpstream, valueToUpstream } from '../public/scripts/upstream-values.js';
import { CONNECTION_TYPE, TOKENIZER } from '../public/scripts/settings.js';
import { tokenizers } from '../src/tokenizer-ids.js';
import { singleOf } from '../src/settings-cascade.js';

/** @typedef {import('../src/settings-cascade.js').Statement} Statement */

/** Each tokenizer's id, upstream's and the app's own (1000 and up), as its name, the id's key lowercased. */
const TOKENIZER_NAMES = new Map(Object.entries(tokenizers).map(([key, id]) => [id, key.toLowerCase()]));

/** The connection types renamed from upstream's source names. */
const RENAMED_TYPES = Object.freeze({ makersuite: 'google_ai_studio', ooba: 'text_generation_webui' });

/** The settings a value of which may be in a former form. */
const NAMES = new Set([...CONVERTED_SETTINGS, CONNECTION_TYPE.name]);

/**
 * A setting's value in the app's form; one in it already is kept.
 * @param {string} name
 * @param {unknown} value
 * @returns {unknown}
 */
export function valueNow(name, value) {
    if (name === TOKENIZER.name && (typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value)))) return TOKENIZER_NAMES.get(Number(value)) ?? value;
    if (name === CONNECTION_TYPE.name && typeof value === 'string' && Object.hasOwn(RENAMED_TYPES, value)) return RENAMED_TYPES[/** @type {keyof typeof RENAMED_TYPES} */ (value)];
    return valueFromUpstream(name, value);
}

/** @param {unknown} value */
const shown = value => {
    const text = JSON.stringify(value);
    return text === undefined || text.length <= 60 ? String(text) : `${Array.isArray(value) ? `a list of ${value.length}` : 'a value'}`;
};

/**
 * A list with each value of a setting stated alone in the app's form; the same list when none changes.
 * @param {unknown} list
 * @param {(line: string) => void} tell gets each value changed, as `setting: old -> new`
 * @returns {unknown}
 */
export function withValuesNow(list, tell) {
    if (!Array.isArray(list)) return list;
    let more = false;
    const out = list.map((/** @type {Statement} */ statement) => {
        const name = singleOf(statement);
        if (name === undefined || !NAMES.has(name)) return statement;
        const value = valueNow(name, statement.value);
        if (JSON.stringify(value) === JSON.stringify(statement.value)) return statement;
        more = true;
        tell(`${name}: ${shown(statement.value)} -> ${shown(value)}`);
        return { ...statement, value };
    });
    return more ? out : list;
}

/**
 * A setting's value in upstream's form, from the app's.
 * @param {string} name
 * @param {unknown} value
 */
export const valueBefore = (name, value) => (NAMES.has(name) ? valueToUpstream(name, value) : value);
