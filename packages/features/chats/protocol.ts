import * as v from 'valibot';
import { chatStart } from '@st/protocol';
import type { ActionSchemas, Thumbnail } from '@st/protocol';
import { documentWrite, draftChange } from '@st/protocol/documents';
import type { NameStyles } from '@st/protocol/name-styles';
import type { Data } from '@st/protocol/text';
import type { NameScope, NameValues } from '@st/protocol/voice';

// The whole line the tab is at, newest messages first (`MessagesView`).
export const MESSAGES_VIEW = 'chats.messages';
// The unsent text at the end of that line (`BoxView`).
export const BOX_VIEW = 'chats.box';
// Edits of the history's messages that aren't finished (`EditsView`).
export const EDITS_VIEW = 'chats.edits';
// What the states of that line change (`ChangesView`).
export const CHANGES_VIEW = 'chats.changes';
// The styles that cards give the whole app while the tab is active (`CardStylesView`).
export const CARD_STYLES_VIEW = 'chats.cardStyles';

// Held while pictures, videos and sounds of other sites load in the messages.
export const OUTSIDE_MEDIA = 'outsideMedia';
// Beginnings of the keys that are about a thing in the library, as src/held.js writes them: `present:<character>`,
// `lorebook:<lorebook>`, `timed:<effect>:<entry>`, `fact:<thing>:<name>`. Settings are `stmt:…`.
export const PRESENT = 'present:';
export const LOREBOOK = 'lorebook:';
export const TIMED = 'timed:';
export const FACT = 'fact:';
export const STATEMENT = 'stmt:';

const id = v.pipe(v.string(), v.regex(/^[1-9]\d*$/));
const nodeId = v.pipe(v.string(), v.minLength(1));
const key = v.pipe(v.string(), v.minLength(1));
const limit = (most: number) => v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(most));

// A point of a history: a message, or null for its start. Left out, it is where the tab is.
const point = { history: id, at: v.optional(v.nullable(nodeId)) };
// What a change to a state is for: everything that follows it (`inPlace`), or only the tab's line, which then goes
// through a new state in its place while other lines keep the old one (`beside`). Left out, nothing is changed if other
// lines go through the state, and the outcome says how many (`Changed`).
const how = v.optional(v.picklist(['inPlace', 'beside']));
// A query isn't asked by a tab, so it always names its point.
const place = { history: id, at: v.nullable(nodeId) };
const { people } = chatStart.entries;
const held = chatStart.entries.hold.wrapped;

// A greeting of someone present at the start, which no message stands for yet.
const greeting = v.object({ speaker: id, id: v.pipe(v.number(), v.integer(), v.minValue(0)) });
export type Greeting = v.InferOutput<typeof greeting>;

const reached = v.union([v.object({ message: nodeId }), v.object({ greeting })]);
export type Reached = v.InferOutput<typeof reached>;
// What `EditsView` has its edit under.
export const editKey = (of: Reached): string =>
    'message' in of ? of.message : `greeting/${of.greeting.speaker}/${of.greeting.id}`;

// Who speaks in a message: a character's id, `nobody` (a narrator, a comment) or `unknown`.
const speaker = v.union([id, v.literal('nobody'), v.literal('unknown')]);

const extra = v.record(v.string(), v.unknown());

// What is typed at the end of a line; `changes` lead from the text the page began with to `text`.
const draft = v.object({
    owner: v.union([...reached.options, v.object({ root: v.literal(true) })]),
    text: v.string(),
    changes: v.array(draftChange),
});

