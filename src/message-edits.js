/**
 * What pages do to unfinished edits of messages (`packages/features/chats`).
 */
import { editKey } from '@st/chats/protocol';
import { ChatEngine, storedForm } from './chat-engine.js';
import { NO_MESSAGE, refusedFor } from './chat-refusals.js';
import { baseOf, mergeApart } from './draft-merge.js';
import { writeGreeting } from './endpoints/characters.js';
import { editMessages } from './messages-changes.js';
import { appendUnderStart, greetingShown } from './pending-first-message.js';
import { idIn } from './settings-reads.js';
import { changingEdits } from './unfinished-edits.js';
import { without } from './unfinished.js';

/**
 * @typedef {import('./chat-request.js').ChatContext} ChatContext
 * @typedef {import('@st/chats/protocol').Actions} Actions
 * @typedef {import('@st/chats/protocol').Reached} Reached
 * @typedef {import('@st/chats/server').Written} Written
 * @typedef {import('@st/server-ui').ActionContext} ActionContext
 * @typedef {{ message: string | null, content: Record<string, any> }} Shown `message` null: a greeting no message
 *   stands for
 * @typedef {{ card: bigint, id: number }} CardGreeting
 */

const NO_EDIT = 'This edit was finished or dropped elsewhere.';
const DONE = Object.freeze({ outcome: { others: 0, done: true } });
const NOT_THE_CARDS = 'This is no longer the character’s greeting.';
const SAME_AS_ANOTHER = 'The character has another greeting with this text.';
const NOTHING_NEW = 'Nothing is changed yet.';

/**
 * @param {ChatContext} chat
 * @param {Reached} of
 * @returns {Promise<Shown | null>}
 */
async function shownAs(chat, of) {
    const { store: { chats }, tree } = chat;
    if ('greeting' in of) {
        const { speaker, id } = of.greeting;
        const { greeting } = await chats.openings(tree, { greeting: { card: BigInt(speaker), id } });
        if (greeting === null) return null;
        if (greeting.standin === null) {
            const content = await greetingShown(chat, of.greeting);
            return content && { message: null, content };
        }
        const [message] = await chats.externalIds([greeting.standin]);
        return shownAs(chat, { message });
    }
    const content = await chats.displayedMessage(tree, of.message);
    return content && { message: of.message, content };
}

/**
 * @param {ChatContext} chat
 * @param {Actions['messages.draftEdit']} payload
 * @returns {Promise<Written>} outcome: a `WriteOutcome` (@st/protocol/documents)
 */
export async function draftEdit(chat, { of, text, changes }) {
    const base = baseOf(text, changes);
    if (base === null) return { refused: 'The changes don’t fit the text.' };
    const shown = await shownAs(chat, of);
    if (!shown) return { refused: NO_MESSAGE };
    const key = editKey(of);
    return changingEdits(chat.store.lib, chat.tree, async (edits, write) => {
        const stored = String(shown.content.mes ?? '');
        const edit = edits[key] ?? { from: stored, text: stored };
        const merged = mergeApart(base, edit.text, text);
        if (merged === null) return { outcome: { stale: edit.text } };
        await write(merged === stored ? without(edits, key) : { ...edits, [key]: { ...edit, text: merged } });
        return { outcome: { stored: merged } };
    });
}

/**
 * Stores a greeting with another text as this history's own, in the greeting's place.
 * @param {ChatContext} chat
 * @param {Record<string, any>} greeting
 * @param {string} text
 * @returns {Promise<Written>}
 */
async function storeEdited(chat, greeting, text) {
    chat.pendingFirstMessage = { messages: [greeting], record: () => {} };
    const edited = { ...greeting, mes: text, extra: { ...greeting.extra, greeting_edited: true } };
    const stored = await appendUnderStart(chat, { contents: [], firstMessage: edited, writer: await chat.writer() });
    return stored.ok ? DONE : refusedFor(stored.reason);
}

/**
 * Stores a greeting with another text as a first message of this history beside the greeting, which stays.
 * @param {ChatContext} chat
 * @param {Record<string, any>} greeting
 * @param {string} text
 * @returns {Promise<Written>}
 */
async function storeBeside(chat, greeting, text) {
    const { store: { chats }, tree, session } = chat;
    const stored = await chats.appendMessages({ tree, after: null, contents: [storedForm({ ...greeting, mes: text })], actor: session.actor(), writer: await chat.writer() });
    return stored.ok ? DONE : refusedFor(stored.reason);
}

/**
 * The card's greeting that what is shown still is: the one at a start that nothing is written under, or the one a first
 * message was stored from and still has the text of.
 * @param {ChatContext} chat
 * @param {Reached} of
 * @param {Shown} shown
 * @returns {Promise<CardGreeting | null>}
 */
async function cardGreetingOf({ store: { chats }, tree }, of, { message, content }) {
    if (message === null) return 'greeting' in of ? { card: BigInt(of.greeting.speaker), id: of.greeting.id } : null;
    const card = content.is_user === true ? null : idIn(String(content.speaker ?? ''));
    const id = content.extra?.greeting_id;
    if (card === null || !Number.isInteger(id) || (await chats.messageOf(tree, message))?.parent !== null) return null;
    const greetings = ChatEngine.treeGreetings(await chats.cardGreetings(tree));
    return greetings.some(g => g.card === card && g.id === id && g.text === content.mes) ? { card, id } : null;
}

