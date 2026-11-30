/**
 * The macros that stand for names: `{{char}}`, `{{user}}` and `{{group}}`, in any letter case and with spaces inside the
 * braces. Every other `{{…}}` is text.
 * @typedef {'char' | 'user' | 'group'} NameMacro
 * @typedef {{ user: string, char: string, group: string }} Names what each name macro stands for
 */

const NAME_MACRO = /\{\{\s*(char|user|group)\s*\}\}/gi;
const ORIGINAL = /\{\{\s*original\s*\}\}/gi;

/**
 * @param {string} source a whole macro, as written
 * @returns {NameMacro | null} the name it stands for; none when it isn't a name macro
 */
export function nameMacroOf(source) {
    const match = /^\{\{\s*(char|user|group)\s*\}\}$/i.exec(source);
    return match ? /** @type {NameMacro} */ (match[1].toLowerCase()) : null;
}

/**
 * @param {string} text
 * @returns {{ start: number, end: number }[]} where each name macro starts and ends in the text, in order
 */
export function nameMacroSpans(text) {
    return [...text.matchAll(NAME_MACRO)].map(match => ({ start: /** @type {number} */ (match.index), end: /** @type {number} */ (match.index) + match[0].length }));
}

/**
 * @param {string} text
 * @returns {string[]} the name macros in the text, as written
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
 * @param {(source: string) => string | null | undefined} valueOf a name macro's value, by the macro as written; the
 *   macro stays as written when it has none
 * @returns {string}
 */
export function withNameValues(text, valueOf) {
    return text.replace(NAME_MACRO, source => valueOf(source) ?? source);
}

/**
 * A card's system prompt or post-history instructions, which replace the global one: `{{original}}` in it is the global
 * one, at its first place only; any other is removed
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
