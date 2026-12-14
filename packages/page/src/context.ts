import { createContext, useContext } from 'solid-js';
import type { Accessor } from 'solid-js';
import type { Client } from './client.ts';
import type { Commands } from './commands.ts';
import type { FocusActions } from './focus-actions.ts';

export type Ui = {
    // The client of the session old code acts for (docs/design/tabs.md, stage 1); a surface in a tab uses its tab's.
    client: Client;
    commands: Commands;
    focusActions: FocusActions;
    t: (text: string, key?: string) => string;
};

const UiContext = createContext<Ui>();

export const UiProvider = UiContext;

export function useUi(): Ui {
    return useContext(UiContext);
}

// The tab a surface is drawn in: its session's client, and whether it's the window's active tab.
export type Tab = {
    id: string;
    session: Accessor<string>;
    client: Client;
    active: Accessor<boolean>;
};

const TabContext = createContext<Tab>();

export const TabProvider = TabContext;

export function useTab(): Tab {
    return useContext(TabContext);
}
