import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

import { chatLibrary, says, userSays } from './chat-test-library.js';

const library = await chatLibrary('chat-placement-test-');
afterAll(() => library.close());
const { chats, under, restore } = library;
const [ivy, you] = [await library.character('Ivy', [{ id: 5, text: 'Greeting 1' }]), await library.persona('You')];
const a = { user: 'tester', session: '0190a1b2-0000-7000-8000-0000000000d1' };
const said = (/** @type {string} */ mes, extra = {}) => (mes.startsWith('u') ? userSays(you, 'You', mes, extra) : says(ivy, 'Ivy', mes, extra));

async function fresh() {
    const chat = await library.chat([ivy], x => said(x), a);
    const { t } = chat;
    /** @returns {Promise<{ id: string, parent: string | null }[]>} every message of the history */
    const all = async () => {
        const out = [];
        /** @type {(string | null)[]} */
        const parents = [null];
        while (parents.length) {
            const parent = /** @type {string | null} */ (parents.pop());
            const ids = await under(t, parent);
            out.push(...ids.map(id => ({ id, parent })));
            parents.push(...ids);
        }
        return out;
    };
    return {
        ...chat, all,
        visible: () => library.lineTexts(t, a),
        textsUnder: async (/** @type {string | null} */ node) => library.texts(await under(t, node)),
        /** @returns {Promise<string[]>} parents of messages that are equal */
        duplicates: async () => {
            const messages = await all();
            const identities = await chats.identities(/** @type {bigint[]} */ (await chats.messageIds(messages.map(m => m.id))));
            const seen = new Set();
            return messages.flatMap(({ parent }, i) => {
                const place = `${parent} ${identities[i]}`;
                if (seen.has(place)) return [String(parent)];
                seen.add(place);
                return [];
            });
        },
    };
}

test('a cut everywhere merges what it moves into equal messages', async () => {
    const { t, id, send, textsUnder, visible, duplicates } = await fresh();
    await send(null, ['g', 'ux', 'c1', 'u2', 'mine']);
    await send('g', ['c1!']);
    const [c1, u2] = (await chats.appendMessages({ tree: t, after: id.g, contents: ['c1', 'u2', 'theirs'].map(x => said(x)), actor: a })).node_ids;
    await chats.goTo({ tree: t, node_id: id.mine, actor: a });
    assert.deepEqual(await visible(), ['g', 'ux', 'c1', 'u2', 'mine']);

    assert.equal((await chats.cutEverywhere({ tree: t, first: id.ux, last: id.ux, actor: a })).ok, true);
    assert.deepEqual(await duplicates(), []);
    assert.deepEqual(await textsUnder(id.g), ['c1!', 'c1']);
    assert.deepEqual(await under(t, c1), [u2]);
    assert.deepEqual(await textsUnder(u2), ['theirs', 'mine']);
    assert.deepEqual(await visible(), ['g', 'c1', 'u2', 'mine']);
});

test('a cut from one line merges what it moves and copies', async () => {
    const { t, id, send, textsUnder, visible, duplicates } = await fresh();
    await send(null, ['g', 'ux', 'c1', 'u2']);
    await send('c1', ['u3']);
    const [, theirs] = (await chats.appendMessages({ tree: t, after: id.g, contents: ['c1', 'u2', 'below'].map(x => said(x)), actor: a })).node_ids;
    await chats.goTo({ tree: t, node_id: id.u2, actor: a });

    assert.equal((await chats.cutFromPath({ tree: t, first: id.ux, last: id.ux, actor: a })).ok, true);
    assert.deepEqual(await duplicates(), []);
    assert.deepEqual(await textsUnder(id.g), ['ux', 'c1']);
    assert.deepEqual(await visible(), ['g', 'c1', 'u2']);
    assert.equal((await library.line(t, a))[2].node_id, theirs);
    assert.deepEqual(await textsUnder(id.c1), ['u3'], 'the other line stays');
});

test('a message put between two merges into an equal one', async () => {
    const { t, id, send, textsUnder, duplicates } = await fresh();
    await send(null, ['g', 'u1', 'c1']);
    await send('g', ['mid']);
    const [, keptBelow] = (await chats.appendMessages({ tree: t, after: id.mid, contents: [said('u1'), said('c2')], actor: a })).node_ids;
    const grafted = /** @type {any} */ (await chats.graftMessage({ tree: t, after: id.g, before: id.u1, content: said('mid'), actor: a }));
    assert.equal(grafted.node_id, id.mid);
    assert.deepEqual(await duplicates(), []);
    assert.deepEqual(await textsUnder(id.g), ['mid']);
    const [u1, ...others] = await under(t, id.mid);
    assert.deepEqual([others, await under(t, u1)], [[], [keptBelow, id.c1]]);
});

