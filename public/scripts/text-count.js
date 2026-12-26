import { tokenCount } from './token-count.js';
import { countOf, showsText, takeCountsOf, textCountsGeneration, watchTextCounts } from './text-counts.js';

/**
 * Counting for text no server response carries a count for, e.g. a draft the server doesn't store.
 * @typedef {object} DraftCounting
 * @property {(text: string) => Promise<{ count: number, tokenizer: unknown, key: string | null }>} count requests a
 *   server count; `key` is the tokenizer's `countingKey`
 * @property {number} after typing debounce before counting, in milliseconds
 */

/**
 * Renders a text's token count into `host`. Shows the count known for the current text; until one arrives, keeps the
 * last count marked stale. Only `draft` text gets its own count request, after typing pauses. A tokenizer change
 * recounts the text unless `recounted` is false (the caller's view carries the new count itself).
 * @param {HTMLElement} host
 * @param {{ t: (strings: TemplateStringsArray, ...values: any[]) => string, draft?: DraftCounting, recounted?: boolean }} options
 * @returns {{ show: (text: string, counted?: { text: string, count: number | null, key: string | null }) => void, stop: () => void }}
 *   `show` takes the current text and, optionally, a count the caller's view already holds
 */
export function textCount(host, { t, draft, recounted = true }) {
    const piece = tokenCount(t);
    host.append(piece.element);
    /** @type {string | null} */
    let text = null;
    /** @type {string | null} */
    let asking = null;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    let stopped = false;
    let drawnIn = textCountsGeneration();
    /** @type {{ text: string, count: number, key: string | null } | null} */
    let given = null;

    const ask = async () => {
        timer = undefined;
        if (text === null || !draft) return;
        const asked = text;
        asking = asked;
        const answer = await draft.count(asked);
        if (stopped) return;
        if (asking === asked) asking = null;
        takeCountsOf([[asked, answer.count]], answer.tokenizer, answer.key);
    };
    /** @param {boolean} typed whether the text changed; only then is a draft count requested, since a tokenizer
     *   change's recount response carries the count */
    const draw = (typed) => {
        if (text === null) return;
        if (drawnIn !== textCountsGeneration()) {
            drawnIn = textCountsGeneration();
            piece.forget();
        }
        const counted = countOf(text);
        piece.show(counted, counted !== undefined);
        if (counted) clearTimeout(timer);
        if (!typed || counted || !draft || asking === text) return;
        clearTimeout(timer);
        timer = setTimeout(ask, draft.after);
    };
    const unwatch = watchTextCounts(() => draw(false));
    const unshow = recounted ? showsText(piece, () => text) : () => {};

    return {
        show(next, counted) {
            text = next;
            if (counted && counted.count !== null && (given?.text !== counted.text || given.count !== counted.count || given.key !== counted.key)) {
                given = { text: counted.text, count: counted.count, key: counted.key };
                takeCountsOf([[counted.text, counted.count]], null, counted.key);
            }
            draw(true);
        },
        stop() {
            stopped = true;
            clearTimeout(timer);
            unwatch();
            unshow();
            piece.element.remove();
        },
    };
}
