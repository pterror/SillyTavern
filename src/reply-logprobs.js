import { TEXTGEN_TYPES } from './constants.js';

/**
 * @typedef {{ token: string | number, topLogprobs: [string | number, number | null][] }} TokenLogprobs a generated token
 *   and the candidates for its place, each with its natural-log probability, or its probability when above 0, or null
 *   for one that was ruled out; NovelAI's are token ids, which the page decodes
 */

/**
 * A text completion token's candidates, as its connection answers them
 * @param {string} token the token's text
 * @param {any} logprobs
 * @param {string} type the connection's `api_type`
 * @returns {TokenLogprobs | null}
 */
export function textgenTokenLogprobs(token, logprobs, type) {
    if (!logprobs) return null;
    switch (type) {
        case TEXTGEN_TYPES.KOBOLDCPP:
        case TEXTGEN_TYPES.TABBY:
        case TEXTGEN_TYPES.VLLM:
        case TEXTGEN_TYPES.APHRODITE:
        case TEXTGEN_TYPES.MANCER:
        case TEXTGEN_TYPES.INFERMATICAI:
        case TEXTGEN_TYPES.OOBA: {
            /** @type {Record<string, number>[]} */
            const topLogprobs = logprobs.top_logprobs;
            if (!topLogprobs?.length) return null;
            return { token, topLogprobs: Object.entries(topLogprobs[0]) };
        }
        case TEXTGEN_TYPES.LLAMACPP: {
            if (!logprobs?.length) return null;
            // Older llama.cpp answers "probs" with "tok_str" and probabilities in [0, 1]; newer ones answer OpenAI's
            // "top_logprobs" with "token" and natural-log probabilities.
            if (logprobs[0]?.probs) {
                const candidates = logprobs[0].probs.map((/** @type {any} */ x) => [x.tok_str, x.prob]);
                return candidates ? { token, topLogprobs: candidates } : null;
            }
            if (logprobs[0]?.top_logprobs) {
                const candidates = logprobs[0].top_logprobs.map((/** @type {any} */ x) => [x.token, Math.exp(x.logprob)]);
                return candidates ? { token, topLogprobs: candidates } : null;
            }
            return null;
        }
        default:
            return null;
    }
}

/**
 * @param {any} data a whole OpenAI-style completions answer, its tokens as offsets into the text
 * @param {string} type
 * @returns {(TokenLogprobs | null)[] | null}
 */
function offsetLogprobs(data, type) {
    const text = data?.choices?.[0]?.text;
    const offsets = data?.choices?.[0]?.logprobs?.text_offset;
    if (!text || !offsets) return null;
    const tops = data?.choices?.[0]?.logprobs?.top_logprobs ?? [];
    return offsets.map((/** @type {number} */ offset, /** @type {number} */ i) => {
        const token = text.substring(offset, offsets[i + 1] || text.length);
        return textgenTokenLogprobs(token, tops[i] ? { top_logprobs: [tops[i]] } : null, type);
    });
}

/**
 * A NovelAI token's candidates, as NovelAI answers them
 * @param {any} data
 * @returns {TokenLogprobs | null}
 */
export function novelAiTokenLogprobs(data) {
    if (!data) return null;
    const befores = data.before.map((/** @type {any} */ [[tokenId], [before]]) => [tokenId, before]);
    const afters = data.after.map((/** @type {any} */ [[tokenId], [, after]]) => [tokenId, after]);
    const notInAfter = befores.filter((/** @type {any} */ [id]) => !afters.some((/** @type {any} */ [aid]) => aid === id)).map((/** @type {any} */ [id]) => [id, null]);
    const merged = afters.concat(notInAfter);
    const [[chosenId], [, chosenAfter]] = data.chosen[0];
    if (!merged.some((/** @type {any} */ [id]) => id === chosenId)) merged.push([chosenId, chosenAfter]);
    return { token: chosenId, topLogprobs: merged };
}

/**
 * The candidates of each token of a whole answer, as its connection answers them
 * @param {any} data
 * @param {{ mainApi: string, type?: string | null }} connection `type`: a text completion connection's `api_type`
 * @returns {(TokenLogprobs | null)[] | null} null when the answer has none
 */
export function answerLogprobs(data, { mainApi, type = null }) {
    switch (mainApi) {
        case 'novel':
            return data?.logprobs?.map(novelAiTokenLogprobs) ?? null;
        case 'textgenerationwebui':
            switch (type) {
                case TEXTGEN_TYPES.LLAMACPP:
                    return data?.completion_probabilities?.map((/** @type {any} */ x) => textgenTokenLogprobs(x.content, [x], type)) ?? null;
                case TEXTGEN_TYPES.KOBOLDCPP:
                case TEXTGEN_TYPES.VLLM:
                case TEXTGEN_TYPES.INFERMATICAI:
                case TEXTGEN_TYPES.APHRODITE:
                case TEXTGEN_TYPES.MANCER:
                case TEXTGEN_TYPES.TABBY:
                    return offsetLogprobs(data, type);
            }
            return null;
        default:
            return null;
    }
}
