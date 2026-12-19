import { textCountKey } from './text-count-key.js';

/**
 * @typedef {{ count: number, tokenizer: unknown }} Counted
 */

/**
 * Server counts by `textCountKey`, then by tokenizer `countingKey`.
 * @type {Map<string, Map<string | null, Counted>>}
 */
const known = new Map();

/** @type {Set<() => void>} */
const listeners = new Set();

/** @type {string | null} `countingKey` of the selected tokenizer, as last reported by the server; null until reported */
let current = null;

/** Incremented on each tokenizer change, so views can detect counts drawn under the previous one. */
let generation = 0;

/** @type {Map<object, () => string | null>} displayed texts by owner, recounted on tokenizer change */
const shown = new Map();

const changed = () => {
    for (const listener of [...listeners]) listener();
};

/**
 * @param {string} key a text's `textCountKey`
 * @param {string | null} tokenizerKey
 * @param {Counted} counted
 * @returns {boolean} whether `counted` differs from the stored count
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
 * Stores counts from a server `TextCounts` payload: counts by text key, the tokenizer description and its `countingKey`.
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
 * Stores counts keyed by text rather than by text key.
 * @param {Iterable<readonly [string, number]>} counts
 * @param {unknown} tokenizer tokenizer description
 * @param {string | null} tokenizerKey tokenizer `countingKey`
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
 * @returns {Counted | undefined} the count under the current tokenizer if known; before any tokenizer is reported, the
 *   most recent count; 0 for an empty text
 */
export function countOf(text) {
    if (text === '') return { count: 0, tokenizer: null };
    const counts = known.get(textCountKey(text));
    if (!counts) return undefined;
    return current === null ? [...counts.values()].at(-1) : counts.get(current);
}

/**
 * Calls `listener` whenever stored counts or the current tokenizer change.
 * @param {() => void} listener
 * @returns {() => void} unsubscribe
 */
export function watchTextCounts(listener) {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

/** @returns {number} counter incremented by `countUnder` on each tokenizer change */
export function textCountsGeneration() {
    return generation;
}

/**
 * Sets the current tokenizer. Counts from any other tokenizer, including late responses, stop being shown.
 * @param {string} tokenizerKey tokenizer `countingKey`
 */
export function countUnder(tokenizerKey) {
    if (tokenizerKey === current) return;
    current = tokenizerKey;
    generation += 1;
    changed();
}

/**
 * Registers a displayed text for recount on tokenizer change.
 * @param {object} owner registration key
 * @param {() => string | null} text returns the displayed text, or null
 * @returns {() => void} unregister
 */
export function showsText(owner, text) {
    shown.set(owner, text);
    return () => {
        shown.delete(owner);
    };
}

/** @returns {string[]} distinct non-empty registered texts, to recount on tokenizer change */
export function shownTexts() {
    return [...new Set([...shown.values()].map(text => text()).filter(text => typeof text === 'string' && text !== ''))];
}

/** @type {{ avatar: () => string | null, take: (counts: unknown) => void } | null} */
let card = null;

/**
 * Registers the character editor's card for recount on tokenizer change.
 * @param {{ avatar: () => string | null, take: (counts: unknown) => void }} shown `avatar` returns the shown card's
 *   avatar or null; `take` receives the recounted field counts
 */
export function recountShownCard(shown) {
    card = shown;
}

/** @returns {{ avatar: () => string | null, take: (counts: unknown) => void } | null} the card registered by `recountShownCard` */
export function shownCard() {
    return card;
}
