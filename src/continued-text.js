/**
 * Base text a continuation is appended to: `text` plus `postfix`, unless `text` already ends with a space
 * (matches upstream).
 * @param {string} text Text of the message being continued
 * @param {string} postfix Chat completion continue postfix; '' for other APIs
 * @returns {string}
 */
export function continuedText(text, postfix) {
    return postfix && !text.endsWith(' ') ? text + postfix : text;
}
