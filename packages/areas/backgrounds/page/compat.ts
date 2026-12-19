import { SHOWN_VIEW } from '../protocol.ts';
import type { ShownView } from '../protocol.ts';
import type { Client } from '@st/page/client';

// Background settings for legacy code, resolved for `client`'s tab.
export function backgroundsCompat(client: Client) {
    const shown = client.view<ShownView>(SHOWN_VIEW);
    return {
        animatedThumbnails: () => shown()?.animatedThumbnails ?? true,
    };
}

export type BackgroundsCompat = ReturnType<typeof backgroundsCompat>;
