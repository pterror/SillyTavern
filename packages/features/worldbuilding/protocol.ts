import * as v from 'valibot';
import type { ActionSchemas, PageSpec } from '@st/protocol';
import type { NameStyles, Named } from '@st/protocol/name-styles';
import { NAME_STYLE_FIXED_READS } from '@st/name-styles/protocol';

// `actsOnChat` (`@st/tabs`): the page reads the tab's chat for which worlds its replies use and which keys activated entries.
export const PAGE: PageSpec = { id: 'worldbuilding', actsOnChat: true };

export const OVERVIEW_VIEW = 'worldbuilding.overview';
export const RELATION_KINDS_VIEW = 'worldbuilding.relationKinds';
export const LAST_CHANGE_VIEW = 'worldbuilding.lastChange';
export const LOOPS_LEFT_BY_JOBS_VIEW = 'worldbuilding.loopsLeftByJobs';
export const ENTRY_VIEW = 'worldbuilding.entry';
export const WORLDS_VIEW = 'worldbuilding.worlds';
export const WORLD_VIEW = 'worldbuilding.world';
export const BACKLINKS_VIEW = 'worldbuilding.backlinks';
export const RESULTS_VIEW = 'worldbuilding.results';
export const FOUND_VIEW = 'worldbuilding.found';
export const CHARACTERS_FOUND_VIEW = 'worldbuilding.charactersFound';
export const SELECTION_VIEW = 'worldbuilding.selection';
export const BULK_JOBS_VIEW = 'worldbuilding.bulkJobs';
export const KEY_ENTRIES_VIEW = 'worldbuilding.keyEntries';
export const KEY_SUGGESTIONS_VIEW = 'worldbuilding.keySuggestions';
export const CARD_VIEW = 'worldbuilding.card';
export const VIEWS_VIEW = 'worldbuilding.views';
export const AXES_VIEW = 'worldbuilding.axes';

export const FOUND_PER_QUERY = 20;
export const CHARACTERS_FOUND_PER_QUERY = 20;
// Max characters and tags of an entry's filter that the page labels; the rest are only counted (`more`).
export const FILTER_ITEMS_LIMIT = 50;
// Max worlds one `/world` command changes in a single setGlobal request.
export const WORLDS_CHANGED_AT_MOST = 1000;
export const MENTIONS_PER_PAGE = 20;
export const KEY_ENTRIES_LIMIT = 20;
// Each suggestion costs one key read.
export const KEY_SUGGESTIONS_LIMIT = 8;
export const SELECTION_COUNT_LIMIT = 1000;
// AXIS_ITEMS_AT_MOST: max columns, and max rows, of a board or grid. CELL_CARDS_PER_PAGE: cards a cell draws first and
// adds per "more".
export const AXIS_ITEMS_AT_MOST = 6;
export const CELL_CARDS_PER_PAGE = 6;
export const CELL_COUNT_LIMIT = 1000;
// Max region heads a cell draws above each of its entries (engine/src/store/world_cells.rs, HEADS_ABOVE), i.e. extra
// cards per entry.
export const CELL_HEADS_ABOVE = 2;
export const LOOPS_LIMIT = 3;
// Only relations are capped; the card carries the full body and metadata.
export const CARD_RELATIONS_LIMIT = 32;
// Max entries per hover card; one word can activate several.
export const CARD_ENTRIES_AT_MOST = 8;
export const ENTRIES_NAMED_PER_LOOP = 3;

// Reads per answer part: 200 ms at an assumed 8 µs per read. TODO: measure the read cost on the slowest storage the
// app runs on.
export const READS_PER_REQUEST = 24_000;
// Max entries, relations or sources changed per job step or per write chunk.
export const RELATION_CHANGES_PER_STEP = 1000;
// Card reads: title, text, keys, names, relations, and per relation the kind name and the target's label (title, keys,
// names, or text when it has neither title nor name). 10 with one relation.
export const READS_PER_CARD = 10;
// Per drawn name: its own name style. Theme, world and shared styles are read once per view (NAME_STYLE_FIXED_READS).
export const READS_PER_NAME_STYLE = 1;
// Plus the name styles of the card's own name and its relation target.
export const READS_PER_RENDERED_CARD = READS_PER_CARD + 2 * READS_PER_NAME_STYLE;
// Label reads: title, keys, names, text (when it has neither title nor name), and its name style.
export const READS_PER_LABEL = 4 + READS_PER_NAME_STYLE;
export const READS_PER_LOOP_CHECK_VISIT = 2;
export const READS_PER_PICTURE = 1;
// Per entry checked for a mention: its place (world order, or the names index list), whether it is in the world, its
// text head and record; for an entry that does mention, also its label and picture.
export const READS_PER_MENTION_CHECK = 4 + READS_PER_LABEL + READS_PER_PICTURE;
// Label-bounded reads: key sharers, loops of the last change and of jobs (per loop: entry, target and
// ENTRIES_NAMED_PER_LOOP entries), the world header's example; plus found targets, each read as a card with its picture.
export const READS_OF_BOUNDED_LABELS =
    (KEY_ENTRIES_LIMIT + 2 * LOOPS_LIMIT * (2 + ENTRIES_NAMED_PER_LOOP) + 1) * READS_PER_LABEL +
    FOUND_PER_QUERY * (READS_PER_RENDERED_CARD + READS_PER_PICTURE);
