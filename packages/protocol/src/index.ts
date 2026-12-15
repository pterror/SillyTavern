import * as v from 'valibot';

// What a window holds is entities: records of fields, each keyed. A view of a session is the entity
// `rootKey(session, view)`, whose one field `value` is the view's value. A field's value is a record (its fields
// changed one by one), a list of entities (edited by key) or any other value (replaced whole). An entity found inside a
// value is sent as `{ [REF]: key }`.
export const REF = '\u0000ref';

export const rootKey = (session: string, view: string): string => `${session} ${view}`;

// `s`: the value whole, `a` when it or the value it replaces holds entities (so it is set, not reconciled); `r`: the
// record's fields that changed; `l`: a list's edits, each a count of ids kept (>= 0), dropped (< 0), or ids inserted,
// what follows the last edit kept; `d`: the field is gone; `m`: deep-merged into what is held, as a part of a view
// read in parts adds to it.
export type FieldChange =
    | { s: unknown; a?: 1 }
    | { r: Record<string, FieldChange> }
    | { l: (number | string[])[] }
    | { d: 1 }
    | { m: unknown };

// An entity's fields changed (`f`), or the entity whole (`v`). `h`: its hash after the change, null when the server
// doesn't know it; `b`: the hash of what `f` applies to, left out when it applies to whatever is held.
export type EntityChange =
    | { k: string; h: string | null; b?: string; f: Record<string, FieldChange> }
    | { k: string; h: string; v: Record<string, unknown> };

// One change to a window, in the order of `seq` within its connection `conn`: entities changed, then those no open
// view reaches any more (`drop`). `read`: the version each view read for it was read at, by root key.
export type ViewPush = {
    type: 'views';
    conn: string;
    seq: number;
    entities: EntityChange[];
    drop: string[];
    read: Record<string, number>;
};

// `at`: once the window has applied the push `at.seq` of connection `at.conn`, it shows what the action did; null when
// the session isn't in a connected window, whose next sync brings the views.
export type ActionAnswer =
    | { ok: true; outcome?: unknown; at: { conn: string; seq: number } | null }
    | { ok: false; error: string; outcome?: unknown; at: { conn: string; seq: number } | null };

// The session a request acts for.
export const SESSION_HEADER = 'X-ST-Session';

// The answer to a read: what an area answers for a caller that isn't a tab (a script), from the user's data alone.
export type QueryValueOrError = { ok: true; value: unknown } | { ok: false; error: string };

export type ActionSchemas = Record<string, v.GenericSchema>;

export const chatOwner = v.union([
    v.object({ avatar: v.pipe(v.string(), v.minLength(1)) }),
    v.object({ group: v.pipe(v.string(), v.minLength(1)) }),
]);

export type ChatOwner = v.InferOutput<typeof chatOwner>;

// An image's thumbnail as the store names it; `still`: its first frame's, for an animated image, shown in its place
// when the animated-thumbnails setting is off.
export type Thumbnail = { url: string; still: string | null };

// The image a character or group is drawn with, as the character list draws it: one image, or a group's collage of its
// first members' (`collage`); no image for a group that has neither.
export type Avatar = { images: Thumbnail[]; collage: boolean };

// A surface an area shows in a tab of its own (docs/design/tabs.md). `actsOnChat`: its views read the chat of the tab
// they act for: the chat tab the user was in last, or the one the page targets.
// `area`: where a tab of the page opens unless the user put one elsewhere before: main by default.
export type PageSpec = { id: string; actsOnChat: boolean; area?: 'main' | 'left' | 'right' | 'bottom' };

export const viewActions = {
    'view.open': v.object({ key: v.string() }),
    'view.close': v.object({ key: v.string() }),
    'chat.open': chatOwner,
    'chat.close': v.object({}),
    // A window starting on a new connection: the hashes of the entities it holds, and per session the views it shows
    // and, for a session that names it, the chat the old page shows in it (null: none).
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
