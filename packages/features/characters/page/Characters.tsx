import { For, createEffect, createSignal, onCleanup, onSettled } from 'solid-js';
import { useTab, useUi } from '@st/page/context';

// Elements the old page draws the list's controls, rows and favorites into.
export type Hosts = {
    favs: HTMLElement;
    rows: HTMLElement;
    pagination: HTMLElement;
    search: HTMLElement;
    sort: HTMLElement;
    saved: HTMLElement;
    tagFilters: HTMLElement;
    folderBreadcrumbs: HTMLElement;
    bulk: HTMLElement;
    searchForm: HTMLElement;
    searchButton: HTMLElement;
};

// Call `shown` when the tab is shown again (a hidden list refreshes then); `dispose` unmounts.
export type Mounted = { shown(): void; toggleGrid(): void; dispose(): void };

// Header buttons; `OldPage.run` performs them.
export type Action = 'create' | 'import' | 'externalImport' | 'newGroup' | 'tags';

export type OldPage = {
    // Draws a list bound to the session's view settings (`character_list/…`) into `hosts`. `root` receives the bulk
    // command keys; `grid` is called now and on each change with whether rows are drawn as a grid.
    mount(
        hosts: Hosts,
        where: { session: string; tab: string; root: HTMLElement; grid: (grid: boolean) => void },
    ): Mounted;
    // Runs a header action in `session`'s tab and reveals the result there. `event`'s modifiers decide how anything it
    // opens is opened.
    run(action: Action, session: string, event?: Event): void;
};

const ACTIONS: { action: Action; icon: string; label: string }[] = [
    { action: 'create', icon: 'fa-user-plus', label: 'Create New Character' },
    { action: 'import', icon: 'fa-file-import', label: 'Import Character from File' },
    { action: 'externalImport', icon: 'fa-cloud-arrow-down', label: 'Import content from external URL' },
    { action: 'newGroup', icon: 'fa-users-gear', label: 'Create New Chat Group' },
    { action: 'tags', icon: 'fa-tags', label: 'View all tags' },
];

export function Characters(props: { old: OldPage }) {
    const { t, commands } = useUi();
    const tab = useTab();
    const [grid, setGrid] = createSignal(false);
    const hosts = {} as Hosts;
    const host =
        <K extends keyof Hosts>(name: K) =>
        (element: HTMLElement) => {
            hosts[name] = element;
        };
    let root: HTMLDivElement | undefined;
    let mounted: Mounted | null = null;
    onSettled(() => {
        if (!root) return;
        mounted = props.old.mount(hosts, { session: tab.session(), tab: tab.id, root, grid: setGrid });
        return () => {
            mounted?.dispose();
            mounted = null;
        };
    });
    createEffect(tab.active, (shown) => {
        if (shown) mounted?.shown();
    });
    const run = (action: Action, event?: Event) => {
        props.old.run(action, tab.session(), event);
    };
    const toggleSearch = () => {
        hosts.searchButton.click();
    };
    const toggleGrid = () => {
        mounted?.toggleGrid();
    };
    onCleanup(
        commands.register([
            ...ACTIONS.map(({ action, icon, label }) => ({
                id: `characters.${action}`,
                label: t(label),
                category: t('Characters'),
                icon,
                when: tab.active,
                run: (event: Event) => run(action, event),
            })),
            {
                id: 'characters.search',
                label: t('Toggle search bar'),
                category: t('Characters'),
                icon: 'fa-search',
                when: tab.active,
                run: toggleSearch,
            },
            {
                id: 'characters.grid',
                label: t('Toggle character grid view'),
                category: t('Characters'),
                icon: 'fa-table-cells-large',
                when: tab.active,
                run: toggleGrid,
            },
        ]),
    );

    return (
        <div
            class={['characters-page', { grid: grid() }]}
            ref={(element: HTMLDivElement) => {
                root = element;
            }}
        >
            <div
                class="characters-page-favs hotswap avatars_inline scroll-reset-container expander"
                ref={host('favs')}
            />
            <div class="characters-page-top">
                <div class="characters-page-buttons">
                    <For each={ACTIONS}>
                        {({ action, icon, label }) => (
                            <button
                                type="button"
                                class={`menu_button fa-solid ${icon}`}
                                data-action={action}
                                title={t(label)}
                                aria-label={t(label)}
                                onClick={(event) => run(action, event)}
                            />
                        )}
                    </For>
                    <span class="characters-page-sort" ref={host('sort')} />
                    <button
                        type="button"
                        class="right_menu_button fa-fw fa-solid fa-search"
                        data-action="search"
                        title={t('Toggle search bar')}
                        aria-label={t('Toggle search bar')}
                        ref={host('searchButton')}
                    />
                </div>
                <div class="characters-page-search" ref={host('searchForm')}>
                    <div ref={host('saved')} />
                    <div class="text_pole textarea_compact width100p characters-page-search-box" ref={host('search')} />
                </div>
                <div class="rm_tag_controls">
                    <div class="tags rm_tag_filter" ref={host('tagFilters')} />
                    <div class="st-folder-breadcrumbs" ref={host('folderBreadcrumbs')} />
                </div>
            </div>
            <div class="characters-page-pagination">
                <button
                    type="button"
                    class="menu_button fa-solid fa-table-cells-large"
                    data-action="grid"
                    title={t('Toggle character grid view')}
                    aria-label={t('Toggle character grid view')}
                    aria-pressed={grid() ? 'true' : 'false'}
                    onClick={toggleGrid}
                />
                <span class="characters-page-bulk" ref={host('bulk')} />
                <div ref={host('pagination')} />
            </div>
            <div class="characters-page-rows flexFlowColumn" ref={host('rows')} />
        </div>
    );
}
