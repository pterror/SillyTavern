import { createEffect, createMemo, createRoot, createSignal } from 'solid-js';
import type { ActionResult, Client } from '@st/page/client';
import { WORLDS_VIEW } from '../protocol.ts';
import type { NavigationTarget, World, WorldsView } from '../protocol.ts';
import { chatCards } from './ChatCard.tsx';
import type { TextPorts } from './Text.tsx';

// What the old page asks the worldbuilding page to show. `character` is the character's entity id.
export type Target = NavigationTarget | { import: File };

// `notify`: the app's toast; with `action`, a button on it that runs `run`. `text`: the app's reader and editor.
export type OldPage = {
    showPane(): void;
    notify(notice: string, action?: { label: string; run: () => void }): void;
    text: TextPorts;
};

export function worldbuildingCompat(client: Client, old: OldPage) {
    const [visible, setVisible] = createSignal(false);
    const [started, setStarted] = createSignal(false);
    const [target, setTarget] = createSignal<Target | null>(null);
    const worldsView = client.view<WorldsView>(WORLDS_VIEW);
    const worlds = (): World[] | null => worldsView()?.worlds ?? null;
    const go = (next: Target) => {
        setTarget(next);
        setStarted(true);
    };
    const cards = chatCards(client, old.text, (at) => go({ kind: 'at', ...at }));
    return {
        visible,
        started,
        target,
        targetOpened: (next: Target, result: ActionResult) => {
            if (target() !== next) return;
            setTarget(null);
            if (result.ok) old.showPane();
        },
        setPaneVisible(open: boolean) {
            setVisible(open);
            if (open) setStarted(true);
        },
        openWorld: (world: string) => {
            go({ kind: 'named', world, uid: null });
        },
        openEntry: (world: string, uid: number) => {
            go({ kind: 'named', world, uid });
        },
        // An entry by its world's and its own ids.
        openEntryAt: (book: string, entry: string) => {
            go({ kind: 'at', book, entry });
        },
        peek: cards.peek,
        // On a phone: the card comes up from the bottom, with Open.
        tap: cards.tap,
        unpeek: cards.unpeek,
        ChatCard: cards.Card,
        openCharacterBook: (character: string) => {
            go({ kind: 'character', character });
        },
        importWorld: (file: File) => {
            go({ import: file });
        },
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
