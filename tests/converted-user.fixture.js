/* global BigInt */
import fs from 'node:fs';
import path from 'node:path';

import { USER_DIRECTORY_TEMPLATE } from '../src/constants.js';
import { testTmpdir } from './util/temp-run-root.js';

/**
 * @param {string} prefix
 * @returns {Promise<Awaited<ReturnType<typeof emptyUser>>>}
 */
export async function convertedUser(prefix) {
    const user = await emptyUser(prefix);
    await (await import('./standard-user.fixture.js')).buildStandardUser(user);
    return user;
}

/**
 * @param {string} prefix
 * @param {typeof import('../src/user-stores.js')} [stores]
 * @returns {Promise<{ dataRoot: string, root: string, directories: any, user: { directories: any, profile: { handle: string } }, store: import('../src/user-stores.js').UserStore, close: () => Promise<void> }>}
 */
export async function emptyUser(prefix, stores) {
    const engine = (await import('../engine/load.js')).loadEngine().binding;
    stores ??= await import('../src/user-stores.js');
    stores.setStoreEngine(() => engine);
    const dataRoot = fs.mkdtempSync(path.join(testTmpdir(), prefix));
    const root = path.join(dataRoot, 'u');
    /** @type {any} */
    const directories = { root };
    for (const [k, v] of Object.entries(USER_DIRECTORY_TEMPLATE)) directories[k] = path.join(root, /** @type {string} */ (v));
    for (const d of Object.values(directories)) fs.mkdirSync(d, { recursive: true });
    const store = await stores.userStore(directories, 'u');
    return {
        dataRoot, root, directories, store,
        user: { directories, profile: { handle: 'u' } },
        close: async () => {
            await stores.closeUserStores();
            fs.rmSync(dataRoot, { recursive: true, force: true });
        },
    };
}

/**
 * @param {{ directories: any, store: import('../src/user-stores.js').UserStore }} user
 * @param {string} avatar
 * @param {string} cardJson
 * @param {Buffer} png
 * @returns {Promise<bigint>} the character
 */
export async function writeLibraryCard({ directories, store }, avatar, cardJson, png) {
    fs.writeFileSync(path.join(directories.characters, avatar), png);
    return (await store.lib.writeCard({ avatar }, cardJson)).id;
}

/**
 * @param {{ directories: any, store: import('../src/user-stores.js').UserStore }} user
 * @param {string} avatar
 * @param {string} cardJson
 * @param {Buffer} png
 */
export async function writeCardWithImage({ directories, store }, avatar, cardJson, png) {
    const { avatarImage, writeWithAvatar } = await import('../src/character-avatars.js');
    const stored = avatarImage(png);
    return writeWithAvatar(store.lib, directories, avatar, stored, () => store.lib.writeCard({ avatar }, cardJson, {
        avatarIdentityHash: stored.avatarIdentityHash,
    }));
}

/**
 * Who is present in a chat, by avatar.
 * `tree`: their history, where it isn't the one `treeOf` starts
 * @typedef {{ avatar?: string, avatars?: string[], tree?: string }} People
 */

/**
 * @param {import('../src/user-stores.js').UserStore} store
 * @param {People} people
 * @returns {Promise<{ character: bigint }[]>}
 */
async function peopleOf(store, { avatar, avatars = avatar === undefined ? [] : [avatar] }) {
    const { TYPE } = await import('../src/library-codes.js');
    const ids = await store.lib.ids(TYPE.character, avatars);
    return ids.map((id, i) => {
        if (id === null) throw new Error(`no character ${avatars[i]}`);
        return { character: id };
    });
}

/** @type {WeakMap<object, Map<string, bigint>>} */
const started = new WeakMap();

/**
 * @param {import('../src/user-stores.js').UserStore} store
 * @param {People} people
 * @returns {Promise<bigint>} the one history that began with them, whatever its start holds by now
 */
export async function treeOf(store, people) {
    if (people.tree !== undefined) return BigInt(people.tree);
    let histories = started.get(store);
    if (!histories) started.set(store, histories = new Map());
    const key = JSON.stringify(people.avatars ?? [people.avatar]);
    const known = histories.get(key);
    if (known !== undefined) return known;
    const { tree } = await store.chats.start({ people: await peopleOf(store, people), actor: { user: 'u', session: null } });
    histories.set(key, tree);
    return tree;
}

/**
 * Messages that name no speaker, with one: the character present with their name, nobody for the user's.
 * @param {import('../src/user-stores.js').UserStore} store
 * @param {People} people
 * @param {Record<string, any>[]} contents
 * @returns {Promise<Record<string, any>[]>}
 */
export async function spoken(store, people, contents) {
    const speakers = await store.people.speakers((await peopleOf(store, people)).map(({ character }) => character));
    const byName = new Map([...speakers].map(([id, { name }]) => [name, String(id)]));
    const [only] = speakers.size === 1 ? speakers.keys() : [];
    const speakerOf = (/** @type {Record<string, any>} */ { is_user, name }) => (is_user ? 'nobody' : byName.get(name) ?? String(only ?? 'unknown'));
    return contents.map(content => ({ speaker: speakerOf(content), ...content }));
}

