import { textCountKey } from './text-count-key.js';

/**
 * A text's count as the server answered it, and the tokenizer that counted it
 * @typedef {{ count: number, tokenizer: unknown }} Counted
 */

/** @type {Map<string, Counted>} the latest count the server answered for each text, by its `textCountKey` */
const known = new Map();

/** @type {Set<() => void>} */
const listeners = new Set();

const changed = () => {
    for (const listener of [...listeners]) listener();
};

/**
 * Takes the counts an answer carried, as the server's `TextCounts`: counts by text key, and their tokenizer
 * @param {{ counts?: Record<string, unknown>, tokenizer?: unknown } | null | undefined} answer
 */
export function takeTextCounts(answer) {
    if (!answer || typeof answer.counts !== 'object' || answer.counts === null) return;
    for (const [key, count] of Object.entries(answer.counts)) {
        if (typeof count === 'number' && Number.isFinite(count)) known.set(key, { count, tokenizer: answer.tokenizer ?? null });
    }
    changed();
}

/**
 * Takes the counts of texts an answer carried by their texts
 * @param {Iterable<readonly [string, number]>} counts
 * @param {unknown} tokenizer
 */
export function takeCountsOf(counts, tokenizer) {
    let took = false;
    for (const [text, count] of counts) {
        if (!Number.isFinite(count)) continue;
        const key = textCountKey(text);
        const was = known.get(key);
        if (was?.count === count && was.tokenizer === tokenizer) continue;
        known.set(key, { count, tokenizer });
        took = true;
    }
    if (took) changed();
}

/**
 * @param {string} text
 * @returns {Counted | undefined} the text's count, when an answer carried it; an empty text's is 0
 */
export function countOf(text) {
    return text === '' ? { count: 0, tokenizer: null } : known.get(textCountKey(text));
}

/**
 * Hears each change of the known counts
 * @param {() => void} listener
 * @returns {() => void} stops hearing them
 */
export function watchTextCounts(listener) {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}
