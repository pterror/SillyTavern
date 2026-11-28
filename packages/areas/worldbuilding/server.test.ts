import * as v from 'valibot';
import { expect, test } from 'vite-plus/test';
import type { NameStyles, ResolvedNameStyle } from '@st/protocol/name-styles';
import { NAME_STYLE_FIXED_READS } from '@st/name-styles/protocol';

import {
    actions,
    AXES_VIEW,
    CELL_HEADS_ABOVE,
    cardsPerTopLevelEntry,
    topLevelPerRequest,
    ENTRY_VIEW,
    FOUND_PER_QUERY,
    CHARACTERS_FOUND_VIEW,
    FOUND_VIEW,
    KEY_ENTRIES_LIMIT,
    KEY_ENTRIES_VIEW,
    KEY_SUGGESTIONS_LIMIT,
    KEY_SUGGESTIONS_VIEW,
    LAST_CHANGE_VIEW,
    LOOP_CHECK_VISITS_PER_WRITE,
    LOOPS_LEFT_BY_JOBS_VIEW,
    MAX_CARDS_PER_REQUEST,
    MENTION_PAGES_AT_MOST,
    OVERVIEW_VIEW,
    entrySettingsFields,
    BACKLINKS_VIEW,
    CARD_LIMIT_ERROR,
    RELATION_KINDS_VIEW,
    RESULTS_VIEW,
    SELECTION_VIEW,
    BULK_JOBS_VIEW,
    PICKED_AT_MOST,
    READS_PER_CARD,
    READS_PER_RENDERED_CARD,
    READS_PER_NAME_STYLE,
    TEXT_LINK_READ_BUDGET,
    NAME_STYLE_READS_PER_PART,
    READS_PER_LABEL,
    READS_PER_LOOP_CHECK_VISIT,
    READS_PER_MENTION_CHECK,
    READS_PER_PICTURE,
    FILTER_ITEMS_LIMIT,
    READS_PER_REQUEST,
    READS_PER_ACTION,
    READS_PER_VIEW,
    STEP_CARDS_AT_MOST,
    READS_OF_BOUNDED_LABELS,
    MENTION_CHECKS_PER_REQUEST,
    SELECTION_WALK_STEPS,
    TEXT_LINK_READS_PER_REQUEST,
    WALK_STEPS_PER_REQUEST,
    WORLD_VIEW,
    WORLDS_VIEW,
    CARD_ENTRIES_AT_MOST,
    CARD_VIEW,
    VIEWS_VIEW,
} from './protocol.ts';
import type {
    KeyEntriesView,
    KeySuggestionsView,
    ViewSort,
    BulkAction,
    BulkJob,
    BulkJobsView,
    SelectionView,
    EntryCell,
    EntryView,
    CharactersFoundView,
    FoundView,
    ResultsView,
    LastChangeView,
    Named,
    OpenEntryView,
    LoopsLeftByJobsView,
    NameSuggestion,
    OverviewLayout,
    OverviewView,
    BacklinksSection,
    BacklinksView,
    RelationKindsView,
    ReportedLoop,
    World,
    WorldsView,
    WorldView,
    NavigationTarget,
    BacklinksViewport,
} from './protocol.ts';
import { rangeAround, worldbuildingArea } from './server.ts';
import type {
    EntryCreation,
    EntryEdit,
    EntryContent,
    Grouping,
    SessionSelection,
    OverviewQuery,
    OverviewStep,
    PagesRun,
    BacklinksQuery,
    Ports,
    RelationChange,
    ResultsQuery,
    CellsQuery,
    UserViews,
    StoredViews,
} from './server.ts';
import { patchOf } from '@st/server-ui';
import type { ActionContext, ActionResult, Upload, User } from '@st/server-ui';
import type { AxesView, CardView, CellCard, OverviewCell, SavedView, ViewsView } from './protocol.ts';

const NAME_STYLE: ResolvedNameStyle = {
    layers: { rest: [{ property: 'color', value: 'teal' }] },
    picture: { before: false, after: false, crop: null, image: null },
    note: null,
    fonts: [],
};
const user: User = { handle: 'u', directories: { root: '/u' } };

const NOTHING_CHANGED: LastChangeView = {
    createdKind: null,
    changedRelation: null,
    createdEntry: null,
    movedEntry: null,
    markedTitleKeys: null,
    unreachableLoops: [],
    moreUnreachableLoops: 0,
};

const named = (thing: string, text: string): Named => ({ thing, text, labelKind: 'name' });

const LOOP_OF_7: ReportedLoop = {
    entry: named('7', 'name 7'),
    kind: '1',
    kindName: 'in',
    target: named('8', 'name 8'),
    entries: [named('7', 'name 7'), named('8', 'name 8')],
    moreEntries: 0,
};

const PLACEMENT = v.parse(v.object(entrySettingsFields), {
    keysecondary: [],
    constant: false,
    vectorized: false,
    selective: true,
    selectiveLogic: 0,
    addMemo: false,
    order: 100,
    position: 0,
    disable: false,
    ignoreBudget: false,
    excludeRecursion: false,
    preventRecursion: false,
    matchPersonaDescription: false,
    matchCharacterDescription: false,
    matchCharacterPersonality: false,
    matchCharacterDepthPrompt: false,
    matchScenario: false,
    matchCreatorNotes: false,
    delayUntilRecursion: 0,
    probability: 100,
    useProbability: true,
    depth: 4,
    outletName: '',
    group: '',
    groupOverride: false,
    groupWeight: 100,
    scanDepth: null,
    caseSensitive: null,
    matchWholeWords: null,
    useGroupScoring: null,
    automationId: '',
    role: 0,
    sticky: null,
    cooldown: null,
    delay: null,
    triggers: [],
    characterFilter: { isExclude: false, names: [], tags: [] },
});

const NO_FILTER = { exclude: false, characters: [], tags: [], more: 0 };

const LAYOUT: OverviewLayout = { regionsByNestingLevel: [{ columns: 3, rows: 2 }], cardTextCharacters: 300 };
const PAGE = topLevelPerRequest(LAYOUT);

const card = (occurrence: string, topLevelRank: number): EntryCell & { topLevelRank: number } => ({
    cell: 'entry',
    occurrence,
    entry: occurrence,
    entryKey: occurrence,
    label: { thing: occurrence, text: '', labelKind: 'excerpt' },
    picture: null,
    title: null,
    text: '',
    textCut: false,
    keys: [],
    names: [],
    relations: [],
    groupingKindRelationsTargetingThis: 0,
    alreadyOpenAbove: false,
    region: [],
    topLevelRank,
});

// A card as the shown results draw it: with how it comes into the prompt, from the fake `readCardSettings`.
const resultCard = (rank: number): EntryCell => {
    const { topLevelRank: _, ...cell } = card(String(300 + rank), rank);
    return {
        ...cell,
        cardSettings: {
            version: '1',
            status: 'keyword',
            keysecondary: [],
            selectiveLogic: 0,
            position: 0,
            depth: 4,
            order: 300 + rank,
            chance: null,
            tokens: null,
        },
    };
};

const SOURCES_FROM = 1000;

const rankOf = (occurrence: string) => Number(occurrence.split('/')[1]) - SOURCES_FROM;

const source = (kind: string, entry: string, rank: number) => ({
    ...card(String(SOURCES_FROM + rank), rank),
    occurrence: `${kind}@${entry}/${SOURCES_FROM + rank}`,
});

const cardsOf = (layout: OverviewLayout) => cardsPerTopLevelEntry(layout.regionsByNestingLevel);
const crossedBy = (step: OverviewStep) => ('by' in step ? Math.abs(step.by) + 1 : 1);
const loopCheck = (limit: number) => limit * READS_PER_LOOP_CHECK_VISIT;

// Counts the reads each bounded port is asked for, at the most its bounds let it read: cards, steps, loop checks, mention
// checks, the names a text writes, walks and labels. What a world holds a count of (worlds, kinds, jobs, chips) isn't
// bounded and isn't counted.
type Costs = { [K in keyof Ports]?: (...args: Parameters<Ports[K]>) => number };

const READS_REQUESTED: Costs = {
    readWorld: () => READS_PER_LABEL,
    nameStylesOf: (_c, _v, things) => (things.length === 0 ? 0 : NAME_STYLE_FIXED_READS),
    readOverview: (_u, q) => (q.endRank - q.firstRank) * cardsOf(q.layout) * READS_PER_RENDERED_CARD,
    stepOverview: (_u, q) => crossedBy(q) * cardsOf(q.layout) * READS_PER_CARD,
    readBacklinks: (_u, q) => q.maxCards * READS_PER_RENDERED_CARD,
    stepBacklinks: (_u, q) => crossedBy(q) * cardsOf(q.layout) * READS_PER_CARD,
    labelEntries: (_u, _b, entries) => entries.length * READS_PER_LABEL,
    readResults: (_u, q) => q.pages * q.pageSize * READS_PER_RENDERED_CARD + q.walkSteps,
    readCells: (_u, q) =>
        q.cells.reduce(
            (reads, cell) => reads + cell.limit * (1 + CELL_HEADS_ABOVE) * READS_PER_RENDERED_CARD + q.walkSteps,
            0,
        ),
    findEntries: (_u, q) => q.limit * (READS_PER_RENDERED_CARD + READS_PER_PICTURE),
    // A character found reads its name and picture; a tag, its name.
    findCharacters: (_u, q) => q.limit * 3,
    readSelection: (_u, selection, walkSteps) => selection.except.length + walkSteps,
    // The first chunk walks in the engine's own share (WALK_STEPS_PER_REQUEST) before its loop check.
    startBulk: (_w, _s, _a, limit) => WALK_STEPS_PER_REQUEST + loopCheck(limit),
    changeRelations: (_w, _b, _c, limit) => loopCheck(limit),
    // Each entry the text names costs at least two of its reads, and its look and picture one more each.
    readEntry: (_u, _b, _e, entryRequest) =>
        entryRequest.textLinkReads +
        Math.ceil(entryRequest.textLinkReads / 2) * (READS_PER_NAME_STYLE + READS_PER_PICTURE) +
        entryRequest.mentionChecks * READS_PER_MENTION_CHECK +
        2 * FILTER_ITEMS_LIMIT,
    readKeyEntries: (_u, q) => q.limit * READS_PER_LABEL,
    readKeySuggestions: (_u, q) => q.limit,
    createEntry: (_w, _b, _c, limit) => loopCheck(limit),
    // These run the engine's loop check at its own limit.
    deleteEntry: () => loopCheck(LOOP_CHECK_VISITS_PER_WRITE),
    restoreEntry: () => loopCheck(LOOP_CHECK_VISITS_PER_WRITE),
    moveEntryToWorld: () => loopCheck(LOOP_CHECK_VISITS_PER_WRITE),
    copyEntryToWorld: () => 0,
    duplicateEntry: (_w, _b, _e, limit) => loopCheck(limit),
};

// Counts the reads each bounded port is asked for, at the most its bounds let it read: cards, steps, loop checks, mention
// checks, the names a text writes, walks and labels. What a world holds a count of (worlds, kinds, jobs, chips) isn't
// bounded and isn't counted.
function countingReads(ports: Ports, reads: { count: number }): Ports {
    type Port = (...args: unknown[]) => Promise<unknown>;
    const counted = Object.entries(ports as Record<string, Port>).map(([key, port]) => {
        const cost = READS_REQUESTED[key as keyof Ports] as ((...args: unknown[]) => number) | undefined;
        const countingPort: Port = (...args) => {
            reads.count += cost?.(...args) ?? 0;
            return port(...args);
        };
        return [key, countingPort];
    });
    return Object.fromEntries(counted) as Ports;
}

const cellCard = (entry: string, inCell: boolean): CellCard => ({
    cell: 'entry',
    occurrence: entry,
    entry,
    entryKey: entry,
    label: named(entry, `name ${entry}`),
    picture: null,
    title: null,
    text: '',
    textCut: false,
    keys: [],
    names: [],
    relations: [],
    groupingKindRelationsTargetingThis: 0,
    alreadyOpenAbove: false,
    inCell,
    region: [],
});

