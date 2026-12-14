import type { Client, PageWindow } from '@st/page/client';
import type { ChatOwner } from '@st/protocol';
import { HOME, VIEW } from '../protocol.ts';
import type { Go, ListView, OpenedPage, Tab } from '../protocol.ts';

// What old code asks of the window's tabs: its requests act for the chat tab's session (docs/design/tabs.md, stage 1).
export function tabsCompat(window: PageWindow) {
    const view = window.home.view<ListView>(VIEW);
    const chatTab = (): Tab | null => view()?.tabs.find((tab) => tab.kind === 'chat') ?? null;
    const active = (): Tab | null => {
        const list = view();
        return list?.tabs.find((tab) => tab.id === list.active) ?? null;
    };
    return {
        view,
        chatTab,
        active,
        // Shows the chat in the chat tab, making one if there is none; why it couldn't, or null.
        open: async (chat: ChatOwner, go?: Go): Promise<string | null> => {
            const opened = await window.home.send('tabs.open', go === undefined ? { chat } : { chat, go });
            return opened.ok ? null : opened.error;
        },
        // Opens the page from the active tab (`tabs.openPage`): the client of its tab's session, or why it couldn't.
        openPage: async (page: string): Promise<{ client: Client } | { error: string }> => {
            const opened = await window.home.send('tabs.openPage', { page, from: active()?.id ?? HOME });
            if (!opened.ok) return { error: opened.error };
            return { client: window.client((opened.outcome as OpenedPage).session) };
        },
    };
}

export type TabsCompat = ReturnType<typeof tabsCompat>;
