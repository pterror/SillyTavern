import { isVaryingMacro, topLevelMacroSpans } from './safe-macros.js';

/**
 * Who wrote a stored message's text, which says what its macros are. Text a model generated is content, not a template:
 * a macro in it is text, shown and sent as written. Text a person wrote (a card's greeting, the person's own message, a
 * message a person edited) is a template: its macros are filled in from the message's scope, in every view and in the
 * prompt alike. A macro whose value varies each time it is filled in (`isVaryingMacro`) has its value chosen once, when
 * the write that added it stores the message, and kept with the message.
 *
 * Kept in the message's `extra`:
 * - `generated`: the ranges `[from, to)` of `mes` (UTF-16 offsets) the model wrote and no person has edited since; `[]`
 *   for text a person wrote. A message without it is told by the marks upstream's generation leaves
 *   (`isUpstreamGenerated`), which a write records it in place of only where they would tell it wrong: a generated
 *   reply a person edited, a continuation of what a person wrote. A message stored before this was recorded has none.
 * - `fixed_macros`: each varying macro's source to its values, the k-th for the k-th of its occurrences in the text a
 *   person wrote; null for one stored before values were kept, which is filled in each time it is sent.
 * @typedef {[number, number][]} Spans
 * @typedef {Record<string, (string | null)[]>} FixedMacros
 */

/**
 * A macro a person wrote, where the text has it
 * @typedef {object} TemplateMacro
 * @property {string} source
 * @property {number} from
 * @property {number} to
 * @property {string | null} [fixed] for a varying macro, its value chosen when it was stored; null when none was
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
 * @param {unknown} fixed
 * @returns {FixedMacros}
 */
function fixedOf(fixed) {
    /** @type {FixedMacros} */
    const out = {};
    if (!fixed || typeof fixed !== 'object' || Array.isArray(fixed)) return out;
    for (const [source, values] of Object.entries(fixed)) {
        if (Array.isArray(values)) out[source] = values.map(value => (typeof value === 'string' ? value : null));
    }
    return out;
}

/**
 * The macros of a message a person wrote, in order: those not in text a model wrote, each varying one with its value
 * chosen when it was stored
 * @param {Record<string, any>} message
 * @returns {TemplateMacro[]}
 */
export function templateMacrosOf(message) {
    const text = textOf(message);
    if (!text.includes('{{')) return [];
    const spans = generatedSpansOf(message);
    const fixed = fixedOf(extraOf(message.extra).fixed_macros);
    /** @type {Map<string, number>} */
    const seen = new Map();
    /** @type {TemplateMacro[]} */
    const out = [];
    for (const { start, end } of topLevelMacroSpans(text)) {
        if (overlapsSpans(spans, start, end)) continue;
        const source = text.slice(start, end);
        if (!isVaryingMacro(source)) {
            out.push({ source, from: start, to: end });
            continue;
        }
        const k = seen.get(source) ?? 0;
        seen.set(source, k + 1);
        out.push({ source, from: start, to: end, fixed: fixed[source]?.[k] ?? null });
    }
    return out;
}


/**
 * How a view draws a message's macros, by where each starts in its text
 * @typedef {object} MacroAuthorship
 * @property {Spans} generated the ranges a model wrote, whose macros are drawn as written
 * @property {[number, string][]} fixed where each macro with a value chosen when it was stored starts, with that value
 * @property {true} [allLiteral] every macro in it is text, edited or not: a reasoning's, which is the model's
 */

/**
 * @param {Record<string, any>} message
 * @returns {MacroAuthorship | null} none when every macro in it is drawn from its scope
 */
export function macroAuthorshipOf(message) {
    const generated = generatedSpansOf(message);
    /** @type {[number, string][]} */
    const fixed = templateMacrosOf(message).flatMap(macro => (typeof macro.fixed === 'string' ? [[macro.from, macro.fixed]] : []));
    return generated.length || fixed.length ? { generated, fixed } : null;
}

/**
 * @param {unknown} authorship
 * @returns {MacroAuthorship | null} as a view was sent it, checked
 */
export function macroAuthorshipFrom(authorship) {
    if (!authorship || typeof authorship !== 'object') return null;
    const { generated, fixed } = /** @type {Record<string, unknown>} */ (authorship);
    const spans = validSpans(generated, Number.MAX_SAFE_INTEGER) ?? [];
    const values = Array.isArray(fixed) ? fixed.filter(each => Array.isArray(each) && Number.isInteger(each[0]) && typeof each[1] === 'string') : [];
    return spans.length || values.length ? { generated: spans, fixed: /** @type {[number, string][]} */ (values) } : null;
}

/**
 * The sources of the macros in a text whose values a view draws from its scope: all but those in text a model wrote and
 * those whose value was chosen when it was stored
 * @param {string} text
 * @param {MacroAuthorship | null} authorship
 * @returns {string[]}
 */
export function scopedMacroSources(text, authorship) {
    const fixed = new Set(authorship?.fixed.map(([from]) => from) ?? []);
    return topLevelMacroSpans(text)
        .filter(({ start, end }) => !fixed.has(start) && !overlapsSpans(authorship?.generated ?? [], start, end))
        .map(({ start, end }) => text.slice(start, end));
}

/**
 * How a view draws a text's macros by where they are in it, besides from their scope's values
 * @typedef {object} AuthorshipLookup
 * @property {(from: number, to: number) => boolean} literal whether a model wrote text there, whose macros are drawn
 *   as written
 * @property {(from: number) => string | undefined} fixed the value kept with the text of the macro starting there
 */

/**
 * @param {MacroAuthorship | null} authorship
 * @returns {AuthorshipLookup | undefined} none when every macro is drawn from its scope's values
 */
export function authorshipLookup(authorship) {
    if (!authorship) return undefined;
    const fixed = new Map(authorship.fixed);
    return {
        literal: (from, to) => authorship.allLiteral === true || overlapsSpans(authorship.generated, from, to),
        fixed: from => fixed.get(from),
    };
}

const FIXED_MACRO = 'stFixedMacro';

/**
 * A message's text as the prompt sends it: what a model wrote as written, what a person wrote with its macros filled in,
 * each varying one with the value chosen when it was stored
 * @param {Record<string, any>} message
 * @param {(text: string, values: Record<string, string>) => string} fill fills in the macros of a run of text a person
 *   wrote, in the message's scope; `values` are macros to fill in as given, by name
 * @returns {string}
 */
export function filledMessageText(message, fill) {
    const text = textOf(message);
    const spans = generatedSpansOf(message);
    const fixed = templateMacrosOf(message).filter(macro => typeof macro.fixed === 'string');
    let out = '';
    let at = 0;
    let named = 0;
    /** @param {number} end */
    const person = (end) => {
        if (at >= end) return;
        /** @type {Record<string, string>} */
        const values = {};
        let run = '';
        let cursor = at;
        for (const macro of fixed) {
            if (macro.from < at || macro.to > end) continue;
            const name = `${FIXED_MACRO}${named++}`;
            values[name] = /** @type {string} */ (macro.fixed);
            run += text.slice(cursor, macro.from) + `{{${name}}}`;
            cursor = macro.to;
        }
        run += text.slice(cursor, end);
        out += fill(run, values);
    };
    for (const [from, to] of spans) {
        person(from);
        out += text.slice(from, to);
        at = to;
    }
    person(text.length);
    return out;
}
