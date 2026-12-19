import { createContext, useContext } from 'solid-js';
import type { Accessor } from 'solid-js';
import type { Client } from './client.ts';
import type { Commands } from './commands.ts';
import type { FocusActions } from './focus-actions.ts';

export type Ui = {
    // Client of the old page's session (docs/design/tabs.md, stage 1). Surfaces inside a tab use `useTab().client`.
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

// Options for `tabs.openPage`. `preview`: plain click. `new`: Ctrl, Alt or middle click. `subject`: key of the shown
// item, used to find a tab already showing it.
export type OpenHow = { preview?: boolean; new?: boolean; subject?: string };

// Tab containing the surface. `openPage` calls `tabs.openPage` and resolves to the new tab's client, or an error.
export type Tab = {
    id: string;
    session: Accessor<string>;
    client: Client;
    active: Accessor<boolean>;
    openPage: (page: string, how?: OpenHow) => Promise<{ client: Client } | { error: string }>;
};

const TabContext = createContext<Tab>();

export const TabProvider = TabContext;

export function useTab(): Tab {
    return useContext(TabContext);
}
