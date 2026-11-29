import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';

import { loadEngine } from '../engine/load.js';
import { fakeOwners } from './chat-test-people.js';
import { storeCardGreetings, storedGreetingModel } from './chat-test-cards.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';

const { ChatEngine } = await import('./chat-engine.js');

const root = fs.mkdtempSync(path.join(testTmpdir(), 'chat-placement-test-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

const ivy = { id: 2n, name: 'Ivy', avatar: 'ivy.png' };
const people = {
    speakers: async (/** @type {bigint[]} */ ids) => new Map([ivy].filter(c => ids.includes(c.id)).map(c => [c.id, c])),
    byAvatar: async (/** @type {string[]} */ avatars) => new Map([ivy].filter(c => avatars.includes(c.avatar)).map(c => [c.avatar, c])),
};
/** @type {any} */ (people).owners = fakeOwners(people);
const a = { user: 'tester', session: '0190a1b2-0000-7000-8000-0000000000d1' };
const said = (/** @type {string} */ mes) => ({ name: mes.startsWith('u') ? 'You' : 'Ivy', is_user: mes.startsWith('u'), is_system: false, mes, extra: {} });

let n = 0;
/**
 * @param {any} engine
 */
async function fresh(engine) {
    const store = await engine.Store.open(path.join(root, `s${n++}`));
    await storeCardGreetings(store, ivy, { greetings: [{ id: 5, text: 'Greeting 1' }], defaultId: 5 });
    const chats = await ChatEngine.open(store, /** @type {any} */ ({ ...people, greetingModel: storedGreetingModel(store) }));
    let clock = 1_760_090_000_000;
    chats.now = () => (clock += 1000);
    const t = ivy.id;
    /** @type {Record<string, string>} */
    const id = {};
    const send = async (/** @type {string | null} */ after, /** @type {string[]} */ texts) => {
        const ids = (await chats.appendMessages({ tree: t, treeSpeaker: ivy, after: after === null ? null : id[after], contents: texts.map(said), actor: a })).node_ids;
        texts.forEach((x, i) => (id[x] = ids[i]));
        return ids;
    };
    const under = async (/** @type {string | null} */ node) => chats.externalIds(await chats.children(t, node === null ? null : (await chats.messageIds([node]))[0]));
    const textsUnder = async (/** @type {string | null} */ node) => {
        const ids = await chats.children(t, node === null ? null : (await chats.messageIds([node]))[0]);
        const stored = await chats.stored(ids);
        return (await chats.decoded(ids.map(x => stored.get(x)))).map((/** @type {any} */ m) => m.mes);
    };
    const visible = async () => {
        const at = (await chats.pointer(a.session))?.at ?? null;
        return (/** @type {any} */ (await chats.load({ tree: t, at }))).messages.map((/** @type {any} */ m) => m.mes);
    };
    const visibleIds = async () => {
        const at = (await chats.pointer(a.session))?.at ?? null;
        return (/** @type {any} */ (await chats.load({ tree: t, at }))).messages.map((/** @type {any} */ m) => m.node_id);
    };
    /** @returns {Promise<string[]>} each parent's messages that are the same message as another under it */
    const duplicates = async () => {
        const found = [];
        /** @type {(bigint | null)[]} */
        const parents = [null];
        while (parents.length) {
            const parent = /** @type {bigint | null} */ (parents.pop());
            const ids = await chats.children(t, parent);
            const seen = new Set();
            for (const identity of await chats.identities(ids)) {
                if (seen.has(identity)) found.push(`${identity} under ${parent}`);
                seen.add(identity);
            }
            parents.push(...ids);
        }
        return found;
    };
    return { store, chats, t, id, send, under, textsUnder, visible, visibleIds, duplicates };
}

for (const [kind, engine] of Object.entries({ native: loadEngine().binding, wasm: loadEngine({ platform: null }).binding })) {
    test(`${kind}: a cut everywhere merges what it moves into the same messages there`, async () => {
        const { store, chats, t, id, send, textsUnder, visible, duplicates } = await fresh(engine);
        await send(null, ['g', 'ux', 'c1', 'u2', 'mine']);
        await send('g', ['c1!']);
        const [c1, u2] = (await chats.appendMessages({ tree: t, treeSpeaker: ivy, after: id.g, contents: [said('c1'), said('u2'), said('theirs')], actor: a })).node_ids;
        await chats.goTo({ tree: t, node_id: id.mine, actor: a });
        assert.deepEqual(await visible(), ['g', 'ux', 'c1', 'u2', 'mine']);

        assert.equal((await chats.cutEverywhere({ tree: t, first: id.ux, last: id.ux, actor: a, confirm: 'any' })).ok, true);
        assert.deepEqual(await duplicates(), []);
        assert.deepEqual(await textsUnder(id.g), ['c1!', 'c1']);
        assert.deepEqual((await chats.externalIds(await chats.children(t, (await chats.messageIds([c1]))[0]))), [u2]);
        assert.deepEqual(await textsUnder(u2), ['theirs', 'mine']);
        assert.deepEqual(await visible(), ['g', 'c1', 'u2', 'mine']);
        await store.close();
    });

    test(`${kind}: a cut from the path merges what it moves and copies into the same messages there`, async () => {
        const { store, chats, t, id, send, textsUnder, visible, visibleIds, duplicates } = await fresh(engine);
        await send(null, ['g', 'ux', 'c1', 'u2']);
        await send('c1', ['u3']);
        await chats.goTo({ tree: t, node_id: id.u2, actor: a });
        const [, theirs] = (await chats.appendMessages({ tree: t, treeSpeaker: ivy, after: id.g, contents: [said('c1'), said('u2'), said('below')], actor: a })).node_ids;
        await chats.goTo({ tree: t, node_id: id.u2, actor: a });
        assert.deepEqual(await visible(), ['g', 'ux', 'c1', 'u2']);

        assert.equal((await chats.cutFromPath({ tree: t, first: id.ux, last: id.ux, actor: a, confirm: 'any' })).ok, true);
        assert.deepEqual(await duplicates(), []);
        assert.deepEqual(await textsUnder(id.g), ['ux', 'c1']);
        assert.deepEqual(await visible(), ['g', 'c1', 'u2']);
        assert.equal((await visibleIds())[2], theirs, 'the session is on the message the moved one merged into');
        assert.deepEqual(await textsUnder(id.c1), ['u3'], 'the cut keeps what is still under the range');
        await store.close();
    });

    test(`${kind}: a graft merges the message it puts under into the same message there`, async () => {
        const { store, chats, t, id, send, textsUnder, duplicates } = await fresh(engine);
        await send(null, ['g', 'u1', 'c1']);
        await send('g', ['mid']);
        const [, keptBelow] = (await chats.appendMessages({ tree: t, treeSpeaker: ivy, after: id.mid, contents: [said('u1'), said('c2')], actor: a })).node_ids;
        const grafted = /** @type {any} */ (await chats.graftMessage({ tree: t, treeSpeaker: ivy, after: id.g, before: id.u1, content: said('mid'), actor: a }));
        assert.equal(grafted.node_id, id.mid, 'the grafted message is the one already there');
        assert.deepEqual(await duplicates(), []);
        assert.deepEqual(await textsUnder(id.g), ['mid']);
        assert.deepEqual(await textsUnder(id.mid), ['u1']);
        const [u1] = await chats.children(t, (await chats.messageIds([id.mid]))[0]);
        assert.deepEqual(await chats.externalIds(await chats.children(t, u1)), [keptBelow, id.c1]);
        await store.close();
    });

    test(`${kind}: an edit that changes only its author merges into the same message`, async () => {
        const { store, chats, t, id, send, under, duplicates } = await fresh(engine);
        await send(null, ['g']);
        const mine = (await chats.appendMessages({ tree: t, treeSpeaker: ivy, after: id.g, contents: [{ ...said('hi'), is_user: true, name: 'You' }], actor: a })).node_ids[0];
        const theirs = (await chats.appendMessages({ tree: t, treeSpeaker: ivy, after: id.g, contents: [said('hi')], actor: a })).node_ids[0];
        assert.deepEqual(await under(id.g), [mine, theirs]);
        const done = await chats.editMessages({ tree: t, treeSpeaker: ivy, edits: [{ node_id: theirs, patch: { is_user: true, name: 'You' }, finished: true }], actor: a });
        assert.deepEqual(done.sameTextSwipes, [{ node_id: theirs, same: { node_id: mine } }]);
        assert.deepEqual(await under(id.g), [mine]);
        assert.deepEqual(await duplicates(), []);
        await store.close();
    });

    test(`${kind}: edits in one request that make two messages the same message leave one`, async () => {
        const { store, chats, t, id, send, textsUnder, duplicates } = await fresh(engine);
        await send(null, ['g', 'c1']);
        await send('g', ['c2']);
        await send('c1', ['u1']);
        await send('c2', ['u2']);
        const done = await chats.editMessages({ tree: t, treeSpeaker: ivy, edits: [
            { node_id: id.c1, patch: { mes: 'same' }, finished: true },
            { node_id: id.c2, patch: { mes: 'same' }, finished: true },
        ], actor: a });
        assert.deepEqual([done.applied, done.sameTextSwipes], [1, [{ node_id: id.c2, same: { node_id: id.c1 } }]]);
        assert.deepEqual(await textsUnder(id.g), ['same']);
        assert.deepEqual(await textsUnder(id.c1), ['u1', 'u2']);
        assert.deepEqual(await duplicates(), []);
        await store.close();
    });

    test(`${kind}: a move keeps messages with other state changes apart and merges those with the same`, async () => {
        const { store, chats, t, id, send, textsUnder, duplicates } = await fresh(engine);
        await send(null, ['g', 'ux']);
        const gold = (/** @type {number} */ value) => [[{ key: 'gold', variable: true, value }]];
        const append = async (/** @type {string} */ after, /** @type {number} */ value) => (await chats.appendMessages({ tree: t, treeSpeaker: ivy, after: id[after], contents: [said('c1')], changes: gold(value), actor: a })).node_ids[0];
        const theirs = await append('g', 1);
        const other = await append('ux', 2);
        const same = await append('ux', 1);
        await chats.appendMessages({ tree: t, treeSpeaker: ivy, after: same, contents: [said('u2')], actor: a });
        assert.equal((await chats.cutEverywhere({ tree: t, first: id.ux, last: id.ux, actor: a, confirm: 'any' })).ok, true);
        assert.deepEqual(await chats.externalIds(await chats.children(t, (await chats.messageIds([id.g]))[0])), [other, theirs]);
        assert.deepEqual(await textsUnder(theirs), ['u2']);
        assert.deepEqual(await duplicates(), []);
        await store.close();
    });

    test(`${kind}: no sequence of operations leaves two messages under one parent the same message`, async () => {
        let seed = 0x5eed;
        const random = () => {
            seed = (seed + 0x6d2b79f5) | 0;
            let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
            x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
            return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
        };
        const pick = (/** @type {any[]} */ xs) => xs[Math.floor(random() * xs.length)];
        const texts = ['ua', 'ub', 'ca', 'cb', 'Greeting 1'];
        const content = () => (random() < 0.15
            ? { name: 'System', is_user: false, is_system: true, mes: 'Tool calls: roll', extra: { tool_invocations: [{ id: pick(['t1', 't2']), name: 'roll', parameters: '{}', result: null }] } }
            : said(pick(texts)));
        const changes = () => pick([null, null, [{ key: 'gold', variable: true, value: 1 }], [{ key: 'gold', variable: true, value: 2 }]]);
        for (let run = 0; run < 12; run++) {
            const { store, chats, t, visibleIds, duplicates } = await fresh(engine);
            /** @returns {Promise<{ id: string, parent: string | null }[]>} */
            const all = async () => {
                const out = [];
                /** @type {(bigint | null)[]} */
                const parents = [null];
                while (parents.length) {
                    const parent = /** @type {bigint | null} */ (parents.pop());
                    const ids = await chats.children(t, parent);
                    const [p] = parent === null ? [null] : await chats.externalIds([parent]);
                    for (const x of await chats.externalIds(ids)) out.push({ id: /** @type {string} */ (x), parent: p });
                    parents.push(...ids);
                }
                return out;
            };
            await chats.appendMessages({ tree: t, treeSpeaker: ivy, after: null, contents: [said('ca')], actor: a });
            const done = [];
            for (let step = 0; step < 30; step++) {
                const nodes = await all();
                const node = pick(nodes);
                const op = pick(['append', 'swipe', 'edit', 'edit', 'select', 'cutEverywhere', 'cutFromPath', 'graft', 'chain']);
                done.push(op);
                if (op === 'append') await chats.appendMessages({ tree: t, treeSpeaker: ivy, after: node?.id ?? null, contents: [content()], changes: [changes()], actor: a });
                else if (op === 'chain') await chats.appendMessages({ tree: t, treeSpeaker: ivy, after: node?.id ?? null, contents: [content(), content()], changes: [changes(), changes()], actor: a });
                else if (op === 'swipe' && node) await chats.appendMessages({ tree: t, treeSpeaker: ivy, after: node.parent, contents: [content()], changes: [changes()], actor: a });
                else if (op === 'edit' && node) await chats.editMessages({ tree: t, treeSpeaker: ivy, edits: [{ node_id: node.id, patch: { mes: pick(texts), is_user: random() < 0.5 }, changes: changes(), finished: random() < 0.8 }], actor: a });
                else if (op === 'select' && node) await chats.goTo({ tree: t, node_id: node.id, actor: a });
                else if ((op === 'cutEverywhere' || op === 'cutFromPath')) {
                    const shown = await visibleIds();
                    if (shown.length) {
                        const fi = Math.floor(random() * shown.length);
                        const li = fi + Math.floor(random() * (shown.length - fi));
                        const cut = /** @type {any} */ (await (op === 'cutEverywhere' ? chats.cutEverywhere.bind(chats) : chats.cutFromPath.bind(chats))({ tree: t, first: shown[fi], last: shown[li], actor: a, confirm: 'any' }));
                        assert.equal(cut.ok, true, `${op} ${JSON.stringify(cut)}`);
                    }
                } else if (op === 'graft' && node?.parent) {
                    await chats.graftMessage({ tree: t, treeSpeaker: ivy, after: node.parent, before: node.id, content: said(pick(texts)), actor: a });
                }
                assert.deepEqual(await duplicates(), [], `run ${run} after ${done.join(', ')}`);
            }
            await store.close();
        }
    });
}
