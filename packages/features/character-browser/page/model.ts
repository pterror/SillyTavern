import { createMemo, createProjection, createSignal, onCleanup } from 'solid-js';
import type { ActionResult, AppClient, AppNotices } from '@st/page/app';
import { onceQuiet } from '@st/page/quiet';
import { text } from '@st/protocol/text';
import {
    changed,
    countSelected,
    FAVORITES_VIEW,
    isEverything,
    isSelected,
    LIST_VIEW,
    SAVED_VIEW,
    savedFilters,
    sameFilters,
    searchOf,
    sortValue,
    STATE_VIEW,
    TAGS_VIEW,
} from '../protocol.ts';
import type {
    BulkAction,
    Change,
    FavoritesView,
    Filters,
    ListTag,
    ListView,
    Place,
    Ran,
    Revealed,
    SavedView,
    Selected,
    SelectedIds,
    StateView,
    TagsView,
} from '../protocol.ts';
import type { ActionView } from './Actions.tsx';
import type { ControlPorts, Controls, SavedPorts, SavedState, SearchView, Tag, TagBarView } from './controls.ts';
import { chipOf, createRows } from './rows.ts';
import type { Browser, PagePorts } from './types.ts';

const TYPING_MS = 300;

// The chips before the tags; their looks go by these ids.
const FAVORITES = '1';
const MANAGE = '2';
const SHOW_TAGS = '3';
const CLEAR = '5';
const BAR_ACTIONS = [
    { id: FAVORITES, name: 'Show only favorites', icon: 'fa-solid fa-star', className: 'filterByFavorites' },
    { id: MANAGE, name: 'Manage tags', icon: 'fa-solid fa-gear', className: 'manageTags' },
    { id: SHOW_TAGS, name: 'Show Tag List', icon: 'fa-solid fa-tags', className: 'showTagList' },
    { id: CLEAR, name: 'Clear all filters', icon: 'fa-solid fa-filter-circle-xmark', className: 'clearAllFilters' },
];

const isSame = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const newSeed = () => Math.floor(Math.random() * 2 ** 31);

/** Rejects with why it was refused, for the control that asked to show. */
async function done(sent: Promise<ActionResult>): Promise<unknown> {
    const result = await sent;
    if (!result.ok) throw new Error(result.error);
    return result.outcome;
}

/** What of `next` differs from `now`; null if nothing does. */
function filterChange(now: Filters, next: Filters): Extract<Change, { what: 'filter' }> | null {
    const { text: words, conditions, tags, fav, ranges, folderCase } = next;
    const isSearchSame = now.text === words && isSame(now.conditions, conditions);
    const change = {
        ...(isSearchSame ? {} : { text: words, conditions: [...conditions] }),
        ...(isSame(now.tags, tags) ? {} : { tags: { ...tags } }),
        ...(now.fav === fav ? {} : { fav: fav ?? null }),
        ...(isSame(now.ranges ?? {}, ranges ?? {}) ? {} : { ranges: { ...ranges } }),
        ...(now.folderCase === folderCase ? {} : { folderCase }),
    };
    return Object.keys(change).length === 0 ? null : { what: 'filter', ...change };
}

const CLOSED_PICKER = { open: false, filter: '' };
const NO_SAVED: SavedState = {
    ...CLOSED_PICKER,
    current: null,
    name: '',
    dirty: false,
    pending: false,
    views: [],
    folders: [],
    more: false,
    moreFolders: false,
};

export type Leaving = 'top' | 'next' | 'previous';
export type ListModel = ReturnType<typeof createListModel>;

/**
 * A tab's character list. What the user does shows at once, and is dropped with a notice if the server refuses it.
 * `leaving`: other rows were asked for, which are there once `arrived` settles.
 */
