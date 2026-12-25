import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

import { greetingGroup } from './chat-engine.js';
import { chatLibrary, says } from './chat-test-library.js';
import { presentKey } from './held.js';

const library = await chatLibrary('chat-openings-test-');
afterAll(() => library.close());
const { store, chats, character, setGreetings, history } = library;
const a = { user: 'tester', session: '0190a1b2-0000-7000-8000-0000000000e1' };

/**
 * How a history's openings are laid out, worked out without the openings index: each card greeting after its group's
 * openings, unless the group's last opening holds the greeting's text.
 * @param {bigint} tree
 * @returns {Promise<({ greeting: { card: bigint, id: number } } | { node: bigint, holds: number | null })[]>}
 */
async function longWayOpenings(tree) {
    const card = await chats.cardGreetings(tree);
    const groups = new Set((await store.chatQuery('rootGroups', { tree })).map((/** @type {any} */ g) => g.group));
    const openings = async (/** @type {bigint} */ group) => (await store.chatQuery('children', { tree, group, limit: 100000 })).ids;
    const out = [];
    for (const [k, id] of card.ids.entries()) {
        const group = greetingGroup(card.cards[k], id);
        const ids = groups.delete(group) ? await openings(group) : [];
        const last = ids.length ? (await chats.decoded([(await chats.stored(ids)).get(ids.at(-1))]))[0] : null;
        const held = last?.extra?.greeting_id === id && last.mes === card.greetings[k].mes;
        ids.forEach((/** @type {bigint} */ node, /** @type {number} */ i) => out.push({ node, holds: held && i === ids.length - 1 ? id : null }));
        if (!held) out.push({ greeting: { card: card.cards[k], id } });
    }
    for (const group of [...groups].sort((x, y) => (x < y ? -1 : 1))) {
        for (const node of await openings(group)) out.push({ node, holds: null });
    }
    return out;
}

/** @param {bigint} tree */
async function assertLaidOut(tree) {
    const expected = await longWayOpenings(tree);
    const count = expected.length;
    const nodes = await chats.externalIds(expected.map(e => ('node' in e ? e.node : 0n)));
    const listed = await chats.firstMessageSwipes({ tree, actor: a, range: { offset: 0, limit: count + 5 } });
    assert.equal(listed.total, count);
    assert.deepEqual(
        listed.swipes.map(s => [s.node_id, s.greeting?.id ?? null, s.node_id === null ? s.speaker : null]),
        expected.map((e, i) => ('node' in e ? [nodes[i], e.holds, null] : [null, e.greeting.id, String(e.greeting.card)])),
    );
    const places = expected.map((e, i) => ('node' in e ? { node_id: nodes[i] } : { greeting: e.greeting }));
    for (const [index, e] of expected.entries()) {
        const at = await chats.siblingAt({ tree, parent: null, index });
        if ('node' in e) assert.deepEqual(at, { id: e.node });
        else assert.deepEqual(at?.greeting, e.greeting);
        assert.deepEqual(await chats.placeOf(tree, places[index]), { parent: null, index, count });
    }
    assert.equal(await chats.siblingAt({ tree, parent: null, index: count }), null);

    const shown = (/** @type {any} */ line) => line && (line[0].node_id ?? `${line[0].speaker} ${line[0].greeting.id}`);
    const label = (/** @type {number} */ i) => {
        const e = expected[i];
        return 'node' in e ? nodes[i] : `${e.greeting.card} ${e.greeting.id}`;
    };
    const near = await chats.nearSiblings({ tree, of: /** @type {any} */ (places), actor: a });
    assert.deepEqual(near.map(sides => [shown(sides?.before), shown(sides?.after)]), expected.map((_, i) => [
        count > 1 ? label(i === 0 ? count - 1 : i - 1) : null, i + 1 < count ? label(i + 1) : null,
    ]));
}

test('openings stay laid out by the greetings of a card as it changes', async () => {
    const ann = await character('Ann', ['A0', 'A1', 'A2', 'A3'].map((text, id) => ({ id, text })), 2);
    const t = await history([ann]);
    await assertLaidOut(t);
    for (const [mes, extra] of /** @type {[string, object][]} */ ([
        ['A1', {}], ['A1, edited', { greeting_id: 1 }], ['A3, edited', { greeting_id: 3 }], ['A2', {}], ['plain', {}], ['from a deleted one', { greeting_id: 40 }],
    ])) await chats.addFirstMessages({ tree: t, contents: [says(ann, 'Ann', mes, extra)], actor: a });
    await assertLaidOut(t);

    for (const [greetings, defaultId] of /** @type {[[number, string][], number | null][]} */ ([
        [[[0, 'A0'], [1, 'A1, changed'], [2, 'A2'], [3, 'A3'], [4, 'A4']], 2],
        [[[3, 'A3'], [0, 'A0'], [2, 'A2'], [4, 'A4']], 4],
        [[[4, 'A4'], [3, 'A3, edited'], [2, 'A2']], 3],
        [[[2, 'A2']], null],
    ])) {
        await setGreetings(ann, greetings.map(([id, text]) => ({ id, text })), defaultId);
        await assertLaidOut(t);
    }
});

test('openings stay laid out by the greetings of who is present as people come and go', async () => {
    const ann = await character('Ann', [{ id: 0, text: 'Ann 0' }, { id: 1, text: 'Ann 1' }], 1, 'ann2.png');
    const bo = await character('Bo', [{ id: 0, text: 'Bo 0' }, { id: 4, text: 'Bo 4' }, { id: 5, text: 'Bo 5' }], 4);
    const t = await history([ann, bo]);
    const present = async (/** @type {bigint[]} */ ...people) => {
        const unset = [ann, bo].filter(id => !people.includes(id)).map(presentKey);
        await chats.hold({ tree: t, at: null, set: Object.fromEntries(people.map((id, order) => [presentKey(id), { order }])), unset, actor: a });
        await assertLaidOut(t);
    };
    for (const [who, name, mes, extra] of /** @type {[bigint, string, string, object][]} */ ([
        [bo, 'Bo', 'Bo 4', {}], [ann, 'Ann', 'Ann 0', {}], [bo, 'Bo', 'Bo 0, edited', { greeting_id: 0 }], [ann, 'Ann', 'Ann 1, edited', { greeting_id: 1 }], [bo, 'Bo', 'Bo 5', {}],
    ])) await chats.addFirstMessages({ tree: t, contents: [says(who, name, mes, extra)], actor: a });
    await assertLaidOut(t);
    await present(bo, ann);
    await present(bo);
    await setGreetings(bo, [{ id: 5, text: 'Bo 5' }, { id: 0, text: 'Bo 0' }], 0);
    await assertLaidOut(t);
    await present(ann, bo);
    await present();
});