// An answer's first part holds the action's work and the views the action owns; every other view gets a later part of
// its own. So a part holds at most one view's bounded reads plus one action's work, besides the label-bounded reads.
// Action work: a write's loop check walks up from each changed source (at most one step's worth) and, sharing one
// visited set, about one ancestor of each. A step crossing top-level entries, or the results walk, gets the same.
export const LOOP_CHECK_VISITS_PER_WRITE = 2 * RELATION_CHANGES_PER_STEP;
export const READS_PER_ACTION = LOOP_CHECK_VISITS_PER_WRITE * READS_PER_LOOP_CHECK_VISIT;
export const STEP_CARDS_AT_MOST = Math.floor(READS_PER_ACTION / READS_PER_CARD);
// Chip region walks (results, selection count, bulk chunk without a query): one key read per step.
export const WALK_STEPS_PER_REQUEST = READS_PER_ACTION;
// The 6 name-drawing views of a part (overview, world, worlds, entry, backlinks, last change) each read the shared name
// styles once.
export const NAME_STYLE_READS_PER_PART = 6 * NAME_STYLE_FIXED_READS;
// One view's bounded reads: the rest of a part.
export const READS_PER_VIEW =
    READS_PER_REQUEST - READS_OF_BOUNDED_LABELS - READS_PER_ACTION - NAME_STYLE_READS_PER_PART;
export const MAX_CARDS_PER_REQUEST = Math.floor(READS_PER_VIEW / READS_PER_RENDERED_CARD);
// The entry view splits its budget in half between text links and mentions. Finding names costs one key read per
// names-index seek, per entry listed under a found name and per name checked individually; plus two (case and
// whole-word flags) per linked entry, and one each for its name style and picture.
const READS_PER_LINKED_ENTRY = READS_PER_NAME_STYLE + READS_PER_PICTURE;
export const TEXT_LINK_READS_PER_REQUEST = Math.floor(READS_PER_VIEW / 2 / (1 + READS_PER_LINKED_ENTRY / 2));
export const TEXT_LINK_READ_BUDGET =
    TEXT_LINK_READS_PER_REQUEST + Math.ceil(TEXT_LINK_READS_PER_REQUEST / 2) * READS_PER_LINKED_ENTRY;
// Legacy responses carrying chat messages (chat open, reply, edit, swipe, messages shown later) scan them newest first
// for names of the chat's worlds' entries, within one part's budget minus the shared name styles: one read per text
// read, as for entry text, and per two reads at most one linked entry costing its name style plus its open target.
export const READS_PER_CHAT_LINKED_ENTRY = READS_PER_NAME_STYLE + 1;
export const CHAT_TEXT_LINK_READS_PER_RESPONSE = Math.floor(
    (READS_PER_REQUEST - 2 * NAME_STYLE_FIXED_READS) / (1 + READS_PER_CHAT_LINKED_ENTRY / 2),
);
export const MENTION_CHECKS_PER_REQUEST = Math.floor(
    (READS_PER_VIEW - TEXT_LINK_READ_BUDGET) / READS_PER_MENTION_CHECK,
);
export const MENTION_PAGES_AT_MOST = Math.floor(MAX_CARDS_PER_REQUEST / MENTIONS_PER_PAGE);
export const PICKED_AT_MOST = MAX_CARDS_PER_REQUEST;
// Selection count: one read per excluded picked entry, then the walk.
export const SELECTION_WALK_STEPS = READS_PER_VIEW - PICKED_AT_MOST;

// Field numbers in a world's search index; WORLD_LABELS maps search syntax labels to them.
export const WORLD_FIELD = Object.freeze({
    key: 0,
    group: 1,
    title: 2,
    secondary: 3,
    text: 4,
    uid: 5,
    automationId: 6,
});

export const WORLD_LABELS = Object.freeze({
    key: [WORLD_FIELD.key],
    keys: [WORLD_FIELD.key],
    title: [WORLD_FIELD.title],
    text: [WORLD_FIELD.text],
    group: [WORLD_FIELD.group],
    secondary: [WORLD_FIELD.secondary],
});

export type { Named };

// Every view of the feature carries the name styles of the names it draws.
export type WithNameStyles<T> = T & { nameStyles: NameStyles };

export type RelationOnCard = {
    kind: string;
    kindName: string | null;
    targetKey: string | null;
    targetEntry: string;
    target: Named | null;
    targetDeleted: boolean;
    inUse: boolean;
    weak: boolean;
};

export type EntryCell = {
    cell: 'entry';
    occurrence: string;
    entry: string;
    entryKey: string;
    label: Named;
    // URL.
    picture: string | null;
    title: string | null;
    text: string;
    textCut: boolean;
    keys: string[];
    names: string[];
    relations: RelationOnCard[];
    groupingKindRelationsTargetingThis: number;
    alreadyOpenAbove: boolean;
    region: RegionCell[];
    cardSettings?: CardSettings;
};

export type DeletedEntryPlaceholderCell = {
    cell: 'deletedEntryPlaceholder';
    occurrence: string;
    entryKey: null;
    groupingKindRelationsTargetingThis: number;
    alreadyOpenAbove: boolean;
    region: RegionCell[];
};

// An entry whose content can't be read. `label` is null if that can't be read either.
export type DamagedEntryCell = {
    cell: 'damagedEntry';
    occurrence: string;
    entry: string;
    entryKey: string | null;
    label: Named | null;
    groupingKindRelationsTargetingThis: number;
    alreadyOpenAbove: boolean;
    region: RegionCell[];
};

export type OverflowTile = {
    cell: 'overflowTile';
    occurrence: string;
    groupingKindRelationsTargetingRegionEntryHidden: number;
};

export type RegionCell = EntryCell | DamagedEntryCell | DeletedEntryPlaceholderCell | OverflowTile;

export type StepLanding = { occurrence: string; topLevelRank: number };

export type RegionLayout = v.InferOutput<typeof regionLayout>;

export type OverviewLayout = v.InferOutput<typeof layout>;

export function sameLayout(one: OverviewLayout, other: OverviewLayout): boolean {
    return (
        one.cardTextCharacters === other.cardTextCharacters &&
        one.regionsByNestingLevel.length === other.regionsByNestingLevel.length &&
        one.regionsByNestingLevel.every(
            (level, at) =>
                level.columns === other.regionsByNestingLevel[at]?.columns &&
                level.rows === other.regionsByNestingLevel[at].rows,
        )
    );
}

