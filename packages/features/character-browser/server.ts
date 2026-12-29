import type { NameStyles } from '@st/protocol/name-styles';
import { contextKey, defineFeature, kept, sessionState } from '@st/server-ui';
import type { ActionResult, User, ViewContext } from '@st/server-ui';
import * as v from 'valibot';
import {
    actions,
    allCharacters,
    changed as changedBy,
    FAVORITES_MAX,
    FAVORITES_VIEW,
    FOLDER_VIEW,
    keptOrder,
    LIST_VIEW,
    parsedSearch,
    queryOf,
    rangesOf,
    refiltered,
    rowId,
    sameFilters,
    SAMPLE_MAX,
    SAVED_PAGE,
    SAVED_VIEW,
    searchOf,
    SELECTED_MAX,
    STATE_VIEW,
    TAG_BAR_PAGE,
    TAGS_VIEW,
} from './protocol.ts';
import type {
    BulkAction,
    CharacterRow,
    FavoritesView,
    Filters,
    FolderRow,
    ListState,
    ListTag,
    ListView,
    Query,
    Ran,
    RankedTag,
    RowTag,
    Revealed,
    SavedAs,
    SavedView,
    Selected,
    SelectedIds,
    Selection,
    Sort,
    StateView,
    TagsView,
} from './protocol.ts';

export type Listed = {
    folders: FolderRow[];
    rows: CharacterRow[];
    total: number;
    approximate: boolean;
    folder: ListTag | null;
};
export type Paged<T> = { rows: T[]; next: string | null };
export type Named = { id: string; name: string };
// Whatever `view` leaves out is as in the list of all characters.
export type StoredView = Named & { view: Partial<Filters> };

export type Ports = {
    // The tab's, as stored.
    state: {
        read(context: ViewContext): Promise<ListState>;
        write(context: ViewContext, state: ListState): Promise<void>;
    };
    // The order of tags and folders.
    tagOrder(context: ViewContext): Promise<string>;
    auxiliary(context: ViewContext): Promise<ListView['auxiliary']>;
    list(user: User, query: Query, page: { offset: number; limit: number }): Promise<Listed>;
    // From 0; null if it isn't in it. `row`: a `rowId`.
    position(user: User, query: Query, row: string): Promise<number | null>;
    // The `rowId`s of the first `limit` rows.
    firstRows(user: User, query: Query, limit: number): Promise<string[]>;
    byIds(user: User, ids: string[]): Promise<CharacterRow[]>;
    // The selected characters that are there. `next`: goes on after them.
    selected(
        user: User,
        query: Query,
        selection: Selection,
        after: string | null,
    ): AsyncIterable<{ ids: string[]; next: string }>;
    // How many of `ids` aren't there any more.
    gone(user: User, ids: string[]): Promise<number>;
    tags: {
        // By id as asked: the tag it is now, after merges; null if it was deleted.
        now(user: User, ids: string[], order: string): Promise<Map<string, RankedTag | null>>;
        used(user: User, order: string, page: { limit: number; cursor: string | null }): Promise<Paged<ListTag>>;
        // The open ones.
        folders(
            user: User,
            order: string,
            page: { search: string; limit: number; cursor: string | null },
        ): Promise<Paged<ListTag>>;
        // Of each of these characters.
        on(user: User, characters: string[]): Promise<string[][]>;
    };
    saved: {
        list(user: User, search: string, page: { limit: number; cursor: string | null }): Promise<Paged<Named>>;
        get(user: User, id: string): Promise<StoredView | null>;
        create(user: User, name: string, filters: Filters): Promise<Named>;
        // Null if it is gone.
        change(user: User, id: string, to: { name?: string; filters?: Filters }): Promise<Named | null>;
        delete(user: User, id: string): Promise<void>;
        // False if one of them is gone.
        move(user: User, id: string, anchor: string, side: 'before' | 'after'): Promise<boolean>;
    };
    // Which rows were seen in the list of `listKey`.
    seen: {
        unread(user: User, key: string, rows: string[]): Promise<string[]>;
        read(user: User, key: string, rows: string[]): Promise<void>;
        forget(user: User, key: string, rows: string[]): Promise<void>;
    };
    // Starts it; it goes on by itself.
    run(user: User, asked: { action: BulkAction; tags: string[]; characters: string[]; swap: boolean }): void;
    // The name of the first that isn't a persona and whose description names {{char}} or {{user}}.
    namesRoles(user: User, characters: string[]): Promise<string | null>;
    nameStylesOf(context: ViewContext, view: string, things: string[]): Promise<NameStyles>;
};

