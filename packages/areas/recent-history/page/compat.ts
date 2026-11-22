import { createSignal } from 'solid-js';
import type { Client } from '@st/page/client';
import type { Of } from '../protocol.ts';

export function recentHistoryCompat(client: Client) {
    const [openHistory, setOpenHistory] = createSignal<Of | null>(null);
    return {
        openHistory,
        /** @returns why it didn't open, or null */
        async open(of: Of): Promise<string | null> {
            const historyPanel = await client.send('recentHistory.open', { of });
            if (!historyPanel.ok) return historyPanel.error;
            setOpenHistory(of);
            return null;
        },
        close() {
            setOpenHistory(null);
            void client.send('recentHistory.close', {});
        },
    };
}

export type RecentHistoryCompat = ReturnType<typeof recentHistoryCompat>;