// Top-level card. Its rank (index across the overview's pages) is implied by list order.
export type OverviewCell = EntryCell | DamagedEntryCell | DeletedEntryPlaceholderCell;

// One read's worth of top-level entries; page `k` holds ranks from `k * pageSize`.
export type OverviewPage = { firstRank: number; entries: OverviewCell[] };

// Top-level entries the tab has read, from the first: `pageCount` pages of `pageSize`, each streamed as its own part.
// Pages past `pageCount` are null or missing.
export type OverviewView = {
    book: string | null;
    groupBy: string | null;
    topLevelCount: number;
    pageSize: number;
    pageCount: number;
    pages: Record<string, OverviewPage | null>;
};

export type RelationKind = { id: string; name: string; mergingInto: string | null };

export type RelationKindsView = { book: string | null; kinds: RelationKind[] };

export type UnreachableLoop = { entry: string; kind: string; entries: string[] };

// `entry`'s relation of `kind` to `target` is the edge the loop check walked first; `entries` are the first
// ENTRIES_NAMED_PER_LOOP entries in the loop, `moreEntries` the count of the rest.
export type ReportedLoop = {
    entry: Named;
    kind: string;
    kindName: string | null;
    target: Named | null;
    entries: Named[];
    moreEntries: number;
};

export type ReportedLoops = { unreachableLoops: ReportedLoop[]; moreUnreachableLoops: number };

export type LoopsLeftByJobsView = { book: string | null } & ReportedLoops;

export type ChangedRelation = v.InferOutput<v.ObjectSchema<typeof relationNamed, undefined>>;

export type EntryAt = v.InferOutput<v.ObjectSchema<typeof entryNamed, undefined>>;

export type LastChangeView = {
    createdKind: { book: string; kind: string } | null;
    changedRelation: ChangedRelation | null;
    createdEntry: EntryAt | null;
    movedEntry: (EntryAt & { toBook: string; newEntry: string }) | null;
    markedTitleKeys: { book: string } | null;
} & ReportedLoops;

export type KeyOfEntry = { text: string; isName: boolean; alsoBringsUp: number };

export type Sentence = { before: string; mention: string; after: string };

// `cursor`: where the page was read (null: first); `next`: the following page's cursor (null: last). `lookedThrough`:
// entries scanned from the first page through this one. `stoppedForBound`: the page ended at MENTION_CHECKS_PER_REQUEST
// with more to scan, not because it was full or the world ended.
export type MentionsPage = {
    cursor: string | null;
    entries: { from: Named; picture: string | null; sentence: Sentence }[];
    next: string | null;
    lookedThrough: number;
    stoppedForBound: boolean;
};

// Consecutive pages from the requested cursor. One read scans at most MENTION_CHECKS_PER_REQUEST entries in total, so a
// run that hits the bound ends at a page with `stoppedForBound`.
export type MentionedIn = { pages: MentionsPage[] };

// A span of the entry's `text` naming another entry. `from`/`to` are UTF-16 offsets; links are sorted and never overlap.
// `linksComplete` is false when the read stopped at TEXT_LINK_READS_PER_REQUEST before checking every name, so words past
// that point may be unlinked names. `picture`: the linked entry's own picture.
export type TextLink = { entry: string; from: number; to: number; picture: string | null };

export const TRIGGERS = ['normal', 'continue', 'impersonate', 'swipe', 'regenerate', 'quiet'] as const;

const wholeNumber = v.pipe(v.number(), v.integer());
const atLeastZero = v.pipe(wholeNumber, v.minValue(0));
const finiteNumber = v.pipe(v.number(), v.finite());

export const entrySettingsFields = {
    keysecondary: v.array(v.string()),
    constant: v.boolean(),
    vectorized: v.boolean(),
    selective: v.boolean(),
    selectiveLogic: v.picklist([0, 1, 2, 3]),
    addMemo: v.boolean(),
    order: finiteNumber,
    position: v.picklist([0, 1, 2, 3, 4, 5, 6, 7]),
    disable: v.boolean(),
    ignoreBudget: v.boolean(),
    excludeRecursion: v.boolean(),
    preventRecursion: v.boolean(),
    matchPersonaDescription: v.boolean(),
    matchCharacterDescription: v.boolean(),
    matchCharacterPersonality: v.boolean(),
    matchCharacterDepthPrompt: v.boolean(),
    matchScenario: v.boolean(),
    matchCreatorNotes: v.boolean(),
    delayUntilRecursion: v.union([v.boolean(), atLeastZero]),
    probability: v.pipe(finiteNumber, v.minValue(0), v.maxValue(100)),
    useProbability: v.boolean(),
    depth: v.pipe(atLeastZero, v.maxValue(1000)),
    outletName: v.string(),
    group: v.string(),
    groupOverride: v.boolean(),
    groupWeight: v.pipe(wholeNumber, v.minValue(1), v.maxValue(10_000)),
    scanDepth: v.nullable(v.pipe(atLeastZero, v.maxValue(1000))),
    caseSensitive: v.nullable(v.boolean()),
    matchWholeWords: v.nullable(v.boolean()),
    useGroupScoring: v.nullable(v.boolean()),
    automationId: v.string(),
    role: v.picklist([0, 1, 2]),
    sticky: v.nullable(atLeastZero),
    cooldown: v.nullable(atLeastZero),
    delay: v.nullable(atLeastZero),
    triggers: v.array(v.picklist(TRIGGERS)),
    characterFilter: v.object({ isExclude: v.boolean(), names: v.array(v.string()), tags: v.array(v.string()) }),
};

export type EntrySettings = v.InferOutput<v.ObjectSchema<typeof entrySettingsFields, undefined>>;

// Another world the entry is in, where it is `entry`.
export type AlsoIn = { book: string; name: string; entry: string };

