import { createSignal } from 'solid-js';
import type { Client } from '@st/page/client';
import { PAGE, WORLDS_VIEW } from '../protocol.ts';
import type { NavigationTarget, World, WorldsView } from '../protocol.ts';
import { chatCards } from './ChatCard.tsx';
import type { TextPorts } from './Text.tsx';

// 'wait': an open that may have created the tab is still pending; null: nothing asked.
export type Asked = { target: NavigationTarget } | 'wait' | null;

// `failed`: says that something failed. `text`: the app's text reader/editor.
export type OldPage = {
    failed(why: string): void;
    text: TextPorts;
};

// Opens a page's tab; resolves to its session's client, or an error.
export type OpenPage = (page: string) => Promise<{ client: Client } | { error: string }>;

// `client`: the legacy page's client, which backs chat hover cards and the world list legacy code reads. `openPage`
// opens the page's tab for legacy navigation requests.
export function worldbuildingCompat(client: Client, openPage: OpenPage, old: OldPage) {
    const [opening, setOpening] = createSignal(0);
    const [asked, setAsked] = createSignal<ReadonlyMap<Client, { target: NavigationTarget }>>(new Map());
    const open = async (target: NavigationTarget) => {
        setOpening((count) => count + 1);
        const opened = await openPage(PAGE.id);
        if ('client' in opened) {
            setAsked((now) => new Map(now).set(opened.client, { target }));
        }
        setOpening((count) => count - 1);
        if ('error' in opened) old.failed(opened.error);
    };
    const worldsView = client.view<WorldsView>(WORLDS_VIEW);
    const worlds = (): World[] | null => worldsView()?.worlds ?? null;
    const cards = chatCards(client, old.text, (at) => void open({ kind: 'at', ...at }));
    return {
        asked: (tab: Client): Asked => asked().get(tab) ?? (opening() > 0 ? 'wait' : null),
        // The page in `tab` consumed its request.
        took: (tab: Client) => {
            setAsked((now) => {
                const next = new Map(now);
                next.delete(tab);
                return next;
            });
        },
        openLorebook: (book: string) => open({ kind: 'at', book, entry: null }),
        openEntryAt: (book: string, entry: string) => open({ kind: 'at', book, entry }),
        peek: cards.peek,
        // Phone: opens the card as a bottom sheet with Open.
        tap: cards.tap,
        unpeek: cards.unpeek,
        ChatCard: cards.Card,
        // Null until the server's first answer.
        worlds,
    };
}

export type WorldbuildingCompat = ReturnType<typeof worldbuildingCompat>;
