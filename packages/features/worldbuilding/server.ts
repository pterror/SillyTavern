import {
    actions,
    BULK_JOBS_VIEW,
    CARD_RELATIONS_LIMIT,
    CARD_VIEW,
    ENTRY_VIEW,
    CHARACTERS_FOUND_PER_QUERY,
    CHARACTERS_FOUND_VIEW,
    FOUND_PER_QUERY,
    FOUND_VIEW,
    KEY_ENTRIES_LIMIT,
    KEY_ENTRIES_VIEW,
    KEY_SUGGESTIONS_LIMIT,
    KEY_SUGGESTIONS_VIEW,
    LAST_CHANGE_VIEW,
    LOOPS_LEFT_BY_JOBS_VIEW,
    MAX_CARDS_PER_REQUEST,
    MENTION_CHECKS_PER_REQUEST,
    OVERVIEW_VIEW,
    BACKLINKS_VIEW,
    CARD_LIMIT_ERROR,
    requestFitsBudget,
    sameLayout,
    RELATION_KINDS_VIEW,
    RESULTS_VIEW,
    PICKED_AT_MOST,
    SELECTION_VIEW,
    SELECTION_WALK_STEPS,
    stepFitsTheBudget,
    topLevelPerRequest,
    TEXT_LINK_READS_PER_REQUEST,
    WALK_STEPS_PER_REQUEST,
    WORLD_VIEW,
    WORLDS_VIEW,
    VIEWS_VIEW,
    AXES_VIEW,
    CELL_CARDS_PER_PAGE,
    CELL_COUNT_LIMIT,
    CELL_HEADS_ABOVE,
    shapeOf,
    ENTRIES_NAMED_PER_LOOP,
    LOOPS_LIMIT,
    WORLD_SORT,
    axisItem,
    chip,
    drawing,
    layout,
    rowField,
    viewSort,
} from './protocol.ts';
import type {
    AxesView,
    AxisCell,
    AxisHeader,
    AxisItem,
    CellCard,
    BulkAction,
    BulkJob,
    BulkJobsView,
    CardRequest,
    CardView,
    Chip,
    DamagedEntryCell,
    EntryCell,
    HoverCard,
    FoundEntry,
    CharactersFoundView,
    FilterItem,
    FoundView,
    ResultsView,
    EntryView,
    ExportedWorld,
    KeyEntriesView,
    KeySuggestionsView,
    World,
    WorldsView,
    WorldView,
    OpenWorldView,
    LastChangeView,
    LoopsLeftByJobsView,
    MentionedIn,
    Named,
    OpenEntryView,
    EntrySettings,
    OverviewCell,
    OverviewLayout,
    OverviewPage,
    OverviewView,
    BacklinksSection,
    BacklinksViewport,
    BacklinksView,
    RelationKind,
    RelationKindsView,
    SelectionView,
    ReportedLoop,
    ReportedLoops,
    StepLanding,
    EntryAt,
    UnreachableLoop,
    CardSettings,
    SavedView,
    ViewSort,
    ViewsView,
    ConflictNotice,
    Deleted,
    Edited,
    EditScope,
    EntryUndo,
    EntryVersion,
    MovedFrom,
    PutIn,
} from './protocol.ts';
import * as v from 'valibot';
import { contextKey, defineFeature, entity, patch, patchOf, sessionState } from '@st/server-ui';
import type { ActionContext, ActionResult, Upload, User, ViewContext } from '@st/server-ui';
import type { NameStyles } from '@st/protocol/name-styles';

export type Who = { user: User; session: string };

export type Grouping = { book: string; groupBy: string | null };

// `pages` consecutive pages starting at `from` (null: the first).
export type PagesRun = { from: string | null; pages: number };

// Mention pages scan at most `mentionChecks` entries in total; text links take at most `textLinkReads` reads.
export type EntryRequest = { mentions: PagesRun; mentionChecks: number; textLinkReads: number };

// Top-level entries the tab has read, from the first up to `endRank`, streamed one topLevelPerRequest read per part.
export type CurrentOverview = Grouping & { sort: ViewSort; endRank: number; layout: OverviewLayout };

// `sort`: a field sort reads the world ungrouped (`groupBy` null); grouped reads use the world's order.
export type OverviewQuery = Grouping & { sort: ViewSort; firstRank: number; endRank: number; layout: OverviewLayout };

// A store cell with its rank among the top-level entries.
export type Ranked<T> = T & { topLevelRank: number };

export type OverviewRange = { topLevelCount: number; firstRank: number; entries: Ranked<OverviewCell>[] };

export type RankedSection = Omit<BacklinksSection, 'entries'> & { entries: Ranked<EntryCell | DamagedEntryCell>[] };

// The rank is a list position, not part of the cell's identity.
const unranked = <T extends object>(ranked: Ranked<T>): T => {
    const { topLevelRank: _, ...cell } = ranked;
    return cell as unknown as T;
};

// `groupBy` undefined: the world's default grouping, its first relation kind (none if it has none). `around`: an
// occurrence whose top-level entry the read must include.
export type ShowWorldOptions = {
    layout: OverviewLayout;
    ahead: number;
    groupBy?: string | null | undefined;
    around: string | null;
};

export type OverviewStep = { from: string | null; by: number } | { from: string; to: 'parent' | 'firstChild' };

export type BacklinksRange = { kind: string; firstRank: number; endRank: number; stepLandedOn: string | null };

export type BacklinksQuery = {
    book: string;
    entry: string;
    layout: OverviewLayout;
    endRank: number;
    loadedRanges: BacklinksRange[];
    maxCards: number;
};

export type RelationChange = { entry: string; kind: string; target: string } & (
    | { change: 'add'; weak: boolean; after: string | null; before: string | null }
    | { change: 'move'; newTarget: string; after: string | null; before: string | null }
    | { change: 'remove' }
    | { change: 'setWeak'; weak: boolean }
);

export type RelationChangeOutcome = { rejected: string } | { unreachableLoops: UnreachableLoop[] } | 'missing';

export type EntryContent =
    | (Omit<OpenEntryView, 'book' | 'entry' | 'mentionedIn'> & { mentionedIn: MentionedIn })
    | { deleted: true }
    | { deleted: false; damaged: true; label: Named | null }
    | null;

export type EntryEdit =
    | { change: 'text'; text: string }
    | { change: 'title'; title: string }
    | { change: 'addKeys'; keys: string[]; as: 'name' | 'trigger' }
    | { change: 'renameKey'; key: string; to: string }
    | { change: 'setKeyAs'; key: string; as: 'name' | 'trigger' }
    | { change: 'removeKey'; key: string }
    | { change: 'settings'; fields: Partial<Omit<EntrySettings, 'characterFilter'>> }
    | { change: 'characterFilter'; filter: { exclude: boolean } | { add: FilterItem } | { remove: FilterItem } };

export type EntryCreation = {
    after: string | null;
    name: string | null;
    relation: { kind: string; target: string } | null;
};

export type EntryWriteRejection = 'missing' | 'no entry' | { rejected: string };

// `undo` null: the edit changed nothing, or was itself the undo of an edit made only here.
export type EntryEditResult = { undo: EntryUndo | null } | EntryWriteRejection | ConflictNotice;

export type NewWorld = { book: string } | { rejected: string };

export type ResultsQuery = {
    book: string;
    groupBy: string | null;
    layout: OverviewLayout;
    query: string;
    chips: Chip[];
    pageSize: number;
    from: string | null;
    pages: number;
    // Max keys a chip region walk reads across all the run's pages.
    walkSteps: number;
};

export type SearchResults = {
    chips: { kindName: string | null; target: Named | null }[];
    pages: { cursor: string | null; entries: (EntryCell | DamagedEntryCell)[]; next: string | null }[];
};

export type Found = { entries: FoundEntry[]; next: string | null };

export type NameSuggestionChange = 'ok' | 'missing' | { rejected: string };

// `filter` null: the whole world.
export type SessionSelection = {
    book: string;
    base: 'none' | 'matching';
    filter: { query: string; chips: Chip[] } | null;
    except: string[];
};

export type SelectionCount = Omit<Extract<SelectionView, { base: unknown }>, 'book' | 'base'>;

export type CellsQuery = {
    book: string;
    groupBy: string | null;
    layout: OverviewLayout;
    query: string;
    chips: Chip[];
    cells: { items: AxisItem[]; limit: number }[];
    countUpTo: number;
    walkSteps: number;
};

export type CellPage = { entries: CellCard[]; count: number; capped: boolean; more: boolean };

// The reader's layer over a world's views: `changed` copies of world views by id, and the reader's `own` views.
export type UserViews = { changed: Record<string, SavedView>; own: SavedView[] };

export type StoredViews = { world: SavedView[]; userViews: UserViews };

