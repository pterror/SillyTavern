import * as v from 'valibot';
import { entityId, messageId } from '@st/protocol';
import type { ActionSchemas, Avatar, Chat, PageSpec } from '@st/protocol';
import type { Data } from '@st/protocol/text';

// Acts on a chat tab (`@st/tabs`).
export const PAGE: PageSpec = { id: 'recentHistory', actsOnChat: true };

export const VIEW = 'recentHistory.list';

// Characters matching the picker's query.
export const FOUND_VIEW = 'recentHistory.found';

// `line`: the ends that share with the line of the tab acted for the first thing written after its greeting. `all`:
// every end.
export const OF = ['line', 'all'] as const;
export type Of = (typeof OF)[number];

// What was said last at a state: nothing at a start, whose `nodeId` is null. `text`: truncated (`previewOf` in
// `server.ts`).
export type Message = {
    nodeId: string | null;
    text: Data;
    name: Data;
    role: 'user' | 'assistant' | 'system';
    // Unix time in ms.
    date: number | null;
};

export type Bookmark = { id: string; name: Data };

// `chat`: who is there and what it goes under. `bookmarks`: those at it.
export type State = { chat: Chat; message: Message; bookmarks: Bookmark[] };

// Ends that split off at one state, shown as the latest of them. `current`: the tab acted for is at it. `split`: the
// number of the last message they share, or `{ start: true }`; null without `others`, the number of other ends.
export type Entry = State & {
    id: string;
    current: boolean;
    split: { number: number } | { start: true } | null;
    others: number;
};

// A group's ends other than the shown one, as far as paged in; `more`: more pages exist.
export type Ends = { states: State[]; more: boolean };

// `of`: the tab's choice. Defaults to `line` if the tab acted for is somewhere, else `all`; always `all` when not acting
// on a chat tab. `pinned`: only with `all`; the account's pinned states, most recently pinned first, excluded from
// `entries`. `ends`: those of each expanded group, by entry id. `bound`: the tab acts for a chat tab. `chatOpen`: that
// tab is somewhere. `search`: only lines whose text or bookmark's name has it, each an entry of its own; in `all`, whole
// words only. `character`: with `all`, only what they are or were in. Neither goes with `pinned`.
export type ListView = {
    of: Of;
    search: string;
    character: Character | null;
    pinned: State[];
    entries: Entry[];
    ends: Record<string, Ends>;
    more: boolean;
    bound: boolean;
    chatOpen: boolean;
};

export type Character = { id: string; name: Data };

export type FoundView = { query: string; characters: Character[] } | null;

const entryId = v.pipe(v.string(), v.minLength(1));
const place = v.object({ history: entityId, at: v.nullable(messageId) });
// A message, or null for the start.
export type Place = v.InferOutput<typeof place>;

// The characters with the latest messages, latest first, for the window's sidebar.
export const SIDEBAR_VIEW = 'recentHistory.sidebar';

export type RecentCharacter = Character & { picture: Avatar };

// An end. `at`: null for a start. `title`: its bookmark's name, else its history's, else how its last message begins; ''
// with none of them.
export type RecentLine = { history: string; at: string | null; title: Data; date: number | null };

// `character`: whose `lines` these are, as `recentHistory.beside` said last; among `characters` even if not recent.
export type SidebarView = { character: string | null; characters: RecentCharacter[]; lines: RecentLine[] };

export const actions = {
    // `character` null: everybody's. What is left out stays as it is.
    'recentHistory.open': v.object({
        of: v.optional(v.picklist(OF)),
        search: v.optional(v.string()),
        character: v.optional(v.nullable(entityId)),
    }),
    'recentHistory.more': v.object({}),
    'recentHistory.expand': v.object({ id: entryId, open: v.boolean() }),
    'recentHistory.moreEnds': v.object({ id: entryId }),
    // `character` null: nobody's lines.
    'recentHistory.beside': v.object({ character: v.nullable(entityId) }),
    'recentHistory.pin': v.object({ ...place.entries, pinned: v.boolean() }),
    // `query` null closes the picker.
    'recentHistory.find': v.object({ query: v.nullable(v.string()) }),
} satisfies ActionSchemas;