/**
 * @param {import('../src/user-stores.js').UserStore} store
 * @param {People} people
 * @param {string | null} after
 * @param {Record<string, any>[]} contents
 * @param {{ session?: string }} [o]
 * @returns {Promise<string[]>}
 */
export async function seedMessages(store, people, after, contents, { session } = {}) {
    const { newSessionKey } = await import('../src/chat-engine.js');
    const made = await store.chats.appendMessages({
        tree: await treeOf(store, people), after, contents: await spoken(store, people, contents),
        actor: { user: 'u', session: session ?? newSessionKey() },
    });
    if (!made.ok) throw new Error(made.reason);
    return made.node_ids;
}

/**
 * @param {{ directories: any, store: import('../src/user-stores.js').UserStore }} user
 * @param {People} people
 * @param {string} session
 * @returns {Promise<import('../src/chat-request.js').ChatContext>} as a tab with that session sees it
 */
export async function chatContextOf({ directories, store }, people, session) {
    const { tabChat } = await import('../src/chat-request.js');
    const chat = await tabChat({ user: { handle: 'u', directories }, session, actsFor: session, device: null, chat: null }, String(await treeOf(store, people)));
    if (!chat) throw new Error('no such history');
    return chat;
}

/**
 * @param {import('../src/user-stores.js').UserStore} store
 * @param {People} people
 * @param {string} name
 * @param {Record<string, any>[]} messages
 * @param {{ session: string, set?: Record<string, unknown> }} o `set`: what the end holds
 * @returns {Promise<string[]>}
 */
export async function namedChat(store, people, name, messages, { session, set = {} }) {
    const tree = await treeOf(store, people);
    const actor = { user: 'u', session };
    const line = (await spoken(store, people, messages)).map((content) => ({ contents: [content], selected: 0 }));
    const imported = await store.chats.importLine({ tree, name, messages: line, actor });
    if (!imported.ok) throw new Error(imported.reason);
    const at = imported.node_ids.at(-1) ?? null;
    await store.chats.hold({ tree, at, set, actor });
    await store.chats.goTo({ tree, node_id: at, actor });
    return imported.node_ids;
}

/**
 * Messages from the root to the message bookmark `name` points at; `[]` for a bookmark at no message, undefined if
 * there is no such bookmark.
 * @param {import('../src/user-stores.js').UserStore} store
 * @param {People} people
 * @param {string} name
 * @returns {Promise<Record<string, any>[] | undefined>}
 */
export async function chatNamed(store, people, name) {
    const tree = await treeOf(store, people);
    const [b] = await store.chats.store.chatQuery('bookmarksNamed', { tree, name });
    if (b === undefined) return undefined;
    const [mark] = await store.chats.store.chatQuery('bookmarks', { ids: [b] });
    if (!mark) return undefined;
    const [at] = mark.at === null ? [null] : await store.chats.externalIds([mark.at]);
    return at === null ? [] : (await store.chats.load({ tree, at }))?.messages ?? [];
}

/**
 * @param {import('../src/user-stores.js').UserStore} store
 * @param {People} people
 * @param {string} session
 * @returns {Promise<Record<string, any>[]>}
 */
export async function sessionPath(store, people, session) {
    const tree = await treeOf(store, people);
    const p = await store.chats.pointer(session);
    if (!p || p.tree !== tree) return [];
    return (await store.chats.load({ tree, at: p.at }))?.messages ?? [];
}

/**
 * @param {import('../src/user-stores.js').UserStore} store
 * @param {People} people
 * @param {string} nodeId
 * @returns {Promise<{ node_id: string, mes: unknown }[]>}
 */
export async function repliesOf(store, people, nodeId) {
    const tree = await treeOf(store, people);
    const [id] = await store.chats.messageIds([nodeId]);
    if (id === null) return [];
    const { ids } = await store.chats.store.chatQuery('children', { tree, parent: id, limit: 500 });
    const out = [];
    for (const external of await store.chats.externalIds(ids)) {
        if (external === null) continue;
        const loadedChat = await store.chats.load({ tree, at: external });
        out.push({ node_id: external, mes: loadedChat?.messages[loadedChat.messages.length - 1]?.mes });
    }
    return out;
}

const branches = new WeakMap();

/**
 * @param {import('../src/user-stores.js').UserStore} store
 * @returns {Map<string, string>}
 */
function branchesOf(store) {
    let m = branches.get(store);
    if (!m) branches.set(store, m = new Map());
    return m;
}

/**
 * @param {import('../src/user-stores.js').UserStore} store
 * @param {People} people
 * @param {string} name
 * @param {Record<string, any>[]} chat
 */
