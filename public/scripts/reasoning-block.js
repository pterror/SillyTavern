export const ReasoningType = Object.freeze({
    Model: 'model',
    Parsed: 'parsed',
    Manual: 'manual',
    Edited: 'edited',
});

const LEGACY_PLACEHOLDER = '​';

// Stored form: `reasoning: ''` is no block unless one of these types marks it as an empty block; `model` with no
// text is a hidden-reasoning model's duration, not a block.
const BLOCK_TYPES = new Set([ReasoningType.Parsed, ReasoningType.Manual, ReasoningType.Edited]);

/**
 * @param {unknown} extra
 * @returns {string | null} the block's text ('' for an empty block), or null when the message has no block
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
 * The reasoning block a reply's text carries, split off its text.
 * @param {string} text
 * @param {{prefix: string, suffix: string, trimSpaces: boolean}} format prefix and suffix are matched literally, case
 *   insensitively
 * @param {{streamed?: boolean, strict?: boolean}} [options] streamed: the text came as a stream, so a block it starts
 *   with is reasoning up to its suffix, or all of it when the suffix hasn't come; strict: the block is only taken at
 *   the text's start (whitespace before it aside), else the first one anywhere
 * @returns {{reasoning: string, content: string}|null} null when the text has no block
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
 * @param {string | null} reasoning the block's text, '' for an empty block, null for no block
 * @param {string} [type] the block's type; an empty block always gets a block type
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
