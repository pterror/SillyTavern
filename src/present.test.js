import assert from 'node:assert/strict';
import { afterAll, spyOn, test } from 'bun:test';

const { emptyUser, seedMessages, chatContextOf, treeOf } = await import('../tests/converted-user.fixture.js');
const { CHOOSING, DEFINITIONS, NotInLibrary, peopleOfTree, presentIn } = await import('./present.js');
const { replySceneOf } = await import('./reply-scene.js');
const { newSessionKey } = await import('./chat-engine.js');
const { writeAllSettings } = await import('./settings-store.js');

const user = await emptyUser('st-present-test-');
afterAll(() => user.close());
const { directories, store } = user;
const { lib } = store;
globalThis.DATA_ROOT = user.dataRoot;

/** @param {string} name @param {Record<string, any>} [data] */
async function character(name, data = {}) {
    const avatar = `${name}.png`;
    await lib.writeCard(directories, avatar, JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name, description: `${name} is described.`, first_mes: `Hello from ${name}.`, extensions: {}, ...data } }));
    return avatar;
}
const ada = await character('Ada');
const bo = await character('Bo');
const cy = await character('Cy');
await lib.writeGroup({
    id: 'trio', name: 'Trio', members: [bo, ada, 'gone.png', cy], disabled_members: [ada],
    activation_strategy: 3, generation_mode: 2, allow_self_responses: true, auto_mode_delay: 9, generation_mode_join_prefix: '<', generation_mode_join_suffix: '>',
});
await lib.writeGroup({ id: 'one', name: 'Just Ada', members: [ada], generation_mode: 1 });

const seen = (/** @type {import('./present.js').Present} */ present) => present.people.map(({ avatar, name, muted }) => ({ avatar, name, muted }));

test('a character chat has its character present, who is the speaker', async () => {
    const present = await presentIn(lib, { avatar: ada });
    assert.deepEqual(seen(present), [{ avatar: ada, name: 'Ada', muted: false }]);
    assert.equal(present.several, false);
    assert.equal(present.title, 'Ada');
    assert.equal(present.speaker, present.people[0]);
    assert.deepEqual([present.choosing, present.allowSelf, present.definitions.of, present.automaticDelay], [CHOOSING.natural, false, DEFINITIONS.speaker, 5]);
});

test('a group has its members present, in order, without deleted characters', async () => {
    const present = await presentIn(lib, { groupId: 'trio' });
    assert.deepEqual(seen(present), [
        { avatar: bo, name: 'Bo', muted: false }, { avatar: ada, name: 'Ada', muted: true }, { avatar: cy, name: 'Cy', muted: false },
    ]);
    assert.equal(present.several, true);
    assert.equal(present.title, 'Trio');
    assert.equal(present.speaker, null);
    assert.deepEqual([present.choosing, present.allowSelf, present.definitions, present.automaticDelay], [CHOOSING.pooled, true, { of: DEFINITIONS.everyone, prefix: '<', suffix: '>' }, 9]);
});

test('one person present is the same in a group as alone', async () => {
    const [alone, grouped] = [await presentIn(lib, { avatar: ada }), await presentIn(lib, { avatar: ada, groupId: 'one' })];
    assert.deepEqual([grouped.people, grouped.several, grouped.title, grouped.speaker], [alone.people, alone.several, alone.title, alone.speaker]);
});

test('someone asked to speak who isn\'t present doesn\'t become present', async () => {
    const dee = await character('Dee');
    const present = await presentIn(lib, { avatar: dee, groupId: 'trio' });
    assert.equal(present.speaker?.name, 'Dee');
    assert.deepEqual(present.people.map(person => person.avatar), [bo, ada, cy]);
});

test('an owner or speaker that isn\'t in the library is refused, except for display', async () => {
    await assert.rejects(presentIn(lib, { avatar: 'nobody.png' }), NotInLibrary);
    await assert.rejects(presentIn(lib, { groupId: 'nothing' }), NotInLibrary);
    await assert.rejects(presentIn(lib, { avatar: 'nobody.png', groupId: 'trio' }), NotInLibrary);
    assert.deepEqual((await presentIn(lib, { groupId: 'nothing' }, { shown: true })).people, []);
});

