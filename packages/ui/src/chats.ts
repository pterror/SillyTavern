import { chooseFiles } from '@st/kit';
import { iconClass, viewOf } from '@st/kit/host';
import { untrack } from 'solid-js';
import { Activations, Brought } from '@st/activations/page';
import { CHAT_ACTIONS, appliesHere, runByKey, runHere } from '@st/chats/page';
import type { ChatAction, ChatPage, ChatPorts, Place, PromptShown, Where } from '@st/chats/page';
import { BOX_VIEW } from '@st/chats/protocol';
import type { BoxView, Imported, Listed } from '@st/chats/protocol';
import type { AppClient } from '@st/page/app';
import type { Client } from '@st/page/client';
import type { Command } from '@st/page/commands';
import { isText, text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import type { Upload } from '@st/protocol/upload';
import { FAILED_VIEW, RUNNING_VIEW } from '@st/replies/protocol';
import type { Failed, Itemization, RunningView } from '@st/replies/protocol';
import { LAYOUT_PLACES, isPlace } from '@st/settings/prompt-layout';
import { labelOfSetting } from '@st/settings/protocol';
import { Swipes } from '@st/swipes/page';
import type { OldPage as SwipesOldPage, SeenLists } from '@st/swipes/page';
import { characterFinder } from '@st/recent-history/page';
import type { TabsCompat } from '@st/tabs/page';
import type { OpenedHow } from './character-actions.ts';
import { copyText } from './copy.ts';
import { failedShown } from './failed-replies.ts';
import { attachable } from './file-text.ts';

// What the chat page gets from the other features, and its actions as the window's commands.

const said = (error: string): Text => text`${error as Data}`;

const orSaid = <T>(run: Promise<T>): Promise<T> =>
    run.catch((error: unknown) => {
        throw isText(error) ? error : said(error instanceof Error ? error.message : String(error));
    });

/** What a query answers; rejects with its refusal as a Text. */
async function answered<T>(answer: ReturnType<AppClient['send']>): Promise<T> {
    const result = await answer;
    if (!result.ok) throw said(result.error);
    return result.outcome as T;
}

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

/**
 * Opening a chat; each resolves to the failure, or null. `how`: as for `tabs.open`, `from` null or left out for the
 * active tab.
 */
export function chatOpening(options: {
    home: Client;
    client: Client;
    open: TabsCompat['open'];
    shown: () => void;
    failed: (why: string) => void;
}) {
    const { home, client, open, shown, failed: told } = options;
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
        const found = await client.send('states.last', { character });
        if (!found.ok) return found.error;
        const last = found.outcome as Listed | null;
        if (last === null) return start([{ character }], how);
        return open(last.history, { ...how, at: last.at });
    };
    /** Imports the messages of files the user chooses, and goes to the end of the last. */
    const importMessages = async (character: string, how: OpenedHow = {}): Promise<string | null> => {
        const failures: string[] = [];
        let last: Imported['ends'][number] | undefined;
        for (const file of await chooseFiles({ accept: '.jsonl,.json', multiple: true })) {
            const answer = await client.send('chats.import', { character }, file);
            const { ends, failed }: Imported = answer.ok
                ? (answer.outcome as Imported)
                : { ends: [], failed: [answer.error] };
            failures.push(...failed.map((why) => `${file.name}: ${why}`));
            last = ends.at(-1) ?? last;
        }
        const notOpened = last === undefined ? null : await open(last.history, { ...how, at: last.message });
        if (notOpened !== null) failures.push(notOpened);
        if (failures.length === 0) return null;
        const why = failures.join('\n');
        if (last === undefined || notOpened !== null) return why;
        // What asked for this is gone from the tab that went to the messages.
        told(why);
        return null;
    };
    return { start, lastPoint, importMessages };
}