// `entry` is the entry in this world; `ownId` is the same in every world it is in.
export type OpenEntryView = EntryAt & {
    deleted: false;
    ownId: string;
    alsoIn: AlsoIn[];
    entryKey: string;
    version: EntryVersion;
    label: Named;
    picture: string | null;
    title: string | null;
    keys: KeyOfEntry[];
    text: string;
    links: TextLink[];
    linksComplete: boolean;
    relations: RelationOnCard[];
    settings: EntrySettings;
    settingsDifferFromDefaults: boolean;
    tokens: number | null;
    // Key of the tokenizer that counted `tokens`.
    tokensKey: string | null;
    characterFilter: CharacterFilterView;
    mentionedIn: MentionedIn;
};

// Upstream's filter names a character by its avatar file name without extension (`key`) and a tag by its key. `named`
// is null when this user has no such character or tag.
export type FilteredCharacter = { key: string; named: Named | null; picture: string | null };
export type FilteredTag = { key: string; named: Named | null };
export type CharacterFilterView = {
    exclude: boolean;
    characters: FilteredCharacter[];
    tags: FilteredTag[];
    more: number;
};

export type CharactersFoundView =
    | { query: string; characters: FilteredCharacter[]; tags: { key: string; named: Named }[] }
    | { query: null };

export type FilterItem = v.InferOutput<typeof filterItem>;

export type DeletedEntryView = EntryAt & { deleted: true; label: Named | null };

export type DamagedEntryView = EntryAt & { deleted: false; damaged: true; label: Named | null };

export type BacklinksSection = {
    kind: string;
    kindName: string | null;
    count: number;
    firstRank: number;
    entries: (EntryCell | DamagedEntryCell)[];
    stepLanding: StepLanding | null;
};

export type BacklinksView = (EntryAt & { sections: BacklinksSection[] }) | { book: null };

export type BacklinksViewport = v.InferOutput<typeof backlinksViewport>;

export type EntryView = OpenEntryView | DamagedEntryView | DeletedEntryView | { book: null };

// The first KEY_SUGGESTIONS_LIMIT of the world's keys starting with `typed`, in byte order. `keys`: how many of the
// world's keys have that text.
export type KeySuggestionsView =
    | { book: string; typed: string; suggestions: { text: string; keys: number }[] }
    | { book: null };

// Up to KEY_ENTRIES_LIMIT other entries of the open entry's world that have `key`.
export type KeyEntriesView = (EntryAt & { key: string; entries: Named[]; more: boolean }) | { book: null };

// `picture`: URL of the world's picture.
export type World = { id: string; name: string; entries: number; isGlobal: boolean; picture: string | null };

export type WorldsView = { worlds: World[] };

// `entries`: live entries with a non-name key matching their title's words. `example`: the first of them; null only while
// a job runs and none is left. `marked`: entries the suggestion marked, which Undo reverts.
export type NameSuggestion = {
    entries: number;
    example: Named | null;
    running: 'marking' | 'undoing' | null;
    marked: number;
};

// `inCurrentChat`: a reply in the tab's chat reads this world.
export type OpenWorldView = World & {
    nameSuggestion: NameSuggestion | null;
    description: string;
    descriptionTokens: number | null;
    descriptionTokensKey: string | null;
    inCurrentChat: boolean;
};

export type WorldView = OpenWorldView | { id: null };

// Hover card of an entry: metadata, body and the first CARD_RELATIONS_LIMIT relations. `triggeredBy`: keys that
// activated the entry for the requested reply, in activation order; null when no reply was requested or the entry
// wasn't activated for it.
export type HoverCard = EntryAt & {
    title: string | null;
    keys: KeyOfEntry[];
    settings: EntrySettings | null;
    label: Named;
    picture: string | null;
    relations: RelationOnCard[];
    moreRelations: number;
    text: string;
    textCut: boolean;
    triggeredBy: string[] | null;
};

export type CardRequest = { entries: EntryAt[]; reply: string | null };

// Cards of the still-existing entries `cardRequest` names, in its order. `cardRequest` null: nothing requested.
export type CardView = { cardRequest: CardRequest | null; cards: HoverCard[] };

export type ExportedWorld = { fileName: string; json: string };

export type Depth = v.InferOutput<typeof depth>;

export type Chip = v.InferOutput<typeof chip>;

// An edit names the entry version it was made against.
export type EntryVersion = v.InferOutput<typeof entryVersion>;

// An edit that can't merge with another tab's changes since its version. `version`: the entry's current version.
// `fields`: each field both sides changed (path in the entry, e.g. `content` or `characterFilter.isExclude`) with both
// values. For text fields, `merged` interleaves both texts and `diff` runs word by word from mine to theirs.
export type EntryConflict = {
    book: string;
    entry: string;
    version: EntryVersion;
    fields: ConflictField[];
};
export type ConflictField = {
    field: string;
    mine: unknown;
    theirs: unknown;
    merged: string | null;
    diff: DiffRun[] | null;
};
export type DiffRun = { text: string; in: 'both' | 'mine' | 'theirs' };
export type ConflictNotice = { conflict: EntryConflict };

// Activation summary on a card or row. `status`: from upstream's `constant` and `disable`. `chance`: null when it always
// fires. `tokens`: null unless the view's rows show tokens.
export type CardSettings = {
    version: EntryVersion;
    status: 'always' | 'keyword' | 'found' | 'never';
    keysecondary: string[];
    selectiveLogic: EntrySettings['selectiveLogic'];
    position: EntrySettings['position'];
    depth: number;
    order: number;
    chance: number | null;
    tokens: number | null;
};

export const ROW_FIELDS = [
    'relations',
    'names',
    'triggers',
    'status',
    'position',
    'order',
    'chance',
    'tokens',
] as const;
export type RowField = (typeof ROW_FIELDS)[number];

