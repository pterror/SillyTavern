import type { View } from '@st/kit';
import type { Avatar } from '@st/protocol';
import type { DraftChange } from '@st/protocol/documents';
import type { Data } from '@st/protocol/text';
import type { ActionResult, AppClient } from '@st/page/app';
import type { Draft, Greeting } from '../protocol.ts';

/** A reply being written in the chat, or one that ended without a reply (`error`), as @st/replies tells of it. */
export type RunningReply = {
    readonly id: string;
    readonly type: string;
    /** The message it goes under, or in place of; null for the start, or while that isn't known. */
    readonly after: string | null;
    /** Whether this tab asked for it. */
    readonly here: boolean;
    readonly speaker: { readonly id: string; readonly avatar: string; readonly name: string } | null;
    /** All of it so far, for a continuation with what it is added to; null before anything was written. */
    readonly text: Data | null;
    readonly reasoning: Data;
    readonly error: Data | null;
};

export type ReplyAsked = {
    history: string;
    type: 'normal' | 'regenerate' | 'swipe' | 'continue';
    at: string | null;
    greeting?: Greeting;
    message?: { text: string; sendKey: string; draft: { owner: Draft['owner']; text: string; changes: DraftChange[] } };
};

export type Replies = {
    readonly running: () => readonly RunningReply[];
    readonly start: (asked: ReplyAsked) => Promise<ActionResult>;
    readonly stop: (reply: string) => Promise<ActionResult>;
    readonly dismiss: (reply: string) => Promise<ActionResult>;
};

/** What `messages.delete` answers: what went to the recycle bin, and what took its place. */
export type Deleted = { readonly binned: unknown; readonly moved: unknown };

/** What the chat page gets from the composition root: other features, and what app code may not reach. */
export type ChatPorts = {
    /** The replies of the chat a tab is in. */
    readonly replies: (client: AppClient) => Replies;
    /** Undoes a `messages.delete` in the history, given its outcome. */
    readonly undoDelete: (client: AppClient, history: string, deleted: Deleted) => Promise<ActionResult>;
    /** Draws the lorebook entries `messages` brought up, looking through what `replies` were asked with. */
    readonly brought: (client: AppClient, of: () => { messages: string[]; replies: string[] }) => View;
    /** Starts a chat with these characters, in the tab the user is in. Rejects with a Text if it can't. */
    readonly startChat: (people: readonly { character: string; muted: boolean }[]) => Promise<void>;
    readonly copy: (text: string) => Promise<void>;
    /** The picture of a character by its avatar's file name. */
    readonly picture: (avatar: string) => Avatar;
    readonly animated: () => boolean;
    readonly newId: () => string;
};
