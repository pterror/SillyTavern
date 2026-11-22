import { createSignal } from 'solid-js';
import type { Client } from '@st/page/client';
import type { Of } from '../protocol.ts';

export function recentHistoryCompat(client: Client) {
    const [visible, setVisible] = createSignal<Of | null>(null);
    return {
        visible,
        /** @returns why it didn't open, or null */
        async open(of: Of): Promise<string | null> {
            const answer = await client.send('recentHistory.open', { of });
            if (!answer.ok) return answer.error;
            setVisible(of);
            return null;
        },
        close() {
            setVisible(null);
            void client.send('recentHistory.close', {});
        },
    };
}

export type RecentHistoryCompat = ReturnType<typeof recentHistoryCompat>;