// A board or grid column/row: entries with a relation of `kind` to a given target, to any target, or to none.
export type AxisItem = v.InferOutput<typeof axisItem>;

// `world`: the world's own order; otherwise a field, ties broken by order (highest first), then uid. Field sorts read
// the world ungrouped.
export const SORTS = ['world', 'title', 'depth', 'order', 'uid', 'probability', 'priority'] as const;
export type SortBy = (typeof SORTS)[number];
export type ViewSort = v.InferOutput<typeof viewSort>;
export const WORLD_SORT: ViewSort = { by: 'world', descending: false };

// Targets are entity ids; the world file stores the author's views with targets as entry uids.
export type SavedView = {
    id: string;
    name: string;
    groupBy: string | null;
    sort: ViewSort;
    drawing: v.InferOutput<typeof drawing>;
    fields: RowField[];
    query: string;
    chips: Chip[];
    columns: AxisItem[];
    rows: AxisItem[];
};

export type ViewShape = 'cards' | 'rows' | 'board' | 'grid';

export const shapeOf = (view: Pick<SavedView, 'drawing' | 'columns' | 'rows'>): ViewShape =>
    view.columns.length > 0 && view.rows.length > 0
        ? 'grid'
        : view.columns.length > 0 || view.rows.length > 0
          ? 'board'
          : view.drawing;

// Card in a board or grid cell, nested in the regions of the grouping relation's targets. `inCell` is false for a region
// head drawn only to hold members that are in the cell.
export type ReadableCellCard = Omit<EntryCell, 'region'> & { inCell: boolean; region: CellCard[] };
export type CellCard = ReadableCellCard | (Omit<DamagedEntryCell, 'region'> & { inCell: boolean; region: CellCard[] });

// `count` stops at CELL_COUNT_LIMIT or when the request's reads run out; `capped`: there may be more. `drops`: the item is
// a relation to one entry, so a card dropped in its column or row gains that relation.
export type AxisHeader = {
    item: AxisItem;
    kindName: string | null;
    target: Named | null;
    targetDeleted: boolean;
    count: number;
    capped: boolean;
    drops: boolean;
};

// `column`/`row` index the view's columns and rows; null when the view has no items on that axis.
export type AxisCell = {
    column: number | null;
    row: number | null;
    entries: CellCard[];
    count: number;
    capped: boolean;
    more: boolean;
};

export type AxesView = { book: string; columns: AxisHeader[]; rows: AxisHeader[]; cells: AxisCell[] } | { book: null };

// `own`: the reader's own view. `changed`: the reader has a changed copy of the world's view.
export type ViewTab = { id: string; name: string; shape: ViewShape; own: boolean; changed: boolean };

// `currentView`: as the tab draws it. `unsaved`: it differs from the reader's saved version.
export type ViewsView =
    | { book: string; tabs: ViewTab[]; current: string | null; currentView: SavedView | null; unsaved: boolean }
    | { book: null };

export type ResolvedChip = {
    kind: string;
    kindName: string | null;
    target: Named;
    targetDeleted: boolean;
    depth: Depth;
};

export type ResultsPage = {
    cursor: string | null;
    entries: (EntryCell | DamagedEntryCell)[];
    next: string | null;
};

// `generation` counts filters set, so the page can tell a new filter from the shown one. `pages`: the requested run, as
// in MentionedIn.
export type ResultsView =
    | { book: string; generation: number; filter: { query: string; chips: ResolvedChip[] }; pages: ResultsPage[] }
    | { book: null };

// Target search result; `relations` let the page show where the entry sits.
export type FoundEntry = { label: Named; picture: string | null; relations: RelationOnCard[] };

export type FoundView = { book: string; query: string; entries: FoundEntry[]; next: string | null } | { book: null };

// `none`: exactly the entries in `except` are selected. `matching`: everything the shown filter (or the whole world)
// matches, minus `except`. `matching` counts the selection up to SELECTION_COUNT_LIMIT (`matchingCapped`: may be more);
// null under `none`.
export type SelectionView =
    | {
          book: string;
          base: 'none' | 'matching';
          except: string[];
          matching: number | null;
          matchingCapped: boolean;
      }
    | { book: null };

export type RelationTo = v.InferOutput<typeof relationTo>;

// Entries were deleted or taken out of the world. `set`: passed to undoDelete. `one`: the entry's label when it was one.
export type Deleted = { deleted: { book: string; set: string; one: Named | null } };

export type EditScope = 'everywhere' | 'here';

export type EntryUndo = v.InferOutput<typeof entryUndo>;

// An entry was edited; passed to undoEdit.
export type Edited = { undo: EntryUndo };

// Where an entry was before it was moved to another world, and the id it was taken out under; null if it stayed there.
export type MovedFrom = v.InferOutput<typeof movedFrom>;

// An entry was put in world `book`, where it is `entry`; passed to undoPutIn.
export type PutIn = { putIn: { book: string; entry: string; from: MovedFrom } };

export type BulkAction = v.InferOutput<typeof bulkAction>;

export type BulkJob = { job: string; action: BulkAction; target: Named | null; done: number };

export type BulkJobsView = { book: string; jobs: BulkJob[] } | { book: null };

export function cardsPerTopLevelEntry(levels: RegionLayout[]): number {
    let cards = 1;
    let atLevel = 1;
    for (const { columns, rows } of levels) {
        atLevel *= columns * rows;
        cards += atLevel;
        if (cards > MAX_CARDS_PER_REQUEST) return Infinity;
    }
    return cards;
}

export function requestFitsBudget(topLevelEntries: number, layout: OverviewLayout): boolean {
    if (topLevelEntries === 0) return true;
    return topLevelEntries * cardsPerTopLevelEntry(layout.regionsByNestingLevel) <= MAX_CARDS_PER_REQUEST;
}

