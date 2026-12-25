import * as v from 'valibot';
import { chatStart } from '@st/protocol';
import type { ActionSchemas } from '@st/protocol';
import { documentWrite, draftChange } from '@st/protocol/documents';
import type { NameStyles } from '@st/protocol/name-styles';
import type { Data } from '@st/protocol/text';
import { voice } from '@st/protocol/voice';
import type { Voice } from '@st/protocol/voice';

// The end of the line the tab is at (`LineView`), with what stands beside it.
export const LINE_VIEW = 'chats.line';
// The whole line the tab is at, newest messages first (`MessagesView`).
export const MESSAGES_VIEW = 'chats.messages';
// The unsent text at the end of that line (`BoxView`).
export const BOX_VIEW = 'chats.box';
// Edits of the history's messages that aren't finished (`EditsView`).
export const EDITS_VIEW = 'chats.edits';

const id = v.pipe(v.string(), v.regex(/^[1-9]\d*$/));
const nodeId = v.pipe(v.string(), v.minLength(1));
const key = v.pipe(v.string(), v.minLength(1));
const limit = (most: number) => v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(most));

// A point of a history: a message, or null for its start. Left out, it is where the tab is.
const point = { history: id, at: v.optional(v.nullable(nodeId)) };
// A query isn't asked by a tab, so it always names its point.
const place = { history: id, at: v.nullable(nodeId) };
const { people } = chatStart.entries;
const held = chatStart.entries.hold.wrapped;

// A greeting of someone present at the start, which no message stands for yet.
const greeting = v.object({ speaker: id, id: v.pipe(v.number(), v.integer(), v.minValue(0)) });
export type Greeting = v.InferOutput<typeof greeting>;

const reached = v.union([v.object({ message: nodeId }), v.object({ greeting })]);
export type Reached = v.InferOutput<typeof reached>;

// Who speaks in a message: a character's id, `nobody` (a narrator, a comment) or `unknown`.
const speaker = v.union([id, v.literal('nobody'), v.literal('unknown')]);

const extra = v.record(v.string(), v.unknown());

// What is typed at the end of a line; `changes` lead from the text the page began with to `text`.
const draft = v.object({
    owner: v.union([...reached.options, v.object({ root: v.literal(true) })]),
    text: v.string(),
    changes: v.array(draftChange),
});

// `as`: `user`, by default whom the tab plays; `character`; `narrator`, shown under `name`; or `comment`, which no prompt has.
const written = v.object({
    as: v.optional(v.picklist(['user', 'character', 'narrator', 'comment']), 'user'),
    text: v.string(),
    speaker: v.optional(id),
    name: v.optional(v.string()),
    extra: v.optional(extra),
});
export type Written = v.InferOutput<typeof written>;

// `hidden`: not in prompts.
const patch = v.object({
    text: v.optional(v.string()),
    title: v.optional(v.string()),
    hidden: v.optional(v.boolean()),
    extra: v.optional(extra),
});
export type MessagePatch = v.InferOutput<typeof patch>;

export const FIELDS = ['name', 'picture', 'favorite', 'tags', 'present'] as const;

