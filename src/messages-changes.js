/**
 * What pages do to messages (`packages/features/chats`).
 */
import { SPACE } from './actor-ids.js';
import { storedForm } from './chat-engine.js';
import { draftOwnerOf } from './chat-drafts.js';
import { NO_CHARACTER, NO_MESSAGE, refusedFor, said } from './chat-refusals.js';
import { baseOf } from './draft-merge.js';
import { greetingOrNode } from './chats-reads.js';
import { NoSuchSpeaker, areCharacters, characterMessage, commentMessage, narratorMessage, userMessage } from './messages-as.js';
import { appendUnderStart, greetingShown } from './pending-first-message.js';
import { filesFollow, filesSent } from './waiting-files.js';

/**
 * @typedef {import('@st/server-ui').ViewContext} ViewContext
 * @typedef {import('./chat-request.js').ChatContext} ChatContext
 * @typedef {import('@st/chats/server').Written} Written
 * @typedef {import('@st/chats/protocol').Actions} Actions
 */

/**
 * @param {ChatContext} chat
 * @param {(string | null)[]} at messages that a change is about; null: the start
 * @param {'inPlace' | 'beside'} [how]
 * @returns {Promise<{ others: number, way: 'inPlace' | 'beside' | null }>} `others`: the most other lines that go through
 *   one of them; `way` null: they would change too, and `how` doesn't say whether they should
 */
async function wayOf({ store: { chats }, tree, session }, at, how) {
    let others = 0;
    for (const nodeId of at) {
        const id = nodeId === null ? null : (await chats.messageOf(tree, nodeId))?.id;
        if (id !== undefined) others = Math.max(others, await chats.otherLines(tree, id, session.reader()));
    }
    return { others, way: how ?? (others > 0 ? null : 'inPlace') };
}

/** @param {number} others */
const unasked = (others) => ({ outcome: { others, done: false } });

/**
 * @param {ChatContext} chat
 * @param {import('@st/chats/protocol').Written} written
 * @param {bigint | null} at the message it goes under
 * @returns {Promise<Record<string, any>>}
 * @throws {NoSuchSpeaker}
 */
async function contentOf(chat, { as, text, speaker, name, extra }, at) {
    if (as === 'user') return userMessage(chat, { text, extra, speaker });
    const compact = extra?.isSmallSys === true;
    if (as === 'narrator') return narratorMessage({ text, name, compact, held: await chat.store.chats.held(chat.tree, at) });
    if (as === 'comment') return commentMessage({ text, compact });
    if (speaker === undefined) throw new NoSuchSpeaker('A character\'s message names no character');
    return characterMessage(chat.store, { text, speaker: BigInt(speaker), compact });
}

/**
 * @param {Omit<Actions['messages.edit']['edits'][number], 'message'>} edit
 * @returns {{ patch: Record<string, unknown>, unset: string[] }} for `ChatEngine.editMessages`
 */
function patchOf({ text, title, hidden, extra = {} }) {
    /** @type {[string, unknown][]} */
    const extras = Object.entries(extra).map(([key, value]) => [`extra.${key}`, value]);
    const values = [...Object.entries({ mes: text, title, is_system: hidden }), ...extras].filter(([, value]) => value !== undefined);
    return {
        patch: Object.fromEntries(values.filter(([, value]) => value !== null)),
        unset: values.filter(([, value]) => value === null).map(([key]) => key),
    };
}

/**
 * @param {ChatContext} chat
 * @param {Actions['messages.add']} payload
 * @returns {Promise<Written>}
 */