// Top-level entries per read under `layout`, assuming every region is full.
export function topLevelPerRequest(layout: OverviewLayout): number {
    return Math.max(1, Math.floor(MAX_CARDS_PER_REQUEST / cardsPerTopLevelEntry(layout.regionsByNestingLevel)));
}

export function stepFitsTheBudget(topLevelEntriesCrossed: number, layout: OverviewLayout): boolean {
    return topLevelEntriesCrossed * cardsPerTopLevelEntry(layout.regionsByNestingLevel) <= STEP_CARDS_AT_MOST;
}

const entityId = v.pipe(v.string(), v.regex(/^\d+$/));
const kindId = v.pipe(v.string(), v.regex(/^[1-9]\d{0,15}$/));
const occurrenceKey = v.pipe(v.string(), v.regex(/^\d+(\/\d+)*(\/\+)?$/));
const backlinksOccurrenceKey = v.pipe(v.string(), v.regex(/^\d+@\d+(\/\d+)+(\/\+)?$/));
const topLevelRank = v.pipe(v.number(), v.integer(), v.minValue(0));
const positiveWholeNumber = v.pipe(v.number(), v.integer(), v.minValue(1));
const kindName = v.pipe(v.string(), v.trim(), v.minLength(1));
const loopCheckLimit = v.pipe(positiveWholeNumber, v.maxValue(LOOP_CHECK_VISITS_PER_WRITE));

const regionLayout = v.object({ columns: positiveWholeNumber, rows: positiveWholeNumber });
export const layout = v.object({
    regionsByNestingLevel: v.array(regionLayout),
    cardTextCharacters: v.pipe(v.number(), v.integer(), v.minValue(0)),
});

const rangeFields = { firstRank: topLevelRank, endRank: topLevelRank };
type Range = v.InferOutput<v.ObjectSchema<typeof rangeFields, undefined>>;
const rangeRunsForward = <T extends Range>(range: T) => range.endRank >= range.firstRank;
const RANGE_ERROR = 'The range must end after it starts.';
export const CARD_LIMIT_ERROR = `Too many cards (max ${MAX_CARDS_PER_REQUEST}). Show fewer entries, levels, columns or rows.`;

const betweenMembers = { after: v.nullable(entityId), before: v.nullable(entityId) };
const relationNamed = { book: entityId, entry: entityId, kind: kindId, target: entityId };

const entryNamed = { book: entityId, entry: entityId };
const entryVersion = v.pipe(v.string(), v.regex(/^\d{1,20}$/));
// An entry can be in several worlds. `here`: this world gets an entry of its own with the edit; the others keep theirs.
const inScope = { scope: v.optional(v.picklist(['everywhere', 'here']), 'everywhere') };
const editedEntry = { ...entryNamed, version: entryVersion, ...inScope };
// Two versions of the entry, or, for an edit made only here, the entry the world had and the one it got.
const entryUndo = v.union([
    v.strictObject({ before: entryVersion, after: entryVersion }),
    v.strictObject({ was: entityId, copy: entityId, after: entryVersion }),
]);
const movedFrom = v.nullable(v.strictObject({ book: entityId, set: entryVersion }));
const worldName = v.pipe(v.string(), v.trim(), v.minLength(1, 'Enter a world name.'));
const fitsOneEntry = <T extends { layout: OverviewLayout }>(overviewRequest: T) =>
    requestFitsBudget(1, overviewRequest.layout);
// `ahead`: top-level entries to read up front, enough to fill a few screens.
const visibleOverview = v.pipe(
    v.strictObject({ layout, ahead: positiveWholeNumber }),
    v.check(fitsOneEntry, CARD_LIMIT_ERROR),
);
const opensWorld = { overview: visibleOverview };
const backlinksViewport = v.pipe(
    v.object({ endRank: topLevelRank, layout }),
    v.check(
        <T extends { endRank: number; layout: OverviewLayout }>(range: T) =>
            requestFitsBudget(range.endRank, range.layout),
        CARD_LIMIT_ERROR,
    ),
);
// Every destination takes the same `overview` and `backlinks` viewport.
const navigationTarget = v.variant('kind', [
    v.pipe(
        v.object({
            kind: v.literal('world'),
            book: v.nullable(entityId),
            groupBy: v.optional(v.nullable(kindId)),
            around: v.optional(v.nullable(occurrenceKey), null),
        }),
        v.check(
            (target) => target.book !== null || ((target.groupBy ?? null) === null && target.around === null),
            'Open a world first.',
        ),
    ),
    v.object({
        kind: v.literal('named'),
        world: v.pipe(v.string(), v.minLength(1)),
        uid: v.nullable(v.pipe(wholeNumber, v.minValue(0))),
    }),
    v.object({ kind: v.literal('at'), book: entityId, entry: v.nullable(entityId) }),
    v.object({ kind: v.literal('character'), character: entityId }),
    v.object({ kind: v.literal('entry'), entry: entityId }),
    v.object({ kind: v.literal('back') }),
]);
export type NavigationTarget = v.InferOutput<typeof navigationTarget>;
const navigation = v.strictObject({ to: navigationTarget, overview: visibleOverview, backlinks: backlinksViewport });

