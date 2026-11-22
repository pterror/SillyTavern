import { Show, createEffect, createMemo, createSignal, onSettled } from 'solid-js';
import type { JSX } from '@solidjs/web';
import type { ActionResult } from '@st/page/client';
import { useUi } from '@st/page/context';
import {
    AXES_VIEW,
    ENTRY_VIEW,
    LAST_CHANGE_VIEW,
    LOOP_CHECK_VISITS_PER_WRITE,
    MAX_CARDS_PER_REQUEST,
    OVERVIEW_VIEW,
    POINTING_AT_VIEW,
    RELATION_KINDS_VIEW,
    RESULTS_VIEW,
    SELECTION_VIEW,
    VIEWS_VIEW,
    WORLD_VIEW,
} from '../protocol.ts';
import type {
    NavigationTarget,
    AxesView,
    EntryView,
    LastChangeView,
    OverviewView,
    PointingAtShown,
    PointingAtView,
    RelationKindsView,
    ResultsView,
    SelectionView,
    ViewsView,
    WorldView,
} from '../protocol.ts';
import { cardMoveCommands } from './Cards.tsx';
import type { CardActions } from './Cards.tsx';
import { editEntry, isConflict } from './conflict.tsx';
import type { Target } from './compat.ts';
import { WbProvider } from './context.ts';
import type { Wb } from './context.ts';
import { DragLayer, dragControl } from './Drag.tsx';
import { EntryPage } from './Entry.tsx';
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
import { picking } from './picking.ts';
import type { RowsContext } from './Rows.tsx';

const POINTING_AT_SHOWN = 12;

// `notify`: the app's toast, for what the server refused; with `action`, a button on it.
// `activationSettings`: how lorebook entries are brought into replies, for every world; another area draws it.
type Props = {
    visible: boolean;
    target: Target | null;
    onTargetOpened: (target: Target, result: ActionResult) => void;
    notify: (words: string, action?: { label: string; run: () => void }) => void;
    activationSettings: () => JSX.Element;
};

// Mount on first use, including a destination requested while the drawer is still closed.
export function Worldbuilding(props: Props & { started: boolean }) {
    return (
        <Show when={props.started}>
            <Page
                visible={props.visible}
                target={props.target}
                onTargetOpened={props.onTargetOpened}
                notify={props.notify}
                activationSettings={props.activationSettings}
            />
        </Show>
    );
}

