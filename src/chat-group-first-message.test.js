import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

import { greetingGroup } from './chat-engine.js';
import { chatLibrary, says, userSays } from './chat-test-library.js';
import { presentKey } from './held.js';

const library = await chatLibrary('chat-group-first-message-test-');
afterAll(() => library.close());
const { store, chats, setGreetings } = library;
const a = { user: 'tester', session: '0190a1b2-0000-7000-8000-0000000000d1' };
const annGreetings = [{ id: 0, text: 'Ann 0' }, { id: 1, text: 'Ann 1' }];
const boGreetings = [{ id: 0, text: 'Bo 0' }, { id: 4, text: 'Bo 4' }];
const [ann, bo, cy, you] = [
    await library.character('Ann', annGreetings, 1), await library.character('Bo', boGreetings), await library.character('Cy', [{ id: 0, text: 'Cy 0' }]), await library.persona('You'),
];
const names = new Map([[ann, 'Ann'], [bo, 'Bo'], [cy, 'Cy'], [you, 'You']]);
const by = (/** @type {bigint} */ who, /** @type {string} */ mes, /** @type {Record<string, any>} */ extra = {}) => says(who, /** @type {string} */ (names.get(who)), mes, extra);

/** Greetings nobody has stored or changed: those of Ann and Bo. */
const offered = [['Ann', 'Ann 0', false], ['Ann', 'Ann 1', false], ['Bo', 'Bo 0', false], ['Bo', 'Bo 4', false]];

async function fresh(present = [ann, bo]) {
    const t = await library.history(present);
    const shown = async () => {
        const swipes = await chats.firstMessageSwipes({ tree: t, actor: a, range: { limit: 50 } });
        return { swipes: swipes.swipes, at: swipes.swipes[swipes.default_index - swipes.offset] };
    };
    return {
        t, shown,
        listed: async () => (await shown()).swipes.map(x => [x.name, x.mes, x.node_id !== null]),
        shownText: async () => (await shown()).at?.mes ?? null,
        open: async (/** @type {Record<string, any>} */ content) => (await chats.appendMessages({ tree: t, after: null, contents: [content], actor: a })).node_ids[0],
        edit: (/** @type {string} */ node, /** @type {string} */ mes, finished = true) => chats.editMessages({ tree: t, edits: [{ node_id: node, patch: { mes }, finished }], actor: a }),
        choice: async () => chats.cardChoice(t, { session: await library.sessionId(a), user: null }),
        present: (/** @type {bigint[]} */ people) => chats.hold({
            tree: t, at: null, set: Object.fromEntries(people.map((id, order) => [presentKey(id), { order }])),
            unset: [ann, bo, cy].filter(id => !people.includes(id)).map(presentKey), actor: a,
        }),
    };
}
const decoded = async (/** @type {string} */ node) => (await library.read([node]))[0];

test('everyone present offers their greetings, in order', async () => {
    const { t, shown, shownText, listed, present } = await fresh();
    const { swipes } = await shown();
    assert.deepEqual(await listed(), offered);
    assert.deepEqual(swipes.map(x => [x.speaker, x.greeting.id, x.greeting.speaker]), [ann, ann, bo, bo].map((who, i) => [String(who), [0, 1, 0, 4][i], String(who)]));
    assert.equal(await shownText(), 'Ann 1', 'the default of whoever is first');
    assert.deepEqual(await chats.endOwner({ tree: t, actor: a }), { tree: t, group: greetingGroup(ann, 1) });

    await present([bo, ann]);
    assert.deepEqual((await listed()).map(x => x[1]), ['Bo 0', 'Bo 4', 'Ann 0', 'Ann 1']);
    assert.equal(await shownText(), 'Bo 0');
});

test('someone muted offers greetings too, someone in the recycle bin doesn\'t', async () => {
    const dee = await library.character('Dee', [{ id: 0, text: 'Dee 0' }]);
    const { tree } = await chats.start({ people: [{ character: dee }, { character: bo, muted: true }], actor: a });
    const listed = async () => (await chats.firstMessageSwipes({ tree, actor: a })).swipes.map(x => x.mes);
    assert.deepEqual(await listed(), ['Dee 0', 'Bo 0', 'Bo 4']);
    await store.commit([{ kind: 'binned', entity: dee, time: 1 }]);
    assert.deepEqual(await listed(), ['Bo 0', 'Bo 4']);
});

test('greetings of several people open a history, each in its own group', async () => {
    const { t, shown, listed, open, choice } = await fresh();
    const node = await open(by(bo, 'Bo 4', { greeting_id: 4 }));
    const message = await decoded(node);
    assert.deepEqual([message.speaker, typeof message.extra.greeting_hash], [String(bo), 'number']);
    const groups = async () => (await store.chatQuery('rootGroups', { tree: t })).map((/** @type {any} */ g) => g.group);
    assert.deepEqual(await groups(), [greetingGroup(bo, 4)]);
    const { at } = await shown();
    assert.deepEqual([at.node_id, at.greeting], [node, { id: 4, hash: message.extra.greeting_hash, speaker: String(bo) }]);
    await open(by(ann, 'Ann 0'));
    await open(by(bo, 'Bo 0'));
    assert.deepEqual((await groups()).sort(), [greetingGroup(ann, 0), greetingGroup(bo, 0), greetingGroup(bo, 4)].sort(), 'both have a greeting 0');
    assert.deepEqual(await listed(), offered.map(([name, mes]) => [name, mes, mes !== 'Ann 1']));
    await chats.goTo({ tree: t, node_id: node, actor: a });
    assert.equal(await choice(), null);
});

