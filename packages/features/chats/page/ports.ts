import type { Anchor, ChosenFile, View } from '@st/kit';
import type { DraftChange } from '@st/protocol/documents';
import type { Data, Text } from '@st/protocol/text';
import type { Upload } from '@st/protocol/upload';
import type { ActionResult, AppClient, Unconfirmed } from '@st/page/app';
import type { Draft, Greeting, Reached } from '../protocol.ts';

/** A reply being written in the tab's line, or one that ended without a reply (`error`), as @st/replies tells of it. */
export type RunningReply = {
    readonly id: string;
    /** Which of those written one after another under this `id`. */
    readonly turn: number;
    readonly type: string;
    /** The message it goes under, or in place of; null for the start. */
    readonly after: string | null;
    /** The message it is stored as already, because something was said under it. */
    readonly into: string | null;
    /** Whether this tab asked for it. */
    readonly here: boolean;
    readonly speaker: { readonly id: string; readonly avatar: string; readonly name: string } | null;
    /** All of it so far, for a continuation with what it is added to; null before anything was written. */
    readonly text: Data | null;
    readonly reasoning: Data;
    readonly error: Data | null;
    /** Null unless `error` is why nothing was sent to the model. */
    readonly unsent: { readonly overBudget: OverBudget | null } | null;
    /** The reply was written but couldn't be stored; `error` says why. */
    readonly unsaved: boolean;
};

/** A prompt too large to send: what never leaves it needs `needed` tokens, and `fits` are free. */
export type OverBudget = {
    readonly needed: number;
    readonly fits: number;
    /** The largest first. */
    readonly parts: readonly { readonly id: string; readonly tokens: number }[];
    readonly setting: string;
};

/** A request for a reply that gave none. */
export type FailedReply = {
    readonly id: string;
    /** The message it was to reply to, or to stand in place of; null for the start. */
    readonly message: string | null;
    /** Epoch ms. */
    readonly time: number;
    /** Goes on from "No reply:". */
    readonly why: Text;
    /** What was asked, and how it was answered. */
    readonly facts: readonly { readonly label: Text; readonly value: Text }[];
};

export type ReplyAsked = {
    history: string;
    /** `impersonate`: the user's next message, which goes with what they typed. */
    type: 'normal' | 'regenerate' | 'swipe' | 'continue' | 'impersonate';
    at: string | null;
    greeting?: Greeting;
    /** Who replies; left out, whoever the settings choose. */
    speaker?: string;
    message?: {
        text: string;
        sendKey: string;
        draft?: { owner: Draft['owner']; text: string; changes: DraftChange[] };
        extra?: Record<string, unknown>;
    };
    /**
     * The reply shown at the end of the line. What is asked for goes under it if it `hadText`, else in its place at
     * `at`.
     */
    during?: { round: string; turn: number; hadText: boolean };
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
    /** What the context template has no place for, and how many of each. */
    readonly leftOut: readonly { readonly part: string; readonly count: number }[];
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

/** The lorebook entries `message` used. */
export type EntriesUsedBy = {
    readonly message: string;
    readonly anchor?: Anchor | undefined;
    /** A message's number in the line shown; null if it isn't in it. */
    readonly numberOf: (message: string) => number | null;
    readonly onClose: () => void;
};

export type Replies = {
    readonly running: () => readonly RunningReply[];
    /** `again`: a page that is gone may have asked for the same; it isn't done twice. */
    readonly start: (asked: ReplyAsked, again?: boolean) => Promise<ActionResult>;
    readonly stop: (reply: string) => Promise<ActionResult>;
    /** An `unsaved` reply is thrown away. */
    readonly dismiss: (reply: string) => Promise<ActionResult>;
    /** Tries again to store an `unsaved` reply. */
    readonly save: (reply: string) => Promise<ActionResult>;
    /** On the line the tab is on, oldest first. */
    readonly failed: () => readonly FailedReply[];
    readonly deleteFailed: (history: string, ids: readonly string[]) => Promise<ActionResult>;
    /** What the model's server answered. Rejects with a Text. */
    readonly failedAnswer: (history: string, id: string) => Promise<string>;
    /** Whether replies go on by themselves on the line the tab is on. */
    readonly automatic: () => boolean;
    readonly setAutomatic: (on: boolean) => Promise<ActionResult>;
};

/** A thing in the library. */
export type Named = { readonly id: string; readonly name: Data };

/** What `messages.delete` answers: what went to the recycle bin, and what else a cut did. */
export type Deleted = { readonly binned: unknown; readonly cut: unknown };

/** What the chat page gets from the composition root: other features, and what app code may not reach. */
export type ChatPorts = {
    /** What a part of a prompt (`OverBudget`) is called; null for one without a name. */
    readonly promptPart: (id: string) => Text | null;
    /** Goes to a setting on its page. */
    readonly openSetting: (setting: string) => void;
    /** The replies of the chat a tab is in. */
    readonly replies: (client: AppClient) => Replies;
    /** Undoes a `messages.delete` in the history, given its outcome. */
    readonly undoDelete: (client: AppClient, history: string, deleted: Deleted) => Promise<ActionResult>;
    /** Draws the lorebook entries `messages` brought up, looking through what `replies` were asked with. */
    readonly brought: (client: AppClient, of: () => { messages: string[]; replies: string[] }) => View;
    /** Draws the entries a reply used and those left out, and why. */
    readonly entriesUsed: (client: AppClient, of: EntriesUsedBy) => View;
    /** Draws the list of a message's versions. */
    readonly versions: (client: AppClient, of: VersionsOf) => View;
    /** What to store of a file to be attached. Rejects with a Text if it can't be. */
    readonly attachable: (file: ChosenFile) => Promise<Upload>;
    readonly prompt: (client: AppClient) => {
        /** The one a reply would get now, `text` being said first. Rejects with a Text. */
        readonly next: (where: Where, text: string) => Promise<PromptShown>;
        /** The one a reply was written with. Rejects with a Text. */
        readonly of: (message: string) => Promise<PromptShown>;
    };
    /** Finds characters, the most fitting first. Call it as what offers them is drawn. */
    readonly characters: (client: AppClient) => (query: string) => Promise<readonly Named[]>;
    readonly lorebooks: () => readonly Named[];
    /** Whether the settings already let media from other sites load with these avatars present. */
    readonly mediaAllowed: (present: readonly string[]) => boolean;
    /**
     * Opens where the character is edited; `played`: as whom the user plays, if it is a persona. Rejects with a Text.
     */
    readonly editCharacter: (character: string, played?: boolean) => Promise<void>;
    /** Shows the character's whole picture, or puts it away. `thumbnail`: shown for a character that is gone. */
    readonly showPicture: (character: string, name: string, thumbnail: string) => void;
    /** What a setting is called; null for one that isn't known. */
    readonly settingLabel: (setting: string) => Text | null;
    readonly unconfirmed: Unconfirmed;
    /** Whether this window has a tab with that id. */
    readonly isTabOpen: (tab: string) => boolean;
    readonly copy: (text: string) => Promise<void>;
    readonly animated: () => boolean;
    readonly newId: () => string;
};
