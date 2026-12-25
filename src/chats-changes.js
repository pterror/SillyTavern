/**
 * What pages do to chats (`packages/features/chats`).
 */
import { draftOwnerOf } from './chat-drafts.js';
import { NO_CHARACTER, NO_CHAT, NO_MESSAGE, refusedFor, said } from './chat-refusals.js';
import { tabChat } from './chat-request.js';
import { scannedMessageCount, timedEffectChange } from './chat-timed-effects.js';
import { pointNamed } from './chats-reads.js';
import { basedOn } from './entity-values.js';
import { FIELD, HISTORY_PICTURE_FIELD } from './library-codes.js';
import { NoSuchSpeaker, areCharacters } from './messages-as.js';
import { addMessages, addSwipe, deleteMessages, editMessages, setSpeaker, showMessage } from './messages-changes.js';
import { begin, changePoint, heldAsked } from './point-changes.js';
import { userStore } from './user-stores.js';

/**
 * @typedef {import('@st/server-ui').ViewContext} ViewContext
 * @typedef {import('./chat-request.js').ChatContext} ChatContext
 * @typedef {import('@st/chats/server').Written} Written
 * @typedef {import('./point-changes.js').Person} Person
 */

/** @param {ViewContext} context */
const storeOf = ({ user }) => userStore(/** @type {any} */ (user.directories), user.handle);

/**
 * Goes to where the tab was last in the chat, else to where it was used last.
 * @param {ChatContext} chat
 * @param {string} actsFor
 * @returns {Promise<{ ok: boolean, reason?: string }>}
 */
async function goBackTo({ store: { chats }, tree, session }, actsFor) {
    if ((await chats.pointer(actsFor))?.tree === tree) return { ok: true };
    const actor = session.actor();
    const lands = await chats.landingOf(tree, actor);
    if (lands !== null) return chats.goTo({ tree, node_id: lands, actor });
    const ids = await chats.knownActorIds(actor);
    const chosen = await chats.cardChoice(tree, ids);
    return chats.chooseCardGreeting({ tree, greeting: chosen && { card: chosen.card, id: chosen.id }, epoch: chosen?.epoch ?? 0, actor });
}

/**
 * @param {ChatContext} chat
 * @param {import('@st/chats/protocol').Actions['chats.describe']} payload
 * @returns {Promise<Written>}
 */
async function describe({ store: { lib }, tree }, { name, picture, favorite }) {
    if (favorite !== undefined) await lib.setFav(tree, favorite);
    /** @type {[number, string | null | undefined][]} */
    const asked = [[FIELD.name, name], [HISTORY_PICTURE_FIELD, picture]];
    const texts = asked.filter(([, text]) => text !== undefined);
    if (!texts.length) return {};
    await lib.inLane(tree, async () => {
        const [stored] = await lib.entities([tree], { fields: texts.map(([field]) => field), lists: [] });
        const has = new Set(stored?.values.map((/** @type {{ field: unknown }} */ value) => value.field));
        const records = texts.flatMap(([field, text]) => {
            if (typeof text === 'string') return [{ kind: 'textValue', entity: tree, field, text }];
            return has.has(field) ? [{ kind: 'valueDelete', entity: tree, field }] : [];
        });
        if (records.length) await lib.store.commit(basedOn(stored, records));
    });
    return {};
}

/**
 * @param {{
 *   shows: (context: ViewContext, history: string) => void,
 *   historyDeleted: (user: import('@st/server-ui').User, history: string) => Promise<void>,
 * }} o `shows`: told which chat the tab is in after it may have gone to another
 * @returns {import('@st/chats/server').Changes}
 */
