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
import { filesSent } from './waiting-files.js';

/**
 * @typedef {import('@st/server-ui').ViewContext} ViewContext
 * @typedef {import('./chat-request.js').ChatContext} ChatContext
 * @typedef {import('@st/chats/server').Written} Written
 * @typedef {import('@st/chats/protocol').Actions} Actions
 */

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
export async function addMessages(chat, { after, before, greeting, draft, messages }) {
    const { store: { chats }, tree, session } = chat;
    const at = after === null ? null : (await chats.messageOf(tree, after))?.id;
    if (at === undefined) return { refused: NO_MESSAGE };
    if (messages.length === 0 && !(after === null && greeting)) return { refused: 'There is nothing to add.' };
    if (before !== undefined && (after === null || messages.length > 1)) return { refused: 'Only one message can be put between two others.' };

    const contents = await Promise.all(messages.map(async message => storedForm(await contentOf(chat, message, at))));
    const sendKeys = messages.map(message => message.sendKey ?? null);
    const writer = await chat.writer();
    const actor = session.actor();
    if (draft && baseOf(draft.text, draft.changes) !== null) {
        const owner = await draftOwnerOf(chat, draft.owner);
        if (owner) chat.draftSent = { owner, text: draft.text, changes: draft.changes };
    }

    if (before !== undefined) {
        const put = await chats.graftMessage({ tree, after, before, content: contents[0], sendKey: sendKeys[0], actor, writer });
        return put.ok ? { outcome: { messages: [put.node_id] } } : refusedFor(put.reason);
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
    const added = await chats.appendMessages({ tree, after, contents: [content], actor: session.actor(), writer: await chat.writer() });
    return added.ok ? { outcome: { message: added.node_ids[0] } } : refusedFor(added.reason);
}

/**
 * @param {ChatContext} chat
 * @param {Actions['messages.edit']} payload
 * @returns {Promise<Written>} outcome: the messages not edited and why, and those that became one with another swipe
 */
export async function editMessages(chat, { edits, finished }) {
    const { rejected, sameTextSwipes } = await chat.store.chats.editMessages({
        tree: chat.tree, actor: chat.session.actor(), writer: await chat.writer(),
        edits: edits.map(({ message, ...edit }) => ({ node_id: message, finished, ...patchOf(edit) })),
    });
    const refused = rejected.map(({ node_id, reason }) => ({ message: node_id, reason: refusedFor(reason).refused }));
    if (refused.length === edits.length) return { refused: refused[0].reason };
    const merged = sameTextSwipes.map(({ node_id, same }) => ({
        message: node_id,
        into: 'node_id' in same ? { message: same.node_id } : { greeting: { speaker: same.speaker, id: same.greeting_id } },
    }));
    return { outcome: { refused, merged } };
}

/**
 * @param {ChatContext} chat
 * @param {Actions['messages.speaker']} payload
 * @returns {Promise<Written>}
 */
export async function setSpeaker(chat, { messages, speaker }) {
    const { store, tree, session } = chat;
    /** @type {Record<string, unknown>} */
    const patch = { speaker };
    if (speaker !== 'nobody' && speaker !== 'unknown') {
        if (!await areCharacters(store.lib, [speaker])) return { refused: NO_CHARACTER };
        patch.name = (await store.people.speakers([BigInt(speaker)])).get(BigInt(speaker))?.name ?? '';
    }
    const { rejected } = await store.chats.editMessages({
        tree, actor: session.actor(), writer: await chat.writer(),
        edits: messages.map(message => ({ node_id: message, patch, finished: true })),
    });
    return rejected.length ? refusedFor(rejected[0].reason) : {};
}

/**
 * @param {ChatContext} chat
 * @param {Actions['messages.delete']} payload
 * @returns {Promise<Written>} outcome: what `bin.undoMessages` takes
 */
export async function deleteMessages({ store, tree, session }, { message, what, last = message }) {
    const { chats } = store;
    const actor = session.actor();
    const one = { tree, node_id: message, actor };
    const several = { tree, first: message, last, actor };
    const deleted = await {
        swipe: () => chats.deleteSubtree(one),
        swipes: () => chats.deleteSwipes(one),
        below: () => chats.deleteBelow(one),
        line: () => chats.deleteLine(one),
        range: () => chats.cutFromPath(several),
        everywhere: () => chats.cutEverywhere(several),
    }[what]();
    return deleted.ok
        ? { outcome: { binned: await binThing(store, deleted.item), cut: deleted.undo ?? null } }
        : refusedFor(deleted.reason);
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