export function chatPorts(options: {
    animated: () => boolean;
    openEntryAt: (book: string, entry: string) => void;
    lorebooks: ChatPorts['lorebooks'];
    /** Resolves to the failure, or null. */
    editCharacter: (character: string, played?: boolean) => Promise<string | null>;
    showPicture: ChatPorts['showPicture'];
    mediaAllowed: ChatPorts['mediaAllowed'];
    swipes: { old: Pick<SwipesOldPage, 'confirmRemove' | 'copy'>; seen: SeenLists };
    unconfirmed: ChatPorts['unconfirmed'];
    isTabOpen: ChatPorts['isTabOpen'];
    openSetting: ChatPorts['openSetting'];
}): ChatPorts {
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
                    reordered: () => {},
                },
                seen: options.swipes.seen,
                onClose,
            }),
        entriesUsed: (client, { message, anchor, numberOf, onClose }) =>
            viewOf(Activations, {
                client,
                openedPanel: { message, anchor },
                messageNumber: numberOf,
                openEntryAt: options.openEntryAt,
                onClose,
            }),
        // A ChosenFile is the File the kit's chooser gave.
        attachable: async (file) => (await orSaid(attachable(file as unknown as File))) as unknown as Upload,
        prompt: (client) => ({
            async next(where, typed) {
                const asked = { ...where, ...(typed === '' ? {} : { text: typed }) };
                return promptShown(await answered<Itemization>(client.send('replies.prompt', asked)));
            },
            of: async (message) =>
                promptShown(await answered<Itemization>(client.send('replies.promptOf', { message }))),
        }),
        replies(client) {
            const view = client.view<RunningView>(RUNNING_VIEW);
            const failed = client.view<Failed[]>(FAILED_VIEW);
            return {
                running: () => view()?.rounds ?? [],
                async start(asked, again = false) {
                    // Of the message, so a page that has only that knows it.
                    const id = asked.message?.sendKey;
                    return client.send('replies.start', asked, undefined, id === undefined ? id : { id, again });
                },
                stop: (round) => client.send('replies.stop', { round }),
                dismiss: (round) => client.send('replies.dismiss', { round }),
                save: (round) => client.send('replies.save', { round }),
                failed: () => (failed() ?? []).map(failedShown),
                deleteFailed: (history, ids) => client.send('replies.deleteFailed', { history, ids }),
                failedAnswer: async (history, id) =>
                    answered<string>(client.send('replies.failedAnswer', { history, id })),
                automatic: () => view()?.automatic ?? false,
                setAutomatic: (on) => client.send('replies.automatic', { on }),
            };
        },
        characters: characterFinder,
        lorebooks: options.lorebooks,
        mediaAllowed: options.mediaAllowed,
        showPicture: options.showPicture,
        async editCharacter(character, played) {
            const failure = await options.editCharacter(character, played);
            if (failure !== null) throw said(failure);
        },
        settingLabel: labelOfSetting,
        promptPart(id) {
            const place = id.replace(/^place:/, '');
            return isPlace(place) ? LAYOUT_PLACES[place] : null;
        },
        openSetting: options.openSetting,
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
        copy: copyText,
        animated: options.animated,
        newId: () => crypto.randomUUID(),
    };
}

/**
 * Asks the model for a reply that isn't stored, where the messages end that the tab of `client` acts on. Call it while
 * the tab is drawn. What it gives rejects with a Text.
 */
export function quietReply(client: AppClient): (prompt: string) => Promise<string> {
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
        return answered<string>(client.send('replies.quiet', { ...where, prompt }));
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
        /** The one that `element` is in. */
        around(element: Element): ChatPage | null {
            const tab = element.closest<HTMLElement>('.page-tab')?.dataset['tab'];
            return tab === undefined ? null : (pages.get(tab) ?? null);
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

/** Whether the editor in focus shows suggestions, which take Enter, Escape and the arrow keys. */
const isSuggesting = () => document.activeElement?.matches('[aria-autocomplete="list"][aria-controls]') ?? false;

/** The chat's actions as commands, acting on the chat of the active tab. Register them captured (`Placement`). */
export function chatCommands(options: {
    active: () => ChatPage | null;
    activeTab: () => string | null;
    /** Whether Enter in the text box sends. */
    sendsOnEnter: () => boolean;
    t: (text: Text | string) => string;
}): Command[] {
    const { active, activeTab, sendsOnEnter, t } = options;
    const byKey = (action: ChatAction, page: ChatPage, event: KeyboardEvent) => {
        const tab = activeTab();
        const place = tab === null ? null : placeIn(tab);
        if (place === null || isSuggesting()) return false;
        const isPlainEnter = event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey;
        if (isPlainEnter && place === 'box' && !sendsOnEnter()) return false;
        return runByKey(page, action, place, event.repeat);
    };
    const nameOf = ({ name, label }: ChatAction, message: Text) =>
        t(typeof name === 'function' ? name(message) : (name ?? label));
    const ids = new Set(CHAT_ACTIONS.map(({ id }) => id));
    // At the line's last message these do what the ones for its end do.
    const isTwin = (id: string) =>
        id === 'message.edit' || (id.startsWith('message.') && ids.has(id.replace('message.', 'chat.')));
    const isLast = (page: ChatPage, row: ReturnType<ChatPage['inUse']>) =>
        row !== null && row.key === page.rows().at(-1)?.key;
    return CHAT_ACTIONS.map((action) => ({
        id: action.id,
        label: nameOf(action, text`Message`),
        labelNow: () => {
            const page = active();
            const row = page?.inUse() ?? null;
            if (page === null || row === null) return nameOf(action, text`Message`);
            return nameOf(
                action,
                isLast(page, row) ? text`Last Message` : text`Message #${page.numberOf(row.key) ?? 0}`,
            );
        },
        category: t(action.about === 'chat' ? text`Messages` : text`Message`),
        icon: iconClass(action.icon),
        ...(action.commands === undefined ? {} : { aliases: action.commands.map((name) => `/${name}`) }),
        ...(action.keys === undefined ? {} : { keys: action.keys, typing: true }),
        when: () => {
            const page = active();
            if (page === null || (isTwin(action.id) && isLast(page, page.inUse()))) return false;
            return appliesHere(page, action);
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
