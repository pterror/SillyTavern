/**
 * Name macros are `{{char}}`, `{{user}}` and `{{group}}`, case-insensitive, with optional whitespace inside the braces.
 * This module treats every other `{{…}}` as plain text.
 * @typedef {'char' | 'user' | 'group'} NameMacro
 * @typedef {{ user: string, char: string, group: string }} Names Value by name macro.
 */

const NAME_MACRO = /\{\{\s*(char|user|group)\s*\}\}/gi;
const ORIGINAL = /\{\{\s*original\s*\}\}/gi;

/**
 * @param {string} source Whole macro as written, e.g. `{{ User }}`.
 * @returns {NameMacro | null} Null if not a name macro.
 */
export function nameMacroOf(source) {
    const match = /^\{\{\s*(char|user|group)\s*\}\}$/i.exec(source);
    return match ? /** @type {NameMacro} */ (match[1].toLowerCase()) : null;
}

/**
 * @param {string} text
 * @returns {{ start: number, end: number }[]} Name macro spans in order; `end` is exclusive.
 */
export function nameMacroSpans(text) {
    return [...text.matchAll(NAME_MACRO)].map(match => ({ start: /** @type {number} */ (match.index), end: /** @type {number} */ (match.index) + match[0].length }));
}

/**
 * @param {string} text
 * @returns {string[]} Name macro sources as written.
 */
export function nameMacrosIn(text) {
    return nameMacroSpans(text).map(({ start, end }) => text.slice(start, end));
}

/**
 * @param {string} text
 * @param {Names} names
 * @returns {string}
 */
export function substituteNames(text, names) {
    return text.replace(NAME_MACRO, (_, name) => names[/** @type {NameMacro} */ (name.toLowerCase())] ?? '');
}

/**
 * @param {string} text
 * @param {(source: string) => string | null | undefined} valueOf Value by macro source; null or undefined leaves the
 *   macro unchanged.
 * @returns {string}
 */
export function withNameValues(text, valueOf) {
    return text.replace(NAME_MACRO, source => valueOf(source) ?? source);
}

/**
 * For a card's system prompt or post-history instructions overriding the global one: replaces the first `{{original}}`
 * with `original` and removes the rest.
 * @param {string} text
 * @param {string} original
 * @returns {string}
 */
export function withOriginal(text, original) {
    let placed = false;
    return text.replace(ORIGINAL, () => {
        if (placed) return '';
        placed = true;
        return original;
    });
}
