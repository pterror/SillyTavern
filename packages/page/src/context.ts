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

// How a page opens (`tabs.openPage`): `preview` for a plain click, `new` for one with Ctrl, Alt or the middle button,
// `subject` the key of what it is to show, by which a tab already showing it is found.
export type OpenHow = { preview?: boolean; new?: boolean; subject?: string };

// The tab a surface is drawn in: its session's client, and whether it's the window's active tab. `openPage` opens a page
// from it (`tabs.openPage`), answering the client of the page's tab's session or why it couldn't.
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
