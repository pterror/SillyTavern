import { CHAT_LINKS_EVENT } from './chat-links.js';
import { draftFrames } from './chat-drafts.js';
import { greetingEditOwner } from './first-message-state.js';
import { TAG_USES_FIELD, TYPE } from './library-codes.js';
import { countedFirstMessageState, MESSAGE_COUNTS_EVENT } from './message-count-service.js';
import { savedViewsEvents } from './saved-views.js';
import { debounce } from './util.js';
import { reading } from '../engine/reads.js';

const STATE_KINDS = new Set(['stateChange', 'stateUnset']);

/**
 * What the old page is told about changes; new pages follow their views instead. Each notice has a `type`; `{}` means
 * the library changed.
 * @param {object} o
 * @param {import('./user-stores.js').UserStore} o.store
 * @param {any} o.directories
 * @param {string} o.home the window's home session
 * @param {(notice: object) => void} o.send
 * @returns {Promise<{ follow(session: string): void, close(): void }>} `follow`: sets the session whose chat the old
 *   page shows, `home` at first
 */
export async function startNotices({ store, directories, home, send }) {
    const { lib, chats } = store;
    const chat = await chatNotices({ store, directories, home, send });

    const changed = debounce(() => send({}), 500, 2000);
    const groupsChanged = debounce(() => send({ type: 'groups-changed' }), 500, 2000);
    const tagsChanged = debounce(() => send({ type: 'tags-changed' }), 500, 2000);
    const viewsChanged = debounce(() => send({ type: 'views-changed' }), 200, 1000);

    let entityEnd = await lib.changesEnd();
    let assignmentEnd = (await lib.tags.entityChangesEnd()).seq;
    let tagEnd = await lib.tags.changesSeq();
    const onCommit = (/** @type {any[]} */ records) => reading(async () => {
        try {
            const nextEntity = await lib.changesEnd();
            const nextAssignment = (await lib.tags.entityChangesEnd()).seq;
            const nextTag = await lib.tags.changesSeq();
            if (nextEntity !== entityEnd && await lib.feedChanged(entityEnd, nextEntity)) changed();
            if (nextAssignment !== assignmentEnd || records.some(r => r.kind === 'entityCreate' && r.type === TYPE.group)) groupsChanged();
            if (nextTag !== tagEnd) tagsChanged();
            // A switched use changes no tag feed; the tabs showing that character reread its uses.
            const switched = [...new Set(records.flatMap(r => (r.field === TAG_USES_FIELD ? [r.entity] : [])))];
            if (switched.length > 0) {
                const ids = (await lib.store.libraryKeys(switched)).flatMap((/** @type {any} */ k) => (k?.type === TYPE.character ? [k.key] : []));
                if (ids.length > 0) send({ type: 'tag-uses', ids });
            }
            entityEnd = nextEntity;
            assignmentEnd = nextAssignment;
            tagEnd = nextTag;
            chat.told(records);
        } catch (err) {
            console.error('[notices] failed to send change:', err);
        }
    });
    let greetingChain = Promise.resolve();
    const onGreetingEdited = (/** @type {any} */ event) => {
        greetingChain = greetingChain.then(() => reading(async () => {
            try {
                let firstMessage;
                const here = await chats.pointer(chat.session());
                if (here && (here.tree === event.card || (await store.people.members(here.tree)).some(member => member.id === event.card))) {
                    firstMessage = { owner: await greetingEditOwner(store, here.tree), revision: event.revision };
                }
                send({ type: 'greeting-edit', avatar: event.avatar, edit: event.edit, base_revision: event.base_revision, revision: event.revision, greeting_edit: firstMessage });
            } catch (error) {
                console.error('[notices] failed to send the greeting edit:', error);
            }
        }));
    };
    const onTagChanges = () => tagsChanged();
    const onMessageCounts = (/** @type {object[]} */ counts) => send({ type: 'message-counts', counts });
    const onChatLinks = (/** @type {{ session: string, links: object }} */ pushed) => {
        if (pushed.session === chat.session()) send({ type: 'chat-links', links: pushed.links });
    };
    const onTagOrderSettled = () => send({ type: 'tag-order-settled' });
    const onTagMoveFailed = (/** @type {object} */ payload, /** @type {{ delivered?: boolean }} */ ack) => {
        send({ type: 'tag-move-failed', ...payload });
        if (ack) ack.delivered = true;
    };
    const onViewsChanged = (/** @type {string} */ handle) => {
        if (handle === store.handle) viewsChanged();
    };

    /** @type {[{ on: Function, off: Function }, string, Function][]} */
    const listeners = [
        [store.events, 'commit', onCommit],
        [store.events, 'greeting-edited', onGreetingEdited],
        [store.events, MESSAGE_COUNTS_EVENT, onMessageCounts],
        [store.events, CHAT_LINKS_EVENT, onChatLinks],
        [lib.tags, 'tag-changes', onTagChanges],
        [lib.tags, 'tag-order-settled', onTagOrderSettled],
        [lib.tags, 'tag-move-failed', onTagMoveFailed],
        [savedViewsEvents, 'changed', onViewsChanged],
    ];
    for (const [emitter, event, listener] of listeners) emitter.on(event, listener);
    return {
        follow: chat.follow,
        close() {
            for (const [emitter, event, listener] of listeners) emitter.off(event, listener);
            for (const each of [changed, groupsChanged, tagsChanged, viewsChanged]) each.cancel();
        },
    };
}

