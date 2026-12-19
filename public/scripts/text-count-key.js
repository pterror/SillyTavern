import { getStringHash } from './hash-utils.js';

/**
 * Count key shared by server and page: hash of `text` with line breaks normalized to `\n`, as editors hold them.
 * @param {string} text
 * @returns {string}
 */
export function textCountKey(text) {
    return String(getStringHash(String(text ?? '').replace(/\r\n?/g, '\n')));
}