export function createListModel(options: {
    client: AppClient;
    notices: AppNotices;
    isAnimated: () => boolean;
    findTags: (term: string) => Promise<readonly ListTag[]>;
    openTags: () => void;
    leaving: (to: Leaving, arrived: Promise<unknown>) => void;
}) {
    const { client, notices, leaving } = options;
    const server = client.view<StateView>(STATE_VIEW);
    // What this device kept as the last list may be another tab's.
    const list = client.keptView<ListView>(LIST_VIEW, 'characterList', () => 'whole').now;
    const tagsView = client.view<TagsView>(TAGS_VIEW);
    const favorites = client.view<FavoritesView>(FAVORITES_VIEW);
    const savedView = client.view<SavedView>(SAVED_VIEW);

    const tellFailed = async (sent: Promise<ActionResult>) => {
        const result = await sent;
        if (!result.ok) notices.failed(result.error);
    };
    const [pending, setPending] = createSignal<readonly Change[]>([]);
    const state = createMemo(() => {
        const view = server();
        return view && pending().reduce(changed, view.state);
    });
    // Resolves once nothing is on its way.
    let settled: Promise<unknown> = Promise.resolve();
    const post = (change: Change): Promise<unknown> => {
        setPending((now) => [...now, change]);
        const sent = client.send('characterList.change', change).then((result) => {
            setPending((now) => now.filter((each) => each !== change));
            return result;
        });
        void tellFailed(sent);
        settled = Promise.all([settled, sent]);
        return sent;
    };

    const filter = (next: Partial<Filters>) => {
        const now = state();
        const change = now && filterChange(now.filters, { ...now.filters, ...next });
        if (change) leaving('top', post(change));
    };
    // What is typed is asked for once the typing pauses, or when something else is done.
    let typed: Filters | null = null;
    const flushTyped = () => {
        typing.drop();
        const next = typed;
        typed = null;
        if (next) filter(next);
    };
    const typing = onceQuiet(flushTyped, TYPING_MS);
    const act = (change: Change) => {
        flushTyped();
        return post(change);
    };
    window.addEventListener('pagehide', flushTyped);
    onCleanup(() => {
        window.removeEventListener('pagehide', flushTyped);
        flushTyped();
    });

    // ----- Rows -----

    const rows = createRows({ view: list, filters: () => state()?.filters, isAnimated: options.isAnimated });
    const isMoving = createMemo(() => pending().some(({ what }) => ['filter', 'sort', 'page', 'size'].includes(what)));
    const browser: Browser = {
        view: () => ({
            rows: rows(),
            page: list()?.page ?? 1,
            size: state()?.size ?? list()?.size ?? 0,
            total: list()?.total ?? 0,
            approximate: list()?.approximate ?? false,
            folder: list()?.folder ?? null,
        }),
        busy: () => list() === undefined || isMoving(),
    };
    const pages: PagePorts = {
        page: (page) => leaving(page > (list()?.page ?? 1) ? 'next' : 'previous', act({ what: 'page', page })),
        size: (size) => leaving('top', act({ what: 'size', size })),
        leaveFolder: () => leaving('top', act({ what: 'filter', folderCase: 'none' })),
    };

    // ----- Search, sort, tags -----

    const search = createMemo((): SearchView | null => {
        const now = state();
        if (!now) return null;
        const { filters } = now;
        return {
            view: filters,
            sort: sortValue(filters.sort),
            searchSort: searchOf(filters) !== '',
            random: filters.sort.field === 'random',
        };
    });
    const knownTags = createMemo(() => {
        const known: Record<string, ListTag> = { ...server()?.tags };
        for (const tag of tagsView()?.tags ?? []) known[tag.id] ??= tag;
        return known;
    });
    const tagBar = createProjection<{ value: TagBarView }>(
        () => {
            const now = state();
            const { include = [], exclude = [] } = now?.filters.tags ?? {};
            const listed = tagsView()?.tags ?? [];
            const others = [...include, ...exclude].filter((id) => !listed.some((tag) => tag.id === id));
            const isShown = now?.tagBar === true;
            const stateOf = (isOn: boolean, isOut: boolean) => (isOn ? 'SELECTED' : isOut ? 'EXCLUDED' : 'UNDEFINED');
            const barState = (id: string) =>
                id === FAVORITES
                    ? stateOf(now?.filters.fav === true, now?.filters.fav === false)
                    : stateOf(id === SHOW_TAGS && isShown, false);
            const tagChip = ({ id, name, thing }: ListTag) => ({
                id,
                name,
                thing,
                icon: '',
                className: '',
                title: '',
                action: false,
                state: stateOf(include.includes(id), exclude.includes(id)),
            });
            return {
                value: {
                    tags: [
                        ...BAR_ACTIONS.map((each) => ({ ...each, title: '', action: true, state: barState(each.id) })),
                        ...[...listed, ...others.flatMap((id) => knownTags()[id] ?? [])].map(tagChip),
                    ],
                    folders: include.flatMap((id) => {
                        const tag = server()?.tags[id];
                        return tag?.folder === true ? [chipOf(tag, { removable: true })] : [];
                    }),
                    visible: isShown,
                    more: tagsView()?.more === true,
                },
            };
        },
        { value: { tags: [], folders: [], visible: false, more: false } },
        { key: 'id' },
    );
    const show = (part: Extract<Change, { what: 'show' }>['part'], shown: boolean) =>
        void act({ what: 'show', part, shown });
    const retag = (change: (tags: Filters['tags']) => Partial<Filters['tags']>) => {
        flushTyped();
        const tags = state()?.filters.tags;
        if (tags) filter({ tags: { ...tags, ...change(tags) } });
    };
    const isFolder = (id: string) => server()?.tags[id]?.folder === true;
    const barActions: Record<string, () => void> = {
        [FAVORITES]() {
            flushTyped();
            const fav = state()?.filters.fav;
            filter({ fav: fav === undefined ? true : fav ? false : undefined });
        },
        [MANAGE]: options.openTags,
        [SHOW_TAGS]: () => show('tagBar', state()?.tagBar !== true),
        [CLEAR]() {
            flushTyped();
            const mode = state()?.filters.tags.mode;
            filter({ text: '', conditions: [], fav: undefined, tags: { include: [], exclude: [], mode } });
        },
    };

    // ----- Saved views -----

    const [picker, setPicker] = createSignal(CLOSED_PICKER);
    // The view chosen while the list has unsaved changes; `id` null: all characters.
    const [waiting, setWaiting] = createSignal<{ id: string | null } | null>(null);
    const isDirty = () => {
        const now = state();
        return now !== undefined && !sameFilters(now.filters, savedFilters(now));
    };
    const saved = createProjection<{ value: SavedState }>(
        () => {
            const now = state();
            const found = savedView();
            return {
                value: {
                    ...picker(),
                    current: now?.saved?.id ?? null,
                    name: now?.saved?.name ?? 'All characters',
                    dirty: isDirty(),
                    pending: waiting() !== null,
                    views: [...(found?.views ?? [])],
                    folders: [...(found?.folders ?? [])],
                    more: found?.more === true,
                    moreFolders: found?.moreFolders === true,
                },
            };
        },
        { value: NO_SAVED },
        { key: 'id' },
    );
    const close = () => {
        setWaiting(null);
        setPicker(CLOSED_PICKER);
    };
    const go = (view: string | null) => {
        close();
        const sent = client.send('characterList.choose', { view });
        leaving('top', sent);
        void tellFailed(sent);
    };
    // Resolves the last search asked for.
    let find = () => {};
    const finding = onceQuiet(() => {
        find();
    }, TYPING_MS);
    onCleanup(finding.drop);
    const views: SavedPorts = {
        async open() {
            setPicker({ open: true, filter: '' });
            await done(client.send('characterList.findSaved', { search: '' }));
        },
        close,
        choose(id) {
            flushTyped();
            if (isDirty()) setWaiting({ id });
            else go(id);
        },
        search(term) {
            setPicker({ open: true, filter: term });
            return new Promise((resolve, reject) => {
                find = () => {
                    done(client.send('characterList.findSaved', { search: term })).then(() => resolve(), reject);
                };
                finding.ask();
            });
        },
        async more(isFolders) {
            await done(client.send('characterList.moreSaved', { of: isFolders ? 'folders' : 'views' }));
        },
        async save(name) {
            flushTyped();
            await done(client.send('characterList.save', name === undefined ? {} : { name }));
            const next = waiting();
            if (next) go(next.id);
            else if (name !== undefined) close();
        },
        discard() {
            const next = waiting();
            if (next) go(next.id);
            else leaving('top', act({ what: 'discard' }));
        },
        keep: close,
        async rename(view, name) {
            await done(client.send('characterList.renameSaved', { view, name }));
        },
        async remove(view) {
            await done(client.send('characterList.deleteSaved', { view }));
        },
        async move(view, direction) {
            const listed = savedView()?.views ?? [];
            const anchor = listed[listed.findIndex((each) => each.id === view) + direction];
            if (!anchor) return;
            const side = direction < 0 ? 'before' : 'after';
            await done(client.send('characterList.moveSaved', { view, anchor: anchor.id, side }));
        },
    };

    const controls: Controls = { search, tags: () => tagBar.value, saved: () => saved.value };
    const controlPorts: ControlPorts = {
        change(view, isTyping) {
            typed = view;
            if (isTyping) typing.ask();
            else flushTyped();
        },
        searchTags: (term) => options.findTags(term).catch(() => null),
        async tagNames(ids) {
            if (ids.some((id) => !knownTags()[id])) await settled;
            return ids.map((id): Tag & { deleted?: boolean } => knownTags()[id] ?? { id, name: '', deleted: true });
        },
        sort: (sort) => leaving('top', act({ what: 'sort', sort, seed: newSeed() })),
        reroll: () => leaving('top', act({ what: 'sort', sort: 'name:random', seed: newSeed() })),
        tagAction(id) {
            const run = barActions[id];
            if (run) {
                run();
                return;
            }
            retag(({ include, exclude }) => {
                if (include.includes(id))
                    return { include: include.filter((each) => each !== id), exclude: [...exclude, id] };
                if (exclude.includes(id)) return { exclude: exclude.filter((each) => each !== id) };
                return { include: [...include, id] };
            });
        },
        moreTags: () => void tellFailed(client.send('characterList.moreTags', {})),
        removeFolder: (id) => retag(({ include }) => ({ include: include.filter((each) => each !== id) })),
        clearFolders: () => retag(({ include }) => ({ include: include.filter((each) => !isFolder(each)) })),
        saved: views,
    };

    // ----- Selection -----

    const selection = createMemo((): ActionView => {
        const now = state()?.selection;
        if (!now) return { selecting: false, selected: [], count: 0, approximate: false, all: false };
        return {
            selecting: now.selecting,
            selected: now.selecting
                ? rows()
                      .filter((row) => row.type === 'character' && isSelected(now, row.entity, row.position))
                      .map((row) => row.entity)
                : [],
            ...countSelected(now, list()?.total ?? 0),
            all: isEverything(now),
        };
    });
    const tellGone = (gone: number) => {
        if (gone === 0) return;
        const words =
            gone === 1
                ? text`One of the selected characters no longer exists and was skipped.`
                : text`${gone} of the selected characters no longer exist and were skipped.`;
        notices.show({ tone: 'warning', text: words });
    };

    return {
        state,
        list,
        favorites: () => favorites()?.rows ?? [],
        browser,
        pages,
        controls,
        controlPorts,
        gone: () => server()?.gone,
        dropGone: () => void client.send('characterList.dropGone', {}),
        storePlace: (place: Place | null) => void client.send('characterList.place', { place }),
        read: (key: string, seen: string[]) => void client.send('characterList.read', { key, rows: seen }),
        unread: (key: string, position: number) =>
            void tellFailed(client.send('characterList.unread', { key, position })),
        openFolder: (id: string) => {
            leaving('top', act({ what: 'filter', folderCase: id }));
        },
        show,
        /** Shows the page the row is on. Resolves to false if the list doesn't have it. */
        async reveal(row: string): Promise<boolean> {
            flushTyped();
            const sent = client.send('characterList.reveal', { row });
            leaving('top', sent);
            return ((await done(sent)) as Revealed).page !== null;
        },
        /** The folder shown and those filtered by, whose tags what is imported from this list gets. */
        folderTags: () => {
            const { tags, folderCase = 'none' } = state()?.filters ?? {};
            return [
                ...new Set([...(folderCase === 'none' ? [] : [folderCase]), ...(tags?.include ?? []).filter(isFolder)]),
            ];
        },
        selection: {
            view: selection,
            mode: (selecting: boolean) => void act({ what: 'selecting', selecting }),
            all: () => void act({ what: 'selectAll', selected: !selection().all }),
            toggle: (character: string, position: number, range: boolean) => {
                const now = state()?.selection;
                if (!now) return;
                const selected = !isSelected(now, character, position);
                void act({ what: 'select', character, position, range, selected });
            },
            // In these, `only`: that character alone, in place of what is selected.
            async ids(only?: string): Promise<string[]> {
                if (only !== undefined) return [only];
                await settled;
                const ids: string[] = [];
                let after: string | null = null;
                do {
                    // oxlint-disable-next-line no-await-in-loop -- each goes on from the one before
                    const outcome = await done(client.send('characterList.selectedIds', { after }));
                    const page = outcome as SelectedIds;
                    ids.push(...page.ids);
                    tellGone(page.gone);
                    after = page.after;
                } while (after !== null);
                if (ids.length === 0) throw new Error('None of the selected characters exist any more.');
                return ids;
            },
            async summary(only?: string): Promise<Selected> {
                await settled;
                const found = (await done(client.send('characterList.selected', { only }))) as Selected;
                tellGone(found.gone);
                return found;
            },
            sharedTags: async (only?: string) =>
                (await done(client.send('characterList.sharedTags', { only }))) as ListTag[],
            async run(asked: {
                action: BulkAction;
                tags?: string[];
                swap?: boolean;
                only?: string | undefined;
            }): Promise<Ran> {
                await settled;
                const ran = (await done(client.send('characterList.run', asked))) as Ran;
                if (ran.asksSwap === null) tellGone(ran.gone);
                return ran;
            },
        },
    };
}
