import type { ChosenFile, View } from '@st/kit';
import type { DraftChange } from '@st/protocol/documents';
import type { Data, Text } from '@st/protocol/text';
import type { ActionResult, AppClient } from '@st/page/app';
import type { Draft, Greeting, Held, Reached } from '../protocol.ts';
import type { Attached } from './attachments.ts';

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
    message?: {
        text: string;
        sendKey: string;
        draft: { owner: Draft['owner']; text: string; changes: DraftChange[] };
        extra?: Record<string, unknown>;
    };
};

/** Where in a history: a message, or null for the start, where `greeting` is the one shown. */
export type Where = Pick<ReplyAsked, 'history' | 'at' | 'greeting'>;

/** `text`: all of it as one, each message under who says it. `parts`: by the names `src/prompt-itemization.js` gives. */
export type PromptShown = {
    readonly text: string;
    readonly preset: Data | null;
    readonly total: number;
    readonly most: number;
    readonly parts: readonly { readonly part: string; readonly tokens: number }[];
};

/**
 * What a change to what a state holds applies to: `following`, everything that follows the state, or `beside`, only the
 * line shown, through a new state beside the old one.
 */
export type Reach = 'following' | 'beside';

export type NotesPort = {
    /** What applies at the state under the keys that start with `prefix`. Rejects with a Text. */
    readonly read: (history: string, at: string | null, prefix: string) => Promise<readonly Held[]>;
    /** How many other lines go through the state; null if that isn't known. */
    readonly others: (history: string, at: string | null) => Promise<number | null>;
    /** What can be chosen, the usual one first. */
    readonly reaches: readonly [Reach, ...Reach[]];
    readonly change: (
        client: AppClient,
        change: {
            history: string;
            at: string | null;
            reach: Reach;
            set?: Record<string, unknown>;
            unset?: string[];
        },
    ) => Promise<ActionResult>;
};

/** The versions of a message, or with `message` null those of the greeting at the start. */
export type VersionsOf = {
    readonly message: string | null;
    readonly by: Data;
    /** Why none can be shown now, or null. */
    readonly cannotShow: () => Text | null;
    readonly show: (to: Reached) => Promise<void>;
    readonly remove: (message: string) => Promise<void>;
    readonly onClose: () => void;
};

export type Replies = {
    readonly running: () => readonly RunningReply[];
    readonly start: (asked: ReplyAsked) => Promise<ActionResult>;
    readonly stop: (reply: string) => Promise<ActionResult>;
    readonly dismiss: (reply: string) => Promise<ActionResult>;
};

/** What `messages.delete` answers: what went to the recycle bin, and what else a cut did. */
export type Deleted = { readonly binned: unknown; readonly cut: unknown };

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
    readonly notes: NotesPort;
    /** Draws the list of a message's versions. */
    readonly versions: (client: AppClient, of: VersionsOf) => View;
    /** Stores a file to be attached. Rejects with a Text if it can't be. */
    readonly attach: (file: ChosenFile) => Promise<Attached>;
    /** Has the model write the user's next message; resolves to its text. Rejects with a Text. */
    readonly writeForUser: (where: Where) => Promise<string>;
    readonly prompt: {
        /** The one a reply would get now, `text` being said first. Rejects with a Text. */
        readonly next: (where: Where, text: string) => Promise<PromptShown>;
        /** The one a reply was written with. Rejects with a Text. */
        readonly of: (message: string) => Promise<PromptShown>;
    };
    readonly copy: (text: string) => Promise<void>;
    readonly animated: () => boolean;
    readonly newId: () => string;
};
