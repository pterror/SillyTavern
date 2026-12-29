/**
 * What pages do to histories (`packages/features/chats`).
 */
import { attachFile } from './attached-files.js';
import { bookmarkNameStyleDeletes } from './bookmark-name-styles.js';
import { MODE } from './chat-engine.js';
import { draftOwnerOf } from './chat-drafts.js';
import { NO_CHARACTER, NO_HISTORY, NO_MESSAGE, refusedFor, said } from './chat-refusals.js';
import { tabChat } from './chat-request.js';
import { scannedMessageCount, timedEffectChange } from './chat-timed-effects.js';
import { pointNamed } from './chats-reads.js';
import { NoSuchSpeaker, areCharacters } from './messages-as.js';
import { draftEdit, dropEdit, finishEdit, greetingText } from './message-edits.js';
import { addMessages, addSwipe, deleteMessages, editMessages, setSpeaker, showMessage, useGreeting } from './messages-changes.js';
import { beginAsked, changePoint, changedSaid, heldAsked } from './point-changes.js';
import { importMessages } from './chats-import.js';
import { readJson } from './json-entities.js';
import { BOOKMARK_FIELD, TYPE } from './library-codes.js';
import { changeState } from './state-changes.js';
import { redescribed } from './state-descriptions.js';
import { userStore } from './user-stores.js';
import { changeWaitingFiles } from './waiting-files.js';

/**
 * @typedef {import('@st/server-ui').ActionContext} ActionContext
 * @typedef {import('./chat-request.js').ChatContext} ChatContext
 * @typedef {import('@st/chats/server').Written} Written
 * @typedef {import('./point-changes.js').Person} Person
 */

/** @param {ActionContext} context */
const storeOf = ({ user }) => userStore(/** @type {any} */ (user.directories), user.handle);

const modeOf = (/** @type {boolean} */ follow) => (follow ? MODE.following : MODE.pinned);

/**
 * @param {{
 *   shows: (context: ActionContext, history: string) => void,
 *   historyDeleted: (user: import('@st/server-ui').User, history: string) => Promise<void>,
 * }} o `shows`: told which history the tab is in after it may have gone to another
 * @returns {import('@st/chats/server').Changes}
 */