const count = v.pipe(v.number(), v.integer(), v.minValue(1));
// How much of the tag bar and of the saved views the tab has read.
const opened = v.object({
    tags: count,
    saved: v.nullable(v.object({ search: v.string(), views: count, folders: count })),
});
type Opened = v.InferOutput<typeof opened>;
const CLOSED: Opened = { tags: TAG_BAR_PAGE, saved: null };

const SEEN_MAX = 5000;
const GONE_VIEW = 'That view is gone.';

// Views type a kept entity as what the page reads of it.
const rowOf = (row: CharacterRow): CharacterRow =>
    kept(`listCharacter:${row.id}`, contextKey(row), () => row) as unknown as CharacterRow;
const rowTagOf = ({ id, name, thing, folder }: RankedTag): RowTag => {
    const tag = { id, name, thing, folder };
    return kept(`listTag:${thing}`, contextKey(tag), () => tag) as unknown as RowTag;
};

const thingsOf = (tags: readonly { thing: string }[]) => tags.map((tag) => tag.thing);
const rowsOf = ({ folders, rows }: Listed) => [
    ...folders.map(({ id }) => rowId('folder', id)),
    ...rows.map(({ id }) => rowId('character', id)),
];

function filtersOf(view: Partial<Filters>, sort: Sort): Filters {
    const { text = '', conditions = [], tags, fav, ranges, folderCase = 'none' } = view;
    return {
        text,
        conditions,
        tags: { include: tags?.include ?? [], exclude: tags?.exclude ?? [], mode: tags?.mode ?? 'and' },
        fav,
        ranges: rangesOf(ranges),
        sort: view.sort ?? keptOrder(sort),
        folderCase,
    };
}

/** What a list is known by to `Ports.seen`: a hash of what older versions kept it by. */
export function listKey({ filter, sort }: Query): string {
    const { folder, folderOrder, ...rest } = filter;
    return contextKey(JSON.stringify({ filter: { ...rest, includeGroups: true, folder, folderOrder }, sort }));
}

