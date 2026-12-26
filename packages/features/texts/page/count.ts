import type { Counted, TextCount } from '@st/page/text-box';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import type { TokenCount } from '../protocol.ts';

/**
 * Shows how many tokens a text has: as the caller says where it says so, else as `ask` answers, which is asked one text
 * at a time and may answer null. After a change of the text, the count before is kept, marked as busy, until the one of
 * the new text comes.
 */
export function shownCount(
    host: HTMLElement,
    t: (text: Text) => string,
    ask: ((text: string) => Promise<TokenCount | null>) | null,
): TextCount {
    const element = document.createElement('span');
    element.className = 'token-count';
    host.append(element);
    let wanted = '';
    let isAsking = false;
    let isStopped = false;

    const draw = ({ count, estimate }: TokenCount) => {
        element.ariaBusy = 'false';
        element.textContent = `${estimate === null ? '' : '~'}${count}t`;
        element.title = [t(text`${count} tokens`), estimate ?? ''].filter((line) => line !== '').join('\n');
    };
    const count = async (from: (text: string) => Promise<TokenCount | null>) => {
        if (isAsking) return;
        isAsking = true;
        let asked: string;
        let answer: TokenCount | null;
        do {
            asked = wanted;
            answer = await from(asked);
        } while (asked !== wanted && !isStopped);
        isAsking = false;
        if (answer === null) element.ariaBusy = 'false';
        else draw(answer);
    };
    return {
        show(shown: string, counted?: Counted) {
            wanted = shown;
            if (counted !== undefined && counted.text === shown && counted.count !== null) {
                draw({ count: counted.count, estimate: null });
                return;
            }
            element.ariaBusy = 'true';
            if (counted === undefined && ask !== null) void count(ask);
        },
        stop() {
            isStopped = true;
            element.remove();
        },
    };
}
