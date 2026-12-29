import * as v from 'valibot';
import type { Data } from './text.js';

// A window holds keyed entities, each a record of fields. A session's view is the entity `rootKey(session, view)`
// with one field, `value`. A field value is a record (diffed per field), a list of entities (diffed by key), or
// anything else (replaced whole). An entity nested in a value is sent as `{ [REF]: key }`.
export const REF = '\u0000ref';

export const rootKey = (session: string, view: string): string => `${session} ${view}`;

// A number, another one each time a model's server that failed is ready again: token counts a page asked for before can
// be estimates.
export const RECOVERIES_VIEW = 'texts.recoveries';

// `s`: whole value; `a` is set when the new or the replaced value contains entities (set, not reconciled).
// `r`: changed fields of a record.
// `l`: list edits, each a count of ids kept (>= 0), a count dropped (< 0), or an array of inserted ids; ids after the
// last edit are kept.
// `x`: text added at the end of a string.
// `d`: field deleted.
// `m`: deep-merged into the held value (used by views read in parts).
export type FieldChange =
    | { s: unknown; a?: 1 }
    | { r: Record<string, FieldChange> }
    | { l: (number | string[])[] }
    | { x: string }
    | { d: 1 }
    | { m: unknown };

// `f`: changed fields; `v`: whole entity. `h`: hash after the change, null if the server doesn't know it. `b`: hash
// of the entity `f` applies to; omitted means apply to whatever is held. `w`: the entity is kept, by the window after the
// last view showing it closes and by the device across reloads; 1: its hash also stands for the kept entities in it.
export type EntityChange = { w?: 0 | 1 } & (
    | { k: string; h: string | null; b?: string; f: Record<string, FieldChange> }
    | { k: string; h: string; v: Record<string, unknown> }
);

// Ordered by `seq` within connection `conn`. `drop`: entities no open view reaches anymore, applied after
// `entities`. `read`: version each view was read at, by root key.
export type ViewPush = {
    type: 'views';
    conn: string;
    seq: number;
    entities: EntityChange[];
    drop: string[];
    read: Record<string, number>;
};

// `at`: the push (`conn`, `seq`) after which the window reflects the action; null if the session has no connected
// window (its next `window.sync` delivers the views).
export type ActionAnswer =
    | { ok: true; outcome?: unknown; at: { conn: string; seq: number } | null }
    | { ok: false; error: string; outcome?: unknown; at: { conn: string; seq: number } | null };

// The keys of `viewActions`: they say what a window shows and change nothing else.
export const VIEW_ACTIONS: ReadonlySet<string> = new Set([
    'window.sync',
    'chat.open',
    'chat.close',
    'view.open',
    'view.close',
    'window.keeps',
]);

// The answer of an action's own HTTP endpoint, where nothing is shown.
export type HttpAnswer = { ok: true; outcome?: unknown } | { ok: false; error: string; outcome?: unknown };

// Session the request acts for.
export const SESSION_HEADER = 'X-ST-Session';
// A UUID the caller makes for an action. Sent again with the same one, the action isn't done twice and gets its first
// answer.
export const ACTION_ID_HEADER = 'X-ST-Action-Id';

// The answer of a query's own HTTP endpoint, for a caller that isn't a tab (a script). A tab asks as it acts, and gets the
// value as the outcome.
export type QueryValueOrError = { ok: true; value: unknown } | { ok: false; error: string };

export type ActionSchemas = Record<string, v.GenericSchema>;

// The id of a character, a history or another entity, in decimal.
export const entityId = v.pipe(v.string(), v.regex(/^[1-9]\d*$/));
// The node id of a message.
export const messageId = v.pipe(v.string(), v.minLength(1));

// What the start of a chat holds: who is present, in order, and other items by key, as in `src/held.js`; a lorebook is
// turned on with `lorebook:<id>` true.
export const chatStart = v.object({
    people: v.array(v.object({ character: entityId, muted: v.optional(v.boolean(), false) })),
    hold: v.optional(v.record(v.pipe(v.string(), v.minLength(1)), v.unknown()), {}),
});
export type ChatStart = v.InferOutput<typeof chatStart>;

// `url`: thumbnail URL as stored. `still`: first-frame thumbnail of an animated image, shown instead when the
// animated-thumbnails setting is off.
export type Thumbnail = { url: string; still: string | null };

// Picture of a character or chat: one image, or (`collage`) several people's images sharing its box. Empty `images`:
// it has none.
export type Avatar = { images: Thumbnail[]; collage: boolean };

// What a list or tab shows of a chat at a point of it. `history`: the history's id. `name`: the history's own, if it has
// one. `people`: who is present at the point, in order. `picture`: the history's own, else that of those people.
export type Chat = { history: string; name: Data | null; people: { id: string; name: Data }[]; picture: Avatar };

// What a chat is called: its own name, else those of the people there. null: it has neither.
export const chatName = ({ name, people }: Pick<Chat, 'name' | 'people'>): Data | null =>
    name ?? (people.length === 0 ? null : (people.map((person) => person.name).join(', ') as Data));

// A page a feature shows in its own tab. `actsOnChat`: its views read the chat of the tab they
// act for (the last chat tab the user was in, or the page's target).
export type PageSpec = { id: string; actsOnChat: boolean };

// The page of each command's keys and aliases. It belongs to no feature: the page draws it from its command registry.
export const KEYS_PAGE: PageSpec = { id: 'keys', actsOnChat: false };

// The page of the account's backup file and the settings snapshots. It has no feature: both go over HTTP, as files.
export const BACKUPS_PAGE: PageSpec = { id: 'backups', actsOnChat: false };

export const viewActions = {
    'view.open': v.object({ key: v.string() }),
    'view.close': v.object({ key: v.string() }),
    'chat.open': v.object({ history: entityId }),
    'chat.close': v.object({}),
    // Hashes of kept entities the device had; those that a whole one stands for are left out.
    'window.keeps': v.object({ kept: v.record(v.string(), v.string()) }),
    // Sent by a window on a new connection: hashes of held entities, those of kept ones as in `window.keeps`, and per
    // session its open views and, if given, the history the old page shows (null: none).
    'window.sync': v.object({
        held: v.record(v.string(), v.string()),
        kept: v.optional(v.record(v.string(), v.string()), {}),
        sessions: v.record(
            v.string(),
            v.object({ views: v.array(v.string()), chat: v.optional(v.nullable(entityId)) }),
        ),
    }),
} satisfies ActionSchemas;

export type Payload<S extends ActionSchemas, T extends keyof S> = v.InferInput<S[T]>;

export type Action<S extends ActionSchemas> = { [T in keyof S & string]: { type: T; payload: Payload<S, T> } }[keyof S &
    string];

export type ViewTypes = Record<string, unknown>;
