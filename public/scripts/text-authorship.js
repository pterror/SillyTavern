import { nameMacroSpans } from './name-macros.js';

/**
 * Authorship decides how name macros in a message's text are treated. Model-generated text is content: its macros
 * stay literal in views and in the prompt. Person-written text (a greeting, a user message, an edited message) is a
 * template: its name macros are filled from the message's scope, in views and in the prompt alike.
 *
 * `extra.generated`: `[from, to)` ranges of `mes` (UTF-16 offsets) the model wrote and nobody edited since; `[]` for
 * person-written text. When absent, `isUpstreamGenerated` decides; writes record `generated` only where that
 * heuristic would be wrong (an edited generated reply, a continuation of person-written text). Messages stored before
 * the field existed lack it.
 * @typedef {[number, number][]} Spans
 */

/**
 * @param {unknown} extra
 * @returns {Record<string, any>}
 */
const extraOf = extra => (extra && typeof extra === 'object' && !Array.isArray(extra) ? /** @type {Record<string, any>} */ (extra) : {});

/**
 * @param {Record<string, any>} message
 * @returns {boolean} whether upstream generated the message: a non-user, non-system message with `extra.api`,
 *   `extra.model` or generation times. Upstream substituted macros before storing what a person sent, so other
 *   messages (greetings, messages sent as a character) hold no unfilled macros.
 */
export function isUpstreamGenerated(message) {
    if (!message || message.is_user === true || message.is_system === true) return false;
    const extra = extraOf(message.extra);
    return extra.api !== undefined || extra.model !== undefined || message.gen_started !== undefined || message.gen_finished !== undefined;
}

/**
 * @param {unknown} spans
 * @param {number} length text length
 * @returns {Spans | null} `spans` if sorted, non-overlapping, non-empty and within `length`; otherwise null
 */
export function validSpans(spans, length) {
    if (!Array.isArray(spans)) return null;
    /** @type {Spans} */
    const out = [];
    for (const span of spans) {
        if (!Array.isArray(span) || span.length !== 2 || !Number.isInteger(span[0]) || !Number.isInteger(span[1])) return null;
        const [from, to] = span;
        if (from < (out.at(-1)?.[1] ?? 0) || to <= from || to > length) return null;
        out.push([from, to]);
    }
    return out;
}

/**
 * @param {Record<string, any>} message
 * @returns {string}
 */
const textOf = message => (typeof message?.mes === 'string' ? message.mes : '');

/**
 * @param {Record<string, any>} message
 * @returns {Spans} ranges of `mes` a model wrote
 */
export function generatedSpansOf(message) {
    const text = textOf(message);
    const recorded = validSpans(extraOf(message?.extra).generated, text.length);
    if (recorded !== null) return recorded;
    return text !== '' && isUpstreamGenerated(message) ? [[0, text.length]] : [];
}

/**
 * @param {Spans} spans
 * @param {number} from
 * @param {number} to
 * @returns {boolean} whether the range overlaps any span
 */
function overlapsSpans(spans, from, to) {
    return spans.some(([start, end]) => from < end && to > start);
}

/**
 * @typedef {object} MacroAuthorship
 * @property {Spans} generated model-written ranges; name macros there render literally
 * @property {true} [allLiteral] every name macro renders literally, edited or not (used for reasoning text)
 */

/**
 * @param {Record<string, any>} message
 * @returns {MacroAuthorship | null} null when every name macro is filled from scope
 */
export function macroAuthorshipOf(message) {
    const generated = generatedSpansOf(message);
    return generated.length ? { generated } : null;
}

/**
 * @param {unknown} authorship
 * @returns {MacroAuthorship | null} the validated authorship a view received, or null
 */
export function macroAuthorshipFrom(authorship) {
    if (!authorship || typeof authorship !== 'object') return null;
    const spans = validSpans(/** @type {Record<string, unknown>} */ (authorship).generated, Number.MAX_SAFE_INTEGER) ?? [];
    return spans.length ? { generated: spans } : null;
}

/**
 * Name macros in `text` that a view fills from scope: all except those inside generated spans.
 * @param {string} text
 * @param {MacroAuthorship | null} authorship
 * @returns {string[]}
 */
export function scopedMacroSources(text, authorship) {
    return nameMacroSpans(text)
        .filter(({ start, end }) => !overlapsSpans(authorship?.generated ?? [], start, end))
        .map(({ start, end }) => text.slice(start, end));
}

/**
 * @typedef {object} AuthorshipLookup
 * @property {(from: number, to: number) => boolean} literal whether name macros in the range render literally
 */

/**
 * @param {MacroAuthorship | null} authorship
 * @returns {AuthorshipLookup | undefined} undefined when every name macro is filled from scope
 */
export function authorshipLookup(authorship) {
    if (!authorship) return undefined;
    return { literal: (from, to) => authorship.allLiteral === true || overlapsSpans(authorship.generated, from, to) };
}

/**
 * `mes` as sent in the prompt: generated spans verbatim, the rest passed through `fill`.
 * @param {Record<string, any>} message
 * @param {(text: string) => string} fill fills name macros in a person-written run, in the message's scope
 * @returns {string}
 */
export function filledMessageText(message, fill) {
    const text = textOf(message);
    let out = '';
    let at = 0;
    for (const [from, to] of generatedSpansOf(message)) {
        if (at < from) out += fill(text.slice(at, from));
        out += text.slice(from, to);
        at = to;
    }
    return at < text.length ? out + fill(text.slice(at)) : out;
}
