import * as v from 'valibot';
import type { User } from './index.ts';

// Where the server keeps the areas' state for each session: in the user's store, with the session, so it outlives the
// server's memory of the tab (a reload, a restart). The session's states are deleted with it, where it is deleted.
export type SessionStore = {
    // The session's states, by their names (`sessionState`).
    read(user: User, session: string): Promise<Record<string, unknown>>;
    // null: the session has none of that state.
    write(user: User, session: string, name: string, value: unknown): Promise<void>;
};

// An area's state for each session, the tab's own (what it shows: a topic, a list's pages, an open thing). The server
// loads a session's states before an area reads or acts in it, holds them while its tab is shown and writes each change
// through to the store. A view that reads it is marked by the action that changes it, as for any state the area holds.
export type SessionState<T> = {
    readonly name: string;
    // The session's state, null when it has none.
    get(session: string): T | null;
    set(session: string, value: T | null): void;
    // The sessions held now that have a state, with it.
    held(): [string, T][];
    // The state as stored, read through the store, so a view reading it is read again when it changes (`storeChanged`):
    // for a read in another session than the state's.
    stored(user: User, session: string): Promise<T | null>;
};

// The server's side of a state: `write` stores a change, `read` the session's states as stored.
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

// `name`: the area's own, as its actions' prefix is. `schema`: what a stored state must be, else it is none (as one
// stored by an older version of the area).
export function sessionState<T>(name: string, schema: v.GenericSchema<unknown, T>): SessionState<T> {
    // `user`: whose session it is, once the server loaded it; null where states aren't kept (an area's own tests).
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
