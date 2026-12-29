import { textString } from '@st/protocol/text';
import { expect, test, vi } from 'vite-plus/test';
import type { TokenCount } from '../../protocol.ts';
import { shownCount } from '../count.ts';

test('an estimate is replaced once the server can count', async () => {
    const host = document.createElement('div');
    const recounts = new Set<() => void>();
    let answer: TokenCount = { count: 9, estimate: 'Estimated.' };
    const ask = vi.fn(async () => answer);
    const shown = shownCount(host, textString, { ask, recounts });
    shown.show('Where is the book?');
    await vi.waitFor(() => expect(host.textContent).toBe('~9t'));

    answer = { count: 6, estimate: null };
    for (const recount of recounts) recount();
    await vi.waitFor(() => expect(host.textContent).toBe('6t'));
    expect(ask).toHaveBeenCalledTimes(2);

    shown.stop();
    expect(recounts.size).toBe(0);
});
