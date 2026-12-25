import { chooseFiles } from '@st/kit';
import type { IconName, Tone } from '@st/kit';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import { OUTSIDE_MEDIA } from '../protocol.ts';
import type { Actions, Message, Reached } from '../protocol.ts';
import { hasOutside } from './attachments.ts';
import { NEW_NOTE } from './Changes.tsx';
import { done } from './model.ts';
import type { ChatPage } from './model.ts';
import type { Deleted } from './ports.ts';
import type { Row } from './rows.ts';

/** Where in the chat's tab the keyboard is: the text box, a message's editor, or neither. */
export type Place = 'box' | 'edit' | 'page';

/**
 * Something one can do in a chat. Buttons, menus, keys and the palette name it by its id and get everything else from
 * here. `row` is the message it is about, which an action on the whole chat doesn't look at.
 */
export type ChatAction = {
    readonly id: string;
    readonly about: 'chat' | 'message';
    /** On its control, beside what it is about. */
    readonly label: Text;
    /** In lists away from there, if `label` says too little. */
    readonly name?: Text;
    readonly icon: IconName;
    readonly tone?: Tone;
    readonly keys?: readonly string[];
    /** Whether its keys apply with the keyboard there; by default where nothing is being typed. */
    readonly keysIn?: (page: ChatPage, place: Place) => boolean;
    readonly applies: (page: ChatPage, row: Row | null) => boolean;
    /** Rejects with a Text saying why it wasn't done. */
    readonly run: (page: ChatPage, row: Row | null) => PromiseLike<unknown> | void;
};

const isInEmptyBox = (page: ChatPage, place: Place) => place === 'page' || (place === 'box' && page.box.text() === '');

const reached = (message: Message): Reached | null =>
    message.message !== null
        ? { message: message.message }
        : message.greeting === undefined
          ? null
          : { greeting: message.greeting };

const show = (page: ChatPage, message: Message, side: 'before' | 'after') =>
    done(page.client.send('messages.show', { history: page.line.history, to: reached(message), side }));

const isBeingWritten = (row: Row) => row.reply !== null && row.reply.error === null;
const isLastReply = (row: Row | null) =>
    row !== null && row.isNewest && row.message !== null && row.message.role === 'assistant';
const isIdleReply = (row: Row | null) => isLastReply(row) && (row!.reply === null || row!.reply.error !== null);

/**
 * If other lines go through it, the user is asked, and false comes back. `elsewhere`: for a message that isn't on the
 * line shown, the one of that line to ask at.
 */
export function remove(
    page: ChatPage,
    message: string,
    what: Actions['messages.delete']['what'],
    about: Text,
    elsewhere: { askAt: string | null } | null = null,
) {
    const { client, ports, line } = page;
    const { history } = line;
    const at = line.at();
    return page.questions.change<Deleted>({
        at: elsewhere === null ? message : elsewhere.askAt,
        removes: true,
        isElsewhere: elsewhere !== null,
        send: (chosen) => client.send('messages.delete', { history, message, what, ...chosen }),
        made(outcome) {
            page.select(message, false);
            page.offerUndo(about, async () => {
                await done(ports.undoDelete(client, history, outcome));
                await done(client.send('chats.open', { history, at }));
            });
        },
    });
}

type Stored = Message & { message: string };
type On<M> = Omit<ChatAction, 'about' | 'applies' | 'run'> & {
    applies?: (page: ChatPage, message: M) => boolean;
    run: (page: ChatPage, message: M) => PromiseLike<unknown> | void;
};

const actionOn = <M extends Message>(action: On<M>, of: (row: Row | null) => M | null): ChatAction => ({
    ...action,
    about: 'message',
    applies: (page, row) => {
        const message = of(row);
        return message !== null && (action.applies?.(page, message) ?? true);
    },
    run: (page, row) => {
        const message = of(row);
        return message === null ? undefined : action.run(page, message);
    },
});
/** An action on a message, a card's greeting that isn't stored too. */
const onMessage = (action: On<Message>) => actionOn(action, (row) => row?.message ?? null);
/** An action on a stored message. */
const onStored = (action: On<Stored>) =>
    actionOn(action, (row) => (row?.message?.message == null ? null : (row.message as Stored)));

const isOwn = (message: Message) => message.role === 'user';

const lastRow = (page: ChatPage, isIt: (message: Message) => boolean) =>
    page.rows().findLast(({ message }) => message !== null && isIt(message));

