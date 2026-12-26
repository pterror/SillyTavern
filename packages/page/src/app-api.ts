// The page core as app code on the kit's JSX sees it: what `@st/page/app` resolves to for TypeScript. It names no DOM
// type, so app programs (no `dom` lib) don't compile the page core's sources; app.ts assigns each implementation to
// its declaration here, in the page core's own program.

import type { Accessor } from 'solid-js';
import type { Data, Text } from '@st/protocol/text';
import type { Upload } from '@st/protocol/upload';

export type ActionResult = { ok: true; outcome?: unknown } | { ok: false; error: string; outcome?: unknown };

/** Identifies an action, so that it isn't done twice. `again`: it may have been sent before, by a page that is gone. */
export type ActionId = { readonly id: string; readonly again: boolean };

/** One session's views and actions. */
export type AppClient = {
    /**
     * Does an action, or asks a query, whose value is the outcome. Resolves once the window has applied the push carrying
     * an action's result. `file`: sent with the action. `as`:
     * only for an action that another page may send again; its id is a UUID.
     */
    send(type: string, payload: unknown, file?: Upload, as?: ActionId): Promise<ActionResult>;
    view<T>(key: string): Accessor<T | undefined>;
    /**
     * As `view`, of a view that shows one of many groups at a time: what it shows of `group` stays on the device, and is
     * there at once the next time. `stateOf`: whether a value is of that group and has all of it.
     */
    keptView: <T>(key: string, group: string, stateOf: (value: T) => 'other' | 'part' | 'whole') => KeptView<T>;
};

/** `now`: as the server has it, maybe of another group. `before`: the last whole value of the group on this device. */
export type KeptView<T> = {
    readonly now: Accessor<T | undefined>;
    readonly before: Accessor<T | undefined>;
};

/** The page tab a surface is in. */
export type AppTab = {
    readonly id: string;
    readonly client: AppClient;
    readonly active: Accessor<boolean>;
    /** The tab closes only once `run` settles: work that writes through the tab's session, which closing deletes. */
    readonly holdClose: (run: Promise<unknown>) => void;
};

/** A registered command, as a page lists it; the kit's `Button command` draws and runs it. */
export type AppCommand = {
    readonly id: string;
    // The registry holds words already translated by old code, so they are drawn as they are.
    readonly label: Data;
    readonly category: Data;
    /** Its bindings as lists show them: each one's keys (`['Ctrl', 'K']`) and the binding written whole (`Ctrl+K`). */
    readonly bindings: readonly AppBinding[];
    /** Bound, but left out of lists (guards, alternate bindings). */
    readonly hidden: boolean;
    /** Settings page showing it: page tag `tag`, while one of `backends` is connected if given. */
    readonly page?: { readonly tag: string; readonly backends?: readonly string[] } | undefined;
    /** When false, it is neither listed nor run. */
    readonly when?: (() => boolean) | undefined;
};

export type AppBinding = { readonly parts: readonly Data[]; readonly text: Data };

/** A command a page adds while it is drawn. `keys`: its default bindings; `typing`: they fire in text fields too. */
export type AppCommandSpec = {
    readonly id: string;
    readonly label: Text;
    readonly category: Text;
    readonly keys?: readonly string[] | undefined;
    readonly typing?: boolean | undefined;
    readonly when?: (() => boolean) | undefined;
    readonly run: () => void;
};

export type AppCommands = {
    all(): readonly AppCommand[];
    /** Calls `listener` when the registry changes; returns the unsubscribe. */
    watch(listener: () => void): () => void;
    /** Adds `commands` to the registry, worded in the language now; returns their removal. */
    register(commands: readonly AppCommandSpec[]): () => void;
};

/**
 * Something said over the page, for what has no place on it: a failure of something started elsewhere, or that went
 * well unseen. What a control on the page did is said by that control.
 */
export type Notice = {
    readonly tone: 'info' | 'ok' | 'warning' | 'error';
    /** A getter over a signal keeps what is shown up to date. */
    readonly text: Text;
    /** A notice that isn't `lasting` closes once `onPress` settled; what it rejects with is said on its button. */
    readonly action?: { readonly label: Text; readonly onPress: () => PromiseLike<unknown> | void } | undefined;
    /** Shown until it is closed, for a state that goes on; else for a few seconds. */
    readonly lasting?: boolean | undefined;
    /** It was closed by the user, or its time was over. */
    readonly onClose?: (() => void) | undefined;
};

export type AppNotices = {
    /** Shows it in place of one with the same words. Returns its closing. */
    show(notice: Notice): () => void;
    /** Says that something failed: `why`, in the app's words or, as a string, in the server's. */
    failed(why: Text | string): void;
};

export declare const useTab: () => AppTab;
export declare const useCommands: () => AppCommands;
export declare const useNotices: () => AppNotices;

/**
 * What pages on this device ask the server to store, kept in the browser until the server has it, so that it outlives
 * them. Not a store of its own: whoever takes what a page left passes it on and drops it.
 */
export type Unconfirmed = {
    /**
     * What pages that are gone left of `group` and `isWanted` is true for, the oldest first. Nothing else in this window
     * is given it. `drop` it once the server has it. A page of another window may still be there; it stores the same.
     */
    take(group: string, isWanted: (value: unknown) => boolean): { value: unknown; drop: () => void }[];
    /** A place for what one page of `group` has. After `leave`, what is still there is for the next page to take. */
    place(group: string): { keep: (value: unknown) => void; clear: () => void; leave: () => void };
};
