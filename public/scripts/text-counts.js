import { textCountKey } from './text-count-key.js';

/**
 * A text's count as the server answered it, and the tokenizer that counted it
 * @typedef {{ count: number, tokenizer: unknown }} Counted
 */

/**
 * The counts the server answered for each text, by its `textCountKey`, then by the tokenizer that counted it: its
 * `countingKey`, which every answer's counts carry
 * @type {Map<string, Map<string | null, Counted>>}
 */
const known = new Map();

/** @type {Set<() => void>} */
const listeners = new Set();

/** @type {string | null} the tokenizer the settings choose now, as the answer to asking for it named it; null until one has */
let current = null;

/** Changes each time the tokenizer does: a count shown before is of another tokenizer */
let generation = 0;

/** @type {Map<object, () => string | null>} the texts shown now, by what shows each, that a change of tokenizer recounts */
const shown = new Map();

const changed = () => {
    for (const listener of [...listeners]) listener();
};

/**
 * @param {string} key a text's `textCountKey`
 * @param {string | null} tokenizerKey
 * @param {Counted} counted
 * @returns {boolean} whether it is another count than the one known
 */
function keep(key, tokenizerKey, counted) {
    const counts = known.get(key) ?? new Map();
    const was = counts.get(tokenizerKey);
    if (was?.count === counted.count && was.tokenizer === counted.tokenizer) return false;
    counts.delete(tokenizerKey);
    counts.set(tokenizerKey, counted);
    known.set(key, counts);
    return true;
}

/**
 * Takes the counts an answer carried, as the server's `TextCounts`: counts by text key, their tokenizer's description
 * and its `countingKey`
 * @param {{ counts?: Record<string, unknown>, tokenizer?: unknown, key?: unknown } | null | undefined} answer
 */
export function takeTextCounts(answer) {
    if (!answer || typeof answer.counts !== 'object' || answer.counts === null) return;
    const tokenizerKey = typeof answer.key === 'string' ? answer.key : null;
    let took = false;
    for (const [key, count] of Object.entries(answer.counts)) {
        if (typeof count === 'number' && Number.isFinite(count)) took = keep(key, tokenizerKey, { count, tokenizer: answer.tokenizer ?? null }) || took;
    }
    if (took) changed();
}

/**
 * Takes the counts of texts an answer carried by their texts
 * @param {Iterable<readonly [string, number]>} counts
 * @param {unknown} tokenizer its description
 * @param {string | null} tokenizerKey its `countingKey`
 */
export function takeCountsOf(counts, tokenizer, tokenizerKey) {
    let took = false;
    for (const [text, count] of counts) {
        if (Number.isFinite(count)) took = keep(textCountKey(text), tokenizerKey, { count, tokenizer }) || took;
    }
    if (took) changed();
}

/**
 * @param {string} text
 * @returns {Counted | undefined} the text's count under the tokenizer the settings choose now, when an answer carried it;
 *   before any answer named that tokenizer, the latest count; an empty text's is 0
 */
export function countOf(text) {
    if (text === '') return { count: 0, tokenizer: null };
    const counts = known.get(textCountKey(text));
    if (!counts) return undefined;
    return current === null ? [...counts.values()].at(-1) : counts.get(current);
}

/**
 * Hears each change of the known counts or of the tokenizer they are shown under
 * @param {() => void} listener
 * @returns {() => void} stops hearing them
 */
export function watchTextCounts(listener) {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

/** @returns {number} which tokenizer counts are shown under, as `countUnder` changes it */
export function textCountsGeneration() {
    return generation;
}

/**
 * Shows only the counts of the tokenizer the settings choose now, as the answer to asking for it names it: a count of
 * any other, whenever its answer comes, isn't shown
 * @param {string} tokenizerKey its `countingKey`
 */
export function countUnder(tokenizerKey) {
    if (tokenizerKey === current) return;
    current = tokenizerKey;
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