export async function addMessages(chat, { after, before, how, greeting, draft, messages }) {
    const { store: { chats }, tree, session } = chat;
    const at = after === null ? null : (await chats.messageOf(tree, after))?.id;
    if (at === undefined) return { refused: NO_MESSAGE };
    if (messages.length === 0 && (before !== undefined || after !== null || !greeting)) return { refused: 'There is nothing to add.' };
    if (before !== undefined && messages.length > 1) return { refused: 'Only one message can be put before another.' };
    const { others, way } = before === undefined ? { others: 0, way: 'inPlace' } : await wayOf(chat, [before], how);
    if (way === null) return unasked(others);

    const contents = await Promise.all(messages.map(async message => storedForm(await contentOf(chat, message, at))));
    const sendKeys = messages.map(message => message.sendKey ?? null);
    const writer = await chat.writer();
    const actor = session.actor();
    if (draft && baseOf(draft.text, draft.changes) !== null) {
        const owner = await draftOwnerOf(chat, draft.owner);
        if (owner) chat.draftSent = { owner, text: draft.text, changes: draft.changes };
    }

    if (before !== undefined) {
        const one = { tree, before, content: contents[0], sendKey: sendKeys[0], actor, writer };
        if (way === 'beside') {
            const put = await chats.insertApart(one);
            return put.ok ? { outcome: { messages: put.put, others, done: true } } : refusedFor(put.reason);
        }
        const put = await chats.graftMessage({ ...one, after });
        return put.ok ? { outcome: { messages: [put.node_id], others, done: true } } : refusedFor(put.reason);
    }
    /** @type {string | undefined} */
    let first;
    if (after === null && greeting) {
        const shown = await greetingShown(chat, greeting);
        if (!shown) return refusedFor('no such greeting');
        chat.pendingFirstMessage = { messages: [shown], record: stored => { first = stored.node_id; } };
    }
    const added = after === null
        ? await appendUnderStart(chat, { contents, sendKeys, writer })
        : await chats.appendMessages({ tree, after, contents, sendKeys, actor, draftSent: chat.draftSent ?? null, writer });
    if (!added.ok) return refusedFor(added.reason);
    await filesSent(chat, contents);
    return { outcome: { messages: added.node_ids, ...(first === undefined ? {} : { greeting: first }) } };
}

/**
 * @param {ChatContext} chat
 * @param {Actions['messages.addSwipe']} payload
 * @returns {Promise<Written>}
 */
export async function addSwipe(chat, { beside, message }) {
    const { store: { chats }, tree, session } = chat;
    const of = 'message' in beside ? await chats.messageOf(tree, beside.message) : { parent: null };
    if (!of) return { refused: NO_MESSAGE };
    const [after] = of.parent === null ? [null] : await chats.externalIds([of.parent]);
    const content = storedForm(await contentOf(chat, message, of.parent));
    const added = await chats.appendMessages({ tree, after, contents: [content], actor: session.actor(), writer: await chat.writer(), passesOver: 'message' in beside ? [beside.message] : [] });
    return added.ok ? { outcome: { message: added.node_ids[0], ...(added.same?.length ? { same: true } : {}) } } : refusedFor(added.reason);
}

/**
 * @param {ChatContext} chat
 * @param {Actions['messages.edit']} payload
 * @param {{ ends?: boolean }} [beside] `ends`: as for `ChatEngine.editApart`
 * @returns {Promise<Written>} outcome: the messages not edited and why, and those that became one with another swipe
 */
export async function editMessages(chat, { edits, how }, { ends = false } = {}) {
    const { others, way } = await wayOf(
        chat,
        edits.map((edit) => edit.message),
        how,
    );
    if (way === null) return unasked(others);
    const { chats } = chat.store;
    const asked = {
        tree: chat.tree,
        actor: chat.session.actor(),
        writer: await chat.writer(),
        edits: edits.map(({ message, ...edit }) => ({ node_id: message, finished: true, ...patchOf(edit) })),
    };
    if (way === 'beside') {
        const put = await filesFollow(chat.store, asked, () => chats.editApart({ ...asked, ends }));
        return put.ok ? { outcome: { others, done: true, refused: [], merged: [] } } : refusedFor(put.reason);
    }
    const { rejected, sameTextSwipes } = await chats.editMessages(asked);
    const refused = rejected.map(({ node_id, reason }) => ({ message: node_id, reason: refusedFor(reason).refused }));
    if (refused.length === edits.length) return { refused: refused[0].reason };
    const merged = sameTextSwipes.map(({ node_id, same }) => ({
        message: node_id,
        into: 'node_id' in same ? { message: same.node_id } : { greeting: { speaker: same.speaker, id: same.greeting_id } },
    }));
    return { outcome: { others, done: true, refused, merged } };
}

/**
 * @param {ChatContext} chat
 * @param {Actions['messages.speaker']} payload
 * @returns {Promise<Written>}
 */
export async function setSpeaker(chat, { messages, speaker, how }) {
    const { others, way } = await wayOf(chat, messages, how);
    if (way === null) return unasked(others);
    const { store, tree, session } = chat;
    /** @type {Record<string, unknown>} */
    const patch = { speaker };
    if (speaker !== 'nobody' && speaker !== 'unknown') {
        if (!await areCharacters(store.lib, [speaker])) return { refused: NO_CHARACTER };
        patch.name = (await store.people.speakers([BigInt(speaker)])).get(BigInt(speaker))?.name ?? '';
    }
    const asked = {
        tree,
        actor: session.actor(),
        writer: await chat.writer(),
        edits: messages.map((message) => ({ node_id: message, patch, finished: true })),
    };
    const changed =
        way === 'beside'
            ? await filesFollow(store, asked, () => store.chats.editApart(asked))
            : await store.chats.editMessages(asked);
    const reason = 'rejected' in changed ? changed.rejected[0]?.reason : changed.ok ? undefined : changed.reason;
    return reason === undefined ? { outcome: { others, done: true } } : refusedFor(reason);
}

