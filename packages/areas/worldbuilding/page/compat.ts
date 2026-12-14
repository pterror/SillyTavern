import { createEffect, createMemo, createRoot, createSignal } from 'solid-js';
import type { Client } from '@st/page/client';
import { PAGE, WORLDS_VIEW } from '../protocol.ts';
import type { NavigationTarget, World, WorldsView } from '../protocol.ts';
import { chatCards } from './ChatCard.tsx';
import type { TextPorts } from './Text.tsx';

// What the old page asks the worldbuilding page to show. `character` is the character's entity id.
export type Target = NavigationTarget | { import: File };

// What a page tab is asked to show: `target`; 'any', what it shows, or the last world when it shows none yet; 'wait',
// nothing yet, while an open that may have made the tab is unanswered; null, nothing.
export type Asked = { target: Target } | 'any' | 'wait' | null;

// `notify`: the app's toast; with `action`, a button on it that runs `run`. `text`: the app's reader and editor.
export type OldPage = {
    notify(notice: string, action?: { label: string; run: () => void }): void;
    text: TextPorts;
};

// Opens a page's tab: the client of its session, or why it couldn't.
export type OpenPage = (page: string) => Promise<{ client: Client } | { error: string }>;

// `client`: the old page's, which the chat's cards and the world list old code reads are drawn from. `openPage` opens the
// page's tab for what the old page asks.
export function worldbuildingCompat(client: Client, openPage: OpenPage, old: OldPage) {
    const [opening, setOpening] = createSignal(0);
    const [asked, setAsked] = createSignal<ReadonlyMap<Client, { target: Target } | 'any'>>(new Map());
    const open = async (target: Target | null, opener: OpenPage = openPage) => {
        setOpening((count) => count + 1);
        const opened = await opener(PAGE.id);
        if ('client' in opened) {
            setAsked((now) => new Map(now).set(opened.client, target === null ? 'any' : { target }));
        }
        setOpening((count) => count - 1);
        if ('error' in opened) old.notify(opened.error);
    };
    const worldsView = client.view<WorldsView>(WORLDS_VIEW);
    const worlds = (): World[] | null => worldsView()?.worlds ?? null;
    const cards = chatCards(client, old.text, (at) => void open({ kind: 'at', ...at }));
    return {
        // What the page in the tab of `tab` (its session's client) is asked to show.
        asked: (tab: Client): Asked => asked().get(tab) ?? (opening() > 0 ? 'wait' : null),
        // The page in the tab of `tab` took what it was asked.
        took: (tab: Client) => {
            setAsked((now) => {
                const next = new Map(now);
                next.delete(tab);
                return next;
            });
        },
        // Shows what the page showed, opening its tab with `opener`.
        open: (opener: OpenPage) => open(null, opener),
        openWorld: (world: string) => open({ kind: 'named', world, uid: null }),
        // An entry by its world's and its own ids.
        openEntryAt: (book: string, entry: string) => open({ kind: 'at', book, entry }),
        openCharacterBook: (character: string) => open({ kind: 'character', character }),
        importWorld: (file: File) => open({ import: file }),
        peek: cards.peek,
        // On a phone: the card comes up from the bottom, with Open.
        tap: cards.tap,
        unpeek: cards.unpeek,
        ChatCard: cards.Card,
        // Null until the server's first answer is here.
        worlds,
        // Runs `run` whenever a world is made, renamed, deleted or its use in every chat changes.
        watchWorlds(run: () => void) {
            createRoot(() => {
                const key = createMemo(() =>
                    JSON.stringify(worlds()?.map(({ id, name, isGlobal }) => [id, name, isGlobal])),
                );
                createEffect(key, () => run(), { defer: true });
            });
        },
        // `changes` are written together; null when they were, else why not.
        async setGlobal(changes: { book: string; isGlobal: boolean }[]): Promise<string | null> {
            const globalWorldsChange = await client.send('worldbuilding.setGlobal', { changes });
            return globalWorldsChange.ok ? null : globalWorldsChange.error;
        },
    };
}

export type WorldbuildingCompat = ReturnType<typeof worldbuildingCompat>;
