import { afterEach, beforeEach, jest } from '@jest/globals';
import { format } from 'node:util';
import { buildEnv } from '../../src/macro-substitution.js';
import { createVariableScope } from '../../public/scripts/variable-store.js';

/**
 * The chat a test's macros run in: its metadata (local variables, the chat id hash pick seeds from) and the global
 * variables, fresh for each test.
 */
export const macroState = {
    /** @type {Record<string, any>} */
    chatMetadata: {},
    /** @type {Record<string, any>} */
    globalVariables: {},
};

beforeEach(() => {
    macroState.chatMetadata = {};
    macroState.globalVariables = {};
    for (const level of /** @type {const} */ (['log', 'debug', 'info', 'warn', 'error'])) {
        jest.spyOn(console, level).mockImplementation(() => {});
    }
});
afterEach(() => jest.restoreAllMocks());

export const variables = {
    local: createVariableScope(() => (macroState.chatMetadata.variables ??= {})),
    global: createVariableScope(() => macroState.globalVariables),
};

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
        globalVariables: macroState.globalVariables,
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
