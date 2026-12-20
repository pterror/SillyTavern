import * as v from 'valibot';
import type { User } from './index.ts';

// Persists per-session feature state in the user's store alongside the session, so it survives reloads and restarts.
// Deleting a session deletes its states.
export type SessionStore = {
    // The session's states keyed by `sessionState` name.
    read(user: User, session: string): Promise<Record<string, unknown>>;
    // `value` null clears the state.
    write(user: User, session: string, name: string, value: unknown): Promise<void>;
};

// Per-tab feature state (a topic, a list's pages, an open thing). The server loads a session's states before a feature reads
// or acts in it, keeps them in memory while the tab is shown, and writes each change through to the store. Changes don't
// mark views automatically: the action that sets it must list the views in `changed`.
export type SessionState<T> = {
    readonly name: string;
    // null if the session has no state.
    get(session: string): T | null;
    set(session: string, value: T | null): void;
    // In-memory sessions that have a state.
    held(): [string, T][];
    // Reads the stored state through the store so the reading view is reread on change (`storeChanged`). Use when
    // reading another session's state.
    stored(user: User, session: string): Promise<T | null>;
};

// Server-side persistence hooks for session states.
export type Keeper = {
    write(user: User, session: string, name: string, value: unknown): void;
    read(user: User, session: string): Promise<Record<string, unknown>>;
};

type Kept = {
    keep(keeper: Keeper): void;
    loaded(user: User, session: string, stored: unknown): void;
    forget(session: string): void;
};

const kept = new WeakMap<SessionState<unknown>, Kept>();

export const keptOf = (state: SessionState<unknown>): Kept => kept.get(state)!;

// `name`: the feature's name, as used for its action prefix. `schema`: stored values that fail it (e.g. from an older
// version of the feature) read as null.
export function sessionState<T>(name: string, schema: v.GenericSchema<unknown, T>): SessionState<T> {
    // `user`: set once the server loads the session; null where states aren't persisted (a feature's own tests).
    const values = new Map<string, { user: User | null; value: T | null }>();
    let keeper: Keeper | null = null;
    const parsed = (stored: unknown): T | null => {
        if (stored === undefined || stored === null) return null;
        const result = v.safeParse(schema, stored);
        return result.success ? result.output : null;
    };
    const state: SessionState<T> = {
        name,
        get: (session) => values.get(session)?.value ?? null,
        set(session, value) {
            const user = values.get(session)?.user ?? null;
            values.set(session, { user, value });
            if (user !== null) keeper?.write(user, session, name, value);
        },
        held: () =>
            [...values].flatMap(([session, { value }]): [string, T][] => (value === null ? [] : [[session, value]])),
        async stored(user, session) {
            if (!keeper) return state.get(session);
            return parsed((await keeper.read(user, session))[name]);
        },
    };
    kept.set(state as SessionState<unknown>, {
        keep(given) {
            keeper = given;
        },
        loaded(user, session, stored) {
            values.set(session, { user, value: parsed(stored) });
        },
        forget(session) {
            values.delete(session);
        },
    });
    return state;
}
