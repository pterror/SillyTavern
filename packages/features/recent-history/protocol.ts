import * as v from 'valibot';
import { entityId, messageId } from '@st/protocol';
import type { ActionSchemas, Chat, PageSpec } from '@st/protocol';
import type { Data } from '@st/protocol/text';

// Acts on a chat tab's chat (`@st/tabs`), showing its history.
export const PAGE: PageSpec = { id: 'recentHistory', actsOnChat: true };

export const VIEW = 'recentHistory.list';

// Characters matching the "new chat with…" picker's query.
export const FOUND_VIEW = 'recentHistory.found';

// `chat`: line ends of the history the tab acted for is in. `all`: those of every history, merged by time.
export const OF = ['chat', 'all'] as const;
export type Of = (typeof OF)[number];

// `text`: truncated message text (`previewOf` in `server.ts`).
export type Message = {
    nodeId: string;
    text: Data;
    name: Data;
    role: 'user' | 'assistant' | 'system';
    date: string | number | null;
};

// Either a message a tab is at now (`split` null), or a group of line ends that branched off at one message, shown as
// the latest of them. `chat`: as it is at the message. `split`: that branch message's number in the chat, or
// `{ start: true }` for the chat's start. `others`: number of other line ends in the group. `label`: bookmark name at
// the message, if any.
export type Entry = {
    id: string;
    chat: Chat;
    message: Message;
    label: Data | null;
    split: { number: number } | { start: true } | null;
    others: number;
};

// A group's line ends other than the shown one, as far as paged in; `more`: more pages exist.
export type Leaves = { messages: Message[]; more: boolean };

// Shown above all entries. `chat`, `label`: as in `Entry`.
export type Pinned = { chat: Chat; message: Message; label: Data | null };

// `of`: the tab's choice. Defaults to `chat` if the tab acted for shows a chat, else `all`; always `all` when not acting
// on a chat tab. `pinned`: only with `all`; the account's pinned messages, most recently pinned first, excluded from
// `entries`. `leaves`: line ends of each expanded group, by entry id. `bound`: the tab acts for a chat tab (whose
// history `chat` is). `chatOpen`: the tab acted for shows a chat.
export type ListView = {
    of: Of;
    pinned: Pinned[];
    entries: Entry[];
    leaves: Record<string, Leaves>;
    more: boolean;
    bound: boolean;
    chatOpen: boolean;
};

export type Character = { id: string; name: Data };

export type FoundView = { query: string; characters: Character[] } | null;

const entryId = v.pipe(v.string(), v.minLength(1));
const place = v.object({ history: entityId, at: messageId });
// A message of a history.
export type Place = v.InferOutput<typeof place>;

export const actions = {
    'recentHistory.open': v.object({ of: v.picklist(OF) }),
    'recentHistory.more': v.object({}),
    'recentHistory.expand': v.object({ id: entryId, open: v.boolean() }),
    'recentHistory.moreLeaves': v.object({ id: entryId }),
    'recentHistory.pin': v.object({ ...place.entries, pinned: v.boolean() }),
    // Renames the bookmark at the message, or creates one.
    'recentHistory.rename': v.object({ ...place.entries, name: v.pipe(v.string(), v.trim(), v.minLength(1)) }),
    // Moves the messages only the line ending at the message holds to the recycle bin.
    'recentHistory.delete': place,
    // `query` null closes the picker.
    'recentHistory.find': v.object({ query: v.nullable(v.string()) }),
} satisfies ActionSchemas;