const editRow = (page: ChatPage, row: Row | null | undefined) => {
    if (row?.message == null) return;
    page.edits.open(row.message);
    page.reveal(row.key);
};

export const CHAT_ACTIONS: readonly ChatAction[] = [
    // The order is that of the actions a key shared by several is offered to.
    onMessage({
        id: 'message.acceptEdit',
        label: text`Save`,
        name: text`Save the message edit`,
        icon: 'check',
        keys: ['$mod+Enter'],
        keysIn: (_page, place) => place === 'edit',
        applies: (page, message) => page.edits.isOpen(message),
        run: (page, message) =>
            page.questions.change({ at: message.message, send: (way) => page.edits.finish(message, way) }),
    }),
    onMessage({
        id: 'message.leaveEdit',
        label: text`Close`,
        name: text`Close the message edit`,
        icon: 'close',
        keys: ['Escape'],
        keysIn: (_page, place) => place === 'edit',
        applies: (page, message) => page.edits.isOpen(message),
        run: (page, message) => page.edits.close(message),
    }),
    onMessage({
        id: 'message.dropEdit',
        label: text`Discard`,
        name: text`Discard the message edit`,
        icon: 'undo',
        tone: 'danger',
        applies: (page, message) => page.edits.isOpen(message) || page.edits.unfinished(message) !== undefined,
        run: (page, message) => done(page.edits.drop(message)),
    }),
    {
        id: 'chat.send',
        about: 'chat',
        label: text`Send`,
        icon: 'send',
        tone: 'primary',
        keys: ['Enter', '$mod+Enter'],
        keysIn: (page, place) => place === 'box' && (page.box.text() !== '' || page.attached().length > 0),
        applies: (page) => page.line.isCurrent(),
        run: (page) => page.send(),
    },
    {
        id: 'chat.regenerate',
        about: 'message',
        label: text`Regenerate`,
        name: text`Regenerate the last reply`,
        icon: 'refresh',
        keys: ['$mod+Enter'],
        keysIn: isInEmptyBox,
        applies: (page, row) => isIdleReply(row) && page.canAskAgain(),
        run: (page) => done(page.ask({ type: 'regenerate' })),
    },
    {
        id: 'chat.continue',
        about: 'message',
        label: text`Continue`,
        name: text`Continue the last reply`,
        icon: 'later',
        keys: ['alt+Enter'],
        keysIn: (_page, place) => place !== 'edit',
        applies: (page, row) => isIdleReply(row) && page.canAskAgain(),
        run: (page) => done(page.ask({ type: 'continue' })),
    },
    {
        id: 'chat.stop',
        about: 'chat',
        label: text`Stop`,
        name: text`Stop the reply`,
        icon: 'stop',
        keys: ['Escape'],
        keysIn: () => true,
        applies: (page) => page.isWriting(),
        run: (page) => page.stop(),
    },
    {
        id: 'chat.swipeLeft',
        about: 'message',
        label: text`Previous version`,
        icon: 'previous',
        keys: ['ArrowLeft'],
        keysIn: isInEmptyBox,
        applies: (_page, row) => row?.message != null && row.reply?.error !== null && row.message.index > 0,
        run: (page, row) => show(page, row!.message!, 'before'),
    },
    {
        id: 'chat.swipeRight',
        about: 'message',
        label: text`Next version`,
        icon: 'next',
        keys: ['ArrowRight'],
        keysIn: isInEmptyBox,
        applies: (page, row) =>
            row?.message != null &&
            (row.message.index < row.message.count - 1 || (isIdleReply(row) && page.canAskAgain())),
        run: (page, row) => {
            const { index, count } = row!.message!;
            return index < count - 1 ? show(page, row!.message!, 'after') : done(page.ask({ type: 'swipe' }));
        },
    },
    {
        id: 'message.edit',
        about: 'message',
        label: text`Edit`,
        icon: 'edit',
        applies: (page, row) => row?.message != null && !page.edits.isOpen(row.message),
        run: editRow,
    },
    {
        id: 'chat.editLast',
        about: 'chat',
        label: text`Edit the last message`,
        icon: 'edit',
        keys: ['ArrowUp'],
        keysIn: (page, place) => place === 'box' && page.box.text() === '',
        applies: (page) => lastRow(page, () => true) !== undefined,
        run: (page) => {
            const last = lastRow(page, () => true);
            return editRow(page, last);
        },
    },
    {
        id: 'chat.editLastOwn',
        about: 'chat',
        label: text`Edit your last message`,
        icon: 'edit',
        keys: ['ctrl+ArrowUp'],
        keysIn: (page, place) => place === 'box' && page.box.text() === '',
        applies: (page) => lastRow(page, isOwn) !== undefined,
        run: (page) => editRow(page, lastRow(page, isOwn)),
    },
    {
        id: 'message.copy',
        about: 'message',
        label: text`Copy`,
        icon: 'copy',
        applies: (_page, row) => row?.message != null,
        run: (page, row) => page.ports.copy(row!.message!.text),
    },
    onStored({
        id: 'message.select',
        label: text`Select`,
        icon: 'check',
        applies: (page, { message }) => !page.isSelected(message),
        run: (page, { message }) => page.select(message, true),
    }),
    onStored({
        id: 'message.unselect',
        label: text`Unselect`,
        icon: 'clear',
        applies: (page, { message }) => page.isSelected(message),
        run: (page, { message }) => page.select(message, false),
    }),
    onStored({
        id: 'message.bookmark',
        label: text`Bookmark`,
        icon: 'pin',
        run: (page, { message }) => done(page.client.send('chats.bookmark', { history: page.line.history, message })),
    }),
    onStored({
        id: 'message.hide',
        label: text`Exclude from prompts`,
        icon: 'personal',
        applies: (_page, message) => !message.hidden,
        run: (page, { message }) => setHidden(page, message, true),
    }),
    onStored({
        id: 'message.unhide',
        label: text`Include in prompts`,
        icon: 'public',
        applies: (_page, message) => message.hidden,
        run: (page, { message }) => setHidden(page, message, false),
    }),
    onStored({
        id: 'message.delete',
        label: text`Delete`,
        icon: 'delete',
        tone: 'danger',
        run: (page, { message }) => remove(page, message, 'range', text`The message was deleted.`),
    }),
    onStored({
        id: 'message.deleteFrom',
        label: text`Delete with everything below`,
        icon: 'delete',
        tone: 'danger',
        applies: (page, { message }) => page.line.at() !== message,
        run: (page, { message }) =>
            remove(page, message, 'swipe', text`The message and everything below it were deleted.`),
    }),
    {
        id: 'message.versions',
        about: 'message',
        label: text`All versions`,
        icon: 'layout',
        applies: (page, row) => row?.message != null && row.message.count > 1 && !isBeingWritten(row),
        run: (page, row) =>
            page.open({ is: 'versions', message: row!.message!, isFirst: page.line.isWhole() && row!.number === 1 }),
    },
    onStored({
        id: 'message.attach',
        label: text`Attach files`,
        icon: 'image',
        run: async (page, message) => {
            const files = await chooseFiles({ accept: '', multiple: true });
            const added = await Promise.all(files.map(page.ports.attach));
            if (added.length > 0) await page.reattach(message, (now) => [...now, ...added]);
        },
    }),
    onMessage({
        id: 'message.notes',
        label: text`Add a note from here on`,
        icon: 'add',
        run: (page, { message }) => addNote(page, message),
    }),
    onMessage({
        id: 'message.showOutside',
        label: text`Show pictures from other sites from here on`,
        icon: 'image',
        applies: (page, message) => hasOutside(message) && !page.changes.loadsOutside(message),
        run: (page, { message }) =>
            page.changes.set(
                { at: message, key: OUTSIDE_MEDIA },
                true,
                text`Pictures from other sites show from there on.`,
            ),
    }),
    onStored({
        id: 'message.prompt',
        label: text`Prompt it was written with`,
        icon: 'info',
        // `ITEMIZED_PROMPT_FLAG` in src/prompt-itemization.js.
        applies: (_page, { extra }) => extra['has_itemized_prompt'] === true,
        run: (page, { message }) =>
            page.open({
                is: 'prompt',
                title: text`Prompt this was written with`,
                load: () => page.ports.prompt.of(message),
            }),
    }),
    {
        id: 'chat.attach',
        about: 'chat',
        label: text`Attach files`,
        name: text`Attach files to the next message`,
        icon: 'image',
        applies: (page) => page.line.isCurrent(),
        run: async (page) => page.attach(await chooseFiles({ accept: '', multiple: true })),
    },
    {
        id: 'chat.impersonate',
        about: 'chat',
        label: text`Write my message`,
        name: text`Have the model write your next message`,
        icon: 'personas',
        applies: (page) => page.canAskAgain(),
        run: (page) => page.writeForUser(),
    },
    {
        id: 'chat.notes',
        about: 'chat',
        label: text`Add a note`,
        name: text`Add a note at the end`,
        icon: 'add',
        applies: (page) => page.line.isLoaded(),
        run: (page) => addNote(page, page.where().at),
    },
    {
        id: 'chat.applying',
        about: 'chat',
        label: text`What applies here`,
        icon: 'info',
        applies: (page) => page.line.isLoaded(),
        run: (page) => page.open({ is: 'applying' }),
    },
    {
        id: 'chat.prompt',
        about: 'chat',
        label: text`Next prompt`,
        name: text`Show the prompt the next reply would get`,
        icon: 'info',
        applies: (page) => page.line.isCurrent(),
        run: (page) => {
            const [where, typed] = [page.where(), page.box.text()];
            page.open({ is: 'prompt', title: text`Next prompt`, load: () => page.ports.prompt.next(where, typed) });
        },
    },
    {
        id: 'chat.new',
        about: 'chat',
        label: text`Start over with the same people`,
        icon: 'add',
        applies: (page) => page.line.present().length > 0,
        run: (page) => done(page.client.send('chats.open', { history: page.line.history, at: null })),
    },
    {
        id: 'chat.toBottom',
        about: 'chat',
        label: text`Go to the newest message`,
        icon: 'down',
        keys: ['ctrl+shift+ArrowDown'],
        keysIn: () => true,
        applies: (page) => page.rows().length > 0,
        run: (page) => page.reveal(page.rows().at(-1)!.key),
    },
];