const keyText = v.pipe(v.string(), v.trim(), v.minLength(1));
const keyAs = v.picklist(['name', 'trigger']);
const cursor = v.pipe(v.string(), v.minLength(1));
const depth = v.picklist(['directly', 'anyDepth']);
export const chip = v.object({ kind: kindId, target: entityId, depth });
export const rowField = v.picklist(ROW_FIELDS);
export const axisItem = v.object({
    kind: kindId,
    is: v.union([v.object({ target: entityId, depth }), v.picklist(['any', 'none'])]),
});
const axis = v.pipe(v.array(axisItem), v.maxLength(AXIS_ITEMS_AT_MOST));
const cellAt = v.object({
    column: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
    row: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
});
const viewId = v.pipe(v.string(), v.regex(/^[a-z0-9-]{1,40}$/));
const viewName = v.pipe(v.string(), v.trim(), v.minLength(1, 'Enter a view name.'), v.maxLength(80));
export const viewSort = v.strictObject({ by: v.picklist(SORTS), descending: v.boolean() });
export const drawing = v.picklist(['cards', 'rows']);
const viewChangeFields = v.partial(
    v.strictObject({
        groupBy: v.nullable(kindId),
        sort: viewSort,
        drawing,
        fields: v.pipe(v.array(rowField), v.maxLength(ROW_FIELDS.length)),
        columns: axis,
        rows: axis,
    }),
);
export type ViewChange = v.InferOutput<typeof viewChangeFields>;
const viewChange = v.pipe(
    viewChangeFields,
    v.check((fields: ViewChange) => Object.keys(fields).length > 0, 'Nothing to change.'),
);
const settingsChange = v.pipe(
    v.partial(v.omit(v.strictObject(entrySettingsFields), ['characterFilter'])),
    v.check((fields: object) => Object.keys(fields).length > 0, 'Nothing to change.'),
);
const relationTo = v.object({ kind: kindId, target: entityId });
const filterKey = v.pipe(v.string(), v.minLength(1), v.maxLength(512));
const filterItem = v.union([v.strictObject({ character: filterKey }), v.strictObject({ tag: filterKey })]);
const bulkAction = v.union([
    v.strictObject({ delete: v.literal(true) }),
    v.strictObject({ takeOut: v.literal(true) }),
    v.strictObject({ set: settingsChange, ...inScope }),
    v.strictObject({ moveTo: relationTo }),
    v.strictObject({ alsoPutIn: relationTo }),
    v.strictObject({ moveToWorld: entityId }),
    v.strictObject({ putIn: entityId }),
    v.strictObject({ fillTitles: v.literal(true), ...inScope }),
]);

