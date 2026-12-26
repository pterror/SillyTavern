import { Show, createEffect, createMemo, createSignal, onSettled } from 'solid-js';
import type { JSX } from '@solidjs/web';
import type { Client } from '@st/page/client';
import { useTab, useUi } from '@st/page/context';
import { text } from '@st/protocol/text';
import type { Data } from '@st/protocol/text';
import {
    AXES_VIEW,
    ENTRY_VIEW,
    LAST_CHANGE_VIEW,
    LOOP_CHECK_VISITS_PER_WRITE,
    MAX_CARDS_PER_REQUEST,
    OVERVIEW_VIEW,
    BACKLINKS_VIEW,
    RELATION_KINDS_VIEW,
    RESULTS_VIEW,
    SELECTION_VIEW,
    VIEWS_VIEW,
    WORLD_VIEW,
} from '../protocol.ts';
import type {
    NavigationTarget,
    AxesView,
    DamagedEntryView,
    EntryView,
    LastChangeView,
    OpenEntryView,
    OverviewView,
    BacklinksViewport,
    BacklinksView,
    RelationKindsView,
    ResultsView,
    SelectionView,
    ViewsView,
    WorldView,
} from '../protocol.ts';
import { cardMoveCommands } from './Cards.tsx';
import type { CardActions } from './Cards.tsx';
import { editEntry, isConflict } from './conflict.tsx';
import type { Asked } from './compat.ts';
import { WbProvider } from './context.ts';
import type { Wb } from './context.ts';
import { DragLayer, dragControl } from './Drag.tsx';
import { DamagedEntryPage, EntryPage } from './Entry.tsx';
import { Icon } from './icons.tsx';
import { PLAIN_ROWS_PER_SCREEN, aheadIn, pageLayout, sameLayout } from './layout.ts';
import type { PageLayout } from './layout.ts';
import { NOTHING_TYPED, SearchBox, filterOf } from './Search.tsx';
import type { Typed } from './Search.tsx';
import { Switcher } from './Switcher.tsx';
import { loadedView } from './views.ts';
import { WorldPage } from './WorldPage.tsx';
import { ViewBar, ViewTabs, viewActions as viewActionsOf, viewsOf } from './Views.tsx';
import { BulkBar, hasSelection } from './Rows.tsx';
import { picking } from './select.ts';
import type { RowsContext } from './Rows.tsx';
import { TextPortsProvider } from './Text.tsx';
import type { TextPorts } from './Text.tsx';

const BACKLINKS_VISIBLE = 12;

// `asked`/`took`: the pending navigation request for a session's client, and its acknowledgment.
// `activationSettings`: global lorebook activation settings, rendered by another feature. `text`: the app's text
// reader/editor for every text field.
type Props = {
    asked: (tab: Client) => Asked;
    took: (tab: Client) => void;
    activationSettings: () => JSX.Element;
    text: TextPorts;
};