export const actions = {
    // Goes to the start with exactly these people, in this order, and these held items; made if there is none.
    'chats.start': chatStart,
    // `at` left out: where the tab was last in it, else where it was used last.
    'chats.open': v.object(point),
    // Changes what a point holds from there on. While the tab is at that start and chats were begun there, it goes to
    // the start that holds this instead, so that those don't change.
    'chats.hold': v.object({ ...point, set: v.optional(held, {}), unset: v.optional(v.array(key), []) }),
    // The three that change who is present. While the tab is at that start, it goes to the start with these people.
    // `join` puts the character last.
    'chats.join': v.object({ ...point, character: id, muted: v.optional(v.boolean(), false) }),
    'chats.leave': v.object({ ...point, character: id }),
    'chats.arrange': v.object({ ...point, people }),
    // Starts or ends an effect of an entry at the point, by the entry's own id, for as long as its settings say.
    'chats.timedEffect': v.object({
        ...point,
        entry: id,
        effect: v.picklist(['sticky', 'cooldown']),
        active: v.boolean(),
    }),
    // null takes the name or picture away. `picture`: the path of a stored image.
    'chats.describe': v.object({
        history: id,
        name: v.optional(v.nullable(v.pipe(v.string(), v.trim(), v.minLength(1)))),
        picture: v.optional(v.nullable(v.pipe(v.string(), v.minLength(1)))),
        favorite: v.optional(v.boolean()),
    }),
    // To the recycle bin.
    'chats.delete': v.object({ history: id }),
    // Shows more of the line above what `LineView` has.
    'chats.more': v.object({}),
    // Outcome: the bookmark. Without `name`, the first free numbered one.
    'chats.bookmark': v.object({
        history: id,
        message: nodeId,
        name: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1))),
    }),
    'chats.renameBookmark': v.object({ history: id, bookmark: id, name: v.pipe(v.string(), v.trim(), v.minLength(1)) }),
    'chats.deleteBookmark': v.object({ history: id, bookmark: id }),
    // Outcome: the draft as merged with what other tabs typed. `change`: the page's id for the newest edit in it,
    // which `EditsView.box` then reports.
    'chats.draft': v.object({ history: id, ...draft.entries, change: v.optional(v.pipe(v.string(), v.minLength(1))) }),
    // One step back or forward through where the tab has been, in this chat or another.
    'chats.step': v.object({ back: v.boolean() }),

    // Adds messages at the end `after`; null: at the start, under `greeting` if one is shown, which is stored then.
    // `before`: puts the one message between `after` and that reply to it. A `sendKey` stored before isn't stored again.
    // `draft`: what of it was typed, which leaves the draft as the message is stored.
    'messages.add': v.object({
        history: id,
        after: v.nullable(nodeId),
        before: v.optional(nodeId),
        greeting: v.optional(greeting),
        draft: v.optional(draft),
        messages: v.pipe(v.array(v.object({ ...written.entries, sendKey: v.optional(v.string()) })), v.minLength(1)),
    }),
    // Another in place of the message, which stays beside it.
    'messages.addSwipe': v.object({ history: id, beside: reached, message: written }),
    // `finished` false while it is still being typed: an edit that makes the message equal to another beside it is then
    // refused instead of merging the two.
    'messages.edit': v.object({
        history: id,
        edits: v.pipe(v.array(v.object({ message: nodeId, ...patch.entries })), v.minLength(1)),
        finished: v.optional(v.boolean(), true),
    }),
    // What is typed into an unfinished edit, begun by its first write. Outcome: a `WriteOutcome`
    // (@st/protocol/documents).
    'messages.draftEdit': v.object({ history: id, message: nodeId, ...documentWrite }),
    // Changes the message to the edit's text, as `messages.edit`.
    'messages.finishEdit': v.object({ history: id, message: nodeId }),
    'messages.dropEdit': v.object({ history: id, message: nodeId }),
    // Says who speaks in these messages.
    'messages.speaker': v.object({ history: id, messages: v.pipe(v.array(nodeId), v.minLength(1)), speaker }),
    // `range`: takes the messages from `message` to `last` out of the tab's line, `everywhere` out of every line, with
    // what follows moving up. The others go with everything below: `swipe` the message, `swipes` it and all beside it,
    // `below` what follows it, `line` what only the line that ends at it has. All to the recycle bin.
    'messages.delete': v.object({
        history: id,
        message: nodeId,
        what: v.picklist(['swipe', 'swipes', 'below', 'line', 'range', 'everywhere']),
        last: v.optional(nodeId),
    }),
    // Shows a message or greeting with the line below it, or the one beside it.
    'messages.show': v.object({ history: id, to: reached, side: v.optional(v.picklist(['before', 'after'])) }),
} satisfies ActionSchemas;

export type Actions = { [T in keyof typeof actions]: v.InferOutput<(typeof actions)[T]> };

export const queries = {
    // A part of the line that ends at `at`, the last first; `before` as given back as `next`.
    'messages.read': v.object({ history: id, at: nodeId, before: v.optional(nodeId), limit: limit(200) }),
    // What stands to the left and right of each, with the line that would show below it.
    'messages.near': v.object({ history: id, of: v.pipe(v.array(reached), v.maxLength(100)) }),
    // What applies at a point, each with the point that says it; `keys` or those that start with `prefix`.
    'chats.held': v.object({ ...place, keys: v.optional(v.array(key)), prefix: v.optional(v.string()) }),
    // Who is present, in order.
    'chats.present': v.object(place),
    // Everyone who is or was present on the line up to there, or wrote in it.
    'chats.who': v.object(place),
    // Where the character was present or played, the last used first; `before` as given back as `next`.
    'chats.of': v.object({ character: id, before: v.optional(v.string()), limit: limit(200) }),
    'chats.info': v.object({
        histories: v.pipe(v.array(id), v.maxLength(200)),
        fields: v.pipe(v.array(v.picklist(FIELDS)), v.minLength(1)),
    }),
    // The ends of a history's lines and its bookmarks. With `search`, those whose text or bookmark has it: `scan` goes on
    // through text not searched yet.
    'chats.lines': v.object({
        history: id,
        search: v.optional(v.string(), ''),
        after: v.optional(v.string()),
        scan: v.optional(v.string()),
        limit: limit(200),
        bookmarksOnly: v.optional(v.boolean(), false),
    }),
};

export type Queries = { [T in keyof typeof queries]: v.InferOutput<(typeof queries)[T]> };

export type Speaker = { avatar: string; name: Data };

// `generated`: the parts `[from, to)` a model wrote. `persona`: whom the user played who wrote the rest.
export type Authorship = { persona?: string; generated?: [number, number][] };