export type Ports = {
    readViews(user: User, book: string): Promise<StoredViews | null>;
    writeUserViews(who: Who, book: string, userViews: UserViews): Promise<'ok' | 'missing'>;
    // Renames or deletes world view `id` and writes the reader's layer in one write.
    changeWorldView(
        who: Who,
        book: string,
        id: string,
        change: { name: string } | { deleted: true },
        userViews: UserViews,
    ): Promise<'ok' | 'missing' | 'no view'>;
    // Per entry, in order; null for one that isn't a live entry of the world. `tokens`: also count each entry's tokens.
    readCardSettings(user: User, book: string, entries: string[], tokens: boolean): Promise<(CardSettings | null)[]>;
    // Per cell: its first `limit` entries and its count, of entries passing the filter and all of the cell's items.
    readCells(user: User, query: CellsQuery): Promise<CellPage[]>;
    // Name styles of the things `view` draws. The things are recorded per session; a name style edit answers with
    // styles for them. `adding`: these things add to those the view's earlier parts drew.
    nameStylesOf(
        context: ViewContext,
        view: string,
        things: string[],
        options?: { adding?: boolean },
    ): Promise<NameStyles>;
    readWorlds(user: User): Promise<World[]>;
    readWorld(user: User, book: string): Promise<Omit<OpenWorldView, 'inCurrentChat'> | null>;
    // Null when the world doesn't exist.
    worldName(user: User, book: string): Promise<string | null>;
    // Whether a reply in the tab's chat reads the world; false without a chat.
    chatReadsWorld(context: ViewContext, book: string): Promise<boolean>;
    // The character's main lorebook, or null.
    characterBook(user: User, character: string): Promise<string | null>;
    worldNamed(user: User, name: string): Promise<string | null>;
    entryOfUid(user: User, book: string, uid: number): Promise<string | null>;
    setWorldDescription(who: Who, book: string, description: string): Promise<'ok' | 'missing'>;
    // `entry` null: the world's own picture, 'ok' when done; `file` null removes it.
    setPicture(
        who: Who,
        book: string,
        entry: string | null,
        file: Upload | null,
        scope: EditScope,
    ): Promise<'ok' | EntryEditResult>;
    // Full body and metadata, with at most `relations` relations.
    readCard(
        user: User,
        book: string,
        entry: string,
        limits: { relations: number },
    ): Promise<Omit<HoverCard, 'book' | 'entry' | 'triggeredBy'> | null>;
    // Per entry, the keys that activated it for `reply` (a stored reply in any history: the card is shown over a tab that
    // need not be the one in use); null if it wasn't activated, or `reply` isn't a stored reply.
    triggeredBy(context: ViewContext, reply: string, entries: EntryAt[]): Promise<(string[] | null)[]>;
    entryIn(user: User, book: string, entry: string): Promise<boolean>;
    openWorld(who: Who, book: string | null): Promise<string | null>;
    createWorld(who: Who, name: string): Promise<NewWorld>;
    renameWorld(who: Who, book: string, name: string): Promise<'ok' | 'missing' | { rejected: string }>;
    duplicateWorld(who: Who, book: string): Promise<NewWorld | 'missing'>;
    // Puts the world in the bin.
    deleteWorld(who: Who, book: string): Promise<'ok' | 'missing'>;
    // Out of the bin, under another name if its own was given away.
    restoreWorld(who: Who, book: string): Promise<'ok' | 'missing'>;
    importWorld(who: Who, file: Upload): Promise<NewWorld>;
    exportWorld(user: User, book: string): Promise<ExportedWorld | null>;
    // Atomic: all of `changes` in one write, or none.
    setGlobal(who: Who, changes: { book: string; isGlobal: boolean }[]): Promise<'ok' | 'missing'>;
    markTitleKeysAsNames(who: Who, book: string): Promise<NameSuggestionChange>;
    declineNameSuggestion(who: Who, book: string): Promise<NameSuggestionChange>;
    undoMarkTitleKeysAsNames(who: Who, book: string): Promise<NameSuggestionChange>;
    readOverview(user: User, query: OverviewQuery): Promise<OverviewRange | null>;
    stepOverview(user: User, query: Grouping & { layout: OverviewLayout } & OverviewStep): Promise<StepLanding | null>;
    readBacklinks(user: User, query: BacklinksQuery): Promise<RankedSection[] | null>;
    stepBacklinks(
        user: User,
        query: { book: string; entry: string; kind: string; layout: OverviewLayout } & OverviewStep,
    ): Promise<StepLanding | null>;
    readRelationKinds(user: User, book: string): Promise<RelationKind[] | null>;
    labelEntries(user: User, book: string, entries: string[]): Promise<(Named | null)[]>;
    readResults(user: User, query: ResultsQuery): Promise<SearchResults>;
    findEntries(user: User, query: { book: string; query: string; limit: number }): Promise<Found>;
    // The user's characters and tags whose names match `query`, for an entry's character filter.
    findCharacters(
        user: User,
        query: { query: string; limit: number },
    ): Promise<Omit<Extract<CharactersFoundView, { characters: unknown }>, 'query'>>;
    readLoopsLeftByJobs(user: User, book: string): Promise<UnreachableLoop[]>;
    // `walkSteps`: max keys a chips-only count's walk reads.
    readSelection(user: User, selection: SessionSelection, walkSteps: number): Promise<SelectionCount | null>;
    // An action that takes entries out of the world returns `deleted`: its id (`set`) and the entry's label if it was one.
    startBulk(
        who: Who,
        selection: SessionSelection,
        action: BulkAction,
        loopCheckLimit: number,
    ): Promise<
        | { unreachableLoops: UnreachableLoop[]; deleted?: { set: string; one: Named | null } }
        | 'missing'
        | { rejected: string }
    >;
    // Restores what delete `set` removed from the world, stopping the delete if still running; the remainder runs as a
    // job.
    restoreDeleted(
        who: Who,
        book: string,
        set: string,
    ): Promise<{ restored: number; unreachableLoops: UnreachableLoop[] } | 'missing' | { rejected: string }>;
    readBulkJobs(user: User, book: string): Promise<BulkJob[] | null>;
    createRelationKind(who: Who, book: string, name: string): Promise<string | null>;
    renameRelationKind(who: Who, book: string, kind: string, name: string): Promise<'ok' | 'missing' | 'no kind'>;
    deleteRelationKind(
        who: Who,
        book: string,
        kind: string,
    ): Promise<'ok' | 'missing' | 'no kind' | 'in use' | 'being merged'>;
    mergeRelationKind(
        who: Who,
        book: string,
        kind: string,
        into: string,
    ): Promise<'ok' | 'missing' | 'no kind' | 'same kind' | 'being merged'>;
    // `changes` all target one entry, apply in order and are written together: all, or none if one is refused.
    changeRelations(
        who: Who,
        book: string,
        changes: RelationChange[],
        loopCheckLimit: number,
    ): Promise<RelationChangeOutcome>;
    // `context`: the tab the entry is read for; links are matched with its settings combined with the entry's world's.
    readEntry(context: ViewContext, book: string, entry: string, entryRequest: EntryRequest): Promise<EntryContent>;
    readKeyEntries(
        user: User,
        query: { book: string; entry: string; key: string; limit: number },
    ): Promise<{ entries: Named[]; more: boolean } | null>;
    // Null when the world doesn't exist.
    readKeySuggestions(
        user: User,
        query: { book: string; typed: string; limit: number },
    ): Promise<{ text: string; keys: number }[] | null>;
    // `version`: the entry version the edit was made against; null: apply to the entry as it is.
    editEntry(
        who: Who,
        book: string,
        entry: string,
        edit: EntryEdit,
        version: EntryVersion | null,
        scope: EditScope,
    ): Promise<EntryEditResult>;
    undoEdit(who: Who, book: string, entry: string, undo: EntryUndo): Promise<EntryEditResult>;
    createEntry(
        who: Who,
        book: string,
        creation: EntryCreation,
        loopCheckLimit: number,
    ): Promise<{ entry: string; unreachableLoops: UnreachableLoop[] } | 'missing' | { rejected: string }>;
    // `delete`: in every world it is in. `takeOut`: only from this one, which deletes an entry that is in no other.
    removeEntry(
        who: Who,
        book: string,
        entry: string,
        how: 'takeOut' | 'delete',
    ): Promise<{ label: Named; set: string; unreachableLoops: UnreachableLoop[] } | EntryWriteRejection>;
    restoreEntry(
        who: Who,
        book: string,
        entry: string,
    ): Promise<{ unreachableLoops: UnreachableLoop[] } | EntryWriteRejection>;
    // Puts the same entry in `toBook` too, at the end of its order; `takeOut`: and takes it out of `book`. `entry`: the
    // entry in `toBook`. `set`: the id it was taken out under; null if it stayed.
    putEntryInWorld(
        who: Who,
        book: string,
        entry: string,
        toBook: string,
        takeOut: boolean,
    ): Promise<{ entry: string; set: string | null; unreachableLoops: UnreachableLoop[] } | EntryWriteRejection>;
    // `book` and `entry` are where it was put. `unreachableLoops`: in the world a moved entry went back to, else in `book`.
    undoPutIn(
        who: Who,
        book: string,
        entry: string,
        from: MovedFrom,
    ): Promise<{ unreachableLoops: UnreachableLoop[] } | EntryWriteRejection>;
    duplicateEntry(
        who: Who,
        book: string,
        entry: string,
        loopCheckLimit: number,
    ): Promise<{ entry: string; unreachableLoops: UnreachableLoop[] } | EntryWriteRejection>;
    placeInWorldOrder(who: Who, book: string, entry: string, after: string | null): Promise<'ok' | EntryWriteRejection>;
    // The first entry in `sort` gets `start`, each next one `step` less (floored at 0), or `step` more when `ascending`.
    applySortAsOrder(
        who: Who,
        book: string,
        sort: ViewSort,
        numbering: { start: number; step: number; ascending: boolean },
        scope: EditScope,
    ): Promise<{ changed: number } | 'missing' | { rejected: string }>;
};

const NO_OVERVIEW: OverviewView = { book: null, groupBy: null, topLevelCount: 0, pageSize: 0, pageCount: 0, pages: {} };

// `loops`: loops the change left in the world it changed.
type LastChange = Omit<LastChangeView, keyof ReportedLoops> & {
    loops: { book: string; found: UnreachableLoop[] } | null;
};

const NOTHING_CHANGED: LastChange = {
    createdKind: null,
    changedRelation: null,
    createdEntry: null,
    movedEntry: null,
    markedTitleKeys: null,
    loops: null,
};

const NO_ENTRY: EntryView = { book: null };

const NO_BACKLINKS: BacklinksView = { book: null };

const NO_KEY_ENTRIES: KeyEntriesView = { book: null };
const NO_KEY_SUGGESTIONS: KeySuggestionsView = { book: null };

const NO_RESULTS: ResultsView = { book: null };

const NOTHING_FOUND: FoundView = { book: null };

const NO_WORLD: WorldView = { id: null };

const NO_CARD: CardView = { cardRequest: null, cards: [] };

const NOTHING_SELECTED: SelectionView = { book: null };

const NO_BULK_JOBS: BulkJobsView = { book: null };

const VIEWS_OF_A_WORLD = [
    OVERVIEW_VIEW,
    VIEWS_VIEW,
    AXES_VIEW,
    RESULTS_VIEW,
    RELATION_KINDS_VIEW,
    LAST_CHANGE_VIEW,
    LOOPS_LEFT_BY_JOBS_VIEW,
    WORLD_VIEW,
    SELECTION_VIEW,
    BULK_JOBS_VIEW,
];

const ALREADY_THERE = 'The entry is already in that world.';
const NO_WORLD_OPEN = 'No world open.';
const WORLD_MISSING = 'World not found.';
const NO_SUCH_KIND = 'Relation type not found.';
const BEING_MERGED = 'That relation type is being merged.';
const NO_SUCH_ENTRY = 'Entry not found.';
const CHANGED_ELSEWHERE = 'Changed in another tab.';
const NOTHING_TO_UNDO = 'Nothing to undo.';
// Set id of entries deleted before delete sets existed; not undoable as one set.
const EARLIER_SET = '0';
const NO_ENTRY_OPEN = 'No entry open.';
const NO_CHARACTER_BOOK = 'This character has no world.';
const NO_FILTER = 'Nothing to search for.';
const RESULTS_STALE = 'Results are out of date.';
const MENTIONS_STALE = 'Mentions are out of date.';
const WORLD_NOT_OPEN = 'That world isn’t open.';
const NOTHING_SELECTED_ERROR = 'Nothing selected.';
const TOO_MANY_PICKED = `Select up to ${PICKED_AT_MOST} entries one at a time, or use Select all.`;

// Ungrouped, top-level entries have no regions, so a page holds a full read of plain cards.
const renderedLayout = ({ groupBy, layout }: Grouping & { layout: OverviewLayout }): OverviewLayout =>
    groupBy === null ? { ...layout, regionsByNestingLevel: [] } : layout;

export const pageSizeOf = (overview: Grouping & { layout: OverviewLayout }): number =>
    topLevelPerRequest(renderedLayout(overview));

export function rangeAround(rank: number, firstRank: number, endRank: number): { firstRank: number; endRank: number } {
    if (rank >= firstRank && rank < endRank) return { firstRank, endRank };
    const start = Math.max(0, rank - Math.floor((endRank - firstRank) / 2));
    return { firstRank: start, endRank: start + (endRank - firstRank) };
}

// `ranges`: the requested section ranges, most recent first.
export type VisibleBacklinks = BacklinksViewport & { ranges: BacklinksRange[] };

// `mentions`: the requested run of mention pages. The page sees cursors as `<generation>.<cursor>`, the generation
// counting entries opened, so a cursor from another entry is never read for this one.
export type OpenEntry = {
    entry: string;
    label: Named | null;
    mentions: PagesRun & { generation: number };
    backlinks: VisibleBacklinks;
    keyEntriesOf: string | null;
};

export type LabeledChip = Chip & { label: Named };

// `run.from` is a store cursor. The page sees cursors as `<generation>.<cursor>`, so a cursor from an earlier filter is
// never read under this one.
export type CurrentFilter = {
    book: string;
    query: string;
    chips: LabeledChip[];
    pageSize: number;
    generation: number;
    run: PagesRun;
};

export type CurrentWorldState = { overview: CurrentOverview; entry: OpenEntry | null };

// `id` null when the world has no views; `draft`: the tab's unsaved change.
type CurrentViewState = { book: string; id: string | null; draft: SavedView | null };

// Pages of CELL_CARDS_PER_PAGE each cell of the shown board or grid draws, by `cellKey`; absent: one.
type CellPages = { book: string; view: string | null; pages: Record<string, number> };

// Per-tab state kept with its session. `filtersSet`/`entriesOpened` count filters set and entries opened; each is the
// generation of the current one.
type TabState = {
    view: CurrentViewState | null;
    cellPages: CellPages | null;
    world: CurrentWorldState | null;
    kindsOfBook: string | null;
    lastChange: LastChange;
    filter: CurrentFilter | null;
    selection: SessionSelection | null;
    filtersSet: number;
    entriesOpened: number;
};

// Per-tab state of reads in progress: the last overview sent, the hovered entry card, and picker queries.
type Transient = {
    // Key and page count of the last overview sent: a later read of the same overview patches those pages and nulls
    // the ones it no longer has.
    overviewSent: { key: string; count: number } | null;
    card: CardRequest | null;
    finding: { book: string; query: string } | null;
    findingCharacters: string | null;
    suggestingKeys: { book: string; typed: string } | null;
};

type SessionState = TabState & Transient;

const NO_TAB_STATE: TabState = {
    view: null,
    cellPages: null,
    world: null,
    kindsOfBook: null,
    lastChange: NOTHING_CHANGED,
    filter: null,
    selection: null,
    filtersSet: 0,
    entriesOpened: 0,
};

const NO_TRANSIENT: Transient = {
    overviewSent: null,
    card: null,
    finding: null,
    findingCharacters: null,
    suggestingKeys: null,
};

const TAB_STATE_KEYS = Object.keys(NO_TAB_STATE) as (keyof TabState)[];

