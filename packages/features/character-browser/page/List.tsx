import { For, Show, createEffect, createSignal, createUniqueId, flush, onCleanup, untrack } from 'solid-js';
import type { JSX } from '@solidjs/web';
import type { AppClient } from '@st/page/app';
import type { Anchor } from '@st/page/command-surfaces';
import type { Command } from '@st/page/commands';
import { useTab, useUi } from '@st/page/context';
import { onceQuiet } from '@st/page/quiet';
import { text } from '@st/protocol/text';
import type { Data } from '@st/protocol/text';
import { rowId } from '../protocol.ts';
import type { ListTag } from '../protocol.ts';
import { actionMenu, BulkControls, createCharacterActions, SelectToggle } from './Actions.tsx';
import type { BulkAction, MenuRow, RowActions } from './Actions.tsx';
import { BrowserPagination, BrowserRows, FolderLocation } from './Browser.tsx';
import { BulkTags } from './BulkTags.tsx';
import type { BulkTagView } from './BulkTags.tsx';
import { elementId } from './controls.ts';
import { FolderBreadcrumbs } from './FolderBreadcrumbs.tsx';
import { createListModel } from './model.ts';
import type { Leaving } from './model.ts';
import { createPlace } from './place.ts';
import type { ListPlace } from './place.ts';
import { chipOf, imageOf } from './rows.ts';
import { SavedViews } from './SavedViews.tsx';
import { Search, SortPicker } from './Search.tsx';
import { TagFilters } from './TagFilters.tsx';
import { createSlices } from './slices.ts';
import { createUnread } from './unread.ts';

const FLASH_MS = 5000;

/** A tab's list, for what is started elsewhere. */
export type ListHandle = {
    /** Scrolls to the character and flashes it. Resolves to false if the list doesn't have it. */
    reveal: (character: string) => Promise<boolean>;
    /** The tags that what is imported from here gets. */
    folderTags: () => string[];
};

export type ListPorts = {
    /** As the setting for animated thumbnails has it. */
    animated: () => boolean;
    findTags: (client: AppClient) => (term: string) => Promise<readonly ListTag[]>;
    /** Draws a field that finds or makes a tag, and gives its id. */
    tagField: (choose: (tag: string) => Promise<unknown>) => JSX.Element;
    openTags: () => void;
    // These resolve to why it failed, or null.
    open: (character: string, permanent: boolean) => Promise<string | null>;
    begin: (characters: string[]) => Promise<string | null>;
    delete: (characters: string[]) => Promise<string | null>;
    /**
     * Whether those whose description names {{char}} or {{user}}, as that of `name`, go in Personas as copies with the
     * two swapped. Null: none goes in.
     */
    askSwap: (name: string) => Promise<boolean | null>;
    /** Opens a menu of `bulk`; on a row, with what to do with its character too. */
    menu: (anchor: Anchor, bulk: Command[], row: MenuRow | undefined) => void;
    create: (event: Event) => void;
    importFiles: () => void;
    importUrls: () => void;
    /** Told of the list while it is drawn; what it returns ends that. */
    attach: (list: ListHandle) => () => void;
};

const throwIf = (why: string | null) => {
    if (why !== null) throw new Error(why);
};

function flashed(row: HTMLElement) {
    row.classList.add('flash', 'animated');
    row.style.setProperty('--animation-duration', '2000ms');
    onceQuiet(() => {
        row.classList.remove('flash', 'animated');
    }, FLASH_MS).ask();
}

