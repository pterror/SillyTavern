import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';

import { loadEngine } from '../engine/load.js';
import { fakeOwners } from './chat-test-people.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';

const { ChatEngine } = await import('./chat-engine.js');

const root = fs.mkdtempSync(path.join(testTmpdir(), 'chat-siblings-test-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

const ivy = { id: 2n, name: 'Ivy', avatar: 'ivy.png' };
const greetings = [{ id: 5, text: 'Greeting 1' }, { id: 7, text: 'Greeting 2' }, { id: 9, text: 'Greeting 3' }];
const people = {
    speakers: async (/** @type {bigint[]} */ ids) => new Map([ivy].filter(c => ids.includes(c.id)).map(c => [c.id, c])),
    byAvatar: async (/** @type {string[]} */ avatars) => new Map([ivy].filter(c => avatars.includes(c.avatar)).map(c => [c.avatar, c])),
    greetingModel: async () => ({ greetings, defaultId: 5, defaultEpoch: 0 }),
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
    const chats = await ChatEngine.open(store, /** @type {any} */ (people));
    let clock = 1_760_090_000_000;
    chats.now = () => (clock += 1000);
    const t = ivy.id;
    /** @type {Record<string, string>} */
    const id = {};
    const send = async (/** @type {string | null} */ after, /** @type {string[]} */ given) => {
        const contents = given.map(said);
        const ids = (await chats.appendMessages({ tree: t, treeSpeaker: ivy, after: after === null ? null : id[after], contents, actor: a })).node_ids;
        contents.forEach((x, i) => (id[x.mes] = ids[i]));
    };
    const shown = async () => {
        const at = (await chats.pointer(a.session))?.at ?? null;
        return (await chats.load({ tree: t, at })).messages.map((/** @type {any} */ m) => [m.mes, m.sibling_index, m.sibling_count]);
    };
    return { store, chats, t, id, send, shown };
}

for (const [kind, engine] of Object.entries({ native: loadEngine().binding, wasm: loadEngine({ platform: null }).binding })) {
    test(`${kind}: a message's place among its siblings counts the card greetings no opening holds`, async () => {
        const { store, chats, t, id, send, shown } = await fresh(engine);
        await send(null, ['Greeting 2', 'u1', 'b1']);
        await send('u1', ['b2']);
        assert.deepEqual(await shown(), [['Greeting 2', 1, 3], ['u1', 0, 1], ['b2', 1, 2]]);

        assert.deepEqual(await chats.goToSibling({ tree: t, parent: id.u1, index: 0, actor: a }), { ok: true, node_id: id.b1 });
        assert.deepEqual(await shown(), [['Greeting 2', 1, 3], ['u1', 0, 1], ['b1', 0, 2]]);

        assert.deepEqual(await chats.goToSibling({ tree: t, parent: null, index: 2, actor: a }), { ok: true, node_id: null });
        assert.equal((await chats.pointer(a.session))?.at ?? null, null);
        const [session] = await store.chatQuery('ids', { space: 1, keys: [a.session] });
        assert.equal((await chats.cardChoice(session, t))?.id, 9, 'an unstored greeting is the tab\'s choice of greeting');

        assert.deepEqual(await chats.goToSibling({ tree: t, parent: null, index: 1, actor: a }), { ok: true, node_id: id['Greeting 2'] });
        assert.deepEqual(await shown(), [['Greeting 2', 1, 3], ['u1', 0, 1], ['b1', 0, 2]], 'the opening shows the line under it that ended most recently');

        assert.deepEqual(await chats.goToSibling({ tree: t, parent: id.u1, index: 2, actor: a }), { ok: false, reason: 'unknown node' });
        assert.deepEqual(await chats.goToSibling({ tree: t, parent: null, index: 3, actor: a }), { ok: false, reason: 'unknown node' });
        await store.close();
    });

    test(`${kind}: the siblings beside a message come with the lines a move there shows`, async () => {
        const { store, chats, t, id, send } = await fresh(engine);
        await send(null, ['Greeting 1', 'u1', 'b1', 'u2', 'b3']);
        await send('u1', ['b2']);
        const lines = (/** @type {any} */ near) => near && Object.fromEntries(['before', 'after'].map(side => [side, near[side]?.map((/** @type {any} */ m) => [m.mes, m.sibling_index, m.sibling_count]) ?? null]));

        const [b2, opening, gone] = await chats.nearSiblings({ tree: t, of: [{ node_id: id.b2 }, { node_id: id['Greeting 1'] }, { node_id: '0190a1b2-0000-7000-8000-00000000dead' }], actor: a });
        assert.deepEqual(lines(b2), { before: [['b1', 0, 2], ['u2', 0, 1], ['b3', 0, 1]], after: null }, 'the line under a sibling is the one that ended there');
        assert.deepEqual(lines(opening), { before: [['Greeting 3', 2, 3]], after: [['Greeting 2', 1, 3]] }, 'card greetings no opening holds are siblings, and left goes round');
        assert.equal(gone, null);

        const [greeting] = await chats.nearSiblings({ tree: t, of: [{ greeting: { card: t, id: 7 } }], actor: a });
        assert.deepEqual(lines(greeting), { before: [['Greeting 1', 0, 3], ['u1', 0, 1], ['b2', 1, 2]], after: [['Greeting 3', 2, 3]] });
        assert.equal(greeting?.after?.[0].greeting?.id, 9);
        await store.close();
    });

    test(`${kind}: a message's siblings are all of them, each as a move there shows it, and the line under each is read by name`, async () => {
        const { store, chats, t, id, send } = await fresh(engine);
        await send(null, ['Greeting 1', 'u1', 'b1', 'u2', 'b3']);
        await send('u1', ['b2']);
        await send('u1', ['b4']);
        const places = (/** @type {any} */ list) => list?.map((/** @type {any} */ m) => [m.mes, m.sibling_index, m.sibling_count]) ?? null;

        const [replies, openings, gone] = await chats.siblingsOf({ tree: t, of: [{ node_id: id.b2 }, { greeting: { card: t, id: 9 } }, { node_id: '0190a1b2-0000-7000-8000-00000000dead' }], actor: a });
        assert.deepEqual(places(replies), [['b1', 0, 3], ['b2', 1, 3], ['b4', 2, 3]]);
        assert.deepEqual(replies?.map((/** @type {any} */ m) => m.node_id), [id.b1, id.b2, id.b4]);
        assert.deepEqual(places(openings), [['Greeting 1', 0, 3], ['Greeting 2', 1, 3], ['Greeting 3', 2, 3]]);
        assert.equal(openings?.[0].node_id, id['Greeting 1']);
        assert.equal(openings?.[1].greeting?.id, 7, 'a card greeting no opening holds is the opening the session would show');
        assert.equal(gone, null);

        const [near] = await chats.nearSiblings({ tree: t, of: [{ node_id: id.b2 }], actor: a });
        assert.deepEqual(places(near?.siblings), places(replies));
        assert.deepEqual(places(near?.before), [['b1', 0, 3], ['u2', 0, 1], ['b3', 0, 1]]);
        assert.deepEqual(places(near?.after), [['b4', 2, 3]]);

        const [b1, greeting, none] = await chats.linesUnder({ tree: t, of: [{ node_id: id.b1 }, { greeting: { card: t, id: 7 } }, { node_id: '0190a1b2-0000-7000-8000-00000000dead' }], actor: a });
        assert.deepEqual(places(b1), [['b1', 0, 3], ['u2', 0, 1], ['b3', 0, 1]]);
        assert.deepEqual(places(greeting), [['Greeting 2', 1, 3]]);
        assert.equal(none, null);
        await store.close();
    });

    test(`${kind}: a move beside a message goes to the sibling beside it now, and says when there is none`, async () => {
        const { store, chats, t, id, send, shown } = await fresh(engine);
        await send(null, ['Greeting 1', 'u1', 'b1']);
        await send('u1', ['b2']);
        await send('u1', ['b3']);
        assert.deepEqual(await chats.goBeside({ tree: t, of: { node_id: id.b3 }, side: 'before', actor: a }), { ok: true, node_id: id.b2 });
        assert.equal((await chats.deleteSubtree({ tree: t, node_id: id.b1, actor: a })).ok, true);
        assert.deepEqual(await chats.goBeside({ tree: t, of: { node_id: id.b2 }, side: 'before', actor: a }), { ok: true, node_id: id.b3 }, 'left from the first goes round to the last');
        assert.deepEqual(await chats.goBeside({ tree: t, of: { node_id: id.b3 }, side: 'after', actor: a }), { ok: false, reason: 'no sibling' });
        assert.deepEqual(await shown(), [['Greeting 1', 0, 3], ['u1', 0, 1], ['b3', 1, 2]]);
        assert.deepEqual(await chats.goBeside({ tree: t, of: { node_id: id.b1 }, side: 'after', actor: a }), { ok: false, reason: 'unknown node' });

        assert.deepEqual(await chats.goBeside({ tree: t, of: { node_id: id['Greeting 1'] }, side: 'after', actor: a }), { ok: true, node_id: null });
        assert.deepEqual(await chats.goBeside({ tree: t, of: { greeting: { card: t, id: 7 } }, side: 'before', actor: a }), { ok: true, node_id: id['Greeting 1'] });
        assert.deepEqual(await chats.goToMessage({ tree: t, to: { greeting: { card: t, id: 9 } }, actor: a }), { ok: true, node_id: null });
        assert.deepEqual(await chats.goToMessage({ tree: t, to: { greeting: { card: t, id: 5 } }, actor: a }), { ok: false, reason: 'unknown node' }, 'a greeting a stored opening holds is that opening');
        await store.close();
    });
}
