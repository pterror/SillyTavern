// The page core as app code on the kit's JSX sees it: what `@st/page/app` resolves to for TypeScript. It names no DOM
// type, so app programs (no `dom` lib) don't compile the page core's sources; app.ts assigns each implementation to
// its declaration here, in the page core's own program.

import type { Accessor } from 'solid-js';
import type { Data, Text } from '@st/protocol/text';
import type { Upload } from '@st/protocol/upload';

export type ActionResult = { ok: true; outcome?: unknown } | { ok: false; error: string; outcome?: unknown };

/** One session's views and actions. */
export type AppClient = {
    /** Resolves once the window has applied the push carrying the action's result. `file`: sent with the action. */
    send(type: string, payload: unknown, file?: Upload): Promise<ActionResult>;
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

export declare const useTab: () => AppTab;
export declare const useCommands: () => AppCommands;