test('an opening is a greeting only in the words of whose it is', async () => {
    const { listed, open } = await fresh();
    const others = [await open(by(ann, 'Bo 4')), await open(by(bo, 'Bo 0 ', { greeting_id: 0 })), await open(userSays(you, 'You', 'Ann 0'))];
    for (const node of others) assert.equal((await decoded(node)).extra.greeting_hash, undefined);
    assert.deepEqual(await listed(), [
        ['Ann', 'Ann 0', false], ['Ann', 'Ann 1', false], ['Bo', 'Bo 0 ', true], ['Bo', 'Bo 0', false], ['Bo', 'Bo 4', false],
        ['Ann', 'Bo 4', true], ['You', 'Ann 0', true],
    ]);
});

test('a greeting stays chosen until its character\'s default is another', async () => {
    const { t, shownText, choice } = await fresh();
    const choose = (/** @type {bigint} */ card, /** @type {number} */ id) => chats.useCardGreeting({ tree: t, greeting: { card, id }, actor: a });
    assert.deepEqual(await choose(bo, 4), { ok: true });
    assert.deepEqual(await choice(), { card: bo, id: 4, epoch: 0 });
    assert.equal(await shownText(), 'Bo 4');
    assert.deepEqual(await chats.endOwner({ tree: t, actor: a }), { tree: t, group: greetingGroup(bo, 4) });
    await choose(ann, 0);
    assert.deepEqual([await shownText(), await choice()], ['Ann 0', { card: ann, id: 0, epoch: 0 }], 'one choice for all present');
    await choose(bo, 4);
    await setGreetings(bo, boGreetings, 4);
    assert.equal(await shownText(), 'Ann 1');
    await choose(bo, 0);
    assert.deepEqual(await choice(), { card: bo, id: 0, epoch: 1 });
    await setGreetings(bo, boGreetings, 0);
    await chats.goTo({ tree: t, node_id: null, actor: a });
    assert.equal(await choice(), null);
    assert.deepEqual(await choose(cy, 0), { ok: false, reason: 'no such greeting' });
});

test('an edited greeting is its character\'s, and becomes another greeting only of theirs', async () => {
    const { listed, open, edit, choice } = await fresh();
    const node = await open(by(bo, 'Bo 0, edited', { greeting_id: 0 }));
    const with1 = (/** @type {string} */ mes) => [...offered.slice(0, 2), ['Bo', mes, true], ...offered.slice(2)];
    assert.deepEqual(await listed(), with1('Bo 0, edited'));

    const typed = await edit(node, 'Bo 4', false);
    assert.deepEqual(typed.rejected.map(r => r.same), [{ greeting_id: 4, speaker: String(bo) }]);
    assert.deepEqual((await edit(node, 'Ann 1')).sameTextSwipes, []);
    assert.deepEqual(await listed(), with1('Ann 1'));
    const done = await edit(node, 'Bo 4');
    assert.deepEqual([done.applied, done.sameTextSwipes], [0, [{ node_id: node, same: { greeting_id: 4, speaker: String(bo) } }]]);
    assert.deepEqual(await listed(), offered, 'with nothing after it, nothing is stored');
    assert.deepEqual((await choice())?.id, 4);
});

test('a chat below an opening moves below the greeting it becomes', async () => {
    const { t, listed, open, edit, choice } = await fresh();
    const node = await open(by(bo, 'Bo 0, edited', { greeting_id: 0 }));
    const [reply] = (await chats.appendMessages({ tree: t, after: node, contents: [userSays(you, 'You', 'u1')], actor: a })).node_ids;
    const { applied, sameTextSwipes } = await edit(node, 'Bo 4');
    const [greeting, ...others] = await library.under(t, null);
    assert.deepEqual([applied, sameTextSwipes, others], [0, [{ node_id: node, same: { node_id: greeting } }], []]);
    const { speaker, mes, extra } = await decoded(greeting);
    assert.deepEqual([speaker, mes, extra.greeting_id], [String(bo), 'Bo 4', 4]);
    assert.deepEqual(await listed(), offered.map(([name, text]) => [name, text, text === 'Bo 4']));
    assert.deepEqual((await library.line(t, a)).map(m => m.node_id), [greeting, reply]);
    assert.equal(await choice(), null);
});

test('text typed over a greeting is compared with those of its character', async () => {
    const { t } = await fresh();
    const typed = (/** @type {Record<string, any>} */ content) => chats.showSameSwipe({ tree: t, after: null, content, typing: true, actor: a });
    assert.deepEqual(await typed(by(bo, 'Bo 0', { greeting_id: 4 })), { greeting_id: 0, speaker: String(bo) });
    assert.equal(await typed(by(ann, 'Bo 0', { greeting_id: 0 })), null);
    assert.equal(await typed(by(bo, 'Bo 0', { greeting_id: 0 })), null, 'the greeting itself');
});

test('who comes and goes brings and takes greetings, but no stored openings', async () => {
    const { listed, open, present, shownText } = await fresh();
    await open(by(ann, 'Ann 0', { greeting_id: 0 }));
    await open(by(ann, 'Ann 1, edited', { greeting_id: 1 }));
    await present([bo, cy]);
    assert.deepEqual(await listed(), [
        ['Bo', 'Bo 0', false], ['Bo', 'Bo 4', false], ['Cy', 'Cy 0', false], ['Ann', 'Ann 0', true], ['Ann', 'Ann 1, edited', true],
    ]);
    assert.equal(await shownText(), 'Ann 1, edited');
    await present([ann, bo, cy]);
    assert.deepEqual((await listed()).map(x => x[1]), ['Ann 0', 'Ann 1, edited', 'Ann 1', 'Bo 0', 'Bo 4', 'Cy 0']);
});
