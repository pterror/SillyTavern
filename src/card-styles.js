/**
 * The styles that a card's creator's notes give the whole app.
 */
import css from '@adobe/css-tools';

// Code comes first, as a `<style>` shown in it is text.
const STYLE_OR_CODE = /(?:^|\n) {0,3}(`{3,}|~{3,})[^\n]*\n(?:[\s\S]*?\n {0,3}\1|[\s\S]*$)|(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\2(?!`)|<style(?:\s[^>]*)?>([\s\S]*?)<\/style\s*>/gi;
const LOADS_FROM_ELSEWHERE = /:\/\/|url\(\s*["']?\/\//i;

/**
 * Classes a card writes are `custom-…` wherever its texts are drawn, so that its rules don't meet the app's own.
 * @param {string} selector
 */
const prefixed = selector => selector.replace(/\.(-?[_a-zA-Z][\w-]*)/g, (match, name) => (name.startsWith('custom-') ? match : `.custom-${name}`));

/**
 * @param {string} text
 * @param {boolean} mediaAllowed
 * @returns {string} '' for what doesn't parse
 */
function appWide(text, mediaAllowed) {
    /** @param {any} rule */
    const hold = rule => {
        if (Array.isArray(rule.selectors)) rule.selectors = rule.selectors.map(prefixed);
        if (!mediaAllowed && Array.isArray(rule.declarations)) {
            rule.declarations = rule.declarations.filter((/** @type {any} */ { value }) => !LOADS_FROM_ELSEWHERE.test(String(value ?? '')));
        }
        if (Array.isArray(rule.rules)) {
            rule.rules = rule.rules.filter((/** @type {any} */ { type }) => type !== 'import');
            rule.rules.forEach(hold);
        }
    };
    try {
        const sheet = css.parse(text);
        hold(sheet.stylesheet);
        return css.stringify(sheet);
    } catch {
        return '';
    }
}

/**
 * @param {string} notes
 * @param {{ mediaAllowed: boolean }} options `mediaAllowed`: whether pictures and fonts of other sites may load; sheets of
 *   other sites never do
 * @returns {string} what the `<style>` in the notes say, as CSS
 */
export function stylesOfNotes(notes, { mediaAllowed }) {
    return [...notes.matchAll(STYLE_OR_CODE)]
        .map(([, , , style]) => (style === undefined ? '' : appWide(style, mediaAllowed)))
        .filter(style => style !== '')
        .join('\n');
}