const count = v.pipe(v.number(), v.integer(), v.minValue(0));
const named = v.object({ thing: v.string(), text: v.string(), labelKind: v.picklist(['name', 'title', 'excerpt']) });
const pagesRun = v.object({ from: v.nullable(v.string()), pages: count });
const savedView = v.object({
    id: v.string(),
    name: v.string(),
    groupBy: v.nullable(v.string()),
    sort: viewSort,
    drawing,
    fields: v.array(rowField),
    query: v.string(),
    chips: v.array(chip),
    columns: v.array(axisItem),
    rows: v.array(axisItem),
});
const entryAt = { book: v.string(), entry: v.string() };
const tabState: v.GenericSchema<unknown, TabState> = v.object({
    view: v.nullable(v.object({ book: v.string(), id: v.nullable(v.string()), draft: v.nullable(savedView) })),
    cellPages: v.nullable(
        v.object({ book: v.string(), view: v.nullable(v.string()), pages: v.record(v.string(), count) }),
    ),
    world: v.nullable(
        v.object({
            overview: v.object({
                book: v.string(),
                groupBy: v.nullable(v.string()),
                sort: viewSort,
                endRank: count,
                layout,
            }),
            entry: v.nullable(
                v.object({
                    entry: v.string(),
                    label: v.nullable(named),
                    mentions: v.object({ ...pagesRun.entries, generation: count }),
                    backlinks: v.object({
                        endRank: count,
                        layout,
                        ranges: v.array(
                            v.object({
                                kind: v.string(),
                                firstRank: count,
                                endRank: count,
                                stepLandedOn: v.nullable(v.string()),
                            }),
                        ),
                    }),
                    keyEntriesOf: v.nullable(v.string()),
                }),
            ),
        }),
    ),
    kindsOfBook: v.nullable(v.string()),
    lastChange: v.object({
        createdKind: v.nullable(v.object({ book: v.string(), kind: v.string() })),
        changedRelation: v.nullable(v.object({ ...entryAt, kind: v.string(), target: v.string() })),
        createdEntry: v.nullable(v.object(entryAt)),
        movedEntry: v.nullable(v.object({ ...entryAt, toBook: v.string(), newEntry: v.string() })),
        markedTitleKeys: v.nullable(v.object({ book: v.string() })),
        loops: v.nullable(
            v.object({
                book: v.string(),
                found: v.array(v.object({ entry: v.string(), kind: v.string(), entries: v.array(v.string()) })),
            }),
        ),
    }),
    filter: v.nullable(
        v.object({
            book: v.string(),
            query: v.string(),
            chips: v.array(v.object({ ...chip.entries, label: named })),
            pageSize: count,
            generation: count,
            run: pagesRun,
        }),
    ),
    selection: v.nullable(
        v.object({
            book: v.string(),
            base: v.picklist(['none', 'matching']),
            filter: v.nullable(v.object({ query: v.string(), chips: v.array(chip) })),
            except: v.array(v.string()),
        }),
    ),
    filtersSet: count,
    entriesOpened: count,
});

type CurrentEntry = { book: string; openEntry: OpenEntry };

const FIRST_PAGE: PagesRun = { from: null, pages: 1 };

const tagged = (generation: number) => (cursor: string | null) => (cursor === null ? null : `${generation}.${cursor}`);

// The store cursor inside a `<generation>.<cursor>` page cursor, or undefined when it is from another generation.
const untagged = (generation: number, cursor: string | null): string | null | undefined => {
    if (cursor === null) return null;
    const ours = `${generation}.`;
    return cursor.startsWith(ours) ? cursor.slice(ours.length) : undefined;
};

const opened = (entry: string, { endRank, layout }: BacklinksViewport, generation: number): OpenEntry => ({
    entry,
    label: null,
    mentions: { ...FIRST_PAGE, generation },
    backlinks: { endRank, layout, ranges: [] },
    keyEntriesOf: null,
});

const withRange = (backlinks: VisibleBacklinks, range: BacklinksRange): VisibleBacklinks => ({
    ...backlinks,
    ranges: [range, ...backlinks.ranges.filter((otherRange) => otherRange.kind !== range.kind)],
});

const rangeOf = (backlinks: VisibleBacklinks, kind: string): BacklinksRange =>
    backlinks.ranges.find((otherRange) => otherRange.kind === kind) ?? {
        kind,
        firstRank: 0,
        endRank: backlinks.endRank,
        stepLandedOn: null,
    };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

// Things a view draws by name: every label, entries its text links, and worlds it lists or shows.
export function renderedThings(view: string, value: unknown): string[] {
    const found = new Set<string>();
    const walk = (part: unknown): void => {
        if (Array.isArray(part)) {
            for (const item of part) walk(item);
            return;
        }
        if (!isObject(part)) return;
        if (typeof part['thing'] === 'string' && typeof part['labelKind'] === 'string') found.add(part['thing']);
        for (const item of Object.values(part)) walk(item);
    };
    walk(value);
    if (!isObject(value)) return [...found];
    if (view === ENTRY_VIEW && Array.isArray(value['links']))
        for (const link of value['links'])
            if (isObject(link) && typeof link['entry'] === 'string') found.add(link['entry']);
    if (view === WORLDS_VIEW && Array.isArray(value['worlds']))
        for (const world of value['worlds'])
            if (isObject(world) && typeof world['id'] === 'string') found.add(world['id']);
    if (view === WORLD_VIEW && typeof value['id'] === 'string') found.add(value['id']);
    return [...found];
}

// View tabs: the world's views (as the reader changed them), then the reader's own.
export const tabsOf = (stored: StoredViews): SavedView[] => [
    ...stored.world.map((view) => stored.userViews.changed[view.id] ?? view),
    ...stored.userViews.own,
];

const sameView = (one: SavedView, other: SavedView): boolean => JSON.stringify(one) === JSON.stringify(other);

const NO_VIEWS: ViewsView = { book: null };
const NO_AXES: AxesView = { book: null };
const NOT_A_CELL = 'Cell not found.';
const NO_DROP_HERE = 'Cards can only be dropped on a cell for a single entry.';

const cellKey = (column: number | null, row: number | null) => `${column ?? '-'}:${row ?? '-'}`;

// Cells of a view with axes: one per column × row, or per item of its single axis.
export const cellsOf = (columns: number, rows: number): { column: number | null; row: number | null }[] => {
    if (columns === 0 && rows === 0) return [];
    const across: (number | null)[] = columns === 0 ? [null] : [...Array(columns).keys()];
    const down: (number | null)[] = rows === 0 ? [null] : [...Array(rows).keys()];
    return down.flatMap((row) => across.map((column) => ({ column, row })));
};

const directTarget = (item: AxisItem): string | null =>
    typeof item.is === 'object' && item.is.depth === 'directly' ? item.is.target : null;
const NO_VIEW_OPEN = 'No view open.';
const NO_SUCH_VIEW = 'View not found.';
const NOT_THE_WORLDS_VIEW = 'This view is your own; the world has no version to reset to.';
const NEW_VIEW_NAME = 'New view';
const RESULTS_PAGE_SIZE = 40;

type Occurring = { occurrence: string; entry?: string; cardSettings?: CardSettings; region?: readonly Occurring[] };

