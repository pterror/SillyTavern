export const ReasoningType = Object.freeze({
    Model: 'model',
    Parsed: 'parsed',
    Manual: 'manual',
    Edited: 'edited',
});

const LEGACY_PLACEHOLDER = '​';

// `reasoning: ''` means no block unless `reasoning_type` is one of these, which marks an empty block.
// `reasoning_type: 'model'` with empty text only records the duration of a model with hidden reasoning.
const BLOCK_TYPES = new Set([ReasoningType.Parsed, ReasoningType.Manual, ReasoningType.Edited]);

/**
 * @param {unknown} extra
 * @returns {string | null} block text ('' for an empty block), or null for no block
 */
export function reasoningOf(extra) {
    if (!extra || typeof extra !== 'object') return null;
    const { reasoning, reasoning_type: type } = /** @type {Record<string, unknown>} */ (extra);
    if (typeof reasoning !== 'string' || reasoning === LEGACY_PLACEHOLDER) return null;
    if (reasoning !== '') return reasoning;
    return typeof type === 'string' && BLOCK_TYPES.has(type) ? '' : null;
}

/** @param {string} string */
function escapeRegex(string) {
    return string.replace(/[/\-\\^$*+?.()|[\]{}]/g, '\\$&');
}

/**
 * @param {string} text
 * @param {boolean} trimSpaces
 */
function trimIf(text, trimSpaces) {
    return trimSpaces ? text.trim() : text;
}

/**
 * Splits a reasoning block off a reply's text.
 * @param {string} text
 * @param {{prefix: string, suffix: string, trimSpaces: boolean}} format `prefix` and `suffix` match literally, case
 *   insensitive
 * @param {{streamed?: boolean, strict?: boolean}} [options] `streamed`: if `text` starts with `prefix` and `suffix`
 *   hasn't arrived yet, everything after `prefix` is reasoning. `strict`: match only at the start of `text` (after
 *   whitespace); otherwise match the first block anywhere
 * @returns {{reasoning: string, content: string}|null} null if there is no block
 */
export function splitReasoningBlock(text, { prefix, suffix, trimSpaces }, { streamed = false, strict = true } = {}) {
    if (!prefix || !suffix || typeof text !== 'string') return null;
    if (streamed && text.toLowerCase().startsWith(prefix.toLowerCase()) && text.length > prefix.length) {
        const rest = text.slice(prefix.length);
        const end = rest.toLowerCase().indexOf(suffix.toLowerCase());
        if (end < 0) return { reasoning: trimIf(rest, trimSpaces), content: '' };
        return { reasoning: trimIf(rest.slice(0, end), trimSpaces), content: trimIf(rest.slice(end + suffix.length), trimSpaces) };
    }
    const regex = new RegExp(`${strict ? '^\\s*?' : ''}${escapeRegex(prefix)}(.*?)${escapeRegex(suffix)}`, 'si');
    /** @type {string|null} */
    let reasoning = null;
    const content = text.replace(regex, (_match, captured) => {
        reasoning = captured;
        return '';
    });
    if (reasoning === null) return null;
    return { reasoning: trimIf(reasoning, trimSpaces), content: trimIf(content, trimSpaces) };
}

/**
 * @template {Record<string, any>} T
 * @param {T | null | undefined} extra
 * @param {string | null} reasoning block text, '' for an empty block, null for no block
 * @param {string} [type] `reasoning_type`; an empty block falls back to `manual` if `type` isn't in `BLOCK_TYPES`
 * @returns {T & { reasoning: string, reasoning_type?: string }}
 */
export function withReasoning(extra, reasoning, type = ReasoningType.Manual) {
    const next = /** @type {any} */ ({ ...(extra ?? {}) });
    if (reasoning === null) {
        next.reasoning = '';
        delete next.reasoning_type;
        return next;
    }
    next.reasoning = reasoning;
    next.reasoning_type = reasoning === '' && !BLOCK_TYPES.has(type) ? ReasoningType.Manual : type;
    return next;
}