// `greeting` instead of `message` for one nothing has been written under yet. `name`: what the speaker was called then.
// `index` of `count`: its place among those beside it. `bookmarks`: names, the newest last. `activated`: which lorebook
// entries were in its prompt is kept (`@st/activations`). `hidden`: not in prompts.
export type Message = {
    message: string | null;
    greeting?: Greeting;
    speaker: string;
    name: Data;
    role: 'user' | 'assistant' | 'system';
    hidden: boolean;
    text: Data;
    title?: Data;
    date: string | number | null;
    index: number;
    count: number;
    bookmarks: Data[];
    activated: boolean;
    damaged?: true;
    authorship?: Authorship;
    extra: Record<string, unknown>;
};

// Values of the name macros in a text, by the text's scope (`TextScope` in `src/message-scope.js`).
export type MacroValues = {
    speaker: string | null;
    persona: string | null;
    user: string | null;
    values: Record<string, string | null>;
    about?: unknown;
}[];

// `speakers`: those of `messages` that are in the library or were, by id. `links`: names of lorebook entries in the texts.
export type Messages = {
    messages: Message[];
    speakers: Record<string, Speaker>;
    macros?: MacroValues;
    links: unknown;
    nameStyles: NameStyles;
};
export type Part = Messages & { next: string | null };

export type Present = { id: string; avatar: string; name: Data; muted: boolean };
export type Who = { id: string; avatar: string; name: Data; played: boolean; present: boolean };
export type Held = { key: string; value: unknown; at: string | null };
export type ChatOf = {
    history: string;
    at: string | null;
    bookmark: Data | null;
    played: boolean;
    last: number | null;
};
export type Info = {
    name?: Data | null;
    picture?: string | null;
    favorite?: boolean;
    tags?: string[];
    present?: Present[];
};
export type Line = {
    kind: 'at' | 'group' | 'bookmark';
    at: string | null;
    bookmark: { id: string; name: Data } | null;
    split: { message: string | null; number: number | null } | null;
    others: number;
    messages: number;
    text: Data | null;
    last: number | null;
};
export type Lines = { lines: Line[]; next: string | null; scan: string | null; exact: boolean };

export type Draft = {
    owner: Reached | { root: true };
    text: string;
    macros?: { values: Record<string, string | null>; about?: unknown };
};

// The end of the tab's line, the last message first. At a start `at` is null and the only message is the greeting
// shown, if someone there has one. `more`: there are messages above these.
export type LineView =
    | ({
          history: string;
          at: string | null;
          more: boolean;
          present: Present[];
          draft: Draft | null;
      } & Messages)
    | null;

// A message as a device keeps it. `name`: only if it isn't what `speakers` calls the speaker now, so that renaming a
// character changes no message.
export type KeptMessage = Omit<Message, 'name'> & { name?: Data };
export type Block = { messages: KeptMessage[] };

// What depends on more than the messages, by their place in the block or end: `tokens`, null while they are counted, and
// `links` to the lorebook entries named in the text, as `[from, to, entry]`. `entries`: those entries.
export type Notes = {
    tokens: (number | null)[];
    links?: Record<string, [number, number, string][]>;
    entries?: Record<string, { world: string; picture: string | null }>;
};

// The tab's line, the first message first: those in `blocks`, then those in `end`. Where a block ends depends only on
// the message it ends with, so a change to the line changes only blocks it is in, and lines that part share those above.
// `more`: there are messages above these, which come next. At a start `at` is null and the only message is the greeting
// shown, if someone there has one.
export type MessagesView = {
    history: string;
    at: string | null;
    more: boolean;
    blocks: Block[];
    end: KeptMessage[];
    notes: { blocks: Notes[]; end: Notes };
    present: Present[];
    speakers: Record<string, Speaker>;
    macros: MacroValues;
    nameStyles: NameStyles;
} | null;

// `includes`: the newest of this tab's own writes that the text has.
export type BoxView = (Draft & { history: string; includes: string | null }) | null;

// `edits`: the unfinished edits' texts, by message. `includes`: by message, the newest of this tab's own writes that
// its edit has; `box`: the newest the unsent text (`LineView.draft`) has.
export type EditsView = {
    history: string;
    edits: Record<string, string>;
    includes: Record<string, string>;
    box: string | null;
} | null;

/**
 * How the root's reader and editor draw a message or the unsent text (public/scripts/chat-text/message-drawing.js).
 * `chat`: names the place its chat is drawn, whose messages share their styles. `generated`: the parts `[from, to)` a
 * model wrote, whose macros stay as written; `to` null is the text's end, however long it grows. `present`: avatars of
 * those there, whose preferences say whether media from other sites load.
 */
export type MessageVoice = {
    chat: string;
    present: readonly string[];
    part: 'text' | 'reasoning';
    generated: (readonly [number, number | null])[];
    macros: Pick<MacroValues[number], 'values' | 'about'> | null;
};
export const messageVoice = (of: MessageVoice): Voice => voice(of);