export function worldbuildingFeature(ports: Ports) {
    const tabStates = sessionState('worldbuilding', tabState);
    const transients = new Map<string, Transient>();

    const stateOf = (session: string): SessionState => ({
        ...(tabStates.get(session) ?? NO_TAB_STATE),
        ...(transients.get(session) ?? NO_TRANSIENT),
    });

    const remember = (session: string, change: Partial<SessionState>) => {
        const { overviewSent, card, finding, findingCharacters, suggestingKeys, ...rest } = {
            ...stateOf(session),
            ...change,
        };
        transients.set(session, { overviewSent, card, finding, findingCharacters, suggestingKeys });
        if (TAB_STATE_KEYS.some((key) => key in change)) tabStates.set(session, rest);
    };

    const openedNow = (session: string, entry: string, backlinks: BacklinksViewport) => {
        const entriesOpened = stateOf(session).entriesOpened + 1;
        remember(session, { entriesOpened });
        return opened(entry, backlinks, entriesOpened);
    };

    const overviewOf = (session: string): CurrentOverview | null => stateOf(session).world?.overview ?? null;

    const entryOf = (session: string): CurrentEntry | null => {
        const world = stateOf(session).world;
        return world?.entry ? { book: world.overview.book, openEntry: world.entry } : null;
    };

    const rememberEntry = (session: string, entry: OpenEntry | null, change: Partial<SessionState> = {}) => {
        const world = stateOf(session).world;
        remember(session, { ...change, ...(world ? { world: { ...world, entry } } : {}) });
    };

    const rememberOverview = (session: string, overview: CurrentOverview) => {
        const world = stateOf(session).world;
        remember(session, {
            world: { overview, entry: world?.overview.book === overview.book ? world.entry : null },
        });
    };

    const reportedLoops = async (user: User, book: string | null, loops: UnreachableLoop[]): Promise<ReportedLoops> => {
        if (book === null || loops.length === 0) return { unreachableLoops: [], moreUnreachableLoops: 0 };
        const firstLoops = loops.slice(0, LOOPS_LIMIT);
        const targetOf = (loop: UnreachableLoop) => loop.entries[1] ?? null;
        const named = (loop: UnreachableLoop) => loop.entries.slice(0, ENTRIES_NAMED_PER_LOOP);
        const loopEntries = [
            ...new Set(firstLoops.flatMap((loop) => [loop.entry, targetOf(loop), ...named(loop)])),
        ].filter((entry) => entry !== null);
        const [labels, kinds] = await Promise.all([
            ports.labelEntries(user, book, loopEntries),
            ports.readRelationKinds(user, book),
        ]);
        const labelOf = new Map(loopEntries.map((entry, at) => [entry, labels[at] ?? null]));
        const unreachableLoops = firstLoops.flatMap((loop): ReportedLoop[] => {
            const entry = labelOf.get(loop.entry);
            if (!entry) return [];
            const target = targetOf(loop);
            return [
                {
                    entry,
                    kind: loop.kind,
                    kindName: kinds?.find((kind) => kind.id === loop.kind)?.name ?? null,
                    target: target === null ? null : (labelOf.get(target) ?? null),
                    entries: named(loop).flatMap((each) => labelOf.get(each) ?? []),
                    moreEntries: Math.max(0, loop.entries.length - ENTRIES_NAMED_PER_LOOP),
                },
            ];
        });
        return { unreachableLoops, moreUnreachableLoops: loops.length - firstLoops.length };
    };

    const withOverview =
        <P>(run: (context: ActionContext, overview: CurrentOverview, payload: P) => Promise<ActionResult>) =>
        async (context: ActionContext, payload: P): Promise<ActionResult> => {
            const overview = overviewOf(context.session);
            return overview ? run(context, overview, payload) : { rejected: NO_WORLD_OPEN };
        };

    const who = (context: ActionContext): Who => ({ user: context.user, session: context.session });

    // The tab's view of its world: as saved for the reader, and as the tab changed it.
    const currentView = async (user: User, session: string) => {
        const state = stateOf(session).view;
        if (!state || state.id === null) return null;
        const stored = await ports.readViews(user, state.book);
        if (!stored) return null;
        const saved = tabsOf(stored).find((tab) => tab.id === state.id);
        if (!saved) return null;
        return { state, stored, saved, view: state.draft ?? saved };
    };

    const rowsShowTokens = async (user: User, session: string): Promise<boolean> => {
        const savedView = (await currentView(user, session))?.view;
        return savedView?.drawing === 'rows' && savedView.fields.includes('tokens');
    };

    // Fills `cardSettings` on the entry cards in `cells` (and their regions) and marks each cell's occurrence entity
    // under `read`: a cell's content besides its entry (region, text length, open-above) depends on the read (world,
    // grouping, layout, filter), and its settings on whether the shown view's rows show tokens.
    const asCards = async (
        context: ViewContext,
        book: string,
        read: unknown,
        cells: readonly Occurring[],
    ): Promise<void> => {
        const all: Occurring[] = [];
        const walk = (list: readonly Occurring[]) => {
            for (const cell of list) {
                all.push(cell);
                if (cell.region) walk(cell.region);
            }
        };
        walk(cells);
        const showTokens = await rowsShowTokens(context.user, context.session);
        const scope = contextKey([read, showTokens]);
        for (const cell of all) entity(`worldbuilding.cell:${scope}:${cell.occurrence}`, cell);
        const cards = all.filter((cell): cell is Occurring & { entry: string } => typeof cell.entry === 'string');
        if (cards.length === 0) return;
        const cardSettings = await ports.readCardSettings(
            context.user,
            book,
            cards.map((cell) => cell.entry),
            showTokens,
        );
        cards.forEach((cell, at) => {
            const fact = cardSettings[at];
            if (fact) cell.cardSettings = fact;
        });
    };

    // Shows `view` (null: the world's default, without views) as the tab's, with its grouping and filter.
    const showViewOf = async (
        context: ActionContext,
        book: string,
        id: string | null,
        draft: SavedView | null,
        view: SavedView | null,
        overview: { layout: OverviewLayout; ahead: number },
    ): Promise<ActionResult> => {
        remember(context.session, { view: { book, id, draft }, cellPages: null });
        const worldChanges = await showWorld(context, book, {
            ...overview,
            groupBy: view ? view.groupBy : (overviewOf(context.session)?.groupBy ?? null),
            around: null,
        });
        remember(context.session, { view: { book, id, draft } });
        const filterChanged = await setFilterOf(context, book, view?.query ?? '', view?.chips ?? [], null);
        if ('rejected' in filterChanged) return filterChanged;
        return {
            changed: [...worldChanges.changed, ...filterChanged.changed, VIEWS_VIEW, AXES_VIEW],
            opensViews: [...worldChanges.opensViews, ...(filterChanged.opensViews ?? [])],
            own: [...new Set([...worldChanges.own, VIEWS_VIEW, AXES_VIEW])],
        };
    };

    // Sets the tab's filter; `pageSize` null keeps the one it has.
    const setFilterOf = async (
        context: ActionContext,
        book: string,
        query: string,
        chips: Chip[],
        pageSize: number | null,
    ): Promise<{ changed: string[]; opensViews?: string[] } | { rejected: string }> => {
        const { selection, filter } = stateOf(context.session);
        const dropsSelection = selection?.base === 'matching';
        const selectionChange = dropsSelection ? { selection: null } : {};
        const selectionChanged = dropsSelection ? [SELECTION_VIEW] : [];
        if (query.trim() === '' && chips.length === 0) {
            remember(context.session, { filter: null, ...selectionChange });
            return { changed: [RESULTS_VIEW, AXES_VIEW, ...selectionChanged] };
        }
        const labels = await ports.labelEntries(
            context.user,
            book,
            chips.map((chip) => chip.target),
        );
        const labeledChips: LabeledChip[] = [];
        for (const [at, chip] of chips.entries()) {
            const label = labels[at];
            if (!label) return { rejected: NO_SUCH_ENTRY };
            labeledChips.push({ ...chip, label });
        }
        const closes = entryOf(context.session) !== null;
        const size = pageSize ?? filter?.pageSize ?? RESULTS_PAGE_SIZE;
        const filtersSet = stateOf(context.session).filtersSet + 1;
        rememberEntry(context.session, null, {
            filter: { book, query, chips: labeledChips, pageSize: size, generation: filtersSet, run: FIRST_PAGE },
            filtersSet,
            ...selectionChange,
        });
        return {
            changed: [...(closes ? [ENTRY_VIEW, BACKLINKS_VIEW] : []), AXES_VIEW, ...selectionChanged],
            opensViews: [RESULTS_VIEW],
        };
    };

    const relationChanged = async (
        context: ActionContext,
        { book, loopCheckLimit, ...change }: RelationChange & { book: string; loopCheckLimit: number },
    ): Promise<ActionResult> => {
        const relationChange = await ports.changeRelations(who(context), book, [change], loopCheckLimit);
        if (relationChange === 'missing') return { rejected: WORLD_MISSING };
        if ('rejected' in relationChange) return { rejected: relationChange.rejected };
        const target = change.change === 'move' ? change.newTarget : change.target;
        remember(context.session, {
            lastChange: {
                ...NOTHING_CHANGED,
                changedRelation: { book, entry: change.entry, kind: change.kind, target },
                loops: { book, found: relationChange.unreachableLoops },
            },
        });
        return { changed: [LAST_CHANGE_VIEW], own: [OVERVIEW_VIEW, LAST_CHANGE_VIEW] };
    };

    const rejectedWrite = (rejection: EntryWriteRejection): ActionResult => {
        if (rejection === 'missing') return { rejected: WORLD_MISSING };
        if (rejection === 'no entry') {
            return { rejected: NO_SUCH_ENTRY };
        }
        return { rejected: rejection.rejected };
    };

    const editAnswer = (done: EntryEditResult): ActionResult => {
        if (typeof done === 'string' || 'rejected' in done) return rejectedWrite(done);
        if ('conflict' in done) return { rejected: CHANGED_ELSEWHERE, outcome: done };
        const edited: Edited | null = done.undo === null ? null : { undo: done.undo };
        return { changed: [], own: [ENTRY_VIEW], ...(edited === null ? {} : { outcome: edited }) };
    };

    const entryEdited = async (
        context: ActionContext,
        {
            book,
            entry,
            version,
            scope,
        }: { book: string; entry: string; version: EntryVersion | null; scope: EditScope },
        edit: EntryEdit,
    ): Promise<ActionResult> => editAnswer(await ports.editEntry(who(context), book, entry, edit, version, scope));

    const entryRemoved = async (
        context: ActionContext,
        { book, entry }: EntryAt,
        how: 'takeOut' | 'delete',
    ): Promise<ActionResult> => {
        const done = await ports.removeEntry(who(context), book, entry, how);
        if (typeof done === 'string' || 'rejected' in done) return rejectedWrite(done);
        const open = entryOf(context.session);
        const lastChange = { ...NOTHING_CHANGED, loops: { book, found: done.unreachableLoops } };
        const closes = open?.book === book && open.openEntry.entry === entry;
        if (closes) rememberEntry(context.session, null, { lastChange });
        else remember(context.session, { lastChange });
        const deletion: Deleted = { deleted: { book, set: done.set, one: done.label } };
        return {
            changed: [LAST_CHANGE_VIEW, ...(closes ? [ENTRY_VIEW, BACKLINKS_VIEW] : [])],
            own: [OVERVIEW_VIEW, LAST_CHANGE_VIEW, ...(closes ? [ENTRY_VIEW, BACKLINKS_VIEW] : [])],
            outcome: deletion,
        };
    };

    const putInAnswer = (from: string, book: string, { entry, set }: { entry: string; set: string | null }): PutIn => ({
        putIn: { book, entry, from: set === null ? null : { book: from, set } },
    });

    const readEntryView = async (context: ViewContext): Promise<EntryView> => {
        const open = entryOf(context.session);
        if (!open) return NO_ENTRY;
        const { book, openEntry } = open;
        const { generation, ...mentions } = openEntry.mentions;
        const entryContent = await ports.readEntry(context, book, openEntry.entry, {
            mentions,
            mentionChecks: MENTION_CHECKS_PER_REQUEST,
            textLinkReads: TEXT_LINK_READS_PER_REQUEST,
        });
        if (entryContent === null) return NO_ENTRY;
        if (entryContent.deleted === true)
            return { book, entry: openEntry.entry, deleted: true, label: openEntry.label };
        if ('damaged' in entryContent) return { book, entry: openEntry.entry, ...entryContent };
        const taggedCursor = tagged(generation);
        const mentionedIn = {
            pages: entryContent.mentionedIn.pages.map((page) => ({
                ...page,
                cursor: taggedCursor(page.cursor),
                next: taggedCursor(page.next),
            })),
        };
        const world = stateOf(context.session).world;
        if (world?.overview.book === book && world.entry?.entry === openEntry.entry) {
            remember(context.session, { world: { ...world, entry: { ...world.entry, label: entryContent.label } } });
        }
        return { book, entry: openEntry.entry, ...entryContent, mentionedIn };
    };

    const readBacklinksView = async (context: ViewContext): Promise<BacklinksView> => {
        const open = entryOf(context.session);
        if (!open) return NO_BACKLINKS;
        const { book } = open;
        const { entry, backlinks } = open.openEntry;
        const sections = (
            (await ports.readBacklinks(context.user, {
                book,
                entry,
                layout: backlinks.layout,
                endRank: backlinks.endRank,
                loadedRanges: backlinks.ranges,
                maxCards: MAX_CARDS_PER_REQUEST,
            })) ?? []
        ).map((section) => ({ ...section, entries: section.entries.map(unranked) }));
        for (const section of sections)
            await asCards(context, book, ['backlinks', book, entry, backlinks.layout, section.kind], section.entries);
        return { book, entry, sections };
    };

    const readResultsView = async (context: ViewContext): Promise<ResultsView> => {
        const filter = stateOf(context.session).filter;
        const overview = overviewOf(context.session);
        if (!filter || overview?.book !== filter.book) return NO_RESULTS;
        const searchResults = await ports.readResults(context.user, {
            book: filter.book,
            groupBy: overview.groupBy,
            layout: overview.layout,
            query: filter.query,
            chips: filter.chips.map(({ kind, target, depth }) => ({ kind, target, depth })),
            pageSize: filter.pageSize,
            ...filter.run,
            walkSteps: WALK_STEPS_PER_REQUEST,
        });
        const chips = filter.chips.map((chip, at) => {
            const target = searchResults.chips[at]?.target ?? null;
            return {
                ...chip,
                kindName: searchResults.chips[at]?.kindName ?? null,
                label: target ?? chip.label,
                targetDeleted: !target,
            };
        });
        const taggedCursor = tagged(filter.generation);
        const read = ['results', filter.book, overview.groupBy, overview.layout, filter.query, filter.chips];
        for (const page of searchResults.pages) await asCards(context, filter.book, read, page.entries);
        const pages = searchResults.pages.map((page) => ({
            cursor: taggedCursor(page.cursor),
            entries: page.entries,
            next: taggedCursor(page.next),
        }));
        if (stateOf(context.session).filter === filter) {
            const labeledChips = chips.map(({ kind, target, depth, label }) => ({ kind, target, depth, label }));
            remember(context.session, { filter: { ...filter, chips: labeledChips } });
        }
        return {
            book: filter.book,
            generation: filter.generation,
            filter: {
                query: filter.query,
                chips: chips.map(({ kind, kindName, label, targetDeleted, depth }) => ({
                    kind,
                    kindName,
                    target: label,
                    targetDeleted,
                    depth,
                })),
            },
            pages,
        };
    };

    const currentSelection = (session: string): SessionSelection | null => {
        const selection = stateOf(session).selection;
        return selection && selection.book === overviewOf(session)?.book ? selection : null;
    };

    // Board/grid headers and cells under the tab's filter: headers only count, cells draw their first pages. One
    // request's walk budget is shared among them.
    const readAxesView = async (context: ViewContext): Promise<AxesView> => {
        const tabView = await currentView(context.user, context.session);
        const overview = overviewOf(context.session);
        if (!tabView || !overview || overview.book !== tabView.state.book) return NO_AXES;
        const { columns, rows } = tabView.view;
        if (columns.length === 0 && rows.length === 0) return NO_AXES;
        const book = tabView.state.book;
        const filter = stateOf(context.session).filter;
        const filtered = filter?.book === book ? filter : null;
        const pages = stateOf(context.session).cellPages;
        const pagesOf = (column: number | null, row: number | null) =>
            pages && pages.book === book && pages.view === tabView.state.id
                ? (pages.pages[cellKey(column, row)] ?? 1)
                : 1;
        const cells = cellsOf(columns.length, rows.length);
        const cardsAtMost = Math.floor(MAX_CARDS_PER_REQUEST / ((1 + CELL_HEADS_ABOVE) * Math.max(1, cells.length)));
        const cellQueries = [
            ...[...columns, ...rows].map((item) => ({ items: [item], limit: 0 })),
            ...cells.map(({ column, row }) => ({
                items: [
                    ...(column === null ? [] : [columns[column] as AxisItem]),
                    ...(row === null ? [] : [rows[row] as AxisItem]),
                ],
                limit: Math.min(cardsAtMost, pagesOf(column, row) * CELL_CARDS_PER_PAGE),
            })),
        ];
        const [cellPages, kinds, labels] = await Promise.all([
            ports.readCells(context.user, {
                book,
                groupBy: overview.groupBy,
                layout: overview.layout,
                query: filtered?.query ?? '',
                chips: (filtered?.chips ?? []).map(({ kind, target, depth }) => ({ kind, target, depth })),
                cells: cellQueries,
                countUpTo: CELL_COUNT_LIMIT,
                walkSteps: Math.max(1, Math.floor(WALK_STEPS_PER_REQUEST / cellQueries.length)),
            }),
            ports.readRelationKinds(context.user, book),
            ports.labelEntries(
                context.user,
                book,
                [...columns, ...rows].flatMap((item) => (typeof item.is === 'object' ? [item.is.target] : [])),
            ),
        ]);
        let labelAt = 0;
        const header = (item: AxisItem, at: number): AxisHeader => {
            const target = typeof item.is === 'object' ? (labels[labelAt++] ?? null) : null;
            const counted = cellPages[at];
            return {
                item,
                kindName: kinds?.find((kind) => kind.id === item.kind)?.name ?? null,
                target,
                targetDeleted: typeof item.is === 'object' && target === null,
                count: counted?.count ?? 0,
                capped: counted?.capped ?? false,
                drops: directTarget(item) !== null && target !== null,
            };
        };
        const headers = [...columns, ...rows].map(header);
        const rendered: AxisCell[] = cells.map(({ column, row }, at) => {
            const cell = cellPages[headers.length + at];
            return {
                column,
                row,
                entries: cell?.entries ?? [],
                count: cell?.count ?? 0,
                capped: cell?.capped ?? false,
                more: cell?.more ?? false,
            };
        });
        const read = ['axes', book, overview.groupBy, overview.layout, filtered?.query ?? '', filtered?.chips ?? []];
        // Cells are keyed by axis items, not positions, so adding or moving a column keeps card keys.
        const itemOf = (items: AxisItem[], at: number | null) => (at === null ? null : (items[at] ?? null));
        for (const cell of rendered)
            await asCards(context, book, [read, itemOf(columns, cell.column), itemOf(rows, cell.row)], cell.entries);
        return {
            book,
            columns: headers.slice(0, columns.length),
            rows: headers.slice(columns.length),
            cells: rendered,
        };
    };

    // One part per page. Rereading what the tab holds (same world, grouping and page size) patches it, so drawn cards
    // stay while parts arrive; otherwise the first part replaces it.
    const readOverviewView = async function* (context: ViewContext): AsyncIterable<unknown> {
        const overview = overviewOf(context.session);
        if (!overview) {
            remember(context.session, { overviewSent: null });
            yield NO_OVERVIEW;
            return;
        }
        const { book, groupBy, endRank } = overview;
        const sort = groupBy === null ? overview.sort : WORLD_SORT;
        const pageSize = pageSizeOf(overview);
        const page = async (at: number) => {
            const ranked = await ports.readOverview(context.user, {
                book,
                groupBy,
                sort,
                firstRank: at * pageSize,
                endRank: Math.min(endRank, (at + 1) * pageSize),
                layout: renderedLayout(overview),
            });
            if (!ranked) return null;
            const overviewRange = { ...ranked, entries: ranked.entries.map(unranked) };
            await asCards(
                context,
                book,
                ['overview', book, groupBy, sort, renderedLayout(overview)],
                overviewRange.entries,
            );
            return overviewRange;
        };
        const first = await page(0);
        if (!first) {
            remember(context.session, { overviewSent: null });
            yield NO_OVERVIEW;
            return;
        }
        const pageCount = Math.max(1, Math.ceil(Math.min(endRank, first.topLevelCount) / pageSize));
        const key = `${book}/${groupBy}/${sort.by}/${sort.descending}/${pageSize}`;
        const sent = stateOf(context.session).overviewSent;
        const sentCount = sent?.key === key ? sent.count : null;
        remember(context.session, { overviewSent: { key, count: pageCount } });
        const pages: Record<string, OverviewPage | null> = {
            0: { firstRank: first.firstRank, entries: first.entries },
        };
        if (sentCount !== null) for (let gone = pageCount; gone < sentCount; gone++) pages[gone] = null;
        const head = { book, groupBy, topLevelCount: first.topLevelCount, pageSize, pageCount, pages };
        yield sentCount !== null ? patch(head) : head;
        for (let at = 1; at < pageCount; at++) {
            const overviewRange = await page(at);
            if (!overviewRange) return;
            yield patch({
                topLevelCount: overviewRange.topLevelCount,
                pages: { [at]: { firstRank: overviewRange.firstRank, entries: overviewRange.entries } },
            });
        }
    };

    const readSelectionView = async (context: ViewContext): Promise<SelectionView> => {
        const selection = currentSelection(context.session);
        if (!selection) return NOTHING_SELECTED;
        const selectionCount = await ports.readSelection(context.user, selection, SELECTION_WALK_STEPS);
        return selectionCount ? { book: selection.book, base: selection.base, ...selectionCount } : NOTHING_SELECTED;
    };

    const selected = (context: ActionContext, selection: SessionSelection | null): ActionResult => {
        remember(context.session, { selection });
        return { changed: [SELECTION_VIEW] };
    };

    const readFoundView = async (context: ViewContext): Promise<FoundView> => {
        const finding = stateOf(context.session).finding;
        if (!finding) return NOTHING_FOUND;
        const found = await ports.findEntries(context.user, { ...finding, limit: FOUND_PER_QUERY });
        return { ...finding, ...found };
    };

    const readCharactersFoundView = async (context: ViewContext): Promise<CharactersFoundView> => {
        const query = stateOf(context.session).findingCharacters;
        if (query === null) return { query: null };
        return { query, ...(await ports.findCharacters(context.user, { query, limit: CHARACTERS_FOUND_PER_QUERY })) };
    };

    const nameSuggestionChanged = async (
        context: ActionContext,
        change: Promise<NameSuggestionChange>,
        lastChange: LastChange | null,
    ): Promise<ActionResult> => {
        const done = await change;
        if (done === 'missing') return { rejected: WORLD_MISSING };
        if (done !== 'ok') return { rejected: done.rejected };
        if (lastChange === null) return { changed: [], own: [WORLD_VIEW] };
        remember(context.session, { lastChange });
        return {
            changed: [LAST_CHANGE_VIEW],
            own: [WORLD_VIEW, LAST_CHANGE_VIEW],
        };
    };

    const withOpenEntry =
        <P>(run: (context: ActionContext, open: CurrentEntry, payload: P) => Promise<ActionResult>) =>
        async (context: ActionContext, payload: P): Promise<ActionResult> => {
            const open = entryOf(context.session);
            return open ? run(context, open, payload) : { rejected: NO_ENTRY_OPEN };
        };

    const showWorld = async (
        context: ActionContext,
        book: string | null,
        { groupBy, layout, ahead, around }: ShowWorldOptions,
        keepsEntry = true,
    ): Promise<{ changed: string[]; opensViews: string[]; own: string[] }> => {
        const opened = await ports.openWorld(who(context), book);
        if (opened === null) {
            remember(context.session, {
                view: null,
                world: null,
                kindsOfBook: null,
                lastChange: NOTHING_CHANGED,
                filter: null,
                selection: null,
            });
            const changed = [
                OVERVIEW_VIEW,
                VIEWS_VIEW,
                RESULTS_VIEW,
                RELATION_KINDS_VIEW,
                LAST_CHANGE_VIEW,
                LOOPS_LEFT_BY_JOBS_VIEW,
                ENTRY_VIEW,
                BACKLINKS_VIEW,
                SELECTION_VIEW,
                BULK_JOBS_VIEW,
            ];
            const opensViews = [WORLD_VIEW, WORLDS_VIEW];
            return { changed, opensViews, own: [...changed, ...opensViews] };
        }
        const openView = stateOf(context.session).view;
        const views = await ports.readViews(context.user, opened);
        const tabs = views ? tabsOf(views) : [];
        const viewId =
            openView?.book === opened &&
            (openView.id === null ? tabs.length === 0 : tabs.some((tab) => tab.id === openView.id))
                ? openView.id
                : (tabs[0]?.id ?? null);
        const draft = openView?.book === opened && openView.id === viewId ? openView.draft : null;
        const view = draft ?? tabs.find((tab) => tab.id === viewId) ?? null;
        const grouping =
            groupBy !== undefined
                ? groupBy
                : view
                  ? view.groupBy
                  : ((await ports.readRelationKinds(context.user, opened))?.find((kind) => kind.mergingInto === null)
                        ?.id ?? null);
        const viewState: CurrentViewState = {
            book: opened,
            id: viewId,
            draft: view && groupBy !== undefined && groupBy !== view.groupBy ? { ...view, groupBy } : draft,
        };
        const overview: CurrentOverview = {
            book: opened,
            groupBy: grouping,
            sort: viewState.draft?.sort ?? view?.sort ?? WORLD_SORT,
            endRank: ahead,
            layout,
        };
        if (around !== null && stepFitsTheBudget(1, layout)) {
            const landed = await ports.stepOverview(context.user, {
                book: opened,
                groupBy: grouping,
                layout,
                from: around,
                by: 0,
            });
            if (landed) overview.endRank = Math.max(ahead, landed.topLevelRank + 1);
        }
        const { filter, selection, world } = stateOf(context.session);
        const filterStays = filter?.book === opened;
        const entry = keepsEntry && world?.overview.book === opened ? world.entry : null;
        remember(context.session, {
            view: viewState,
            world: { overview, entry },
            kindsOfBook: opened,
            lastChange: NOTHING_CHANGED,
            ...(filterStays ? {} : { filter: null }),
            ...(selection?.book === opened ? {} : { selection: null }),
        });
        const closes = world?.entry && !entry ? [ENTRY_VIEW, BACKLINKS_VIEW] : [];
        return {
            changed: closes,
            opensViews: VIEWS_OF_A_WORLD,
            own: [OVERVIEW_VIEW, WORLD_VIEW, VIEWS_VIEW, ...closes],
        };
    };

    // Shows `book` and opens `entry` if given, keeping the tab's grouping for that world.
    const openAt = async (
        context: ActionContext,
        book: string,
        entry: string | null,
        overview: { layout: OverviewLayout; ahead: number },
        backlinks: BacklinksViewport,
    ): Promise<ActionResult> => {
        const previousOverview = overviewOf(context.session);
        const groupBy = previousOverview?.book === book ? previousOverview.groupBy : undefined;
        const worldChanges = await showWorld(context, book, { ...overview, groupBy, around: entry }, false);
        if (entry === null) return worldChanges;
        rememberEntry(context.session, openedNow(context.session, entry, backlinks));
        const entryViews = [ENTRY_VIEW, BACKLINKS_VIEW];
        return {
            changed: worldChanges.changed.filter((view) => !entryViews.includes(view)),
            opensViews: [...worldChanges.opensViews, ...entryViews],
            own: [WORLD_VIEW, ENTRY_VIEW],
        };
    };

    const showNewWorld = async (
        context: ActionContext,
        made: NewWorld | 'missing',
        overview: { layout: OverviewLayout; ahead: number },
    ): Promise<ActionResult> => {
        if (made === 'missing') return { rejected: WORLD_MISSING };
        if ('rejected' in made) return { rejected: made.rejected };
        const worldChanges = await showWorld(context, made.book, { ...overview, around: null });
        return {
            ...worldChanges,
            changed: [...worldChanges.changed, WORLDS_VIEW],
            own: [...new Set([...worldChanges.own, WORLDS_VIEW])],
        };
    };

    const dropWorldState = (book: string) => {
        const sessions = new Set([...tabStates.held().map(([session]) => session), ...transients.keys()]);
        for (const session of sessions) {
            const state = stateOf(session);
            // That tab closes, since its `subject` is gone.
            if (state.world?.overview.book === book) continue;
            const cardShows = state.card?.entries.some((at) => at.book === book) === true;
            const selected = state.selection?.book === book;
            if (![state.kindsOfBook, state.finding?.book].includes(book) && !cardShows && !selected) continue;
            remember(session, {
                card: cardShows ? null : state.card,
                kindsOfBook: state.kindsOfBook === book ? null : state.kindsOfBook,
                finding: state.finding?.book === book ? null : state.finding,
                selection: selected ? null : state.selection,
            });
        }
    };

    const pictureChanged = (done: 'ok' | EntryEditResult): ActionResult =>
        done === 'ok' ? { changed: [], own: [WORLD_VIEW] } : editAnswer(done);

    const rendered = (
        views: Record<string, (context: ViewContext) => Promise<object> | AsyncIterable<unknown>>,
    ): Record<string, (context: ViewContext) => Promise<object> | AsyncIterable<unknown>> =>
        Object.fromEntries(
            Object.entries(views).map(([key, read]) => [
                key,
                (context: ViewContext) => {
                    const value = read(context);
                    if (!(Symbol.asyncIterator in value))
                        return value.then(async (whole) => ({
                            ...whole,
                            nameStyles: await ports.nameStylesOf(context, key, renderedThings(key, whole)),
                        }));
                    return (async function* () {
                        let first = true;
                        for await (const part of value) {
                            const patched = patchOf(part);
                            const carried = (patched ? patched.value : part) as object;
                            const nameStyles = await ports.nameStylesOf(context, key, renderedThings(key, carried), {
                                adding: !first,
                            });
                            first = false;
                            yield patched ? patch({ ...carried, nameStyles }) : { ...carried, nameStyles };
                        }
                    })();
                },
            ]),
        );

    return defineFeature({
        schemas: actions,
        saves: {
            'worldbuilding.navigate': 'steps',
            'worldbuilding.createRelationKind': 'steps',
            'worldbuilding.addRelation': 'steps',
            'worldbuilding.moveRelation': 'steps',
            'worldbuilding.removeRelation': 'steps',
            'worldbuilding.setRelationWeak': 'steps',
            'worldbuilding.createEntry': 'steps',
            'worldbuilding.deleteEntry': 'steps',
            'worldbuilding.restoreEntry': 'steps',
            'worldbuilding.takeOutEntry': 'steps',
            'worldbuilding.moveEntryToWorld': 'steps',
            'worldbuilding.putEntryInWorld': 'steps',
            'worldbuilding.undoPutIn': 'steps',
            'worldbuilding.duplicateEntry': 'steps',
            'worldbuilding.createWorld': 'steps',
            'worldbuilding.duplicateWorld': 'steps',
            'worldbuilding.importWorld': 'steps',
            'worldbuilding.deleteWorld': 'steps',
            'worldbuilding.restoreWorld': 'steps',
            'worldbuilding.markTitleKeysAsNames': 'steps',
            'worldbuilding.undoMarkTitleKeysAsNames': 'steps',
            'worldbuilding.saveView': 'steps',
            'worldbuilding.resetView': 'steps',
            'worldbuilding.addView': 'steps',
            'worldbuilding.renameView': 'steps',
            'worldbuilding.deleteView': 'steps',
            'worldbuilding.moveBetweenCells': 'steps',
            'worldbuilding.bulk': 'steps',
            'worldbuilding.undoDelete': 'steps',
        },
        views: rendered({
            [WORLDS_VIEW]: async (context: ViewContext): Promise<WorldsView> => ({
                worlds: await ports.readWorlds(context.user),
            }),
            [WORLD_VIEW]: async (context: ViewContext): Promise<WorldView> => {
                const book = overviewOf(context.session)?.book;
                if (book === undefined) return NO_WORLD;
                const [world, inCurrentChat] = await Promise.all([
                    ports.readWorld(context.user, book),
                    ports.chatReadsWorld(context, book),
                ]);
                return world ? { ...world, inCurrentChat } : NO_WORLD;
            },
            [CARD_VIEW]: async (context: ViewContext): Promise<CardView> => {
                const cardRequest = stateOf(context.session).card;
                if (cardRequest === null) return NO_CARD;
                const limits = { relations: CARD_RELATIONS_LIMIT };
                const [fetchedCards, why] = await Promise.all([
                    Promise.all(
                        cardRequest.entries.map((at) => ports.readCard(context.user, at.book, at.entry, limits)),
                    ),
                    cardRequest.reply === null
                        ? cardRequest.entries.map(() => null)
                        : ports.triggeredBy(context, cardRequest.reply, cardRequest.entries),
                ]);
                const cards = cardRequest.entries.flatMap((at, i): HoverCard[] => {
                    const card = fetchedCards[i];
                    return card ? [{ ...at, ...card, triggeredBy: why[i] ?? null }] : [];
                });
                return { cardRequest, cards };
            },
            [OVERVIEW_VIEW]: readOverviewView,
            [VIEWS_VIEW]: async (context: ViewContext): Promise<ViewsView> => {
                const state = stateOf(context.session).view;
                if (!state) return NO_VIEWS;
                const stored = await ports.readViews(context.user, state.book);
                if (!stored) return NO_VIEWS;
                const ownIds = new Set(stored.userViews.own.map((view) => view.id));
                const tabs = tabsOf(stored).map((view) => ({
                    id: view.id,
                    name: view.name,
                    shape: shapeOf(view.id === state.id && state.draft ? state.draft : view),
                    own: ownIds.has(view.id),
                    changed: stored.userViews.changed[view.id] !== undefined,
                }));
                const saved = tabsOf(stored).find((view) => view.id === state.id) ?? null;
                const viewDefinition = state.draft ?? saved;
                return {
                    book: state.book,
                    tabs,
                    current: saved ? state.id : null,
                    currentView: viewDefinition,
                    unsaved: saved !== null && state.draft !== null && !sameView(state.draft, saved),
                };
            },
            [RELATION_KINDS_VIEW]: async (context: ViewContext): Promise<RelationKindsView> => {
                const book = stateOf(context.session).kindsOfBook;
                const kinds = book === null ? null : await ports.readRelationKinds(context.user, book);
                return kinds && book !== null ? { book, kinds } : { book: null, kinds: [] };
            },
            [ENTRY_VIEW]: readEntryView,
            [KEY_ENTRIES_VIEW]: async (context: ViewContext): Promise<KeyEntriesView> => {
                const open = entryOf(context.session);
                if (!open || open.openEntry.keyEntriesOf === null) return NO_KEY_ENTRIES;
                const { book } = open;
                const { entry, keyEntriesOf: key } = open.openEntry;
                const sharingEntries = await ports.readKeyEntries(context.user, {
                    book,
                    entry,
                    key,
                    limit: KEY_ENTRIES_LIMIT,
                });
                return sharingEntries ? { book, entry, key, ...sharingEntries } : NO_KEY_ENTRIES;
            },
            [KEY_SUGGESTIONS_VIEW]: async (context: ViewContext): Promise<KeySuggestionsView> => {
                const keySuggestionQuery = stateOf(context.session).suggestingKeys;
                if (!keySuggestionQuery) return NO_KEY_SUGGESTIONS;
                const keySuggestions = await ports.readKeySuggestions(context.user, {
                    ...keySuggestionQuery,
                    limit: KEY_SUGGESTIONS_LIMIT,
                });
                return keySuggestions ? { ...keySuggestionQuery, suggestions: keySuggestions } : NO_KEY_SUGGESTIONS;
            },
            [BACKLINKS_VIEW]: readBacklinksView,
            [RESULTS_VIEW]: readResultsView,
            [AXES_VIEW]: readAxesView,
            [FOUND_VIEW]: readFoundView,
            [CHARACTERS_FOUND_VIEW]: readCharactersFoundView,
            [SELECTION_VIEW]: readSelectionView,
            [BULK_JOBS_VIEW]: async (context: ViewContext): Promise<BulkJobsView> => {
                const book = overviewOf(context.session)?.book;
                const jobs = book === undefined ? null : await ports.readBulkJobs(context.user, book);
                return jobs && book !== undefined ? { book, jobs } : NO_BULK_JOBS;
            },
            [LAST_CHANGE_VIEW]: async (context: ViewContext): Promise<LastChangeView> => {
                const { loops, ...lastChange } = stateOf(context.session).lastChange;
                return {
                    ...lastChange,
                    ...(await reportedLoops(context.user, loops?.book ?? null, loops?.found ?? [])),
                };
            },
            [LOOPS_LEFT_BY_JOBS_VIEW]: async (context: ViewContext): Promise<LoopsLeftByJobsView> => {
                const book = stateOf(context.session).kindsOfBook;
                const loops = book === null ? [] : await ports.readLoopsLeftByJobs(context.user, book);
                return { book, ...(await reportedLoops(context.user, book, loops)) };
            },
        }),
        followChat: [WORLD_VIEW],
        state: tabStates,
        subject: async (user, session) => {
            const book = (await tabStates.stored(user, session))?.world?.overview.book;
            if (book === undefined) return null;
            const name = await ports.worldName(user, book);
            return name === null ? 'gone' : { name };
        },
        sessionClosed: (session) => {
            transients.delete(session);
        },
        actions: {
            'worldbuilding.setViewport': async (context, { layout, ahead }) => {
                const overview = overviewOf(context.session);
                if (!overview) return { changed: [] };
                if (ahead <= overview.endRank && sameLayout(layout, overview.layout)) return { changed: [] };
                rememberOverview(context.session, {
                    ...overview,
                    layout,
                    endRank: Math.max(overview.endRank, ahead),
                });
                return { changed: [OVERVIEW_VIEW], own: [OVERVIEW_VIEW] };
            },
            'worldbuilding.navigate': async (context, { to, overview, backlinks }) => {
                switch (to.kind) {
                    case 'world':
                        return showWorld(context, to.book, { ...overview, groupBy: to.groupBy, around: to.around });
                    case 'named': {
                        const book = await ports.worldNamed(context.user, to.world);
                        if (book === null) return { rejected: WORLD_MISSING };
                        const entry = to.uid === null ? null : await ports.entryOfUid(context.user, book, to.uid);
                        if (to.uid !== null && entry === null) return { rejected: NO_SUCH_ENTRY };
                        return openAt(context, book, entry, overview, backlinks);
                    }
                    case 'at':
                        if (to.entry !== null && !(await ports.entryIn(context.user, to.book, to.entry)))
                            return { rejected: NO_SUCH_ENTRY };
                        return openAt(context, to.book, to.entry, overview, backlinks);
                    case 'character': {
                        const book = await ports.characterBook(context.user, to.character);
                        if (book === null) return { rejected: NO_CHARACTER_BOOK };
                        const previousOverview = overviewOf(context.session);
                        const groupBy = previousOverview?.book === book ? previousOverview.groupBy : undefined;
                        return showWorld(context, book, { ...overview, groupBy, around: null }, false);
                    }
                    case 'entry':
                        if (!overviewOf(context.session)) return { rejected: NO_WORLD_OPEN };
                        rememberEntry(context.session, openedNow(context.session, to.entry, backlinks));
                        return { changed: [], opensViews: [ENTRY_VIEW, BACKLINKS_VIEW], own: [ENTRY_VIEW] };
                    case 'back':
                        rememberEntry(context.session, null);
                        return { changed: [ENTRY_VIEW, BACKLINKS_VIEW] };
                }
            },
            'worldbuilding.showRelationKinds': async (context, { book }) => {
                remember(context.session, { kindsOfBook: book });
                return { changed: [], opensViews: [RELATION_KINDS_VIEW, LAST_CHANGE_VIEW] };
            },
            'worldbuilding.createRelationKind': async (context, { book, name }) => {
                const kind = await ports.createRelationKind(who(context), book, name);
                if (kind === null) return { rejected: WORLD_MISSING };
                remember(context.session, { lastChange: { ...NOTHING_CHANGED, createdKind: { book, kind } } });
                return { changed: [LAST_CHANGE_VIEW], own: [RELATION_KINDS_VIEW, LAST_CHANGE_VIEW] };
            },
            'worldbuilding.renameRelationKind': async (context, { book, kind, name }) => {
                const done = await ports.renameRelationKind(who(context), book, kind, name);
                if (done === 'missing') return { rejected: WORLD_MISSING };
                if (done === 'no kind') return { rejected: NO_SUCH_KIND };
                return { changed: [], own: [RELATION_KINDS_VIEW] };
            },
            'worldbuilding.deleteRelationKind': async (context, { book, kind }) => {
                const done = await ports.deleteRelationKind(who(context), book, kind);
                if (done === 'missing') return { rejected: WORLD_MISSING };
                if (done === 'no kind') return { rejected: NO_SUCH_KIND };
                if (done === 'in use') return { rejected: 'Relations of this type still exist.' };
                if (done === 'being merged') return { rejected: BEING_MERGED };
                return { changed: [], own: [RELATION_KINDS_VIEW] };
            },
            'worldbuilding.mergeRelationKind': async (context, { book, kind, into }) => {
                const done = await ports.mergeRelationKind(who(context), book, kind, into);
                if (done === 'missing') return { rejected: WORLD_MISSING };
                if (done === 'no kind') return { rejected: NO_SUCH_KIND };
                if (done === 'same kind') return { rejected: 'A relation type can’t be merged into itself.' };
                if (done === 'being merged') return { rejected: BEING_MERGED };
                return { changed: [], own: [RELATION_KINDS_VIEW] };
            },
            'worldbuilding.addRelation': (context, relation) =>
                relationChanged(context, { change: 'add', ...relation }),
            'worldbuilding.moveRelation': (context, relation) =>
                relationChanged(context, { change: 'move', ...relation }),
            'worldbuilding.removeRelation': (context, relation) =>
                relationChanged(context, { change: 'remove', ...relation }),
            'worldbuilding.setRelationWeak': (context, relation) =>
                relationChanged(context, { change: 'setWeak', ...relation }),
            'worldbuilding.showBacklinksRange': withOpenEntry(async (context, { openEntry }, { kind, ...range }) => {
                const { firstRank, endRank } = range;
                if (!requestFitsBudget(endRank - firstRank, openEntry.backlinks.layout))
                    return { rejected: CARD_LIMIT_ERROR };
                const currentRange = { ...rangeOf(openEntry.backlinks, kind), firstRank, endRank };
                rememberEntry(context.session, {
                    ...openEntry,
                    backlinks: withRange(openEntry.backlinks, currentRange),
                });
                return { changed: [BACKLINKS_VIEW] };
            }),
            'worldbuilding.stepBacklinks': withOpenEntry(async (context, { book, openEntry }, { kind, ...step }) => {
                const { layout } = openEntry.backlinks;
                const crossed = 'by' in step ? Math.abs(step.by) + 1 : 1;
                if (!stepFitsTheBudget(crossed, layout)) return { rejected: CARD_LIMIT_ERROR };
                const { entry } = openEntry;
                const landed = await ports.stepBacklinks(context.user, { book, entry, kind, layout, ...step });
                if (!landed) return { rejected: 'That list is out of date.', changed: [BACKLINKS_VIEW] };
                const currentRange = rangeOf(openEntry.backlinks, kind);
                const range = {
                    kind,
                    ...rangeAround(landed.topLevelRank, currentRange.firstRank, currentRange.endRank),
                    stepLandedOn: landed.occurrence,
                };
                rememberEntry(context.session, { ...openEntry, backlinks: withRange(openEntry.backlinks, range) });
                return { changed: [BACKLINKS_VIEW] };
            }),
            'worldbuilding.showMentions': withOpenEntry(async (context, { openEntry }, { from, pages }) => {
                const { generation } = openEntry.mentions;
                const stored = untagged(generation, from);
                if (stored === undefined) return { rejected: MENTIONS_STALE, changed: [ENTRY_VIEW] };
                rememberEntry(context.session, { ...openEntry, mentions: { from: stored, pages, generation } });
                return { changed: [ENTRY_VIEW] };
            }),
            'worldbuilding.setEntryText': (context, { text, ...at }) =>
                entryEdited(context, at, { change: 'text', text }),
            'worldbuilding.setEntryTitle': (context, { title, ...at }) =>
                entryEdited(context, at, { change: 'title', title }),
            'worldbuilding.addKeys': (context, { keys, as, ...at }) =>
                entryEdited(context, at, { change: 'addKeys', keys, as }),
            'worldbuilding.renameKey': (context, { key, to, ...at }) =>
                entryEdited(context, at, { change: 'renameKey', key, to }),
            'worldbuilding.setKeyAs': (context, { key, as, ...at }) =>
                entryEdited(context, at, { change: 'setKeyAs', key, as }),
            'worldbuilding.removeKey': (context, { key, ...at }) =>
                entryEdited(context, at, { change: 'removeKey', key }),
            'worldbuilding.showKeyEntries': withOpenEntry(async (context, open, { book, entry, key }) => {
                if (open.book !== book || open.openEntry.entry !== entry) return { rejected: NO_ENTRY_OPEN };
                rememberEntry(context.session, { ...open.openEntry, keyEntriesOf: key });
                return { changed: [], opensViews: [KEY_ENTRIES_VIEW] };
            }),
            'worldbuilding.suggestKeys': async (context, { book, typed }) => {
                remember(context.session, { suggestingKeys: { book, typed } });
                return { changed: [], opensViews: [KEY_SUGGESTIONS_VIEW] };
            },
            'worldbuilding.setEntrySettings': (context, { fields, ...at }) =>
                entryEdited(context, at, { change: 'settings', fields }),
            'worldbuilding.createEntry': async (context, { book, after, name, relation, open, loopCheckLimit }) => {
                if (open && overviewOf(context.session)?.book !== book) return { rejected: WORLD_NOT_OPEN };
                const made = await ports.createEntry(who(context), book, { after, name, relation }, loopCheckLimit);
                if (made === 'missing') return { rejected: WORLD_MISSING };
                if ('rejected' in made) return { rejected: made.rejected };
                const lastChange = {
                    ...NOTHING_CHANGED,
                    createdEntry: { book, entry: made.entry },
                    loops: { book, found: made.unreachableLoops },
                };
                if (open)
                    rememberEntry(context.session, openedNow(context.session, made.entry, open.backlinks), {
                        lastChange,
                    });
                else remember(context.session, { lastChange });
                return open
                    ? {
                          changed: [LAST_CHANGE_VIEW],
                          opensViews: [ENTRY_VIEW, BACKLINKS_VIEW],
                          own: [ENTRY_VIEW, LAST_CHANGE_VIEW],
                      }
                    : {
                          changed: [LAST_CHANGE_VIEW],
                          own: [OVERVIEW_VIEW, LAST_CHANGE_VIEW],
                      };
            },
            'worldbuilding.deleteEntry': (context, at) => entryRemoved(context, at, 'delete'),
            'worldbuilding.takeOutEntry': (context, at) => entryRemoved(context, at, 'takeOut'),
            'worldbuilding.restoreEntry': async (context, { book, entry }) => {
                const done = await ports.restoreEntry(who(context), book, entry);
                if (typeof done === 'string' || 'rejected' in done) return rejectedWrite(done);
                remember(context.session, {
                    lastChange: { ...NOTHING_CHANGED, loops: { book, found: done.unreachableLoops } },
                });
                const open = entryOf(context.session);
                const ownView = open?.book === book && open.openEntry.entry === entry ? ENTRY_VIEW : OVERVIEW_VIEW;
                return {
                    changed: [LAST_CHANGE_VIEW],
                    own: [ownView, LAST_CHANGE_VIEW],
                };
            },
            'worldbuilding.moveEntryToWorld': async (context, { book, entry, toBook }) => {
                if (toBook === book) return { rejected: ALREADY_THERE };
                const moved = await ports.putEntryInWorld(who(context), book, entry, toBook, true);
                if (typeof moved === 'string' || 'rejected' in moved) return rejectedWrite(moved);
                const outcome = putInAnswer(book, toBook, moved);
                const lastChange = {
                    ...NOTHING_CHANGED,
                    movedEntry: { book, entry, toBook, newEntry: moved.entry },
                    loops: { book, found: moved.unreachableLoops },
                };
                const open = entryOf(context.session);
                const overview = overviewOf(context.session);
                if (!overview || open?.book !== book || open.openEntry.entry !== entry) {
                    remember(context.session, { lastChange });
                    return { changed: [LAST_CHANGE_VIEW], own: [OVERVIEW_VIEW, LAST_CHANGE_VIEW], outcome };
                }
                const worldChanges = await showWorld(context, toBook, {
                    layout: overview.layout,
                    ahead: overview.endRank,
                    around: moved.entry,
                });
                rememberEntry(context.session, openedNow(context.session, moved.entry, open.openEntry.backlinks), {
                    lastChange,
                });
                return {
                    changed: [
                        ...new Set([ENTRY_VIEW, BACKLINKS_VIEW, LAST_CHANGE_VIEW, ...worldChanges.changed]),
                    ].filter((view) => !worldChanges.opensViews.includes(view)),
                    opensViews: worldChanges.opensViews,
                    own: [WORLD_VIEW, LAST_CHANGE_VIEW],
                    outcome,
                };
            },
            'worldbuilding.putEntryInWorld': async (context, { book, entry, toBook }) => {
                if (toBook === book) return { rejected: ALREADY_THERE };
                const put = await ports.putEntryInWorld(who(context), book, entry, toBook, false);
                if (typeof put === 'string' || 'rejected' in put) return rejectedWrite(put);
                remember(context.session, {
                    lastChange: { ...NOTHING_CHANGED, createdEntry: { book: toBook, entry: put.entry } },
                });
                return {
                    changed: [LAST_CHANGE_VIEW],
                    own: [WORLDS_VIEW, LAST_CHANGE_VIEW],
                    outcome: putInAnswer(book, toBook, put),
                };
            },
            'worldbuilding.undoPutIn': async (context, { book, entry, from }) => {
                const done = await ports.undoPutIn(who(context), book, entry, from);
                if (typeof done === 'string' || 'rejected' in done) return rejectedWrite(done);
                const loops = { book: from?.book ?? book, found: done.unreachableLoops };
                remember(context.session, { lastChange: { ...NOTHING_CHANGED, loops } });
                return { changed: [LAST_CHANGE_VIEW], own: [WORLDS_VIEW, LAST_CHANGE_VIEW] };
            },
            'worldbuilding.duplicateEntry': async (context, { book, entry, loopCheckLimit }) => {
                const made = await ports.duplicateEntry(who(context), book, entry, loopCheckLimit);
                if (typeof made === 'string' || 'rejected' in made) return rejectedWrite(made);
                remember(context.session, {
                    lastChange: {
                        ...NOTHING_CHANGED,
                        createdEntry: { book, entry: made.entry },
                        loops: { book, found: made.unreachableLoops },
                    },
                });
                return { changed: [LAST_CHANGE_VIEW], own: [OVERVIEW_VIEW, LAST_CHANGE_VIEW] };
            },
            'worldbuilding.placeInWorldOrder': async (context, { book, entry, after }) => {
                const done = await ports.placeInWorldOrder(who(context), book, entry, after);
                if (done !== 'ok') return rejectedWrite(done);
                return { changed: [], own: [OVERVIEW_VIEW] };
            },
            'worldbuilding.applySortAsOrder': async (context, { book, start, step, ascending, scope }) => {
                const overview = overviewOf(context.session);
                if (overview?.book !== book) return { rejected: WORLD_NOT_OPEN };
                if (overview.groupBy !== null || overview.sort.by === 'world')
                    return { rejected: 'Choose a field sort with grouping off.' };
                const numbering = { start, step, ascending };
                const done = await ports.applySortAsOrder(who(context), book, overview.sort, numbering, scope);
                if (done === 'missing') return { rejected: WORLD_MISSING };
                if ('rejected' in done) return done;
                return { changed: [], own: [OVERVIEW_VIEW], outcome: done };
            },
            'worldbuilding.openWorlds': async () => ({ changed: [], opensViews: [WORLDS_VIEW] }),
            'worldbuilding.showCard': async (context, { entries, reply }) => {
                remember(context.session, { card: { entries, reply } });
                return { changed: [], opensViews: [CARD_VIEW] };
            },
            'worldbuilding.setWorldDescription': async (context, { book, description }) => {
                const done = await ports.setWorldDescription(who(context), book, description);
                if (done === 'missing') return { rejected: WORLD_MISSING };
                return { changed: [], own: [WORLD_VIEW] };
            },
            'worldbuilding.setPicture': async (context, { book, entry, scope }) => {
                if (!context.upload) return { rejected: 'Choose a picture.' };
                return pictureChanged(await ports.setPicture(who(context), book, entry, context.upload, scope));
            },
            'worldbuilding.removePicture': async (context, { book, entry, scope }) =>
                pictureChanged(await ports.setPicture(who(context), book, entry, null, scope)),
            'worldbuilding.createWorld': async (context, { name, overview }) =>
                showNewWorld(context, await ports.createWorld(who(context), name), overview),
            'worldbuilding.renameWorld': async (context, { book, name }) => {
                const done = await ports.renameWorld(who(context), book, name);
                if (done === 'missing') return { rejected: WORLD_MISSING };
                if (done !== 'ok') return { rejected: done.rejected };
                return { changed: [], own: [WORLDS_VIEW, WORLD_VIEW] };
            },
            'worldbuilding.duplicateWorld': async (context, { book, overview }) =>
                showNewWorld(context, await ports.duplicateWorld(who(context), book), overview),
            'worldbuilding.deleteWorld': async (context, { book }) => {
                const done = await ports.deleteWorld(who(context), book);
                if (done === 'missing') return { rejected: WORLD_MISSING };
                dropWorldState(book);
                return {
                    changed: [
                        OVERVIEW_VIEW,
                        RESULTS_VIEW,
                        FOUND_VIEW,
                        RELATION_KINDS_VIEW,
                        LOOPS_LEFT_BY_JOBS_VIEW,
                        ENTRY_VIEW,
                        BACKLINKS_VIEW,
                        WORLD_VIEW,
                        SELECTION_VIEW,
                        BULK_JOBS_VIEW,
                    ],
                    opensViews: [WORLDS_VIEW],
                    own: [WORLDS_VIEW],
                };
            },
            'worldbuilding.restoreWorld': async (context, { book }) => {
                const done = await ports.restoreWorld(who(context), book);
                if (done === 'missing') return { rejected: WORLD_MISSING };
                return { changed: [], own: [WORLDS_VIEW] };
            },
            'worldbuilding.importWorld': async (context, { overview }) => {
                if (!context.upload) return { rejected: 'Choose a file to import.' };
                return showNewWorld(context, await ports.importWorld(who(context), context.upload), overview);
            },
            'worldbuilding.exportWorld': async (context, { book }) => {
                const exported = await ports.exportWorld(context.user, book);
                if (!exported) return { rejected: WORLD_MISSING };
                return { changed: [], outcome: exported };
            },
            'worldbuilding.setGlobal': async (context, { changes }) => {
                const done = await ports.setGlobal(who(context), changes);
                if (done === 'missing') return { rejected: WORLD_MISSING };
                return { changed: [], own: [WORLDS_VIEW, WORLD_VIEW] };
            },
            'worldbuilding.markTitleKeysAsNames': (context, { book }) =>
                nameSuggestionChanged(context, ports.markTitleKeysAsNames(who(context), book), {
                    ...NOTHING_CHANGED,
                    markedTitleKeys: { book },
                }),
            'worldbuilding.declineNameSuggestion': (context, { book }) =>
                nameSuggestionChanged(context, ports.declineNameSuggestion(who(context), book), null),
            'worldbuilding.undoMarkTitleKeysAsNames': (context, { book }) =>
                nameSuggestionChanged(context, ports.undoMarkTitleKeysAsNames(who(context), book), NOTHING_CHANGED),
            'worldbuilding.setFilter': withOverview(async (context, overview, { book, query, chips, pageSize }) => {
                if (overview.book !== book) return { rejected: WORLD_NOT_OPEN };
                return setFilterOf(context, book, query, chips, pageSize);
            }),
            'worldbuilding.showResults': async (context, { from, pages }) => {
                const filter = stateOf(context.session).filter;
                if (!filter) return { rejected: NO_FILTER, changed: [RESULTS_VIEW] };
                if (pages * filter.pageSize > MAX_CARDS_PER_REQUEST) return { rejected: CARD_LIMIT_ERROR };
                const stored = untagged(filter.generation, from);
                if (stored === undefined) return { rejected: RESULTS_STALE, changed: [RESULTS_VIEW] };
                remember(context.session, { filter: { ...filter, run: { from: stored, pages } } });
                return { changed: [RESULTS_VIEW] };
            },
            'worldbuilding.changeCharacterFilter': (context, { change, ...at }) =>
                entryEdited(context, at, { change: 'characterFilter', filter: change }),
            'worldbuilding.undoEdit': async (context, { book, entry, undo }) =>
                editAnswer(await ports.undoEdit(who(context), book, entry, undo)),
            'worldbuilding.findCharacters': async (context, { query }) => {
                remember(context.session, { findingCharacters: query });
                return { changed: [], opensViews: [CHARACTERS_FOUND_VIEW] };
            },
            'worldbuilding.findEntries': async (context, { book, query }) => {
                remember(context.session, { finding: { book, query } });
                return { changed: [], opensViews: [FOUND_VIEW] };
            },
            'worldbuilding.select': withOverview(async (context, overview, { book, entries, selected: picked }) => {
                if (overview.book !== book) return { rejected: WORLD_NOT_OPEN };
                const sessionSelection = currentSelection(context.session) ?? {
                    book,
                    base: 'none',
                    filter: null,
                    except: [],
                };
                const adding = (sessionSelection.base === 'none') === picked;
                const named = new Set(entries);
                const except = adding
                    ? [
                          ...sessionSelection.except,
                          ...[...named].filter((entry) => !sessionSelection.except.includes(entry)),
                      ]
                    : sessionSelection.except.filter((entry) => !named.has(entry));
                if (except.length > PICKED_AT_MOST) return { rejected: TOO_MANY_PICKED };
                return selected(
                    context,
                    sessionSelection.base === 'none' && except.length === 0 ? null : { ...sessionSelection, except },
                );
            }),
            'worldbuilding.selectAllMatching': withOverview(async (context, overview, { book }) => {
                if (overview.book !== book) return { rejected: WORLD_NOT_OPEN };
                const openFilter = stateOf(context.session).filter;
                const filter =
                    openFilter?.book === book
                        ? {
                              query: openFilter.query,
                              chips: openFilter.chips.map(({ kind, target, depth }) => ({ kind, target, depth })),
                          }
                        : null;
                return selected(context, { book, base: 'matching', filter, except: [] });
            }),
            'worldbuilding.selectNone': withOverview(async (context, overview, { book }) => {
                if (overview.book !== book) return { rejected: WORLD_NOT_OPEN };
                return selected(context, null);
            }),
            'worldbuilding.showView': async (context, { book, view, overview }) => {
                const stored = await ports.readViews(context.user, book);
                if (!stored) return { rejected: WORLD_MISSING };
                const tabs = tabsOf(stored);
                const chosen = view === null ? null : tabs.find((tab) => tab.id === view);
                if (chosen === undefined) return { rejected: NO_SUCH_VIEW, changed: [VIEWS_VIEW] };
                if (chosen === null && tabs.length > 0) return { rejected: NO_SUCH_VIEW, changed: [VIEWS_VIEW] };
                return showViewOf(context, book, view, null, chosen, overview);
            },
            'worldbuilding.changeView': async (context, { book, change, overview }) => {
                const tabView = await currentView(context.user, context.session);
                if (!tabView || tabView.state.book !== book) return { rejected: NO_VIEW_OPEN, changed: [VIEWS_VIEW] };
                const draft: SavedView = {
                    ...tabView.view,
                    ...(change.groupBy === undefined ? {} : { groupBy: change.groupBy }),
                    ...(change.sort === undefined ? {} : { sort: change.sort }),
                    ...(change.drawing === undefined ? {} : { drawing: change.drawing }),
                    ...(change.fields === undefined ? {} : { fields: change.fields }),
                    ...(change.columns === undefined ? {} : { columns: change.columns }),
                    ...(change.rows === undefined ? {} : { rows: change.rows }),
                };
                if (change.groupBy === undefined && change.sort === undefined) {
                    const axesChanged = change.columns !== undefined || change.rows !== undefined;
                    remember(context.session, {
                        view: { ...tabView.state, draft },
                        ...(axesChanged ? { cellPages: null } : {}),
                    });
                    return { changed: [VIEWS_VIEW, OVERVIEW_VIEW, RESULTS_VIEW, AXES_VIEW] };
                }
                return showViewOf(context, book, tabView.state.id, draft, draft, overview);
            },
            'worldbuilding.saveView': async (context, { book }) => {
                const tabView = await currentView(context.user, context.session);
                if (!tabView || tabView.state.book !== book) return { rejected: NO_VIEW_OPEN, changed: [VIEWS_VIEW] };
                if (!tabView.state.draft) return { changed: [VIEWS_VIEW] };
                const { userViews } = tabView.stored;
                const own = userViews.own.some((view) => view.id === tabView.state.id);
                const next = own
                    ? {
                          ...userViews,
                          own: userViews.own.map((view) => (view.id === tabView.state.id ? tabView.view : view)),
                      }
                    : { ...userViews, changed: { ...userViews.changed, [tabView.saved.id]: tabView.view } };
                const done = await ports.writeUserViews(who(context), book, next);
                if (done === 'missing') return { rejected: WORLD_MISSING };
                remember(context.session, { view: { ...tabView.state, draft: null } });
                return { changed: [VIEWS_VIEW] };
            },
            'worldbuilding.discardView': async (context, { book, overview }) => {
                const tabView = await currentView(context.user, context.session);
                if (!tabView || tabView.state.book !== book) return { rejected: NO_VIEW_OPEN, changed: [VIEWS_VIEW] };
                return showViewOf(context, book, tabView.state.id, null, tabView.saved, overview);
            },
            'worldbuilding.resetView': async (context, { book, overview }) => {
                const tabView = await currentView(context.user, context.session);
                if (!tabView || tabView.state.book !== book) return { rejected: NO_VIEW_OPEN, changed: [VIEWS_VIEW] };
                const { userViews, world } = tabView.stored;
                const worlds = world.find((view) => view.id === tabView.state.id);
                if (!worlds) return { rejected: NOT_THE_WORLDS_VIEW };
                const { [tabView.saved.id]: _dropped, ...changed } = userViews.changed;
                const done = await ports.writeUserViews(who(context), book, { ...userViews, changed });
                if (done === 'missing') return { rejected: WORLD_MISSING };
                return showViewOf(context, book, tabView.state.id, null, worlds, overview);
            },
            'worldbuilding.addView': async (context, { book, overview }) => {
                const stored = await ports.readViews(context.user, book);
                if (!stored) return { rejected: WORLD_MISSING };
                const tabView = await currentView(context.user, context.session);
                const ids = new Set(tabsOf(stored).map((view) => view.id));
                let n = stored.userViews.own.length + 1;
                while (ids.has(`own-${n}`)) n++;
                const groupBy = overviewOf(context.session)?.groupBy ?? null;
                const made: SavedView = {
                    ...(tabView?.state.book === book
                        ? tabView.view
                        : {
                              groupBy,
                              sort: WORLD_SORT,
                              drawing: 'cards',
                              fields: [],
                              query: '',
                              chips: [],
                              columns: [],
                              rows: [],
                          }),
                    id: `own-${n}`,
                    name: NEW_VIEW_NAME,
                };
                const done = await ports.writeUserViews(who(context), book, {
                    ...stored.userViews,
                    own: [...stored.userViews.own, made],
                });
                if (done === 'missing') return { rejected: WORLD_MISSING };
                return showViewOf(context, book, made.id, null, made, overview);
            },
            'worldbuilding.renameView': async (context, { book, view, name }) => {
                const stored = await ports.readViews(context.user, book);
                if (!stored) return { rejected: WORLD_MISSING };
                const { userViews } = stored;
                const renamed = <T extends { name: string }>(savedView: T): T => ({ ...savedView, name });
                const done = userViews.own.some((own) => own.id === view)
                    ? await ports.writeUserViews(who(context), book, {
                          ...userViews,
                          own: userViews.own.map((own) => (own.id === view ? renamed(own) : own)),
                      })
                    : await ports.changeWorldView(
                          who(context),
                          book,
                          view,
                          { name },
                          {
                              ...userViews,
                              changed: Object.fromEntries(
                                  Object.entries(userViews.changed).map(([id, savedView]) => [
                                      id,
                                      id === view ? renamed(savedView) : savedView,
                                  ]),
                              ),
                          },
                      );
                if (done === 'missing') return { rejected: WORLD_MISSING };
                if (done === 'no view') return { rejected: NO_SUCH_VIEW, changed: [VIEWS_VIEW] };
                const state = stateOf(context.session).view;
                if (state?.book === book && state.id === view && state.draft)
                    remember(context.session, { view: { ...state, draft: renamed(state.draft) } });
                return { changed: [VIEWS_VIEW] };
            },
            'worldbuilding.deleteView': async (context, { book, view, overview }) => {
                const stored = await ports.readViews(context.user, book);
                if (!stored) return { rejected: WORLD_MISSING };
                const { userViews } = stored;
                const own = userViews.own.some((savedView) => savedView.id === view);
                const { [view]: _dropped, ...changed } = userViews.changed;
                const done = own
                    ? await ports.writeUserViews(who(context), book, {
                          ...userViews,
                          own: userViews.own.filter((savedView) => savedView.id !== view),
                      })
                    : await ports.changeWorldView(
                          who(context),
                          book,
                          view,
                          { deleted: true },
                          { ...userViews, changed },
                      );
                if (done === 'missing') return { rejected: WORLD_MISSING };
                if (done === 'no view') return { rejected: NO_SUCH_VIEW, changed: [VIEWS_VIEW] };
                const state = stateOf(context.session).view;
                if (state?.book !== book || state.id !== view) return { changed: [VIEWS_VIEW] };
                const left = await ports.readViews(context.user, book);
                const next = left ? (tabsOf(left)[0] ?? null) : null;
                return showViewOf(context, book, next?.id ?? null, null, next, overview);
            },
            'worldbuilding.showMoreInCell': async (context, { book, column, row }) => {
                const tabView = await currentView(context.user, context.session);
                if (!tabView || tabView.state.book !== book) return { rejected: NO_VIEW_OPEN, changed: [VIEWS_VIEW] };
                const { columns, rows } = tabView.view;
                if (!cellsOf(columns.length, rows.length).some((cell) => cell.column === column && cell.row === row))
                    return { rejected: NOT_A_CELL, changed: [AXES_VIEW] };
                const cellPages = stateOf(context.session).cellPages;
                const pages =
                    cellPages && cellPages.book === book && cellPages.view === tabView.state.id ? cellPages.pages : {};
                const key = cellKey(column, row);
                remember(context.session, {
                    cellPages: { book, view: tabView.state.id, pages: { ...pages, [key]: (pages[key] ?? 1) + 1 } },
                });
                return { changed: [AXES_VIEW] };
            },
            'worldbuilding.moveBetweenCells': async (
                context,
                { book, entry, from, to, keepBoth, after, before, loopCheckLimit },
            ) => {
                const tabView = await currentView(context.user, context.session);
                if (!tabView || tabView.state.book !== book) return { rejected: NO_VIEW_OPEN, changed: [VIEWS_VIEW] };
                const { columns, rows } = tabView.view;
                const cells = cellsOf(columns.length, rows.length);
                const isCell = (at: { column: number | null; row: number | null }) =>
                    cells.some((cell) => cell.column === at.column && cell.row === at.row);
                if (!isCell(from) || !isCell(to)) return { rejected: NOT_A_CELL, changed: [AXES_VIEW] };
                const slot = { after, before };
                const changes: RelationChange[] = [];
                const crossed = [
                    { axis: columns, from: from.column, to: to.column, slot },
                    { axis: rows, from: from.row, to: to.row, slot: { after: null, before: null } },
                ];
                for (const crossing of crossed) {
                    if (crossing.from === null || crossing.to === null) continue;
                    const was = crossing.axis[crossing.from] as AxisItem;
                    const now = crossing.axis[crossing.to] as AxisItem;
                    const target = directTarget(now);
                    const source = directTarget(was);
                    if (crossing.from === crossing.to) {
                        if (target !== null && changes.length === 0 && crossing.slot === slot)
                            changes.push({
                                change: 'move',
                                entry,
                                kind: now.kind,
                                target,
                                newTarget: target,
                                ...slot,
                            });
                        continue;
                    }
                    if (target === null) return { rejected: NO_DROP_HERE };
                    if (source !== null && was.kind === now.kind && !keepBoth)
                        changes.push({
                            change: 'move',
                            entry,
                            kind: now.kind,
                            target: source,
                            newTarget: target,
                            ...crossing.slot,
                        });
                    else {
                        changes.push({ change: 'add', entry, kind: now.kind, target, weak: false, ...crossing.slot });
                        if (source !== null && !keepBoth)
                            changes.push({ change: 'remove', entry, kind: was.kind, target: source });
                    }
                }
                const moving = changes.filter(
                    (change) => change.change !== 'move' || change.target !== change.newTarget,
                );
                const applied = moving.length > 0 ? moving : changes;
                const last = applied.at(-1);
                if (!last) return { changed: [] };
                const relationChange = await ports.changeRelations(who(context), book, applied, loopCheckLimit);
                if (relationChange === 'missing') return { rejected: WORLD_MISSING };
                if ('rejected' in relationChange) return { rejected: relationChange.rejected };
                const target = last.change === 'move' ? last.newTarget : last.target;
                remember(context.session, {
                    lastChange: {
                        ...NOTHING_CHANGED,
                        changedRelation: { book, entry, kind: last.kind, target },
                        loops: { book, found: relationChange.unreachableLoops },
                    },
                });
                return { changed: [LAST_CHANGE_VIEW], own: [AXES_VIEW, LAST_CHANGE_VIEW] };
            },
            'worldbuilding.bulk': withOverview(async (context, overview, { book, action, loopCheckLimit }) => {
                if (overview.book !== book) return { rejected: WORLD_NOT_OPEN };
                const selection = currentSelection(context.session);
                if (!selection) return { rejected: NOTHING_SELECTED_ERROR, changed: [SELECTION_VIEW] };
                const done = await ports.startBulk(who(context), selection, action, loopCheckLimit);
                if (done === 'missing') return { rejected: WORLD_MISSING };
                if ('rejected' in done) return { rejected: done.rejected };
                remember(context.session, {
                    selection: null,
                    lastChange: { ...NOTHING_CHANGED, loops: { book, found: done.unreachableLoops } },
                });
                return {
                    changed: [SELECTION_VIEW, LAST_CHANGE_VIEW],
                    own: [SELECTION_VIEW, BULK_JOBS_VIEW, LAST_CHANGE_VIEW],
                    ...(done.deleted ? { outcome: { deleted: { book, ...done.deleted } } } : {}),
                };
            }),
            'worldbuilding.undoDelete': async (context, { book, set }) => {
                if (set === EARLIER_SET) return { rejected: NOTHING_TO_UNDO };
                const done = await ports.restoreDeleted(who(context), book, set);
                if (done === 'missing') return { rejected: WORLD_MISSING };
                if ('rejected' in done) return { rejected: done.rejected };
                if (done.restored === 0) return { rejected: NOTHING_TO_UNDO };
                remember(context.session, {
                    lastChange: { ...NOTHING_CHANGED, loops: { book, found: done.unreachableLoops } },
                });
                return {
                    changed: [LAST_CHANGE_VIEW],
                    own: [OVERVIEW_VIEW, BULK_JOBS_VIEW, LAST_CHANGE_VIEW],
                };
            },
        },
    });
}
