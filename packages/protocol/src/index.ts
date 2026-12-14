import * as v from 'valibot';

export type ViewFrame =
    | { key: string; version: number; value: unknown }
    | { key: string; version: number; patch: unknown };

export type ActionViews =
    | { ok: true; views: ViewFrame[]; outcome?: unknown }
    | { ok: false; error: string; views: ViewFrame[]; outcome?: unknown };

// `session`: whose views these are, as a window's one stream carries the pushes of every session it shows.
export type ViewPush = { type: 'views'; session: string; views: ViewFrame[] };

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

export const viewActions = {
    'view.open': v.object({ key: v.string() }),
    'view.close': v.object({ key: v.string() }),
    'chat.open': chatOwner,
    'chat.close': v.object({}),
} satisfies ActionSchemas;

export type Payload<S extends ActionSchemas, T extends keyof S> = v.InferInput<S[T]>;

export type Action<S extends ActionSchemas> = { [T in keyof S & string]: { type: T; payload: Payload<S, T> } }[keyof S &
    string];

export type ViewTypes = Record<string, unknown>;
