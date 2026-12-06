import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, test } from 'bun:test';

import { loadEngine } from '../engine/load.js';
import { fakeOwners } from './chat-test-people.js';
import { storeCardGreetings, storedGreetingModel } from './chat-test-cards.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';

const { ChatEngine, greetingGroup } = await import('./chat-engine.js');

const root = fs.mkdtempSync(path.join(testTmpdir(), 'chat-openings-test-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const ann = { id: 2n, name: 'Ann', avatar: 'ann.png' };
const bo = { id: 3n, name: 'Bo', avatar: 'bo.png' };
const band = 9n;
const cast = [ann, bo];
/** @type {bigint[]} */
let members = [];
const people = {
    speakers: async (/** @type {bigint[]} */ ids) => new Map(cast.filter(c => ids.includes(c.id)).map(c => [c.id, c])),
    byAvatar: async (/** @type {string[]} */ avatars) => new Map(cast.filter(c => avatars.includes(c.avatar)).map(c => [c.avatar, c])),
    members: async (/** @type {bigint} */ tree) => (tree === band ? members.map(id => ({ id, avatar: /** @type {any} */ (cast.find(c => c.id === id)).avatar })) : []),
};
/** @type {any} */ (people).owners = fakeOwners(people);
const a = { user: 'tester', session: '0190a1b2-0000-7000-8000-0000000000e1' };
const by = (/** @type {{ name: string, avatar: string }} */ who, /** @type {string} */ mes, /** @type {Record<string, any>} */ extra = {}) => ({ name: who.name, is_user: false, is_system: false, mes, original_avatar: who.avatar, extra });

/**
 * The openings as the code before the openings index laid them out (`firstMessageSegments`, `openingPlaces`): every
 * card greeting decoded and each group's first opening compared with its greeting's text.
 * @param {any} chats
 * @param {bigint} tree
 * @returns {Promise<({ greeting: { card: bigint, id: number } } | { node: bigint, holds: number | null })[]>}
 */
async function oldOpenings(chats, tree) {
    const card = await chats.cardGreetings(tree);
    const groups = await chats.store.chatQuery('rootGroups', { tree });
    const byGroup = new Map(groups.map((/** @type {any} */ g) => [BigInt(g.group), g]));
    const firsts = groups.map((/** @type {any} */ g) => g.first).filter((/** @type {any} */ id) => id !== null);
    const stored = await chats.stored(firsts);
    const decoded = await chats.decoded(firsts.map((/** @type {bigint} */ id) => stored.get(id)));
    const firstOf = new Map(firsts.map((/** @type {bigint} */ id, /** @type {number} */ i) => [id, decoded[i]]));
    const out = [];
    for (const [k, greetingId] of card.ids.entries()) {
        const group = greetingGroup(tree, card.cards[k], greetingId);
        const g = byGroup.get(group);
        byGroup.delete(group);
        const first = g?.first == null ? undefined : firstOf.get(g.first);
        const held = first?.extra?.greeting_id === greetingId && first?.mes === card.greetings[k].mes;
        if (!held) out.push({ greeting: { card: card.cards[k], id: greetingId } });
        const ids = g ? (await chats.store.chatQuery('children', { tree, group, limit: 100000 })).ids : [];
        ids.forEach((/** @type {bigint} */ node, /** @type {number} */ q) => out.push({ node, holds: held && q === 0 ? greetingId : null }));
    }
    const rest = [...byGroup.values()].map((/** @type {any} */ g) => BigInt(g.group)).sort((x, y) => (x === y ? 0 : x === 0n ? -1 : y === 0n ? 1 : x < y ? -1 : 1));
    for (const group of rest) {
        for (const node of (await chats.store.chatQuery('children', { tree, group, limit: 100000 })).ids) out.push({ node, holds: null });
    }
    return out;
}

/**
 * Checks every answer about a tree's openings against the old layout: the count, each place's opening, each opening's
 * place, each place's siblings on either side.
 * @param {any} chats
 * @param {bigint} tree
 */
async function sameAsBefore(chats, tree) {
    const expected = await oldOpenings(chats, tree);
    const listed = await chats.firstMessageSwipes({ tree, actor: a, range: { offset: 0, limit: expected.length + 5 } });
    assert.equal(listed.total, expected.length);
    const nodes = await chats.externalIds(expected.flatMap(e => ('node' in e ? [e.node] : [])));
    let n = 0;
    const wanted = expected.map(e => ('node' in e ? { node_id: nodes[n++], greeting_id: e.holds } : { node_id: null, greeting_id: e.greeting.id, avatar: e.greeting.card === tree ? undefined : cast.find(c => c.id === e.greeting.card)?.avatar }));
    assert.deepEqual(listed.swipes.map((/** @type {any} */ s) => (s.node_id === null ? { node_id: null, greeting_id: s.greeting.id, avatar: s.original_avatar } : { node_id: s.node_id, greeting_id: s.greeting?.id ?? null })), wanted);
    for (const [index, e] of expected.entries()) {
        const at = await chats.siblingAt({ tree, parent: null, index });
        if ('node' in e) {
            assert.deepEqual(at, { id: e.node });
            const [nodeId] = await chats.externalIds([e.node]);
            assert.deepEqual(await chats.placeOf(tree, { node_id: nodeId }), { parent: null, index, count: expected.length });
        } else {
            assert.deepEqual(at?.greeting, e.greeting);
            assert.deepEqual(await chats.placeOf(tree, { greeting: e.greeting }), { parent: null, index, count: expected.length });
        }
    }
    assert.equal(await chats.siblingAt({ tree, parent: null, index: expected.length }), null);
    const near = await chats.nearSiblings({ tree, of: expected.map(e => ('node' in e ? { node_id: wanted[expected.indexOf(e)].node_id } : { greeting: e.greeting })), actor: a });
    const idOf = (/** @type {any} */ line) => (line === null ? null : line[0].node_id ?? `greeting ${line[0].greeting.id}`);
    const label = (/** @type {number} */ i) => wanted[i].node_id ?? `greeting ${wanted[i].greeting_id}`;
    near.forEach((/** @type {any} */ sides, /** @type {number} */ i) => {
        const before = expected.length > 1 ? label(i === 0 ? expected.length - 1 : i - 1) : null;
        const after = i + 1 < expected.length ? label(i + 1) : null;
        assert.deepEqual([idOf(sides.before), idOf(sides.after)], [before, after], `the siblings beside place ${i}`);
    });
}

for (const [kind, engine] of Object.entries({ native: loadEngine().binding, wasm: loadEngine({ platform: null }).binding })) {
    test(`${kind}: a tree's openings answer as the old layout did through card and chat changes`, async () => {
        const store = await engine.Store.open(path.join(root, `${kind}-own`));
        const cardOf = (/** @type {string[]} */ texts, /** @type {number[]} */ ids, /** @type {number | null} */ defaultId) => ({ greetings: texts.map((text, i) => ({ id: ids[i], text })), defaultId });
        await storeCardGreetings(store, ann, cardOf(['A0', 'A1', 'A2', 'A3'], [0, 1, 2, 3], 2));
        const chats = await ChatEngine.open(store, /** @type {any} */ ({ ...people, greetingModel: storedGreetingModel(store) }));
        const t = ann.id;
        const add = async (/** @type {string} */ mes, /** @type {Record<string, any>} */ extra = {}) => (await chats.addFirstMessages({ tree: t, treeSpeaker: ann, contents: [by(ann, mes, extra)], actor: a })).node_ids[0];
        await sameAsBefore(chats, t);
        await add('A1');
        await add('A1, edited', { greeting_id: 1 });
        await add('A3, edited', { greeting_id: 3 });
        await add('A2');
        await add('plain');
        await add('from a deleted one', { greeting_id: 40 });
        await sameAsBefore(chats, t);

        await storeCardGreetings(store, ann, cardOf(['A0', 'A1, changed', 'A2', 'A3', 'A4'], [0, 1, 2, 3, 4], 2));
        await sameAsBefore(chats, t);
        await storeCardGreetings(store, ann, cardOf(['A3', 'A0', 'A2', 'A4'], [3, 0, 2, 4], 4));
        await sameAsBefore(chats, t);
        await storeCardGreetings(store, ann, cardOf(['A4', 'A3, edited', 'A2'], [4, 3, 2], 3));
        await sameAsBefore(chats, t);
        await storeCardGreetings(store, ann, cardOf(['A2'], [2], null));
        await sameAsBefore(chats, t);
        await store.close();
    });

    test(`${kind}: a group's openings answer as the old layout did through member changes`, async () => {
        const store = await engine.Store.open(path.join(root, `${kind}-group`));
        await storeCardGreetings(store, ann, { greetings: [{ id: 0, text: 'Ann 0' }, { id: 1, text: 'Ann 1' }], defaultId: 1 });
        await storeCardGreetings(store, bo, { greetings: [{ id: 0, text: 'Bo 0' }, { id: 4, text: 'Bo 4' }, { id: 5, text: 'Bo 5' }], defaultId: 4 });
        members = [ann.id, bo.id];
        const chats = await ChatEngine.open(store, /** @type {any} */ ({ ...people, greetingModel: storedGreetingModel(store) }));
        for (const [who, mes, extra] of /** @type {const} */ ([[bo, 'Bo 4', {}], [ann, 'Ann 0', {}], [bo, 'Bo 0, edited', { greeting_id: 0 }], [ann, 'Ann 1, edited', { greeting_id: 1 }], [bo, 'Bo 5', {}]])) {
            await chats.addFirstMessages({ tree: band, treeSpeaker: null, contents: [by(who, mes, extra)], actor: a });
        }
        await sameAsBefore(chats, band);
        members = [bo.id, ann.id];
        await sameAsBefore(chats, band);
        members = [bo.id];
        await sameAsBefore(chats, band);
        await storeCardGreetings(store, bo, { greetings: [{ id: 5, text: 'Bo 5' }, { id: 0, text: 'Bo 0' }], defaultId: 0 });
        await sameAsBefore(chats, band);
        members = [ann.id, bo.id];
        await sameAsBefore(chats, band);
        await store.close();
    });
}
