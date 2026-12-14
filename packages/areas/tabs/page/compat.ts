import type { Client } from '@st/page/client';
import type { ChatOwner } from '@st/protocol';
import { VIEW } from '../protocol.ts';
import type { Go, ListView, Tab } from '../protocol.ts';

// What old code asks of the window's tabs: its requests act for the chat tab's session (docs/design/tabs.md, stage 1).
export function tabsCompat(client: Client) {
    const view = client.view<ListView>(VIEW);
    const chatTab = (): Tab | null => view()?.tabs.find((tab) => tab.kind === 'chat') ?? null;
    return {
        view,
        chatTab,
        active: (): Tab | null => {
            const list = view();
            return list?.tabs.find((tab) => tab.id === list.active) ?? null;
        },
        // Shows the chat in the chat tab, making one if there is none; why it couldn't, or null.
        open: async (chat: ChatOwner, go?: Go): Promise<string | null> => {
            const opened = await client.send('tabs.open', go === undefined ? { chat } : { chat, go });
            return opened.ok ? null : opened.error;
        },
    };
}

export type TabsCompat = ReturnType<typeof tabsCompat>;
