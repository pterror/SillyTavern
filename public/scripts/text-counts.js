import { textCountKey } from './text-count-key.js';

/**
 * A text's count as the server answered it, and the tokenizer that counted it
 * @typedef {{ count: number, tokenizer: unknown }} Counted
 */

/** @type {Map<string, Counted>} the latest count the server answered for each text, by its `textCountKey` */
const known = new Map();

/** @type {Set<() => void>} */
const listeners = new Set();

/** Counted again from nothing each time the tokenizer changes: a count taken before is of another tokenizer */
let generation = 0;

/** @type {Map<object, () => string | null>} the texts shown now, by what shows each, that a change of tokenizer recounts */
const shown = new Map();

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

/** @returns {number} which tokenizer the known counts are of, as `forgetTextCounts` changes it */
export function textCountsGeneration() {
    return generation;
}

/**
 * Forgets every known count, as of a tokenizer no longer counting: none is shown until an answer carries the text's
 * count again
 */
export function forgetTextCounts() {
    known.clear();
    generation += 1;
    changed();
}

/**
 * Lets a change of tokenizer recount a shown text, until the returned function is called
 * @param {object} owner what shows it
 * @param {() => string | null} text the text it shows now; null for none
 * @returns {() => void}
 */
export function showsText(owner, text) {
    shown.set(owner, text);
    return () => {
        shown.delete(owner);
    };
}

/** @returns {string[]} the distinct texts shown now, which a change of tokenizer recounts */
export function shownTexts() {
    return [...new Set([...shown.values()].map(text => text()).filter(text => typeof text === 'string' && text !== ''))];
}

/** @type {{ avatar: () => string | null, take: (counts: unknown) => void } | null} */
let card = null;

/**
 * Has a change of tokenizer recount the card the character editor shows, by its fields as the card's counts count them
 * @param {{ avatar: () => string | null, take: (counts: unknown) => void }} shown `avatar`: the card shown now, if any;
 *   `take`: takes its counts
 */
export function recountShownCard(shown) {
    card = shown;
}

/** @returns {{ avatar: () => string | null, take: (counts: unknown) => void } | null} what shows the card a change of tokenizer recounts */
export function shownCard() {
    return card;
}
