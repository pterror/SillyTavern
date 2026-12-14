import * as v from 'valibot';
import { chatOwner } from '@st/protocol';
import type { ActionSchemas, Avatar, ChatOwner, PageSpec } from '@st/protocol';

// Acts on the chat of the chat tab it acts on (`@st/tabs`): that chat's history.
export const PAGE: PageSpec = { id: 'recentHistory', actsOnChat: true };

export const VIEW = 'recentHistory.list';

// The characters or groups whose name matches what the "new chat with…" picker is asked.
export const FOUND_VIEW = 'recentHistory.found';

// `chat`: the tips of the tree the tab it acts for is in; `all`: every tree's, merged by time.
export const OF = ['chat', 'all'] as const;
export type Of = (typeof OF)[number];

// `text`: the start of the message's text, as a row shows it (`server.ts`, `previewOf`).
export type Message = {
    nodeId: string;
    text: string;
    name: string;
    role: 'user' | 'assistant' | 'system';
    date: string | number | null;
};

// A character or group by its name.
export type Named = { owner: ChatOwner; name: string };

// The character or group whose chat an entry is in, with its image.
export type Chat = Named & { avatar: Avatar };

// A message tabs are at now (`split` null), or a group of the places where lines ended that split off at one message,
// shown as the latest of them; `split` names that message by its number in the chat, or the chat's start. `others`:
// how many more places the group has. `label`: the name of the bookmark at the message, if any.
export type Entry = {
    id: string;
    chat: Chat;
    message: Message;
    label: string | null;
    split: { number: number } | { start: true } | null;
    others: number;
};

// The places of a group besides the one shown, as far as they are read.
export type Leaves = { messages: Message[]; more: boolean };

// A pinned message, shown above every entry; `label` as an entry's.
export type Pinned = { chat: Chat; message: Message; label: string | null };

// `of`: the tab's choice; until it makes one, `chat` when the tab it acts for shows a chat, else `all`; always `all` in
// a tab acting on no chat tab. `pinned`: with `all`, the account's pinned messages, the latest pinned first; the entries
// leave them out. `leaves`: by entry id, the places of each group expanded. `bound`: whether the tab acts for a chat
// tab, which `chat` is the history of. `chatOpen`: whether the tab it acts for shows a chat.
export type ListView = {
    of: Of;
    pinned: Pinned[];
    entries: Entry[];
    leaves: Record<string, Leaves>;
    more: boolean;
    bound: boolean;
    chatOpen: boolean;
};

export const KINDS = ['character', 'group'] as const;
export type Kind = (typeof KINDS)[number];

export type FoundView = { kind: Kind; query: string; chats: Named[] } | null;

const entryId = v.pipe(v.string(), v.minLength(1));
const nodeId = v.pipe(v.string(), v.minLength(1));
const place = { chat: chatOwner, nodeId };

export const actions = {
    'recentHistory.open': v.object({ of: v.picklist(OF) }),
    'recentHistory.more': v.object({}),
    'recentHistory.expand': v.object({ id: entryId, open: v.boolean() }),
    'recentHistory.moreLeaves': v.object({ id: entryId }),
    'recentHistory.pin': v.object({ ...place, pinned: v.boolean() }),
    // Names the line ending at the message: renames the bookmark there, or bookmarks it.
    'recentHistory.rename': v.object({ ...place, name: v.pipe(v.string(), v.trim(), v.minLength(1)) }),
    // Deletes what only the line ending at the message holds.
    'recentHistory.delete': v.object(place),
    // Pins kept by the page before pins were the server's (`pinnedChats`), oldest first.
    'recentHistory.takePins': v.object({ pins: v.array(v.object(place)) }),
    // `kind` null: the picker is closed.
    'recentHistory.find': v.object({ kind: v.nullable(v.picklist(KINDS)), query: v.string() }),
} satisfies ActionSchemas;
