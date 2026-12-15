import type { Client, PageWindow } from '@st/page/client';
import type { ChatOwner } from '@st/protocol';
import { VIEW } from '../protocol.ts';
import type { Go, ListView, OpenedPage, Tab } from '../protocol.ts';

// Opens a page from the tab `from`, or from none (`tabs.openPage`): its tab's session and that session's client, or
// why it couldn't.
export type PageOpener = (
    page: string,
    from: string | null,
) => Promise<{ client: Client; session: string } | { error: string }>;

// The window's one way to open a page. `shown` runs once the page's tab is the active one, drawn.
export function pageOpener(window: PageWindow, shown: () => void): PageOpener {
    return async (page, from) => {
        const opened = await window.home.send('tabs.openPage', { page, from });
        if (!opened.ok) return { error: opened.error };
        shown();
        const { session } = opened.outcome as OpenedPage;
        return { client: window.client(session), session };
    };
}

// What old code asks of the window's tabs: its requests act for the chat tab's session (docs/design/tabs.md, stage 1).
// `shown` runs once a tab it shows is the active one, drawn.
export function tabsCompat(window: PageWindow, openPage: PageOpener, shown: () => void) {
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
            if (!opened.ok) return opened.error;
            shown();
            return null;
        },
        // Opens the page from the tab the old page is drawn for: the chat tab, or while there is none the tab shown, as
        // old code acts for the window's own session then.
        openPage: (page: string) => openPage(page, chatTab()?.id ?? active()?.id ?? null),
        // Opens the page from the tab the window shows, for what is outside every tab (the top bar, the palette).
        // Called as the input that opens it is handled, that is the tab the user saw.
        openPageFromShown: (page: string) => openPage(page, active()?.id ?? null),
    };
}

export type TabsCompat = ReturnType<typeof tabsCompat>;
