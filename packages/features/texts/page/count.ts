import type { TextCount } from '@st/page/text-box';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';

/**
 * Shows the count of tokens that comes with a text. After a change of the text, the count before is kept, marked as
 * busy, until the one of the new text comes.
 */
export function shownCount(host: HTMLElement, t: (text: Text) => string): TextCount {
    const element = document.createElement('span');
    element.className = 'token-count';
    host.append(element);
    return {
        show(shown, counted) {
            const count = counted?.count ?? null;
            element.ariaBusy = String(counted !== undefined && counted.text !== shown);
            element.textContent = count === null ? '' : `${count}t`;
            element.title = count === null ? '' : t(text`${count} tokens`);
        },
        stop: () => element.remove(),
    };
}
