import { tokenizerOf } from './tokenizer-ids.js';

/**
 * @typedef {object} TokenizerState
 * @property {string} api
 * @property {string} [type]
 * @property {string} [url]
 * @property {string} [model]
 * @property {string} [source]
 * @property {string} [tokenizerSetting]
 * @property {string[]} [hordeModels]
 * @property {string} [explicitTokenizer]
 * @property {string} [secretId] the stored secret the connection's settings choose (`connection/secret`)
 */

/**
 * @param {any} state
 * @returns {TokenizerState|null}
 */
export function readTokenizerState(state) {
    if (!state || typeof state !== 'object' || typeof state.api !== 'string' || !state.api) {
        return null;
    }
    const optionalString = (value) => typeof value === 'string' ? value : undefined;
    return {
        api: state.api,
        type: optionalString(state.type),
        url: optionalString(state.url),
        model: optionalString(state.model),
        source: optionalString(state.source),
        tokenizerSetting: tokenizerOf(state.tokenizerSetting),
        hordeModels: Array.isArray(state.hordeModels) ? state.hordeModels.map(String) : undefined,
        secretId: optionalString(state.secretId),
    };
}
