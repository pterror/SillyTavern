import { chooseFiles } from '@st/kit';
import { iconClass, viewOf } from '@st/kit/host';
import { untrack } from 'solid-js';
import { Brought } from '@st/activations/page';
import { CHAT_ACTIONS, appliesHere, runByKey, runHere } from '@st/chats/page';
import type { Attached, ChatAction, ChatPage, ChatPorts, Place, PromptShown, Where } from '@st/chats/page';
import { BOX_VIEW } from '@st/chats/protocol';
import type { BoxView, Listed } from '@st/chats/protocol';
import type { AppClient } from '@st/page/app';
import type { Client } from '@st/page/client';
import type { Command } from '@st/page/commands';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { RUNNING_VIEW } from '@st/replies/protocol';
import type { RunningView } from '@st/replies/protocol';
import { Swipes } from '@st/swipes/page';
import type { OldPage as SwipesOldPage, SeenLists } from '@st/swipes/page';
import { characterFinder } from '@st/recent-history/page';
import type { TabsCompat } from '@st/tabs/page';
import type { OpenedHow } from './character-actions.ts';

// What the chat page gets from the other features and from old code, and its actions as the window's commands.

/** Whose start imported lines follow from: a history's, or the one with only a character. */
export type ImportInto = { history: string } | { character: string };

type Imported = { ends: { history: string; message: string }[]; failed: string[] };

export type OldChats = {
    /** A query (`Queries` of a feature's protocol). */
    query(type: string, payload: unknown): Promise<{ ok: true; value: unknown } | { ok: false; error: string }>;
    /** A route old code asks, as the active tab. */
    post(path: string, body: unknown): Promise<{ ok: true; value: unknown } | { ok: false; error: string }>;
    /** Stores the messages of a file: `ends` are the last of each line in it, `failed` why others weren't stored. */
    importFile(file: File, into: ImportInto): Promise<{ ok: true; value: Imported } | { ok: false; error: string }>;
    /** Stores a file to be attached. Rejects with an Error for the user. */
    attach(file: File): Promise<Attached>;
    /** The text a generation that isn't stored gives, as the active tab. Rejects with an Error for the user. */
    generated(body: unknown): Promise<string>;
    /**
     * Resolves once the server has the settings changed so far, which old code sends after a delay. `generated` waits
     * for it itself.
     */
    settingsStored(): Promise<void>;
    /** The CSS of the `<style>` in a card's creator's notes, for the whole app. `mediaAllowed`: from other sites. */
    cardStyles(notes: string, mediaAllowed: boolean): string;
    copy(text: string): Promise<void>;
    /** Whether Enter in the text box sends, by the user's setting for this device. */
    sendsOnEnter(): boolean;
    /** Whether the editor in focus shows suggestions, which take Enter, Escape and the arrow keys. */
    suggesting(): boolean;
    /** What a setting is called; null for one that isn't known. */
    settingLabel(setting: string): Text | null;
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
    left_out?: { part: string; count: number }[];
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

const promptShown = ({
    preset,
    total,
    max_context: most,
    parts,
    left_out: leftOut = [],
    rawPrompt,
}: Itemization): PromptShown => ({
    text: promptText(rawPrompt),
    preset: preset as Data | null,
    total,
    most,
    parts,
    leftOut,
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
    /** Goes to the last point with a character, with only them if there is one; without any, to their start. */
    const lastPoint = async (character: string, how: OpenedHow = {}): Promise<string | null> => {
        const found = await old.query('states.last', { character });
        if (!found.ok) return found.error;
        const last = found.value as Listed | null;
        if (last === null) return start([{ character }], how);
        return open(last.history, { ...how, at: last.at });
    };
    /** Imports the messages of files the user chooses, and goes to the end of the last. */
    const importMessages = async (into: ImportInto, how: OpenedHow = {}): Promise<string | null> => {
        const failures: string[] = [];
        let last: Imported['ends'][number] | undefined;
        for (const file of await chooseFiles({ accept: '.jsonl,.json', multiple: true })) {
            // A ChosenFile is the File the kit's chooser gave.
            const imported = await old.importFile(file as unknown as File, into);
            const failed = imported.ok ? imported.value.failed : [imported.error];
            failures.push(...failed.map((why) => `${file.name}: ${why}`));
            if (imported.ok) last = imported.value.ends.at(-1) ?? last;
        }
        const opened = last === undefined ? null : await open(last.history, { ...how, at: last.message });
        if (opened !== null) failures.push(opened);
        return failures.length === 0 ? null : failures.join('\n');
    };
    return { start, lastPoint, importMessages };
}

export function chatPorts(options: {
    old: OldChats;
    animated: () => boolean;
    openEntryAt: (book: string, entry: string) => void;
    lorebooks: ChatPorts['lorebooks'];
    /** Resolves to the failure, or null. */
    editCharacter: (character: string) => Promise<string | null>;
    swipes: { old: Pick<SwipesOldPage, 'tokenizer' | 'confirmRemove' | 'copy'>; seen: SeenLists };
    unconfirmed: ChatPorts['unconfirmed'];
    isTabOpen: ChatPorts['isTabOpen'];
}): ChatPorts {
    const { old } = options;
    const answered = async <T>(answer: ReturnType<OldChats['post']>): Promise<T> => {
        const result = await answer;
        if (!result.ok) throw said(result.error);
        return result.value as T;
    };
    return {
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
                await old.settingsStored();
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
                async start(asked, again = false) {
                    await old.settingsStored();
                    // Of the message, so a page that has only that knows it.
                    const id = asked.message?.sendKey;
                    return client.send('replies.start', asked, undefined, id === undefined ? id : { id, again });
                },
                stop: (round) => client.send('replies.stop', { round }),
                dismiss: (round) => client.send('replies.dismiss', { round }),
                save: (round) => client.send('replies.save', { round }),
                automatic: () => view()?.automatic ?? false,
                setAutomatic: (on) => client.send('replies.automatic', { on }),
            };
        },
        characters: characterFinder,
        lorebooks: options.lorebooks,
        async editCharacter(character) {
            const failure = await options.editCharacter(character);
            if (failure !== null) throw said(failure);
        },
        settingLabel: old.settingLabel,
        undoDelete: (client, history, { binned, cut }) => client.send('bin.undoMessages', { history, binned, cut }),
        brought: (client, of) =>
            viewOf(Brought, {
                client,
                get selected() {
                    return of();
                },
                openEntryAt: options.openEntryAt,
            }),
        unconfirmed: options.unconfirmed,
        isTabOpen: options.isTabOpen,
        copy: (copied) => old.copy(copied),
        animated: options.animated,
        newId: () => crypto.randomUUID(),
    };
}

/**
 * Asks the model for a reply that isn't stored, where the messages end that the tab of `client` acts on. Call it while
 * the tab is drawn. What it gives rejects with a Text.
 */
export function quietReply(client: AppClient, old: OldChats): (prompt: string) => Promise<string> {
    const box = client.view<BoxView>(BOX_VIEW);
    return async (prompt) => {
        const end = untrack(box);
        if (end == null) throw text`Open messages in a tab first.`;
        const { history, owner } = end;
        const where: Where = {
            history,
            at: 'message' in owner ? owner.message : null,
            ...('greeting' in owner ? { greeting: owner.greeting } : {}),
        };
        return orSaid(old.generated({ type: 'quiet', quiet_prompt: prompt, ...asked(where) }));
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
        category: t(action.about === 'chat' ? text`Messages` : text`Message`),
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