export function chatChanges({ shows, historyDeleted }) {
    /**
     * @template {{ history: string }} P
     * @param {(chat: ChatContext, payload: P, context: ActionContext) => Promise<Written>} change
     * @returns {(context: ActionContext, payload: P) => Promise<Written>}
     */
    const inChat = change => async (context, payload) => {
        const chat = await tabChat(context, payload.history);
        if (!chat) return { refused: NO_HISTORY };
        try {
            return await change(chat, payload, context);
        } catch (error) {
            if (error instanceof NoSuchSpeaker) return { refused: NO_CHARACTER };
            throw error;
        }
    };
    /**
     * For changes that may leave the tab in another history.
     * @template P
     * @param {(context: ActionContext, payload: P) => Promise<Written>} change
     * @returns {(context: ActionContext, payload: P) => Promise<Written>}
     */
    const moving = change => async (context, payload) => {
        const written = await change(context, payload);
        if ('refused' in written) return written;
        const at = await (await storeOf(context)).chats.pointer(context.actsFor);
        if (at) shows(context, String(at.tree));
        return written;
    };

    return {
        chatStart: moving(beginAsked),

        chatOpen: moving(
            inChat(async ({ store: { chats }, tree, session }, { at, isEnd }) => {
                const actor = session.actor();
                return said(
                    at === undefined
                        ? await chats.goBackTo(tree, actor)
                        : await chats.goTo({ tree, node_id: at, actor, isEnd }),
                );
            }),
        ),

        chatHold: moving(
            inChat(async (chat, { set, unset, ...where }) => {
                const asked = await heldAsked(chat.store.lib, set, unset);
                return 'refused' in asked ? asked : changePoint(chat, where, () => asked);
            }),
        ),

        chatJoin: moving(
            inChat(async (chat, { character, muted, place, ...where }) => {
                if (!(await areCharacters(chat.store.lib, [character]))) return { refused: NO_CHARACTER };
                const id = BigInt(character);
                return changePoint(chat, where, (now) => {
                    const others = now.filter((person) => person.character !== id);
                    return { people: others.toSpliced(place ?? others.length, 0, { character: id, muted }) };
                });
            }),
        ),

        chatLeave: moving(
            inChat((chat, { character, ...where }) =>
                changePoint(chat, where, (now) => ({
                    people: now.filter((person) => String(person.character) !== character),
                })),
            ),
        ),

        chatArrange: moving(
            inChat((chat, { people, ...where }) => {
                const asked = new Map(people.map(({ character, muted }, place) => [character, { place, muted }]));
                const placeOf = (/** @type {Person} */ { character }) =>
                    asked.get(String(character))?.place ?? asked.size;
                // Whoever joined meanwhile stays, last; whoever left meanwhile doesn't come back.
                return changePoint(chat, where, (now) => ({
                    people: now
                        .map(({ character, order, muted }) => ({
                            character,
                            order,
                            muted: asked.get(String(character))?.muted ?? muted,
                        }))
                        .sort((a, b) => placeOf(a) - placeOf(b)),
                }));
            }),
        ),

        chatTimedEffect: moving(
            inChat(async (chat, { entry, effect, active, ...where }) => {
                const { lib, chats } = chat.store;
                const point = await pointNamed(chat, where.at);
                if (!point) return { refused: NO_MESSAGE };
                const line =
                    point.at === null ? [] : await lib.store.chatQuery('path', { tree: chat.tree, at: point.at });
                const start = scannedMessageCount((await chats.sent(chat.tree, line)).messages);
                const change = await timedEffectChange(lib, { entry: BigInt(entry), effect, active, start });
                if (!change) return { refused: `That entry has no ${effect}.` };
                return changePoint(chat, where, () =>
                    change.value === undefined ? { unset: [change.key] } : { set: { [change.key]: change.value } },
                );
            }),
        ),

        stateDescribe: moving(
            inChat(async (chat, { at, how, name, picture, favorite, tags }) => {
                const point = await pointNamed(chat, at);
                if (!point) return { refused: NO_MESSAGE };
                return changedSaid(
                    await changeState(chat.store, {
                        ...point,
                        how,
                        actor: chat.session.actor(),
                        describe: (now) => redescribed(now, { name, picture, favorite, tags }),
                    }),
                );
            }),
        ),

        chatBookmark: inChat(async ({ store: { chats }, tree, session }, { message, name = null, follow }) => {
            const made = await chats.createBookmark({
                tree,
                node_id: message,
                name,
                mode: modeOf(follow),
                actor: session.actor(),
            });
            return made.ok
                ? { outcome: { bookmark: String(made.bookmark), name: made.name } }
                : refusedFor(made.reason);
        }),

        chatChangeBookmark: inChat(async ({ store: { chats }, tree }, { bookmark, name, follow }) =>
            said(
                await chats.changeBookmark({
                    tree,
                    bookmark,
                    change: { name, ...(follow === undefined ? {} : { mode: modeOf(follow) }) },
                }),
            ),
        ),

        chatDeleteBookmark: inChat(async ({ store: { chats, lib }, tree }, { bookmark, onlyBare }) => {
            const was = await chats.bookmarkOf(tree, bookmark);
            if (!was) return refusedFor('unknown bookmark');
            if (onlyBare) {
                const settings = await readJson(lib, TYPE.bookmarkSettings, String(tree), `${BOOKMARK_FIELD}${was.id}`);
                const looks = await bookmarkNameStyleDeletes(chats.store, [was.id]);
                if (settings !== null || looks.length > 0) return { refused: 'This bookmark has settings or a name look, which would go with it.' };
            }
            const done = await chats.changeBookmark({ tree, bookmark, change: { delete: true } });
            if (!done.ok) return refusedFor(done.reason);
            const [message] = was.at === null ? [null] : await chats.externalIds([was.at]);
            return { outcome: { message, name: was.name, follow: was.mode === MODE.following } };
        }),

        chatDraft: inChat(async (chat, { owner: named, text, changes }) => {
            const owner = await draftOwnerOf(chat, named);
            if (!owner) return { refused: 'What this was typed under is gone.' };
            const draft = await chat.store.chats.saveDraft({ tree: chat.tree, owner, save: { text, changes }, actor: chat.session.actor() });
            return draft === null ? { refused: 'The changes don’t fit the text.' } : { outcome: { text: draft } };
        }),

        chatWaitingFiles: inChat(async (chat, { owner, add, remove }) => {
            if (!await draftOwnerOf(chat, owner)) return { refused: 'What this was attached under is gone.' };
            await changeWaitingFiles(chat.store.lib, chat.tree, owner, { add, remove });
            return {};
        }),

        chatAttach: inChat(attachFile),

        chatImport: importMessages,

        chatStep: moving(async (context, { back }) =>
            said(await (await storeOf(context)).chats.step({ back, actor: { user: context.user.handle, session: context.actsFor } }))),

        messageAdd: moving(inChat(addMessages)),
        messageAddSwipe: moving(inChat(addSwipe)),
        messageEdit: inChat(editMessages),
        messageDraftEdit: inChat(draftEdit),
        messageFinishEdit: inChat(finishEdit),
        messageGreetingText: inChat(greetingText),
        messageDropEdit: inChat(dropEdit),
        messageSpeaker: inChat(setSpeaker),
        messageDelete: inChat((chat, payload, { user }) =>
            deleteMessages(chat, payload, (history) => historyDeleted(user, history)),
        ),
        messageShow: moving(inChat(showMessage)),
        messageUseGreeting: moving(inChat(useGreeting)),
    };
}
