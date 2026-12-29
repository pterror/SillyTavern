import * as v from 'valibot';
import type { ActionSchemas, PageSpec } from '@st/protocol';
import type { NameStyles } from '@st/protocol/name-styles';

// The character list page. What a tab's list shows is the tab's own `ListState`; a tab opened from it starts with it.
export const PAGE: PageSpec = { id: 'characters', actsOnChat: false };

export const STATE_VIEW = 'characterList.state';
export const LIST_VIEW = 'characterList.rows';
export const TAGS_VIEW = 'characterList.tags';
export const FAVORITES_VIEW = 'characterList.favorites';
export const SAVED_VIEW = 'characterList.saved';

export const PAGE_SIZES = [10, 25, 50, 100, 250, 500, 1000] as const;
export const DEFAULT_SIZE = 50;
export const FAVORITES_MAX = 25;
// Tags in the bar, at first and with each "more".
export const TAG_BAR_PAGE = 50;
export const SAVED_PAGE = 50;
export const SELECTED_MAX = 10_000;

const id = v.pipe(v.string(), v.regex(/^[1-9]\d*$/));
const tagId = v.pipe(v.string(), v.minLength(1), v.maxLength(300));
const whole = v.pipe(v.number(), v.integer(), v.minValue(0));

// ----- What is listed, and in what order -----

const condition = v.object({
    field: v.string(),
    op: v.picklist(['contains', 'not_contains']),
    value: v.string(),
});
export type Condition = v.InferOutput<typeof condition>;

const bound = v.object({ min: v.optional(v.number()), max: v.optional(v.number()) });
export type Bound = { min?: number | undefined; max?: number | undefined };

export type Order = { field: string; order: 'asc' | 'desc'; seed?: number };
// By `search`, `tie` is the order chosen before the search: it decides between equals, and is back after the search.
export type Sort = Order & { tie?: Order };

export type Filters = {
    text: string;
    conditions: Condition[];
    tags: { include: string[]; exclude: string[]; mode?: 'and' | 'or' | undefined };
    fav?: boolean | undefined;
    ranges?: Record<string, Bound> | undefined;
    sort: Sort;
    // The folder shown, by its tag; 'none' outside folders.
    folderCase: string;
};

export const SORTS = [
    { value: 'search:desc', label: 'Search' },
    { value: 'name:asc', label: 'A-Z' },
    { value: 'name:desc', label: 'Z-A' },
    { value: 'create_date:desc', label: 'Newest' },
    { value: 'create_date:asc', label: 'Oldest' },
    { value: 'fav:desc', label: 'Favorites' },
    { value: 'date_last_chat:desc', label: 'Recent' },
    { value: 'chat_size:desc', label: 'Largest history' },
    { value: 'chat_size:asc', label: 'Smallest history' },
    { value: 'data_size:desc', label: 'Most tokens' },
    { value: 'data_size:asc', label: 'Least tokens' },
    { value: 'name:random', label: 'Random' },
].map((each) => ({ ...each, search: each.value === 'search:desc' }));

/** The fields a search can be of, as they are typed, with what else they are called. */
export const FIELDS: { value: string; label: string; aliases: string[] }[] = [
    { value: 'name', label: 'Name', aliases: [] },
    { value: 'tag', label: 'Tag name', aliases: ['tags'] },
    { value: 'description', label: 'Description', aliases: ['desc'] },
    { value: 'personality', label: 'Personality', aliases: [] },
    { value: 'scenario', label: 'Scenario', aliases: [] },
    { value: 'greeting', label: 'Greeting', aliases: [] },
    { value: 'alternate', label: 'Other greetings', aliases: ['alt'] },
    { value: 'example', label: 'Example messages', aliases: [] },
    { value: 'notes', label: "Creator's notes", aliases: [] },
    { value: 'creator', label: 'Creator', aliases: ['from', 'by', 'author'] },
];

export const RANGES: { field: string; label: string; unit: 'date' | 'kb' | 'count' }[] = [
    { field: 'create_date', label: 'Created', unit: 'date' },
    { field: 'date_last_chat', label: 'Last message', unit: 'date' },
    { field: 'chat_size', label: 'History size', unit: 'kb' },
    { field: 'data_size', label: 'Card length', unit: 'count' },
];

