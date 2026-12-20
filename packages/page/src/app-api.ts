// The page core as app code on the kit's JSX sees it: what `@st/page/app` resolves to for TypeScript. It names no DOM
// type, so app programs (no `dom` lib) don't compile the page core's sources; app.ts assigns each implementation to
// its declaration here, in the page core's own program.

import type { Accessor } from 'solid-js';

export type ActionResult = { ok: true; outcome?: unknown } | { ok: false; error: string; outcome?: unknown };

/** One session's views and actions. */
export type AppClient = {
    /** Resolves once the window has applied the push carrying the action's result. */
    send(type: string, payload: unknown): Promise<ActionResult>;
    view<T>(key: string): Accessor<T | undefined>;
};

/** The page tab a surface is in. */
export type AppTab = {
    readonly id: string;
    readonly client: AppClient;
    readonly active: Accessor<boolean>;
};

/** A registered command, as a page lists it; the kit's `Button command` draws and runs it. */
export type AppCommand = {
    readonly id: string;
    /** Settings page showing it: page tag `tag`, while one of `backends` is connected if given. */
    readonly page?: { readonly tag: string; readonly backends?: readonly string[] } | undefined;
    /** When false, it is neither listed nor run. */
    readonly when?: (() => boolean) | undefined;
};

export type AppCommands = {
    all(): readonly AppCommand[];
    /** Calls `listener` when the registry changes; returns the unsubscribe. */
    watch(listener: () => void): () => void;
};

export declare const useTab: () => AppTab;
export declare const useCommands: () => AppCommands;
