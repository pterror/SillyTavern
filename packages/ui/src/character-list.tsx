import { createEffect, createRoot } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { CharacterList } from '@st/character-browser/page';
import type { ListHandle, MenuRow } from '@st/character-browser/page';
import { ImportUrls, SwapQuestion, createImports, watchJobs } from '@st/characters/page';
import type { ImportTo } from '@st/characters/page';
import type { View } from '@st/kit';
import { iconClass, toElement, viewOf } from '@st/kit/host';
import type { AppClient, AppNotices } from '@st/page/app';
import type { Anchor } from '@st/page/command-surfaces';
import type { Command } from '@st/page/commands';
import { useTab } from '@st/page/context';
import { FindTag, findTags } from '@st/tags/page';
import type { Text } from '@st/protocol/text';
import type { Upload } from '@st/protocol/upload';
import type { CharacterActions } from './character-actions.ts';
import { listenForDrops } from './file-drops.ts';

/** The pages with the character list, and what is imported from them or dropped on the window. */
export function characterLists(options: {
    /** The window's. */
    home: AppClient;
    /** Of the old code's tab: what isn't imported from a list acts for it. */
    client: AppClient;
    notices: AppNotices;
    t: (text: Text | string) => string;
    ask: <A>(draw: (answer: (value: A) => void) => View) => Promise<A>;
    openMenu: (anchor: Anchor, commands: readonly Command[], separated: ReadonlySet<string>) => void;
    animated: () => boolean;
    heldOpen: (event: Event | undefined) => boolean;
    // These two resolve to why it failed, or null.
    edit: (character: string, how: { permanent: boolean }) => Promise<string | null>;
    create: (how: { permanent: boolean }) => Promise<string | null>;
    actions: CharacterActions;
    openTags: () => void;
    /** The session of the page's tab, which is opened if there is none. */
    openList: () => Promise<{ session: string } | { error: string }>;
}) {
    const { notices, t, heldOpen, actions } = options;
    // Those drawn, the one used last at the end.
    let drawn: { session: string; list: ListHandle }[] = [];
    let waiting: { session: string; character: string } | null = null;
    const failed = (why: string | null) => {
        if (why !== null) notices.failed(why);
    };

    /** In the page of `session`; without one or if it is closed, in the page used last. */
    const reveal = async (character: string, session?: string) => {
        const at = drawn.find((each) => each.session === session) ?? drawn.at(-1);
        if (at) {
            await at.list.reveal(character);
            return;
        }
        const opened = await options.openList();
        if ('error' in opened) {
            notices.failed(opened.error);
            return;
        }
        const now = drawn.find((each) => each.session === opened.session);
        if (now) await now.list.reveal(character);
        else waiting = { session: opened.session, character };
    };
    const imports = createImports({ client: options.client, notices });
    const importUrls = async (to: ImportTo = {}) => {
        const sources = await options.ask<string[] | null>((answer) => viewOf(ImportUrls, { answer }));
        if (sources !== null && sources.length > 0) failed(await imports.download(sources, to));
    };
    createRoot(() => watchJobs({ home: options.home, notices, finished: imports.finished }));

    const rowCommands = ({ character, leave }: MenuRow): Command[] => {
        const command = (id: string, label: string, icon: string, run: (event: Event) => Promise<string | null>) => ({
            id,
            label,
            category: t('Characters'),
            icon,
            run: (event: Event) => {
                leave();
                void run(event).then(failed);
            },
        });
        return [
            command('characters.edit', t('Edit'), 'fa-user-pen', (event) =>
                options.edit(character, { permanent: heldOpen(event) }),
            ),
            // Deleting is among what the list does with several.
            ...actions.all
                .filter(({ id }) => id !== 'character.delete')
                .map(({ id, label, icon, run }) =>
                    command(id, t(label), iconClass(icon), (event) => run([character], { preview: !heldOpen(event) })),
                ),
        ];
    };

    const Page = (): JSX.Element => {
        const tab = useTab();
        const session = tab.session();
        let list: ListHandle | undefined;
        const to = (): ImportTo => ({
            tags: list?.folderTags(),
            reveal: (character) => void reveal(character, session),
        });
        createEffect(tab.active, (isActive) => {
            const mine = drawn.find((each) => each.session === session);
            if (isActive && mine) drawn = [...drawn.filter((each) => each !== mine), mine];
        });
        return (
            <CharacterList
                ports={{
                    animated: options.animated,
                    findTags(client) {
                        const find = findTags(client);
                        return (term) => find(term);
                    },
                    tagField: (choose) => toElement(viewOf(FindTag, { choose })),
                    openTags: options.openTags,
                    open: (character, permanent) =>
                        actions.run('character.lastPoint', character, { from: tab.id, preview: !permanent }),
                    begin: (characters) => actions.run('states.begin', characters, { from: tab.id }),
                    delete: (characters) => actions.run('character.delete', characters),
                    askSwap: (name) => options.ask<boolean | null>((answer) => viewOf(SwapQuestion, { name, answer })),
                    menu(anchor, bulk, row) {
                        const first = row && bulk[0];
                        options.openMenu(
                            anchor,
                            [...(row ? rowCommands(row) : []), ...bulk],
                            new Set(first ? [first.id] : []),
                        );
                    },
                    create: (event) => void options.create({ permanent: heldOpen(event) }).then(failed),
                    importFiles: () => void imports.choose(to()),
                    importUrls: () => void importUrls(to()),
                    attach(handle) {
                        list = handle;
                        const mine = { session, list: handle };
                        drawn.push(mine);
                        if (waiting?.session === session) {
                            const { character } = waiting;
                            waiting = null;
                            void handle.reveal(character);
                        }
                        return () => {
                            drawn = drawn.filter((each) => each !== mine);
                        };
                    },
                }}
            />
        );
    };

    const dropped = (): ImportTo => {
        const last = drawn.at(-1);
        return {
            tags: last?.list.folderTags(),
            reveal: (character) => void reveal(character, last?.session),
        };
    };
    listenForDrops({
        files: (files) => void imports.files(files as unknown as readonly Upload[], dropped()),
        urls: (urls) => void imports.download(urls, dropped()).then(failed),
    });

    return {
        page: () => <Page />,
        importFromUrls: () => importUrls(dropped()),
        /** Asks for a card, and puts it in the place of `character`'s. */
        replaceFromFile: (character: string) => imports.choose({ over: character }),
        replaceFromUrl: (character: string, url: string) => imports.download([url], { over: character }),
    };
}
