import { afterEach, beforeEach, jest } from '@jest/globals';
import { format } from 'node:util';
import { buildEnv } from '../../src/macro-substitution.js';

/**
 * The chat a test's macros run in: its metadata (the chat id hash pick seeds from), fresh for each test.
 */
export const macroState = {
    /** @type {Record<string, any>} */
    chatMetadata: {},
};

beforeEach(() => {
    macroState.chatMetadata = {};
    for (const level of /** @type {const} */ (['log', 'debug', 'info', 'warn', 'error'])) {
        jest.spyOn(console, level).mockImplementation(() => {});
    }
});
afterEach(() => jest.restoreAllMocks());

/**
 * @typedef {object} RawEnv
 * @property {string} content
 * @property {string} [name1Override]
 * @property {string} [name2Override]
 * @property {string} [groupOverride]
 * @property {string} [original]
 * @property {boolean} [replaceCharacterCard]
 * @property {Record<string, any> | null} [dynamicMacros]
 * @property {(value: string) => string} [postProcessFn]
 */

/**
 * The macro env of the chat in macroState, built as the server builds it.
 * @param {RawEnv} raw
 */
export function buildFromRawEnv(raw) {
    return buildEnv(raw.content, {
        name1: raw.name1Override,
        name2: raw.name2Override,
        group: raw.groupOverride,
        original: raw.original,
        replaceCharacterCard: raw.replaceCharacterCard ?? false,
        dynamicMacros: raw.dynamicMacros ?? undefined,
        postProcessFn: raw.postProcessFn,
        chatMetadata: macroState.chatMetadata,
    });
}

/**
 * Collects the text of every console warning from now to the end of the test, and keeps them off the output.
 * @param {string[]} [into]
 * @returns {string[]}
 */
export function captureWarnings(into = []) {
    jest.spyOn(console, 'warn').mockImplementation((...args) => {
        into.push(format(...args));
    });
    return into;
}