const FIELD_OF = new Map(
    FIELDS.flatMap(({ value, aliases }) => [value, ...aliases].map((name): [string, string] => [name, value])),
);

const TOKENS = /[^\s"]*"[^"]*"|\S+/g;
const CONDITION = /^(-)?([A-Za-z][A-Za-z0-9_]*):(.+)$/;
const TYPED = /(?:^|\s)(-)?([A-Za-z][A-Za-z0-9_]*):("[^"]*"|\S+)$/;

/** A search as stored: words, and `field:value` conditions, `-field:value` to leave those out. */
export function parsedSearch(search: string): Pick<Filters, 'text' | 'conditions'> {
    const words: string[] = [];
    const conditions: Condition[] = [];
    for (const token of search.trim().match(TOKENS) ?? []) {
        const [, minus, name = '', value = ''] = CONDITION.exec(token) ?? [];
        const field = FIELD_OF.get(name.toLowerCase());
        if (field === undefined) words.push(token);
        else conditions.push({ field, op: minus === '-' ? 'not_contains' : 'contains', value });
    }
    return { text: words.join(' '), conditions };
}

export function searchOf({ text, conditions }: Pick<Filters, 'text' | 'conditions'>): string {
    return [
        ...conditions
            .filter(({ value }) => value.trim() !== '')
            .map(({ field, op, value }) => `${op === 'not_contains' ? '-' : ''}${field}:${value}`),
        text.trim(),
    ]
        .filter(Boolean)
        .join(' ');
}

/** The condition that `text` ends with once a space is typed after it, and the text without it. */
export function typedCondition(text: string): { text: string; condition: Condition } | null {
    if (!text.endsWith(' ')) return null;
    const typed = TYPED.exec(text.slice(0, -1));
    const field = FIELD_OF.get(typed?.[2]?.toLowerCase() ?? '');
    if (!typed || field === undefined) return null;
    return {
        text: text.slice(0, typed.index),
        condition: { field, op: typed[1] === '-' ? 'not_contains' : 'contains', value: typed[3]! },
    };
}

export function rangesOf(ranges: Filters['ranges']): Record<string, { min?: number; max?: number }> | undefined {
    const kept: Record<string, { min?: number; max?: number }> = {};
    for (const { field } of RANGES) {
        const { min, max } = ranges?.[field] ?? {};
        const ends = {
            ...(Number.isFinite(min) ? { min: min! } : {}),
            ...(Number.isFinite(max) ? { max: max! } : {}),
        };
        if (Object.keys(ends).length > 0) kept[field] = ends;
    }
    return Object.keys(kept).length > 0 ? kept : undefined;
}

const modeOf = ({ include, mode }: Filters['tags']) => (mode === 'or' && include.length > 1 ? 'or' : 'and');

export type Query = {
    filter: {
        search?: string;
        tags?: { include: string[]; exclude: string[]; mode: 'and' | 'or' };
        ranges?: Record<string, { min?: number; max?: number }>;
        fav?: boolean;
        folder?: string;
        folderOrder?: string;
    };
    sort: Sort;
};

/** What the server is asked for. `folderOrder`: the order of tags. */
export function queryOf(filters: Filters, folderOrder: string): Query {
    const { tags, fav, folderCase } = filters;
    const search = searchOf(filters);
    const ranges = rangesOf(filters.ranges);
    const { field, order, seed, tie } = filters.sort;
    return {
        filter: {
            ...(search === '' ? {} : { search }),
            ...(tags.include.length + tags.exclude.length === 0
                ? {}
                : { tags: { include: tags.include, exclude: tags.exclude, mode: modeOf(tags) } }),
            ...(ranges ? { ranges } : {}),
            ...(typeof fav === 'boolean' ? { fav } : {}),
            folder: folderCase,
            folderOrder,
        },
        sort: {
            field,
            order,
            ...(field === 'random' ? { seed: seed ?? 0 } : {}),
            ...(field === 'search' && tie ? { tie } : {}),
        },
    };
}

const orderKey = ({ field, order, seed, tie }: Sort): unknown => [
    field,
    order,
    field === 'random' ? seed : null,
    tie ? orderKey(tie) : null,
];
const filtersKey = (filters: Filters) =>
    JSON.stringify([
        searchOf(filters),
        filters.tags.include.toSorted(),
        filters.tags.exclude.toSorted(),
        modeOf(filters.tags),
        rangesOf(filters.ranges) ?? null,
        filters.fav ?? null,
        orderKey(filters.sort),
        filters.folderCase,
    ]);

export const sameFilters = (a: Filters, b: Filters): boolean => filtersKey(a) === filtersKey(b);

/** The order kept through a search. */
export const keptOrder = ({ tie, ...order }: Sort): Order =>
    order.field === 'search' ? (tie ?? { field: 'name', order: 'asc' }) : order;

export const allCharacters = (sort: Sort): Filters => ({
    text: '',
    conditions: [],
    tags: { include: [], exclude: [], mode: 'and' },
    sort: keptOrder(sort),
    folderCase: 'none',
});

/** The value of `SORTS` that `sort` is. */
export const sortValue = ({ field, order }: Sort): string =>
    field === 'search' ? 'search:desc' : field === 'random' ? 'name:random' : `${field}:${order}`;

/** `seed`: for a random order. */
export function sortFrom(value: string, before: Sort, seed: number): Sort | null {
    if (!SORTS.some((each) => each.value === value)) return null;
    if (value === 'search:desc') return { field: 'search', order: 'asc', tie: keptOrder(before) };
    if (value === 'name:random') return { field: 'random', order: 'asc', seed };
    const [field = '', order] = value.split(':');
    return { field, order: order === 'desc' ? 'desc' : 'asc' };
}

// ----- Selection -----

/**
 * What is selected of a list: rows by their positions in it, but for those named. `last`: where a range starts from
 * (Shift). `include` and `exclude`: characters, with their positions when they were chosen.
 */
export type Selection = {
    selecting: boolean;
    all: boolean;
    ranges: [number, number][];
    excludeRanges: [number, number][];
    include: Record<string, number>;
    exclude: Record<string, number>;
    last: { position: number; selected: boolean } | null;
};

export const NOTHING_SELECTED: Selection = {
    selecting: false,
    all: false,
    ranges: [],
    excludeRanges: [],
    include: {},
    exclude: {},
    last: null,
};

const inRanges = (ranges: Selection['ranges'], position: number) =>
    ranges.some(([from, to]) => position >= from && position <= to);

function withRange(ranges: Selection['ranges'], a: number, b: number): Selection['ranges'] {
    const merged: [number, number][] = [];
    const all: [number, number][] = [...ranges, [a, b]];
    for (const [from, to] of all.toSorted((x, y) => x[0] - y[0])) {
        const last = merged.at(-1);
        if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to);
        else merged.push([from, to]);
    }
    return merged;
}

const withoutRange = (ranges: Selection['ranges'], a: number, b: number): Selection['ranges'] =>
    ranges.flatMap(([from, to]) => {
        if (to < a || from > b) return [[from, to] as [number, number]];
        const left: [number, number][] = [];
        if (from < a) left.push([from, a - 1]);
        if (to > b) left.push([b + 1, to]);
        return left;
    });

const without = (named: Record<string, number>, isGone: (character: string, position: number) => boolean) =>
    Object.fromEntries(Object.entries(named).filter(([character, position]) => !isGone(character, position)));

export function isSelected(selection: Selection, character: string, position: number): boolean {
    if (character in selection.exclude) return false;
    if (character in selection.include) return true;
    return selection.all ? !inRanges(selection.excludeRanges, position) : inRanges(selection.ranges, position);
}

export const isEverything = ({ all, excludeRanges, exclude }: Selection): boolean =>
    all && excludeRanges.length === 0 && Object.keys(exclude).length === 0;

export const isNothing = ({ all, ranges, include }: Selection): boolean =>
    !all && ranges.length === 0 && Object.keys(include).length === 0;

/** `approximate`: ranges may have folders in them, which aren't selected. */
export function countSelected(selection: Selection, total: number): { count: number; approximate: boolean } {
    const width = (ranges: Selection['ranges']) =>
        ranges.reduce((sum, [from, to]) => sum + Math.max(0, Math.min(to, total - 1) - from + 1), 0);
    const included = Object.keys(selection.include).length;
    if (!selection.all && selection.ranges.length === 0) return { count: included, approximate: false };
    const excluded = Object.keys(selection.exclude).length;
    const rows = selection.all ? total - width(selection.excludeRanges) : width(selection.ranges);
    return { count: Math.max(0, rows - excluded + included), approximate: true };
}

function withOne(selection: Selection, character: string, position: number, selected: boolean): Selection {
    if (isSelected(selection, character, position) === selected) return selection;
    const isIt = (name: string) => name === character;
    const { include, exclude } = selection;
    if (selected)
        return character in exclude
            ? { ...selection, exclude: without(exclude, isIt) }
            : { ...selection, include: { ...include, [character]: position } };
    return character in include
        ? { ...selection, include: without(include, isIt) }
        : { ...selection, exclude: { ...exclude, [character]: position } };
}

function withStretch(selection: Selection, a: number, b: number, selected: boolean): Selection {
    const from = Math.min(a, b);
    const to = Math.max(a, b);
    const { all, ranges, excludeRanges } = selection;
    const isInside = (_: string, position: number) => position >= from && position <= to;
    const left = selected ? withoutRange(excludeRanges, from, to) : withoutRange(ranges, from, to);
    return {
        ...selection,
        ranges: !selected ? left : all ? ranges : withRange(ranges, from, to),
        excludeRanges: selected ? left : all ? withRange(excludeRanges, from, to) : excludeRanges,
        include: without(selection.include, isInside),
        exclude: without(selection.exclude, isInside),
    };
}

/** A click on a row. With Shift, all from the last one clicked, if that was made the same. */
function clicked(
    selection: Selection,
    { character, position, range: isRange, selected }: Extract<Change, { what: 'select' }>,
): Selection {
    const { last } = selection;
    if (isRange && last && last.selected !== selected) return selection;
    const next =
        isRange && last
            ? withStretch(selection, last.position, position, selected)
            : withOne(selection, character, position, selected);
    return { ...next, last: { position, selected } };
}

// ----- State -----

/**
 * The first visible row, `offset` below the top of what is visible (less than 0 if partly above) and `height` tall, in
 * CSS pixels. `position`: from the first of the whole list.
 */
export const place = v.object({
    row: v.pipe(v.string(), v.maxLength(320)),
    position: whole,
    offset: v.number(),
    height: v.pipe(v.number(), v.minValue(0)),
});
export type Place = v.InferOutput<typeof place>;

/** The saved view a list was set to, as it was then. A folder's is `folder:` and its tag. */
export type SavedAs = { id: string; name: string; filters: Filters };
export const FOLDER_VIEW = 'folder:';

export type ListState = {
    filters: Filters;
    page: number;
    size: number;
    place: Place | null;
    grid: boolean;
    tagBar: boolean;
    searchForm: boolean;
    saved: SavedAs | null;
    selection: Selection;
};

/** What the list goes back to by discarding changes. */
export const savedFilters = ({ saved, filters }: ListState): Filters => saved?.filters ?? allCharacters(filters.sort);

const change = v.variant('what', [
    v.object({
        what: v.literal('filter'),
        text: v.optional(v.string()),
        conditions: v.optional(v.array(condition)),
        tags: v.optional(
            v.object({
                include: v.array(tagId),
                exclude: v.array(tagId),
                mode: v.optional(v.picklist(['and', 'or'])),
            }),
        ),
        // Null, and no ranges: no longer filtered by these.
        fav: v.optional(v.nullable(v.boolean())),
        ranges: v.optional(v.record(v.string(), bound)),
        folderCase: v.optional(v.pipe(v.string(), v.minLength(1))),
    }),
    // `seed`: for a random order.
    v.object({ what: v.literal('sort'), sort: v.string(), seed: whole }),
    v.object({ what: v.literal('discard') }),
    v.object({ what: v.literal('page'), page: v.pipe(whole, v.minValue(1)) }),
    v.object({ what: v.literal('size'), size: v.pipe(whole, v.minValue(1), v.maxValue(PAGE_SIZES.at(-1)!)) }),
    v.object({ what: v.literal('show'), part: v.picklist(['grid', 'tagBar', 'searchForm']), shown: v.boolean() }),
    v.object({ what: v.literal('selecting'), selecting: v.boolean() }),
    // `selected`: what the click made of the row. The page does it again on views that have it already.
    v.object({
        what: v.literal('select'),
        character: id,
        position: whole,
        range: v.boolean(),
        selected: v.boolean(),
    }),
    v.object({ what: v.literal('selectAll'), selected: v.boolean() }),
]);
export type Change = v.InferOutput<typeof change>;

/** Clears what depends on what is listed, if that changed. */
export function refiltered(state: ListState, filters: Filters): ListState {
    if (sameFilters(state.filters, filters)) return { ...state, filters };
    const { selecting } = state.selection;
    return { ...state, filters, page: 1, place: null, selection: { ...NOTHING_SELECTED, selecting } };
}

/** Starting a search orders by it, and ending it goes back to the order before. */
function sortedBySearch(before: Filters, next: Filters): Filters {
    const isSearched = searchOf(next) !== '';
    if (isSearched && searchOf(before) === '' && next.sort.field !== 'search')
        return { ...next, sort: { field: 'search', order: 'asc', tie: keptOrder(next.sort) } };
    if (!isSearched && next.sort.field === 'search') return { ...next, sort: keptOrder(next.sort) };
    return next;
}

function filteredBy(filters: Filters, to: Extract<Change, { what: 'filter' }>): Filters {
    return {
        text: to.text ?? filters.text,
        conditions: to.conditions ?? filters.conditions,
        tags: to.tags ?? filters.tags,
        fav: to.fav === undefined ? filters.fav : (to.fav ?? undefined),
        ranges: to.ranges === undefined ? filters.ranges : rangesOf(to.ranges),
        sort: filters.sort,
        folderCase: to.folderCase ?? filters.folderCase,
    };
}

/** The state after what the user did. The page draws it so at once, and the server stores it so. */
export function changed(state: ListState, done: Change): ListState {
    const { filters, selection } = state;
    switch (done.what) {
        case 'filter':
            return refiltered(state, sortedBySearch(filters, filteredBy(filters, done)));
        case 'sort': {
            const sort = sortFrom(done.sort, filters.sort, done.seed);
            return sort === null ? state : refiltered(state, { ...filters, sort });
        }
        case 'discard':
            return refiltered(state, savedFilters(state));
        case 'page':
            return { ...state, page: done.page, place: null };
        case 'size':
            return { ...state, size: done.size, page: 1, place: null };
        case 'show':
            return { ...state, [done.part]: done.shown };
        case 'selecting':
            return { ...state, selection: { ...NOTHING_SELECTED, selecting: done.selecting } };
        case 'select':
            return { ...state, selection: clicked(selection, done) };
        case 'selectAll':
            return { ...state, selection: { ...NOTHING_SELECTED, selecting: selection.selecting, all: done.selected } };
    }
}

// ----- Actions -----

const viewId = v.pipe(v.string(), v.minLength(1), v.maxLength(320));
const viewName = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(200));

