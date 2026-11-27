import { tokenCount } from './token-count.js';
import { countOf, showsText, takeCountsOf, textCountsGeneration, watchTextCounts } from './text-counts.js';

/**
 * How a text no answer carries a count of is counted: a draft the server keeps no copy of
 * @typedef {object} DraftCounting
 * @property {(text: string) => Promise<{ count: number, tokenizer: unknown }>} count the server's count of the text
 * @property {number} after how long typing pauses before the text as typed is counted, in milliseconds
 */

/**
 * A text's count: the one an answer carried for the text as shown, or, until one does, the last one shown, marked as
 * not of the text as it is now. Only a draft (`draft`) is counted by a request of its own, once its edits pause. A
 * change of tokenizer recounts the text, unless another answer carries its count then (`recounted: false`).
 * @param {HTMLElement} host where the count is drawn
 * @param {{ t: import('./macro-pill.js').Translate, draft?: DraftCounting, recounted?: boolean }} options
 * @returns {{ show: (text: string, counted?: { text: string, count: number | null }) => void, stop: () => void }}
 *   `show` takes the text shown now and, from a view that carries one, the count of the text it holds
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
    /** @type {{ text: string, count: number } | null} */
    let given = null;

    const ask = async () => {
        timer = undefined;
        if (text === null || !draft) return;
        const asked = text;
        asking = asked;
        const answer = await draft.count(asked);
        if (stopped) return;
        if (asking === asked) asking = null;
        takeCountsOf([[asked, answer.count]], answer.tokenizer);
    };
    const draw = () => {
        if (text === null) return;
        if (drawnIn !== textCountsGeneration()) {
            drawnIn = textCountsGeneration();
            piece.forget();
        }
        const counted = countOf(text);
        piece.show(counted, counted !== undefined);
        clearTimeout(timer);
        if (counted || !draft || asking === text) return;
        timer = setTimeout(ask, draft.after);
    };
    const unwatch = watchTextCounts(draw);
    const unshow = recounted ? showsText(piece, () => text) : () => {};

    return {
        show(next, counted) {
            text = next;
            if (counted && counted.count !== null && (given?.text !== counted.text || given.count !== counted.count)) {
                given = { text: counted.text, count: counted.count };
                takeCountsOf([[counted.text, counted.count]], null);
            }
            draw();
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