/**
 * Gives the card's greeting another text, the way the character editor does, and the message that was stored from it.
 * The message changes first: if other lines have it too and `how` doesn't say, nothing is changed.
 * @param {ChatContext} chat
 * @param {ActionContext} context
 * @param {Shown} shown what still is the greeting
 * @param {CardGreeting} greeting
 * @param {string} text
 * @param {Actions['messages.finishEdit']['how']} how
 * @returns {Promise<Written>} as `messages.edit`
 */
async function changeWithCard(chat, context, { message, content }, greeting, text, how) {
    if (text === '') return refusedFor('refused to blank stored text');
    const greetings = ChatEngine.treeGreetings(await chat.store.chats.cardGreetings(chat.tree));
    if (greetings.some(g => g.card === greeting.card && g.id !== greeting.id && g.text === text)) return { refused: SAME_AS_ANOTHER };
    /** @type {Written} */
    let done = DONE;
    if (message !== null) {
        done = await editMessages(chat, { history: String(chat.tree), edits: [{ message, text }], how });
        if (!('outcome' in done) || !(/** @type {{ done: boolean }} */ (done.outcome).done)) return done;
    }
    const written = await writeGreeting({
        directories: chat.directories,
        store: chat.store,
        character: greeting.card,
        id: greeting.id,
        edit: current => (current === content.mes ? { value: text } : { refused: true }),
        actor: { user: context.user.handle, session: context.session },
    });
    if (written === 'missing') return { refused: 'The character is gone.' };
    if (written === 'gone') return { refused: 'The greeting is gone.' };
    if ('refused' in written) return { refused: 'The greeting changed elsewhere.' };
    if ('blank' in written) return refusedFor('refused to blank stored text');
    if ('same' in written) return { refused: SAME_AS_ANOTHER };
    return done;
}

/**
 * @param {ChatContext} chat
 * @param {Actions['messages.greetingText']} payload
 * @param {ActionContext} context
 * @returns {Promise<Written>} as `messages.edit`
 */
export async function greetingText(chat, { of, text, how }, context) {
    const shown = await shownAs(chat, of);
    if (!shown) return { refused: NO_MESSAGE };
    const greeting = await cardGreetingOf(chat, of, shown);
    if (greeting === null) return { refused: NOT_THE_CARDS };
    return text === shown.content.mes ? DONE : changeWithCard(chat, context, shown, greeting, text, how);
}

/**
 * @param {ChatContext} chat
 * @param {Actions['messages.finishEdit']} payload
 * @param {ActionContext} context
 * @returns {Promise<Written>} as `messages.edit`; where the message changed meanwhile in the same place, the edit's text
 *   wins. The edit stays unfinished if nothing was changed: because other lines have the message too, or because it is
 *   the card's greeting and `card` doesn't say whether the card's changes
 */
export function finishEdit(chat, { of, how, card, branch }, context) {
    const key = editKey(of);
    return changingEdits(chat.store.lib, chat.tree, async (edits, write) => {
        const edit = edits[key];
        if (!edit) return { refused: NO_EDIT };
        const shown = await shownAs(chat, of);
        if (!shown) return { refused: NO_MESSAGE };
        const { message, content } = shown;
        const text = mergeApart(edit.from, String(content.mes ?? ''), edit.text) ?? edit.text;
        if (text === '' && content.mes !== '') return refusedFor('refused to blank stored text');
        if (branch) {
            if (text === content.mes) return { refused: NOTHING_NEW };
            const put = message === null ? await storeBeside(chat, content, text)
                : await editMessages(chat, { history: String(chat.tree), edits: [{ message, text }], how: 'beside' }, { ends: true });
            if ('outcome' in put) await write(without(edits, key));
            return put;
        }
        const greeting = text === content.mes ? null : await cardGreetingOf(chat, of, shown);
        if (greeting !== null && card === undefined) return { outcome: { others: 0, done: false, greeting: true } };
        if (greeting === null && card === true && text !== content.mes) return { refused: NOT_THE_CARDS };
        const done = text === content.mes ? DONE
            : greeting !== null && card === true ? await changeWithCard(chat, context, shown, greeting, text, how)
                : message === null ? await storeEdited(chat, content, text)
                    : await editMessages(chat, { history: String(chat.tree), edits: [{ message, text }], how });
        const isMade = 'outcome' in done && /** @type {{ done: boolean }} */ (done.outcome).done;
        if (isMade) await write(without(edits, key));
        return done;
    });
}

/**
 * @param {ChatContext} chat
 * @param {Actions['messages.dropEdit']} payload
 * @returns {Promise<Written>}
 */
export function dropEdit({ store: { lib }, tree }, { of }) {
    const key = editKey(of);
    return changingEdits(lib, tree, async (edits, write) => {
        if (edits[key]) await write(without(edits, key));
        return {};
    });
}
