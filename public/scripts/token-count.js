/**
 * A text's count, as the server counted it
 * @typedef {{ count: number, tokenizer?: unknown }} ShownCount
 */

/**
 * The count of a text, drawn the same wherever a text is shown or edited. Its element keeps one size whatever it shows.
 * A count that isn't of the text as it is now stays shown, marked `aria-busy`, until the text's own comes; with none
 * shown yet, `…` is. A text with nothing to count (`current` and no count) shows none.
 * @param {import('./macro-pill.js').Translate} t
 * @returns {{ element: HTMLElement, show: (counted: ShownCount | null | undefined, current: boolean) => void, forget: () => void }}
 *   `forget` stops showing the count shown, as one of a tokenizer no longer counting
 */
export function tokenCount(t) {
    const element = document.createElement('span');
    element.className = 'token-count';
    const approx = document.createElement('span');
    approx.className = 'token_count_approx';
    const value = document.createElement('span');
    value.className = 'token-count-value';
    const basis = document.createElement('span');
    basis.className = 'token_count_basis';
    element.append(approx, value, basis);
    const clear = () => {
        approx.textContent = '';
        value.textContent = '';
        basis.replaceChildren();
        element.removeAttribute('title');
    };
    return {
        element,
        forget: clear,
        show(counted, current) {
            element.toggleAttribute('aria-busy', !current);
            if (!counted) {
                if (current) {
                    clear();
                } else if (value.textContent === '') {
                    value.textContent = '…';
                }
                return;
            }
            value.textContent = `${counted.count}t`;
            element.title = t`${counted.count} tokens`;
            const tokenizer = /** @type {{ basis?: string, messages?: { unknownModel?: unknown } } | null | undefined} */ (counted.tokenizer);
            const estimated = tokenizer?.basis === 'unknown' || tokenizer?.basis === 'failed';
            approx.textContent = estimated ? '~' : '';
            basis.replaceChildren();
            if (estimated) {
                const marker = document.createElement('i');
                marker.className = 'fa-solid fa-circle-question';
                if (typeof tokenizer?.messages?.unknownModel === 'string') marker.title = tokenizer.messages.unknownModel;
                basis.append(marker);
            }
        },
    };
}
