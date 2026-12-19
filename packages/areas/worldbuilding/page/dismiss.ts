import { float } from '@st/page/popover';
import type { Align } from '@st/page/popover';

// Positions `inside()` against its opening button (else its container) and calls `close` on Escape or a press outside
// both.
export function dismissOn(
    inside: () => HTMLElement | undefined,
    close: () => void,
    opener?: () => HTMLElement | undefined,
    options: { align?: Align; framed?: boolean } = {},
) {
    const anchor = () => opener?.() ?? inside()?.parentElement ?? undefined;
    float(inside, { anchor, close, also: () => [anchor()], ...options });
}