function addNote(page: ChatPage, at: string | null) {
    page.changes.begin({ at, key: `note:${page.ports.newId()}` }, NEW_NOTE);
    const row = page.rows().find(({ message }) => message !== null && message.message === at);
    if (row) page.reveal(row.key);
}

const setHidden = (page: ChatPage, message: string, hidden: boolean) => page.change(message, { hidden });

export const chatAction = (id: string): ChatAction => {
    const found = CHAT_ACTIONS.find((action) => action.id === id);
    if (found === undefined) throw new Error(`No chat action ${id}`);
    return found;
};

const rowFor = (page: ChatPage, { about }: ChatAction): Row | null => (about === 'chat' ? null : page.inUse());

/** Whether `action` can be done now by a key or the palette: on the message in use, or on the chat. */
export const appliesHere = (page: ChatPage, action: ChatAction): boolean => action.applies(page, rowFor(page, action));

/** Runs `action` where `appliesHere` says it can be; what goes wrong shows at the message, or for the chat. */
export function runHere(page: ChatPage, action: ChatAction, place: Place = 'page'): void {
    const row = rowFor(page, action);
    page.attempt(row?.key ?? null, async () => {
        await action.run(page, row);
        // The editor the keyboard was in has closed.
        if (place === 'edit') page.boxFocus.focus();
    });
}