/** The character list of a tab. */
export function CharacterList(props: { ports: ListPorts }) {
    const { t, commands, notices } = useUi();
    const tab = useTab();
    const idPrefix = createUniqueId();
    const [scroller, setScroller] = createSignal<HTMLDivElement>();
    let searchArea: HTMLDivElement | undefined;
    let place: ListPlace | undefined;

    // Where to scroll once the rows that were asked for are there.
    let next: { to: Leaving | 'keep'; top: number } | null = null;
    const leaving = (to: Leaving, arrived: Promise<unknown>) => {
        const list = scroller();
        if (!list) return;
        const { scrollTop, scrollHeight, clientHeight } = list;
        const isKept = to === 'next' ? scrollTop + clientHeight < scrollHeight - 1 : to === 'previous' && scrollTop > 1;
        const mine = { to: isKept ? ('keep' as const) : to, top: scrollTop };
        next = mine;
        place?.leave();
        void arrived.then(() => {
            if (next !== mine) return;
            next = null;
            place?.back();
        });
    };
    const model = createListModel({
        client: tab.client,
        notices,
        isAnimated: () => props.ports.animated(),
        findTags: props.ports.findTags(tab.client),
        openTags: () => props.ports.openTags(),
        leaving,
    });
    const { browser, controls, controlPorts, selection } = model;
    const isGrid = () => model.state()?.grid !== false;
    const isSearchShown = () => model.state()?.searchForm === true;

    // ----- Where the list is scrolled to -----

    let unread: ReturnType<typeof createUnread> | undefined;
    createEffect(scroller, (list) => {
        if (!list) return;
        const isShown = () => list.isConnected && list.checkVisibility();
        const withKey = (act: (key: string) => void) => {
            const key = model.list()?.key;
            if (key !== undefined) act(key);
        };
        const kept = createPlace(list, isShown, model.storePlace);
        const divider = createUnread(list, {
            label: t('↑ Unread ↑'),
            shown: isShown,
            read: (rows) => withKey((key) => model.read(key, rows)),
            unread: (position) => withKey((key) => model.unread(key, position)),
        });
        place = kept;
        unread = divider;
        return () => {
            kept.dispose();
            divider.dispose();
            place = undefined;
            unread = undefined;
        };
    });
    let shownPage: string | null = null;
    const pageOf = () => {
        const view = model.list();
        return view && model.state() ? `${view.size} ${view.page} ${view.key}` : '';
    };
    const drawing = createSlices({
        rows: () => browser.view().rows,
        page: pageOf,
        atOnce() {
            if (shownPage === null) {
                const { place: stored = null, size = 0 } = untrack(model.state) ?? {};
                return stored === null || size === 0 ? 0 : stored.position % size;
            }
            const isFromTop = next === null || (next.to === 'keep' ? next.top === 0 : next.to !== 'previous');
            return isFromTop ? 0 : Infinity;
        },
    });
    createEffect(
        () => {
            const view = model.list();
            const list = scroller();
            if (!view || !list || !model.state()) return null;
            const rows = drawing.rows().map(({ id }) => id);
            return {
                list,
                rows,
                visit: `${view.page} ${view.key}`,
                page: pageOf(),
                unread: drawing.isWhole() ? view.unread : null,
            };
        },
        (drawn) => {
            if (!drawn || !place) return;
            const { list, visit, page } = drawn;
            if (drawn.unread) unread?.draw(visit, drawn.unread);
            const isFirst = shownPage === null;
            const isOther = shownPage !== page;
            shownPage = page;
            if (isFirst) {
                place.resume(model.state()?.place ?? null);
                return;
            }
            if (!next || !isOther) {
                place.drawn();
                return;
            }
            const { to, top } = next;
            next = null;
            place.scrollTo(to === 'previous' ? list.scrollHeight : to === 'keep' ? top : 0);
        },
    );
    onCleanup(
        props.ports.attach({
            async reveal(character) {
                if (!(await model.reveal(rowId('character', character)))) return false;
                drawing.finish();
                const list = scroller();
                const row = list?.querySelector<HTMLElement>(`.character_select[data-avatar="${character}"]`);
                if (!list || !row) return false;
                row.scrollIntoView({ block: 'nearest' });
                place?.scrollTo(list.scrollTop);
                flashed(row);
                return true;
            },
            folderTags: model.folderTags,
        }),
    );

    // ----- What is gone -----

    createEffect(
        () => {
            const { view = null, tags = 0 } = model.gone() ?? {};
            return view === null && tags === 0 ? null : { view, tags };
        },
        (gone) => {
            if (!gone) return;
            const { view, tags } = gone;
            if (view !== null)
                notices.show({
                    tone: 'info',
                    text: text`The view “${view as Data}” no longer exists.`,
                });
            if (tags > 0)
                notices.show({
                    tone: 'info',
                    text:
                        tags === 1
                            ? text`A filter was removed because its tag no longer exists.`
                            : text`${tags} filters were removed because their tags no longer exist.`,
                });
            model.dropGone();
        },
    );

    // ----- What is done with characters -----

    // In all of these, `only`: that character alone, in place of what is selected.
    const [tagging, setTagging] = createSignal<(BulkTagView & { only: string | undefined }) | null>(null);
    const withTags = (change: (tags: BulkTagView['tags']) => BulkTagView['tags']) =>
        void setTagging((now) => now && { ...now, tags: change(now.tags) });
    const removeTags = async (ids: string[]) => {
        if (ids.length > 0) await selection.run({ action: 'tagRemove', tags: ids, only: tagging()?.only });
        withTags((tags) => tags.filter((tag) => !ids.includes(tag.id)));
    };
    const addTag = async (id: string) => {
        const { tags } = await selection.run({ action: 'tagAdd', tags: [id], only: tagging()?.only });
        withTags((now) => [
            ...now.filter((tag) => !tags.some((each) => each.id === tag.id)),
            ...tags.map((tag) => chipOf(tag, { removable: true })),
        ]);
    };
    const openTagging = async (only?: string) => {
        const [{ count, sample }, shared] = await Promise.all([selection.summary(only), selection.sharedTags(only)]);
        if (count === 0) throw new Error(t('None of the selected characters exist anymore.'));
        setTagging({
            only,
            count,
            samples: sample.map(({ name, picture }) => ({ name, image: imageOf(picture, props.ports.animated()) })),
            tags: shared.map((tag) => chipOf(tag, { removable: true })),
        });
    };
    const putInPersonas = async (only?: string) => {
        const { asksSwap } = await selection.run({ action: 'persona', only });
        if (asksSwap === null) return;
        const swap = await props.ports.askSwap(asksSwap);
        if (swap !== null) await selection.run({ action: 'persona', swap, only });
    };
    const bulk: Record<BulkAction, (only?: string) => Promise<unknown>> = {
        begin: async (only) => {
            throwIf(await props.ports.begin(await selection.ids(only)));
        },
        favorite: (only) => selection.run({ action: 'favorite', only }),
        tag: openTagging,
        duplicate: (only) => selection.run({ action: 'duplicate', only }),
        persona: putInPersonas,
        delete: async (only) => {
            throwIf(await props.ports.delete(await selection.ids(only)));
        },
    };
    const actions: Omit<RowActions, 'menu'> = {
        state: createCharacterActions(selection.view),
        ports: {
            mode: selection.mode,
            all: selection.all,
            toggle: selection.toggle,
            async activate(type, id, permanent) {
                if (type === 'folder') model.openFolder(id);
                else throwIf(await props.ports.open(id, permanent));
            },
            async bulk(action, only) {
                await bulk[action](only);
                // Tagging goes on with the selection until its dialog closes. What is done to one alone leaves the
                // selection as it is.
                if (action !== 'tag' && only === undefined) selection.mode(false);
            },
        },
    };
    const menuCommands = actionMenu(actions, t);
    const rowActions: RowActions = {
        ...actions,
        menu: (anchor, row) => {
            const bulkOf = row?.alone === true ? actionMenu(actions, t, () => true, row.character) : menuCommands;
            props.ports.menu(anchor, bulkOf, row);
        },
    };
    const openFavorite = (character: string, permanent: boolean) =>
        void actions.state.run(() => actions.ports.activate('character', character, permanent));

    // ----- The page's own buttons -----

    const toggleGrid = () => {
        model.show('grid', !isGrid());
    };
    const toggleSearch = () => {
        const isOpening = !isSearchShown();
        model.show('searchForm', isOpening);
        if (!isOpening) return;
        flush();
        searchArea?.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
    };
    const buttons = [
        {
            action: 'create',
            icon: 'fa-user-plus',
            label: 'Create New Character',
            run: (event: Event) => {
                props.ports.create(event);
            },
        },
        {
            action: 'import',
            icon: 'fa-file-import',
            label: 'Import Character from File',
            run: () => {
                props.ports.importFiles();
            },
        },
        {
            action: 'externalImport',
            icon: 'fa-cloud-arrow-down',
            label: 'Import content from external URL',
            run: () => {
                props.ports.importUrls();
            },
        },
        {
            action: 'tags',
            icon: 'fa-tags',
            label: 'View all tags',
            run: () => {
                props.ports.openTags();
            },
        },
    ];
    const command = (action: string, icon: string, label: string, run: (event: Event) => void): Command => ({
        id: `characters.${action}`,
        label: t(label),
        category: t('Characters'),
        icon,
        when: tab.active,
        run,
    });
    onCleanup(
        commands.register([
            ...buttons.map(({ action, icon, label, run }) => command(action, icon, label, run)),
            command('search', 'fa-search', 'Toggle search bar', toggleSearch),
            command('grid', 'fa-table-cells-large', 'Toggle character grid view', toggleGrid),
            ...actionMenu(actions, t, tab.active),
        ]),
    );

    return (
        <div class={['characters-page', { grid: isGrid() }]}>
            <div class="characters-page-favs hotswap avatars_inline scroll-reset-container expander">
                <For
                    each={model.favorites()}
                    fallback={
                        <small>
                            <span>
                                <i class="fa-solid fa-star" aria-hidden="true" />{' '}
                                {t('Favorite characters to add them to HotSwaps')}
                            </span>
                        </small>
                    }
                >
                    {(row) => (
                        <div
                            class="avatar inline_avatar flex alignitemscenter textAlignCenter character_select interactable"
                            data-avatar={row.id}
                            data-character-card={row.id}
                            aria-label={row.name}
                            role="button"
                            tabindex={0}
                            onClick={(event) => openFavorite(row.id, event.ctrlKey || event.altKey || event.metaKey)}
                            onAuxClick={(event) => {
                                if (event.button === 1) openFavorite(row.id, true);
                            }}
                            onKeyDown={(event) => {
                                if (event.key !== 'Enter' && event.key !== ' ') return;
                                event.preventDefault();
                                openFavorite(row.id, event.ctrlKey || event.altKey || event.metaKey);
                            }}
                        >
                            <img src={imageOf(row.picture, props.ports.animated())} alt={row.name} loading="lazy" />
                        </div>
                    )}
                </For>
            </div>
            <div class="characters-page-top">
                <div class="characters-page-buttons">
                    <For each={buttons}>
                        {({ action, icon, label, run }) => (
                            <button
                                type="button"
                                class={`menu_button fa-solid ${icon}`}
                                data-action={action}
                                title={t(label)}
                                aria-label={t(label)}
                                onClick={run}
                            />
                        )}
                    </For>
                    <span class="characters-page-sort">
                        <SortPicker controls={controls} ports={controlPorts} idPrefix={idPrefix} />
                    </span>
                    <button
                        type="button"
                        class={['right_menu_button fa-fw fa-solid fa-search', { active: isSearchShown() }]}
                        data-action="search"
                        title={t('Toggle search bar')}
                        aria-label={t('Toggle search bar')}
                        aria-expanded={isSearchShown() ? 'true' : 'false'}
                        aria-controls={elementId(idPrefix, 'search')}
                        onClick={toggleSearch}
                    />
                </div>
                <div
                    id={elementId(idPrefix, 'search')}
                    class="characters-page-search"
                    style={{ display: isSearchShown() ? undefined : 'none' }}
                    ref={(element) => {
                        searchArea = element;
                    }}
                >
                    <div>
                        <SavedViews controls={controls} ports={controlPorts} idPrefix={idPrefix} />
                    </div>
                    <div class="text_pole textarea_compact width100p characters-page-search-box">
                        <Search controls={controls} ports={controlPorts} idPrefix={idPrefix} />
                    </div>
                </div>
                <div class="rm_tag_controls">
                    <div class="tags rm_tag_filter">
                        <TagFilters controls={controls} ports={controlPorts} idPrefix={idPrefix} />
                    </div>
                    <div class="st-folder-breadcrumbs">
                        <FolderLocation browser={browser} ports={model.pages} actions={rowActions} list={scroller} />
                        <FolderBreadcrumbs controls={controls} ports={controlPorts} />
                    </div>
                </div>
            </div>
            <div class="characters-page-pagination">
                <div class="characters-page-pagination-main">
                    <button
                        type="button"
                        class="menu_button fa-solid fa-table-cells-large"
                        data-action="grid"
                        title={t('Toggle character grid view')}
                        aria-label={t('Toggle character grid view')}
                        aria-pressed={isGrid() ? 'true' : 'false'}
                        onClick={toggleGrid}
                    />
                    <SelectToggle actions={rowActions} idPrefix={idPrefix} />
                    <div>
                        <BrowserPagination browser={browser} ports={model.pages} idPrefix={idPrefix} />
                    </div>
                </div>
                <span class="characters-page-bulk">
                    <BulkControls actions={rowActions} idPrefix={idPrefix} />
                </span>
            </div>
            <div
                class={[
                    'characters-page-rows flexFlowColumn',
                    {
                        group_overlay_mode_select: selection.view().selecting,
                        bulk_select: selection.view().selecting,
                    },
                ]}
                role="list"
                aria-label={t('Characters')}
                aria-busy={browser.busy() ? 'true' : 'false'}
                ref={setScroller}
            >
                <BrowserRows rows={drawing.rows()} busy={browser.busy()} actions={rowActions} />
            </div>
            <Show when={tagging()}>
                {(view) => (
                    <BulkTags
                        view={view()}
                        idPrefix={idPrefix}
                        input={props.ports.tagField(addTag)}
                        ports={{
                            manage: () => props.ports.openTags(),
                            async action(action, id) {
                                if (action === 'remove') await removeTags(id === undefined ? [] : [id]);
                                else if (action === 'mutual') await removeTags(view().tags.map((tag) => tag.id));
                                else {
                                    await selection.run({ action: 'tagReset', only: view().only });
                                    withTags(() => []);
                                }
                            },
                            close: () => {
                                if (view().only === undefined) selection.mode(false);
                                setTagging(null);
                            },
                        }}
                    />
                )}
            </Show>
        </div>
    );
}
