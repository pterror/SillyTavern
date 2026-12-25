import type { IconName, Tone } from '@st/kit';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import type { Actions, Message, Reached } from '../protocol.ts';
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
    readonly label: Text;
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

const isLastReply = (row: Row | null) =>
    row !== null && row.isNewest && row.message?.message != null && row.message.role === 'assistant';
const isIdleReply = (row: Row | null) => isLastReply(row) && (row!.reply === null || row!.reply.error !== null);

async function remove(page: ChatPage, message: Message, what: Actions['messages.delete']['what'], about: Text) {
    const { client, ports, line } = page;
    const { history } = line;
    const at = line.at();
    const how = what === 'range' ? 'beside' : 'inPlace';
    const outcome = await done(client.send('messages.delete', { history, message: message.message, what, how }));
    page.select(message.message!, false);
    page.offerUndo(about, async () => {
        await done(ports.undoDelete(client, history, outcome as Deleted));
        await done(client.send('chats.open', { history, at }));
        page.dropUndo();
    });
}

/** An action on a stored message. */
const onStored = (
    action: Omit<ChatAction, 'about' | 'applies' | 'run'> & {
        applies?: (page: ChatPage, message: Message & { message: string }) => boolean;
        run: (page: ChatPage, message: Message & { message: string }) => PromiseLike<unknown> | void;
    },
): ChatAction => {
    const storedOf = (row: Row | null) =>
        row?.message?.message == null ? null : (row.message as Message & { message: string });
    return {
        ...action,
        about: 'message',
        applies: (page, row) => {
            const message = storedOf(row);
            return message !== null && (action.applies?.(page, message) ?? true);
        },
        run: (page, row) => {
            const message = storedOf(row);
            return message === null ? undefined : action.run(page, message);
        },
    };
};

const isOwn = (message: Message) => message.role === 'user';

// Edits the last stored message that `isIt` accepts.
const editLast = (page: ChatPage, isIt: (message: Message) => boolean) => {
    const row = page.rows().findLast(({ message }) => message?.message != null && isIt(message));
    if (row?.message?.message == null) return;
    const { message, text: stored } = row.message;
    page.edits.open(message, (page.line.edit(message) ?? stored).length);
    page.reveal(row.key);
};

export const CHAT_ACTIONS: readonly ChatAction[] = [
    // The order is that of the actions a key shared by several is offered to.
    onStored({
        id: 'message.acceptEdit',
        label: text`Save the message edit`,
        icon: 'check',
        keys: ['$mod+Enter'],
        keysIn: (_page, place) => place === 'edit',
        applies: (page, { message }) => page.edits.isOpen(message),
        run: (page, { message }) => done(page.edits.finish(message)),
    }),
    onStored({
        id: 'message.leaveEdit',
        label: text`Stop editing the message`,
        icon: 'close',
        keys: ['Escape'],
        keysIn: (_page, place) => place === 'edit',
        applies: (page, { message }) => page.edits.isOpen(message),
        run: (page, { message }) => page.edits.close(message),
    }),
    onStored({
        id: 'message.dropEdit',
        label: text`Discard the edit`,
        icon: 'undo',
        tone: 'danger',
        applies: (page, { message }) => page.edits.isOpen(message) || page.line.edit(message) !== undefined,
        run: (page, { message }) => done(page.edits.drop(message)),
    }),
    {
        id: 'chat.send',
        about: 'chat',
        label: text`Send`,
        icon: 'send',
        tone: 'primary',
        keys: ['Enter', '$mod+Enter'],
        keysIn: (page, place) => place === 'box' && page.box.text() !== '',
        applies: (page) => page.line.isCurrent(),
        run: (page) => page.send(),
    },
    {
        id: 'chat.regenerate',
        about: 'message',
        label: text`Regenerate the last reply`,
        icon: 'refresh',
        keys: ['$mod+Enter'],
        keysIn: isInEmptyBox,
        applies: (page, row) => isIdleReply(row) && page.canAskAgain(),
        run: (page) => done(page.ask({ type: 'regenerate' })),
    },
    {
        id: 'chat.continue',
        about: 'message',
        label: text`Continue the last reply`,
        icon: 'later',
        keys: ['alt+Enter'],
        keysIn: (_page, place) => place !== 'edit',
        applies: (page, row) => isIdleReply(row) && page.canAskAgain(),
        run: (page) => done(page.ask({ type: 'continue' })),
    },
    {
        id: 'chat.stop',
        about: 'chat',
        label: text`Stop the reply`,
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
            const { index, count, message } = row!.message!;
            return index < count - 1
                ? show(page, row!.message!, 'after')
                : done(page.ask({ type: 'swipe', at: message! }));
        },
    },
    onStored({
        id: 'message.edit',
        label: text`Edit`,
        icon: 'edit',
        applies: (page, { message }) => !page.edits.isOpen(message),
        run: (page, { message }) => editLast(page, (each) => each.message === message),
    }),
    {
        id: 'chat.editLast',
        about: 'chat',
        label: text`Edit the last message`,
        icon: 'edit',
        keys: ['ArrowUp'],
        keysIn: (page, place) => place === 'box' && page.box.text() === '',
        applies: (page) => page.rows().some((row) => row.message?.message != null),
        run: (page) => editLast(page, () => true),
    },
    {
        id: 'chat.editLastOwn',
        about: 'chat',
        label: text`Edit your last message`,
        icon: 'edit',
        keys: ['ctrl+ArrowUp'],
        keysIn: (page, place) => place === 'box' && page.box.text() === '',
        applies: (page) => page.rows().some((row) => row.message?.message != null && isOwn(row.message)),
        run: (page) => editLast(page, isOwn),
    },
    onStored({
        id: 'message.copy',
        label: text`Copy`,
        icon: 'copy',
        run: (page, message) => page.ports.copy(message.text),
    }),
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
        run: (page, message) => remove(page, message, 'range', text`The message was deleted.`),
    }),
    onStored({
        id: 'message.deleteFrom',
        label: text`Delete with everything below`,
        icon: 'delete',
        tone: 'danger',
        applies: (page, { message }) => page.line.at() !== message,
        run: (page, message) => remove(page, message, 'swipe', text`The message and everything below it were deleted.`),
    }),
    {
        id: 'chat.new',
        about: 'chat',
        label: text`New chat with the same people`,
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

function setHidden(page: ChatPage, message: string, hidden: boolean) {
    const { client, line } = page;
    return done(client.send('messages.edit', { history: line.history, edits: [{ message, hidden }], how: 'inPlace' }));
}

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
        'message.bookmark',
        'message.hide',
        'message.unhide',
        'message.dropEdit',
        'message.deleteFrom',
    ],
    reply: ['chat.continue', 'chat.regenerate'],
    versionBefore: ['chat.swipeLeft'],
    versionAfter: ['chat.swipeRight'],
    running: ['chat.stop'],
    edit: ['message.acceptEdit', 'message.leaveEdit', 'message.dropEdit'],
    box: ['chat.stop', 'chat.send'],
    boxMenu: ['chat.regenerate', 'chat.continue', 'chat.toBottom', 'chat.new'],
} as const satisfies Record<string, readonly string[]>;
