/**
 * @typedef {{ count: number, tokenizer?: unknown }} ShownCount
 */

/**
 * Token count element shared by text views and editors; it keeps a fixed size. A stale count (`current` false) stays
 * shown with `aria-busy` until the fresh one arrives; with nothing shown yet it shows `…`. `current` with no count
 * clears it.
 * @param {(strings: TemplateStringsArray, ...values: any[]) => string} t
 * @returns {{ element: HTMLElement, show: (counted: ShownCount | null | undefined, current: boolean) => void, forget: () => void }}
 *   `forget` clears the shown count, e.g. after a tokenizer change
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
