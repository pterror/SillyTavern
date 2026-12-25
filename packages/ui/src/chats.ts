import { iconClass, viewOf } from '@st/kit/host';
import { Brought } from '@st/activations/page';
import { CHAT_ACTIONS, appliesHere, runByKey, runHere } from '@st/chats/page';
import type { Attached, ChatAction, ChatPage, ChatPorts, Place, PromptShown, Where } from '@st/chats/page';
import type { ChatOf, Held } from '@st/chats/protocol';
import type { Client } from '@st/page/client';
import type { Command } from '@st/page/commands';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { RUNNING_VIEW } from '@st/replies/protocol';
import type { RunningView } from '@st/replies/protocol';
import { Swipes } from '@st/swipes/page';
import type { OldPage as SwipesOldPage, SeenLists } from '@st/swipes/page';
import type { TabsCompat } from '@st/tabs/page';
import type { OpenedHow } from './character-actions.ts';

// What the chat page gets from the other features and from old code, and its actions as the window's commands.

export type OldChats = {
    /** A query (`Queries` of a feature's protocol). */
    query(type: string, payload: unknown): Promise<{ ok: true; value: unknown } | { ok: false; error: string }>;
    /** A route old code asks, as the active tab. */
    post(path: string, body: unknown): Promise<{ ok: true; value: unknown } | { ok: false; error: string }>;
    /** Stores a file to be attached. Rejects with an Error for the user. */
    attach(file: File): Promise<Attached>;
    /** The text a generation that isn't stored gives, as the active tab. Rejects with an Error for the user. */
    generated(body: unknown): Promise<string>;
    copy(text: string): Promise<void>;
    /** Whether Enter in the text box sends, by the user's setting for this device. */
    sendsOnEnter(): boolean;
    /** Whether the editor in focus shows suggestions, which take Enter, Escape and the arrow keys. */
    suggesting(): boolean;
};

const said = (error: string): Text => text`${error as Data}`;

const orSaid = <T>(run: Promise<T>): Promise<T> =>
    run.catch((error: unknown) => {
        throw said(error instanceof Error ? error.message : String(error));
    });

// As `PromptItemization` in src/prompt-itemization.js.
type Itemization = {
    preset: string | null;
    total: number;
    max_context: number;
    parts: { part: string; tokens: number }[];
    rawPrompt: unknown;
};

const contentOf = (content: unknown): string => {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return content == null ? '' : JSON.stringify(content, null, 2);
    return content.map((part) => (typeof part?.text === 'string' ? part.text : `[${String(part?.type)}]`)).join('\n');
};

const promptText = (prompt: unknown): string =>
    Array.isArray(prompt)
        ? prompt
              .map(({ role, content, tool_calls: calls }: Record<string, unknown>) => {
                  const called = calls === undefined ? '' : JSON.stringify(calls, null, 2);
                  return [`[${String(role)}]`, contentOf(content), called].filter((part) => part !== '').join('\n');
              })
              .join('\n\n')
        : contentOf(prompt);

const promptShown = ({ preset, total, max_context: most, parts, rawPrompt }: Itemization): PromptShown => ({
    text: promptText(rawPrompt),
    preset: preset as Data | null,
    total,
    most,
    parts,
});

const asked = ({ history, at, greeting }: Where) => ({
    history,
    node_id: at,
    ...(greeting === undefined ? {} : { greeting }),
});

/**
 * Opening a chat; each resolves to the failure, or null. `how`: as for `tabs.open`, `from` null or left out for the
 * active tab.
 */
export function chatOpening(options: { home: Client; old: OldChats; open: TabsCompat['open']; shown: () => void }) {
    const { home, old, open, shown } = options;
    const start = async (
        people: readonly { character: string; muted?: boolean }[],
        { from, ...how }: OpenedHow = {},
    ): Promise<string | null> => {
        const started = await home.send('tabs.startChat', { people, ...how, ...(from == null ? {} : { from }) });
        if (!started.ok) return started.error;
        shown();
        return null;
    };
    /** Goes to the last point with a character; without one, starts a chat. */
    const lastPoint = async (character: string, how: OpenedHow = {}): Promise<string | null> => {
        const found = await old.query('chats.of', { character, limit: 1 });
        if (!found.ok) return found.error;
        const [last] = (found.value as { chats: ChatOf[] }).chats;
        if (last === undefined) return start([{ character }], how);
        return open(last.history, { ...how, at: last.at });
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
    swipes: { old: SwipesOldPage; seen: SeenLists };
}): ChatPorts {
    const { old } = options;
    const answered = async <T>(answer: ReturnType<OldChats['post']>): Promise<T> => {
        const result = await answer;
        if (!result.ok) throw said(result.error);
        return result.value as T;
    };
    return {
        notes: {
            read: (history, at, prefix) => answered<Held[]>(old.query('chats.held', { history, at, prefix })),
            // `chats.hold` changes the state in place, and nothing says yet how many lines go through one.
            others: async () => null,
            reaches: ['following'],
            change: (client, { reach: _inPlace, ...change }) => client.send('chats.hold', change),
        },
        versions: (client, { message, by, cannotShow, show, remove, onClose }) =>
            viewOf(Swipes, {
                client,
                openedList: {
                    target: message === null ? { firstMessage: true } : { message },
                    // Only old code finds the message by its place.
                    mesId: 0,
                    title: by,
                },
                old: {
                    ...options.swipes.old,
                    cantGo: cannotShow,
                    go: (_place, { nodeId, card }) =>
                        nodeId !== null
                            ? show({ message: nodeId })
                            : card === null
                              ? Promise.resolve()
                              : show({ greeting: { speaker: card.character, id: card.id } }),
                    remove: (_place, _index, nodeId) => remove(nodeId),
                    greetingsChanged: () => {},
                    reordered: () => {},
                },
                seen: options.swipes.seen,
                onClose,
            }),
        // A ChosenFile is the File the kit's chooser gave.
        attach: (file) => orSaid(old.attach(file as unknown as File)),
        writeForUser: (where) => orSaid(old.generated({ type: 'impersonate', ...asked(where) })),
        prompt: {
            async next(where, typed) {
                const body = { type: 'normal', ...asked(where), ...(typed === '' ? {} : { message: { text: typed } }) };
                const { itemization } = await answered<{ itemization: Itemization }>(
                    old.post('/api/generation/prompt', body),
                );
                return promptShown(itemization);
            },
            async of(message) {
                const { entry } = await answered<{ entry: Itemization }>(
                    old.post('/api/itemized-prompts/message', { node_id: message }),
                );
                return promptShown(entry);
            },
        },
        replies(client) {
            const view = client.view<RunningView>(RUNNING_VIEW);
            return {
                running: () => view()?.rounds ?? [],
                start: (asked) => client.send('replies.start', asked),
                stop: (round) => client.send('replies.stop', { round }),
                dismiss: (round) => client.send('replies.dismiss', { round }),
            };
        },
        undoDelete: (client, history, { binned, cut }) => client.send('bin.undoMessages', { history, binned, cut }),
        brought: (client, of) =>
            viewOf(Brought, {
                client,
                get selected() {
                    return of();
                },
                openEntryAt: options.openEntryAt,
            }),
        async startChat(people) {
            const failure = await options.start(people, { from: options.tab });
            if (failure !== null) throw said(failure);
        },
        copy: (copied) => old.copy(copied),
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
        label: t(action.name ?? action.label),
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