test('the people of a chat tree are those of its owner', async () => {
    assert.deepEqual((await peopleOfTree(lib, await treeOf(store, { group: 'trio' })))?.people.map(person => person.avatar), [bo, ada, cy]);
    assert.deepEqual((await peopleOfTree(lib, await treeOf(store, { avatar: ada })))?.people.map(person => person.avatar), [ada]);
});

test('a prompt reads the names of the people present once and whole cards of nobody', async () => {
    const entities = spyOn(lib, 'entities');
    const cards = spyOn(lib, 'cards');
    try {
        await lib.writeGroup({ id: 'swap', name: 'Swap', members: [ada, bo, cy], generation_mode: 0 });
        entities.mockClear();
        await replySceneOf(directories, { avatar: ada, groupId: 'swap', chatContext: await chatContextOf(store, { group: 'swap' }, newSessionKey()), nodeId: null });
        assert.equal(cards.mock.calls.length, 0);
        const people = new Set(await lib.ids(0, [ada, bo, cy]));
        const reads = entities.mock.calls.filter(([ids]) => ids.some(id => people.has(id)));
        assert.ok(reads.every(([, only]) => only !== undefined), 'every read of a character names its fields');
        assert.equal(reads.filter(([ids]) => ids.length > 1).length, 1, 'the others are read once, for their names');
    } finally {
        entities.mockRestore();
        cards.mockRestore();
    }
});

test('a reply is for the persona of the last user message above it, else for the tab\'s', async () => {
    writeAllSettings(directories, {
        username: 'Tab', persona: 'tab.png',
        power_user: {
            personas: { 'tab.png': 'Tab', 'sam.png': 'Sam' },
            persona_descriptions: { 'tab.png': { description: '{{user}} is at the tab.' }, 'sam.png': { description: '{{user}} is a sailor.' } },
        },
    });
    const said = (/** @type {string} */ mes, /** @type {Record<string, any>} */ more) => ({ name: 'x', mes, send_date: 1, extra: {}, ...more });
    const session = newSessionKey();
    const [asSam, reply, unmarked, deleted] = await seedMessages(store, { avatar: ada }, null, [
        said('Ahoy.', { is_user: true, name: 'Sam', persona: 'sam.png' }), said('Hello, sailor.', { is_user: false, name: 'Ada' }),
        said('Who am I?', { is_user: true, name: 'Someone' }), said('And I?', { is_user: true, name: 'Ghost', persona: 'deleted.png' }),
    ], { session });
    const chatContext = await chatContextOf(store, { avatar: ada }, session);
    const forWhom = async (/** @type {Record<string, any>} */ of) => {
        const scene = await replySceneOf(directories, { avatar: ada, chatContext, ...of });
        return [scene.name1, scene.fields.persona];
    };
    const sam = ['Sam', 'Sam is a sailor.'];
    const tab = ['Tab', 'Tab is at the tab.'];
    assert.deepEqual(await forWhom({ nodeId: asSam }), sam);
    assert.deepEqual(await forWhom({ nodeId: reply }), sam, 'a further reply');
    assert.deepEqual(await forWhom({ nodeId: reply, isSwipe: true }), sam, 'another reply in its place');
    assert.deepEqual(await forWhom({ nodeId: unmarked }), tab, 'no persona recorded');
    assert.deepEqual(await forWhom({ nodeId: deleted }), tab, 'a persona that is gone');
    assert.deepEqual(await forWhom({ nodeId: null }), tab, 'no user message yet');
    assert.deepEqual(await forWhom({ nodeId: reply, userMessageText: 'It is me.' }), tab, 'what the tab sends is its own');
    assert.deepEqual(await forWhom({ nodeId: reply, isImpersonate: true }), tab, 'writing the user\'s next message');
});