export function characterBrowserFeature(ports: Ports) {
    const states = sessionState('characterList', opened);
    const openedOf = ({ session }: ViewContext) => states.get(session) ?? CLOSED;
    const open = (context: ViewContext, to: Partial<Opened>) => {
        states.set(context.session, { ...openedOf(context), ...to });
    };

    const folderView = async (user: User, id: string, order: string): Promise<StoredView | null> => {
        const tagId = id.slice(FOLDER_VIEW.length);
        const tag = (await ports.tags.now(user, [tagId], order)).get(tagId);
        if (tag?.folder !== true) return null;
        return {
            id: `${FOLDER_VIEW}${tag.id}`,
            name: tag.name,
            view: { tags: { include: [tag.id], exclude: [] } },
        };
    };
    const savedView = (user: User, id: string, order: string): Promise<StoredView | null> =>
        id.startsWith(FOLDER_VIEW) ? folderView(user, id, order) : ports.saved.get(user, id);

    /**
     * What the tab's list is set to now. A saved view it is on, with nothing changed since, is shown as that is now, and
     * tags that were merged into others are those.
     */
    const read = async (context: ViewContext) => {
        const { user } = context;
        const [stored, order] = await Promise.all([ports.state.read(context), ports.tagOrder(context)]);
        let state = stored;
        const gone: StateView['gone'] = { view: null, tags: 0 };
        if (state.saved) {
            const before = state.saved;
            const now = await savedView(user, before.id, order);
            if (now === null) {
                gone.view = before.name;
                state = { ...state, saved: null };
            } else {
                const saved: SavedAs = {
                    id: now.id,
                    name: now.name,
                    filters: filtersOf(now.view, before.filters.sort),
                };
                const isUntouched = sameFilters(state.filters, before.filters);
                state = { ...(isUntouched ? refiltered(state, saved.filters) : state), saved };
            }
        }
        const { filters, saved } = state;
        const named = [filters, ...(saved ? [saved.filters] : [])].flatMap(({ tags, folderCase }) => [
            ...tags.include,
            ...tags.exclude,
            folderCase,
        ]);
        const now = await ports.tags.now(user, [...new Set(named.filter((id) => id !== 'none'))], order);
        const idsNow = (ids: string[]) => [...new Set(ids.flatMap((id) => now.get(id)?.id ?? []))];
        const withTags = (each: Filters): Filters => {
            const include = idsNow(each.tags.include);
            const exclude = idsNow(each.tags.exclude).filter((id) => !include.includes(id));
            const folder = now.get(each.folderCase);
            return {
                ...each,
                tags: { ...each.tags, include, exclude },
                folderCase: folder?.folder === true ? folder.id : 'none',
            };
        };
        const asked = [...filters.tags.include, ...filters.tags.exclude];
        gone.tags = asked.filter((id) => !now.get(id)).length;
        state = refiltered(state, withTags(filters));
        if (saved) state = { ...state, saved: { ...saved, filters: withTags(saved.filters) } };
        const tags: Record<string, RankedTag> = {};
        for (const id of asked) {
            const tag = now.get(id);
            if (tag) tags[tag.id] = tag;
        }
        return { state, order, gone, tags };
    };

    const readState = async (context: ViewContext): Promise<StateView> => {
        const { state, gone, tags } = await read(context);
        const nameStyles = await ports.nameStylesOf(context, STATE_VIEW, thingsOf(Object.values(tags)));
        return { state, tags, gone, nameStyles };
    };

    // The page asked for; once the user has scrolled, the one that what they had in sight is on now.
    const readPage = async (user: User, { page, size, place }: ListState, query: Query) => {
        const at = async (page: number) => ({
            page,
            listed: await ports.list(user, query, { offset: (page - 1) * size, limit: size }),
        });
        const asked = await at(page);
        const rows = rowsOf(asked.listed);
        if (place && !rows.includes(place.row)) {
            const position = await ports.position(user, query, place.row);
            if (position !== null) return at(Math.floor(position / size) + 1);
        }
        const last = Math.max(1, Math.ceil(asked.listed.total / size));
        return rows.length === 0 && page > last ? at(last) : asked;
    };

    /** Rows as they are sent, and the tags on them. */
    const tagged = async (user: User, rows: CharacterRow[], order: string) => {
        const now = await ports.tags.now(user, [...new Set(rows.flatMap((row) => row.tags))], order);
        const shown = new Map<string, RankedTag>();
        const withTags = rows.map((row) => {
            const tags = [...new Set(row.tags.flatMap((id) => now.get(id) ?? []))]
                .filter((tag) => !tag.hidden)
                .toSorted((a, b) => a.rank - b.rank);
            for (const tag of tags) shown.set(tag.id, tag);
            return rowOf({ ...row, tags: tags.map(({ thing }) => thing) });
        });
        return { rows: withTags, tags: [...shown.values()] };
    };

    const readRows = async (context: ViewContext): Promise<ListView> => {
        const { user } = context;
        const { state, order } = await read(context);
        const query = queryOf(state.filters, order);
        const { page, listed } = await readPage(user, state, query);
        const { folders, rows, total, approximate, folder } = listed;
        const key = listKey(query);
        const [auxiliary, shown, unread] = await Promise.all([
            ports.auxiliary(context),
            tagged(user, rows, order),
            ports.seen.unread(user, key, rowsOf(listed)),
        ]);
        const things = thingsOf([...folders, ...shown.tags, ...(folder ? [folder] : [])]);
        return {
            page,
            size: state.size,
            total,
            approximate,
            folder,
            folders,
            rows: shown.rows,
            tags: shown.tags.map(rowTagOf),
            auxiliary,
            key,
            unread,
            nameStyles: await ports.nameStylesOf(context, LIST_VIEW, [...rows.map(({ id }) => id), ...things]),
        };
    };

    const upTo = async <T>(
        count: number,
        page: (at: { limit: number; cursor: string | null }) => Promise<Paged<T>>,
    ) => {
        const rows: T[] = [];
        let cursor: string | null = null;
        do {
            const { rows: more, next }: Paged<T> = await page({ limit: count - rows.length, cursor });
            rows.push(...more);
            cursor = next;
        } while (cursor !== null && rows.length < count);
        return { rows, more: cursor !== null };
    };

    const readTags = async (context: ViewContext): Promise<TagsView> => {
        const { user } = context;
        const [{ tagBar }, order] = await Promise.all([ports.state.read(context), ports.tagOrder(context)]);
        if (!tagBar) return null;
        const { rows, more } = await upTo(openedOf(context).tags, (at) => ports.tags.used(user, order, at));
        return { tags: rows, more, nameStyles: await ports.nameStylesOf(context, TAGS_VIEW, thingsOf(rows)) };
    };

    const readFavorites = async (context: ViewContext): Promise<FavoritesView> => {
        const { state, order } = await read(context);
        const { filters } = state;
        const search = searchOf(filters);
        const query: Query = {
            filter: { ...(search === '' ? {} : { search }), fav: true },
            sort: keptOrder(filters.sort),
        };
        const { rows } = await ports.list(context.user, query, { offset: 0, limit: FAVORITES_MAX });
        return { rows: (await tagged(context.user, rows, order)).rows };
    };

    const readSaved = async (context: ViewContext): Promise<SavedView> => {
        const { saved } = openedOf(context);
        if (saved === null) return null;
        const { user } = context;
        const order = await ports.tagOrder(context);
        const search = saved.search.trim();
        const [views, folders] = await Promise.all([
            upTo(saved.views, (at) => ports.saved.list(user, search, at)),
            upTo(saved.folders, (at) => ports.tags.folders(user, order, { search, ...at })),
        ]);
        return {
            search: saved.search,
            views: views.rows,
            more: views.more,
            folders: folders.rows,
            moreFolders: folders.more,
            nameStyles: await ports.nameStylesOf(context, SAVED_VIEW, thingsOf(folders.rows)),
        };
    };

    // Each change of a tab's state starts from what the one before it wrote.
    const turns = new Map<string, Promise<unknown>>();
    const inTurn = <T>({ session }: ViewContext, act: () => Promise<T>): Promise<T> => {
        const turn = (turns.get(session) ?? Promise.resolve()).then(act);
        const settled: Promise<unknown> = turn
            .catch(() => {})
            .then(() => {
                if (turns.get(session) === settled) turns.delete(session);
            });
        turns.set(session, settled);
        return turn;
    };

    const viewsOf = (before: ListState, after: ListState): string[] => {
        const isSame = sameFilters(before.filters, after.filters);
        const isPageSame = isSame && before.page === after.page && before.size === after.size;
        return [
            STATE_VIEW,
            ...(isPageSame ? [] : [LIST_VIEW]),
            ...(isSame ? [] : [FAVORITES_VIEW]),
            ...(before.tagBar === after.tagBar ? [] : [TAGS_VIEW]),
        ];
    };
    const edit = (context: ViewContext, step: (state: ListState) => ListState) =>
        inTurn(context, async (): Promise<ActionResult> => {
            const { state } = await read(context);
            const next = step(state);
            await ports.state.write(context, next);
            return { changed: viewsOf(state, next) };
        });

    const selectionOf = async (context: ViewContext) => {
        const { state, order } = await read(context);
        return { selection: state.selection, query: queryOf(state.filters, order) };
    };
    // `only`: that character if it is there, in place of what is selected.
    async function* selected(context: ViewContext, after: string | null = null, only?: string) {
        if (only !== undefined) {
            if ((await ports.gone(context.user, [only])) === 0) yield { ids: [only], next: only };
            return;
        }
        const { selection, query } = await selectionOf(context);
        yield* ports.selected(context.user, query, selection, after);
    }
    // Those chosen one by one, of which some may be gone.
    const named = async (context: ViewContext, only?: string) =>
        only === undefined ? Object.keys((await selectionOf(context)).selection.include) : [only];

    const feature = defineFeature({
        schemas: actions,
        state: states,
        saves: { 'characterList.save': 'steps', 'characterList.deleteSaved': 'steps' },
        views: {
            [STATE_VIEW]: readState,
            [LIST_VIEW]: readRows,
            [TAGS_VIEW]: readTags,
            [FAVORITES_VIEW]: readFavorites,
            [SAVED_VIEW]: readSaved,
        },
        actions: {
            'characterList.change': (context, change) =>
                edit(context, (state) => {
                    const next = changedBy(state, change);
                    const { include, exclude } = next.selection;
                    const named = Object.keys(include).length + Object.keys(exclude).length;
                    return named > SELECTED_MAX ? state : next;
                }),
            'characterList.place': (context, { place }) =>
                inTurn(context, async () => {
                    const stored = await ports.state.read(context);
                    const page = place === null ? stored.page : Math.floor(place.position / stored.size) + 1;
                    await ports.state.write(context, { ...stored, page, place });
                    return { changed: [] };
                }),
            'characterList.reveal': (context, { row }) =>
                inTurn(context, async () => {
                    const { state, order } = await read(context);
                    let next = state;
                    let at = await ports.position(context.user, queryOf(state.filters, order), row);
                    if (at === null && searchOf(state.filters) !== '') {
                        next = changedBy(state, { what: 'filter', ...parsedSearch('') });
                        at = await ports.position(context.user, queryOf(next.filters, order), row);
                    }
                    const revealed: Revealed = { page: at === null ? null : Math.floor(at / state.size) + 1 };
                    if (revealed.page === null) return { changed: [], outcome: revealed };
                    next = { ...next, page: revealed.page, place: null };
                    await ports.state.write(context, next);
                    // The page shown may not be the stored one (`readPage`).
                    return { changed: [...new Set([...viewsOf(state, next), LIST_VIEW])], outcome: revealed };
                }),
            'characterList.moreTags': async (context) => {
                open(context, { tags: openedOf(context).tags + TAG_BAR_PAGE });
                return { changed: [TAGS_VIEW] };
            },
            'characterList.findSaved': async (context, { search }) => {
                open(context, { saved: { search, views: SAVED_PAGE, folders: SAVED_PAGE } });
                return { changed: [SAVED_VIEW], opensViews: [SAVED_VIEW] };
            },
            'characterList.moreSaved': async (context, { of }) => {
                const { saved } = openedOf(context);
                if (saved) open(context, { saved: { ...saved, [of]: saved[of] + SAVED_PAGE } });
                return { changed: [SAVED_VIEW] };
            },
            'characterList.choose': async (context, { view }) => {
                if (view === null)
                    return edit(context, (state) => ({
                        ...refiltered(state, allCharacters(state.filters.sort)),
                        saved: null,
                    }));
                const chosen = await savedView(context.user, view, 'manual');
                if (chosen === null) return { rejected: GONE_VIEW, changed: [SAVED_VIEW] };
                return edit(context, (state) => {
                    const filters = filtersOf(chosen.view, state.filters.sort);
                    return { ...refiltered(state, filters), saved: { id: chosen.id, name: chosen.name, filters } };
                });
            },
            'characterList.save': (context, { name }) =>
                inTurn(context, async () => {
                    const { state } = await read(context);
                    const { filters, saved } = state;
                    let written: Named | null = null;
                    if (name !== undefined) written = await ports.saved.create(context.user, name, filters);
                    else if (saved && !saved.id.startsWith(FOLDER_VIEW))
                        written = await ports.saved.change(context.user, saved.id, { filters });
                    if (written === null) return { rejected: GONE_VIEW, changed: [STATE_VIEW] };
                    await ports.state.write(context, { ...state, saved: { ...written, filters } });
                    return { changed: [STATE_VIEW, SAVED_VIEW] };
                }),
            'characterList.renameSaved': async ({ user }, { view, name }) => {
                const renamed = await ports.saved.change(user, view, { name });
                return renamed ? { changed: [SAVED_VIEW, STATE_VIEW] } : { rejected: GONE_VIEW, changed: [SAVED_VIEW] };
            },
            'characterList.deleteSaved': async (context, { view }) => {
                await edit(context, (state) => (state.saved?.id === view ? { ...state, saved: null } : state));
                await ports.saved.delete(context.user, view);
                return { changed: [SAVED_VIEW, STATE_VIEW] };
            },
            'characterList.moveSaved': async ({ user }, { view, anchor, side }) => {
                const isMoved = await ports.saved.move(user, view, anchor, side);
                return isMoved ? { changed: [SAVED_VIEW] } : { rejected: GONE_VIEW, changed: [SAVED_VIEW] };
            },
            'characterList.dropGone': (context) => edit(context, (state) => state),
            // The page shows these already.
            'characterList.read': async ({ user }, { key, rows }) => {
                await ports.seen.read(user, key, rows);
                return { changed: [] };
            },
            'characterList.unread': async (context, { key, position }) => {
                const { state, order } = await read(context);
                const query = queryOf(state.filters, order);
                if (listKey(query) !== key) return { rejected: 'The list has changed since.' };
                const rows = await ports.firstRows(context.user, query, Math.min(position + 1, SEEN_MAX));
                await ports.seen.forget(context.user, key, rows);
                return { changed: [] };
            },
            'characterList.selected': async (context, { only }) => {
                const first: string[] = [];
                let count = 0;
                for await (const { ids } of selected(context, null, only)) {
                    count += ids.length;
                    first.push(...ids.slice(0, SAMPLE_MAX - first.length));
                }
                const sample = await ports.byIds(context.user, first);
                const outcome: Selected = {
                    count,
                    gone: await ports.gone(context.user, await named(context, only)),
                    sample: sample.map(({ id, name, picture }) => ({ id, name, picture })),
                };
                return { changed: [], outcome };
            },
            'characterList.selectedIds': async (context, { after }) => {
                const { selection } = await selectionOf(context);
                const gone = after === null ? await ports.gone(context.user, Object.keys(selection.include)) : 0;
                let outcome: SelectedIds = { ids: [], after: null, gone };
                for await (const { ids, next } of selected(context, after)) {
                    if (ids.length === 0) continue;
                    outcome = { ids, after: next, gone };
                    break;
                }
                return { changed: [], outcome };
            },
            'characterList.sharedTags': async (context, { only }) => {
                let shared: string[] | null = null;
                for await (const { ids } of selected(context, null, only)) {
                    for (const tags of await ports.tags.on(context.user, ids)) {
                        const on: Set<string> = new Set(tags);
                        shared = shared === null ? tags : shared.filter((id) => on.has(id));
                    }
                    if (shared?.length === 0) break;
                }
                const now = await ports.tags.now(context.user, shared ?? [], await ports.tagOrder(context));
                const outcome: ListTag[] = [...now.values()]
                    .flatMap((tag) => tag ?? [])
                    .toSorted((a, b) => a.rank - b.rank)
                    .map(({ id, name, thing }) => ({ id, name, thing }));
                return { changed: [], outcome };
            },
            'characterList.run': async (context, { action, tags, swap, only }) => {
                const { user } = context;
                const characters: string[] = [];
                for await (const { ids } of selected(context, null, only)) characters.push(...ids);
                if (characters.length === 0) return { rejected: 'None of the selected characters exist any more.' };
                const asksSwap =
                    action === 'persona' && swap === undefined ? await ports.namesRoles(user, characters) : null;
                if (asksSwap === null) ports.run(user, { action, tags, characters, swap: swap === true });
                const tagsNow = await ports.tags.now(user, tags, 'manual');
                const outcome: Ran = {
                    asksSwap,
                    gone: await ports.gone(user, await named(context, only)),
                    tags: [...tagsNow.values()].flatMap((tag) =>
                        tag ? [{ id: tag.id, name: tag.name, thing: tag.thing }] : [],
                    ),
                };
                return { changed: [], outcome };
            },
        },
    });
    return { feature };
}
