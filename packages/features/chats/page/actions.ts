import { chooseFiles } from '@st/kit';
import type { IconName, Tone } from '@st/kit';
import { isText, text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { OUTSIDE_MEDIA, PRESENT } from '../protocol.ts';
import type { Actions, BookmarkDeleted, Message, Reached } from '../protocol.ts';
import { hasOutside } from './attachments.ts';
import { commandIn } from './commands.ts';
import { NEW_NOTE } from './kinds.tsx';
import type { PresentHeld } from './kinds.tsx';
import { done } from './model.ts';
import type { ChatPage } from './model.ts';
import type { Deleted } from './ports.ts';
import { isTextShown } from './rows.ts';
import type { Row } from './rows.ts';

/** Where in the chat's tab the keyboard is: the text box, a message's editor, or neither. */
export type Place = 'box' | 'edit' | 'page';

/**
 * Something one can do in a chat. Buttons, menus, keys and the palette name it by its id and get everything else from
 * here. `row` is the message it is about, which an action on the whole chat doesn't look at.
 */
export type ChatAction = {
    readonly id: string;
    /** From a key or the palette, `message` is the one in use (`ChatPage.inUse`) and `newest` always the line's last. */
    readonly about: 'chat' | 'message' | 'newest';
    /** On its control, beside what it is about. */
    readonly label: Text;
    /** In lists away from there, if `label` says too little; `message` names the message it is about. */
    readonly name?: Text | ((message: Text) => Text);
    readonly icon: IconName;
    readonly tone?: Tone;
    readonly keys?: readonly string[];
    /** Whether its keys apply with the keyboard there; by default where nothing is being typed. */
    readonly keysIn?: (page: ChatPage, place: Place) => boolean;
    /** The slash commands (`commands.ts`) that do it when they are sent. */
    readonly commands?: readonly string[];
    readonly applies: (page: ChatPage, row: Row | null) => boolean;
    /**
     * The action whose control this one's is, where one applies only while the other doesn't: the control stays, with
     * focus if it had it, and shows the one that applies.
     */
    readonly inPlaceOf?: string;
    /**
     * Whether it can't be done just now where it applies: its control stays, and takes no press. For what depends on
     * the whole page and applies at many messages: a control that came and went with it would be made anew at each
     * of them on every change.
     */
    readonly waits?: (page: ChatPage, row: Row | null) => boolean;
    /** Whether its key, held down, doesn't do it again: for what the key before it in the same press led up to. */
    readonly once?: (page: ChatPage, row: Row | null) => boolean;
    /** Rejects with a Text saying why it wasn't done. */
    readonly run: (page: ChatPage, row: Row | null) => PromiseLike<unknown> | void;
    /** In place of `run` where something comes after the command; without it, the command takes nothing. */
    readonly runWith?: (page: ChatPage, rest: string) => PromiseLike<unknown> | void;
};

const isInEmptyBox = (page: ChatPage, place: Place) => place === 'page' || (place === 'box' && page.box.text() === '');

const reached = (message: Message): Reached | null =>
    message.message !== null
        ? { message: message.message }
        : message.greeting === undefined
          ? null
          : { greeting: message.greeting };

const show = (page: ChatPage, row: Row, side: 'before' | 'after') =>
    page.inPlace(row.key, () =>
        done(page.client.send('messages.show', { history: page.line.history, to: reached(row.message!), side })),
    );

/** A reply that nothing is being written at, wherever it is in the line. */
const isIdleReplyAnywhere = (row: Row | null) => row?.message?.role === 'assistant' && !isTextShown(row.reply);

const isPastLast = ({ index, count }: Message) => index >= count - 1;

/**
 * Whether the next version of the row's message is the user's to write: past the last one of a message of theirs, or of
 * the line's first message that somebody says. Of any other reply the model writes it.
 */
const isNextWritten = (page: ChatPage, row: Row | null) => {
    const message = row?.message ?? null;
    if (message === null || row!.reply !== null || !isPastLast(message)) return false;
    return message.role === 'user' || (message.role === 'assistant' && page.isFirst(row!.key));
};

const isIdleReply = (page: ChatPage, row: Row | null) =>
    row !== null && page.isNewest(row.key) && isIdleReplyAnywhere(row);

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

/** Cuts the one message out; what follows it moves up. */
const removeOne = (page: ChatPage, message: string) => remove(page, message, 'range', text`Message deleted.`);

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

// Revealing it brings one that is out of view into it: the last message, edited by a key in the text box.
const editRow = (page: ChatPage, row: Row | null | undefined) => {
    if (row?.message == null) return;
    page.edits.open(row.message);
    page.reveal(row.key);
};

/** What can be done at any state: at a message, and at the end from the text box. `name`: that at the end; `nameAt`: that
 * at a message. */
const fromHere = (
    action: Pick<ChatAction, 'label' | 'icon' | 'commands' | 'runWith'> & {
        id: string;
        name: Text;
        nameAt: (message: Text) => Text;
        run: (page: ChatPage, at: string | null) => void;
    },
): ChatAction[] => {
    const { id, label, name, nameAt, icon, run, ...asCommand } = action;
    return [
        onMessage({ id: `message.${id}`, label, name: nameAt, icon, run: (page, { message }) => run(page, message) }),
        {
            ...asCommand,
            id: `chat.${id}`,
            about: 'chat',
            label: name,
            icon,
            applies: (page) => page.line.isLoaded(),
            run: (page) => run(page, page.where().at),
        },
    ];
};

const named = (page: ChatPage, name: string) => {
    const wanted = name.toLowerCase();
    const found = page.line.present().find((person) => person.name.toLowerCase() === wanted);
    if (found === undefined) throw text`No character named ${name as Data} is present.`;
    return found;
};

/** Asks somebody present to reply next. */
const askNamed = (page: ChatPage, name: string) => page.send({ speaker: named(page, name).id });

/** Changes how somebody named is there, from the end on; `to` gives what is then held of them. */
const setNamed =
    (about: Text, to: (page: ChatPage, held: PresentHeld, place: { at: string | null; key: string }) => unknown) =>
    (page: ChatPage, name: string) => {
        const place = { at: page.where().at, key: `${PRESENT}${named(page, name).id}` };
        const held = page.changes.valueAt(place.at, place.key) as PresentHeld;
        return page.changes.set(place, to(page, held, place), about);
    };
const moveNamed = (side: 'earlier' | 'later') =>
    setNamed(text`Order changed.`, (page, held, place) => ({
        ...held,
        order: page.changes.orderPast(place, held.order ?? Infinity, side) ?? held.order,
    }));

/** Something done with one of those here, at the end: chosen in the list of what applies, or named by a command. */
const withSomebody = (
    action: Pick<ChatAction, 'id' | 'label' | 'icon' | 'commands' | 'runWith'> & { atLeast?: number },
): ChatAction => {
    const { atLeast = 1, ...rest } = action;
    return {
        ...rest,
        about: 'chat',
        applies: (page) => page.line.present().length >= atLeast,
        run: (page) => page.open({ is: 'applying', at: page.where().at }),
    };
};

export const CHAT_ACTIONS: readonly ChatAction[] = [
    // The order is that of the actions a key shared by several is offered to.
    onMessage({
        id: 'message.acceptEdit',
        label: text`Done`,
        name: text`Confirm Edit`,
        icon: 'check',
        applies: (page, message) => page.edits.isOpen(message),
        run: (page, message) => page.edits.finish(message),
    }),
    onMessage({
        id: 'message.dropEdit',
        label: text`Cancel`,
        name: text`Cancel Edit`,
        icon: 'close',
        applies: (page, message) => page.edits.isOpen(message),
        run: (page, message) => page.edits.cancel(message),
    }),
    {
        id: 'chat.undo',
        about: 'chat',
        label: text`Undo`,
        name: text`Undo Message Change`,
        icon: 'undo',
        keys: ['$mod+z'],
        keysIn: isInEmptyBox,
        applies: (page) => page.undo() !== null,
        run: (page) => page.undo()?.run(),
    },
    {
        id: 'chat.send',
        about: 'chat',
        label: text`Send`,
        icon: 'send',
        tone: 'primary',
        keys: ['Enter', '$mod+Enter'],
        keysIn: (page, place) => place === 'box' && (page.box.text() !== '' || page.attached().length > 0),
        commands: ['trigger'],
        applies: (page) => page.line.isCurrent(),
        run: (page) => sendUnlessCommand(page, page.send),
        runWith: askNamed,
    },
    {
        id: 'chat.sendTo',
        about: 'chat',
        label: text`Send and Choose Speaker`,
        icon: 'characters',
        applies: (page) => page.line.isCurrent() && !hasOnlyOneToReply(page),
        run: (page) => sendUnlessCommand(page, () => page.open({ is: 'choosing' })),
    },
    {
        id: 'chat.automatic',
        about: 'chat',
        label: text`Enable Auto Mode`,
        icon: 'start',
        applies: (page) => page.line.present().length > 1 && !page.isAutomatic(),
        run: (page) => page.setAutomatic(true),
    },
    {
        id: 'chat.notAutomatic',
        about: 'chat',
        label: text`Disable Auto Mode`,
        icon: 'stop',
        applies: (page) => page.isAutomatic(),
        run: (page) => page.setAutomatic(false),
    },
    {
        id: 'chat.regenerate',
        about: 'message',
        label: text`Regenerate`,
        name: text`Regenerate Last Reply`,
        icon: 'refresh',
        keys: ['$mod+Enter'],
        keysIn: isInEmptyBox,
        commands: ['regenerate', 'regen'],
        applies: (page, row) => isIdleReply(page, row) && page.canAskAgain(),
        run: (page) => done(page.ask({ type: 'regenerate' })),
    },
    {
        id: 'chat.continue',
        about: 'message',
        label: text`Continue`,
        name: text`Continue Last Message`,
        icon: 'later',
        keys: ['alt+Enter'],
        keysIn: (_page, place) => place !== 'edit',
        commands: ['continue', 'cont'],
        applies: (page, row) => isIdleReply(page, row) && page.canAskAgain(),
        run: (page) => done(page.ask({ type: 'continue' })),
    },
    {
        id: 'chat.stop',
        about: 'chat',
        label: text`Stop`,
        name: text`Stop Generation`,
        icon: 'stop',
        keys: ['Escape'],
        keysIn: () => true,
        commands: ['stop', 'generate-stop'],
        applies: (page) => page.isWriting(),
        run: (page) => page.stop(),
    },
    {
        id: 'chat.swipeLeft',
        about: 'newest',
        label: text`Swipe left`,
        icon: 'previous',
        keys: ['ArrowLeft'],
        keysIn: isInEmptyBox,
        applies: (_page, row) =>
            row?.writing != null || (row?.message != null && row.reply?.error !== null && row.message.count > 1),
        // From a version being written, back to the one it is beside, where the tab's line still is.
        run: (page, row) =>
            row!.writing !== null ? page.inPlace(row!.key, page.written.cancel) : show(page, row!, 'before'),
    },
    {
        id: 'chat.swipeRight',
        about: 'newest',
        label: text`Swipe right`,
        icon: 'next',
        keys: ['ArrowRight'],
        keysIn: isInEmptyBox,
        commands: ['swipe'],
        applies: (page, row) =>
            row?.message != null && (!isPastLast(row.message) || isIdleReplyAnywhere(row) || isNextWritten(page, row)),
        // Past the last version of a reply it asks for another one.
        waits: (page, row) =>
            row?.message != null && isPastLast(row.message) && !isNextWritten(page, row) && !page.canAskAgain(),
        once: isNextWritten,
        run: (page, row) => {
            const message = row!.message!;
            if (!isPastLast(message)) return show(page, row!, 'after');
            if (isNextWritten(page, row)) {
                page.written.begin(message);
                return;
            }
            // Another version of an earlier reply stands beside it, and the line ends there; the old one keeps what
            // follows it.
            return done(page.ask({ type: 'swipe' }, message));
        },
    },
    {
        id: 'message.edit',
        about: 'message',
        label: text`Edit`,
        name: (message) => text`Edit ${message}`,
        icon: 'edit',
        applies: (page, row) => row?.message != null && !page.edits.isOpen(row.message),
        run: editRow,
    },
    onMessage({
        id: 'message.saveBranch',
        label: text`Save to New Branch`,
        name: (message) => text`Save Edit of ${message} to New Branch`,
        icon: 'branch',
        keys: ['$mod+shift+Enter'],
        keysIn: (_page, place) => place === 'edit',
        applies: (page, message) => page.edits.isOpen(message),
        async run(page, message) {
            await page.edits.branch(message);
            page.boxFocus.focus();
        },
    }),
    {
        id: 'chat.editLast',
        about: 'chat',
        label: text`Edit Last Message`,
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
        label: text`Edit My Last Message`,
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
        name: (message) => text`Copy ${message}`,
        icon: 'copy',
        applies: (_page, row) => row?.message != null,
        // What the message shows: while it is edited, what is typed.
        run: async (page, row) => page.ports.copy(await page.edits.shown(row!.message!)),
    },
    onStored({
        id: 'message.select',
        label: text`Select`,
        name: (message) => text`Select ${message}`,
        icon: 'check',
        applies: (page, { message }) => !page.isSelected(message),
        run: (page, { message }) => page.select(message, true),
    }),
    onStored({
        id: 'message.unselect',
        label: text`Deselect`,
        name: (message) => text`Deselect ${message}`,
        icon: 'clear',
        applies: (page, { message }) => page.isSelected(message),
        run: (page, { message }) => page.select(message, false),
    }),
    onStored({
        id: 'message.branch',
        label: text`Create Branch`,
        name: (message) => text`Create Branch at ${message}`,
        icon: 'branch',
        applies: (page, { message }) => !page.line.isAt(message),
        async run(page, { message }) {
            const { history } = page.line;
            const at = page.line.at();
            await done(page.client.send('chats.open', { history, at: message, isEnd: true }));
            page.offerUndo(text`Your next message starts a new branch.`, () =>
                done(page.client.send('chats.open', { history, at })),
            );
            page.boxFocus.focus();
        },
    }),
    // The two are one control (`inPlaceOf`): the outline where there is none, filled where there is one.
    onStored({
        id: 'message.bookmark',
        label: text`Bookmark`,
        name: (message) => text`Bookmark ${message}`,
        icon: 'bookmark-empty',
        commands: ['checkpoint-create', 'branch-create'],
        applies: (_page, { bookmarks }) => bookmarks.length === 0,
        run: (page, { message }) => done(page.client.send('chats.bookmark', { history: page.line.history, message })),
    }),
    onStored({
        id: 'message.unbookmark',
        inPlaceOf: 'message.bookmark',
        label: text`Remove Bookmark`,
        name: (message) => text`Remove Bookmark at ${message}`,
        icon: 'bookmark',
        applies: (_page, { bookmarks }) => bookmarks.length > 0,
        // All of those at the message, so that it has none after. One that holds more than its name stays, and says so.
        async run(page, { message, bookmarks }) {
            const { history } = page.line;
            const removed: BookmarkDeleted[] = [];
            try {
                for (const { id } of bookmarks) {
                    const asked = { history, bookmark: id, onlyBare: true };
                    removed.push((await done(page.client.send('chats.deleteBookmark', asked))) as BookmarkDeleted);
                }
            } finally {
                if (removed.length > 0)
                    page.offerUndo(
                        removed.length === 1 ? text`Bookmark removed.` : text`Bookmarks removed.`,
                        async () => {
                            for (const { name, follow } of removed)
                                await done(page.client.send('chats.bookmark', { history, message, name, follow }));
                        },
                    );
            }
        },
    }),
    onStored({
        id: 'message.hide',
        label: text`Exclude message from prompts`,
        name: (message) => text`Exclude ${message} from Prompts`,
        icon: 'personal',
        commands: ['hide'],
        applies: (_page, message) => !message.hidden,
        run: (page, { message }) => setHidden(page, message, true),
    }),
    onStored({
        id: 'message.unhide',
        label: text`Include message in prompts`,
        name: (message) => text`Include ${message} in Prompts`,
        icon: 'public',
        commands: ['unhide'],
        applies: (_page, message) => message.hidden,
        run: (page, { message }) => setHidden(page, message, false),
    }),
    // At the end of the line the two deletes are the same, so there is one, called neither.
    onStored({
        id: 'message.delete',
        label: text`Delete`,
        name: (message) => text`Delete ${message}`,
        icon: 'delete',
        applies: (page, { message }) => page.line.isAt(message),
        run: (page, { message }) => removeOne(page, message),
    }),
    onStored({
        id: 'message.deleteOne',
        label: text`Delete this message`,
        name: (message) => text`Delete Only ${message}`,
        icon: 'delete',
        applies: (page, { message }) => !page.line.isAt(message),
        run: (page, { message }) => removeOne(page, message),
    }),
    onStored({
        id: 'message.deleteFrom',
        label: text`Delete From Here`,
        name: (message) => text`Delete ${message} and All After It`,
        icon: 'delete',
        applies: (page, { message }) => !page.line.isAt(message),
        // One change, whatever the number of messages: they go as one item, which Undo brings back.
        run: (page, { message }) => remove(page, message, 'swipe', text`Messages deleted.`),
    }),
    {
        id: 'message.versions',
        about: 'message',
        label: text`All Swipes`,
        name: (message) => text`All Swipes of ${message}`,
        icon: 'layout',
        applies: (page, row) => row?.message != null && row.message.count > 1 && !isTextShown(row.reply),
        run: (page, row) =>
            page.open({ is: 'versions', message: row!.message!, isFirst: page.numberOf(row!.key) === 1 }),
    },
    onStored({
        id: 'message.attach',
        label: text`Attach Files`,
        name: (message) => text`Attach Files to ${message}`,
        icon: 'image',
        run: async (page, message) => page.attachTo(message, await chooseFiles({ accept: '', multiple: true })),
    }),
    ...fromHere({
        id: 'notes',
        label: text`Add Author’s Note`,
        name: text`Add Author’s Note`,
        nameAt: (message) => text`Add Author’s Note at ${message}`,
        icon: 'add',
        commands: ['note'],
        run: (page, at) => page.begin(at, noteKey(page), NEW_NOTE),
        runWith: (page, note) =>
            page.changes.set(
                { at: page.where().at, key: noteKey(page) },
                { ...NEW_NOTE, text: note },
                text`Author’s Note added.`,
            ),
    }),
    ...fromHere({
        id: 'join',
        label: text`Add Character`,
        name: text`Add Character`,
        nameAt: (message) => text`Add Character at ${message}`,
        icon: 'characters',
        commands: ['member-add', 'addmember', 'memberadd'],
        run: (page, at) => page.open({ is: 'adding', at, what: 'person' }),
    }),
    withSomebody({
        id: 'chat.leave',
        label: text`Remove Character`,
        icon: 'delete',
        commands: ['member-remove', 'removemember', 'memberremove'],
        runWith: setNamed(text`Character removed.`, () => undefined),
    }),
    withSomebody({
        id: 'chat.mute',
        label: text`Mute Character`,
        icon: 'characters',
        commands: ['member-disable', 'disable', 'disablemember', 'memberdisable'],
        runWith: setNamed(text`Character muted.`, (_page, held) => ({ ...held, muted: true })),
    }),
    withSomebody({
        id: 'chat.unmute',
        label: text`Unmute Character`,
        icon: 'characters',
        commands: ['member-enable', 'enable', 'enablemember', 'memberenable'],
        runWith: setNamed(text`Character unmuted.`, (_page, held) => ({ ...held, muted: false })),
    }),
    withSomebody({
        id: 'chat.earlier',
        label: text`Move Character Up`,
        icon: 'earlier',
        atLeast: 2,
        commands: ['member-up', 'upmember', 'memberup'],
        runWith: moveNamed('earlier'),
    }),
    withSomebody({
        id: 'chat.later',
        label: text`Move Character Down`,
        icon: 'later',
        atLeast: 2,
        commands: ['member-down', 'downmember', 'memberdown'],
        runWith: moveNamed('later'),
    }),
    ...fromHere({
        id: 'lorebook',
        label: text`Add World`,
        name: text`Add World`,
        nameAt: (message) => text`Add World at ${message}`,
        icon: 'world',
        run: (page, at) => page.open({ is: 'adding', at, what: 'lorebook' }),
    }),
    ...fromHere({
        id: 'set',
        label: text`Add Override`,
        name: text`Add Scenario, Prompt or CFG Override`,
        nameAt: (message) => text`Add Scenario, Prompt or CFG Override at ${message}`,
        icon: 'settings',
        run: (page, at) => page.open({ is: 'adding', at, what: 'other' }),
    }),
    ...fromHere({
        id: 'applying',
        label: text`In Effect`,
        name: text`In Effect`,
        nameAt: (message) => text`In Effect at ${message}`,
        icon: 'info',
        run: (page, at) => page.open({ is: 'applying', at }),
    }),
    onMessage({
        id: 'message.character',
        label: text`Edit Character`,
        name: (message) => text`Edit Character of ${message}`,
        icon: 'character',
        applies: (_page, { speaker }) => /^\d+$/.test(speaker),
        run: (page, { speaker, role }) => page.ports.editCharacter(speaker, role === 'user'),
    }),
    onMessage({
        id: 'message.showOutside',
        label: text`Allow External Media`,
        name: (message) => text`Allow External Media in ${message}`,
        icon: 'image',
        applies: (page, message) =>
            hasOutside(message) &&
            !page.changes.loadsOutside(message) &&
            !page.ports.mediaAllowed(page.voices.presentAt(message)),
        run: (page, { message }) =>
            page.changes.set({ at: message, key: OUTSIDE_MEDIA }, true, text`External media allowed.`),
    }),
    onStored({
        id: 'message.prompt',
        label: text`View Prompt`,
        name: (message) => text`View Prompt of ${message}`,
        icon: 'info',
        // `ITEMIZED_PROMPT_FLAG` in src/prompt-itemization.js.
        applies: (_page, { extra }) => extra['has_itemized_prompt'] === true,
        run: (page, { message }) =>
            page.open({
                is: 'prompt',
                title: text`View Message Prompt`,
                load: () => page.prompt.of(message),
            }),
    }),
    onStored({
        id: 'message.entries',
        label: text`World Entries Used`,
        name: (message) => text`World Entries Used for ${message}`,
        icon: 'worlds',
        applies: (_page, { entriesUsed }) => entriesUsed !== undefined,
        run: (page, { message }) => page.open({ is: 'entries', message }),
    }),
    {
        id: 'chat.attach',
        about: 'chat',
        label: text`Attach Files`,
        name: text`Attach Files to Next Message`,
        icon: 'image',
        applies: (page) => page.line.isCurrent(),
        run: async (page) => page.attach(await chooseFiles({ accept: '', multiple: true })),
    },
    {
        id: 'chat.impersonate',
        about: 'chat',
        label: text`Impersonate`,
        name: text`Write My Message for Me`,
        icon: 'personas',
        commands: ['impersonate', 'imp'],
        applies: (page) => page.canAskAgain(),
        run: (page) => page.writeForUser(),
    },
    {
        id: 'chat.prompt',
        about: 'chat',
        label: text`Next Prompt`,
        name: text`Preview Next Prompt`,
        icon: 'info',
        applies: (page) => page.line.isCurrent(),
        run: (page) => {
            const [where, typed] = [page.where(), page.box.text()];
            page.open({ is: 'prompt', title: text`Next Prompt`, load: () => page.prompt.next(where, typed) });
        },
    },
    {
        id: 'chat.new',
        about: 'chat',
        label: text`Start Over`,
        icon: 'add',
        commands: ['newchat'],
        applies: (page) => page.line.present().length > 0,
        run: (page) => done(page.client.send('chats.open', { history: page.line.history, at: null })),
    },
    {
        id: 'chat.toBottom',
        about: 'chat',
        label: text`Scroll to Bottom`,
        icon: 'down',
        keys: ['ctrl+shift+ArrowDown'],
        keysIn: () => true,
        applies: (page) => page.rows().length > 0,
        run: (page) => page.reveal(page.rows().at(-1)!.key),
    },
];

const noteKey = (page: ChatPage) => `note:${page.ports.newId()}`;

const setHidden = (page: ChatPage, message: string, hidden: boolean) => page.change(message, { hidden });

/** Whether there is nothing to choose: one person, who replies anyway. */
function hasOnlyOneToReply(page: ChatPage): boolean {
    const present = page.line.present();
    return present.length === 0 || (present.length === 1 && !present[0]!.muted);
}

/** What a slash command does, or why it can't be done. */
function ranBy(page: ChatPage, command: { name: string; rest: string }): (() => PromiseLike<unknown> | void) | Text {
    const { rest } = command;
    const name = command.name as Data;
    const action = CHAT_ACTIONS.find(({ commands = [] }) => commands.includes(command.name));
    if (action === undefined) return text`/${name} doesn’t work here, so nothing was sent.`;
    if (!appliesHere(page, action)) return text`/${name} can’t be done now, so nothing was sent.`;
    if (rest === '') return () => action.run(page, rowFor(page, action));
    const { runWith } = action;
    if (runWith === undefined) return text`/${name} takes nothing after it here, so nothing was sent.`;
    return () => runWith(page, rest);
}

/** Does what the slash command in the text box says, or says why it can't be done; `send` for any other text. */
async function sendUnlessCommand(page: ChatPage, send: () => PromiseLike<unknown> | void): Promise<void> {
    const typed = page.box.text();
    const command = commandIn(typed);
    if (command === null) {
        await send();
        return;
    }
    const run = ranBy(page, command);
    if (isText(run)) {
        page.holdBack(run);
        return;
    }
    await done(page.box.clear());
    try {
        await run();
    } catch (error) {
        await page.box.add(typed);
        throw error;
    }
}

export const chatAction = (id: string): ChatAction => {
    const found = CHAT_ACTIONS.find((action) => action.id === id);
    if (found === undefined) throw new Error(`No chat action ${id}`);
    return found;
};

const rowFor = (page: ChatPage, { about }: ChatAction): Row | null =>
    about === 'chat' ? null : about === 'newest' ? (page.rows().at(-1) ?? null) : page.inUse();

/** Whether `action` can be done now by a key or the palette: on the message in use, or on the chat. */
export const appliesHere = (page: ChatPage, action: ChatAction): boolean => {
    const row = rowFor(page, action);
    return action.applies(page, row) && action.waits?.(page, row) !== true;
};

/** Runs `action` where `appliesHere` says it can be; what goes wrong shows at the message, or for the chat. */
export function runHere(page: ChatPage, action: ChatAction): void {
    const row = rowFor(page, action);
    page.attempt(row?.key ?? null, () => action.run(page, row));
}

/**
 * Runs `action` for its key with the keyboard at `place`; false when the key isn't the action's there. `isHeld`: the
 * key is held down since an earlier press of it.
 */
export function runByKey(page: ChatPage, action: ChatAction, place: Place, isHeld = false): boolean {
    const isKeyed = action.keysIn?.(page, place) ?? place === 'page';
    if (!isKeyed || !appliesHere(page, action)) return false;
    if (!isHeld || action.once?.(page, rowFor(page, action)) !== true) runHere(page, action);
    return true;
}

/** Which actions have a control where, by id. Only those that apply are drawn. */
export const PLACED = {
    message: [
        'message.edit',
        'message.copy',
        'message.bookmark',
        'message.unbookmark',
        'message.delete',
        'message.deleteOne',
    ],
    /** While the message is edited, right after Done and Cancel: the other way to be done with the edit. */
    editingEnd: ['message.saveBranch'],
    /**
     * While the message is edited, after those. With Done and Cancel, no more controls than `message` and its menu
     * come to while it is read: one more, and a row as wide as its controls would wrap as an edit begins.
     */
    editing: ['message.copy', 'message.delete', 'message.deleteOne'],
    messageMenu: [
        'message.branch',
        'message.select',
        'message.unselect',
        'message.versions',
        'message.attach',
        'message.applying',
        'message.notes',
        'message.join',
        'message.lorebook',
        'message.set',
        'message.character',
        'message.prompt',
        'message.hide',
        'message.unhide',
        'message.delete',
        'message.deleteOne',
        'message.deleteFrom',
    ],
    outside: ['message.showOutside'],
    reply: ['chat.continue', 'chat.regenerate'],
    versionBefore: ['chat.swipeLeft'],
    versionAfter: ['chat.swipeRight'],
    running: ['chat.stop'],
    box: ['chat.stop', 'chat.send'],
    boxMenu: [
        'chat.sendTo',
        'chat.automatic',
        'chat.notAutomatic',
        'chat.attach',
        'chat.impersonate',
        'chat.applying',
        'chat.notes',
        'chat.join',
        'chat.lorebook',
        'chat.set',
        'chat.prompt',
        'chat.regenerate',
        'chat.continue',
        'chat.toBottom',
        'chat.new',
    ],
} as const satisfies Record<string, readonly string[]>;