function Page(props: Props) {
    const { client, commands, t } = useUi();
    onSettled(() => commands.register(cardMoveCommands(t)));
    const world = loadedView<WorldView>(client, WORLD_VIEW);
    const overview = loadedView<OverviewView>(client, OVERVIEW_VIEW);
    const kinds = loadedView<RelationKindsView>(client, RELATION_KINDS_VIEW);
    const entryView = loadedView<EntryView>(client, ENTRY_VIEW);
    const pointingAt = loadedView<PointingAtView>(client, POINTING_AT_VIEW);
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
    const pointingAtShown = (): PointingAtShown => ({ endRank: POINTING_AT_SHOWN, layout: layout().overview });

    const currentWorld = () => {
        const current = world();
        return current && current.id !== null ? current : null;
    };
    const currentOverview = () => {
        const current = overview();
        return current && current.book !== null && current.book === currentWorld()?.id ? current : null;
    };
    const currentEntry = () => {
        const current = entryView();
        return current && current.book !== null && !current.deleted && current.book === currentWorld()?.id
            ? current
            : null;
    };
    const currentResults = () => {
        const current = results();
        return current && current.book !== null && current.book === currentWorld()?.id ? current : null;
    };
    const shownPointingAt = () => {
        const current = pointingAt();
        return current && current.book !== null ? current : null;
    };
    const currentKinds = () => {
        const current = kinds();
        return current && current.book !== null && current.book === currentWorld()?.id ? current.kinds : [];
    };

    const say = (words: string) => {
        props.notify(words);
    };
    const act: Wb['act'] = async (type, payload, file) => {
        const done = await client.send(type, payload, file);
        if (!done.ok && !isConflict(done.answer)) say(done.error);
        return done;
    };
    const edit: Wb['edit'] = (type, payload, text) => editEntry({ act }, t, type, payload, text);
    const overviewWindow = () => ({
        layout: layout().overview,
        ahead: aheadIn(height() > 0 ? height() : 820, layout().columns),
    });
    const navigate = (to: NavigationTarget) =>
        act('worldbuilding.navigate', { to, overview: overviewWindow(), pointingAt: pointingAtShown() });
    const openWorld = (book: string | null, groupBy?: string | null) =>
        navigate({ kind: 'world', book, groupBy, around: null });
    const open = (entry: string) => {
        pane()?.scrollTo({ top: 0 });
        void navigate({ kind: 'entry', entry });
    };
    const drag = dragControl(act);
    const offerUndo: Wb['offerUndo'] = (words, undo) => props.notify(words, { label: t('Undo'), run: undo });
    const wb: Wb = {
        act,
        edit,
        offerUndo,
        layout: () => layout().overview,
        overviewWindow,
        pointingAt: pointingAtShown,
        open,
        say,
        drag,
    };
    const currentViews = () => viewsOf(views(), currentWorld()?.id ?? null);
    const viewActions = viewActionsOf(wb, () => currentWorld()?.id ?? null);
    const currentSelection = () => {
        const current = selection();
        return current && current.book !== null && current.book === currentWorld()?.id ? current : null;
    };
    const currentAxes = () => {
        const current = axes();
        const view = currentViews()?.currentView;
        const drawsAxes = view !== null && view !== undefined && (view.columns.length > 0 || view.rows.length > 0);
        return drawsAxes && current && current.book !== null && current.book === currentWorld()?.id ? current : null;
    };
    // The world's entries are drawn as cards or rows, which can be selected.
    const listed = () => props.visible && Boolean(currentWorld()) && !currentEntry() && !currentAxes();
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
        const current = currentViews()?.currentView;
        const book = currentWorld()?.id;
        if (
            !current ||
            current.drawing !== 'rows' ||
            current.columns.length > 0 ||
            current.rows.length > 0 ||
            book === undefined
        )
            return null;
        return {
            book,
            fields: current.fields,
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
            const current = currentOverview();
            const kind = currentKinds().find((one) => one.id === current?.groupBy);
            return current && kind ? { book: current.book ?? '', kind: kind.id, kindName: kind.name } : null;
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
        const stopObserving = () => {
            watch.disconnect();
        };
        if (props.target) return stopObserving;
        const current = currentOverview();
        void openWorld(current?.book ?? null, current ? current.groupBy : undefined);
        return stopObserving;
    });
    createEffect(
        () => props.target,
        (target) => {
            void (async () => {
                const element = pane();
                if (!target || !element) return;
                setWidth(element.clientWidth);
                setHeight(element.clientHeight);
                pane()?.scrollTo({ top: 0 });
                const result =
                    'import' in target
                        ? await act('worldbuilding.importWorld', { overview: overviewWindow() }, target.import)
                        : await navigate(target);
                props.onTargetOpened(target, result);
            })();
        },
    );
    createEffect(
        layout,
        (_now, before) => {
            const current = currentOverview();
            if (!before || !current || !props.visible) return;
            void act('worldbuilding.setViewport', overviewWindow());
        },
        { defer: true },
    );

    return (
        <WbProvider value={wb}>
            <div class={['wb', { 'wb-entry-shown': Boolean(currentEntry()) }]} ref={setRoot}>
                <div class="wb-head">
                    <Switcher
                        world={
                            currentWorld()
                                ? {
                                      id: currentWorld()?.id ?? '',
                                      name: currentWorld()?.name ?? '',
                                      picture: currentWorld()?.picture ?? null,
                                      usedInEveryChat: currentWorld()?.usedInEveryChat ?? false,
                                      ownBookOf: currentWorld()?.cameWith?.text ?? null,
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
                                open: { pointingAt: pointingAtShown() },
                                loopCheckLimit: LOOP_CHECK_VISITS_PER_WRITE,
                            });
                        }}
                    >
                        <Icon name="plus" />
                        <span class="wb-wide-only">{t('New entry')}</span>
                    </button>
                </div>
                <Show when={!currentEntry() && currentViews()}>
                    {(current) => (
                        <>
                            <ViewTabs
                                views={current()}
                                onShow={viewActions.show}
                                onAdd={viewActions.add}
                                onRename={viewActions.rename}
                                onDelete={viewActions.delete}
                                selectable={!currentAxes()}
                                selecting={pick.selecting()}
                                onSelecting={(on) => pick.setSelecting(on)}
                            />
                            <ViewBar
                                views={current()}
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
                        {(current) => (
                            <Show
                                when={currentEntry()}
                                fallback={
                                    <WorldPage
                                        world={current()}
                                        overview={currentOverview()}
                                        results={currentResults()}
                                        kinds={currentKinds()}
                                        lastChange={lastChange() ?? null}
                                        pane={pane() as HTMLElement}
                                        resultsPageSize={resultsPageSize()}
                                        actions={{ ...actions, pick }}
                                        onGroupBy={(groupBy) => void openWorld(current().id, groupBy)}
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
                                                from: currentResults()?.pages[0]?.cursor ?? null,
                                                pages,
                                            })
                                        }
                                    />
                                }
                            >
                                {(entry) => (
                                    <EntryPage
                                        entry={entry()}
                                        pointingAt={shownPointingAt()}
                                        kinds={currentKinds()}
                                        worldName={current().name}
                                        groupBy={currentOverview()?.groupBy ?? null}
                                        actions={actions}
                                        onWorld={() => void navigate({ kind: 'back' })}
                                    />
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
