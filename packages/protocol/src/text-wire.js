import { text } from './text.js';

// A Text as JSON is `{ text: key, holes }`. Only the page's client may turn one back into a Text (the kit's build check
// enforces it), since anything else holding this could make a Text from a runtime string.

const HOLE = /\$\{(\d+)\}/g;

/**
 * @param {unknown} json
 * @returns {import('./text.js').Text}
 */
export function fromWire(json) {
    if (typeof json !== 'object' || json === null) throw new TypeError('fromWire: not a wire Text');
    const { text: key, holes } = /** @type {{ text?: unknown, holes?: unknown }} */ (json);
    if (typeof key !== 'string' || !Array.isArray(holes)) throw new TypeError('fromWire: not a wire Text');
    const numbers = [...key.matchAll(HOLE)].map((match) => Number(match[1]));
    if (numbers.some((number, at) => number !== at) || numbers.length !== holes.length)
        throw new TypeError('fromWire: holes don’t match the key');
    const strings = key.split(HOLE).filter((_, at) => at % 2 === 0);
    const template = Object.assign([...strings], { raw: Object.freeze([...strings]) });
    return text(
        Object.freeze(template),
        .../** @type {import('./text.js').Hole[]} */ (
            holes.map((hole) => (typeof hole === 'number' || typeof hole === 'string' ? hole : fromWire(hole)))
        ),
    );
}