/**
 * Notices about the chat the old page shows: its state and first message changed elsewhere, and drafts.
 * @param {Parameters<typeof startNotices>[0]} o
 */
async function chatNotices({ store, directories, home, send }) {
    const { chats } = store;
    let session = home;
    const ownerOf = async (/** @type {bigint} */ tree) => {
        const [key] = await store.lib.store.libraryKeys([tree]);
        if (!key) return null;
        return key.type === TYPE.group ? { group: key.key } : { avatar: key.key };
    };
    /** @type {bigint | null} */
    let sid = null;
    /** @type {{ chatAt: string, hash: number } | null} */
    let statePushed = null;
    const pushState = async (/** @type {any[]} */ records) => {
        const changes = records.filter(r => STATE_KINDS.has(r.kind));
        if (!changes.length) return;
        sid ??= await chats.sessionId(session);
        const theirs = changes.filter(r => r.session !== sid);
        if (!theirs.length) return;
        const here = await chats.pointer(session);
        if (here === null) return;
        let touched = false;
        for (const r of theirs) {
            const where = await chats.stateChangeTarget(r);
            if (where !== null && (where.tree === null || where.tree === here.tree)) {
                touched = true;
                break;
            }
        }
        if (!touched) return;
        const chatState = await chats.stateAt({ tree: here.tree, at: here.at, session });
        if (chatState === null || !('state' in chatState)) return;
        const chatAt = `${here.tree}:${here.at ?? ''}`;
        if (statePushed?.chatAt === chatAt && statePushed.hash === chatState.hash) return;
        const tree = await ownerOf(here.tree);
        if (!tree) return;
        statePushed = { chatAt, hash: chatState.hash };
        send({ type: 'state', tree, at: here.at, state: chatState.state });
    };
    /** @type {{ tree: bigint, json: string } | null} */
    let firstMessagePushed = null;
    const pushFirstMessage = async (/** @type {any[]} */ records) => {
        if (/** @type {any} */ (records).greetingEdit) return;
        const here = await chats.pointer(session);
        if (here === null) return;
        const owner = await ownerOf(here.tree);
        if (!owner) return;
        const cards = 'group' in owner ? [here.tree, ...(await store.people.members(here.tree)).map(m => m.id)] : [here.tree];
        if (!records.some(r => cards.includes(r.entity))) return;
        const named = 'group' in owner ? { group_id: owner.group } : { avatar: owner.avatar };
        const state = await countedFirstMessageState(directories, { store, tree: here.tree, actor: { user: store.handle, session }, owner: 'group' in owner ? { groupId: owner.group } : { avatar: owner.avatar } });
        const json = JSON.stringify(state);
        if (firstMessagePushed?.tree === here.tree && firstMessagePushed.json === json) return;
        firstMessagePushed = { tree: here.tree, json };
        send({ type: 'first-message-state', ...named, ...state });
    };
    const pushDrafts = async (/** @type {any[]} */ records) => {
        if (!records.some(r => r.kind === 'draftValue' || r.kind === 'draftEdit')) return;
        for (const frame of await draftFrames(store, records)) send(frame);
    };
    let chain = Promise.resolve();
    return {
        session: () => session,
        follow(/** @type {string} */ next) {
            if (next === session) return;
            session = next;
            sid = null;
            statePushed = null;
            firstMessagePushed = null;
        },
        told(/** @type {any[]} */ records) {
            for (const push of [pushState, pushFirstMessage, pushDrafts]) {
                chain = chain.then(() => push(records)).catch(error => console.error('[notices] failed to send a chat change:', error));
            }
        },
    };
}
