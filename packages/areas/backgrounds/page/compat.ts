import { SHOWN_VIEW } from '../protocol.ts';
import type { ShownView } from '../protocol.ts';
import type { Client } from '@st/page/client';

// What old code reads of the backgrounds settings, as the tab `client` acts for resolves them.
export function backgroundsCompat(client: Client) {
    const shown = client.view<ShownView>(SHOWN_VIEW);
    return {
        animatedThumbnails: () => shown()?.animatedThumbnails ?? true,
    };
}

export type BackgroundsCompat = ReturnType<typeof backgroundsCompat>;