export const BULK_ACTIONS = ['favorite', 'duplicate', 'persona', 'tagAdd', 'tagRemove', 'tagReset'] as const;
export type BulkAction = (typeof BULK_ACTIONS)[number];

export const actions = {
    'characterList.change': change,
    // Where it was scrolled to.
    'characterList.place': v.object({ place: v.nullable(place) }),
    // Shows the page `row` is on; without the search, if that leaves it out. The outcome is `Revealed`.
    'characterList.reveal': v.object({ row: v.pipe(v.string(), v.maxLength(320)) }),
    'characterList.moreTags': v.object({}),
    // Reads the saved views whose names have `search` in them, and the folders.
    'characterList.findSaved': v.object({ search: v.pipe(v.string(), v.maxLength(200)) }),
    'characterList.moreSaved': v.object({ of: v.picklist(['views', 'folders']) }),
    // Null: all characters.
    'characterList.choose': v.object({ view: v.nullable(viewId) }),
    // Without `name`, over the one the list was set to.
    'characterList.save': v.object({ name: v.optional(viewName) }),
    'characterList.renameSaved': v.object({ view: viewId, name: viewName }),
    'characterList.deleteSaved': v.object({ view: viewId }),
    'characterList.moveSaved': v.object({ view: viewId, anchor: viewId, side: v.picklist(['before', 'after']) }),
    // The user was told of `StateView.gone`.
    'characterList.dropGone': v.object({}),
    // These rows were seen in the list of `key`.
    'characterList.read': v.object({ key: v.string(), rows: v.pipe(v.array(v.string()), v.maxLength(1000)) }),
    // Those from the first one to the one at `position` weren't.
    'characterList.unread': v.object({ key: v.string(), position: whole }),
    // In this and the three below, `only`: that character alone, in place of what is selected.
    // The outcome is `Selected`.
    'characterList.selected': v.object({ only: v.optional(id) }),
    // The next characters of the selection; the outcome is `SelectedIds`.
    'characterList.selectedIds': v.object({ after: v.nullable(v.string()) }),
    // The tags they all have; the outcome is `ListTag[]`.
    'characterList.sharedTags': v.object({ only: v.optional(id) }),
    // Does it to all that is selected, one after another, while the page goes on. `swap`, for 'persona': whether those
    // whose description names {{char}} or {{user}} go in as a copy with the two swapped; if there are any and it is left
    // out, nothing is done. The outcome is `Ran`.
    'characterList.run': v.object({
        action: v.picklist(BULK_ACTIONS),
        tags: v.optional(v.pipe(v.array(tagId), v.maxLength(1000)), []),
        swap: v.optional(v.boolean()),
        only: v.optional(id),
    }),
} satisfies ActionSchemas;

