import { iconClass, viewOf } from '@st/kit/host';
import { Brought } from '@st/activations/page';
import { CHAT_ACTIONS, appliesHere, runByKey, runHere } from '@st/chats/page';
import type { ChatAction, ChatPage, ChatPorts, Place } from '@st/chats/page';
import type { ChatOf } from '@st/chats/protocol';
import type { Client } from '@st/page/client';
import type { Command } from '@st/page/commands';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { RUNNING_VIEW } from '@st/replies/protocol';
import type { RunningView } from '@st/replies/protocol';

// What the chat page gets from the other features and from old code, and its actions as the window's commands.

export type OldChats = {
    /** A query (`Queries` of a feature's protocol). */
    query(type: string, payload: unknown): Promise<{ ok: true; value: unknown } | { ok: false; error: string }>;
    copy(text: string): Promise<void>;
    /** Whether Enter in the text box sends, by the user's setting for this device. */
    sendsOnEnter(): boolean;
    /** Whether the editor in focus shows suggestions, which take Enter, Escape and the arrow keys. */
    suggesting(): boolean;
};

const said = (error: string): Text => text`${error as Data}`;

/** Opening a chat; each resolves to the failure, or null. `from`: the tab opened from, null for the active one. */
export function chatOpening(options: { home: Client; old: OldChats; shown: () => void }) {
    const { home, old, shown } = options;
    const start = async (
        people: readonly { character: string; muted?: boolean }[],
        from: string | null,
    ): Promise<string | null> => {
        const started = await home.send('tabs.startChat', { people, ...(from === null ? {} : { from }) });
        if (!started.ok) return started.error;
        shown();
        return null;
    };
    /** Goes to the last point with a character; without one, starts a chat. */
    const lastPoint = async (character: string, from: string | null): Promise<string | null> => {
        const found = await old.query('chats.of', { character, limit: 1 });
        if (!found.ok) return found.error;
        const [last] = (found.value as { chats: ChatOf[] }).chats;
        if (last === undefined) return start([{ character }], from);
        const opened = await home.send('tabs.open', {
            history: last.history,
            at: last.at,
            ...(from === null ? {} : { from }),
        });
        if (!opened.ok) return opened.error;
        shown();
        return null;
    };
    return { start, lastPoint };
}

/** `tab`: the tab a page is in, which a chat started there opens from. */
export function chatPorts(options: {
    old: OldChats;
    tab: string;
    start: ReturnType<typeof chatOpening>['start'];
    animated: () => boolean;
    openEntryAt: (book: string, entry: string) => void;
}): ChatPorts {
    const { old } = options;
    return {
        replies(client) {
            const view = client.view<RunningView>(RUNNING_VIEW);
            return {
                running: () => view()?.rounds ?? [],
                start: (asked) => client.send('replies.start', asked),
                stop: (round) => client.send('replies.stop', { round }),
                dismiss: (round) => client.send('replies.dismiss', { round }),
            };
        },
        undoDelete: (client, history, { binned, moved }) => client.send('bin.undoMessages', { history, binned, moved }),
        brought: (client, of) =>
            viewOf(Brought, {
                client,
                get selected() {
                    return of();
                },
                openEntryAt: options.openEntryAt,
            }),
        async startChat(people) {
            const failure = await options.start(people, options.tab);
            if (failure !== null) throw said(failure);
        },
        copy: (copied) => old.copy(copied),
        // TODO: thumbnails, once `chats.line` sends its speakers' (it has only the picture's file).
        picture: (avatar) => ({
            images: avatar === '' ? [] : [{ url: `/characters/${encodeURIComponent(avatar)}`, still: null }],
            collage: false,
        }),
        animated: options.animated,
        newId: () => crypto.randomUUID(),
    };
}

/** The pages of the chats drawn, by tab. */
export function chatPages(activeTab: () => string | null) {
    const pages = new Map<string, ChatPage>();
    return {
        attach: (tab: string) => (page: ChatPage) => {
            pages.set(tab, page);
            return () => {
                if (pages.get(tab) === page) pages.delete(tab);
            };
        },
        active(): ChatPage | null {
            const tab = activeTab();
            return tab === null ? null : (pages.get(tab) ?? null);
        },
    };
}

const FIELD = 'input, textarea, select, [contenteditable="true"]';
// Widgets that use the same keys.
const WIDGET = '[role=menu], [role=listbox], [role=dialog], dialog, [popover]';

// Where the keyboard is in the chat of `tab`, or null where its keys aren't the chat's.
function placeIn(tab: string): Place | null {
    const focused = document.activeElement;
    if (focused === null || focused === document.body) return 'page';
    if (focused.closest(`.page-tab[data-tab="${CSS.escape(tab)}"]`) === null || focused.closest(WIDGET)) return null;
    if (focused.matches(FIELD)) {
        if (focused.closest('[data-kit="user-text-editor"]') === null) return null;
        return focused.closest('[role=feed]') === null ? 'box' : 'edit';
    }
    return 'page';
}

/** The chat's actions as commands, acting on the chat of the active tab. Register them captured (`Placement`). */
export function chatCommands(options: {
    active: () => ChatPage | null;
    activeTab: () => string | null;
    old: OldChats;
    t: (text: Text | string) => string;
}): Command[] {
    const { active, activeTab, old, t } = options;
    const byKey = (action: ChatAction, page: ChatPage, event: KeyboardEvent) => {
        const tab = activeTab();
        const place = tab === null ? null : placeIn(tab);
        if (place === null || old.suggesting()) return false;
        const isPlainEnter = event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey;
        if (isPlainEnter && place === 'box' && !old.sendsOnEnter()) return false;
        return runByKey(page, action, place);
    };
    return CHAT_ACTIONS.map((action) => ({
        id: action.id,
        label: t(action.label),
        category: t(action.about === 'chat' ? text`Chat` : text`Message`),
        icon: iconClass(action.icon),
        ...(action.keys === undefined ? {} : { keys: action.keys, typing: true }),
        when: () => {
            const page = active();
            return page !== null && appliesHere(page, action);
        },
        run: (event) => {
            const page = active();
            if (page === null) return false;
            if (event instanceof KeyboardEvent) return byKey(action, page, event);
            runHere(page, action);
            return true;
        },
    }));
}
