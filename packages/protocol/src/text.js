// Plain JavaScript (types in text.d.ts): setting.js imports it, and the old page loads setting.js unbundled, by
// repository path, as src/server-main.js serves it.

// Symbol.for, so a second copy of this module still recognizes a Text.
const TEXT = Symbol.for('st.text');
const PIECE = Symbol.for('st.piece');

const HOLE = /\$\{(\d+)\}/g;
// A hole, a command's keys, an emphasis (no space just inside its stars) or code, in a template's static parts. Code
// in double backticks may hold single ones, as in markdown: ``` `` ```text``` `` ```.
const MARK = /\$\{(\d+)\}|\[keys:([^\]\s]+)\]|\*([^*\s](?:[^*]*[^*\s])?)\*|`` (.+?) ``|`([^`]+)`/g;

/**
 * @param {unknown} strings
 * @returns {strings is TemplateStringsArray}
 */
function isTemplate(strings) {
    return (
        Array.isArray(strings) &&
        Object.isFrozen(strings) &&
        Array.isArray(Reflect.get(strings, 'raw')) &&
        Object.isFrozen(Reflect.get(strings, 'raw')) &&
        strings.every((part) => typeof part === 'string')
    );
}

/**
 * @param {unknown} hole
 * @returns {boolean}
 */
function isHole(hole) {
    return typeof hole === 'number' || typeof hole === 'string' || isText(hole) || isPiece(hole);
}

/**
 * @param {unknown} drawn
 * @returns {import('./text.js').Piece}
 */
export function piece(drawn) {
    return /** @type {import('./text.js').Piece} */ (/** @type {unknown} */ (Object.freeze({ [PIECE]: true, drawn })));
}

/**
 * @param {unknown} value
 * @returns {value is import('./text.js').Piece}
 */
export function isPiece(value) {
    return typeof value === 'object' && value !== null && Reflect.get(value, PIECE) === true;
}

/**
 * @param {import('./text.js').Piece} value
 * @returns {unknown}
 */
export const drawnOf = (value) => Reflect.get(value, 'drawn');

/**
 * @param {unknown} value
 * @returns {value is import('./text.js').Text}
 */
export function isText(value) {
    return typeof value === 'object' && value !== null && Reflect.get(value, TEXT) === true;
}

/**
 * @param {TemplateStringsArray} strings
 * @param {...unknown} holes
 * @returns {import('./text.js').Text}
 */
export function text(strings, ...holes) {
    if (!isTemplate(strings)) throw new TypeError('text is a template tag: text`...`');
    if (holes.length !== strings.length - 1) throw new TypeError('text: holes don’t match the template');
    const bad = holes.findIndex((hole) => !isHole(hole));
    if (bad !== -1) throw new TypeError(`text: hole ${bad} is neither a Text, a number, data nor a piece`);
    const key = strings.reduce((out, part, at) => `${out}\${${at - 1}}${part}`);
    const frozen = Object.freeze([...holes]);
    return /** @type {import('./text.js').Text} */ (
        /** @type {unknown} */ (
            Object.freeze({
                [TEXT]: true,
                key,
                holes: frozen,
                toJSON: () => ({ text: key, holes: frozen }),
            })
        )
    );
}

/**
 * @param {import('./text.js').Text} value
 * @returns {string}
 */
export const keyOf = (value) => /** @type {{ key: string }} */ (/** @type {unknown} */ (value)).key;

/**
 * @param {import('./text.js').Text} value
 * @returns {readonly import('./text.js').Hole[]}
 */
export const holesOf = (value) =>
    /** @type {{ holes: readonly import('./text.js').Hole[] }} */ (/** @type {unknown} */ (value)).holes;

/**
 * @param {string} template
 * @returns {import('./text.js').Segment[]}
 */
export function segmentsOf(template) {
    /** @type {import('./text.js').Segment[]} */
    const out = [];
    let last = 0;
    for (const match of template.matchAll(MARK)) {
        if (match.index > last) out.push({ plain: template.slice(last, match.index) });
        const [hole, keys, emphasis, code] = [match.at(1), match.at(2), match.at(3), match.at(4) ?? match.at(5)];
        if (hole !== undefined) out.push({ hole: Number(hole) });
        else if (keys !== undefined) out.push({ keys });
        else if (emphasis !== undefined) out.push({ emphasis: holesIn(emphasis) });
        else if (code !== undefined) out.push({ code: holesIn(code) });
        last = match.index + match[0].length;
    }
    if (last < template.length) out.push({ plain: template.slice(last) });
    return out;
}

/**
 * @param {string} inner
 * @returns {import('./text.js').Segment[]}
 */
function holesIn(inner) {
    /** @type {import('./text.js').Segment[]} */
    const out = [];
    let last = 0;
    for (const match of inner.matchAll(HOLE)) {
        if (match.index > last) out.push({ plain: inner.slice(last, match.index) });
        out.push({ hole: Number(match[1]) });
        last = match.index + match[0].length;
    }
    if (last < inner.length) out.push({ plain: inner.slice(last) });
    return out;
}

/**
 * @param {import('./text.js').Text} value
 * @param {import('./text.js').TextEnv} [env]
 * @returns {string}
 */
export function textString(value, env = {}) {
    const holes = holesOf(value);
    const template = env.translate?.(keyOf(value)) ?? keyOf(value);
    /**
     * @param {readonly import('./text.js').Segment[]} segments
     * @returns {string}
     */
    const join = (segments) =>
        segments
            .map((segment) => {
                if ('plain' in segment) return segment.plain;
                if ('keys' in segment) return env.keys?.(segment.keys) ?? '';
                if ('emphasis' in segment) return join(segment.emphasis);
                if ('code' in segment) return join(segment.code);
                const hole = holes.at(segment.hole);
                if (hole === undefined) return '';
                if (typeof hole === 'number') return env.number?.(hole) ?? String(hole);
                if (typeof hole === 'string') return hole;
                if (isPiece(hole)) return '';
                return textString(hole, env);
            })
            .join('');
    return join(segmentsOf(template));
}