export const actions = {
    // Navigation is explicit; viewport updates never select a world or clear navigation state.
    'worldbuilding.navigate': navigation,
    'worldbuilding.setViewport': visibleOverview,
    'worldbuilding.showRelationKinds': v.object({ book: entityId }),
    'worldbuilding.createRelationKind': v.object({ book: entityId, name: kindName }),
    'worldbuilding.renameRelationKind': v.object({ book: entityId, kind: kindId, name: kindName }),
    'worldbuilding.deleteRelationKind': v.object({ book: entityId, kind: kindId }),
    'worldbuilding.mergeRelationKind': v.object({ book: entityId, kind: kindId, into: kindId }),
    'worldbuilding.addRelation': v.object({ ...relationNamed, ...betweenMembers, weak: v.boolean(), loopCheckLimit }),
    'worldbuilding.moveRelation': v.object({
        ...relationNamed,
        newTarget: entityId,
        ...betweenMembers,
        loopCheckLimit,
    }),
    'worldbuilding.removeRelation': v.object({ ...relationNamed, loopCheckLimit }),
    'worldbuilding.setRelationWeak': v.object({ ...relationNamed, weak: v.boolean(), loopCheckLimit }),
    'worldbuilding.showBacklinksRange': v.pipe(
        v.object({ kind: kindId, ...rangeFields }),
        v.check(rangeRunsForward, RANGE_ERROR),
    ),
    'worldbuilding.stepBacklinks': v.union([
        v.object({ kind: kindId, from: v.nullable(backlinksOccurrenceKey), by: v.pipe(v.number(), v.integer()) }),
        v.object({ kind: kindId, from: backlinksOccurrenceKey, to: v.picklist(['parent', 'firstChild']) }),
    ]),
    'worldbuilding.showMentions': v.object({
        from: v.nullable(cursor),
        pages: v.pipe(positiveWholeNumber, v.maxValue(MENTION_PAGES_AT_MOST)),
    }),
    'worldbuilding.setEntryText': v.object({ ...editedEntry, text: v.string() }),
    'worldbuilding.setEntryTitle': v.object({ ...editedEntry, title: v.string() }),
    // `version` null: apply to the entry as it is (the caller hasn't read it).
    'worldbuilding.addKeys': v.object({
        ...entryNamed,
        version: v.nullable(entryVersion),
        ...inScope,
        keys: v.pipe(v.array(keyText), v.minLength(1)),
        as: keyAs,
    }),
    'worldbuilding.renameKey': v.object({ ...editedEntry, key: keyText, to: keyText }),
    'worldbuilding.setKeyAs': v.object({ ...editedEntry, key: keyText, as: keyAs }),
    'worldbuilding.removeKey': v.object({ ...editedEntry, key: keyText }),
    'worldbuilding.showKeyEntries': v.object({ ...entryNamed, key: keyText }),
    'worldbuilding.suggestKeys': v.object({ book: entityId, typed: v.string() }),
    'worldbuilding.setEntrySettings': v.object({ ...editedEntry, fields: settingsChange }),
    'worldbuilding.changeCharacterFilter': v.object({
        ...editedEntry,
        change: v.union([
            v.strictObject({ exclude: v.boolean() }),
            v.strictObject({ add: filterItem }),
            v.strictObject({ remove: filterItem }),
        ]),
    }),
    // `undo`: from the edit's `Edited` answer.
    'worldbuilding.undoEdit': v.object({ ...entryNamed, undo: entryUndo }),
    'worldbuilding.findCharacters': v.object({ query: v.string() }),
    'worldbuilding.createEntry': v.object({
        book: entityId,
        after: v.nullable(entityId),
        name: v.nullable(keyText),
        relation: v.nullable(relationTo),
        open: v.nullable(v.object({ backlinks: backlinksViewport })),
        loopCheckLimit,
    }),
    // Deletes the entry in every world it is in.
    'worldbuilding.deleteEntry': v.object(entryNamed),
    // An entry that is in no other world is deleted by this.
    'worldbuilding.takeOutEntry': v.object(entryNamed),
    'worldbuilding.restoreEntry': v.object(entryNamed),
    'worldbuilding.moveEntryToWorld': v.object({ ...entryNamed, toBook: entityId }),
    // Puts the same entry in another world too.
    'worldbuilding.putEntryInWorld': v.object({ ...entryNamed, toBook: entityId }),
    // The fields of a `PutIn` answer.
    'worldbuilding.undoPutIn': v.object({ ...entryNamed, from: movedFrom }),
    'worldbuilding.duplicateEntry': v.object({ ...entryNamed, loopCheckLimit }),
    // Moves the entry in the world's own order to right after `after`, or first when null.
    'worldbuilding.placeInWorldOrder': v.object({ ...entryNamed, after: v.nullable(entityId) }),
    // Renumbers every entry's order by its place in the shown view's sort (see applySortAsOrder in the server).
    'worldbuilding.applySortAsOrder': v.object({
        book: entityId,
        start: v.pipe(wholeNumber, v.minValue(0)),
        step: v.pipe(wholeNumber, v.minValue(1)),
        ascending: v.boolean(),
        ...inScope,
    }),
    'worldbuilding.openWorlds': v.object({}),
    // `reply`: a stored reply of the tab's chat; its activation fills `triggeredBy`.
    'worldbuilding.showCard': v.object({
        entries: v.pipe(v.array(v.object(entryNamed)), v.minLength(1), v.maxLength(CARD_ENTRIES_AT_MOST)),
        reply: v.nullable(v.pipe(v.string(), v.minLength(1), v.maxLength(64))),
    }),
    'worldbuilding.setWorldDescription': v.object({ book: entityId, description: v.string() }),
    // The picture is the request's upload. `entry` null: the world's picture.
    'worldbuilding.setPicture': v.object({ book: entityId, entry: v.nullable(entityId), ...inScope }),
    'worldbuilding.removePicture': v.object({ book: entityId, entry: v.nullable(entityId), ...inScope }),
    'worldbuilding.createWorld': v.object({ name: worldName, ...opensWorld }),
    'worldbuilding.renameWorld': v.object({ book: entityId, name: worldName }),
    'worldbuilding.duplicateWorld': v.object({ book: entityId, ...opensWorld }),
    'worldbuilding.deleteWorld': v.object({ book: entityId }),
    'worldbuilding.restoreWorld': v.object({ book: entityId }),
    'worldbuilding.importWorld': v.object(opensWorld),
    'worldbuilding.exportWorld': v.object({ book: entityId }),
    'worldbuilding.setGlobal': v.object({
        changes: v.pipe(
            v.array(v.object({ book: entityId, isGlobal: v.boolean() })),
            v.minLength(1),
            v.maxLength(WORLDS_CHANGED_AT_MOST),
        ),
    }),
    'worldbuilding.markTitleKeysAsNames': v.object({ book: entityId }),
    'worldbuilding.declineNameSuggestion': v.object({ book: entityId }),
    'worldbuilding.undoMarkTitleKeysAsNames': v.object({ book: entityId }),
    'worldbuilding.setFilter': v.object({
        book: entityId,
        query: v.string(),
        chips: v.array(chip),
        pageSize: v.pipe(positiveWholeNumber, v.maxValue(MAX_CARDS_PER_REQUEST)),
    }),
    'worldbuilding.showResults': v.object({
        from: v.nullable(cursor),
        pages: v.pipe(positiveWholeNumber, v.maxValue(MAX_CARDS_PER_REQUEST)),
    }),
    'worldbuilding.findEntries': v.object({ book: entityId, query: v.string() }),
    'worldbuilding.select': v.object({
        book: entityId,
        entries: v.pipe(v.array(entityId), v.minLength(1), v.maxLength(PICKED_AT_MOST)),
        selected: v.boolean(),
    }),
    'worldbuilding.selectAllMatching': v.object({ book: entityId }),
    'worldbuilding.selectNone': v.object({ book: entityId }),
    'worldbuilding.bulk': v.object({ book: entityId, action: bulkAction, loopCheckLimit }),
    // `set`: the id from the delete's `Deleted` answer.
    'worldbuilding.undoDelete': v.object({ book: entityId, set: entryVersion }),
    // `view` null: no saved view, as for a world without views.
    'worldbuilding.showView': v.object({ book: entityId, view: v.nullable(viewId), overview: visibleOverview }),
    // Changes the shown view for this tab only, until saved or discarded.
    'worldbuilding.changeView': v.object({ book: entityId, change: viewChange, overview: visibleOverview }),
    'worldbuilding.saveView': v.object({ book: entityId }),
    'worldbuilding.discardView': v.object({ book: entityId, overview: visibleOverview }),
    // Drops the reader's changed copy of the world's view.
    'worldbuilding.resetView': v.object({ book: entityId, overview: visibleOverview }),
    // Adds a reader-owned view, copied from the shown view.
    'worldbuilding.addView': v.object({ book: entityId, overview: visibleOverview }),
    // A reader-owned view is renamed/deleted directly; a world's view is renamed/deleted in the world, along with the
    // reader's changed copy.
    'worldbuilding.renameView': v.object({ book: entityId, view: viewId, name: viewName }),
    'worldbuilding.deleteView': v.object({ book: entityId, view: viewId, overview: visibleOverview }),
    'worldbuilding.showMoreInCell': v.object({ book: entityId, ...cellAt.entries }),
    // Drag between board/grid cells: changes the entry's relations on each axis it crossed.
    'worldbuilding.moveBetweenCells': v.object({
        book: entityId,
        entry: entityId,
        from: cellAt,
        to: cellAt,
        keepBoth: v.boolean(),
        ...betweenMembers,
        loopCheckLimit,
    }),
} satisfies ActionSchemas;