test('an edit of who wrote it merges a message', async () => {
    const { t, id, send, duplicates } = await fresh();
    await send(null, ['g']);
    const [mine] = await send('g', [userSays(you, 'You', 'hi')]);
    const [theirs] = await send('g', [said('hi')]);
    assert.deepEqual(await under(t, id.g), [mine, theirs]);
    const done = await chats.editMessages({ tree: t, edits: [{ node_id: theirs, patch: { is_user: true, speaker: String(you), name: 'You' }, finished: true }], actor: a });
    assert.deepEqual(done.sameTextSwipes, [{ node_id: theirs, same: { node_id: mine } }]);
    assert.deepEqual(await under(t, id.g), [mine]);
    assert.deepEqual(await duplicates(), []);
});

test('edits at once that make messages equal leave one', async () => {
    const { t, id, send, textsUnder, duplicates } = await fresh();
    await send(null, ['g', 'c1', 'u1']);
    await send('g', ['c2', 'u2']);
    const done = await chats.editMessages({ tree: t, edits: [
        { node_id: id.c1, patch: { mes: 'same' }, finished: true },
        { node_id: id.c2, patch: { mes: 'same' }, finished: true },
    ], actor: a });
    assert.deepEqual([done.applied, done.sameTextSwipes], [1, [{ node_id: id.c2, same: { node_id: id.c1 } }]]);
    assert.deepEqual(await textsUnder(id.g), ['same']);
    assert.deepEqual(await textsUnder(id.c1), ['u1', 'u2']);
    assert.deepEqual(await duplicates(), []);
});

test('messages that change what is held differently are not merged', async () => {
    const { t, id, send, textsUnder, duplicates } = await fresh();
    await send(null, ['g', 'ux']);
    const append = async (/** @type {string} */ after, /** @type {number} */ value) => (await chats.appendMessages({ tree: t, after: id[after], contents: [said('c1')], changes: [[{ key: 'gold', value }]], actor: a })).node_ids[0];
    const [theirs, other, same] = [await append('g', 1), await append('ux', 2), await append('ux', 1)];
    await chats.appendMessages({ tree: t, after: same, contents: [said('u2')], actor: a });
    assert.equal((await chats.cutEverywhere({ tree: t, first: id.ux, last: id.ux, actor: a })).ok, true);
    assert.deepEqual(await under(t, id.g), [other, theirs]);
    assert.deepEqual(await textsUnder(theirs), ['u2']);
    assert.deepEqual(await duplicates(), []);
});

test('what was deleted from below a message comes back below the one it merged into', async () => {
    const { t, id, send, textsUnder } = await fresh();
    await send(null, ['g', 'b1', 'u2']);
    await send('g', ['b1x', 'u3', 'c3']);
    await send('b1x', ['u4']);
    await send('b1x', ['u5']);
    const one = /** @type {any} */ (await chats.deleteSubtree({ tree: t, node_id: id.c3, actor: a }));
    const two = /** @type {any} */ (await chats.deleteBelow({ tree: t, node_id: id.b1x, actor: a }));
    assert.deepEqual(two.item, { message: id.u3 });

    const done = await chats.editMessages({ tree: t, edits: [{ node_id: id.b1x, patch: { mes: 'b1' }, finished: true }], actor: a });
    assert.deepEqual(done.sameTextSwipes, [{ node_id: id.b1x, same: { node_id: id.b1 } }]);
    assert.deepEqual([await under(t, id.g), await under(t, id.b1)], [[id.b1], [id.u2]]);
    await restore(two.item);
    assert.deepEqual((await under(t, id.b1)).sort(), [id.u2, id.u3, id.u4, id.u5].sort());
    await restore(one.item);
    assert.deepEqual(await textsUnder(id.u3), ['c3']);
});

test('what was deleted from below messages that merge along comes back too', async () => {
    const { t, id, send, textsUnder } = await fresh();
    await send(null, ['g', 'b1', 'u2']);
    await send('g', ['b1x']);
    const [mine, reply] = (await chats.appendMessages({ tree: t, after: id.b1x, contents: [said('u2'), said('c1')], actor: a })).node_ids;
    const { item } = /** @type {any} */ (await chats.deleteSubtree({ tree: t, node_id: reply, actor: a }));
    await chats.editMessages({ tree: t, edits: [{ node_id: id.b1x, patch: { mes: 'b1' }, finished: true }], actor: a });
    assert.deepEqual(await under(t, id.b1), [id.u2]);
    assert.notEqual(mine, id.u2);
    await restore(item);
    assert.deepEqual(await under(t, id.u2), [reply]);
    assert.deepEqual(await textsUnder(id.u2), ['c1']);
});

test('an opening edited into a greeting keeps what was deleted from below it', async () => {
    const { t, id, send, visible, textsUnder } = await fresh();
    await send(null, [said('Greeting 1, edited', { greeting_id: 5 }), 'u1']);
    const { item } = /** @type {any} */ (await chats.deleteSubtree({ tree: t, node_id: id.u1, actor: a }));
    const { sameTextSwipes: [{ same }] } = /** @type {any} */ (await chats.editMessages({ tree: t, edits: [{ node_id: id['Greeting 1, edited'], patch: { mes: 'Greeting 1' }, finished: true }], actor: a }));
    assert.deepEqual(await textsUnder(null), ['Greeting 1']);
    assert.deepEqual(await under(t, null), [same.node_id]);
    assert.deepEqual(await visible(), ['Greeting 1']);
    await restore(item);
    assert.deepEqual(await under(t, same.node_id), [id.u1]);
});

