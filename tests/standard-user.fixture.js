import fs from 'node:fs';
import path from 'node:path';

import { spoken } from './converted-user.fixture.js';

const png = (/** @type {number} */ n) => Buffer.from(`PNG-${n % 3}`);

/**
 * @param {number} uid
 * @param {string} text
 */
const entry = (uid, text) => ({ uid, key: ['k' + uid, 'shared'], keysecondary: [], comment: `c${uid}`, content: text, displayIndex: uid, extensions: { group: 'g' } });

/**
 * @param {string} name
 * @param {boolean} isUser
 * @param {string} mes
 * @param {object} [more]
 */
const msg = (name, isUser, mes, more = {}) => ({ name, is_user: isUser, is_system: false, send_date: '2024-05-01T10:00:00.000Z', mes, extra: {}, ...more });

/**
 * @param {{ directories: any, store: import('../src/user-stores.js').UserStore, handle?: string }} user
 */
export async function buildStandardUser({ directories, store, handle = 'u' }) {
    const { lib, chats } = store;
    const { defaultSessionKey, MODE } = await import('../src/chat-engine.js');
    const { lorebookKey, lorebookValue } = await import('../src/held.js');
    const { FIELD } = await import('../src/library-codes.js');

    await lib.books.create('Lore A', { name: 'Lore A', entries: { 0: entry(0, 'alpha'), 7: entry(7, 'lone \ud800 surrogate') } });
    await lib.books.create('Lore V2', { name: 'Lore V2', entries: { 3: entry(3, 'from a sidecar') }, extensions: { x: 1 } });
    await lib.books.create('Lore V1', { name: 'Lore V1', entries: { 1: entry(1, 'from the old sidecar') } });

    /** @type {Map<string, bigint>} */
    const ids = new Map();
    const card = async (/** @type {string} */ avatar, /** @type {object} */ c, /** @type {number} */ n) => {
        fs.writeFileSync(path.join(directories.characters, avatar), png(n));
        ids.set(avatar, (await lib.writeCard({ avatar }, JSON.stringify(c))).id);
    };
    const book = { name: 'own', entries: [{ id: 1, keys: ['a'], content: 'embedded', extensions: { group: 'x' } }, { id: 2, keys: [], content: 'second' }] };
    await card('Alice.png', { name: 'Alice', description: 'A traveller.', spec: 'chara_card_v2', spec_version: '2.0', fav: true, create_date: '2024-1-2 @03h04m05s678ms', data: { name: 'Alice', description: 'A traveller.', tags: ['fantasy'], alternate_greetings: ['Hi!', 'Hello there.'], extensions: { fav: true, world: 'Lore A', depth_prompt: { depth: 4 } }, character_book: book } }, 0);
    await card('Bob.png', { name: 'Bob', description: 'A V1 card.', first_mes: 'Bob here.', tags: 'a, b', create_date: 'garbage', creatorcomment: 'old' }, 1);
    await card('Cara.png', { spec: 'chara_card_v3', spec_version: '3.0', data: { name: 'Cara \udc00', description: 'lone surrogate', first_mes: 'Greetings.', alternate_greetings: ['Second greeting.'], group_only_greetings: ['g'], extensions: { fav: false, world: 'Lore/Missing?' } } }, 2);
    await lib.setFav(ids.get('Bob.png'), true);
    await lib.tags.create({ id: 'tag-red', name: 'Red', color: '#f00', sort_order: 2 });
    await lib.tags.create({ id: 'tag-blue', name: 'Blue', folder_type: 'OPEN', sort_order: 0.5 });
    await lib.tags.create({ id: 'tag-old', name: 'Old' });
    for (const [who, tag] of [['Alice.png', 'tag-red'], ['Bob.png', 'tag-old'], ['Bob.png', 'tag-blue'], ['Cara.png', 'tag-old'], ['Alice.png', 'tag-undefined']]) {
        await lib.tags.assign(ids.get(who), tag);
    }
    await lib.tags.delete('tag-old', 'tag-red');

    /** @param {...string} avatars who is present from the start */
    const begin = async (...avatars) => {
        const people = avatars.map(avatar => ({ character: /** @type {bigint} */ (ids.get(avatar)) }));
        const { tree } = await chats.start({ people, actor: { user: handle, session: null } });
        return { tree, avatars, actor: { user: handle, session: defaultSessionKey(handle, tree) } };
    };
    const ok = (/** @type {any} */ r) => {
        if (r && r.ok === false) throw new Error(`buildStandardUser: ${r.reason}`);
        return r;
    };
    /**
     * @param {{ tree: bigint, avatars: string[], actor: { user: string, session: string } }} who
     * @param {any[]} messages
     */
    const storeConversation = async ({ tree, avatars, actor }, messages) => {
        const line = (await spoken(store, { avatars }, messages)).map(
            ({ swipes, swipe_id: selected = 0, ...message }) => ({
                contents: (swipes ?? [message.mes]).map((/** @type {string} */ mes) => ({ ...message, mes })),
                selected,
            }),
        );
        const { node_ids: made } = ok(await chats.importLine({ tree, name: null, messages: line, actor }));
        ok(await chats.goTo({ tree, node_id: made.at(-1) ?? null, actor }));
        return made;
    };
    /** @param {{ avatars: string[] }} who @param {any[]} messages */
    const said = ({ avatars }, ...messages) => spoken(store, { avatars }, messages);

    const alice = await begin('Alice.png');
    const { tree, actor } = alice;
    const line = await storeConversation(alice, [
        msg('Alice', false, 'Hi!'),
        msg('You', true, 'Hello.', { extra: { token_count: 3 } }),
        { ...msg('Alice', false, 'How are you?'), swipes: ['How are you?', 'What brings you?'], swipe_id: 1 },
        msg('You', true, 'Fine \ud800 thanks.'),
    ]);
    const { id: lore } = /** @type {{ id: bigint }} */ (await lib.books.find('Lore A'));
    ok(await chats.hold({ tree, at: line[0], set: { 'note:author': { text: 'Be brief.' }, [lorebookKey(lore)]: lorebookValue(lore) }, actor }));
    const sent = ok(await chats.appendMessages({ tree, after: line[3], contents: await said(alice, msg('Alice', false, 'Good to hear.'), msg('You', true, 'Bye.')), sendKeys: [null, '0190a1b2-0000-7000-8000-0000000000aa'], actor })).node_ids;
    ok(await chats.appendMessages({ tree, after: line[2], contents: await said(alice, msg('You', true, 'Another way.')), actor }));
    ok(await chats.hold({ tree, at: line[1], set: { 'note:author': { text: 'Fork note.' } }, unset: [lorebookKey(lore)], actor }));
    ok(await chats.hold({ tree, at: sent[0], set: { 'note:author': { text: 'Deeper.' } }, unset: [lorebookKey(lore)], actor }));
    await chats.recordItemization({ node_id: line[2], entry: { api: 'textgenerationwebui', rawPrompt: 'the prompt', total: 3, parts: [{ part: 'chat_history', tokens: 3 }] } });
    const [start] = ok(await chats.addFirstMessages({ tree, contents: await said(alice, msg('Alice', false, 'Unnamed chat start.')), actor })).node_ids;
    ok(await chats.hold({ tree, at: start, set: { unnamed: true }, actor }));
    ok(await chats.goTo({ tree, node_id: line[3], actor }));
    ok(await chats.goTo({ tree, node_id: sent[1], actor }));
    for (const name of [
        'Alice - 2024-05-01@10h00m00s',
        'Alice - 2024-05-01@10h00m00s - Branch #1',
        'Odd name',
        'Odd name',
    ]) {
        ok(await chats.createBookmark({ tree, node_id: sent[1], name, actor }));
    }

    const bob = await begin('Bob.png');
    const bobLine = await storeConversation(bob, [msg('Bob', false, 'Bob here.'), msg('You', true, 'Hi Bob.')]);
    ok(await chats.createBookmark({ tree: bob.tree, node_id: bobLine[1], name: 'Bob - Checkpoint #1', mode: MODE.pinned, actor: bob.actor }));
    ok(await chats.chooseCardGreeting({ tree: bob.tree, greeting: { card: /** @type {bigint} */ (ids.get('Bob.png')), id: 0 }, actor: bob.actor }));

    const party = await begin('Alice.png', 'Bob.png');
    await lib.store.commit([{ kind: 'textValue', entity: party.tree, field: FIELD.name, text: 'Party' }]);
    await lib.setFav(party.tree, true);
    await lib.tags.assign(party.tree, 'tag-blue');
    const partyLine = await storeConversation(party, [msg('Alice', false, 'Group hello.'), msg('You', true, 'Hey all.')]);
    ok(await chats.hold({ tree: party.tree, at: partyLine[0], set: { 'note:author': { text: 'Group note.' } }, actor: party.actor }));
    ok(await chats.createBookmark({ tree: party.tree, node_id: null, name: 'Start', actor: party.actor }));
    for (const name of ['Party chat', 'Party twin']) ok(await chats.createBookmark({ tree: party.tree, node_id: partyLine[1], name, actor: party.actor }));
}
