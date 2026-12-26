import { substituteNames } from './name-substitution.js';

/**
 * Guidance as a point of a history holds it.
 * @typedef {object} Guidance
 * @property {number} [scale]
 * @property {string} [negativePrompt]
 * @property {string} [positivePrompt]
 * @property {number} [depth] messages below the positive prompt
 */

/**
 * @param {Guidance} guidance
 * @param {object} o
 * @param {number} o.thisMaxContext
 * @param {(text: string) => Promise<number>} o.countTokens
 * @param {import('./name-substitution.js').NameContext} [o.macroContext]
 * @returns {Promise<{ thisMaxContext: number, scale?: number, negativePrompt?: string, positivePrompt?: string }>} without
 *   `scale` where there is no guidance, and the connection's own applies; `thisMaxContext` less the longer prompt, as the
 *   model reads both
 */
export async function guidanceInPrompt({ scale, negativePrompt, positivePrompt }, { thisMaxContext, countTokens, macroContext = {} }) {
    if (!scale || scale === 1) return { thisMaxContext };
    const [negative, positive] = [negativePrompt, positivePrompt].map(text => substituteNames(text, macroContext) ?? '');
    const counts = negative || positive ? await Promise.all([countTokens(negative), countTokens(positive)]) : [0];
    return { thisMaxContext: thisMaxContext - Math.max(...counts), scale, negativePrompt: negative, positivePrompt: positive };
}