export const IDS_MAX = 500;
export const SAMPLE_MAX = 30;

// `page` null: it isn't in the list.
export type Revealed = { page: number | null };
export type Sample = { id: string; name: string; picture: Picture };
// `gone`: how many of those chosen one by one, or the one of `only`, aren't there any more.
export type Selected = { count: number; gone: number; sample: Sample[] };
// `gone`: as in `Selected`, told with the first of them.
export type SelectedIds = { ids: string[]; after: string | null; gone: number };
// `asksSwap`: the name of the first one that `swap` is needed for; nothing was done then. `tags`: those asked for.
export type Ran = { asksSwap: string | null; gone: number; tags: ListTag[] };

// ----- Views -----

/** `still`: without its animation, if it has one. `url` null: there is none. */
export type Picture = { url: string | null; still?: string | undefined };

export type ListTag = { id: string; name: string; thing: string };
export type RowTag = ListTag & { folder: boolean };
// `rank`: its place in the order of tags, among those sent with it.
// `hidden`: rows leave it out.
export type RankedTag = RowTag & { hidden: boolean; rank: number };

export type StateView = {
    state: ListState;
    // Those in the filters.
    tags: Record<string, RankedTag>;
    // What the state was set to and is left out of it, as it was deleted: the name of the saved view, and how many tags.
    gone: { view: string | null; tags: number };
    nameStyles: NameStyles;
};

