import type { Counted, TextCount } from '@st/page/text-box';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import type { TokenCount } from '../protocol.ts';

/**
 * Shows how many tokens a text has: as the caller says where it says so, else as `ask` answers, which is asked one text
 * at a time and may answer null. After a change of the text, the count before is kept, marked as busy, until the one of
 * the new text comes. `recounts`: called when `ask` may answer otherwise.
 */
export function shownCount(
    host: HTMLElement,
    t: (text: Text) => string,
    server: { ask: (text: string) => Promise<TokenCount | null>; recounts: Set<() => void> } | null,
): TextCount {
    const element = document.createElement('span');
    element.className = 'token-count';
    host.append(element);
    let wanted = '';
    let isAsking = false;
    let recounted = 0;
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
        let at: number;
        let answer: TokenCount | null;
        do {
            at = recounted;
            asked = wanted;
            answer = await from(asked);
        } while ((asked !== wanted || at !== recounted) && !isStopped);
        isAsking = false;
        if (answer === null) element.ariaBusy = 'false';
        else draw(answer);
    };
    const recount = () => {
        recounted++;
        if (server !== null) void count(server.ask);
    };
    server?.recounts.add(recount);
    return {
        show(shown: string, counted?: Counted) {
            wanted = shown;
            if (counted !== undefined && counted.text === shown && counted.count !== null) {
                draw({ count: counted.count, estimate: null });
                return;
            }
            element.ariaBusy = 'true';
            if (counted === undefined && server !== null) void count(server.ask);
        },
        stop() {
            isStopped = true;
            server?.recounts.delete(recount);
            element.remove();
        },
    };
}