function world(
    count: number,
    { worlds: listed = ['1', '2'], results = 5 }: { worlds?: string[]; results?: number } = {},
) {
    const portCalls: {
        overview: OverviewQuery[];
        step: (Grouping & OverviewStep)[];
        changes: { book: string; change: RelationChange; loopCheckLimit: number; session: string }[];
        writes: number[];
        edits: { book: string; entry: string; edit: EntryEdit; session: string; version: string | null }[];
        restoredDeleted: { book: string; set: string; session: string }[];
        created: { book: string; creation: EntryCreation; loopCheckLimit: number }[];
        entryQueries: { book: string; entry: string; mentions: PagesRun }[];
        deleted: string[];
        restored: string[];
        moved: { entry: string; toBook: string }[];
        copied: { entry: string; toBook: string }[];
        duplicated: { entry: string; loopCheckLimit: number }[];
        renumbered: { book: string; sort: ViewSort; start: number; step: number; ascending: boolean }[];
        placed: { entry: string; after: string | null }[];
        opened: (string | null)[];
        imported: Upload[];
        backlinks: BacklinksQuery[];
        backlinksSteps: unknown[];
        results: ResultsQuery[];
        found: { book: string; query: string; limit: number }[];
        keyEntries: { book: string; entry: string; key: string; limit: number }[];
        suggestions: { book: string; typed: string; limit: number }[];
        nameSuggestion: [string, string][];
        selections: SessionSelection[];
        bulk: { selection: SessionSelection; action: BulkAction; loopCheckLimit: number; session: string }[];
        nameStyles: { view: string; session: string; things: string[] }[];
        pictures: { book: string; entry: string | null; file: string | null }[];
        cells: CellsQuery[];
    } = {
        cells: [],
        nameStyles: [],
        overview: [],
        step: [],
        changes: [],
        writes: [],
        edits: [],
        restoredDeleted: [],
        created: [],
        entryQueries: [],
        deleted: [],
        restored: [],
        moved: [],
        copied: [],
        duplicated: [],
        renumbered: [],
        placed: [],
        opened: [],
        imported: [],
        backlinks: [],
        backlinksSteps: [],
        results: [],
        found: [],
        keyEntries: [],
        suggestions: [],
        nameSuggestion: [],
        selections: [],
        bulk: [],
        pictures: [],
    };
    const bulkJobs: BulkJob[] = [];
    const suggestions = new Map<string, NameSuggestion | null>([
        [
            '1',
            {
                entries: 212,
                example: { thing: '7', text: 'Gerold Venn', labelKind: 'title' },
                running: null,
                marked: 0,
            },
        ],
    ]);
    const changeSuggestion = (
        book: string,
        change: string,
        to: (suggestion: NameSuggestion | null) => NameSuggestion | null | string,
    ) => {
        portCalls.nameSuggestion.push([change, book]);
        if (!worlds.has(book)) return 'missing' as const;
        const changed = to(suggestions.get(book) ?? null);
        if (typeof changed === 'string') return { rejected: changed };
        suggestions.set(book, changed);
        return 'ok' as const;
    };
    const worlds = new Map<string, World>(
        listed.map((id) => [
            id,
            { id, name: `World ${id}`, entries: id === '1' ? 2 : 0, isGlobal: false, picture: null },
        ]),
    );
    let lastOpened: string | null = null;
    let nextWorld = 10;
    const made = (name: string) => {
        if ([...worlds.values()].some((w) => w.name === name))
            return { rejected: `A world named "${name}" already exists.` };
        const id = String(nextWorld++);
        worlds.set(id, { id, name, entries: 0, isGlobal: false, picture: null });
        return { book: id };
    };
    const entries = new Map<string, { text: string; deleted: boolean; picture: string | null }>([
        ['7', { text: 'Ilse keeps the lamp.', deleted: false, picture: null }],
        ['8', { text: 'The Lantern House', deleted: false, picture: null }],
    ]);
    const descriptions = new Map<string, string>();
    // The own lorebook of the character `42`, which isn't among the worlds listed.
    const cardBook = { id: '5', name: "Rhea's notes", entries: 240, isGlobal: false, picture: null };
    let nextEntry = 50;
    // What mentions an entry: three pages, `p0` (read at null), `p1` and `p2`, each naming the entry `m<page>`.
    const mentionsPage = (at: number) => ({
        cursor: at === 0 ? null : `p${at}`,
        entries: [
            {
                from: named(`m${at}`, `name m${at}`),
                picture: null,
                sentence: { before: '', mention: 'Ilse', after: '.' },
            },
        ],
        next: at < 2 ? `p${at + 1}` : null,
        lookedThrough: at + 1,
        stoppedForBound: false,
    });
    const entryContent = (entry: string, { from, pages }: PagesRun): EntryContent => {
        const found = entries.get(entry);
        if (!found) return null;
        if (found.deleted) return { deleted: true };
        return {
            deleted: false,
            entryKey: entry,
            version: '1',
            label: named(entry, `name ${entry}`),
            picture: found.picture,
            title: null,
            keys: [{ text: `name ${entry}`, isName: true, alsoBringsUp: 0 }],
            text: found.text,
            links: entry === '7' ? [{ entry: '8', from: 0, to: 3, picture: null }] : [],
            linksComplete: true,
            relations: [],
            settings: PLACEMENT,
            settingsDifferFromDefaults: false,
            tokens: found.text.length,
            tokensKey: null,
            characterFilter: NO_FILTER,
            mentionedIn: {
                pages: Array.from({ length: pages }, (_, at) => at + (from === null ? 0 : Number(from.slice(1))))
                    .filter((at) => at <= 2)
                    .map(mentionsPage),
            },
        };
    };
    const kinds: { id: string; name: string; mergingInto: string | null }[] = [
        { id: '1', name: 'in', mergingInto: null },
    ];
    const backlinksOf = (entry: string) =>
        entry === '7'
            ? [
                  { kind: '1', sources: 500 },
                  { kind: '2', sources: 3 },
              ]
            : [];
    const storedViews = new Map<string, StoredViews>();
    const userViewsWrites: { book: string; userViews: UserViews; session: string }[] = [];
    const ports: Ports = {
        readViews: async (_u, book) =>
            worlds.has(book) ? (storedViews.get(book) ?? { world: [], userViews: { changed: {}, own: [] } }) : null,
        writeUserViews: async ({ session }, book, userViews) => {
            if (!worlds.has(book)) return 'missing';
            userViewsWrites.push({ book, userViews, session });
            storedViews.set(book, { world: storedViews.get(book)?.world ?? [], userViews });
            return 'ok';
        },
        changeWorldView: async ({ session }, book, id, change, userViews) => {
            if (!worlds.has(book)) return 'missing';
            const world = storedViews.get(book)?.world ?? [];
            if (!world.some((view) => view.id === id)) return 'no view';
            userViewsWrites.push({ book, userViews, session });
            storedViews.set(book, {
                world:
                    'deleted' in change
                        ? world.filter((view) => view.id !== id)
                        : world.map((view) => (view.id === id ? { ...view, name: change.name } : view)),
                userViews,
            });
            return 'ok';
        },
        readCells: async (_u, query) => {
            portCalls.cells.push(query);
            return query.cells.map((cell) => ({
                entries: cell.limit === 0 ? [] : [cellCard('7', cell.items.length === 2)],
                count: cell.items.length,
                capped: false,
                more: false,
            }));
        },
        readCardSettings: async (_u, _book, entries, tokens) =>
            entries.map((entry) => ({
                version: '1',
                status: 'keyword',
                keysecondary: [],
                selectiveLogic: 0,
                position: 0,
                depth: 4,
                order: Number(entry),
                chance: null,
                tokens: tokens ? 10 : null,
            })),
        nameStylesOf: async (context, view, things) => {
            portCalls.nameStyles.push({ view, session: context.session, things });
            return { styles: { s: NAME_STYLE }, things: Object.fromEntries(things.map((thing) => [thing, 's'])) };
        },
        readWorlds: async () => [...worlds.values()].sort((a, b) => a.name.localeCompare(b.name)),
        readWorld: async (_u, book) => {
            const found = book === cardBook.id ? cardBook : worlds.get(book);
            if (!found) return null;
            return {
                ...found,
                nameSuggestion: suggestions.get(book) ?? null,
                description: descriptions.get(book) ?? '',
                descriptionTokens: null,
                descriptionTokensKey: null,
                cameWith: book === cardBook.id ? named('42', 'Rhea') : null,
            };
        },
        chatReadsWorld: async (context, book) => context.chat?.tree === '9' && book === '1',
        characterBook: async (_u, character) => (character === '42' ? cardBook.id : null),
        worldNamed: async (_u, name) => [...worlds.values()].find((w) => w.name === name)?.id ?? null,
        entryOfUid: async (_u, book, uid) => (book === '1' && uid === 7 ? '7' : null),
        entryIn: async (_u, book, entry) => book === '1' && entries.get(entry)?.deleted === false,
        triggeredBy: async (context, reply, cardEntries) =>
            cardEntries.map(({ entry }) =>
                context.chat?.tree === '9' && reply === 'r1' && entry === '7' ? ['Ilse', 'ledger'] : null,
            ),
        setWorldDescription: async (_w, book, description) => {
            if (!worlds.has(book)) return 'missing';
            descriptions.set(book, description);
            return 'ok';
        },
        setPicture: async (_w, book, entry, file) => {
            portCalls.pictures.push({ book, entry, file: file?.name ?? null });
            const world = worlds.get(book);
            if (!world) return 'missing';
            if (file?.name.endsWith('.txt') === true)
                return { rejected: 'That file is no image: send a PNG, JPEG, WebP or GIF.' };
            const url = file === null ? null : `/stored-images/${file.name}`;
            if (entry === null) {
                world.picture = url;
                return 'ok';
            }
            const found = entries.get(entry);
            if (!found || found.deleted) return 'no entry';
            found.picture = url;
            return 'ok';
        },
        readCard: async (_u, book, entry) => {
            const found = entries.get(entry);
            if (book !== '1' || !found || found.deleted) return null;
            return {
                label: named(entry, `name ${entry}`),
                picture: found.picture,
                relations: [],
                moreRelations: 0,
                title: null,
                keys: [],
                settings: null,
                text: found.text,
                textCut: false,
            };
        },
        markTitleKeysAsNames: async (_w, book) =>
            changeSuggestion(book, 'mark', (suggestion) =>
                suggestion?.running === null
                    ? { ...suggestion, running: 'marking', marked: 1000, entries: suggestion.entries - 1000 }
                    : 'This world offers no names to mark.',
            ),
        declineNameSuggestion: async (_w, book) =>
            changeSuggestion(book, 'decline', (suggestion) =>
                suggestion?.running === null ? null : 'This world offers no names to mark.',
            ),
        undoMarkTitleKeysAsNames: async (_w, book) =>
            changeSuggestion(book, 'undo', (suggestion) =>
                suggestion?.running === 'marking'
                    ? { ...suggestion, running: 'undoing' }
                    : 'Nothing was marked to take back.',
            ),
        openWorld: async (_w, book) => {
            portCalls.opened.push(book);
            if (book === cardBook.id) return book;
            const opened =
                book ??
                (lastOpened !== null && worlds.has(lastOpened) ? lastOpened : null) ??
                [...worlds.keys()][0] ??
                null;
            if (opened === null || !worlds.has(opened)) return null;
            lastOpened = opened;
            return opened;
        },
        createWorld: async (_w, name) => made(name),
        renameWorld: async (_w, book, name) => {
            const found = worlds.get(book);
            if (!found) return 'missing';
            if ([...worlds.values()].some((w) => w.name === name && w.id !== book))
                return { rejected: `A world named "${name}" already exists.` };
            found.name = name;
            return 'ok';
        },
        duplicateWorld: async (_w, book) => {
            const found = worlds.get(book);
            return found ? made(`${found.name} (1)`) : 'missing';
        },
        deleteWorld: async (_w, book) => {
            const listed = await ports.readWorlds(user);
            const at = listed.findIndex((listedWorld) => listedWorld.id === book);
            if (!worlds.delete(book)) return 'missing';
            return { next: (listed[at + 1] ?? listed[at - 1])?.id ?? null };
        },
        importWorld: async (_w, file) => {
            portCalls.imported.push(file);
            return file.name.endsWith('.txt') ? { rejected: "This file isn't a world." } : made(file.name.slice(0, -5));
        },
        exportWorld: async (_u, book) => {
            const found = worlds.get(book);
            return found ? { fileName: `${found.name}.json`, json: '{"entries":{}}' } : null;
        },
        setGlobal: async (_w, changes) => {
            if (changes.some(({ book }) => !worlds.has(book))) return 'missing';
            for (const { book, isGlobal } of changes) (worlds.get(book) as { isGlobal: boolean }).isGlobal = isGlobal;
            return 'ok';
        },
        readOverview: async (_u, q) => {
            portCalls.overview.push(q);
            if (q.book !== '1') return null;
            const entries = [];
            for (let r = q.firstRank; r < Math.min(q.endRank, count); r++) entries.push(card(String(r + 100), r));
            return { topLevelCount: count, firstRank: q.firstRank, entries };
        },
        stepOverview: async (_u, { layout, ...q }) => {
            void layout;
            portCalls.step.push(q);
            if ('to' in q)
                return {
                    occurrence: q.from.includes('/') ? q.from.slice(0, q.from.lastIndexOf('/')) : q.from,
                    topLevelRank: 0,
                };
            const at = q.from === null ? (q.by > 0 ? -1 : count) : Number(q.from.split('/')[0]) - 100;
            const rank = Math.max(0, Math.min(count - 1, at + q.by));
            return count === 0 || (q.from !== null && (at < 0 || at >= count))
                ? null
                : { occurrence: String(rank + 100), topLevelRank: rank };
        },
        readBacklinks: async (_u, q) => {
            portCalls.backlinks.push(q);
            const found = entries.get(q.entry);
            if (q.book !== '1' || !found || found.deleted) return null;
            return backlinksOf(q.entry).map(({ kind, sources }): BacklinksSection => {
                const loadedRange = q.loadedRanges.find((range) => range.kind === kind);
                const [firstRank, endRank] = loadedRange
                    ? [loadedRange.firstRank, loadedRange.endRank]
                    : [0, q.endRank];
                const pointingEntries = [];
                for (let r = firstRank; r < Math.min(endRank, sources); r++)
                    pointingEntries.push(source(kind, q.entry, r));
                const landed = loadedRange?.stepLandedOn ?? null;
                return {
                    kind,
                    kindName: kinds.find((listed) => listed.id === kind)?.name ?? null,
                    count: sources,
                    firstRank,
                    entries: pointingEntries,
                    stepLanding: landed === null ? null : { occurrence: landed, topLevelRank: rankOf(landed) },
                };
            });
        },
        stepBacklinks: async (_u, { layout, ...q }) => {
            void layout;
            portCalls.backlinksSteps.push(q);
            const sources = backlinksOf(q.entry).find((listed) => listed.kind === q.kind)?.sources ?? 0;
            const at = q.from === null ? ('by' in q && q.by < 0 ? sources : -1) : rankOf(q.from);
            if (q.from !== null && (!q.from.startsWith(`${q.kind}@${q.entry}/`) || at < 0 || at >= sources)) {
                return null;
            }
            const rank = 'by' in q ? Math.max(0, Math.min(sources - 1, at + q.by)) : at;
            return { occurrence: source(q.kind, q.entry, rank).occurrence, topLevelRank: rank };
        },
        readRelationKinds: async (_u, book) => (book === '1' ? kinds : null),
        labelEntries: async (_u, book, listed) =>
            listed.map((entry) => {
                const found = entries.get(entry);
                return book === '1' && found && !found.deleted ? named(entry, `name ${entry}`) : null;
            }),
        readResults: async (_u, q) => {
            portCalls.results.push(q);
            return {
                chips: q.chips.map(({ kind, target }) => ({
                    kindName: kinds.find((listed) => listed.id === kind)?.name ?? null,
                    target: entries.get(target)?.deleted === false ? named(target, `name ${target}`) : null,
                })),
                pages: (() => {
                    const pages = [];
                    let cursor = q.from;
                    while (pages.length < q.pages) {
                        const at = cursor === null ? 0 : Number(cursor.slice(1));
                        const entries = [];
                        for (let r = at; r < Math.min(at + q.pageSize, results); r++) entries.push(resultCard(r));
                        const next = at + q.pageSize < results ? `c${at + q.pageSize}` : null;
                        pages.push({ cursor, entries, next });
                        if (next === null) break;
                        cursor = next;
                    }
                    return pages;
                })(),
            };
        },
        findCharacters: async (_u, { query }) => ({
            characters: query === 'wr' ? [{ key: 'Wren', named: named('40', 'Wren'), picture: null }] : [],
            tags: [],
        }),
        findEntries: async (_u, q) => {
            portCalls.found.push(q);
            return {
                entries: q.query === '' ? [] : [{ label: named('7', 'name 7'), picture: null, relations: [] }],
                next: null,
            };
        },
        readLoopsLeftByJobs: async (_u, book) => (book === '1' ? [{ entry: '7', kind: '1', entries: ['7', '8'] }] : []),
        readSelection: async (_u, selection) => {
            portCalls.selections.push(selection);
            if (selection.book !== '1') return null;
            if (selection.base === 'none') {
                const except = selection.except.filter((entry) => entries.get(entry)?.deleted === false);
                return { except, matching: null, matchingCapped: false };
            }
            const matched = selection.filter === null ? 1500 : results;
            const selected = matched - selection.except.length;
            return { except: selection.except, matching: Math.min(selected, 1000), matchingCapped: selected > 1000 };
        },
        startBulk: async ({ session }, selection, action, loopCheckLimit) => {
            portCalls.bulk.push({ selection, action, loopCheckLimit, session });
            if (selection.book !== '1') return 'missing';
            if ('moveTo' in action && action.moveTo.target === '999') {
                return { rejected: "The target isn't an entry of this world." };
            }
            bulkJobs.push({ job: String(bulkJobs.length + 1), action, target: null, done: 1000 });
            if ('delete' in action)
                return { unreachableLoops: [], deleted: { set: String(100 + bulkJobs.length), one: null } };
            return { unreachableLoops: 'moveTo' in action ? [{ entry: '7', kind: '1', entries: ['7', '8'] }] : [] };
        },
        restoreDeleted: async ({ session }, book, set) => {
            portCalls.restoredDeleted.push({ book, set, session });
            return {
                restored: portCalls.restoredDeleted.filter((one) => one.set === set).length === 1 ? 2 : 0,
                unreachableLoops: [],
            };
        },
        readBulkJobs: async (_u, book) => (book === '1' ? bulkJobs : null),
        createRelationKind: async (_w, book, name) => {
            if (book !== '1') return null;
            kinds.push({ id: String(kinds.length + 1), name, mergingInto: null });
            return String(kinds.length);
        },
        renameRelationKind: async (_w, _b, kind, name) => {
            const found = kinds.find((existing) => existing.id === kind);
            if (!found) return 'no kind';
            found.name = name;
            return 'ok';
        },
        deleteRelationKind: async (_w, _b, kind) => {
            if (kind === '1') return 'in use';
            const at = kinds.findIndex((existing) => existing.id === kind);
            if (at === -1) return 'no kind';
            kinds.splice(at, 1);
            return 'ok';
        },
        mergeRelationKind: async (_w, _b, kind, into) => {
            if (kind === into) return 'same kind';
            const merged = kinds.find((existing) => existing.id === kind);
            if (!merged || !kinds.some((existing) => existing.id === into)) return 'no kind';
            if (merged.mergingInto !== null) return 'being merged';
            merged.mergingInto = into;
            return 'ok';
        },
        readEntry: async (_u, book, entry, { mentions }) => {
            portCalls.entryQueries.push({ book, entry, mentions });
            return book === '1' ? entryContent(entry, mentions) : null;
        },
        readKeyEntries: async (_u, { book, entry, key, limit }) => {
            portCalls.keyEntries.push({ book, entry, key, limit });
            if (book !== '1') return null;
            return { entries: key === 'Ilse' ? [named('8', 'name 8')] : [], more: false };
        },
        readKeySuggestions: async (_u, { book, typed, limit }) => {
            portCalls.suggestions.push({ book, typed, limit });
            if (book !== '1') return null;
            return typed.startsWith('la') ? [{ text: 'lamp', keys: 2 }] : [];
        },
        editEntry: async ({ session }, book, entry, edit, version) => {
            portCalls.edits.push({ book, entry, edit, session, version });
            if (book !== '1') return 'missing';
            if (version === '0')
                return {
                    conflict: {
                        book,
                        entry,
                        version: '2',
                        fields: [{ field: 'depth', mine: 1, theirs: 2, merged: null, diff: null }],
                    },
                };
            const found = entries.get(entry);
            if (!found || found.deleted) return 'no entry';
            if (edit.change === 'setKeyAs' && edit.key !== `name ${entry}`)
                return { rejected: 'That entry has no such key.' };
            if (edit.change === 'text') found.text = edit.text;
            return 'ok';
        },
        createEntry: async (_w, book, creation, loopCheckLimit) => {
            portCalls.created.push({ book, creation, loopCheckLimit });
            if (book !== '1') return 'missing';
            if (creation.relation?.target === '999') return { rejected: "The target isn't an entry of this world." };
            const entry = String(nextEntry++);
            entries.set(entry, { text: '', deleted: false, picture: null });
            return {
                entry,
                unreachableLoops: creation.relation ? [{ entry, kind: creation.relation.kind, entries: [entry] }] : [],
            };
        },
        deleteEntry: async (_w, book, entry) => {
            portCalls.deleted.push(entry);
            if (book !== '1') return 'missing';
            const found = entries.get(entry);
            if (!found || found.deleted) return 'no entry';
            found.deleted = true;
            return { label: named(entry, `name ${entry}`), set: `5${entry}`, unreachableLoops: [] };
        },
        restoreEntry: async (_w, book, entry) => {
            portCalls.restored.push(entry);
            const found = entries.get(entry);
            if (book !== '1') return 'missing';
            if (found?.deleted !== true) return 'no entry';
            found.deleted = false;
            return { unreachableLoops: [{ entry, kind: '1', entries: [entry, '8'] }] };
        },
        moveEntryToWorld: async (_w, book, entry, toBook) => {
            portCalls.moved.push({ entry, toBook });
            if (toBook === '3') return { rejected: 'The world to move it to no longer exists.' };
            if (book !== '1' || !entries.has(entry)) return 'no entry';
            entries.delete(entry);
            return { entry: '90', unreachableLoops: [] };
        },
        copyEntryToWorld: async (_w, book, entry, toBook) => {
            portCalls.copied.push({ entry, toBook });
            if (book !== '1' || !entries.has(entry)) return 'no entry';
            return { entry: '91', unreachableLoops: [] };
        },
        placeInWorldOrder: async (_w, book, entry, after) => {
            portCalls.placed.push({ entry, after });
            return book === '1' && entries.has(entry) ? 'ok' : 'no entry';
        },
        applySortAsOrder: async (_w, book, sort, numbering) => {
            portCalls.renumbered.push({ book, sort, ...numbering });
            return book === '1' ? { changed: 3 } : 'missing';
        },
        duplicateEntry: async (_w, book, entry, loopCheckLimit) => {
            portCalls.duplicated.push({ entry, loopCheckLimit });
            if (book !== '1' || !entries.has(entry)) return 'no entry';
            return { entry: '92', unreachableLoops: [] };
        },
        changeRelations: async ({ session }, book, changes, loopCheckLimit) => {
            portCalls.writes.push(changes.length);
            for (const change of changes) portCalls.changes.push({ book, change, loopCheckLimit, session });
            const change = changes.at(-1);
            if (!change) return { unreachableLoops: [] };
            if (changes.some((one) => one.target === '999'))
                return { rejected: "The target isn't an entry of this world." };
            if (change.entry === '8') {
                return {
                    unreachableLoops: [
                        { entry: '8', kind: '2', entries: ['8', '7', '404', '405'] },
                        { entry: '404', kind: '1', entries: ['404', '8'] },
                        { entry: '7', kind: '1', entries: ['7'] },
                        { entry: '7', kind: '1', entries: ['7', '8'] },
                    ],
                };
            }
            return {
                unreachableLoops: change.entry === '7' ? [{ entry: '7', kind: change.kind, entries: ['7', '8'] }] : [],
            };
        },
    };
    const reads = { count: 0 };
    const area = worldbuildingArea(countingReads(ports, reads));
    const context: ActionContext = { user, session: 's', device: null, chat: null, upload: null };
    const withoutNameStyles = async <T>(viewValue: unknown): Promise<T> => {
        const { nameStyles: _, ...value } = (await settled(viewValue)) as { nameStyles: unknown };
        return value as T;
    };
    const view = <T>(key: string) => withoutNameStyles<T>(area.views[key]!(context));
    const parsed = (type: string, payload: unknown) =>
        v.parse(actions[type as keyof typeof actions] as v.GenericSchema, payload);
    const act = (type: string, payload: unknown, upload: Upload | null = null): Promise<ActionResult> =>
        area.actions[type]!({ ...context, upload }, parsed(type, payload));
    const other = (type: string, payload: unknown): Promise<ActionResult> =>
        area.actions[type]!({ ...context, session: 't' }, parsed(type, payload));
    const otherView = <T>(key: string) => withoutNameStyles<T>(area.views[key]!({ ...context, session: 't' }));
    const chatView = <T>(key: string) => withoutNameStyles<T>(area.views[key]!({ ...context, chat: { tree: '9' } }));
    const renderedView = (key: string) => settled(area.views[key]!(context)) as Promise<{ nameStyles: NameStyles }>;
    // Each part of a view's read, the reads asked for each.
    const readsPerPart = async (key: string): Promise<number[]> => {
        const viewValue = area.views[key]!(context);
        if (!isParts(viewValue)) {
            reads.count = 0;
            await viewValue;
            return [reads.count];
        }
        const counted: number[] = [];
        reads.count = 0;
        for await (const _part of viewValue) {
            counted.push(reads.count);
            reads.count = 0;
        }
        return counted;
    };
    return {
        view,
        renderedView,
        chatView,
        act,
        other,
        otherView,
        portCalls,
        reads,
        views: Object.keys(area.views),
        readsPerPart,
        // Each part of a read, without its looks, and whether it patches what the page holds.
        parts: async (key: string): Promise<{ patch: boolean; value: unknown }[]> => {
            const viewValue = area.views[key]!(context);
            const all: { patch: boolean; value: unknown }[] = [];
            if (!isParts(viewValue)) return [{ patch: false, value: await viewValue }];
            for await (const part of viewValue) {
                const patched = patchOf(part);
                const { nameStyles: _, ...value } = (patched ? patched.value : part) as { nameStyles: unknown };
                all.push({ patch: patched !== null, value });
            }
            return all;
        },
        setCount: (now: number) => {
            count = now;
        },
        storedViews,
        userViewsWrites,
    };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const isParts = (value: unknown): value is AsyncIterable<unknown> =>
    typeof value === 'object' && value !== null && Symbol.asyncIterator in value;

// What the page holds once every part of a read is in, as its client merges a patch into what it holds.
const mergedInto = (view: unknown, change: unknown): unknown => {
    if (!isRecord(view) || !isRecord(change)) return change;
    const merged = { ...view };
    for (const [key, value] of Object.entries(change)) merged[key] = mergedInto(merged[key], value);
    return merged;
};

async function settled(viewValue: unknown): Promise<unknown> {
    if (!isParts(viewValue)) return viewValue;
    let view: unknown;
    for await (const part of viewValue) {
        const patched = patchOf(part);
        view = patched ? mergedInto(view, patched.value) : part;
    }
    return view;
}

// The overview's top-level entries, page after page, as the page draws them.
const entriesOf = (view: OverviewView): OverviewCell[] => {
    const all: OverviewCell[] = [];
    for (let at = 0; at < view.pageCount; at++) all.push(...(view.pages[at]?.entries ?? []));
    return all;
};

const WORLD_VIEWS = [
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

const open = { book: '1', groupBy: '1', layout: LAYOUT, ahead: PAGE, around: null };

const backlinks = { endRank: 12, layout: LAYOUT };

// Every navigation test uses the same read envelope; only the destination changes.
const navigation = (
    to: NavigationTarget,
    overrides: { overview?: { layout: OverviewLayout; ahead: number }; backlinks?: BacklinksViewport | undefined } = {},
) => ({ to, overview: { layout: LAYOUT, ahead: PAGE }, backlinks, ...overrides });
const overviewNavigation = ({
    book,
    groupBy,
    around,
    layout,
    ahead,
}: {
    book: string | null;
    groupBy?: string | null | undefined;
    around: string | null;
    layout: OverviewLayout;
    ahead: number;
}) => navigation({ kind: 'world', book, groupBy, around }, { overview: { layout, ahead } });

test('sends the styles of exactly the names each view renders', async () => {
    const w = world(3);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    await w.act('worldbuilding.navigate', navigation({ kind: 'entry', entry: '7' }, { backlinks }));
    const overview = await w.renderedView(OVERVIEW_VIEW);
    expect(Object.keys(overview.nameStyles.things)).toEqual(['100', '101', '102']);
    expect(overview.nameStyles.styles).toEqual({ s: NAME_STYLE });
    const entry = await w.renderedView(ENTRY_VIEW);
    expect(Object.keys(entry.nameStyles.things)).toEqual(expect.arrayContaining(['7', '8']));
    const worlds = await w.renderedView(WORLDS_VIEW);
    expect(Object.keys(worlds.nameStyles.things).sort()).toEqual(['1', '2']);
    expect(Object.keys((await w.renderedView(WORLD_VIEW)).nameStyles.things)).toEqual(['1', '7']);
    expect(Object.keys((await w.renderedView(SELECTION_VIEW)).nameStyles.things)).toEqual([]);
    expect(w.portCalls.nameStyles.find((l) => l.view === ENTRY_VIEW)).toMatchObject({ session: 's' });
});

test('opens a world with its overview, kinds and last change', async () => {
    const w = world(1000);
    expect(await w.view<OverviewView>(OVERVIEW_VIEW)).toEqual({
        book: null,
        groupBy: null,
        topLevelCount: 0,
        pageSize: 0,
        pageCount: 0,
        pages: {},
    });
    expect(await w.act('worldbuilding.navigate', overviewNavigation(open))).toEqual({
        changed: [],
        opensViews: WORLD_VIEWS,
        own: [OVERVIEW_VIEW, WORLD_VIEW, VIEWS_VIEW],
    });
    expect(await w.view<WorldView>(WORLD_VIEW)).toEqual({
        id: '1',
        name: 'World 1',
        entries: 2,
        isGlobal: false,
        picture: null,
        nameSuggestion: {
            entries: 212,
            example: { thing: '7', text: 'Gerold Venn', labelKind: 'title' },
            running: null,
            marked: 0,
        },
        description: '',
        descriptionTokens: null,
        descriptionTokensKey: null,
        inCurrentChat: false,
        cameWith: null,
    });
    expect(await w.view<LoopsLeftByJobsView>(LOOPS_LEFT_BY_JOBS_VIEW)).toEqual({
        book: '1',
        unreachableLoops: [LOOP_OF_7],
        moreUnreachableLoops: 0,
    });
    const view = await w.view<OverviewView>(OVERVIEW_VIEW);
    expect(view).toMatchObject({ book: '1', groupBy: '1', topLevelCount: 1000, pageSize: PAGE, pageCount: 1 });
    expect(entriesOf(view).map((i) => i.topLevelRank)).toEqual([...Array(PAGE).keys()]);
    expect(w.portCalls.overview[0]).toMatchObject({ layout: LAYOUT });
    expect(await w.view<RelationKindsView>(RELATION_KINDS_VIEW)).toEqual({
        book: '1',
        kinds: [{ id: '1', name: 'in', mergingInto: null }],
    });
    expect(w.portCalls.step).toEqual([]);
});

test('groups a world by its first relation kind by default', async () => {
    const w = world(1000);
    const { groupBy: _left, ...withoutGrouping } = open;
    await w.act('worldbuilding.navigate', overviewNavigation(withoutGrouping));
    expect((await w.view<OverviewView>(OVERVIEW_VIEW)).groupBy).toBe('1');
    await w.act('worldbuilding.navigate', overviewNavigation({ ...open, groupBy: null }));
    expect((await w.view<OverviewView>(OVERVIEW_VIEW)).groupBy).toBe(null);
    await w.act('worldbuilding.navigate', overviewNavigation({ ...withoutGrouping, book: null }));
    expect((await w.view<OverviewView>(OVERVIEW_VIEW)).groupBy).toBe('1');
});

test('fetches entries up to an occurrence when opening around it', async () => {
    const w = world(1000);
    await w.act('worldbuilding.navigate', overviewNavigation({ ...open, ahead: 20, around: '600/7/+' }));
    expect(w.portCalls.step).toEqual([{ book: '1', groupBy: '1', from: '600/7/+', by: 0 }]);
    const view = await w.view<OverviewView>(OVERVIEW_VIEW);
    expect(view.pageCount).toBe(Math.ceil(501 / PAGE));
    expect(entriesOf(view).map((i) => i.topLevelRank)).toEqual([...Array(501).keys()]);
});

test('fetches a full page of top-level entries on open', async () => {
    const w = world(3000);
    await w.act('worldbuilding.navigate', overviewNavigation({ ...open, ahead: 2500 }));
    const parts = await w.parts(OVERVIEW_VIEW);
    expect(parts).toHaveLength(Math.ceil(2500 / PAGE));
    expect(entriesOf((await w.view<OverviewView>(OVERVIEW_VIEW)) as OverviewView)).toHaveLength(2500);
});

test('keeps fetched pages when showing more', async () => {
    const w = world(1000);
    expect(await w.act('worldbuilding.setViewport', { layout: LAYOUT, ahead: 2 * PAGE })).toEqual({ changed: [] });
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    expect(await w.act('worldbuilding.setViewport', { layout: LAYOUT, ahead: 2 * PAGE })).toEqual({
        changed: [OVERVIEW_VIEW],
        own: [OVERVIEW_VIEW],
    });
    expect(await w.act('worldbuilding.setViewport', { layout: LAYOUT, ahead: 2 * PAGE })).toEqual({ changed: [] });
    const view = await w.view<OverviewView>(OVERVIEW_VIEW);
    expect([view.pageCount, entriesOf(view).length, view.groupBy]).toEqual([2, 2 * PAGE, '1']);
    expect(w.portCalls.overview.slice(-2).map((q) => [q.firstRank, q.endRank])).toEqual([
        [0, PAGE],
        [PAGE, 2 * PAGE],
    ]);
    await w.act('worldbuilding.setViewport', { layout: LAYOUT, ahead: 3 * PAGE });
    await w.act('worldbuilding.setViewport', { layout: LAYOUT, ahead: 4 * PAGE });
    await w.act('worldbuilding.setViewport', { layout: LAYOUT, ahead: 5 * PAGE });
    const all = await w.view<OverviewView>(OVERVIEW_VIEW);
    expect([all.pageCount, entriesOf(all).length]).toEqual([5, 1000]);
});

test('patches the cached overview page by page', async () => {
    const w = world(1000);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    await w.act('worldbuilding.setViewport', { layout: LAYOUT, ahead: 2 * PAGE });
    const firstParts = await w.parts(OVERVIEW_VIEW);
    expect(firstParts.map((part) => part.patch)).toEqual([false, true]);
    const again = await w.parts(OVERVIEW_VIEW);
    expect(again.map((part) => part.patch)).toEqual([true, true]);
    w.setCount(PAGE - 1);
    const shrunk = await w.parts(OVERVIEW_VIEW);
    expect(shrunk).toHaveLength(1);
    expect(shrunk[0]).toMatchObject({ patch: true, value: { pageCount: 1, pages: { 1: null } } });
    await w.act('worldbuilding.navigate', overviewNavigation({ ...open, groupBy: null }));
    expect((await w.parts(OVERVIEW_VIEW))[0]?.patch).toBe(false);
});

test('fills a page with plain cards when ungrouped', async () => {
    const w = world(3000);
    await w.act('worldbuilding.navigate', overviewNavigation({ ...open, groupBy: null, ahead: 3000 }));
    const view = await w.view<OverviewView>(OVERVIEW_VIEW);
    expect([view.pageSize, view.pageCount, entriesOf(view).length]).toEqual([MAX_CARDS_PER_REQUEST, 2, 3000]);
});

test('shows nothing for an unreadable world', async () => {
    const w = world(3);
    await w.act('worldbuilding.navigate', overviewNavigation({ ...open, book: '2' }));
    expect(await w.view<OverviewView>(OVERVIEW_VIEW)).toMatchObject({ book: null, pages: {} });
    expect(await w.view<RelationKindsView>(RELATION_KINDS_VIEW)).toEqual({ book: null, kinds: [] });
});

const unopened = { book: null, groupBy: null, layout: LAYOUT, ahead: 20, around: null };
const worldRange = { layout: LAYOUT, ahead: 20 };
const listedNames = async (w: ReturnType<typeof world>) =>
    (await w.view<WorldsView>(WORLDS_VIEW)).worlds.map((listed) => listed.name);

test('opens the last world, else the first, else the worlds list', async () => {
    const w = world(3);
    await w.act('worldbuilding.navigate', overviewNavigation({ ...open, book: '2', groupBy: null }));
    expect(await w.act('worldbuilding.navigate', overviewNavigation(unopened))).toEqual({
        changed: [],
        opensViews: WORLD_VIEWS,
        own: [OVERVIEW_VIEW, WORLD_VIEW, VIEWS_VIEW],
    });
    expect(w.portCalls.opened).toEqual(['2', null]);
    expect(await w.view<WorldView>(WORLD_VIEW)).toMatchObject({ id: '2' });
    await w.view<OverviewView>(OVERVIEW_VIEW);
    expect(w.portCalls.overview.at(-1)).toMatchObject({ book: '2', groupBy: null });

    const none = world(3, { worlds: [] });
    await none.act('worldbuilding.navigate', navigation({ kind: 'entry', entry: '7' }, { backlinks }));
    expect(await none.act('worldbuilding.navigate', overviewNavigation(unopened))).toEqual({
        changed: [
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
        ],
        opensViews: [WORLD_VIEW, WORLDS_VIEW],
        own: [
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
            WORLD_VIEW,
            WORLDS_VIEW,
        ],
    });
    expect(await none.view<WorldView>(WORLD_VIEW)).toEqual({ id: null });
    expect(await none.view<WorldsView>(WORLDS_VIEW)).toEqual({ worlds: [] });
    expect(await none.view<EntryView>(ENTRY_VIEW)).toEqual({ book: null });
});

test('lists every world in name order with entries and usage', async () => {
    const w = world(3);
    expect(await w.act('worldbuilding.openWorlds', {})).toEqual({ changed: [], opensViews: [WORLDS_VIEW] });
    expect(await w.view<WorldsView>(WORLDS_VIEW)).toEqual({
        worlds: [
            { id: '1', name: 'World 1', entries: 2, isGlobal: false, picture: null },
            { id: '2', name: 'World 2', entries: 0, isGlobal: false, picture: null },
        ],
    });
    expect(await w.act('worldbuilding.setGlobal', { changes: [{ book: '2', isGlobal: true }] })).toEqual({
        changed: [WORLDS_VIEW, WORLD_VIEW],
    });
    expect((await w.view<WorldsView>(WORLDS_VIEW)).worlds[1]?.isGlobal).toBe(true);
    expect(await w.act('worldbuilding.setGlobal', { changes: [{ book: '9', isGlobal: true }] })).toEqual({
        rejected: 'World not found.',
        changed: [WORLDS_VIEW],
    });
});

test('creates and opens a named world and rejects a taken name', async () => {
    const w = world(3);
    expect(await w.act('worldbuilding.createWorld', { name: ' Saltmarrow ', overview: worldRange })).toEqual({
        changed: [WORLDS_VIEW],
        opensViews: WORLD_VIEWS,
        own: [OVERVIEW_VIEW, WORLD_VIEW, VIEWS_VIEW, WORLDS_VIEW],
    });
    expect(await w.view<WorldView>(WORLD_VIEW)).toEqual({
        id: '10',
        name: 'Saltmarrow',
        entries: 0,
        isGlobal: false,
        picture: null,
        nameSuggestion: null,
        description: '',
        descriptionTokens: null,
        descriptionTokensKey: null,
        inCurrentChat: false,
        cameWith: null,
    });
    expect(await w.view<OverviewView>(OVERVIEW_VIEW)).toMatchObject({ book: null });
    expect(w.portCalls.overview.at(-1)).toMatchObject({
        book: '10',
        groupBy: null,
        firstRank: 0,
        endRank: 20,
    });
    expect(await w.act('worldbuilding.createWorld', { name: 'Saltmarrow', overview: worldRange })).toEqual({
        rejected: 'A world named "Saltmarrow" already exists.',
    });
    expect(await listedNames(w)).toEqual(['Saltmarrow', 'World 1', 'World 2']);
});

test('renames a world and rejects a taken name or deleted world', async () => {
    const w = world(3);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    expect(await w.act('worldbuilding.renameWorld', { book: '1', name: 'Lantern' })).toEqual({
        changed: [WORLDS_VIEW, WORLD_VIEW],
    });
    expect(await w.view<WorldView>(WORLD_VIEW)).toMatchObject({ id: '1', name: 'Lantern' });
    expect(await w.act('worldbuilding.renameWorld', { book: '2', name: 'Lantern' })).toEqual({
        rejected: 'A world named "Lantern" already exists.',
    });
    expect(await w.act('worldbuilding.renameWorld', { book: '9', name: 'x' })).toEqual({
        rejected: 'World not found.',
        changed: [WORLDS_VIEW],
    });
});

test('duplicates or imports a world and opens it', async () => {
    const w = world(3);
    expect(await w.act('worldbuilding.duplicateWorld', { book: '1', overview: worldRange })).toMatchObject({
        changed: [WORLDS_VIEW],
        opensViews: WORLD_VIEWS,
    });
    expect(await w.view<WorldView>(WORLD_VIEW)).toMatchObject({ id: '10', name: 'World 1 (1)' });
    expect(await w.act('worldbuilding.duplicateWorld', { book: '9', overview: worldRange })).toEqual({
        rejected: 'World not found.',
        changed: [WORLDS_VIEW],
    });
    expect(await w.act('worldbuilding.importWorld', { overview: worldRange })).toEqual({
        rejected: 'Choose a file to import.',
    });
    const file: Upload = { path: '/tmp/upload', name: 'Ashfall.json', type: 'application/json', size: 20 };
    expect(await w.act('worldbuilding.importWorld', { overview: worldRange }, file)).toMatchObject({
        changed: [WORLDS_VIEW],
        opensViews: WORLD_VIEWS,
    });
    expect(w.portCalls.imported).toEqual([file]);
    expect(await w.view<WorldView>(WORLD_VIEW)).toMatchObject({ id: '11', name: 'Ashfall' });
    expect(await w.act('worldbuilding.importWorld', { overview: worldRange }, { ...file, name: 'notes.txt' })).toEqual({
        rejected: "This file isn't a world.",
    });
    expect(await w.view<WorldView>(WORLD_VIEW)).toMatchObject({ id: '11' });
});

test('opens the neighbouring world after deleting the visible one', async () => {
    const w = world(3, { worlds: ['1', '2', '3'] });
    await w.act('worldbuilding.navigate', overviewNavigation({ ...open, book: '2' }));
    await w.act('worldbuilding.navigate', navigation({ kind: 'entry', entry: '7' }, { backlinks }));
    await w.other('worldbuilding.navigate', overviewNavigation({ ...open, book: '2' }));
    expect(await w.act('worldbuilding.deleteWorld', { book: '2' })).toEqual({
        changed: [FOUND_VIEW, ENTRY_VIEW, BACKLINKS_VIEW, WORLDS_VIEW],
        opensViews: WORLD_VIEWS,
        own: [OVERVIEW_VIEW, WORLD_VIEW, VIEWS_VIEW, WORLDS_VIEW],
    });
    expect(w.portCalls.opened.at(-1)).toBe('3');
    expect(await w.view<WorldView>(WORLD_VIEW)).toMatchObject({ id: '3' });
    await w.view<OverviewView>(OVERVIEW_VIEW);
    expect(w.portCalls.overview.at(-1)).toMatchObject({
        book: '3',
        groupBy: null,
        firstRank: 0,
        endRank: PAGE,
    });
    expect(await w.view<EntryView>(ENTRY_VIEW)).toEqual({ book: null });
    expect(await w.otherView<WorldView>(WORLD_VIEW)).toEqual({ id: null });

    await w.act('worldbuilding.deleteWorld', { book: '3' });
    expect(await w.view<WorldView>(WORLD_VIEW)).toMatchObject({ id: '1' });
    expect(await w.act('worldbuilding.deleteWorld', { book: '1' })).toEqual({
        changed: [
            RESULTS_VIEW,
            FOUND_VIEW,
            ENTRY_VIEW,
            BACKLINKS_VIEW,
            OVERVIEW_VIEW,
            VIEWS_VIEW,
            RELATION_KINDS_VIEW,
            LAST_CHANGE_VIEW,
            LOOPS_LEFT_BY_JOBS_VIEW,
            SELECTION_VIEW,
            BULK_JOBS_VIEW,
        ],
        opensViews: [WORLD_VIEW, WORLDS_VIEW],
        own: [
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
            WORLD_VIEW,
            WORLDS_VIEW,
        ],
    });
    expect(await w.view<WorldView>(WORLD_VIEW)).toEqual({ id: null });
    expect(await listedNames(w)).toEqual([]);
});

test('leaves another tab with no world when its world is deleted', async () => {
    const w = world(3);
    await w.act('worldbuilding.navigate', overviewNavigation({ ...open, book: '2' }));
    await w.other('worldbuilding.navigate', overviewNavigation(open));
    expect(await w.act('worldbuilding.deleteWorld', { book: '1' })).toEqual({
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
    });
    expect(await w.otherView<WorldView>(WORLD_VIEW)).toEqual({ id: null });
    expect(await w.otherView<OverviewView>(OVERVIEW_VIEW)).toMatchObject({ book: null });
    expect(await w.otherView<RelationKindsView>(RELATION_KINDS_VIEW)).toEqual({ book: null, kinds: [] });
    expect(await w.view<WorldView>(WORLD_VIEW)).toMatchObject({ id: '2' });
    expect(await listedNames(w)).toEqual(['World 2']);
    expect(await w.act('worldbuilding.deleteWorld', { book: '1' })).toEqual({
        rejected: 'World not found.',
        changed: [WORLDS_VIEW],
    });
});

test("returns an exported world's file in the action response", async () => {
    const w = world(3);
    expect(await w.act('worldbuilding.exportWorld', { book: '1' })).toEqual({
        changed: [],
        outcome: { fileName: 'World 1.json', json: '{"entries":{}}' },
    });
    expect(await w.act('worldbuilding.exportWorld', { book: '9' })).toEqual({
        rejected: 'World not found.',
        changed: [WORLDS_VIEW],
    });
});

test('validates world schemas', () => {
    const ok = (type: keyof typeof actions, payload: unknown) => v.safeParse(actions[type], payload).success;
    expect(ok('worldbuilding.navigate', overviewNavigation(unopened))).toBe(true);
    expect(ok('worldbuilding.navigate', overviewNavigation({ ...unopened, groupBy: '1' }))).toBe(false);
    expect(ok('worldbuilding.navigate', overviewNavigation({ ...unopened, around: '12' }))).toBe(false);
    expect(ok('worldbuilding.createWorld', { name: '  ', overview: worldRange })).toBe(false);
    expect(ok('worldbuilding.createWorld', { name: 'x' })).toBe(false);
    const tooWide = { regionsByNestingLevel: [{ columns: 40, rows: 40 }], cardTextCharacters: 100 };
    expect(ok('worldbuilding.createWorld', { name: 'x', overview: { layout: tooWide, ahead: 1 } })).toBe(false);
    expect(ok('worldbuilding.renameWorld', { book: 'Lore', name: 'x' })).toBe(false);
    expect(ok('worldbuilding.duplicateWorld', { book: '1', overview: worldRange })).toBe(true);
    expect(ok('worldbuilding.importWorld', { overview: worldRange })).toBe(true);
    expect(ok('worldbuilding.setGlobal', { changes: [{ book: '1', isGlobal: 'yes' }] })).toBe(false);
});

test('creates, renames and deletes kinds in their world', async () => {
    const w = world(3);
    expect(await w.act('worldbuilding.createRelationKind', { book: '2', name: 'In' })).toEqual({
        rejected: 'World not found.',
    });
    expect(await w.act('worldbuilding.showRelationKinds', { book: '1' })).toEqual({
        changed: [],
        opensViews: [RELATION_KINDS_VIEW, LAST_CHANGE_VIEW],
    });
    expect(await w.act('worldbuilding.createRelationKind', { book: '1', name: 'In' })).toEqual({
        changed: [RELATION_KINDS_VIEW, LAST_CHANGE_VIEW],
    });
    expect(await w.view<LastChangeView>(LAST_CHANGE_VIEW)).toEqual({
        ...NOTHING_CHANGED,
        createdKind: { book: '1', kind: '2' },
    });
    expect((await w.view<RelationKindsView>(RELATION_KINDS_VIEW)).kinds).toEqual([
        { id: '1', name: 'in', mergingInto: null },
        { id: '2', name: 'In', mergingInto: null },
    ]);
    expect(await w.act('worldbuilding.renameRelationKind', { book: '1', kind: '1', name: 'inside' })).toEqual({
        changed: [RELATION_KINDS_VIEW, OVERVIEW_VIEW, RESULTS_VIEW, BACKLINKS_VIEW],
        own: [RELATION_KINDS_VIEW],
    });
    expect(await w.act('worldbuilding.renameRelationKind', { book: '1', kind: '9', name: 'x' })).toMatchObject({
        rejected: 'Relation type not found.',
    });
    expect(await w.act('worldbuilding.deleteRelationKind', { book: '1', kind: '1' })).toEqual({
        rejected: 'Relations of this type still exist.',
    });
    expect(await w.act('worldbuilding.mergeRelationKind', { book: '1', kind: '2', into: '2' })).toEqual({
        rejected: 'A relation type can’t be merged into itself.',
    });
    expect(await w.act('worldbuilding.mergeRelationKind', { book: '1', kind: '2', into: '1' })).toEqual({
        changed: [RELATION_KINDS_VIEW, OVERVIEW_VIEW, RESULTS_VIEW, BACKLINKS_VIEW],
        own: [RELATION_KINDS_VIEW],
    });
    expect((await w.view<RelationKindsView>(RELATION_KINDS_VIEW)).kinds[1]).toEqual({
        id: '2',
        name: 'In',
        mergingInto: '1',
    });
    expect(await w.act('worldbuilding.mergeRelationKind', { book: '1', kind: '2', into: '1' })).toEqual({
        rejected: 'That relation type is being merged.',
    });
});

test('names the loops a change leaves', async () => {
    const w = world(3);
    await w.act('worldbuilding.moveRelation', {
        book: '1',
        entry: '8',
        kind: '1',
        target: '7',
        newTarget: '7',
        after: null,
        before: null,
        loopCheckLimit: 10,
    });
    const view = await w.view<LastChangeView>(LAST_CHANGE_VIEW);
    expect(view.unreachableLoops).toEqual([
        {
            entry: named('8', 'name 8'),
            kind: '2',
            kindName: null,
            target: named('7', 'name 7'),
            entries: [named('8', 'name 8'), named('7', 'name 7')],
            moreEntries: 1,
        },
        {
            entry: named('7', 'name 7'),
            kind: '1',
            kindName: 'in',
            target: null,
            entries: [named('7', 'name 7')],
            moreEntries: 0,
        },
    ]);
    expect(view.moreUnreachableLoops).toBe(1);
    await w.act('worldbuilding.createRelationKind', { book: '1', name: 'owes' });
    expect(await w.view<LastChangeView>(LAST_CHANGE_VIEW)).toMatchObject({
        unreachableLoops: [],
        moreUnreachableLoops: 0,
    });
});

test('reports unreached loops from a relation change', async () => {
    const w = world(3);
    const add = {
        book: '1',
        entry: '7',
        kind: '1',
        target: '8',
        after: null,
        before: null,
        weak: false,
        loopCheckLimit: 500,
    };
    expect(await w.act('worldbuilding.addRelation', add)).toEqual({
        changed: [OVERVIEW_VIEW, RESULTS_VIEW, ENTRY_VIEW, BACKLINKS_VIEW, SELECTION_VIEW, AXES_VIEW, LAST_CHANGE_VIEW],
        own: [OVERVIEW_VIEW, LAST_CHANGE_VIEW],
    });
    expect(w.portCalls.changes[0]).toEqual({
        book: '1',
        change: { change: 'add', entry: '7', kind: '1', target: '8', after: null, before: null, weak: false },
        loopCheckLimit: 500,
        session: 's',
    });
    expect(await w.view<LastChangeView>(LAST_CHANGE_VIEW)).toEqual({
        ...NOTHING_CHANGED,
        changedRelation: { book: '1', entry: '7', kind: '1', target: '8' },
        unreachableLoops: [LOOP_OF_7],
    });
    await w.act('worldbuilding.setRelationWeak', {
        book: '1',
        entry: '7',
        kind: '1',
        target: '8',
        weak: true,
        loopCheckLimit: 500,
    });
    await w.act('worldbuilding.moveRelation', {
        book: '1',
        entry: '3',
        kind: '1',
        target: '8',
        newTarget: '9',
        after: '4',
        before: null,
        loopCheckLimit: 10,
    });
    expect(w.portCalls.changes.map((c) => c.change.change)).toEqual(['add', 'setWeak', 'move']);
    expect(await w.view<LastChangeView>(LAST_CHANGE_VIEW)).toEqual({
        ...NOTHING_CHANGED,
        changedRelation: { book: '1', entry: '3', kind: '1', target: '9' },
    });
    expect(
        await w.act('worldbuilding.removeRelation', {
            book: '1',
            entry: '3',
            kind: '1',
            target: '999',
            loopCheckLimit: 10,
        }),
    ).toEqual({ rejected: "The target isn't an entry of this world." });
});

test('fits as many top-level entries in a page as one request renders', async () => {
    const w = world(100_000);
    const wide = { regionsByNestingLevel: [{ columns: 10, rows: 10 }], cardTextCharacters: 100 };
    const fits = Math.floor(MAX_CARDS_PER_REQUEST / 101);
    await w.act('worldbuilding.navigate', overviewNavigation({ ...open, layout: wide, ahead: fits + 5 }));
    expect(topLevelPerRequest(wide)).toBe(fits);
    expect(w.portCalls.overview.length).toBe(0);
    await w.view<OverviewView>(OVERVIEW_VIEW);
    expect(w.portCalls.overview.map((q) => [q.firstRank, q.endRank])).toEqual([
        [0, fits],
        [fits, fits + 5],
    ]);
    expect(topLevelPerRequest({ regionsByNestingLevel: [], cardTextCharacters: 0 })).toBe(MAX_CARDS_PER_REQUEST);
});

test('bounds requests by rendered cards in the schemas', () => {
    const ok = (type: keyof typeof actions, payload: unknown) => v.safeParse(actions[type], payload).success;
    expect(ok('worldbuilding.navigate', overviewNavigation(open))).toBe(true);
    expect(ok('worldbuilding.navigate', overviewNavigation({ ...open, groupBy: 'in' }))).toBe(false);
    expect(ok('worldbuilding.navigate', overviewNavigation({ ...open, around: '12/34/+' }))).toBe(true);
    expect(ok('worldbuilding.navigate', overviewNavigation({ ...open, around: '12/+/3' }))).toBe(false);
    const huge = { regionsByNestingLevel: Array(30).fill({ columns: 1000, rows: 1000 }), cardTextCharacters: 0 };
    expect(ok('worldbuilding.navigate', overviewNavigation({ ...open, layout: huge }))).toBe(false);
    expect(
        ok(
            'worldbuilding.navigate',
            overviewNavigation({
                ...open,
                layout: { ...LAYOUT, regionsByNestingLevel: [{ columns: 0, rows: 1 }] },
            }),
        ),
    ).toBe(false);
    expect(ok('worldbuilding.setViewport', { layout: LAYOUT, ahead: 30 })).toBe(true);
    expect(ok('worldbuilding.setViewport', { layout: LAYOUT, ahead: 0 })).toBe(false);
    expect(ok('worldbuilding.createRelationKind', { book: '1', name: '  ' })).toBe(false);
    expect(ok('worldbuilding.createRelationKind', { name: 'in' })).toBe(false);
    const add = {
        book: '1',
        entry: '7',
        kind: '1',
        target: '8',
        after: null,
        before: null,
        weak: false,
        loopCheckLimit: 500,
    };
    expect(ok('worldbuilding.addRelation', add)).toBe(true);
    expect(ok('worldbuilding.addRelation', { ...add, kind: 'in' })).toBe(false);
    expect(ok('worldbuilding.addRelation', { ...add, loopCheckLimit: 0 })).toBe(false);
    expect(ok('worldbuilding.addRelation', { ...add, loopCheckLimit: LOOP_CHECK_VISITS_PER_WRITE + 1 })).toBe(false);
    const { book: _, ...withoutWorld } = add;
    expect(ok('worldbuilding.addRelation', withoutWorld)).toBe(false);
});

test("keeps a range's width when following a rank", () => {
    expect(rangeAround(5, 0, 20)).toEqual({ firstRank: 0, endRank: 20 });
    expect(rangeAround(20, 0, 20)).toEqual({ firstRank: 10, endRank: 30 });
    expect(rangeAround(3, 40, 60)).toEqual({ firstRank: 0, endRank: 20 });
});

const entryOpen = (view: EntryView): OpenEntryView => {
    if (view.book === null || view.deleted) throw new Error(`no open entry: ${JSON.stringify(view)}`);
    return view;
};

test('opens an entry view with its keys, placement and mentions', async () => {
    const w = world(3);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    expect(await w.view<EntryView>(ENTRY_VIEW)).toEqual({ book: null });
    expect(await w.act('worldbuilding.navigate', navigation({ kind: 'entry', entry: '7' }, { backlinks }))).toEqual({
        changed: [],
        opensViews: [ENTRY_VIEW, BACKLINKS_VIEW],
        own: [ENTRY_VIEW],
    });
    const view = entryOpen(await w.view<EntryView>(ENTRY_VIEW));
    expect(view).toMatchObject({ book: '1', entry: '7', deleted: false, label: named('7', 'name 7'), tokens: 20 });
    const pagesOf = (view: OpenEntryView) =>
        view.mentionedIn.pages.map((page) => [page.cursor, page.next, page.entries.map((m) => m.from.thing)]);
    expect(pagesOf(view)).toEqual([[null, '1.p1', ['m0']]]);
    expect(await w.act('worldbuilding.showMentions', { from: null, pages: 3 })).toEqual({ changed: [ENTRY_VIEW] });
    expect(pagesOf(entryOpen(await w.view<EntryView>(ENTRY_VIEW)))).toEqual([
        [null, '1.p1', ['m0']],
        ['1.p1', '1.p2', ['m1']],
        ['1.p2', null, ['m2']],
    ]);
    expect(await w.act('worldbuilding.showMentions', { from: '1.p2', pages: 2 })).toEqual({ changed: [ENTRY_VIEW] });
    expect(pagesOf(entryOpen(await w.view<EntryView>(ENTRY_VIEW)))).toEqual([['1.p2', null, ['m2']]]);
    expect(w.portCalls.entryQueries.at(-1)).toEqual({ book: '1', entry: '7', mentions: { from: 'p2', pages: 2 } });
    await w.act('worldbuilding.navigate', navigation({ kind: 'entry', entry: '8' }, { backlinks }));
    expect(w.portCalls.entryQueries.length).toBe(3);
    expect(pagesOf(entryOpen(await w.view<EntryView>(ENTRY_VIEW)))).toEqual([[null, '2.p1', ['m0']]]);
    expect(await w.act('worldbuilding.showMentions', { from: '1.p1', pages: 1 })).toEqual({
        rejected: 'Mentions are out of date.',
        changed: [ENTRY_VIEW],
    });
    expect(await w.act('worldbuilding.navigate', navigation({ kind: 'back' }))).toEqual({
        changed: [ENTRY_VIEW, BACKLINKS_VIEW],
    });
    expect(await w.view<EntryView>(ENTRY_VIEW)).toEqual({ book: null });
    expect(await w.act('worldbuilding.showMentions', { from: null, pages: 1 })).toEqual({
        rejected: 'No entry open.',
    });
    await w.act('worldbuilding.navigate', navigation({ kind: 'entry', entry: '404' }, { backlinks }));
    expect(await w.view<EntryView>(ENTRY_VIEW)).toEqual({ book: null });
});

test('edits an entry and explains a rejection', async () => {
    const w = world(3);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    await w.act('worldbuilding.navigate', navigation({ kind: 'entry', entry: '7' }, { backlinks }));
    const both = {
        changed: [OVERVIEW_VIEW, RESULTS_VIEW, ENTRY_VIEW, BACKLINKS_VIEW, SELECTION_VIEW, AXES_VIEW, FOUND_VIEW],
        own: [ENTRY_VIEW],
    };
    expect(
        await w.act('worldbuilding.setEntryText', { version: '1', book: '1', entry: '7', text: 'Ilse left.' }),
    ).toEqual(both);
    expect(entryOpen(await w.view<EntryView>(ENTRY_VIEW)).text).toBe('Ilse left.');
    expect(await w.act('worldbuilding.setEntryTitle', { version: '1', book: '1', entry: '7', title: '' })).toEqual(
        both,
    );
    expect(
        await w.act('worldbuilding.addKeys', {
            version: '1',
            book: '1',
            entry: '8',
            keys: [' lamp ', 'a'],
            as: 'trigger',
        }),
    ).toEqual(both);
    expect(
        await w.act('worldbuilding.setKeyAs', { version: '1', book: '1', entry: '7', key: 'name 7', as: 'trigger' }),
    ).toEqual(both);
    expect(
        await w.act('worldbuilding.setKeyAs', { version: '1', book: '1', entry: '7', key: 'x', as: 'name' }),
    ).toEqual({
        rejected: 'That entry has no such key.',
    });
    expect(
        await w.act('worldbuilding.renameKey', { version: '1', book: '1', entry: '7', key: 'name 7', to: ' name 8 ' }),
    ).toEqual(both);
    expect(await w.act('worldbuilding.removeKey', { version: '1', book: '1', entry: '7', key: 'name 7' })).toEqual(
        both,
    );
    expect(
        await w.act('worldbuilding.setEntrySettings', {
            version: '1',
            book: '1',
            entry: '7',
            fields: { depth: 2, role: 1 },
        }),
    ).toEqual(both);
    expect(await w.act('worldbuilding.setEntryText', { version: '1', book: '1', entry: '404', text: '' })).toEqual({
        rejected: 'Entry not found.',
        changed: [OVERVIEW_VIEW, RESULTS_VIEW, ENTRY_VIEW, BACKLINKS_VIEW, SELECTION_VIEW, AXES_VIEW, FOUND_VIEW],
        own: [],
    });
    expect(await w.act('worldbuilding.setEntryText', { version: '1', book: '2', entry: '7', text: '' })).toEqual({
        rejected: 'World not found.',
    });
    expect(w.portCalls.edits.map(({ edit }) => edit)).toEqual([
        { change: 'text', text: 'Ilse left.' },
        { change: 'title', title: '' },
        { change: 'addKeys', keys: ['lamp', 'a'], as: 'trigger' },
        { change: 'setKeyAs', key: 'name 7', as: 'trigger' },
        { change: 'setKeyAs', key: 'x', as: 'name' },
        { change: 'renameKey', key: 'name 7', to: 'name 8' },
        { change: 'removeKey', key: 'name 7' },
        { change: 'settings', fields: { depth: 2, role: 1 } },
        { change: 'text', text: '' },
        { change: 'text', text: '' },
    ]);
    expect(w.portCalls.edits[0]).toMatchObject({ book: '1', entry: '7', session: 's', version: '1' });
    const rejected = await w.act('worldbuilding.setEntrySettings', {
        book: '1',
        entry: '7',
        version: '0',
        fields: { depth: 1 },
    });
    expect(rejected).toMatchObject({ rejected: 'Changed in another tab.', outcome: { conflict: { version: '2' } } });
});

test('creates an entry and reports what it made', async () => {
    const w = world(3);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    const make = {
        book: '1',
        after: '7',
        name: 'Saltmarrow',
        relation: null,
        open: { backlinks },
        loopCheckLimit: 300,
    };
    expect(await w.act('worldbuilding.createEntry', make)).toEqual({
        changed: [OVERVIEW_VIEW, RESULTS_VIEW, FOUND_VIEW, WORLDS_VIEW, WORLD_VIEW, SELECTION_VIEW, LAST_CHANGE_VIEW],
        opensViews: [ENTRY_VIEW, BACKLINKS_VIEW],
        own: [ENTRY_VIEW, LAST_CHANGE_VIEW],
    });
    expect(w.portCalls.created[0]).toEqual({
        book: '1',
        creation: { after: '7', name: 'Saltmarrow', relation: null },
        loopCheckLimit: 300,
    });
    expect(await w.view<EntryView>(ENTRY_VIEW)).toMatchObject({ book: '1', entry: '50' });
    expect(await w.view<LastChangeView>(LAST_CHANGE_VIEW)).toEqual({
        ...NOTHING_CHANGED,
        createdEntry: { book: '1', entry: '50' },
    });
    const related = { ...make, after: null, name: null, relation: { kind: '1', target: '8' }, open: null };
    expect(await w.act('worldbuilding.createEntry', related)).toEqual({
        changed: [
            OVERVIEW_VIEW,
            RESULTS_VIEW,
            FOUND_VIEW,
            WORLDS_VIEW,
            WORLD_VIEW,
            SELECTION_VIEW,
            ENTRY_VIEW,
            BACKLINKS_VIEW,
            LAST_CHANGE_VIEW,
        ],
        own: [OVERVIEW_VIEW, LAST_CHANGE_VIEW],
    });
    expect(await w.view<EntryView>(ENTRY_VIEW)).toMatchObject({ entry: '50' });
    expect((await w.view<LastChangeView>(LAST_CHANGE_VIEW)).unreachableLoops).toEqual([
        {
            entry: named('51', 'name 51'),
            kind: '1',
            kindName: 'in',
            target: null,
            entries: [named('51', 'name 51')],
            moreEntries: 0,
        },
    ]);
    expect(await w.act('worldbuilding.createEntry', { ...related, relation: { kind: '1', target: '999' } })).toEqual({
        rejected: "The target isn't an entry of this world.",
    });
    expect(await w.act('worldbuilding.createEntry', { ...make, book: '2', open: null })).toEqual({
        rejected: 'World not found.',
    });
});

test('closes a deleted open entry and returns its undo', async () => {
    const w = world(3);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    await w.act('worldbuilding.navigate', navigation({ kind: 'entry', entry: '7' }, { backlinks }));
    const all = {
        changed: [
            OVERVIEW_VIEW,
            RESULTS_VIEW,
            FOUND_VIEW,
            WORLDS_VIEW,
            WORLD_VIEW,
            SELECTION_VIEW,
            ENTRY_VIEW,
            BACKLINKS_VIEW,
            LAST_CHANGE_VIEW,
        ],
    };
    expect(await w.act('worldbuilding.deleteEntry', { book: '1', entry: '7' })).toEqual({
        ...all,
        own: [OVERVIEW_VIEW, LAST_CHANGE_VIEW, ENTRY_VIEW, BACKLINKS_VIEW],
        outcome: { deleted: { book: '1', set: '57', one: named('7', 'name 7') } },
    });
    expect(await w.view<EntryView>(ENTRY_VIEW)).toEqual({ book: null });
    expect(await w.act('worldbuilding.deleteEntry', { book: '1', entry: '7' })).toEqual({
        rejected: 'Entry not found.',
        changed: [OVERVIEW_VIEW, RESULTS_VIEW, ENTRY_VIEW, BACKLINKS_VIEW, SELECTION_VIEW, AXES_VIEW, FOUND_VIEW],
        own: [],
    });
    expect(await w.act('worldbuilding.restoreEntry', { book: '1', entry: '7' })).toEqual({
        ...all,
        own: [OVERVIEW_VIEW, LAST_CHANGE_VIEW],
    });
    expect(await w.view<EntryView>(ENTRY_VIEW)).toEqual({ book: null });
    expect(await w.view<LastChangeView>(LAST_CHANGE_VIEW)).toEqual({
        ...NOTHING_CHANGED,
        unreachableLoops: [LOOP_OF_7],
    });
    expect(await w.act('worldbuilding.restoreEntry', { book: '1', entry: '7' })).toMatchObject({
        rejected: 'Entry not found.',
    });
});

test("opens a key's other entries with the key", async () => {
    const w = world(3);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    const ask = { book: '1', entry: '7', key: 'Ilse' };
    expect(await w.view<KeyEntriesView>(KEY_ENTRIES_VIEW)).toEqual({ book: null });
    expect(await w.act('worldbuilding.showKeyEntries', ask)).toEqual({ rejected: 'No entry open.' });
    await w.act('worldbuilding.navigate', navigation({ kind: 'entry', entry: '7' }, { backlinks }));
    expect(await w.act('worldbuilding.showKeyEntries', { ...ask, entry: '8' })).toEqual({
        rejected: 'No entry open.',
    });
    expect(await w.act('worldbuilding.showKeyEntries', ask)).toEqual({ changed: [], opensViews: [KEY_ENTRIES_VIEW] });
    expect(await w.view<KeyEntriesView>(KEY_ENTRIES_VIEW)).toEqual({
        ...ask,
        entries: [named('8', 'name 8')],
        more: false,
    });
    expect(w.portCalls.keyEntries).toEqual([{ ...ask, limit: KEY_ENTRIES_LIMIT }]);
    await w.act('worldbuilding.showKeyEntries', { ...ask, key: 'lamp' });
    expect(await w.view<KeyEntriesView>(KEY_ENTRIES_VIEW)).toMatchObject({ key: 'lamp', entries: [] });
    await w.act('worldbuilding.navigate', navigation({ kind: 'entry', entry: '8' }, { backlinks }));
    expect(await w.view<KeyEntriesView>(KEY_ENTRIES_VIEW)).toEqual({ book: null });
});

test('suggests keys by prefix with their counts', async () => {
    const w = world(3);
    expect(await w.view<KeySuggestionsView>(KEY_SUGGESTIONS_VIEW)).toEqual({ book: null });
    expect(await w.act('worldbuilding.suggestKeys', { book: '1', typed: 'la' })).toEqual({
        changed: [],
        opensViews: [KEY_SUGGESTIONS_VIEW],
    });
    expect(await w.view<KeySuggestionsView>(KEY_SUGGESTIONS_VIEW)).toEqual({
        book: '1',
        typed: 'la',
        suggestions: [{ text: 'lamp', keys: 2 }],
    });
    expect(w.portCalls.suggestions).toEqual([{ book: '1', typed: 'la', limit: KEY_SUGGESTIONS_LIMIT }]);
    await w.act('worldbuilding.suggestKeys', { book: '2', typed: 'la' });
    expect(await w.view<KeySuggestionsView>(KEY_SUGGESTIONS_VIEW)).toEqual({ book: null });
});

test('shows an entry deleted elsewhere under its last label', async () => {
    const w = world(3);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    await w.act('worldbuilding.navigate', navigation({ kind: 'entry', entry: '8' }, { backlinks }));
    await w.view<EntryView>(ENTRY_VIEW);
    await w.other('worldbuilding.deleteEntry', { book: '1', entry: '8' });
    expect(await w.view<EntryView>(ENTRY_VIEW)).toEqual({
        book: '1',
        entry: '8',
        deleted: true,
        label: named('8', 'name 8'),
    });
});

test('opens the target world when moving the open entry', async () => {
    const w = world(3);
    await w.act('worldbuilding.navigate', overviewNavigation({ ...open }));
    await w.act('worldbuilding.navigate', navigation({ kind: 'entry', entry: '7' }, { backlinks }));
    expect(await w.act('worldbuilding.moveEntryToWorld', { book: '1', entry: '7', toBook: '1' })).toEqual({
        rejected: 'The entry is already in that world.',
    });
    expect(await w.act('worldbuilding.moveEntryToWorld', { book: '1', entry: '7', toBook: '3' })).toEqual({
        rejected: 'The world to move it to no longer exists.',
    });
    expect(await w.act('worldbuilding.moveEntryToWorld', { book: '1', entry: '7', toBook: '2' })).toEqual({
        changed: [FOUND_VIEW, WORLDS_VIEW, ENTRY_VIEW, BACKLINKS_VIEW],
        opensViews: WORLD_VIEWS,
        own: [WORLD_VIEW, LAST_CHANGE_VIEW],
    });
    expect(await w.view<WorldView>(WORLD_VIEW)).toMatchObject({ id: '2' });
    await w.view<OverviewView>(OVERVIEW_VIEW);
    expect(w.portCalls.overview.at(-1)).toMatchObject({
        book: '2',
        groupBy: null,
        firstRank: 0,
        endRank: PAGE,
    });
    expect(w.portCalls.step.at(-1)).toEqual({ book: '2', groupBy: null, from: '90', by: 0 });
    expect(await w.view<LastChangeView>(LAST_CHANGE_VIEW)).toEqual({
        ...NOTHING_CHANGED,
        movedEntry: { book: '1', entry: '7', toBook: '2', newEntry: '90' },
    });
    expect(w.portCalls.entryQueries).toEqual([]);
    await w.view<EntryView>(ENTRY_VIEW);
    expect(w.portCalls.entryQueries).toEqual([{ book: '2', entry: '90', mentions: { from: null, pages: 1 } }]);
});

test('copies an entry without leaving the tab', async () => {
    const w = world(3);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    await w.act('worldbuilding.navigate', navigation({ kind: 'entry', entry: '7' }, { backlinks }));
    expect(await w.act('worldbuilding.copyEntryToWorld', { book: '1', entry: '7', toBook: '1' })).toEqual({
        rejected: 'The entry is already in that world.',
    });
    expect(await w.act('worldbuilding.copyEntryToWorld', { book: '1', entry: '7', toBook: '2' })).toMatchObject({
        own: [WORLDS_VIEW, LAST_CHANGE_VIEW],
    });
    expect(w.portCalls.copied).toEqual([{ entry: '7', toBook: '2' }]);
    expect(await w.view<WorldView>(WORLD_VIEW)).toMatchObject({ id: '1' });
    expect(await w.view<LastChangeView>(LAST_CHANGE_VIEW)).toEqual({
        ...NOTHING_CHANGED,
        createdEntry: { book: '2', entry: '91' },
    });
});

test('duplicates an entry in one write', async () => {
    const w = world(3);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    expect(
        await w.act('worldbuilding.duplicateEntry', {
            book: '1',
            entry: '7',
            loopCheckLimit: LOOP_CHECK_VISITS_PER_WRITE,
        }),
    ).toMatchObject({ own: [OVERVIEW_VIEW, LAST_CHANGE_VIEW] });
    expect(w.portCalls.duplicated).toEqual([{ entry: '7', loopCheckLimit: LOOP_CHECK_VISITS_PER_WRITE }]);
    expect(await w.act('worldbuilding.duplicateEntry', { book: '1', entry: '404', loopCheckLimit: 1 })).toMatchObject({
        rejected: expect.any(String),
    });
});

test('keeps the open entry when moving another', async () => {
    const w = world(3);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    await w.act('worldbuilding.navigate', navigation({ kind: 'entry', entry: '8' }, { backlinks }));
    expect(await w.act('worldbuilding.moveEntryToWorld', { book: '1', entry: '7', toBook: '2' })).toEqual({
        changed: [
            OVERVIEW_VIEW,
            RESULTS_VIEW,
            FOUND_VIEW,
            WORLDS_VIEW,
            WORLD_VIEW,
            SELECTION_VIEW,
            ENTRY_VIEW,
            BACKLINKS_VIEW,
            LAST_CHANGE_VIEW,
        ],
        own: [OVERVIEW_VIEW, LAST_CHANGE_VIEW],
    });
    expect(await w.view<WorldView>(WORLD_VIEW)).toMatchObject({ id: '1' });
    expect(await w.view<EntryView>(ENTRY_VIEW)).toMatchObject({ book: '1', entry: '8' });
});

test('closes the open entry when another world opens', async () => {
    const w = world(3);
    expect(await w.act('worldbuilding.navigate', navigation({ kind: 'entry', entry: '7' }, { backlinks }))).toEqual({
        rejected: 'No world open.',
    });
    expect(
        await w.act('worldbuilding.createEntry', {
            book: '1',
            after: null,
            name: null,
            relation: null,
            open: { backlinks },
            loopCheckLimit: 10,
        }),
    ).toEqual({ rejected: 'That world isn’t open.' });
    expect(w.portCalls.created).toEqual([]);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    await w.act('worldbuilding.navigate', navigation({ kind: 'entry', entry: '7' }, { backlinks }));
    expect(await w.act('worldbuilding.navigate', overviewNavigation({ ...open }))).toEqual({
        changed: [],
        opensViews: WORLD_VIEWS,
        own: [OVERVIEW_VIEW, WORLD_VIEW, VIEWS_VIEW],
    });
    expect(await w.view<EntryView>(ENTRY_VIEW)).toMatchObject({ book: '1', entry: '7' });
    expect(await w.act('worldbuilding.navigate', overviewNavigation({ ...open, book: '2', groupBy: null }))).toEqual({
        changed: [ENTRY_VIEW, BACKLINKS_VIEW],
        opensViews: WORLD_VIEWS,
        own: [OVERVIEW_VIEW, WORLD_VIEW, VIEWS_VIEW, ENTRY_VIEW, BACKLINKS_VIEW],
    });
    expect(await w.view<EntryView>(ENTRY_VIEW)).toEqual({ book: null });
    expect(await w.view<BacklinksView>(BACKLINKS_VIEW)).toEqual({ book: null });
});

test('validates entry schemas', () => {
    const ok = (type: keyof typeof actions, payload: unknown) => v.safeParse(actions[type], payload).success;
    const at = { book: '1', entry: '7', version: '1' };
    expect(ok('worldbuilding.navigate', navigation({ kind: 'entry', entry: '7' }, { backlinks }))).toBe(true);
    expect(ok('worldbuilding.navigate', navigation({ kind: 'entry', entry: '7' }, { backlinks: undefined }))).toBe(
        false,
    );
    expect(ok('worldbuilding.navigate', navigation({ kind: 'entry', entry: 'seven' }, { backlinks }))).toBe(false);
    expect(ok('worldbuilding.addKeys', { ...at, keys: ['  '], as: 'name' })).toBe(false);
    expect(ok('worldbuilding.addKeys', { ...at, keys: ['Ilse'], as: 'title' })).toBe(false);
    expect(ok('worldbuilding.setKeyAs', { ...at, key: 'Ilse', as: 'trigger' })).toBe(true);
    expect(ok('worldbuilding.renameKey', { ...at, key: 'Ilse', to: 'Ilsa' })).toBe(true);
    expect(ok('worldbuilding.renameKey', { ...at, key: 'Ilse', to: '  ' })).toBe(false);
    expect(ok('worldbuilding.setEntryTitle', { ...at, title: '' })).toBe(true);
    expect(ok('worldbuilding.setEntryTitle', { book: '1', entry: '7', title: '' })).toBe(false);
    expect(ok('worldbuilding.setEntryTitle', { ...at, version: null, title: '' })).toBe(false);
    expect(ok('worldbuilding.addKeys', { ...at, version: null, keys: ['Ilse'], as: 'name' })).toBe(true);
    const placing = (fields: unknown) => ok('worldbuilding.setEntrySettings', { ...at, fields });
    const { characterFilter: _filter, ...settable } = PLACEMENT;
    expect(placing(settable)).toBe(true);
    expect(placing(PLACEMENT)).toBe(false);
    expect(placing({})).toBe(false);
    expect(placing({ probability: 101 })).toBe(false);
    expect(placing({ probability: 12.5 })).toBe(true);
    expect(placing({ depth: -1 })).toBe(false);
    expect(placing({ depth: 1001 })).toBe(false);
    expect(placing({ position: 8 })).toBe(false);
    expect(placing({ role: 2, selectiveLogic: 3 })).toBe(true);
    expect(placing({ groupWeight: 0 })).toBe(false);
    expect(placing({ scanDepth: null, sticky: 3, delay: null })).toBe(true);
    expect(placing({ sticky: 1.5 })).toBe(false);
    expect(placing({ delayUntilRecursion: true })).toBe(true);
    expect(placing({ delayUntilRecursion: 2 })).toBe(true);
    expect(placing({ triggers: ['normal', 'swipe'] })).toBe(true);
    expect(placing({ triggers: ['dream'] })).toBe(false);
    expect(placing({ characterFilter: { isExclude: true, names: ['a'], tags: [] } })).toBe(false);
    expect(placing({ key: ['Ilse'] })).toBe(false);
    expect(placing({ content: 'x' })).toBe(false);
    const make = { book: '1', after: null, name: null, relation: null, open: { backlinks }, loopCheckLimit: 10 };
    expect(ok('worldbuilding.createEntry', make)).toBe(true);
    expect(ok('worldbuilding.createEntry', { ...make, name: ' ' })).toBe(false);
    expect(ok('worldbuilding.createEntry', { ...make, relation: { kind: 'in', target: '8' } })).toBe(false);
    expect(ok('worldbuilding.createEntry', { ...make, loopCheckLimit: 0 })).toBe(false);
    expect(ok('worldbuilding.moveEntryToWorld', { ...at, toBook: '2' })).toBe(true);
    expect(ok('worldbuilding.showMentions', { from: '', pages: 1 })).toBe(false);
    expect(ok('worldbuilding.showMentions', { from: null, pages: 0 })).toBe(false);
    expect(ok('worldbuilding.showMentions', { from: null, pages: MENTION_PAGES_AT_MOST + 1 })).toBe(false);
});

const backlinksOpen = (view: BacklinksView) => {
    if (view.book === null) throw new Error('nothing is pointed at');
    return view;
};

const ranksOf = (view: BacklinksView) =>
    backlinksOpen(view).sections.map((section) => [section.kind, section.entries.map((cell) => cell.topLevelRank)]);

test("opens an entry's references by kind in the same response", async () => {
    const w = world(3);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    expect(await w.view<BacklinksView>(BACKLINKS_VIEW)).toEqual({ book: null });
    expect(await w.act('worldbuilding.navigate', navigation({ kind: 'entry', entry: '7' }, { backlinks }))).toEqual({
        changed: [],
        opensViews: [ENTRY_VIEW, BACKLINKS_VIEW],
        own: [ENTRY_VIEW],
    });
    const view = backlinksOpen(await w.view<BacklinksView>(BACKLINKS_VIEW));
    expect(view.book).toBe('1');
    expect(view.entry).toBe('7');
    expect(view.sections.map(({ kind, kindName, count, firstRank }) => [kind, kindName, count, firstRank])).toEqual([
        ['1', 'in', 500, 0],
        ['2', null, 3, 0],
    ]);
    expect(ranksOf(view)).toEqual([
        ['1', [...Array(12).keys()]],
        ['2', [0, 1, 2]],
    ]);
    expect(view.sections[0]?.entries[0]?.occurrence).toBe('1@7/1000');
    expect(w.portCalls.backlinks.at(-1)).toEqual({
        book: '1',
        entry: '7',
        layout: LAYOUT,
        endRank: 12,
        loadedRanges: [],
        maxCards: MAX_CARDS_PER_REQUEST,
    });
    await w.act('worldbuilding.navigate', navigation({ kind: 'entry', entry: '8' }, { backlinks }));
    expect(await w.view<BacklinksView>(BACKLINKS_VIEW)).toEqual({ book: '1', entry: '8', sections: [] });
    await w.other('worldbuilding.deleteEntry', { book: '1', entry: '8' });
    expect(await w.view<BacklinksView>(BACKLINKS_VIEW)).toEqual({ book: '1', entry: '8', sections: [] });
    await w.act('worldbuilding.navigate', navigation({ kind: 'back' }));
    expect(await w.view<BacklinksView>(BACKLINKS_VIEW)).toEqual({ book: null });
});

test("caches a section's range per session until another entry opens", async () => {
    const w = world(3);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    expect(await w.act('worldbuilding.showBacklinksRange', { kind: '1', firstRank: 0, endRank: 5 })).toEqual({
        rejected: 'No entry open.',
    });
    await w.act('worldbuilding.navigate', navigation({ kind: 'entry', entry: '7' }, { backlinks }));
    expect(await w.act('worldbuilding.showBacklinksRange', { kind: '1', firstRank: 300, endRank: 320 })).toEqual({
        changed: [BACKLINKS_VIEW],
    });
    expect(await w.act('worldbuilding.showBacklinksRange', { kind: '2', firstRank: 1, endRank: 3 })).toEqual({
        changed: [BACKLINKS_VIEW],
    });
    const view = backlinksOpen(await w.view<BacklinksView>(BACKLINKS_VIEW));
    expect(view.sections.map((section) => section.firstRank)).toEqual([300, 1]);
    expect(
        w.portCalls.backlinks.at(-1)?.loadedRanges.map((range) => [range.kind, range.firstRank, range.endRank]),
    ).toEqual([
        ['2', 1, 3],
        ['1', 300, 320],
    ]);
    expect(await w.otherView<BacklinksView>(BACKLINKS_VIEW)).toEqual({ book: null });
    const fits = Math.floor(MAX_CARDS_PER_REQUEST / cardsPerTopLevelEntry(LAYOUT.regionsByNestingLevel));
    expect(await w.act('worldbuilding.showBacklinksRange', { kind: '1', firstRank: 0, endRank: fits + 1 })).toEqual({
        rejected: CARD_LIMIT_ERROR,
    });
    await w.act(
        'worldbuilding.navigate',
        navigation({ kind: 'entry', entry: '7' }, { backlinks: { ...backlinks, endRank: 4 } }),
    );
    await w.view<BacklinksView>(BACKLINKS_VIEW);
    expect(w.portCalls.backlinks.at(-1)).toMatchObject({ endRank: 4, loadedRanges: [] });
});

test("steps a section's range and rejects out-of-budget steps", async () => {
    const w = world(3);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    expect(await w.act('worldbuilding.stepBacklinks', { kind: '1', from: '1@7/1000', by: 1 })).toEqual({
        rejected: 'No entry open.',
    });
    await w.act('worldbuilding.navigate', navigation({ kind: 'entry', entry: '7' }, { backlinks }));
    expect(await w.act('worldbuilding.stepBacklinks', { kind: '1', from: '1@7/1005', by: 1 })).toEqual({
        changed: [BACKLINKS_VIEW],
    });
    let section = backlinksOpen(await w.view<BacklinksView>(BACKLINKS_VIEW)).sections[0];
    expect([section?.firstRank, section?.stepLanding]).toEqual([0, { occurrence: '1@7/1006', topLevelRank: 6 }]);
    await w.act('worldbuilding.stepBacklinks', { kind: '1', from: '1@7/1006', by: 30 });
    section = backlinksOpen(await w.view<BacklinksView>(BACKLINKS_VIEW)).sections[0];
    expect([section?.firstRank, section?.entries.length, section?.stepLanding]).toEqual([
        30,
        12,
        { occurrence: '1@7/1036', topLevelRank: 36 },
    ]);
    expect(w.portCalls.backlinksSteps.at(-1)).toEqual({ book: '1', entry: '7', kind: '1', from: '1@7/1006', by: 30 });
    await w.act('worldbuilding.stepBacklinks', { kind: '2', from: null, by: -1 });
    expect(backlinksOpen(await w.view<BacklinksView>(BACKLINKS_VIEW)).sections[1]?.stepLanding).toEqual({
        occurrence: '2@7/1002',
        topLevelRank: 2,
    });
    expect(await w.act('worldbuilding.stepBacklinks', { kind: '1', from: '1@7/1206', to: 'parent' })).toEqual({
        changed: [BACKLINKS_VIEW],
    });
    expect(await w.act('worldbuilding.stepBacklinks', { kind: '1', from: '2@7/1000', by: 1 })).toEqual({
        rejected: 'That list is out of date.',
        changed: [BACKLINKS_VIEW],
    });
    const far = Math.floor(MAX_CARDS_PER_REQUEST / cardsPerTopLevelEntry(LAYOUT.regionsByNestingLevel));
    expect(await w.act('worldbuilding.stepBacklinks', { kind: '1', from: '1@7/1000', by: far })).toEqual({
        rejected: CARD_LIMIT_ERROR,
    });
});

test('keeps reference rendering when moving the open entry to another world', async () => {
    const w = world(3);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    const wide = { endRank: 7, layout: { regionsByNestingLevel: [{ columns: 4, rows: 1 }], cardTextCharacters: 80 } };
    await w.act('worldbuilding.navigate', navigation({ kind: 'entry', entry: '7' }, { backlinks: wide }));
    await w.act('worldbuilding.showBacklinksRange', { kind: '1', firstRank: 40, endRank: 47 });
    await w.act('worldbuilding.moveEntryToWorld', { book: '1', entry: '7', toBook: '2' });
    await w.view<BacklinksView>(BACKLINKS_VIEW);
    expect(w.portCalls.backlinks.at(-1)).toEqual({
        book: '2',
        entry: '90',
        layout: wide.layout,
        endRank: 7,
        loadedRanges: [],
        maxCards: MAX_CARDS_PER_REQUEST,
    });
});

test('validates reference schemas', () => {
    const ok = (type: keyof typeof actions, payload: unknown) => v.safeParse(actions[type], payload).success;
    expect(ok('worldbuilding.showBacklinksRange', { kind: '1', firstRank: 0, endRank: 10 })).toBe(true);
    expect(ok('worldbuilding.showBacklinksRange', { kind: 'in', firstRank: 0, endRank: 10 })).toBe(false);
    expect(ok('worldbuilding.showBacklinksRange', { kind: '1', firstRank: 10, endRank: 0 })).toBe(false);
    expect(ok('worldbuilding.stepBacklinks', { kind: '1', from: '1@7/12/34/+', by: -2 })).toBe(true);
    expect(ok('worldbuilding.stepBacklinks', { kind: '1', from: null, by: 1 })).toBe(true);
    expect(ok('worldbuilding.stepBacklinks', { kind: '1', from: '12/34', by: 1 })).toBe(false);
    expect(ok('worldbuilding.stepBacklinks', { kind: '1', from: '1@7', by: 1 })).toBe(false);
    expect(ok('worldbuilding.stepBacklinks', { kind: '1', from: null, to: 'parent' })).toBe(false);
    expect(ok('worldbuilding.stepBacklinks', { kind: '1', from: '1@7/12', to: 'firstChild' })).toBe(true);
    const at = { book: '1', entry: '7' };
    const fits = Math.floor(MAX_CARDS_PER_REQUEST / cardsPerTopLevelEntry(LAYOUT.regionsByNestingLevel));
    expect(
        ok(
            'worldbuilding.navigate',
            navigation({ kind: 'entry', ...at }, { backlinks: { ...backlinks, endRank: fits } }),
        ),
    ).toBe(true);
    expect(
        ok(
            'worldbuilding.navigate',
            navigation({ kind: 'entry', ...at }, { backlinks: { ...backlinks, endRank: fits + 1 } }),
        ),
    ).toBe(false);
    const make = { book: '1', after: null, name: null, relation: null, loopCheckLimit: 10 };
    expect(ok('worldbuilding.createEntry', { ...make, open: null })).toBe(true);
    expect(ok('worldbuilding.createEntry', { ...make, open: true })).toBe(false);
});

const inSaltmarrow = { kind: '1', target: '8', depth: 'anyDepth' } as const;
const filter = { book: '1', query: 'lamp', chips: [inSaltmarrow], pageSize: 2 };

test('opens filter results at their first page', async () => {
    const w = world(3);
    expect(await w.act('worldbuilding.setFilter', filter)).toEqual({ rejected: 'No world open.' });
    expect(await w.view<ResultsView>(RESULTS_VIEW)).toEqual({ book: null });
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    expect(await w.act('worldbuilding.setFilter', { ...filter, book: '2' })).toEqual({
        rejected: 'That world isn’t open.',
    });
    expect(await w.act('worldbuilding.setFilter', { ...filter, chips: [{ ...inSaltmarrow, target: '999' }] })).toEqual({
        rejected: 'Entry not found.',
    });
    expect(await w.act('worldbuilding.setFilter', filter)).toEqual({
        changed: [AXES_VIEW],
        opensViews: [RESULTS_VIEW],
    });
    expect(await w.view<ResultsView>(RESULTS_VIEW)).toEqual({
        book: '1',
        generation: 1,
        filter: {
            query: 'lamp',
            chips: [
                { kind: '1', kindName: 'in', target: named('8', 'name 8'), targetDeleted: false, depth: 'anyDepth' },
            ],
        },
        pages: [{ cursor: null, entries: [resultCard(0), resultCard(1)], next: '1.c2' }],
    });
    expect(w.portCalls.results.at(-1)).toEqual({
        book: '1',
        groupBy: '1',
        layout: LAYOUT,
        query: 'lamp',
        chips: [inSaltmarrow],
        pageSize: 2,
        from: null,
        pages: 1,
        walkSteps: WALK_STEPS_PER_REQUEST,
    });
    await w.act('worldbuilding.navigate', navigation({ kind: 'entry', entry: '7' }, { backlinks }));
    expect(await w.act('worldbuilding.setFilter', filter)).toEqual({
        changed: [ENTRY_VIEW, BACKLINKS_VIEW, AXES_VIEW],
        opensViews: [RESULTS_VIEW],
    });
    expect(await w.view<EntryView>(ENTRY_VIEW)).toEqual({ book: null });
    expect(await w.act('worldbuilding.setFilter', { ...filter, query: ' ', chips: [] })).toEqual({
        changed: [RESULTS_VIEW, AXES_VIEW],
    });
    expect(await w.view<ResultsView>(RESULTS_VIEW)).toEqual({ book: null });
    expect(await w.act('worldbuilding.setFilter', { ...filter, query: '' })).toMatchObject({
        opensViews: [RESULTS_VIEW],
    });
});

test('caches the requested pages from the first cursor', async () => {
    const w = world(3);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    await w.act('worldbuilding.setFilter', filter);
    let view = await w.view<ResultsView>(RESULTS_VIEW);
    const pagesOf = (view: ResultsView) =>
        'pages' in view ? view.pages.map((page) => [page.cursor, page.next, page.entries.map((e) => e.entry)]) : [];
    expect(pagesOf(view)).toEqual([[null, '1.c2', ['300', '301']]]);
    expect(await w.act('worldbuilding.showResults', { from: null, pages: 4 })).toEqual({ changed: [RESULTS_VIEW] });
    view = await w.view<ResultsView>(RESULTS_VIEW);
    expect(pagesOf(view)).toEqual([
        [null, '1.c2', ['300', '301']],
        ['1.c2', '1.c4', ['302', '303']],
        ['1.c4', null, ['304']],
    ]);
    expect(w.portCalls.results.at(-1)).toMatchObject({ from: null, pages: 4 });
    expect(await w.act('worldbuilding.showResults', { from: '1.c4', pages: 1 })).toEqual({ changed: [RESULTS_VIEW] });
    expect(pagesOf(await w.view<ResultsView>(RESULTS_VIEW))).toEqual([['1.c4', null, ['304']]]);
    expect(await w.act('worldbuilding.showResults', { from: '1.c2', pages: 1 })).toEqual({ changed: [RESULTS_VIEW] });
    expect(pagesOf(await w.view<ResultsView>(RESULTS_VIEW))).toEqual([['1.c2', '1.c4', ['302', '303']]]);
    expect(w.portCalls.results.at(-1)).toMatchObject({ from: 'c2', pages: 1 });
    await w.act('worldbuilding.setFilter', { ...filter, query: 'oil' });
    expect(await w.act('worldbuilding.showResults', { from: '1.c2', pages: 1 })).toEqual({
        rejected: 'Results are out of date.',
        changed: [RESULTS_VIEW],
    });
    expect(await w.view<ResultsView>(RESULTS_VIEW)).toMatchObject({ generation: 2 });
    expect(pagesOf(await w.view<ResultsView>(RESULTS_VIEW))).toEqual([[null, '2.c2', ['300', '301']]]);
    expect(await w.other('worldbuilding.showResults', { from: null, pages: 1 })).toEqual({
        rejected: 'Nothing to search for.',
        changed: [RESULTS_VIEW],
    });
});

test("rejects a run over one request's budget", async () => {
    const half = Math.floor(MAX_CARDS_PER_REQUEST / 2);
    const w = world(3, { results: 2 * MAX_CARDS_PER_REQUEST });
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    await w.act('worldbuilding.setFilter', { ...filter, pageSize: half });
    expect(await w.act('worldbuilding.showResults', { from: null, pages: 2 })).toEqual({ changed: [RESULTS_VIEW] });
    expect(await w.act('worldbuilding.showResults', { from: `1.c${half}`, pages: 3 })).toEqual({
        rejected: CARD_LIMIT_ERROR,
    });
});

test('shows a chip for a deleted entry under its last label', async () => {
    const w = world(3);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    await w.act('worldbuilding.setFilter', filter);
    await w.view<ResultsView>(RESULTS_VIEW);
    expect(await w.act('worldbuilding.deleteEntry', { book: '1', entry: '8' })).toMatchObject({
        changed: expect.arrayContaining([RESULTS_VIEW, FOUND_VIEW]),
    });
    expect(await w.view<ResultsView>(RESULTS_VIEW)).toMatchObject({
        filter: { chips: [{ target: named('8', 'name 8'), targetDeleted: true }] },
    });
});

test('refreshes results on card changes and clears them in another world', async () => {
    const w = world(3);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    await w.act('worldbuilding.setFilter', filter);
    expect(await w.act('worldbuilding.setEntryText', { version: '1', book: '1', entry: '7', text: 'x' })).toMatchObject(
        {
            changed: expect.arrayContaining([RESULTS_VIEW, FOUND_VIEW]),
        },
    );
    expect(
        await w.act('worldbuilding.addRelation', {
            book: '1',
            entry: '7',
            kind: '1',
            target: '8',
            after: null,
            before: null,
            weak: false,
            loopCheckLimit: 10,
        }),
    ).toMatchObject({ changed: expect.arrayContaining([RESULTS_VIEW]) });
    expect(await w.act('worldbuilding.renameRelationKind', { book: '1', kind: '1', name: 'within' })).toMatchObject({
        changed: expect.arrayContaining([RESULTS_VIEW]),
    });
    expect(await w.act('worldbuilding.navigate', overviewNavigation({ ...open, groupBy: null }))).toEqual({
        changed: [],
        opensViews: WORLD_VIEWS,
        own: [OVERVIEW_VIEW, WORLD_VIEW, VIEWS_VIEW],
    });
    expect(await w.view<ResultsView>(RESULTS_VIEW)).toMatchObject({ book: '1' });
    expect(w.portCalls.results.at(-1)).toMatchObject({ groupBy: null });
    expect(await w.act('worldbuilding.navigate', overviewNavigation({ ...open, book: '2' }))).toMatchObject({
        changed: [],
        opensViews: WORLD_VIEWS,
    });
    expect(await w.view<ResultsView>(RESULTS_VIEW)).toEqual({ book: null });
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    await w.act('worldbuilding.setFilter', filter);
    await w.act('worldbuilding.findEntries', { book: '1', query: 'na' });
    await w.act('worldbuilding.deleteWorld', { book: '1' });
    expect(await w.view<ResultsView>(RESULTS_VIEW)).toEqual({ book: null });
    expect(await w.view<FoundView>(FOUND_VIEW)).toEqual({ book: null });
});

test("finds an entry's best matches with one request per query", async () => {
    const w = world(3);
    expect(await w.view<FoundView>(FOUND_VIEW)).toEqual({ book: null });
    expect(await w.act('worldbuilding.findEntries', { book: '1', query: 'na' })).toEqual({
        changed: [],
        opensViews: [FOUND_VIEW],
    });
    expect(await w.view<FoundView>(FOUND_VIEW)).toEqual({
        book: '1',
        query: 'na',
        entries: [{ label: named('7', 'name 7'), picture: null, relations: [] }],
        next: null,
    });
    expect(w.portCalls.found).toEqual([{ book: '1', query: 'na', limit: FOUND_PER_QUERY }]);
    expect(await w.otherView<FoundView>(FOUND_VIEW)).toEqual({ book: null });
});

test('validates search schemas', () => {
    const accepts = (type: string, payload: unknown) =>
        v.safeParse(actions[type as keyof typeof actions] as v.GenericSchema, payload).success;
    expect(accepts('worldbuilding.setFilter', filter)).toBe(true);
    expect(accepts('worldbuilding.setFilter', { ...filter, chips: [{ ...inSaltmarrow, depth: 'deep' }] })).toBe(false);
    expect(accepts('worldbuilding.setFilter', { ...filter, chips: [{ ...inSaltmarrow, kind: '0' }] })).toBe(false);
    expect(accepts('worldbuilding.setFilter', { ...filter, pageSize: 0 })).toBe(false);
    expect(accepts('worldbuilding.setFilter', { ...filter, pageSize: MAX_CARDS_PER_REQUEST + 1 })).toBe(false);
    expect(accepts('worldbuilding.showResults', { from: null, pages: 0 })).toBe(false);
    expect(accepts('worldbuilding.showResults', { from: '', pages: 1 })).toBe(false);
    expect(accepts('worldbuilding.showResults', { from: '1.c2', pages: 2 })).toBe(true);
    expect(accepts('worldbuilding.showResults', { from: null, pages: MAX_CARDS_PER_REQUEST + 1 })).toBe(false);
    expect(accepts('worldbuilding.findEntries', { book: 'x', query: '' })).toBe(false);
});

test('marks an imported book from its header suggestion', async () => {
    const w = world(3);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    const cardViews = [
        OVERVIEW_VIEW,
        RESULTS_VIEW,
        ENTRY_VIEW,
        BACKLINKS_VIEW,
        SELECTION_VIEW,
        AXES_VIEW,
        FOUND_VIEW,
        WORLD_VIEW,
        LAST_CHANGE_VIEW,
    ];
    expect(await w.act('worldbuilding.markTitleKeysAsNames', { book: '1' })).toEqual({
        changed: cardViews,
        own: [WORLD_VIEW, LAST_CHANGE_VIEW],
    });
    expect(w.portCalls.nameSuggestion).toEqual([['mark', '1']]);
    expect(await w.view<WorldView>(WORLD_VIEW)).toMatchObject({ nameSuggestion: { running: 'marking', marked: 1000 } });
    expect(await w.view<LastChangeView>(LAST_CHANGE_VIEW)).toEqual({
        ...NOTHING_CHANGED,
        markedTitleKeys: { book: '1' },
    });
    expect(await w.otherView<LastChangeView>(LAST_CHANGE_VIEW)).toEqual(NOTHING_CHANGED);
    expect(await w.act('worldbuilding.markTitleKeysAsNames', { book: '1' })).toEqual({
        rejected: 'This world offers no names to mark.',
        changed: [WORLD_VIEW],
    });
    expect(await w.act('worldbuilding.undoMarkTitleKeysAsNames', { book: '1' })).toEqual({
        changed: cardViews,
        own: [WORLD_VIEW, LAST_CHANGE_VIEW],
    });
    expect(await w.view<LastChangeView>(LAST_CHANGE_VIEW)).toEqual(NOTHING_CHANGED);
    expect(await w.view<WorldView>(WORLD_VIEW)).toMatchObject({ nameSuggestion: { running: 'undoing' } });
    expect(await w.act('worldbuilding.undoMarkTitleKeysAsNames', { book: '1' })).toEqual({
        rejected: 'Nothing was marked to take back.',
        changed: [WORLD_VIEW],
    });
    expect(await w.act('worldbuilding.markTitleKeysAsNames', { book: '9' })).toEqual({
        rejected: 'World not found.',
        changed: [WORLDS_VIEW],
    });
});

test('hides the suggestion once dismissed', async () => {
    const w = world(3);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    await w.act('worldbuilding.createRelationKind', { book: '1', name: 'in' });
    expect(await w.act('worldbuilding.declineNameSuggestion', { book: '1' })).toEqual({ changed: [WORLD_VIEW] });
    expect(await w.view<WorldView>(WORLD_VIEW)).toMatchObject({ nameSuggestion: null });
    expect((await w.view<LastChangeView>(LAST_CHANGE_VIEW)).createdKind).toEqual({ book: '1', kind: '2' });
    expect(v.safeParse(actions['worldbuilding.declineNameSuggestion'], { book: 'one' }).success).toBe(false);
});

test('picks entries as exceptions to an empty selection', async () => {
    const w = world(3);
    const pick = (entries: string[], selected: boolean, book = '1') =>
        w.act('worldbuilding.select', { book, entries, selected });
    expect(await pick(['7'], true)).toEqual({ rejected: 'No world open.' });
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    expect(await w.view<SelectionView>(SELECTION_VIEW)).toEqual({ book: null });
    expect(await pick(['7', '8'], true, '2')).toEqual({ rejected: 'That world isn’t open.' });
    expect(await pick(['7', '8', '7'], true)).toEqual({ changed: [SELECTION_VIEW] });
    expect(await w.view<SelectionView>(SELECTION_VIEW)).toEqual({
        book: '1',
        base: 'none',
        except: ['7', '8'],
        matching: null,
        matchingCapped: false,
    });
    expect(await w.otherView<SelectionView>(SELECTION_VIEW)).toEqual({ book: null });
    await pick(['7'], false);
    expect(await w.view<SelectionView>(SELECTION_VIEW)).toMatchObject({ base: 'none', except: ['8'] });
    await pick(['7'], true);
    await w.act('worldbuilding.deleteEntry', { book: '1', entry: '8' });
    expect(await w.view<SelectionView>(SELECTION_VIEW)).toMatchObject({ base: 'none', except: ['7'] });
    await pick(['7', '8'], false);
    expect(await w.view<SelectionView>(SELECTION_VIEW)).toEqual({ book: null });
    await pick(['7'], true);
    expect(await w.act('worldbuilding.selectNone', { book: '1' })).toEqual({ changed: [SELECTION_VIEW] });
    expect(await w.view<SelectionView>(SELECTION_VIEW)).toEqual({ book: null });
});

test('selects all matching entries with exceptions', async () => {
    const w = world(3);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    expect(await w.act('worldbuilding.selectAllMatching', { book: '1' })).toEqual({ changed: [SELECTION_VIEW] });
    expect(await w.view<SelectionView>(SELECTION_VIEW)).toEqual({
        book: '1',
        base: 'matching',
        except: [],
        matching: 1000,
        matchingCapped: true,
    });
    expect(w.portCalls.selections.at(-1)).toEqual({ book: '1', base: 'matching', filter: null, except: [] });

    expect(await w.act('worldbuilding.setFilter', filter)).toEqual({
        changed: [AXES_VIEW, SELECTION_VIEW],
        opensViews: [RESULTS_VIEW],
    });
    expect(await w.view<SelectionView>(SELECTION_VIEW)).toEqual({ book: null });
    await w.act('worldbuilding.selectAllMatching', { book: '1' });
    expect(w.portCalls.selections).toHaveLength(1);
    expect(await w.view<SelectionView>(SELECTION_VIEW)).toMatchObject({ matching: 5, matchingCapped: false });
    expect(w.portCalls.selections.at(-1)).toEqual({
        book: '1',
        base: 'matching',
        filter: { query: 'lamp', chips: [{ kind: '1', target: '8', depth: 'anyDepth' }] },
        except: [],
    });
    await w.act('worldbuilding.select', { book: '1', entries: ['301', '302'], selected: false });
    expect(await w.view<SelectionView>(SELECTION_VIEW)).toMatchObject({ except: ['301', '302'], matching: 3 });
    await w.act('worldbuilding.select', { book: '1', entries: ['302'], selected: true });
    expect(await w.view<SelectionView>(SELECTION_VIEW)).toMatchObject({ base: 'matching', except: ['301'] });

    expect(await w.act('worldbuilding.setFilter', { ...filter, query: '', chips: [] })).toEqual({
        changed: [RESULTS_VIEW, AXES_VIEW, SELECTION_VIEW],
    });
    expect(await w.view<SelectionView>(SELECTION_VIEW)).toEqual({ book: null });

    await w.act('worldbuilding.select', { book: '1', entries: ['7'], selected: true });
    expect(await w.act('worldbuilding.setFilter', filter)).toEqual({
        changed: [AXES_VIEW],
        opensViews: [RESULTS_VIEW],
    });
    expect(await w.view<SelectionView>(SELECTION_VIEW)).toMatchObject({ base: 'none', except: ['7'] });
    await w.act('worldbuilding.navigate', overviewNavigation({ ...open, book: '2' }));
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    expect(await w.view<SelectionView>(SELECTION_VIEW)).toEqual({ book: null });
});

test('caps picking at one request of cards', async () => {
    const w = world(3);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    const many = Array.from({ length: PICKED_AT_MOST }, (_, i) => String(1000 + i));
    expect(await w.act('worldbuilding.select', { book: '1', entries: many, selected: true })).toEqual({
        changed: [SELECTION_VIEW],
    });
    expect(await w.act('worldbuilding.select', { book: '1', entries: ['7'], selected: true })).toEqual({
        rejected: `Select up to ${PICKED_AT_MOST} entries one at a time, or use Select all.`,
    });
    await w.act('worldbuilding.selectAllMatching', { book: '1' });
    expect(await w.act('worldbuilding.select', { book: '1', entries: many, selected: false })).toEqual({
        changed: [SELECTION_VIEW],
    });
});

test('restores each delete once by its own undo', async () => {
    const w = world(3);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    const del = async (entry: string) => {
        await w.act('worldbuilding.select', { book: '1', entries: [entry], selected: true });
        return (await w.act('worldbuilding.bulk', { book: '1', action: { delete: true }, loopCheckLimit: 10 })) as {
            outcome: { deleted: { book: string; set: string } };
        };
    };
    const first = await del('7');
    expect(first.outcome).toEqual({ deleted: { book: '1', set: '101', one: null } });
    const second = await del('8');
    expect(await w.act('worldbuilding.undoDelete', { book: '1', set: '101' })).toMatchObject({
        changed: expect.any(Array),
    });
    expect(await w.act('worldbuilding.undoDelete', { book: '1', set: '101' })).toEqual({
        rejected: 'Nothing to undo.',
    });
    expect(await w.act('worldbuilding.undoDelete', second.outcome.deleted)).toMatchObject({
        changed: expect.any(Array),
    });
    expect(await w.act('worldbuilding.undoDelete', { book: '1', set: '0' })).toEqual({ rejected: 'Nothing to undo.' });
    expect(w.portCalls.restoredDeleted).toEqual([
        { book: '1', set: '101', session: 's' },
        { book: '1', set: '101', session: 's' },
        { book: '1', set: '102', session: 's' },
    ]);
});

test('runs a bulk action over the selection and clears it', async () => {
    const w = world(3);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    const moveTo = { moveTo: { kind: '1', target: '8' } };
    expect(await w.act('worldbuilding.bulk', { book: '1', action: moveTo, loopCheckLimit: 400 })).toEqual({
        rejected: 'Nothing selected.',
        changed: [SELECTION_VIEW],
    });
    await w.act('worldbuilding.selectAllMatching', { book: '1' });
    await w.act('worldbuilding.select', { book: '1', entries: ['7'], selected: false });
    const rejected = { moveTo: { kind: '1', target: '999' } };
    expect(await w.act('worldbuilding.bulk', { book: '1', action: rejected, loopCheckLimit: 400 })).toEqual({
        rejected: "The target isn't an entry of this world.",
    });
    expect(await w.view<SelectionView>(SELECTION_VIEW)).toMatchObject({ base: 'matching', except: ['7'] });

    expect(await w.view<BulkJobsView>(BULK_JOBS_VIEW)).toEqual({ book: '1', jobs: [] });
    expect(await w.act('worldbuilding.bulk', { book: '1', action: moveTo, loopCheckLimit: 400 })).toEqual({
        changed: [
            OVERVIEW_VIEW,
            RESULTS_VIEW,
            FOUND_VIEW,
            WORLDS_VIEW,
            WORLD_VIEW,
            SELECTION_VIEW,
            ENTRY_VIEW,
            BACKLINKS_VIEW,
            AXES_VIEW,
            BULK_JOBS_VIEW,
            LAST_CHANGE_VIEW,
        ],
        own: [SELECTION_VIEW, BULK_JOBS_VIEW, LAST_CHANGE_VIEW],
    });
    expect(w.portCalls.bulk.at(-1)).toEqual({
        selection: { book: '1', base: 'matching', filter: null, except: ['7'] },
        action: moveTo,
        loopCheckLimit: 400,
        session: 's',
    });
    expect(await w.view<SelectionView>(SELECTION_VIEW)).toEqual({ book: null });
    expect(await w.view<LastChangeView>(LAST_CHANGE_VIEW)).toEqual({
        ...NOTHING_CHANGED,
        unreachableLoops: [LOOP_OF_7],
    });
    expect(await w.view<BulkJobsView>(BULK_JOBS_VIEW)).toEqual({
        book: '1',
        jobs: [{ job: '1', action: moveTo, target: null, done: 1000 }],
    });
    expect(await w.otherView<BulkJobsView>(BULK_JOBS_VIEW)).toEqual({ book: null });
});

test('validates selection schemas', () => {
    const ok = (type: string, payload: unknown) =>
        v.safeParse(actions[type as keyof typeof actions] as v.GenericSchema, payload).success;
    expect(ok('worldbuilding.select', { book: '1', entries: [], selected: true })).toBe(false);
    expect(ok('worldbuilding.select', { book: '1', entries: ['x'], selected: true })).toBe(false);
    const tooMany = Array.from({ length: PICKED_AT_MOST + 1 }, (_, i) => String(i));
    expect(ok('worldbuilding.select', { book: '1', entries: tooMany, selected: true })).toBe(false);
    const bulk = (action: unknown) => ok('worldbuilding.bulk', { book: '1', action, loopCheckLimit: 10 });
    expect(bulk({ delete: true })).toBe(true);
    expect(bulk({ delete: false })).toBe(false);
    expect(bulk({ set: { order: 5, position: 4 } })).toBe(true);
    expect(bulk({ set: {} })).toBe(false);
    expect(bulk({ set: { content: 'x' } })).toBe(false);
    expect(bulk({ alsoPutIn: { kind: '1', target: '8' } })).toBe(true);
    expect(bulk({ moveTo: { kind: '0', target: '8' } })).toBe(false);
    expect(bulk({ delete: true, moveTo: { kind: '1', target: '8' } })).toBe(false);
});

// A tab at the most every view can read: the widest overview, a results run of one read's cards, a selection of every
// match but one read's picked entries, an entry open with the widest sections and the most mention pages, a key's
// keyEntries and a target search shown.
async function atTheMost() {
    const w = world(3, { results: 10 * MAX_CARDS_PER_REQUEST });
    const widest = Math.floor(MAX_CARDS_PER_REQUEST / cardsPerTopLevelEntry(LAYOUT.regionsByNestingLevel));
    const widestRange = { endRank: widest, layout: LAYOUT };
    const picked = Array.from({ length: PICKED_AT_MOST }, (_, at) => String(1000 + at));
    for (const [type, payload] of [
        ['worldbuilding.navigate', overviewNavigation({ ...open, around: '7' })],
        ['worldbuilding.setViewport', { layout: LAYOUT, ahead: 2 * PAGE }],
        ['worldbuilding.setFilter', { ...filter, pageSize: MAX_CARDS_PER_REQUEST }],
        ['worldbuilding.selectAllMatching', { book: '1' }],
        ['worldbuilding.select', { book: '1', entries: picked, selected: false }],
        ['worldbuilding.navigate', navigation({ kind: 'entry', entry: '7' }, { backlinks: widestRange })],
        ['worldbuilding.showMentions', { from: null, pages: MENTION_PAGES_AT_MOST }],
        ['worldbuilding.showKeyEntries', { book: '1', entry: '7', key: 'Ilse' }],
        ['worldbuilding.findEntries', { book: '1', query: 'lamp' }],
    ] as const) {
        expect(await w.act(type, payload)).not.toHaveProperty('rejected');
    }
    return { w, widest, widestRange };
}

// The reads of an answer's first part: the action's own work and the views it names its own.
async function firstPartReads(w: Awaited<ReturnType<typeof atTheMost>>['w'], action: () => Promise<ActionResult>) {
    w.reads.count = 0;
    const result = await action();
    const own = result.own ?? [...(result.changed ?? []), ...('opensViews' in result ? (result.opensViews ?? []) : [])];
    const ofTheAction = w.reads.count;
    let ofTheViews = 0;
    for (const key of own) ofTheViews += (await w.readsPerPart(key))[0] ?? 0;
    return ofTheAction + ofTheViews;
}

test("keeps every action's first part within one part's budget", async () => {
    const most = LOOP_CHECK_VISITS_PER_WRITE;
    const relation = { book: '1', entry: '7', kind: '1', target: '8', loopCheckLimit: most };
    const farthest = Math.floor(STEP_CARDS_AT_MOST / cardsPerTopLevelEntry(LAYOUT.regionsByNestingLevel));
    // Each action, with what another tab did first.
    const cases: [string, (view: Awaited<ReturnType<typeof atTheMost>>) => unknown, [string, unknown]?][] = [
        [
            'worldbuilding.navigate',
            ({ widestRange }) => navigation({ kind: 'entry', entry: '8' }, { backlinks: widestRange }),
        ],
        ['worldbuilding.navigate', () => navigation({ kind: 'back' })],
        ['worldbuilding.showMentions', () => ({ from: null, pages: MENTION_PAGES_AT_MOST })],
        ['worldbuilding.showBacklinksRange', ({ widest }) => ({ kind: '1', firstRank: 0, endRank: widest })],
        ['worldbuilding.stepBacklinks', () => ({ kind: '1', from: null, by: farthest - 1 })],
        ['worldbuilding.navigate', () => overviewNavigation({ ...open, around: '7' })],
        ['worldbuilding.setViewport', () => ({ layout: LAYOUT, ahead: 3 * PAGE })],
        ['worldbuilding.addRelation', () => ({ ...relation, after: null, before: null, weak: false })],
        ['worldbuilding.moveRelation', () => ({ ...relation, newTarget: '7', after: null, before: null })],
        ['worldbuilding.removeRelation', () => relation],
        ['worldbuilding.setRelationWeak', () => ({ ...relation, weak: true })],
        ['worldbuilding.setEntryText', () => ({ version: '1', book: '1', entry: '7', text: 'Ilse keeps the lamp.' })],
        ['worldbuilding.setEntrySettings', () => ({ version: '1', book: '1', entry: '7', fields: { order: 5 } })],
        [
            'worldbuilding.createEntry',
            ({ widestRange }) => ({
                book: '1',
                after: '7',
                name: 'Varro',
                relation: { kind: '1', target: '8' },
                open: { backlinks: widestRange },
                loopCheckLimit: most,
            }),
        ],
        [
            'worldbuilding.createEntry',
            () => ({ book: '1', after: '7', name: 'Varro', relation: null, open: null, loopCheckLimit: most }),
        ],
        ['worldbuilding.deleteEntry', () => ({ book: '1', entry: '8' })],
        ['worldbuilding.deleteEntry', () => ({ book: '1', entry: '7' })],
        [
            'worldbuilding.restoreEntry',
            () => ({ book: '1', entry: '7' }),
            ['worldbuilding.deleteEntry', { book: '1', entry: '7' }],
        ],
        [
            'worldbuilding.restoreEntry',
            () => ({ book: '1', entry: '8' }),
            ['worldbuilding.deleteEntry', { book: '1', entry: '8' }],
        ],
        ['worldbuilding.moveEntryToWorld', () => ({ book: '1', entry: '7', toBook: '2' })],
        ['worldbuilding.moveEntryToWorld', () => ({ book: '1', entry: '8', toBook: '2' })],
        ['worldbuilding.renameRelationKind', () => ({ book: '1', kind: '1', name: 'within' })],
        [
            'worldbuilding.mergeRelationKind',
            () => ({ book: '1', kind: '1', into: '2' }),
            ['worldbuilding.createRelationKind', { book: '1', name: 'within' }],
        ],
        ['worldbuilding.setFilter', () => ({ ...filter, pageSize: MAX_CARDS_PER_REQUEST })],
        ['worldbuilding.showResults', () => ({ from: null, pages: 1 })],
        ['worldbuilding.findEntries', () => ({ book: '1', query: 'lamp' })],
        ['worldbuilding.select', () => ({ book: '1', entries: ['7'], selected: true })],
        ['worldbuilding.selectAllMatching', () => ({ book: '1' })],
        ['worldbuilding.bulk', () => ({ book: '1', action: { delete: true }, loopCheckLimit: most })],
        ['worldbuilding.markTitleKeysAsNames', () => ({ book: '1' })],
        ['worldbuilding.createWorld', () => ({ name: 'World 3', overview: { layout: LAYOUT, ahead: PAGE } })],
        ['worldbuilding.deleteWorld', () => ({ book: '1' })],
        ['worldbuilding.deleteWorld', () => ({ book: '2' })],
    ];
    for (const [type, payload, before] of cases) {
        const view = await atTheMost();
        if (before) await view.w.other(...before);
        let rejected: string | null = null;
        const reads = await firstPartReads(view.w, async () => {
            const result = await view.w.act(type, payload(view));
            rejected = 'rejected' in result ? result.rejected : null;
            return result;
        });
        expect({ type, rejected, withinTheBudget: reads <= READS_PER_REQUEST }).toEqual({
            type,
            rejected: null,
            withinTheBudget: true,
        });
    }
});

test("keeps later and pushed parts within one part's budget", async () => {
    const { w } = await atTheMost();
    for (const key of w.views) {
        const parts = await w.readsPerPart(key);
        expect({ key, withinTheBudget: parts.every((reads) => reads <= READS_PER_REQUEST) }).toEqual({
            key,
            withinTheBudget: true,
        });
    }
});

test('keeps a job step and its loop check within budget', () => {
    expect(WALK_STEPS_PER_REQUEST + LOOP_CHECK_VISITS_PER_WRITE * READS_PER_LOOP_CHECK_VISIT).toBeLessThanOrEqual(
        READS_PER_REQUEST - READS_OF_BOUNDED_LABELS,
    );
});

test("limits a part to one action and one view's bounded requests", () => {
    expect(READS_PER_ACTION + READS_PER_VIEW + READS_OF_BOUNDED_LABELS + NAME_STYLE_READS_PER_PART).toBeLessThanOrEqual(
        READS_PER_REQUEST,
    );
    expect(LOOP_CHECK_VISITS_PER_WRITE * READS_PER_LOOP_CHECK_VISIT).toBeLessThanOrEqual(READS_PER_ACTION);
    expect(STEP_CARDS_AT_MOST * READS_PER_CARD).toBeLessThanOrEqual(READS_PER_ACTION);
    expect(WALK_STEPS_PER_REQUEST).toBeLessThanOrEqual(READS_PER_ACTION);
    expect(MAX_CARDS_PER_REQUEST * READS_PER_RENDERED_CARD).toBeLessThanOrEqual(READS_PER_VIEW);
    expect(MAX_CARDS_PER_REQUEST * READS_PER_RENDERED_CARD + WALK_STEPS_PER_REQUEST).toBeLessThanOrEqual(
        READS_PER_ACTION + READS_PER_VIEW,
    );
    expect(
        TEXT_LINK_READS_PER_REQUEST + Math.ceil(TEXT_LINK_READS_PER_REQUEST / 2) * READS_PER_NAME_STYLE,
    ).toBeLessThanOrEqual(TEXT_LINK_READ_BUDGET);
    expect(TEXT_LINK_READ_BUDGET + MENTION_CHECKS_PER_REQUEST * READS_PER_MENTION_CHECK).toBeLessThanOrEqual(
        READS_PER_VIEW,
    );
    expect(PICKED_AT_MOST + SELECTION_WALK_STEPS).toBeLessThanOrEqual(READS_PER_VIEW);
});

const upload = (name: string): Upload => ({ path: `/tmp/${name}`, name, type: 'image/png', size: 10 });
const currentWorld = { layout: LAYOUT, ahead: 20 };

test('opens a world and entry by name and uid', async () => {
    const w = world(1000);
    expect(
        await w.act(
            'worldbuilding.navigate',
            navigation(
                { kind: 'named', world: 'World 1', uid: null },
                { overview: currentWorld, backlinks: backlinks },
            ),
        ),
    ).toEqual({ changed: [], opensViews: WORLD_VIEWS, own: [OVERVIEW_VIEW, WORLD_VIEW, VIEWS_VIEW] });
    expect(await w.view<WorldView>(WORLD_VIEW)).toMatchObject({ id: '1' });
    expect(await w.view<EntryView>(ENTRY_VIEW)).toEqual({ book: null });
    expect(
        await w.act(
            'worldbuilding.navigate',
            navigation({ kind: 'named', world: 'World 1', uid: 7 }, { overview: currentWorld, backlinks: backlinks }),
        ),
    ).toEqual({
        changed: [],
        opensViews: [...WORLD_VIEWS, ENTRY_VIEW, BACKLINKS_VIEW],
        own: [WORLD_VIEW, ENTRY_VIEW],
    });
    expect(await w.view<EntryView>(ENTRY_VIEW)).toMatchObject({ book: '1', entry: '7', deleted: false });
    expect(
        await w.act(
            'worldbuilding.navigate',
            navigation(
                { kind: 'named', world: 'Nowhere', uid: null },
                { overview: currentWorld, backlinks: backlinks },
            ),
        ),
    ).toEqual({ rejected: 'World not found.', changed: [WORLDS_VIEW] });
    expect(
        await w.act(
            'worldbuilding.navigate',
            navigation({ kind: 'named', world: 'World 1', uid: 3 }, { overview: currentWorld, backlinks: backlinks }),
        ),
    ).toEqual({ rejected: 'Entry not found.' });
    expect(
        await w.act(
            'worldbuilding.navigate',
            navigation(
                { kind: 'named', world: 'World 1', uid: null },
                { overview: currentWorld, backlinks: backlinks },
            ),
        ),
    ).toEqual({
        changed: [ENTRY_VIEW, BACKLINKS_VIEW],
        opensViews: WORLD_VIEWS,
        own: [OVERVIEW_VIEW, WORLD_VIEW, VIEWS_VIEW, ENTRY_VIEW, BACKLINKS_VIEW],
    });
    expect(await w.view<EntryView>(ENTRY_VIEW)).toEqual({ book: null });
});

test("opens a character's lorebook as a world naming its character", async () => {
    const w = world(1000);
    expect(
        await w.act(
            'worldbuilding.navigate',
            navigation({ kind: 'character', character: '42' }, { overview: currentWorld }),
        ),
    ).toEqual({
        changed: [],
        opensViews: WORLD_VIEWS,
        own: [OVERVIEW_VIEW, WORLD_VIEW, VIEWS_VIEW],
    });
    expect(await w.view<WorldView>(WORLD_VIEW)).toMatchObject({
        id: '5',
        name: "Rhea's notes",
        entries: 240,
        cameWith: named('42', 'Rhea'),
    });
    expect(
        await w.act(
            'worldbuilding.navigate',
            navigation({ kind: 'character', character: '43' }, { overview: currentWorld }),
        ),
    ).toEqual({
        rejected: 'This character has no lorebook.',
    });
});

test("reports whether the tab's chat uses the world", async () => {
    const w = world(1000);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    expect(await w.view<WorldView>(WORLD_VIEW)).toMatchObject({ inCurrentChat: false });
    expect(await w.chatView<WorldView>(WORLD_VIEW)).toMatchObject({ inCurrentChat: true });
});

test('sets the world description in one action', async () => {
    const w = world(1000);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    expect(await w.act('worldbuilding.setWorldDescription', { book: '1', description: 'A drowned delta.' })).toEqual({
        changed: [WORLD_VIEW],
    });
    expect(await w.view<WorldView>(WORLD_VIEW)).toMatchObject({ description: 'A drowned delta.' });
    expect(await w.act('worldbuilding.setWorldDescription', { book: '3', description: '' })).toEqual({
        rejected: 'World not found.',
        changed: [WORLDS_VIEW],
    });
});

test('uploads and removes world and entry pictures', async () => {
    const w = world(1000);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    expect(await w.act('worldbuilding.setPicture', { book: '1', entry: null })).toEqual({
        rejected: 'Choose a picture.',
    });
    expect(await w.act('worldbuilding.setPicture', { book: '1', entry: null }, upload('coast.png'))).toEqual({
        changed: [WORLD_VIEW, WORLDS_VIEW],
        own: [WORLD_VIEW],
    });
    expect(await w.view<WorldView>(WORLD_VIEW)).toMatchObject({ picture: '/stored-images/coast.png' });
    expect((await w.view<WorldsView>(WORLDS_VIEW)).worlds[0]).toMatchObject({ picture: '/stored-images/coast.png' });
    expect(await w.act('worldbuilding.setPicture', { book: '1', entry: '7' }, upload('ilse.png'))).toEqual({
        changed: [OVERVIEW_VIEW, RESULTS_VIEW, ENTRY_VIEW, BACKLINKS_VIEW, SELECTION_VIEW, AXES_VIEW, CARD_VIEW],
        own: [ENTRY_VIEW],
    });
    await w.act('worldbuilding.navigate', navigation({ kind: 'entry', entry: '7' }, { backlinks }));
    expect(await w.view<OpenEntryView>(ENTRY_VIEW)).toMatchObject({ picture: '/stored-images/ilse.png' });
    expect(await w.act('worldbuilding.setPicture', { book: '1', entry: '7' }, upload('notes.txt'))).toEqual({
        rejected: 'That file is no image: send a PNG, JPEG, WebP or GIF.',
    });
    await w.act('worldbuilding.removePicture', { book: '1', entry: '7' });
    expect(await w.view<OpenEntryView>(ENTRY_VIEW)).toMatchObject({ picture: null });
    expect(await w.act('worldbuilding.removePicture', { book: '1', entry: '404' })).toMatchObject({
        rejected: 'Entry not found.',
    });
    expect(w.portCalls.pictures.at(-2)).toEqual({ book: '1', entry: '7', file: null });
});

test("shows a name's entry card on hover", async () => {
    const w = world(1000);
    expect(await w.view<CardView>(CARD_VIEW)).toEqual({ cardRequest: null, cards: [] });
    const cardRequest = { entries: [{ book: '1', entry: '7' }], reply: null };
    expect(await w.act('worldbuilding.showCard', cardRequest)).toEqual({ changed: [], opensViews: [CARD_VIEW] });
    expect(await w.view<CardView>(CARD_VIEW)).toEqual({
        cardRequest,
        cards: [
            {
                book: '1',
                entry: '7',
                label: named('7', 'name 7'),
                picture: null,
                relations: [],
                moreRelations: 0,
                title: null,
                keys: [],
                settings: null,
                text: 'Ilse keeps the lamp.',
                textCut: false,
                triggeredBy: null,
            },
        ],
    });
    const gone = { entries: [{ book: '1', entry: '404' }], reply: null };
    await w.act('worldbuilding.showCard', gone);
    expect(await w.view<CardView>(CARD_VIEW)).toEqual({ cardRequest: gone, cards: [] });
});

test('lists every entry a word triggered on its card', async () => {
    const w = world(1000);
    const cardRequest = {
        entries: [
            { book: '1', entry: '7' },
            { book: '1', entry: '404' },
            { book: '1', entry: '8' },
        ],
        reply: 'r1',
    };
    await w.act('worldbuilding.showCard', cardRequest);
    const view = await w.chatView<CardView>(CARD_VIEW);
    expect(view.cards.map(({ entry, triggeredBy }) => [entry, triggeredBy])).toEqual([
        ['7', ['Ilse', 'ledger']],
        ['8', null],
    ]);
    const noReply = { ...cardRequest, reply: null };
    await w.act('worldbuilding.showCard', noReply);
    expect((await w.view<CardView>(CARD_VIEW)).cards.every(({ triggeredBy }) => triggeredBy === null)).toBe(true);
    const tooMany = {
        entries: Array.from({ length: CARD_ENTRIES_AT_MOST + 1 }, () => ({ book: '1', entry: '7' })),
        reply: null,
    };
    expect(v.safeParse(actions['worldbuilding.showCard'], tooMany).success).toBe(false);
});

test('opens a world and entry by id', async () => {
    const w = world(1000);
    expect(
        await w.act(
            'worldbuilding.navigate',
            navigation({ kind: 'at', book: '1', entry: '7' }, { overview: currentWorld, backlinks: backlinks }),
        ),
    ).toEqual({
        changed: [],
        opensViews: [...WORLD_VIEWS, ENTRY_VIEW, BACKLINKS_VIEW],
        own: [WORLD_VIEW, ENTRY_VIEW],
    });
    expect(await w.view<EntryView>(ENTRY_VIEW)).toMatchObject({ book: '1', entry: '7', deleted: false });
    expect(
        await w.act(
            'worldbuilding.navigate',
            navigation({ kind: 'at', book: '1', entry: '404' }, { overview: currentWorld, backlinks: backlinks }),
        ),
    ).toEqual({
        rejected: 'Entry not found.',
    });
});

const savedView = (id: string, name: string, change: Partial<SavedView> = {}): SavedView => ({
    id,
    name,
    groupBy: '1',
    sort: { by: 'world', descending: false },
    drawing: 'cards',
    fields: [],
    query: '',
    chips: [],
    columns: [],
    rows: [],
    ...change,
});

const visibleRange = { layout: LAYOUT, ahead: 20 };

test("lists a world's views in tab order", async () => {
    const w = world(1000);
    w.storedViews.set('1', {
        world: [savedView('places', 'Places'), savedView('debts', 'Debts', { groupBy: '2' })],
        userViews: {
            changed: { debts: savedView('debts', 'Debts', { groupBy: '2', drawing: 'rows', fields: ['tokens'] }) },
            own: [savedView('own-1', 'Mine')],
        },
    });
    const { groupBy: _left, ...withoutGrouping } = open;
    const navigated = await w.act('worldbuilding.navigate', overviewNavigation(withoutGrouping));
    expect(navigated).toMatchObject({ own: expect.arrayContaining([VIEWS_VIEW]) });
    const cards = await w.view<OverviewView>(OVERVIEW_VIEW);
    expect(entriesOf(cards)[0]).toMatchObject({ cardSettings: { status: 'keyword', tokens: null } });
    const views = await w.view<ViewsView>(VIEWS_VIEW);
    expect(views).toMatchObject({
        book: '1',
        current: 'places',
        unsaved: false,
        tabs: [
            { id: 'places', shape: 'cards', own: false, changed: false },
            { id: 'debts', shape: 'rows', own: false, changed: true },
            { id: 'own-1', shape: 'cards', own: true, changed: false },
        ],
    });
    await w.act('worldbuilding.showView', { book: '1', view: 'debts', overview: visibleRange });
    expect((await w.view<OverviewView>(OVERVIEW_VIEW)).groupBy).toBe('2');
    const rows = await w.view<OverviewView>(OVERVIEW_VIEW);
    expect(entriesOf(rows)[0]).toMatchObject({ cardSettings: { status: 'keyword', tokens: 10 } });
    expect(await w.act('worldbuilding.showView', { book: '1', view: 'gone', overview: visibleRange })).toMatchObject({
        rejected: 'View not found.',
    });
});

test("sorts ungrouped by the view's field", async () => {
    const w = world(1000);
    w.storedViews.set('1', { world: [savedView('places', 'Places')], userViews: { changed: {}, own: [] } });
    await w.act('worldbuilding.navigate', overviewNavigation({ ...open, groupBy: undefined }));
    const titleDown = { by: 'title', descending: true } as const;
    await w.act('worldbuilding.changeView', { book: '1', change: { sort: titleDown }, overview: visibleRange });
    expect(await w.view<ViewsView>(VIEWS_VIEW)).toMatchObject({ unsaved: true, currentView: { sort: titleDown } });
    await w.view<OverviewView>(OVERVIEW_VIEW);
    expect(w.portCalls.overview.at(-1)).toMatchObject({ groupBy: '1', sort: { by: 'world' } });
    await w.act('worldbuilding.changeView', { book: '1', change: { groupBy: null }, overview: visibleRange });
    await w.view<OverviewView>(OVERVIEW_VIEW);
    expect(w.portCalls.overview.at(-1)).toMatchObject({ groupBy: null, sort: titleDown });
    await w.act('worldbuilding.saveView', { book: '1' });
    expect(w.userViewsWrites.at(-1)).toMatchObject({
        userViews: { changed: { places: { sort: titleDown, groupBy: null } } },
    });
});

test("moves an entry in the world's order in one action", async () => {
    const w = world(1000);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    expect(await w.act('worldbuilding.placeInWorldOrder', { book: '1', entry: '7', after: null })).toMatchObject({
        own: [OVERVIEW_VIEW],
    });
    await w.act('worldbuilding.placeInWorldOrder', { book: '1', entry: '7', after: '8' });
    expect(w.portCalls.placed).toEqual([
        { entry: '7', after: null },
        { entry: '7', after: '8' },
    ]);
    expect(await w.act('worldbuilding.placeInWorldOrder', { book: '1', entry: '404', after: null })).toMatchObject({
        rejected: 'Entry not found.',
    });
});

test("renumbers the order by the visible view's sort", async () => {
    const w = world(1000);
    w.storedViews.set('1', { world: [savedView('places', 'Places')], userViews: { changed: {}, own: [] } });
    await w.act('worldbuilding.navigate', overviewNavigation({ ...open, groupBy: undefined }));
    const numbering = { book: '1', start: 100, step: 1, ascending: false };
    expect(await w.act('worldbuilding.applySortAsOrder', numbering)).toMatchObject({
        rejected: 'Choose a field sort with grouping off.',
    });
    const sort = { by: 'depth', descending: false } as const;
    await w.act('worldbuilding.changeView', { book: '1', change: { groupBy: null, sort }, overview: visibleRange });
    expect(await w.act('worldbuilding.applySortAsOrder', numbering)).toMatchObject({
        own: [OVERVIEW_VIEW],
        outcome: { changed: 3 },
    });
    expect(w.portCalls.renumbered).toEqual([{ book: '1', sort, start: 100, step: 1, ascending: false }]);
});

test('keeps a changed view per tab until saved, discarded or reset', async () => {
    const w = world(1000);
    w.storedViews.set('1', { world: [savedView('places', 'Places')], userViews: { changed: {}, own: [] } });
    await w.act('worldbuilding.navigate', overviewNavigation({ ...open, groupBy: undefined }));
    await w.act('worldbuilding.changeView', { book: '1', change: { groupBy: null }, overview: visibleRange });
    expect(await w.view<ViewsView>(VIEWS_VIEW)).toMatchObject({ unsaved: true, currentView: { groupBy: null } });
    expect((await w.view<OverviewView>(OVERVIEW_VIEW)).groupBy).toBe(null);
    await w.act('worldbuilding.discardView', { book: '1', overview: visibleRange });
    expect(await w.view<ViewsView>(VIEWS_VIEW)).toMatchObject({ unsaved: false, currentView: { groupBy: '1' } });
    expect((await w.view<OverviewView>(OVERVIEW_VIEW)).groupBy).toBe('1');
    await w.act('worldbuilding.changeView', { book: '1', change: { drawing: 'rows' }, overview: visibleRange });
    await w.act('worldbuilding.saveView', { book: '1' });
    expect(w.userViewsWrites.at(-1)).toMatchObject({
        book: '1',
        session: 's',
        userViews: { changed: { places: { drawing: 'rows' } } },
    });
    expect(await w.view<ViewsView>(VIEWS_VIEW)).toMatchObject({
        unsaved: false,
        tabs: [{ changed: true, shape: 'rows' }],
    });
    expect(w.storedViews.get('1')?.world[0]?.drawing).toBe('cards');
    await w.act('worldbuilding.resetView', { book: '1', overview: visibleRange });
    expect(await w.view<ViewsView>(VIEWS_VIEW)).toMatchObject({ tabs: [{ changed: false, shape: 'cards' }] });
});

test("starts a new view from the current one as the reader's own", async () => {
    const w = world(1000);
    w.storedViews.set('1', {
        world: [savedView('places', 'Places', { groupBy: null })],
        userViews: { changed: {}, own: [] },
    });
    await w.act('worldbuilding.navigate', overviewNavigation({ ...open, groupBy: undefined }));
    await w.act('worldbuilding.addView', { book: '1', overview: visibleRange });
    const views = await w.view<ViewsView>(VIEWS_VIEW);
    expect(views).toMatchObject({
        current: 'own-1',
        tabs: [{ id: 'places' }, { id: 'own-1', name: 'New view', own: true }],
    });
    expect(await w.act('worldbuilding.resetView', { book: '1', overview: visibleRange })).toMatchObject({
        rejected: expect.stringContaining('your own'),
    });
});

test('shows no views for a world without them', async () => {
    const w = world(1000);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    expect(await w.view<ViewsView>(VIEWS_VIEW)).toEqual({
        book: '1',
        tabs: [],
        current: null,
        currentView: null,
        unsaved: false,
    });
    expect(
        await w.act('worldbuilding.changeView', { book: '1', change: { groupBy: null }, overview: visibleRange }),
    ).toMatchObject({
        rejected: 'No view open.',
    });
});

const directly = (kind: string, target: string) => ({ kind, is: { target, depth: 'directly' as const } });

test("fetches board and grid cells under the tab's filter", async () => {
    const w = world(1000);
    w.storedViews.set('1', {
        world: [
            savedView('who', 'Who works where', {
                groupBy: null,
                columns: [directly('1', '7'), directly('1', '8')],
                rows: [{ kind: '1', is: 'none' }],
            }),
        ],
        userViews: { changed: {}, own: [] },
    });
    await w.act('worldbuilding.navigate', overviewNavigation({ ...open, groupBy: undefined }));
    const axes = await w.view<Extract<AxesView, { book: string }>>(AXES_VIEW);
    expect(axes.columns.map((header) => [header.target?.text, header.kindName, header.count, header.drops])).toEqual([
        ['name 7', 'in', 1, true],
        ['name 8', 'in', 1, true],
    ]);
    expect(axes.rows).toMatchObject([{ target: null, drops: false, item: { is: 'none' } }]);
    expect(axes.cells.map((cell) => [cell.column, cell.row, cell.count])).toEqual([
        [0, 0, 2],
        [1, 0, 2],
    ]);
    const cellsQuery = w.portCalls.cells.at(-1);
    expect(cellsQuery?.cells.map((cell) => cell.limit)).toEqual([0, 0, 0, 6, 6]);
    expect(cellsQuery?.cells[3]?.items).toEqual([directly('1', '7'), { kind: '1', is: 'none' }]);
    await w.act('worldbuilding.showMoreInCell', { book: '1', column: 1, row: 0 });
    await w.view(AXES_VIEW);
    expect(w.portCalls.cells.at(-1)?.cells.map((cell) => cell.limit)).toEqual([0, 0, 0, 6, 12]);
    expect(await w.act('worldbuilding.showMoreInCell', { book: '1', column: 2, row: 0 })).toMatchObject({
        rejected: 'Cell not found.',
    });
    await w.act('worldbuilding.setFilter', { book: '1', query: 'lamp', chips: [], pageSize: 10 });
    await w.view(AXES_VIEW);
    expect(w.portCalls.cells.at(-1)?.query).toBe('lamp');
});

test("changes view axes in the tab's draft only", async () => {
    const w = world(1000);
    w.storedViews.set('1', { world: [savedView('places', 'Places')], userViews: { changed: {}, own: [] } });
    await w.act('worldbuilding.navigate', overviewNavigation({ ...open, groupBy: undefined }));
    expect(await w.view(AXES_VIEW)).toEqual({ book: null });
    const viewChange = await w.act('worldbuilding.changeView', {
        book: '1',
        change: { columns: [directly('1', '8')] },
        overview: visibleRange,
    });
    expect(viewChange).toMatchObject({ changed: expect.arrayContaining([AXES_VIEW, VIEWS_VIEW]) });
    expect(await w.view<ViewsView>(VIEWS_VIEW)).toMatchObject({ unsaved: true, tabs: [{ shape: 'board' }] });
    expect(await w.view(AXES_VIEW)).toMatchObject({ book: '1', columns: [{ item: directly('1', '8') }] });
});

test('updates relations when a card moves to another cell', async () => {
    const w = world(1000);
    w.storedViews.set('1', {
        world: [
            savedView('grid', 'Grid', {
                columns: [directly('1', '7'), directly('1', '8'), { kind: '1', is: 'any' }],
                rows: [directly('2', '7'), directly('2', '8')],
            }),
        ],
        userViews: { changed: {}, own: [] },
    });
    await w.act('worldbuilding.navigate', overviewNavigation({ ...open, groupBy: undefined }));
    const drop = (from: object, to: object, keepBoth = false) =>
        w.act('worldbuilding.moveBetweenCells', {
            book: '1',
            entry: '50',
            from,
            to,
            keepBoth,
            after: '60',
            before: null,
            loopCheckLimit: 10,
        });
    const changes = () => w.portCalls.changes.splice(0).map(({ change }) => change);
    expect(await drop({ column: 0, row: 0 }, { column: 1, row: 1 })).toMatchObject({
        own: expect.arrayContaining([AXES_VIEW]),
    });
    expect(changes()).toEqual([
        { change: 'move', entry: '50', kind: '1', target: '7', newTarget: '8', after: '60', before: null },
        { change: 'move', entry: '50', kind: '2', target: '7', newTarget: '8', after: null, before: null },
    ]);
    expect(w.portCalls.writes.splice(0)).toEqual([2]);
    await drop({ column: 0, row: 0 }, { column: 1, row: 0 }, true);
    expect(changes()).toEqual([
        { change: 'add', entry: '50', kind: '1', target: '8', weak: false, after: '60', before: null },
    ]);
    await drop({ column: 2, row: 0 }, { column: 0, row: 0 });
    expect(changes()).toEqual([
        { change: 'add', entry: '50', kind: '1', target: '7', weak: false, after: '60', before: null },
    ]);
    await drop({ column: 0, row: 1 }, { column: 0, row: 1 });
    expect(changes()).toEqual([
        { change: 'move', entry: '50', kind: '1', target: '7', newTarget: '7', after: '60', before: null },
    ]);
    expect(await drop({ column: 0, row: 0 }, { column: 2, row: 0 })).toMatchObject({
        rejected: expect.stringContaining('can only be dropped'),
    });
    expect(changes()).toEqual([]);
});

test("edits an entry's character filter one item at a time", async () => {
    const w = world(3);
    const at = { book: '1', entry: '7', version: '1' };
    expect(
        await w.act('worldbuilding.changeCharacterFilter', {
            ...at,
            change: { add: { character: 'Wren' } },
        }),
    ).toEqual({
        changed: expect.any(Array),
        own: [ENTRY_VIEW],
    });
    await w.act('worldbuilding.changeCharacterFilter', { ...at, change: { exclude: true } });
    await w.act('worldbuilding.changeCharacterFilter', { ...at, change: { remove: { tag: 'npc' } } });
    expect(w.portCalls.edits.map(({ edit }) => edit)).toEqual([
        { change: 'characterFilter', filter: { add: { character: 'Wren' } } },
        { change: 'characterFilter', filter: { exclude: true } },
        { change: 'characterFilter', filter: { remove: { tag: 'npc' } } },
    ]);
    expect(await w.view<CharactersFoundView>(CHARACTERS_FOUND_VIEW)).toEqual({ query: null });
    expect(await w.act('worldbuilding.findCharacters', { query: 'wr' })).toEqual({
        changed: [],
        opensViews: [CHARACTERS_FOUND_VIEW],
    });
    expect(await w.view<CharactersFoundView>(CHARACTERS_FOUND_VIEW)).toEqual({
        query: 'wr',
        characters: [{ key: 'Wren', named: named('40', 'Wren'), picture: null }],
        tags: [],
    });
    const accepts = (type: string, payload: unknown) =>
        v.safeParse(actions[type as keyof typeof actions] as v.GenericSchema, payload).success;
    expect(
        accepts('worldbuilding.setEntrySettings', {
            ...at,
            fields: { characterFilter: { isExclude: true, names: [], tags: [] } },
        }),
    ).toBe(false);
    expect(accepts('worldbuilding.changeCharacterFilter', { ...at, change: { add: { character: '' } } })).toBe(false);
});

test('renames and deletes reader and world views', async () => {
    const w = world(3);
    w.storedViews.set('1', {
        world: [savedView('places', 'Places'), savedView('debts', 'Debts', { groupBy: '2' })],
        userViews: {
            changed: { debts: savedView('debts', 'Debts', { groupBy: '2', drawing: 'rows' }) },
            own: [savedView('own-1', 'Mine')],
        },
    });
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    expect(await w.act('worldbuilding.renameView', { book: '1', view: 'own-1', name: ' Ours ' })).toEqual({
        changed: [VIEWS_VIEW],
    });
    expect(w.storedViews.get('1')?.userViews.own.map((view) => view.name)).toEqual(['Ours']);
    await w.act('worldbuilding.renameView', { book: '1', view: 'debts', name: 'Owed' });
    expect(w.storedViews.get('1')?.world.map((view) => view.name)).toEqual(['Places', 'Owed']);
    expect(w.storedViews.get('1')?.userViews.changed['debts']?.name).toBe('Owed');
    await w.act('worldbuilding.showView', { book: '1', view: 'debts', overview: visibleRange });
    expect(
        await w.act('worldbuilding.deleteView', { book: '1', view: 'debts', overview: visibleRange }),
    ).not.toHaveProperty('rejected');
    expect(w.storedViews.get('1')?.world.map((view) => view.id)).toEqual(['places']);
    expect(w.storedViews.get('1')?.userViews.changed).toEqual({});
    expect(await w.view<ViewsView>(VIEWS_VIEW)).toMatchObject({ current: 'places' });
    await w.act('worldbuilding.deleteView', { book: '1', view: 'own-1', overview: visibleRange });
    expect(w.storedViews.get('1')?.userViews.own).toEqual([]);
    expect(await w.act('worldbuilding.deleteView', { book: '1', view: 'gone', overview: visibleRange })).toEqual({
        rejected: 'View not found.',
        changed: [VIEWS_VIEW],
    });
    expect(v.safeParse(actions['worldbuilding.renameView'], { book: '1', view: 'places', name: '  ' }).success).toBe(
        false,
    );
});

test('refreshes cards on layout updates without changing state', async () => {
    const w = world(1000);
    const resized = { layout: { ...LAYOUT, regionsByNestingLevel: [{ columns: 1, rows: 4 }] }, ahead: 1 };
    expect(await w.act('worldbuilding.setViewport', resized)).toEqual({ changed: [] });
    expect(w.portCalls.opened).toEqual([]);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    await w.act('worldbuilding.setViewport', { layout: LAYOUT, ahead: PAGE * 2 });
    await w.act('worldbuilding.setFilter', filter);
    await w.act('worldbuilding.select', { book: '1', entries: ['7'], selected: true });
    await w.act('worldbuilding.navigate', navigation({ kind: 'entry', entry: '7' }, { backlinks }));
    const kept = await Promise.all(
        [ENTRY_VIEW, RESULTS_VIEW, SELECTION_VIEW, VIEWS_VIEW, LAST_CHANGE_VIEW, WORLD_VIEW].map((key) => w.view(key)),
    );
    const opened = [...w.portCalls.opened];
    expect(await w.act('worldbuilding.setViewport', resized)).toEqual({
        changed: [OVERVIEW_VIEW],
        own: [OVERVIEW_VIEW],
    });
    expect(w.portCalls.opened).toEqual(opened);
    expect(
        await Promise.all(
            [ENTRY_VIEW, RESULTS_VIEW, SELECTION_VIEW, VIEWS_VIEW, LAST_CHANGE_VIEW, WORLD_VIEW].map((key) =>
                w.view(key),
            ),
        ),
    ).toEqual(kept);
    const overview = await w.view<OverviewView>(OVERVIEW_VIEW);
    expect(overview.book).toBe('1');
    expect(overview.groupBy).toBe(open.groupBy);
    expect(w.portCalls.overview.at(-1)).toMatchObject({ layout: resized.layout, endRank: PAGE * 2 });
});

test('applies a delayed layout update to the current world', async () => {
    const w = world(3);
    await w.act('worldbuilding.navigate', overviewNavigation(open));
    await w.act(
        'worldbuilding.navigate',
        navigation({ kind: 'character', character: '42' }, { overview: { layout: LAYOUT, ahead: PAGE } }),
    );
    const current = await w.view<WorldView>(WORLD_VIEW);
    const opened = [...w.portCalls.opened];
    await w.act('worldbuilding.setViewport', { layout: LAYOUT, ahead: PAGE });
    expect(await w.view<WorldView>(WORLD_VIEW)).toEqual(current);
    expect(w.portCalls.opened).toEqual(opened);
    await w.view<OverviewView>(OVERVIEW_VIEW);
    expect(w.portCalls.overview.at(-1)?.book).toBe(current.id);
});

test('keeps navigation and viewport payloads distinct', () => {
    const go = navigation({ kind: 'character', character: '42' });
    const viewport = { layout: LAYOUT, ahead: PAGE };
    expect(v.safeParse(actions['worldbuilding.navigate'], go).success).toBe(true);
    expect(v.safeParse(actions['worldbuilding.setViewport'], viewport).success).toBe(true);
    expect(v.safeParse(actions['worldbuilding.navigate'], viewport).success).toBe(false);
    expect(v.safeParse(actions['worldbuilding.setViewport'], go).success).toBe(false);
    expect(v.safeParse(actions['worldbuilding.setViewport'], { ...viewport, book: '1' }).success).toBe(false);
    expect(v.safeParse(actions['worldbuilding.navigate'], { ...go, to: { kind: 'unknown' } }).success).toBe(false);
});