// A file that waits to be sent, as the list of the message's `extra` that it goes into has it.
const waiting = v.object({ list: v.picklist(['media', 'files']), entry: v.looseObject({ url: v.string() }) });
export type WaitingFile = v.InferOutput<typeof waiting>;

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
    // `at` left out: where the tab was last in it, else where it was used last. `isEnd`: the line ends at `at`; else it
    // goes on to where the latest one through it ends.
    'chats.open': v.object({ ...point, isEnd: v.optional(v.boolean()) }),
    // Changes what a state holds from there on. Outcome of these and of `states.describe`: `Changed`.
    'chats.hold': v.object({ ...point, how, set: v.optional(held, {}), unset: v.optional(v.array(key), []) }),
    // The three that change who is present. `join`: `place` is how many come before the character; left out, all others do.
    'chats.join': v.object({
        ...point,
        how,
        character: id,
        muted: v.optional(v.boolean(), false),
        place: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0))),
    }),
    'chats.leave': v.object({ ...point, how, character: id }),
    'chats.arrange': v.object({ ...point, how, people }),
    // Starts or ends an effect of an entry at the point, by the entry's own id, for as long as its settings say.
    'chats.timedEffect': v.object({
        ...point,
        how,
        entry: id,
        effect: v.picklist(['sticky', 'cooldown']),
        active: v.boolean(),
    }),
    // What this one state is called and marked with. null takes the name or picture away. `picture`: the path of a stored
    // image. `tags`: the keys of all it has.
    'states.describe': v.object({
        ...point,
        how,
        name: v.optional(v.nullable(v.pipe(v.string(), v.trim(), v.minLength(1)))),
        picture: v.optional(v.nullable(v.pipe(v.string(), v.minLength(1)))),
        favorite: v.optional(v.boolean()),
        tags: v.optional(v.array(key)),
    }),
    // Outcome: the bookmark. Without `name`, the first free numbered one. `message` null: the start. `follow`: at the end
    // of a line, it marks where the line has got to: it goes along as messages are added, and to another version of the
    // last one when a tab at it passes to that and nothing follows it either.
    'chats.bookmark': v.object({
        history: id,
        message: v.nullable(nodeId),
        name: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1))),
        follow: v.optional(v.boolean(), false),
    }),
    'chats.changeBookmark': v.object({
        history: id,
        bookmark: id,
        name: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1))),
        follow: v.optional(v.boolean()),
    }),
    // Outcome: what it was (`BookmarkDeleted`), to make it again. `onlyBare`: refused if it holds more than its name and
    // place, which would go with it: settings stated at it, or a name look.
    'chats.deleteBookmark': v.object({ history: id, bookmark: id, onlyBare: v.optional(v.boolean(), false) }),
    // Outcome: the draft as merged with what other tabs typed. `change`: the page's id for the newest edit in it,
    // which `BoxView.includes` then reports.
    'chats.draft': v.object({ history: id, ...draft.entries, change: v.optional(v.pipe(v.string(), v.minLength(1))) }),
    // Changes the files waiting there to be sent with what is typed (`BoxView.files`). `remove`: by address.
    'chats.waitingFiles': v.object({
        history: id,
        owner: draft.entries.owner,
        add: v.optional(v.array(waiting), []),
        remove: v.optional(v.array(v.string()), []),
    }),
    // Stores the file sent along: a picture, video or sound as it is, any other as text, which it must be. `waits`: at the
    // tab's end, to be sent with what is typed there. Outcome: a `WaitingFile`.
    'chats.attach': v.object({ history: id, waits: v.boolean() }),
    // Adds the messages of the file sent along, with the character. Outcome: `Imported`.
    'chats.import': v.object({ character: id }),
    // One step back or forward through where the tab has been.
    'chats.step': v.object({ back: v.boolean() }),

    // Adds messages at the end `after`; null: at the start, under `greeting` if one is shown, which is stored then.
    // `before`: puts the one message between `after`, which can be the start, and that message under it, for whom `how`
    // says. A `sendKey` stored before isn't stored again. `draft`: what of it was typed, which leaves the draft as the
    // message is stored. Without `messages`, only the greeting is stored. Outcome: `messages`, the new ones, and
    // `greeting`, the message that stands for it now; with `before` also as `Changed`.
    'messages.add': v.object({
        history: id,
        after: v.nullable(nodeId),
        before: v.optional(nodeId),
        how,
        greeting: v.optional(greeting),
        draft: v.optional(draft),
        messages: v.array(v.object({ ...written.entries, sendKey: v.optional(v.string()) })),
    }),
    // Another in place of the message, which stays beside it.
    'messages.addSwipe': v.object({ history: id, beside: reached, message: written }),
    // With several messages, `others` in the outcome is the most lines that go through one of them.
    'messages.edit': v.object({
        history: id,
        edits: v.pipe(v.array(v.object({ message: nodeId, ...patch.entries })), v.minLength(1)),
        how,
    }),
    // What is typed into an unfinished edit, begun by its first write. Outcome: a `WriteOutcome`
    // (@st/protocol/documents).
    'messages.draftEdit': v.object({ history: id, of: reached, ...documentWrite }),
    // Changes the message to the edit's text, as `messages.edit`. A greeting is stored with it as a message that stands in
    // its place in this history; the card keeps its own. `card`: for what still is the card's greeting (the one shown
    // that nothing is written under, or a first message with the text of the greeting it was stored from), whether the
    // card's changes too, as `messages.greetingText`. Left out, nothing is changed if it is one, and the outcome says
    // so (`Changed`). `branch`: the message stays as it is, with what follows it, and the edit's text is a new message
    // beside it, which the tab's line ends at from then on. Nothing else changes, the card neither, so nothing is asked;
    // refused if the text is the message's.
    'messages.finishEdit': v.object({
        history: id,
        of: reached,
        how,
        card: v.optional(v.boolean()),
        branch: v.optional(v.literal(true)),
    }),
    // Gives the card's greeting that `of` still is another text, as the character editor does, and with it the message
    // stored from it, as `messages.edit`. Of a greeting nothing is written under, the history stores nothing.
    'messages.greetingText': v.object({ history: id, of: reached, text: v.string(), how }),
    'messages.dropEdit': v.object({ history: id, of: reached }),
    // Says who speaks in these messages.
    'messages.speaker': v.object({ history: id, messages: v.pipe(v.array(nodeId), v.minLength(1)), speaker, how }),
    // `range`: the messages from `message` to `last`, with what follows moving up. The others go with everything below:
    // `swipe` the message, `swipes` it and all beside it, `below` what follows it, `line` what only the line that ends at
    // it has, which is never another's. `beside`: only the tab's line loses them. `message` null: the start, which goes
    // with `swipe`, or with `line` if nothing follows it. All to the recycle bin, as one item.
    'messages.delete': v.object({
        history: id,
        message: v.nullable(nodeId),
        what: v.picklist(['swipe', 'swipes', 'below', 'line', 'range']),
        last: v.optional(nodeId),
        how,
    }),
    // Shows a message or greeting with the line below it, or the one beside it.
    'messages.show': v.object({ history: id, to: reached, side: v.optional(v.picklist(['before', 'after'])) }),
    // Shows a greeting of a card at the start: the stored message that stands for it there, with its line, else the
    // greeting itself. `messages.show` goes only to a greeting that no message stands for.
    'messages.useGreeting': v.object({ history: id, greeting }),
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
    // The ends of lines the character is or was in, or played, the last used first; `before` as given back as `next`.
    'states.of': v.object({ character: id, before: v.optional(v.string()), limit: limit(200) }),
    // Of those ends, the last used where only the character is present, else the last used of all; null without any.
    'states.last': v.object({ character: id }),
    // In the order asked for.
    'states.info': v.object({
        states: v.pipe(v.array(v.object(place)), v.maxLength(200)),
        fields: v.pipe(v.array(v.picklist(FIELDS)), v.minLength(1)),
    }),
    // The ends of a history's lines and its bookmarks; without `history`, of all of them. `line`: a message, for only the
    // lines that have the first thing in common that was written in its line. With `search`, those whose text or bookmark
    // has it: `scan` goes on through text not searched yet. Without `history`, only whole words are searched for, and a
    // page can be empty although there is a `next` one.
    'chats.lines': v.object({
        history: v.optional(id),
        line: v.optional(nodeId),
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
// `index` of `count`: its place among those beside it. `bookmarks`: those at it, the newest last. `entriesUsed`: how many
// lorebook entries were in its prompt, left out where that wasn't kept (`@st/activations`). `hidden`: not in prompts.
export type Message = {
    message: string | null;
    greeting?: Greeting;
    speaker: string;
    name: Data;
    role: 'user' | 'assistant' | 'system';
    hidden: boolean;
    text: Data;
    title?: Data;
    date: number | null;
    index: number;
    count: number;
    bookmarks: { id: string; name: Data }[];
    entriesUsed?: number;
    damaged?: true;
    authorship?: Authorship;
    extra: Record<string, unknown>;
};

// What the names in texts stand for, by the scope a text is in (`TextScope` in `src/message-scope.js`).
export type MacroValues = (NameValues & Pick<NameScope, 'speaker' | 'persona' | 'user'>)[];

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
// `others`: how many other lines go through the state. `done` false: they would have changed too, and `how` didn't say
// whether they should, so nothing was. `greeting`: nothing was changed because it is the card's greeting, and `card`
// didn't say whether the card's should change. `history`: where the tab is now.
export type Changed = { done: boolean; others: number; greeting?: true; history?: string };
// `message`: where it was, null for the start. `follow`: as for `chats.bookmark`.
export type BookmarkDeleted = { message: string | null; name: Data; follow: boolean };
// A state in a list: the end of a line, or a bookmarked one. `others`: how many other ends it stands for, which split off
// at the same state, `split`, with its number from 0; null for the start. `played`: in a character's list, whether they are
// there only as played by the user. `last`: when it was used.
export type Listed = {
    history: string;
    at: string | null;
    bookmarks: { id: string; name: Data }[];
    split: { message: string | null; number: number | null } | null;
    others: number;
    messages: number;
    text: Data | null;
    last: number | null;
    played: boolean;
};
export type Info = {
    name?: Data | null;
    picture?: string | null;
    favorite?: boolean;
    tags?: string[];
    present?: Present[];
};
export type Lines = { lines: Listed[]; next: string | null; scan: string | null; exact: boolean };

export type Draft = {
    owner: Reached | { root: true };
    text: string;
    macros?: NameValues;
};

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

// The words in messages that set off lorebook entries, by the message's place in the block or end, as
// `[from, to, reply, entries]`: disjoint, in order. `reply`: the latest reply of the line that had the entries, by its
// place in `replies`; `entries`: which of those it used, by their place among them.
export type Triggers = {
    replies: string[];
    words: Record<string, [number, number, number, number[]][]>;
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
    // null where no word did.
    triggers: { blocks: (Triggers | null)[]; end: Triggers | null };
    present: Present[];
    // Also those present who said nothing yet. `picture`: null if theirs can't be read.
    speakers: Record<string, Speaker & { picture: Thumbnail | null }>;
    macros: MacroValues;
    nameStyles: NameStyles;
} | null;

// `files`: those waiting to be sent with the text. `includes`: the newest of this tab's own writes that the text has.
export type BoxView = (Draft & { history: string; files: WaitingFile[]; includes: string | null }) | null;

// Both by `editKey`. `edits`: the unfinished edits' texts. `includes`: the newest of this tab's own writes that the
// edit has.
export type EditsView = {
    history: string;
    edits: Record<string, string>;
    includes: Record<string, string>;
} | null;

// What a state holds that what comes before it doesn't. `at`: its message; null for the start. Without `value`, it holds
// nothing under the key any more. The value of a lorebook in use is `true`, as `chats.hold` takes it.
export type Change = { at: string | null; key: string; value?: unknown };
// The thing in the library a key is about. `isGone`: it was deleted, and has no effect; `name` is null if it is unknown.
export type About = { name: Data | null; isGone: boolean };
// `changes`: those of each key in the line's order. `about`: by key, where the key names a thing;
// a persona that is set is under the `PRESENT` key it would have.
/** `ends`: the last message of each line in the file. `failed`: why others weren't stored. */
export type Imported = { ends: { history: string; message: string }[]; failed: string[] };

export type ChangesView = { history: string; changes: Change[]; about: Record<string, About> } | null;

// Of those present whose styles the user allows.
export type CardStylesView = { css: string } | null;
