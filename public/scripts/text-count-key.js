import { getStringHash } from './hash-utils.js';

/**
 * What a count of a text is known by, on the server and in the page: the text's hash with its line breaks as `\n`, as an
 * editor holds them
 * @param {string} text
 * @returns {string}
 */
export function textCountKey(text) {
    return String(getStringHash(String(text ?? '').replace(/\r\n?/g, '\n')));
}