/** Runs `action` for its key with the keyboard at `place`; false when the key isn't the action's there. */
export function runByKey(page: ChatPage, action: ChatAction, place: Place): boolean {
    const isKeyed = action.keysIn?.(page, place) ?? place === 'page';
    if (!isKeyed || !appliesHere(page, action)) return false;
    runHere(page, action, place);
    return true;
}

/** Which actions have a control where, by id. Only those that apply are drawn. */
export const PLACED = {
    message: ['message.edit', 'message.copy', 'message.delete'],
    messageMenu: [
        'message.select',
        'message.unselect',
        'message.versions',
        'message.bookmark',
        'message.attach',
        'message.notes',
        'message.prompt',
        'message.hide',
        'message.unhide',
        'message.dropEdit',
        'message.deleteFrom',
    ],
    outside: ['message.showOutside'],
    reply: ['chat.continue', 'chat.regenerate'],
    versionBefore: ['chat.swipeLeft'],
    versionAfter: ['chat.swipeRight'],
    running: ['chat.stop'],
    edit: ['message.acceptEdit', 'message.leaveEdit', 'message.dropEdit'],
    box: ['chat.stop', 'chat.send'],
    boxMenu: [
        'chat.attach',
        'chat.impersonate',
        'chat.notes',
        'chat.applying',
        'chat.prompt',
        'chat.regenerate',
        'chat.continue',
        'chat.toBottom',
        'chat.new',
    ],
} as const satisfies Record<string, readonly string[]>;
