import { actions, FOUND_VIEW, OF, SIDEBAR_VIEW, VIEW } from './protocol.ts';
import type {
    Character,
    Ends,
    Entry,
    FoundView,
    ListView,
    Message,
    Of,
    Place,
    RecentCharacter,
    SidebarView,
    State,
} from './protocol.ts';
import * as v from 'valibot';
import { entityId } from '@st/protocol';
import { defineFeature, entity, sessionState } from '@st/server-ui';
import type { User, ViewContext } from '@st/server-ui';
import type { Data } from '@st/protocol/text';

// `search`: '' for none. `character`: its id, null with `line`.
export type Asked = { of: Of; search: string; character: string | null };

export type Ports = {
    // One page of entries, latest first; `before` is the previous page's `next`. null when `of` is `line` and the tab is
    // nowhere. With `search` a page can repeat an entry.
    entries(
        context: ViewContext,
        asked: Asked,
        before: string | null,
        limit: number,
    ): Promise<{ entries: Entry[]; next: string | null } | null>;
    // One page of an entry's ends, latest first, including the shown one; of those `character` is or was in, if given.
    ends(
        context: ViewContext,
        entry: string,
        character: string | null,
        before: string | null,
        limit: number,
    ): Promise<{ states: State[]; next: string | null }>;
    character(user: User, id: string): Promise<Character | null>;
    // The account's pinned states, most recently pinned first, without those that are deleted or in the recycle bin.
    pinned(context: ViewContext): Promise<State[]>;
    // Returns a refusal reason, or null on success.
    pin(context: ViewContext, place: Place, pinned: boolean): Promise<string | null>;
    // Characters matching `query`, best match first.
    find(user: User, query: string, limit: number): Promise<Character[]>;
    // Characters that have messages, the one with the latest first. `also`: one to put last if it isn't among them,
    // messages or not.
    recent(user: User, also: string | null, limit: number): Promise<RecentCharacter[]>;
};

export const PAGE = 50;
export const ENDS_PAGE = 50;
export const FOUND = 20;

// Preview length in characters; more than a row's clamped lines can show in a wide layout.
export const PREVIEW = 600;
// The same for a line in the sidebar, whose tooltip shows all of it.
const TITLE = 120;
const RECENT_CHARACTERS = 12;
const RECENT_LINES = 5;

// Truncates `text` to `most` characters at a word boundary, appending an ellipsis if cut.
export function previewOf(text: Data, most = PREVIEW): Data {
    if (text.length <= most) return text;
    const end = /[\uD800-\uDBFF]/.test(text.charAt(most - 1)) ? most - 1 : most;
    const head = text.slice(0, end);
    const space = head.search(/\s\S*$/);
    return `${(space > end / 2 ? head.slice(0, space) : head).trimEnd()}…` as Data;
}

const previewed = <T extends { message: Message }>(each: T): T => ({
    ...each,
    message: { ...each.message, text: previewOf(each.message.text) },
});

const stateId = ({ chat, message }: State): string => message.nodeId ?? `start:${chat.history}`;

const pageCount = v.pipe(v.number(), v.integer(), v.minValue(1));

// `of` null: no choice yet (see `ListView.of`). `expanded`: pages of ends loaded, by entry id. `finding`: the picker's
// query; null while closed. `beside`: whose lines the sidebar has.
const tabState = v.object({
    of: v.nullable(v.picklist(OF)),
    search: v.optional(v.string(), ''),
    character: v.optional(v.nullable(entityId), null),
    pages: pageCount,
    expanded: v.record(v.string(), pageCount),
    finding: v.nullable(v.object({ query: v.string() })),
    beside: v.optional(v.nullable(entityId), null),
});

type History = v.InferOutput<typeof tabState>;

const fresh: History = { of: null, search: '', character: null, pages: 1, expanded: {}, finding: null, beside: null };

// A page acting on a chat tab has `actsFor` set to that tab's session. The window's own session (an empty tab's
// launcher) and pages acting on no chat tab act for themselves and have no chat.
const boundIn = (context: ViewContext): boolean => context.actsFor !== context.session;

const ofIn = (history: History, context: ViewContext): Of =>
    boundIn(context) ? (history.of ?? (context.chat !== null ? 'line' : 'all')) : 'all';

