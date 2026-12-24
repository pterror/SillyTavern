import * as v from 'valibot';

// A window holds keyed entities, each a record of fields. A session's view is the entity `rootKey(session, view)`
// with one field, `value`. A field value is a record (diffed per field), a list of entities (diffed by key), or
// anything else (replaced whole). An entity nested in a value is sent as `{ [REF]: key }`.
export const REF = '\u0000ref';

export const rootKey = (session: string, view: string): string => `${session} ${view}`;

// `s`: whole value; `a` is set when the new or the replaced value contains entities (set, not reconciled).
// `r`: changed fields of a record.
// `l`: list edits, each a count of ids kept (>= 0), a count dropped (< 0), or an array of inserted ids; ids after the
// last edit are kept.
// `d`: field deleted.
// `m`: deep-merged into the held value (used by views read in parts).
export type FieldChange =
    | { s: unknown; a?: 1 }
    | { r: Record<string, FieldChange> }
    | { l: (number | string[])[] }
    | { d: 1 }
    | { m: unknown };

// `f`: changed fields; `v`: whole entity. `h`: hash after the change, null if the server doesn't know it. `b`: hash
// of the entity `f` applies to; omitted means apply to whatever is held.
export type EntityChange =
    | { k: string; h: string | null; b?: string; f: Record<string, FieldChange> }
    | { k: string; h: string; v: Record<string, unknown> };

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
]);

// The answer of an action's own HTTP endpoint, where nothing is shown.
export type HttpAnswer = { ok: true; outcome?: unknown } | { ok: false; error: string; outcome?: unknown };

// Session the request acts for.
export const SESSION_HEADER = 'X-ST-Session';
// A UUID the caller makes for an action. Sent again with the same one, the action isn't done twice and gets its first
// answer.
export const ACTION_ID_HEADER = 'X-ST-Action-Id';

// Query result for a caller that isn't a tab (a script), computed from the user's data alone.
export type QueryValueOrError = { ok: true; value: unknown } | { ok: false; error: string };

export type ActionSchemas = Record<string, v.GenericSchema>;

export const chatOwner = v.union([
    v.object({ avatar: v.pipe(v.string(), v.minLength(1)) }),
    v.object({ group: v.pipe(v.string(), v.minLength(1)) }),
]);

export type ChatOwner = v.InferOutput<typeof chatOwner>;

// `url`: thumbnail URL as stored. `still`: first-frame thumbnail of an animated image, shown instead when the
// animated-thumbnails setting is off.
export type Thumbnail = { url: string; still: string | null };

// Character or group avatar as the character list draws it: one image, or (`collage`) a group's collage of its first
// members' images. Empty `images` for a group with neither.
export type Avatar = { images: Thumbnail[]; collage: boolean };

// A page a feature shows in its own tab. `actsOnChat`: its views read the chat of the tab they
// act for (the last chat tab the user was in, or the page's target).
export type PageSpec = { id: string; actsOnChat: boolean };

export const viewActions = {
    'view.open': v.object({ key: v.string() }),
    'view.close': v.object({ key: v.string() }),
    'chat.open': chatOwner,
    'chat.close': v.object({}),
    // Sent by a window on a new connection: hashes of held entities, and per session its open views and, if given,
    // the chat the old page shows (null: none).
    'window.sync': v.object({
        held: v.record(v.string(), v.string()),
        sessions: v.record(
            v.string(),
            v.object({ views: v.array(v.string()), chat: v.optional(v.nullable(chatOwner)) }),
        ),
    }),
} satisfies ActionSchemas;

export type Payload<S extends ActionSchemas, T extends keyof S> = v.InferInput<S[T]>;

export type Action<S extends ActionSchemas> = { [T in keyof S & string]: { type: T; payload: Payload<S, T> } }[keyof S &
    string];

export type ViewTypes = Record<string, unknown>;