export async function saveBranch(store, people, name, chat) {
    const [header, ...messages] = chat;
    if (header?.chat_metadata && Object.keys(header.chat_metadata).length > 0) throw new Error('saveBranch: header metadata is not seeded');
    const { newSessionKey } = await import('../src/chat-engine.js');
    const session = newSessionKey();
    await seedMessages(store, people, null, messages, { session });
    const m = branchesOf(store);
    const key = JSON.stringify([people, name]);
    m.delete(key);
    m.set(key, session);
    return session;
}

/**
 * @param {import('../src/user-stores.js').UserStore} store
 * @param {People} people
 * @param {string} name
 */
export async function loadBranch(store, people, name) {
    const session = branchesOf(store).get(JSON.stringify([people, name]));
    if (!session) throw new Error(`loadBranch: no branch ${name}`);
    const messages = await sessionPath(store, people, session);
    return { branch: { leaf_id: messages.length ? messages[messages.length - 1].node_id : null, session }, messages };
}

/**
 * @param {import('../src/user-stores.js').UserStore} store
 * @param {unknown} nodeId
 * @returns {Promise<string | null>}
 */
export async function sessionAt(store, nodeId) {
    if (typeof nodeId !== 'string' || !nodeId) return null;
    for (const [key, session] of [...branchesOf(store)].reverse()) {
        const [people] = JSON.parse(key);
        if ((await sessionPath(store, people, session)).some(m => m.node_id === nodeId)) return session;
    }
    return null;
}

/**
 * @param {import('../src/user-stores.js').UserStore} store
 * @param {People} people
 * @param {string} nodeId
 * @param {Record<string, any>} content
 * @returns {Promise<{ ok: boolean, reason?: string }>}
 */
export async function editMessage(store, people, nodeId, content) {
    const { newSessionKey } = await import('../src/chat-engine.js');
    const tree = await treeOf(store, people);
    const session = (await sessionAt(store, nodeId)) ?? newSessionKey();
    const { rejected } = await store.chats.editMessages({ tree, edits: [{ node_id: nodeId, content: (await spoken(store, people, [content]))[0] }], actor: { user: 'u', session } });
    return rejected.length ? { ok: false, reason: rejected[0].reason } : { ok: true };
}

/**
 * @param {{ store: import('../src/user-stores.js').UserStore }} user
 * @param {People} people
 * @param {string} [speaker] the avatar of who replies
 * @returns {Promise<{ history: string, speaker: string }>} for the body of a generation request
 */
export async function replyRequest({ store }, people, speaker = people.avatar ?? people.avatars?.[0]) {
    const [{ character }] = await peopleOf(store, { avatar: speaker });
    return { history: String(await treeOf(store, people)), speaker: String(character) };
}

/**
 * @param {{ directories: any, store: import('../src/user-stores.js').UserStore }} user
 * @param {People} people
 * @param {{ nodeId?: string | null, speaker?: string, session?: string | null }} o `session`: default the branch's `nodeId` is in
 * @returns {Promise<{ chat: import('../src/chat-request.js').ChatContext, speaker: bigint, settingsContext: import('../src/settings-reads.js').SettingsContext }>}
 *   for a builder of requests
 */
export async function replyAsked(user, people, { nodeId, speaker, session }) {
    const { newSessionKey } = await import('../src/chat-engine.js');
    const { pointOfReply } = await import('../src/chat-request.js');
    const { settingsContextOf } = await import('../src/settings-reads.js');
    const chat = await chatContextOf(user, people, session ?? (await sessionAt(user.store, nodeId)) ?? newSessionKey());
    const character = BigInt((await replyRequest(user, people, speaker)).speaker);
    const point = await pointOfReply(chat, { nodeId });
    return { chat, speaker: character, settingsContext: await settingsContextOf(user.directories, { character, point, tab: chat.tab }) };
}

/**
 * @param {import('../src/user-stores.js').UserStore} store
 * @param {string} avatar
 * @returns {Promise<string>} the id routes take
 * @throws {Error} without a character with that picture
 */
export async function characterIn(store, avatar) {
    const { TYPE } = await import('../src/library-codes.js');
    const [id] = await store.lib.ids(TYPE.character, [avatar]);
    if (id === null || id === undefined) throw new Error(`no character ${avatar}`);
    return String(id);
}

/**
 * A history without people or messages, for tests of lists.
 * @param {import('../src/library-engine.js').LibraryEngine} lib
 * @param {{ name?: string, key?: string, fav?: boolean, added?: number }} [o] `added`: ms
 * @returns {Promise<string>} its id
 */
export async function writeHistory(lib, { name = '', key, fav = false, added = Date.now() } = {}) {
    const { FIELD, TYPE } = await import('../src/library-codes.js');
    const entity = lib.nextId++;
    await lib.store.commit([
        { kind: 'entityCreate', entity, type: TYPE.history, key: key ?? `history-${entity}`, added },
        { kind: 'textValue', entity, field: FIELD.name, text: name },
        { kind: 'fav', entity, fav },
    ]);
    return String(entity);
}
