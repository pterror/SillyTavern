import * as v from 'valibot';
import type { ActionSchemas, ChatOwner } from '@st/protocol';

export const VIEW = 'recentHistory.list';

// `chat`: the tips of the character's or group's tree the tab shows; `all`: every tree's, merged by time.
export const OF = ['chat', 'all'] as const;
export type Of = (typeof OF)[number];

export type Message = {
    nodeId: string;
    text: string;
    name: string;
    role: 'user' | 'assistant' | 'system';
    date: string | number | null;
};

// `name`: the character's or group's name.
export type Chat = { owner: ChatOwner; name: string };

// A message tabs are at now (`split` null), or a group of the places where lines ended that split off at one message,
// shown as the latest of them; `split` names that message by its number in the chat, or the chat's start. `others`:
// how many more places the group has; `leaves`: those, read while the group is expanded.
export type Entry = {
    id: string;
    chat: Chat;
    message: Message;
    split: { number: number } | { start: true } | null;
    others: number;
    leaves: { messages: Message[]; more: boolean } | null;
};

export type ListView = { of: Of | null; entries: Entry[]; more: boolean; chatOpen: boolean };

const entryId = v.pipe(v.string(), v.minLength(1));

export const actions = {
    'recentHistory.open': v.object({ of: v.picklist(OF) }),
    'recentHistory.more': v.object({}),
    'recentHistory.expand': v.object({ id: entryId, open: v.boolean() }),
    'recentHistory.moreLeaves': v.object({ id: entryId }),
    'recentHistory.close': v.object({}),
} satisfies ActionSchemas;
