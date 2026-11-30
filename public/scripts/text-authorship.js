import { nameMacroSpans } from './name-macros.js';

/**
 * Who wrote a stored message's text, which says what its name macros are. Text a model generated is content, not a
 * template: a name macro in it is text, shown and sent as written. Text a person wrote (a card's greeting, the person's
 * own message, a message a person edited) is a template: its name macros are filled in from the message's scope, in
 * every view and in the prompt alike.
 *
 * Kept in the message's `extra`:
 * - `generated`: the ranges `[from, to)` of `mes` (UTF-16 offsets) the model wrote and no person has edited since; `[]`
 *   for text a person wrote. A message without it is told by the marks upstream's generation leaves
 *   (`isUpstreamGenerated`), which a write records it in place of only where they would tell it wrong: a generated
 *   reply a person edited, a continuation of what a person wrote. A message stored before this was recorded has none.
 * @typedef {[number, number][]} Spans
 */

/**
 * @param {unknown} extra
 * @returns {Record<string, any>}
 */
const extraOf = extra => (extra && typeof extra === 'object' && !Array.isArray(extra) ? /** @type {Record<string, any>} */ (extra) : {});

/**
 * @param {Record<string, any>} message
 * @returns {boolean} whether upstream's generation wrote the message: a character's message with the API or model that
 *   generated it, or generation times. Upstream filled the macros of what a person sent into the text it stored, so
 *   anything else holds no macros of its own, as upstream drew it: a greeting, a message sent as someone.
 */
export function isUpstreamGenerated(message) {
    if (!message || message.is_user === true || message.is_system === true) return false;
    const extra = extraOf(message.extra);
    return extra.api !== undefined || extra.model !== undefined || message.gen_started !== undefined || message.gen_finished !== undefined;
}

/**
 * @param {unknown} spans
 * @param {number} length the text's
 * @returns {Spans | null} the spans, in order, apart and within the text; null when they aren't spans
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
 * @returns {Spans} the ranges of its text a model wrote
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
 * How a view draws a message's name macros, by where each is in its text
 * @typedef {object} MacroAuthorship
 * @property {Spans} generated the ranges a model wrote, whose name macros are drawn as written
 * @property {true} [allLiteral] every name macro in it is text, edited or not: a reasoning's, which is the model's
 */

/**
 * @param {Record<string, any>} message
 * @returns {MacroAuthorship | null} none when every name macro in it is drawn from its scope
 */
export function macroAuthorshipOf(message) {
    const generated = generatedSpansOf(message);
    return generated.length ? { generated } : null;
}

/**
 * @param {unknown} authorship
 * @returns {MacroAuthorship | null} as a view was sent it, checked
 */
export function macroAuthorshipFrom(authorship) {
    if (!authorship || typeof authorship !== 'object') return null;
    const spans = validSpans(/** @type {Record<string, unknown>} */ (authorship).generated, Number.MAX_SAFE_INTEGER) ?? [];
    return spans.length ? { generated: spans } : null;
}

/**
 * The name macros in a text whose values a view draws from its scope: all but those in text a model wrote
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
 * Where a view draws a text's name macros as written
 * @typedef {object} AuthorshipLookup
 * @property {(from: number, to: number) => boolean} literal whether a model wrote text there, whose name macros are
 *   drawn as written
 */

/**
 * @param {MacroAuthorship | null} authorship
 * @returns {AuthorshipLookup | undefined} none when every name macro is drawn from its scope's values
 */
export function authorshipLookup(authorship) {
    if (!authorship) return undefined;
    return { literal: (from, to) => authorship.allLiteral === true || overlapsSpans(authorship.generated, from, to) };
}

/**
 * A message's text as the prompt sends it: what a model wrote as written, what a person wrote filled in
 * @param {Record<string, any>} message
 * @param {(text: string) => string} fill fills in a run of text a person wrote, in the message's scope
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