export function Worldbuilding(props: Props) {
    const { commands, notices, t } = useUi();
    const { client, active } = useTab();
    onSettled(() => commands.register(cardMoveCommands(t)));
    const world = loadedView<WorldView>(client, WORLD_VIEW);
    const overview = loadedView<OverviewView>(client, OVERVIEW_VIEW);
    const kinds = loadedView<RelationKindsView>(client, RELATION_KINDS_VIEW);
    const entryView = loadedView<EntryView>(client, ENTRY_VIEW);
    const backlinks = loadedView<BacklinksView>(client, BACKLINKS_VIEW);
    const results = loadedView<ResultsView>(client, RESULTS_VIEW);
    const lastChange = loadedView<LastChangeView>(client, LAST_CHANGE_VIEW);
    const views = loadedView<ViewsView>(client, VIEWS_VIEW);
    const selection = loadedView<SelectionView>(client, SELECTION_VIEW);
    const axes = loadedView<AxesView>(client, AXES_VIEW);

    const [pane, setPane] = createSignal<HTMLElement>();
    const [width, setWidth] = createSignal(0);
    const [height, setHeight] = createSignal(0);
    const layout = createMemo<PageLayout>(() => pageLayout(width() > 0 ? width() : 1280), {
        equals: (a, b) => sameLayout(a.overview, b.overview) && a.columns === b.columns,
    });
    const resultsPageSize = () => Math.min(MAX_CARDS_PER_REQUEST, 2 * PLAIN_ROWS_PER_SCREEN * layout().columns);
    const backlinksViewport = (): BacklinksViewport => ({ endRank: BACKLINKS_VISIBLE, layout: layout().overview });

    const currentWorld = () => {
        const view = world();
        return view && view.id !== null ? view : null;
    };
    const currentOverview = () => {
        const view = overview();
        return view && view.book !== null && view.book === currentWorld()?.id ? view : null;
    };
    const currentEntry = () => {
        const view = entryView();
        return view && view.book !== null && !view.deleted && view.book === currentWorld()?.id ? view : null;
    };
    const filterResults = () => {
        const view = results();
        return view && view.book !== null && view.book === currentWorld()?.id ? view : null;
    };
    const visibleBacklinks = () => {
        const view = backlinks();
        return view && view.book !== null ? view : null;
    };
    const currentKinds = () => {
        const view = kinds();
        return view && view.book !== null && view.book === currentWorld()?.id ? view.kinds : [];
    };

    const act: Wb['act'] = async (type, payload, file) => {
        const done = await client.send(type, payload, file);
        if (!done.ok && !isConflict(done.outcome)) notices.failed(done.error);
        return done;
    };
    // `ownId` of the entry whose edits are only for the world it is open in.
    const [ownHere, setOwnHere] = createSignal<string | null>(null);
    const openOwnId = () => {
        const open = currentEntry();
        return open && 'ownId' in open ? open.ownId : null;
    };
    const onlyHere = () => ownHere() !== null && openOwnId() === ownHere();
    const edit: Wb['edit'] = (type, payload, text) => {
        const scope = onlyHere() && payload.entry === currentEntry()?.entry ? 'here' : 'everywhere';
        return editEntry({ act, text: props.text }, t, type, { ...payload, scope }, text);
    };
    const overviewWindow = () => ({
        layout: layout().overview,
        ahead: aheadIn(height() > 0 ? height() : 820, layout().columns),
    });
    const navigate = (to: NavigationTarget) =>
        act('worldbuilding.navigate', { to, overview: overviewWindow(), backlinks: backlinksViewport() });
    const openWorld = (book: string | null, groupBy?: string | null) =>
        navigate({ kind: 'world', book, groupBy, around: null });
    const open = (entry: string) => {
        pane()?.scrollTo({ top: 0 });
        void navigate({ kind: 'entry', entry });
    };
    const drag = dragControl(act);
    const showUndo: Wb['showUndo'] = (notice, undo) =>
        void notices.show({
            tone: 'info',
            text: text`${notice as Data}`,
            action: { label: text`Undo`, onPress: undo },
        });
    const wb: Wb = {
        act,
        edit,
        onlyHere,
        setOnlyHere: (only) => setOwnHere(only ? openOwnId() : null),
        showUndo,
        layout: () => layout().overview,
        overviewWindow,
        backlinks: backlinksViewport,
        open,
        failed: notices.failed,
        drag,
    };
    const currentViews = () => viewsOf(views(), currentWorld()?.id ?? null);
    const viewActions = viewActionsOf(wb, () => currentWorld()?.id ?? null);
    const currentSelection = () => {
        const view = selection();
        return view && view.book !== null && view.book === currentWorld()?.id ? view : null;
    };
    const currentAxes = () => {
        const axesView = axes();
        const view = currentViews()?.currentView;
        const drawsAxes = view !== null && view !== undefined && (view.columns.length > 0 || view.rows.length > 0);
        return drawsAxes && axesView && axesView.book !== null && axesView.book === currentWorld()?.id
            ? axesView
            : null;
    };
    // The world's card/row list is showing, so selection applies.
    const listed = () => active() && Boolean(currentWorld()) && !currentEntry() && !currentAxes();
    const [root, setRoot] = createSignal<HTMLDivElement>();
    const pick = picking(
        wb,
        () => currentWorld()?.id ?? '',
        currentSelection,
        () => pane(),
        root,
        listed,
    );
    const rows = (): RowsContext | null => {
        const savedView = currentViews()?.currentView;
        const book = currentWorld()?.id;
        if (
            !savedView ||
            savedView.drawing !== 'rows' ||
            savedView.columns.length > 0 ||
            savedView.rows.length > 0 ||
            book === undefined
        )
            return null;
        return {
            book,
            fields: savedView.fields,
            selection: currentSelection(),
            pick,
            open,
            reorders: actions.worldOrder?.() === true ? book : null,
        };
    };

    const [typed, setTyped] = createSignal<Typed>(NOTHING_TYPED);
    const type = (next: Typed) => {
        const book = currentWorld()?.id;
        if (book === undefined) return;
        setTyped(next);
        void act('worldbuilding.setFilter', { book, ...filterOf(next), pageSize: resultsPageSize() });
    };
    createEffect(
        () => currentWorld()?.id,
        () => {
            setTyped(NOTHING_TYPED);
        },
        { defer: true },
    );

    const actions: CardActions = {
        open,
        book: () => currentOverview()?.book ?? null,
        searchIn(entry, label) {
            const kind = currentOverview()?.groupBy;
            if (kind === null || kind === undefined) return;
            type({ ...typed(), scope: { chip: { kind, target: entry, depth: 'anyDepth' }, label } });
        },
        grouping() {
            const openOverview = currentOverview();
            const kind = currentKinds().find((one) => one.id === openOverview?.groupBy);
            return openOverview && kind ? { book: openOverview.book ?? '', kind: kind.id, kindName: kind.name } : null;
        },
        worldOrder() {
            const sort = currentViews()?.currentView?.sort;
            return currentOverview()?.groupBy !== null || sort === undefined || sort.by === 'world';
        },
    };

    onSettled(() => {
        const element = pane();
        if (!element) return;
        setWidth(element.clientWidth);
        setHeight(element.clientHeight);
        const watch = new ResizeObserver(() => {
            setWidth(element.clientWidth);
            setHeight(element.clientHeight);
        });
        watch.observe(element);
        return () => {
            watch.disconnect();
        };
    });
    // Until asked for something else, shows what the tab's session shows, or the reader's last world. While navigating
    // to a request, shows nothing rather than the previous content.
    let shown = false;
    const [going, setGoing] = createSignal(false);
    createEffect(
        () => ({ asked: props.asked(client), element: pane() }),
        ({ asked, element }) => {
            if (asked === 'wait' || !element) return;
            if (asked !== null) props.took(client);
            if (asked === null) {
                if (shown) return;
                shown = true;
                const openOverview = currentOverview();
                void openWorld(openOverview?.book ?? null, openOverview ? openOverview.groupBy : undefined);
                return;
            }
            shown = true;
            const { target } = asked;
            setWidth(element.clientWidth);
            setHeight(element.clientHeight);
            element.scrollTo({ top: 0 });
            setGoing(true);
            void (
                'import' in target
                    ? act('worldbuilding.importWorld', { overview: overviewWindow() }, target.import)
                    : navigate(target)
            ).finally(() => setGoing(false));
        },
    );
    createEffect(
        layout,
        (_now, before) => {
            const openOverview = currentOverview();
            if (!before || !openOverview || !active()) return;
            void act('worldbuilding.setViewport', overviewWindow());
        },
        { defer: true },
    );

    return (
        <WbProvider value={wb}>
            <TextPortsProvider value={props.text}>
                <div class={['wb', { 'wb-entry-open': Boolean(currentEntry()), 'wb-going': going() }]} ref={setRoot}>
                    <div class="wb-head">
                        <Switcher
                            world={
                                currentWorld()
                                    ? {
                                          id: currentWorld()?.id ?? '',
                                          name: currentWorld()?.name ?? '',
                                          picture: currentWorld()?.picture ?? null,
                                          isGlobal: currentWorld()?.isGlobal ?? false,
                                      }
                                    : null
                            }
                            onOpen={(book) => void openWorld(book)}
                            activationSettings={props.activationSettings}
                        />
                        <SearchBox typed={typed()} onType={type} />
                        <span class="wb-fill" />
                        <button
                            type="button"
                            class="menu_button menu_button_icon margin0 whitespacenowrap wb-btn wb-new-entry"
                            aria-label={t('New entry')}
                            disabled={!currentWorld()}
                            onClick={() => {
                                const book = currentWorld()?.id;
                                if (book === undefined) return;
                                void act('worldbuilding.createEntry', {
                                    book,
                                    after: null,
                                    name: null,
                                    relation: null,
                                    open: { backlinks: backlinksViewport() },
                                    loopCheckLimit: LOOP_CHECK_VISITS_PER_WRITE,
                                });
                            }}
                        >
                            <Icon name="plus" />
                            <span class="wb-wide-only">{t('New entry')}</span>
                        </button>
                    </div>
                    <Show when={!currentEntry() && currentViews()}>
                        {(worldViews) => (
                            <>
                                <ViewTabs
                                    views={worldViews()}
                                    onShow={viewActions.show}
                                    onAdd={viewActions.add}
                                    onRename={viewActions.rename}
                                    onDelete={viewActions.delete}
                                    selectable={!currentAxes()}
                                    selecting={pick.selecting()}
                                    onSelecting={(on) => pick.setSelecting(on)}
                                />
                                <ViewBar
                                    views={worldViews()}
                                    kinds={currentKinds()}
                                    axes={currentAxes()}
                                    onChange={viewActions.change}
                                    onApplySort={viewActions.applySort}
                                    onSave={viewActions.save}
                                    onDiscard={viewActions.discard}
                                    onReset={viewActions.reset}
                                />
                            </>
                        )}
                    </Show>
                    <main class="wb-pane" ref={setPane}>
                        <Show
                            when={pane() && currentWorld()}
                            fallback={<NoWorld visible={client.version(WORLD_VIEW) > 0} />}
                        >
                            {(selectedWorld) => (
                                <Show
                                    when={currentEntry()}
                                    fallback={
                                        <WorldPage
                                            world={selectedWorld()}
                                            overview={currentOverview()}
                                            results={filterResults()}
                                            kinds={currentKinds()}
                                            lastChange={lastChange() ?? null}
                                            pane={pane() as HTMLElement}
                                            resultsPageSize={resultsPageSize()}
                                            actions={{ ...actions, pick }}
                                            onGroupBy={(groupBy) => void openWorld(selectedWorld().id, groupBy)}
                                            viewed={(currentViews()?.tabs.length ?? 0) > 0}
                                            rows={rows()}
                                            axes={currentAxes()}
                                            onAxes={viewActions.change}
                                            onMore={(to) =>
                                                void act('worldbuilding.setViewport', {
                                                    layout: layout().overview,
                                                    ahead: to,
                                                })
                                            }
                                            onMoreResults={(pages) =>
                                                void act('worldbuilding.showResults', {
                                                    from: filterResults()?.pages[0]?.cursor ?? null,
                                                    pages,
                                                })
                                            }
                                        />
                                    }
                                >
                                    {(entry) => (
                                        <Show
                                            when={!('damaged' in entry()) && entry()}
                                            fallback={
                                                <DamagedEntryPage
                                                    entry={entry() as DamagedEntryView}
                                                    worldName={selectedWorld().name}
                                                    onWorld={() => void navigate({ kind: 'back' })}
                                                />
                                            }
                                        >
                                            {(readable) => (
                                                <EntryPage
                                                    entry={readable() as OpenEntryView}
                                                    backlinks={visibleBacklinks()}
                                                    kinds={currentKinds()}
                                                    worldName={selectedWorld().name}
                                                    groupBy={currentOverview()?.groupBy ?? null}
                                                    actions={actions}
                                                    onWorld={() => void navigate({ kind: 'back' })}
                                                />
                                            )}
                                        </Show>
                                    )}
                                </Show>
                            )}
                        </Show>
                    </main>
                    <DragLayer control={drag} />
                    <Show when={listed() && hasSelection(currentSelection())}>
                        <BulkBar
                            selection={currentSelection() as NonNullable<ReturnType<typeof currentSelection>>}
                            kinds={currentKinds()}
                            groupBy={currentOverview()?.groupBy ?? null}
                        />
                    </Show>
                </div>
            </TextPortsProvider>
        </WbProvider>
    );
}

function NoWorld(props: { visible: boolean }) {
    const { t } = useUi();
    return (
        <Show when={props.visible}>
            <p class="wb-quiet wb-no-world">{t('No worlds yet. Create one from the world menu.')}</p>
        </Show>
    );
}