// The same in every list.
export type CharacterRow = {
    id: string;
    name: string;
    file: string;
    picture: Picture;
    favorite: boolean;
    // Its content can't be read.
    damaged: boolean;
    // The start of it.
    description: string;
    creator: string;
    version: string;
    // Those shown, in the order of tags, by `thing`, which is much shorter than their ids.
    tags: string[];
};
// `count`: with '~' before it if there may be more.
export type FolderRow = { id: string; name: string; thing: string; open: boolean; count: string; pictures: Picture[] };

export type ListView = {
    page: number;
    size: number;
    total: number;
    approximate: boolean;
    // The one shown.
    folder: ListTag | null;
    // Before the rows.
    folders: FolderRow[];
    rows: CharacterRow[];
    // Those shown on the rows.
    tags: RowTag[];
    auxiliary: 'creator' | 'version';
    // What is listed, for `characterList.read`, and those of these rows not seen in it yet (`rowId`).
    key: string;
    unread: string[];
    nameStyles: NameStyles;
};

export const rowId = (type: 'character' | 'folder', entity: string): string => `${type}:${entity}`;

// Null while the bar is hidden.
export type TagsView = { tags: ListTag[]; more: boolean; nameStyles: NameStyles } | null;
export type FavoritesView = { rows: CharacterRow[] };
// Null until it is asked for.
export type SavedView = {
    search: string;
    views: { id: string; name: string }[];
    more: boolean;
    folders: ListTag[];
    moreFolders: boolean;
    nameStyles: NameStyles;
} | null;