test('a cut that merges keeps what was deleted from below the merged message', async () => {
    const { t, id, send } = await fresh();
    await send(null, ['g', 'ux', 'c1', 'u2']);
    const [other] = (await chats.appendMessages({ tree: t, after: id.g, contents: [said('c1')], actor: a })).node_ids;
    const reply = /** @type {any} */ (await chats.deleteSubtree({ tree: t, node_id: id.u2, actor: a }));
    await chats.goTo({ tree: t, node_id: id.c1, actor: a });
    const cut = /** @type {any} */ (await chats.cutEverywhere({ tree: t, first: id.ux, last: id.ux, actor: a }));
    assert.deepEqual(await under(t, id.g), [other]);
    await restore(reply.item);
    assert.deepEqual(await under(t, other), [id.u2], 'without the cut coming back first');
    await restore(cut.item);
    assert.deepEqual((await under(t, id.g)).sort(), [other, id.ux].sort());
});

test('no sequence of changes leaves equal messages side by side, or a deletion that can\'t be undone', async () => {
    let seed = 0x5eed;
    const random = () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
        return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };
    const pick = (/** @type {any[]} */ xs) => xs[Math.floor(random() * xs.length)];
    const texts = ['ua', 'ub', 'ca', 'cb', 'Greeting 1'];
    const speakers = [String(ivy), String(you), 'nobody', 'unknown'];
    const content = () => (random() < 0.15
        ? { ...says('nobody', 'System', 'Tool calls: roll', { tool_invocations: [{ id: pick(['t1', 't2']), name: 'roll', parameters: '{}', result: null }] }), is_system: true }
        : said(pick(texts)));
    const changes = () => pick([null, null, [{ key: 'gold', value: 1 }], [{ key: 'gold', value: 2 }]]);
    const deletions = /** @type {const} */ (['deleteSubtree', 'deleteBelow', 'deleteSwipes', 'deleteLine']);
    for (let run = 0; run < 12; run++) {
        const { t, all, duplicates } = await fresh();
        await chats.appendMessages({ tree: t, after: null, contents: [said('ca')], actor: a });
        /** @type {import('./chat-engine.js').BinThing[]} */
        const items = [];
        const done = [];
        for (let step = 0; step < 30; step++) {
            const node = pick(await all());
            const op = pick(['append', 'append', 'swipe', 'edit', 'edit', 'select', 'cutEverywhere', 'cutFromPath', 'graft', 'chain', 'chain', ...(random() < 0.5 ? deletions : [])]);
            done.push(op);
            /** @type {any} */
            let result = null;
            if (op === 'append') await chats.appendMessages({ tree: t, after: node?.id ?? null, contents: [content()], changes: [changes()], actor: a });
            else if (op === 'chain') await chats.appendMessages({ tree: t, after: node?.id ?? null, contents: [content(), content()], changes: [changes(), changes()], actor: a });
            else if (op === 'swipe' && node) await chats.appendMessages({ tree: t, after: node.parent, contents: [content()], changes: [changes()], actor: a });
            else if (op === 'edit' && node) await chats.editMessages({ tree: t, edits: [{ node_id: node.id, patch: { mes: pick(texts), is_user: random() < 0.5, speaker: pick(speakers) }, changes: changes(), finished: random() < 0.8 }], actor: a });
            else if (op === 'select' && node) await chats.goTo({ tree: t, node_id: node.id, actor: a });
            else if (op === 'graft' && node?.parent) await chats.graftMessage({ tree: t, after: node.parent, before: node.id, content: said(pick(texts)), actor: a });
            else if (deletions.includes(op) && node) result = await chats[/** @type {typeof deletions[number]} */ (op)]({ tree: t, node_id: node.id, actor: a });
            else if (op === 'cutEverywhere' || op === 'cutFromPath') {
                const shown = (await library.line(t, a)).map(m => m.node_id);
                if (shown.length) {
                    const fi = Math.floor(random() * shown.length);
                    const li = fi + Math.floor(random() * (shown.length - fi));
                    result = await chats[/** @type {'cutEverywhere' | 'cutFromPath'} */ (op)]({ tree: t, first: shown[fi], last: shown[li], actor: a });
                }
            }
            if (result) assert.equal(result.ok, true, `run ${run}: ${op} ${JSON.stringify(result)}`);
            if (result?.item) items.push(result.item);
            assert.deepEqual(await duplicates(), [], `run ${run} after ${done.join(', ')}`);
        }
        for (const item of items.reverse()) await restore(item);
        const binned = await library.store.chatQuery('bin', { limit: 100 });
        assert.deepEqual(binned.filter((/** @type {any} */ item) => item.thing.history === t), []);
        const back = new Set((await all()).map(m => m.id));
        assert.deepEqual(items.filter(item => 'message' in item && !back.has(item.message)), []);
    }
});
