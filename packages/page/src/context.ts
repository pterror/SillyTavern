import { createContext, useContext } from 'solid-js';
import type { Accessor } from 'solid-js';
import { isText, textString } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import type { AppNotices } from './app-api.ts';
import type { Client } from './client.ts';
import type { Commands } from './commands.ts';
import type { FocusActions } from './focus-actions.ts';

export type Ui = {
    // Client of the old page's session. Surfaces inside a tab use `useTab().client`.
    client: Client;
    commands: Commands;
    focusActions: FocusActions;
    notices: AppNotices;
    // Takes a Text until old code is off it: a Text is translated by its key.
    t: (text: string | Text, key?: string) => string;
};

// A `t` for tests: every text in English.
export const untranslated = (text: string | Text): string => (isText(text) ? textString(text) : text);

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