/**
 * @param {ChatContext} chat
 * @param {Actions['messages.delete']} payload
 * @param {(history: string) => Promise<void>} historyDeleted told when a start went with everything that followed it
 * @returns {Promise<Written>} outcome: what `bin.undoMessages` takes, with `others` and `done`
 */
export async function deleteMessages(chat, { message, what, last, how }, historyDeleted) {
    const { store, tree, session } = chat;
    const { chats } = store;
    const actor = session.actor();
    if (message === null && (what === 'swipes' || what === 'range'))
        return { refused: 'Nothing stands beside a start, or before it.' };
    const about = message !== null && what === 'swipes' ? await above(chat, message) : message;
    if (about === undefined) return { refused: NO_MESSAGE };
    const { others, way } = what === 'line' ? { others: 0, way: 'inPlace' } : await wayOf(chat, [about], how);
    if (way === null) return unasked(others);

    /** @type {import('./chat-engine.js').EditOutcome} */
    let deleted;
    if (way === 'beside') {
        deleted =
            what === 'range' && message !== null
                ? await chats.cutFromPath({ tree, first: message, last: last ?? message, actor })
                : await chats.cutEnd({ tree, node_id: message, isKept: what === 'below', actor });
    } else if (message === null) {
        if (what === 'line' && (await chats.hasFirstMessages(tree)))
            return { refused: 'Something follows this start.' };
        deleted =
            what === 'below'
                ? await chats.deleteBelow({ tree, node_id: null, actor })
                : await chats.deleteStart({ tree, actor });
        if (deleted.ok && what !== 'below') await historyDeleted(String(tree));
    } else {
        const one = { tree, node_id: message, actor };
        deleted = await {
            swipe: () => chats.deleteSubtree(one),
            swipes: () => chats.deleteSwipes(one),
            below: () => chats.deleteBelow(one),
            line: () => chats.deleteLine(one),
            range: () => chats.cutEverywhere({ tree, first: message, last: last ?? message, actor }),
        }[what]();
    }
    return deleted.ok
        ? { outcome: { others, done: true, binned: await binThing(store, deleted.item), cut: deleted.undo ?? null } }
        : refusedFor(deleted.reason);
}

/**
 * @param {ChatContext} chat
 * @param {string} message
 * @returns {Promise<string | null | undefined>} what it follows; null: the start; undefined: there is no such message
 */
async function above({ store: { chats }, tree }, message) {
    const stored = await chats.messageOf(tree, message);
    if (!stored || stored.parent === null) return stored?.parent;
    return (await chats.externalIds([stored.parent]))[0] ?? undefined;
}

/**
 * @param {ChatContext['store']} store
 * @param {import('./chat-engine.js').BinThing | null} item
 * @returns {Promise<import('@st/bin/protocol').Thing | null>} by the id the bin knows it by, which for a message is the
 *   store's own, not the `node_id` pages know it by
 */
async function binThing({ lib }, item) {
    if (item === null || 'entity' in item) return item;
    const [id] = await lib.store.chatQuery('ids', { space: SPACE.message, keys: [item.message] });
    return { message: String(id) };
}

/**
 * @param {ChatContext} chat
 * @param {Actions['messages.show']} payload
 * @returns {Promise<Written>}
 */
export async function showMessage({ store: { chats }, tree, session }, { to, side }) {
    const actor = session.actor();
    return said(side
        ? await chats.goBeside({ tree, of: greetingOrNode(to), side, actor })
        : await chats.goToMessage({ tree, to: greetingOrNode(to), actor }));
}

/**
 * @param {ChatContext} chat
 * @param {Actions['messages.useGreeting']} payload
 * @returns {Promise<Written>}
 */
export async function useGreeting({ store: { chats }, tree, session }, { greeting }) {
    const of = { card: BigInt(greeting.speaker), id: greeting.id };
    const used = await chats.useCardGreeting({ tree, greeting: of, actor: session.actor() });
    // Its only refusal: the history has no such greeting at its start, as its character isn't first there or the card
    // lost it. "That greeting is gone." would be said of a card that still has it.
    return used.ok ? {} : { refused: 'The tab can’t show this greeting.' };
}
