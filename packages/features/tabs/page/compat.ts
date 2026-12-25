import type { Client, PageWindow } from '@st/page/client';
import type { OpenHow } from '@st/page/context';
import { VIEW } from '../protocol.ts';
import type { ListView, OpenedPage, Tab } from '../protocol.ts';

// `tabs.openPage` from tab `from` (or null). Resolves to the page tab's session and its client, or the error.
export type PageOpener = (
    page: string,
    from: string | null,
    how?: OpenHow,
) => Promise<{ client: Client; session: string } | { error: string }>;

// The window's only page opener. `shown` runs once the page's tab is active and rendered.
export function pageOpener(window: PageWindow, shown: () => void): PageOpener {
    return async (page, from, how = {}) => {
        const opened = await window.home.send('tabs.openPage', { page, from, ...how });
        if (!opened.ok) return { error: opened.error };
        shown();
        const { session } = opened.outcome as OpenedPage;
        return { client: window.client(session), session };
    };
}

// Tab access for legacy code, whose requests act for the session of the last active chat tab. `shown`
// runs once a tab it opened is active and rendered.
export function tabsCompat(window: PageWindow, openPage: PageOpener, shown: () => void) {
    const view = window.home.view<ListView>(VIEW);
    const chatTab = (): Tab | null => {
        const list = view();
        return list?.tabs.find((tab) => tab.id === list.lastChat) ?? null;
    };
    const active = (): Tab | null => {
        const list = view();
        return list?.tabs.find((tab) => tab.id === list.active) ?? null;
    };
    return {
        view,
        chatTab,
        active,
        // `tabs.open`; `from` null or omitted: from the focused group's active tab. Resolves to the error, or null.
        open: async (
            history: string,
            {
                at,
                preview,
                new: separate,
                from,
            }: { at?: string | null; preview?: boolean; new?: boolean; from?: string | null } = {},
        ): Promise<string | null> => {
            await window.recall(history);
            const opened = await window.home.send('tabs.open', {
                history,
                ...(at === undefined ? {} : { at }),
                ...(preview === undefined ? {} : { preview }),
                ...(separate === undefined ? {} : { new: separate }),
                ...(from === undefined || from === null ? {} : { from }),
            });
            if (!opened.ok) return opened.error;
            shown();
            return null;
        },
        // Opens from the tab the legacy page renders for: the chat tab, else the active tab, since legacy code then
        // acts for the window's home session.
        openPage: (page: string, how?: OpenHow) => openPage(page, chatTab()?.id ?? active()?.id ?? null, how),
        // Opens from the active tab, for UI outside any tab (top bar, palette). Call while handling the input, so the
        // active tab is the one the user saw.
        openPageFromShown: (page: string, how?: OpenHow) => openPage(page, active()?.id ?? null, how),
    };
}

export type TabsCompat = ReturnType<typeof tabsCompat>;