export function chatChanges({ shows, historyDeleted }) {
    /**
     * @template {{ history: string }} P
     * @param {(chat: ChatContext, payload: P, context: ViewContext) => Promise<Written>} change
     * @returns {(context: ViewContext, payload: P) => Promise<Written>}
     */
    const inChat = change => async (context, payload) => {
        const chat = await tabChat(context, payload.history);
        if (!chat) return { refused: NO_CHAT };
        try {
            return await change(chat, payload, context);
        } catch (error) {
            if (error instanceof NoSuchSpeaker) return { refused: NO_CHARACTER };
            throw error;
        }
    };
    /**
     * For changes that may leave the tab in another chat.
     * @template P
     * @param {(context: ViewContext, payload: P) => Promise<Written>} change
     * @returns {(context: ViewContext, payload: P) => Promise<Written>}
     */
    const moving = change => async (context, payload) => {
        const written = await change(context, payload);
        if ('refused' in written) return written;
        const at = await (await storeOf(context)).chats.pointer(context.actsFor);
        if (at) shows(context, String(at.tree));
        return written;
    };

    return {
        chatStart: moving(async (context, { people, hold }) => {
            const { lib } = await storeOf(context);
            if (!await areCharacters(lib, people.map(person => person.character))) return { refused: NO_CHARACTER };
            const asked = await heldAsked(lib, hold);
            if ('refused' in asked) return asked;
            const chosen = new Map(people.map(({ character, muted }) => [character, { character: BigInt(character), muted }]));
            return begin(context, { people: [...chosen.values()], set: asked.set });
        }),

        chatOpen: moving(inChat(async (chat, { at }, { actsFor }) => said(at === undefined
            ? await goBackTo(chat, actsFor)
            : await chat.store.chats.goTo({ tree: chat.tree, node_id: at, actor: chat.session.actor() })))),

        chatHold: moving(inChat(async (chat, { at, set, unset }, context) => {
            const asked = await heldAsked(chat.store.lib, set, unset);
            return 'refused' in asked ? asked : changePoint(chat, context, at, () => asked);
        })),

        chatJoin: moving(inChat(async (chat, { at, character, muted }, context) => {
            if (!await areCharacters(chat.store.lib, [character])) return { refused: NO_CHARACTER };
            const id = BigInt(character);
            return changePoint(chat, context, at, now => ({ people: [...now.filter(person => person.character !== id), { character: id, muted }] }));
        })),

        chatLeave: moving(inChat((chat, { at, character }, context) =>
            changePoint(chat, context, at, now => ({ people: now.filter(person => String(person.character) !== character) })))),

        chatArrange: moving(inChat((chat, { at, people }, context) => {
            const asked = new Map(people.map(({ character, muted }, place) => [character, { place, muted }]));
            const placeOf = (/** @type {Person} */ { character }) => asked.get(String(character))?.place ?? asked.size;
            // Whoever joined meanwhile stays, last; whoever left meanwhile doesn't come back.
            return changePoint(chat, context, at, now => ({
                people: now.map(({ character, muted }) => ({ character, muted: asked.get(String(character))?.muted ?? muted })).sort((a, b) => placeOf(a) - placeOf(b)),
            }));
        })),

        chatTimedEffect: moving(inChat(async (chat, { at, entry, effect, active }, context) => {
            const { lib, chats } = chat.store;
            const point = await pointNamed(chat, at);
            if (!point) return { refused: NO_MESSAGE };
            const line = point.at === null ? [] : await lib.store.chatQuery('path', { tree: chat.tree, at: point.at });
            const start = scannedMessageCount((await chats.sent(chat.tree, line)).messages);
            const change = await timedEffectChange(lib, { entry: BigInt(entry), effect, active, start });
            if (!change) return { refused: `That entry has no ${effect}.` };
            return changePoint(chat, context, at, () => (change.value === undefined ? { unset: [change.key] } : { set: { [change.key]: change.value } }));
        })),

        chatDescribe: inChat(describe),

        chatDelete: inChat(async ({ store: { chats }, tree, session }, _, { user }) => {
            const deleted = await chats.deleteTree({ tree, actor: session.actor() });
            if (!deleted.ok) return refusedFor(deleted.reason);
            await historyDeleted(user, String(tree));
            return { outcome: { binned: deleted.item } };
        }),

        chatBookmark: inChat(async ({ store: { chats }, tree, session }, { message, name = null }) => {
            const made = await chats.createBookmark({ tree, node_id: message, name, numbered: 'Bookmark', actor: session.actor() });
            return made.ok ? { outcome: { bookmark: String(made.bookmark), name: made.name } } : refusedFor(made.reason);
        }),

        chatRenameBookmark: inChat(async ({ store: { chats }, tree }, { bookmark, name }) =>
            said(await chats.changeBookmark({ tree, bookmark, change: { name } }))),

        chatDeleteBookmark: inChat(async ({ store: { chats }, tree }, { bookmark }) =>
            said(await chats.changeBookmark({ tree, bookmark, change: { delete: true } }))),

        chatDraft: inChat(async (chat, { owner: named, text, changes }) => {
            const owner = await draftOwnerOf(chat, named);
            if (!owner) return { refused: 'What this was typed under is gone.' };
            const draft = await chat.store.chats.saveDraft({ tree: chat.tree, owner, save: { text, changes }, actor: chat.session.actor() });
            return draft === null ? { refused: 'The changes don’t fit the text.' } : { outcome: { text: draft } };
        }),

        chatStep: moving(async (context, { back }) =>
            said(await (await storeOf(context)).chats.step({ back, actor: { user: context.user.handle, session: context.actsFor } }))),

        messageAdd: moving(inChat(addMessages)),
        messageAddSwipe: moving(inChat(addSwipe)),
        messageEdit: inChat(editMessages),
        messageSpeaker: inChat(setSpeaker),
        messageDelete: inChat(deleteMessages),
        messageShow: moving(inChat(showMessage)),
    };
}