export function recentHistoryFeature(ports: Ports) {
    const histories = sessionState('recentHistory', tabState);
    const historyOf = ({ session }: ViewContext): History => histories.get(session) ?? fresh;
    const change = (context: ViewContext, edit: (history: History) => History) => {
        histories.set(context.session, edit(historyOf(context)));
    };

    // Entries and pins are entities, so the window holds each once and updates send only changed ones.

    const endsOf = async (
        context: ViewContext,
        entry: Entry,
        character: string | null,
        pages: number,
    ): Promise<Ends> => {
        const states: State[] = [];
        let before: string | null = null;
        for (let page = 0; page < pages; page++) {
            const read = await ports.ends(context, entry.id, character, before, ENDS_PAGE);
            states.push(...read.states.filter((each) => stateId(each) !== stateId(entry)).map(previewed));
            before = read.next;
            if (before === null) break;
        }
        return { states, more: before !== null };
    };

    const readList = async (context: ViewContext): Promise<ListView> => {
        const history = historyOf(context);
        const chatOpen = context.chat !== null;
        const of = ofIn(history, context);
        const search = history.search.trim();
        const id = of === 'all' ? history.character : null;
        const isWhole = of === 'all' && search === '' && id === null;
        const [character, pins] = await Promise.all([
            id === null ? null : ports.character(context.user, id),
            isWhole ? ports.pinned(context) : [],
        ]);
        const pinned = pins.map((each) => entity(`recentHistory.pinned:${stateId(each)}`, previewed(each)));
        const pinnedIds = new Set(pinned.map(stateId));
        const entries = new Map<string, Entry>();
        const ends: Record<string, Ends> = {};
        let before: string | null = null;
        for (let page = 0; page < history.pages; page++) {
            const entryPage = await ports.entries(context, { of, search, character: id }, before, PAGE);
            if (entryPage === null) break;
            for (const entry of entryPage.entries) {
                // One with others stays, or they couldn't be reached.
                if (entry.others === 0 && pinnedIds.has(stateId(entry))) continue;
                entries.set(entry.id, entity(`recentHistory.entry:${entry.id}`, previewed(entry)));
                const pages = entry.others === 0 ? undefined : history.expanded[entry.id];
                if (pages !== undefined) ends[entry.id] = await endsOf(context, entry, id, pages);
            }
            before = entryPage.next;
            if (before === null) break;
        }
        return {
            of,
            search: history.search,
            character: id === null ? null : (character ?? { id, name: '' as Data }),
            pinned,
            entries: [...entries.values()],
            ends,
            more: before !== null,
            bound: boundIn(context),
            chatOpen,
        };
    };

    const readFound = async (context: ViewContext): Promise<FoundView> => {
        const find = historyOf(context).finding;
        if (!find) return null;
        return { query: find.query, characters: await ports.find(context.user, find.query, FOUND) };
    };

    // Entries come by their latest end, so the latest `limit` ends are among those of as many entries.
    const latestEnds = async (context: ViewContext, character: string, limit: number): Promise<State[]> => {
        const asked: Asked = { of: 'all', search: '', character };
        const found = await ports.entries({ ...context, chat: null }, asked, null, limit);
        const ends = await Promise.all(
            (found?.entries ?? []).map(async (entry) =>
                entry.others === 0 ? [entry] : (await ports.ends(context, entry.id, character, null, limit)).states,
            ),
        );
        return ends
            .flat()
            .sort((a, b) => (b.message.date ?? 0) - (a.message.date ?? 0))
            .slice(0, limit);
    };

    const readSidebar = async (context: ViewContext): Promise<SidebarView> => {
        const character = historyOf(context).beside;
        const [characters, lines] = await Promise.all([
            ports.recent(context.user, character, RECENT_CHARACTERS),
            character === null ? [] : latestEnds(context, character, RECENT_LINES),
        ]);
        return {
            character,
            characters: characters.map((each) => entity(`recentHistory.character:${each.id}`, each)),
            lines: lines.map(({ chat, message, bookmarks }) => ({
                history: chat.history,
                at: message.nodeId,
                title: bookmarks[0]?.name ?? chat.name ?? previewOf(message.text, TITLE),
                date: message.date,
            })),
        };
    };

    // Store writes mark the list via `storeChanged`, so `changed` is empty; `own` pushes the list before the answer.
    const done = (rejected: string | null) => (rejected === null ? { changed: [], own: [VIEW] } : { rejected });

    const feature = defineFeature({
        schemas: actions,
        views: { [VIEW]: readList, [FOUND_VIEW]: readFound, [SIDEBAR_VIEW]: readSidebar },
        state: histories,
        actions: {
            'recentHistory.open': async (context, asked) => {
                if (asked.of === 'line' && !boundIn(context))
                    return { rejected: 'This page is for no tab with messages.', changed: [VIEW] };
                change(context, (before) => {
                    const { of = ofIn(before, context), search = before.search, character = before.character } = asked;
                    const isSame =
                        of === ofIn(before, context) && search === before.search && character === before.character;
                    return { ...before, of, search, character, pages: 1, expanded: isSame ? before.expanded : {} };
                });
                return { changed: [VIEW], opensViews: [VIEW] };
            },
            'recentHistory.more': async (context) => {
                change(context, (history) => ({ ...history, pages: history.pages + 1 }));
                return { changed: [VIEW] };
            },
            'recentHistory.expand': async (context, { id, open }) => {
                change(context, (history) => {
                    const { [id]: pages, ...expanded } = history.expanded;
                    return { ...history, expanded: open ? { ...expanded, [id]: pages ?? 1 } : expanded };
                });
                return { changed: [VIEW] };
            },
            'recentHistory.moreEnds': async (context, { id }) => {
                const pages = historyOf(context).expanded[id];
                if (pages === undefined) return { rejected: 'That group is not expanded.', changed: [VIEW] };
                change(context, (history) => ({ ...history, expanded: { ...history.expanded, [id]: pages + 1 } }));
                return { changed: [VIEW] };
            },
            'recentHistory.beside': async (context, { character }) => {
                if (historyOf(context).beside === character) return { changed: [] };
                change(context, (history) => ({ ...history, beside: character }));
                return { changed: [SIDEBAR_VIEW] };
            },
            'recentHistory.pin': async (context, { pinned, ...place }) => done(await ports.pin(context, place, pinned)),
            'recentHistory.find': async (context, { query }) => {
                change(context, (history) => ({ ...history, finding: query === null ? null : { query } }));
                if (query === null) return { changed: [FOUND_VIEW] };
                return { changed: [FOUND_VIEW], opensViews: [FOUND_VIEW] };
            },
        },
    });

    return { feature };
}
