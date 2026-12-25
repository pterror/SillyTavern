import fs from 'node:fs';
import path from 'node:path';

import { loadEngine } from '../engine/load.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';
import { ChatEngine } from './chat-engine.js';
import { libraryPeople } from './chat-people.js';
import { greetingModelOf } from './greeting-items.js';
import { applyGreetingsModelToCard } from './greeting-list.js';
import { LISTS } from './library-codes.js';
import { LibraryEngine } from './library-engine.js';

/** @typedef {{ id: number, text: string }[]} TestGreetings */

const FIRST_TIME = 1_760_090_000_000;

/**
 * An empty library with its chat engine, whose clock goes on by a second each time it is read.
 * @param {string} prefix of its folder
 */
export async function chatLibrary(prefix) {
    const dir = fs.mkdtempSync(path.join(testTmpdir(), prefix));
    const opened = await openChatLibrary(dir);
    return {
        ...opened,
        dir,
        close: async () => {
            await opened.lib.close();
            fs.rmSync(dir, { recursive: true, force: true });
        },
    };
}

/**
 * The library in `dir`, which another may have left there.
 * @param {string} dir
 */
export async function openChatLibrary(dir) {
    const lib = await LibraryEngine.open(loadEngine().binding, path.join(dir, 'store'));
    const { store } = lib;
    const chats = await ChatEngine.open(store, libraryPeople(lib), await lib.nextIds());
    let clock = FIRST_TIME;
    chats.now = () => (clock += 1000);

    /**
     * @param {string} name
     * @param {TestGreetings} greetings in card order
     * @param {number | null} defaultId
     */
    const cardWith = (name, greetings, defaultId) => {
        const card = { spec: 'chara_card_v2', spec_version: '2.0', data: { name, description: '', personality: '', scenario: '', mes_example: '', tags: [], extensions: {} } };
        applyGreetingsModelToCard(card, { greetings: greetings.map(g => g.text), defaultIndex: defaultId === null ? null : greetings.findIndex(g => g.id === defaultId) });
        return JSON.stringify(card);
    };

    /**
     * @param {string} name
     * @param {TestGreetings} [greetings] in card order
     * @param {number | null} [defaultId]
     * @param {string} [avatar]
     * @returns {Promise<bigint>}
     */
    async function character(name, greetings = [], defaultId = greetings[0]?.id ?? null, avatar = `${name.toLowerCase()}.png`) {
        const nextId = Math.max(0, ...greetings.map(g => g.id + 1));
        return (await lib.writeCard({ avatar }, cardWith(name, greetings, defaultId), { greetings: { greetings, defaultId, nextId } })).id;
    }

    /**
     * @param {string} name
     * @returns {Promise<bigint>} a character in the Personas list
     */
    const persona = async name => (await lib.writeCard({ avatar: `${name.toLowerCase()}.png`, lists: [LISTS.personas] }, cardWith(name, [], null))).id;

    /**
     * Writes a character's card with these greetings instead of those it has.
     * @param {bigint} id
     * @param {TestGreetings} greetings in card order
     * @param {number | null} [defaultId]
     */
    async function setGreetings(id, greetings, defaultId = greetings[0]?.id ?? null) {
        const was = greetingModelOf(await lib.character(id));
        const { name } = /** @type {import('./chat-codec.js').Speaker} */ ((await chats.people.speakers([id])).get(id));
        const nextId = Math.max(was.nextId, ...greetings.map(g => g.id + 1));
        await lib.writeCard(id, cardWith(name, greetings, defaultId), { greetings: { greetings, defaultId, nextId } });
    }

    /**
     * @param {bigint[]} present in order
     * @returns {Promise<bigint>} always a new history, even where another starts the same
     */
    async function history(present) {
        const actor = { user: 'tester' };
        const mark = `note:${lib.nextId}`;
        const { tree } = await chats.start({ people: present.map(id => ({ character: id })), set: { [mark]: 1 }, actor });
        await chats.hold({ tree, at: null, unset: [mark], actor });
        return tree;
    }

    /**
     * A new history whose messages are known by their texts.
     * @param {bigint[]} present
     * @param {(text: string) => Record<string, any>} said what a text is sent as
     * @param {{ user: string, session: string }} actor
     */
    async function chat(present, said, actor) {
        const t = await history(present);
        /** @type {Record<string, string>} */
        const id = {};
        const send = async (/** @type {string | null} */ after, /** @type {(string | Record<string, any>)[]} */ given, by = actor) => {
            const contents = given.map(x => (typeof x === 'string' ? said(x) : x));
            const ids = (await chats.appendMessages({ tree: t, after: after === null ? null : id[after], contents, actor: by })).node_ids;
            contents.forEach((x, i) => (id[x.mes] = ids[i]));
            return ids;
        };
        return { t, id, send };
    }

    /** @param {import('./chat-engine.js').BinThing} item */
    const restore = async item => store.commit([{ kind: 'binRestored', ...('entity' in item ? { entity: BigInt(item.entity) } : { message: (await chats.messageIds([item.message]))[0] }) }]);

    /** @returns {Promise<Record<string, any>[]>} of messages of the store, as the engine reads them */
    const read = async (/** @type {string[]} */ nodeIds) => {
        const ids = /** @type {bigint[]} */ (await chats.messageIds(nodeIds));
        const stored = await chats.stored(ids);
        return chats.decoded(ids.map(id => stored.get(id)));
    };

    /**
     * @param {bigint} tree
     * @param {string | null} parent
     * @returns {Promise<string[]>} the messages that follow it, in order
     */
    const under = async (tree, parent) => /** @type {string[]} */ (await chats.externalIds(await chats.children(tree, parent === null ? null : (await chats.messageIds([parent]))[0])));

    /**
     * @param {bigint} tree
     * @param {{ session: string }} actor
     * @returns {Promise<Record<string, any>[]>} the line the tab shows
     */
    const line = async (tree, { session }) => /** @type {any} */ (await chats.load({ tree, at: (await chats.pointer(session))?.at ?? null })).messages;

    return {
        lib, store, chats, character, persona, setGreetings, history, chat, restore, read, under, line,
        /** @returns {Promise<string[]>} */
        texts: async (/** @type {string[]} */ nodeIds) => (await read(nodeIds)).map(m => m.mes),
        /** @returns {Promise<string[]>} */
        lineTexts: async (/** @type {bigint} */ tree, /** @type {{ session: string }} */ actor) => (await line(tree, actor)).map(m => m.mes),
        /** @returns {Promise<bigint>} the store's id of a tab */
        sessionId: async (/** @type {{ session: string }} */ actor) => /** @type {bigint} */ (await chats.sessionId(actor.session)),
    };
}

/**
 * @param {bigint | 'nobody' | 'unknown'} speaker
 * @param {string} name
 * @param {string} mes
 * @param {Record<string, any>} [extra]
 */
export const says = (speaker, name, mes, extra = {}) => ({ name, is_user: false, is_system: false, mes, extra, speaker: String(speaker) });

/** @param {Parameters<typeof says>} said */
export const userSays = (...said) => ({ ...says(...said), is_user: true });
