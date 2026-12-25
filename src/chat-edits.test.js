import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

import { MODE } from './chat-engine.js';
import { chatLibrary, says, userSays } from './chat-test-library.js';

const library = await chatLibrary('chat-edits-test-');
afterAll(() => library.close());
const { store, chats, restore, under, texts, lineTexts, read } = library;
const [cara, ivy, you] = [await library.character('Cara'), await library.character('Ivy'), await library.persona('You')];
const a = { user: 'tester', session: '0190a1b2-0000-7000-8000-0000000000b1' };
const b = { user: 'tester', session: '0190a1b2-0000-7000-8000-0000000000b2' };
const msg = (/** @type {string} */ mes) => (mes.startsWith('u') ? userSays(you, 'You', mes) : says(cara, 'Cara', mes));
const nothingDeleted = { ok: true, item: null };

async function fresh() {
    const chat = await library.chat([cara], msg, a);
    const { t, id } = chat;
    return {
        ...chat,
        visible: (/** @type {typeof a} */ actor) => lineTexts(t, actor),
        replies: async (/** @type {string | null} */ of) => texts(await under(t, of === null ? null : id[of])),
        deleted: (/** @type {string} */ first) => ({ ok: true, item: { message: id[first] } }),
    };
}

/** What a history shows: its messages with all they hold, and its bookmarks. */
async function shape(/** @type {bigint} */ tree) {
    /** @returns {Promise<object[]>} */
    const below = async (/** @type {string | null} */ parent) => {
        const ids = await under(tree, parent);
        const messages = await read(ids);
        return Promise.all(ids.map(async (node, i) => ({ node, message: messages[i], held: await chats.stateAt({ tree, at: node }), below: await below(node) })));
    };
    return { messages: await below(null), held: await chats.stateAt({ tree, at: null }), bookmarks: (await chats.bookmarks({ tree, limit: 100 })).rows };
}

test('deleting from a message on takes only what no other line has', async () => {
    const { t, id, send, visible, replies, deleted } = await fresh();
    await send(null, ['g', 'u1', 'b1', 'u2', 'b2']);
    await send('u1', ['b1x', 'u2x'], b);

    assert.deepEqual(await chats.deletePath({ tree: t, node_id: id.u2, actor: a }), deleted('u2'));
    assert.deepEqual(await visible(a), ['g', 'u1', 'b1']);
    assert.deepEqual(await replies('b1'), []);
    assert.deepEqual(await chats.deletePath({ tree: t, node_id: id.g, actor: a }), deleted('b1'));
    assert.deepEqual(await visible(a), ['g', 'u1']);
    assert.deepEqual(await visible(b), ['g', 'u1', 'b1x', 'u2x']);
    assert.deepEqual(await chats.deletePath({ tree: t, node_id: id.u2x, actor: a }), { ok: false, reason: 'not on the path' });
    assert.deepEqual(await chats.deletePath({ tree: t, node_id: id.u1, actor: a }), nothingDeleted);
    assert.deepEqual(await replies('u1'), ['b1x']);
});

test('tabs in what is deleted move to what is above it', async () => {
    const { t, id, send, visible, replies, deleted } = await fresh();
    await send(null, ['g', 'u1', 'c1', 'c2']);
    await send('u1', ['d1', 'd2'], b);
    assert.deepEqual(await chats.deleteSubtree({ tree: t, node_id: id.c1, actor: a }), deleted('c1'));
    assert.deepEqual(await replies('u1'), ['d1']);
    assert.deepEqual(await visible(a), ['g', 'u1']);
    assert.deepEqual(await visible(b), ['g', 'u1', 'd1', 'd2']);
    assert.deepEqual(await chats.deleteSwipes({ tree: t, node_id: id.d1, actor: a }), deleted('d1'));
    assert.deepEqual(await visible(b), ['g', 'u1']);
    assert.deepEqual(await chats.deleteBelow({ tree: t, node_id: id.g, actor: a }), deleted('u1'));
    assert.deepEqual(await chats.deleteBelow({ tree: t, node_id: id.g, actor: a }), nothingDeleted);
    assert.deepEqual(await chats.deleteSwipes({ tree: t, node_id: id.g, actor: a }), deleted('g'));
    assert.deepEqual(await replies(null), []);
    assert.deepEqual(await chats.pointer(a.session), { tree: t, at: null });
    assert.equal((await chats.firstMessageSwipes({ tree: t, actor: a })).has_saved_chats, false);
});

test('one deletion of several lines is one item, and comes back whole', async () => {
    const { t, id, send, replies } = await fresh();
    await send(null, ['g', 'u1', 'b1', 'u2', 'b2']);
    await send('u1', ['b1x', 'u3']);
    await send('u1', ['b1y']);
    await chats.createBookmark({ tree: t, node_id: id.b1, name: 'Pinned', mode: MODE.pinned, actor: a });
    await chats.createBookmark({ tree: t, node_id: id.u3, name: 'Following', actor: a });
    await chats.hold({ tree: t, at: id.b1x, set: { scenario: 'An inn.' }, actor: a });
    const before = await shape(t);
    const [b1, b1x, b1y] = await chats.messageIds([id.b1, id.b1x, id.b1y]);

    const { item } = /** @type {any} */ (await chats.deleteBelow({ tree: t, node_id: id.u1, actor: a }));
    assert.deepEqual(item, { message: id.b1 });
    assert.deepEqual(await replies('u1'), []);
    assert.deepEqual((await chats.bookmarks({ tree: t, limit: 10 })).rows, []);
    const [listed] = await store.chatQuery('bin', { limit: 1 });
    assert.deepEqual(listed.thing, { message: b1, history: t });
    const along = await store.chatQuery('binContents', { message: b1, limit: 10 });
    assert.deepEqual(along.map((/** @type {any} */ thing) => thing.message), [b1x, b1y]);

    await restore(item);
    assert.deepEqual(await shape(t), before);
});

test('a message in the recycle bin is not in its chat', async () => {
    const { t, id, send } = await fresh();
    await send(null, ['g', 'u1', 'b1']);
    const { item } = /** @type {any} */ (await chats.deleteSubtree({ tree: t, node_id: id.u1, actor: a }));
    for (const node_id of [id.u1, id.b1]) {
        assert.equal(await chats.load({ tree: t, at: node_id }), null);
        assert.equal(await chats.swipes({ node_id }), null);
        assert.equal(await chats.stateAt({ tree: t, at: node_id }), null);
        assert.deepEqual(await Array.fromAsync(chats.lineUp({ tree: t, at: node_id })), []);
        assert.deepEqual(await chats.goTo({ tree: t, node_id, actor: a }), { ok: false, reason: 'unknown node' });
        assert.deepEqual(await chats.nearSiblings({ tree: t, of: [{ node_id }], actor: a }), [null]);
        assert.deepEqual(await chats.deleteSubtree({ tree: t, node_id, actor: a }), { ok: false, reason: 'unknown node' });
        assert.deepEqual(await chats.appendMessages({ tree: t, after: node_id, contents: [msg('b9')], actor: a }), { ok: false, reason: 'unknown anchor', node_ids: [] });
    }
    await restore(item);
    assert.deepEqual((await chats.load({ tree: t, at: id.b1 }))?.messages.map(m => m.mes), ['g', 'u1', 'b1']);
});

test('a whole history goes to the recycle bin and comes back with its tabs', async () => {
    const { t, id, send, visible } = await fresh();
    const other = await fresh();
    await send(null, ['g', 'u1', 'b1']);
    await send('u1', ['b1x'], b);
    await other.send(null, ['h'], b);
    await chats.createBookmark({ tree: t, node_id: id.u1, name: 'Here', mode: MODE.pinned, actor: a });
    const before = await shape(t);
    assert.deepEqual(await chats.pointer(a.session), { tree: t, at: id.b1 });

    const { item } = /** @type {any} */ (await chats.deleteTree({ tree: t, actor: a }));
    assert.deepEqual(item, { entity: String(t) });
    assert.equal(await chats.pointer(a.session), null);
    assert.equal((await chats.pointer(b.session))?.tree, other.t);
    assert.deepEqual((await chats.recentHistory({ tree: null, limit: 100 })).entries.filter(entry => entry.tree === t), []);
    assert.equal(await chats.load({ tree: t, at: id.b1 }), null);

    await restore(item);
    assert.deepEqual(await chats.pointer(a.session), { tree: t, at: id.b1 });
    assert.deepEqual(await visible(a), ['g', 'u1', 'b1']);
    assert.deepEqual(await shape(t), before);
});

test('steps back leave out a history in the recycle bin', async () => {
    const [one, two, three] = [await fresh(), await fresh(), await fresh()];
    for (const each of [one, two, three]) await each.send(null, ['g']);
    const { item } = /** @type {any} */ (await chats.deleteTree({ tree: two.t, actor: b }));
    assert.deepEqual(await chats.step({ back: true, actor: a }), { ok: true, tree: one.t, at: one.id.g });
    await restore(item);
    assert.deepEqual(await chats.step({ back: false, actor: a }), { ok: true, tree: two.t, at: two.id.g });
});

test('a cut from one line copies what other lines still have', async () => {
    const { t, id, send, visible, replies } = await fresh();
    await send(null, ['g', 'u1', 'b1', 'u2', 'b2', 'u3']);
    await chats.goTo({ tree: t, node_id: id.b2, actor: b });
    await send('b2', ['u3x'], b);
    await chats.hold({ tree: t, at: id.b2, set: { mood: 'calm', hp: 5 }, actor: a });
    await chats.hold({ tree: t, at: id.b2, unset: ['mood'], actor: a });
    const held = (await chats.stateAt({ tree: t, at: id.u3 }))?.state;

    const cut = /** @type {any} */ (await chats.cutFromPath({ tree: t, first: id.b1, last: id.u2, actor: a }));
    assert.deepEqual([cut.ok, cut.item, Object.keys(cut.copied)], [true, null, [id.b2]]);
    assert.deepEqual(await visible(a), ['g', 'u1', 'b2', 'u3']);
    assert.deepEqual((await library.line(t, a)).map(m => m.node_id), [id.g, id.u1, cut.copied[id.b2], id.u3]);
    assert.deepEqual(await visible(b), ['g', 'u1', 'b1', 'u2', 'b2', 'u3x']);
    assert.deepEqual(await replies('u1'), ['b1', 'b2']);
    assert.deepEqual(await replies('b2'), ['u3x']);
    assert.deepEqual((await chats.stateAt({ tree: t, at: id.u3 }))?.state, held);
});

test('a cut that no other line has goes to the recycle bin without what followed it', async () => {
    const { t, id, send, visible, replies, deleted } = await fresh();
    await send(null, ['g', 'u1', 'b1', 'u2', 'b2']);
    assert.deepEqual(await chats.cutFromPath({ tree: t, first: id.u1, last: id.b1, actor: a }), { ...deleted('u1'), undo: { moved: [{ message: id.u2, under: id.b1, after: null }], made: null } });
    assert.deepEqual(await visible(a), ['g', 'u2', 'b2']);
    assert.deepEqual(await chats.cutFromPath({ tree: t, first: id.b2, last: id.b2, actor: a }), deleted('b2'));
    assert.deepEqual(await visible(a), ['g', 'u2']);
    await restore({ message: id.u1 });
    assert.deepEqual((await replies('g')).sort(), ['u1', 'u2']);
    assert.deepEqual([await replies('u1'), await replies('b1')], [['b1'], []]);
});

test('what a cut did is undone as it was, but nothing goes below itself', async () => {
    const { t, id, send, visible, replies } = await fresh();
    await send(null, ['g', 'u1', 'b1', 'u2', 'b2']);
    await chats.goTo({ tree: t, node_id: id.b1, actor: b });
    await send('b1', ['u2x'], b);
    const before = await shape(t);
    const lines = async () => [await visible(a), await visible(b)];
    const shown = await lines();
    const undone = async (/** @type {any} */ { item, undo }) => {
        if (item) await restore(item);
        if (undo) assert.deepEqual(await chats.undoCut({ tree: t, ...undo, actor: a }), { ok: true });
        await chats.goTo({ tree: t, node_id: id.b2, actor: a });
        await chats.goTo({ tree: t, node_id: id.u2x, actor: b });
        assert.deepEqual([await shape(t), await lines()], [before, shown]);
    };
    const cut = /** @type {any} */ (await chats.cutFromPath({ tree: t, first: id.b1, last: id.b1, actor: a }));
    assert.equal(cut.item, null);
    assert.deepEqual(await visible(a), ['g', 'u1', 'u2', 'b2']);
    await undone(cut);
    await undone(await chats.cutEverywhere({ tree: t, first: id.u1, last: id.b1, actor: a }));

    const copying = /** @type {any} */ (await chats.cutFromPath({ tree: t, first: id.u1, last: id.u1, actor: a }));
    assert.deepEqual(Object.keys(copying.copied), [id.b1]);
    assert.deepEqual(await replies('g'), ['u1', 'b1']);
    await undone(copying);
    assert.equal((await chats.putBack({ tree: t, message: id.u1, under: id.b2, after: null, actor: a })).ok, false);
});

test('a cut everywhere closes the gap in every line', async () => {
    const { t, id, send, visible, replies, deleted } = await fresh();
    await send(null, ['g', 'u1', 'b1', 'u2', 'b2']);
    await chats.goTo({ tree: t, node_id: id.b1, actor: b });
    await send('b1', ['u2x'], b);
    const { ok, item } = /** @type {any} */ (await chats.cutEverywhere({ tree: t, first: id.u1, last: id.b1, actor: a }));
    assert.deepEqual({ ok, item }, deleted('u1'));
    assert.deepEqual(await visible(a), ['g', 'u2', 'b2']);
    assert.deepEqual(await visible(b), ['g', 'u2x']);
    assert.deepEqual(await replies('g'), ['u2', 'u2x']);
    const listed = async () => (await chats.chatList({ tree: t, limit: 5 })).rows.find(row => row.at === id.b2);
    let row = await listed();
    // The store counts the messages after a cut again in the background.
    while (row?.count_estimate) row = await listed();
    assert.equal(row?.message_count, 3);
});

test('a copied message keeps who speaks, all it says and what it holds', async () => {
    const { t, id, send } = await fresh();
    const said = [
        { ...says(ivy, 'Ivy', 'one', { model: 'm', reasoning: 'why' }), title: 'T' },
        { ...userSays(you, 'You', 'two'), send_date: 'May 1, 2025 10:00am' },
        says('nobody', 'Narrator', 'three'),
        says('unknown', 'Someone', 'four'),
        userSays('unknown', 'Me', 'five'),
        says(ivy, 'Ivy', 'changed to nobody'),
        says('nobody', 'Narrator', 'changed to Ivy'),
    ];
    const names = said.map(m => m.mes);
    await send(null, ['g', 'u1', ...said, 'end']);
    await send('changed to Ivy', ['other end'], b);
    await chats.editMessages({ tree: t, edits: [
        { node_id: id['changed to nobody'], patch: { speaker: 'nobody' } }, { node_id: id['changed to Ivy'], patch: { speaker: String(ivy), name: 'Ivy' } },
    ], actor: a });
    await chats.hold({ tree: t, at: id.one, set: { scenario: 'An inn.' }, actor: a });
    assert.equal(await chats.recordItemization({ node_id: id.one, entry: { rawPrompt: 'p' } }), 'written');
    const originals = names.map(mes => id[mes]);
    const before = await read(originals);
    assert.deepEqual(before.map(m => m.speaker), [String(ivy), String(you), 'nobody', 'unknown', 'unknown', 'nobody', String(ivy)]);

    const { copied } = /** @type {any} */ (await chats.cutFromPath({ tree: t, first: id.u1, last: id.u1, actor: a }));
    assert.deepEqual(Object.keys(copied), originals);
    const copies = originals.map(node => copied[node]);
    assert.deepEqual(await read(copies), before);
    const identities = async (/** @type {string[]} */ nodes) => chats.identities(/** @type {bigint[]} */ (await chats.messageIds(nodes)));
    assert.deepEqual(await identities(copies), await identities(originals));
    assert.equal((await chats.stateAt({ tree: t, at: id.end }))?.state.scenario, 'An inn.');
    assert.deepEqual((await chats.readItemization({ node_id: copies[0] }))?.entry, { rawPrompt: 'p' });
});

test('an edit can change who speaks', async () => {
    const { t, id, send, replies } = await fresh();
    await send(null, ['g', 'u1', 'b1']);
    const edit = async (/** @type {object} */ patch) => {
        assert.deepEqual((await chats.editMessages({ tree: t, edits: [{ node_id: id.b1, patch }], actor: a })).rejected, []);
        const [{ speaker, name, mes }] = await read([id.b1]);
        return [speaker, name, mes];
    };
    assert.deepEqual(await edit({ speaker: String(ivy), name: 'Ivy' }), [String(ivy), 'Ivy', 'b1']);
    assert.deepEqual(await edit({ speaker: 'nobody', name: 'Narrator' }), ['nobody', 'Narrator', 'b1']);
    assert.deepEqual(await edit({ mes: 'b1!' }), ['nobody', 'Narrator', 'b1!']);
    assert.deepEqual(await edit({ speaker: 'unknown' }), ['unknown', 'Narrator', 'b1!']);
    assert.deepEqual(await edit({ speaker: String(cara), name: 'Cara' }), [String(cara), 'Cara', 'b1!']);
    const again = (await chats.appendMessages({ tree: t, after: id.u1, contents: [msg('b1!')], actor: a })).node_ids;
    assert.deepEqual([again, await replies('u1')], [[id.b1], ['b1!']], 'it is the message that character says');
    await assert.rejects(edit({ speaker: 'Cara' }), /needs a speaker/);
});

test('a tab goes back down the line it chose at each fork', async () => {
    const { t, id, send, visible } = await fresh();
    const goes = async (/** @type {string | null} */ to) => {
        await chats.goTo({ tree: t, node_id: to === null ? null : id[to], actor: a });
        return visible(a);
    };
    await send(null, ['g', 'u1', 'b1', 'u2', 'b2']);
    await send('u1', ['b1x'], b);
    await send('u2', ['b2x', 'u3x'], b);
    assert.deepEqual(await goes('b2'), ['g', 'u1', 'b1', 'u2', 'b2']);
    assert.deepEqual(await goes('b2x'), ['g', 'u1', 'b1', 'u2', 'b2x', 'u3x']);
    assert.deepEqual(await goes('b2'), ['g', 'u1', 'b1', 'u2', 'b2']);
    assert.deepEqual(await goes('b1x'), ['g', 'u1', 'b1x']);
    assert.deepEqual(await goes('b1'), ['g', 'u1', 'b1', 'u2', 'b2']);

    await send(null, ['g2']);
    await send('g2', ['u9'], b);
    assert.deepEqual(await goes(null), []);
    assert.deepEqual(await goes('g2'), ['g2', 'u9']);
    assert.deepEqual(await goes('g'), ['g', 'u1', 'b1', 'u2', 'b2']);
});

test('an edit can name just the fields it changes', async () => {
    const { t, id, send, replies } = await fresh();
    await send(null, ['g', 'u1', 'b1']);
    await send('u1', ['b1x'], b);
    const edit = (/** @type {object} */ change) => chats.editMessages({ tree: t, edits: [{ node_id: id.b1x, ...change }], actor: a });
    const now = async () => (await read([id.b1x]))[0];
    const stored = await now();
    const done = { ok: true, applied: 1, rejected: [], sameTextSwipes: [] };
    assert.deepEqual(await edit({ patch: { mes: 'b1x edited', extra: { note: 1 } } }), done);
    assert.deepEqual(await replies('u1'), ['b1', 'b1x edited']);
    assert.deepEqual(await now(), { ...stored, mes: 'b1x edited', extra: { note: 1 } });
    await edit({ patch: { 'extra.bias': 'b' }, unset: ['extra.missing'] });
    assert.deepEqual((await now()).extra, { note: 1, bias: 'b' });
    await edit({ unset: ['extra.bias'] });
    assert.deepEqual((await now()).extra, { note: 1 });
    await edit({ unset: ['extra'] });
    assert.equal((await now()).extra, undefined);
    const before = await store.chatQuery('nextIds', {});
    assert.deepEqual(await edit({ patch: { mes: 'b1x edited' } }), done);
    assert.deepEqual(await store.chatQuery('nextIds', {}), before);
    const { rejected } = await chats.editMessages({ tree: t, edits: [
        { node_id: id.b1, patch: { mes: '' } }, { node_id: 'no-such-message', patch: { mes: 'x' } }, { node_id: id.b1 },
    ], actor: a });
    assert.deepEqual(rejected.map((/** @type {any} */ r) => r.reason), ['refused to blank stored text', 'unknown node', 'no content']);
});

test('no two bookmarks of a history have the same name', async () => {
    const { t, id, send } = await fresh();
    await send(null, ['g', 'u1']);
    const mark = async (/** @type {object} */ p) => /** @type {any} */ (await chats.createBookmark({ tree: t, node_id: id.u1, name: 'Morning', actor: a, ...p }));
    assert.ok((await mark({ node_id: id.g })).ok);
    assert.deepEqual(await mark({}), { ok: false, reason: 'name taken' });
    const second = await mark({ suggested: true });
    assert.equal(second.name, 'Morning (2)');
    const rename = (/** @type {string | null} */ name) => chats.changeBookmark({ tree: t, bookmark: String(second.bookmark), change: { name } });
    assert.deepEqual(await rename('Morning'), { ok: false, reason: 'name taken' });
    assert.deepEqual(await rename(null), { ok: false, reason: 'a chat needs a name' });
    assert.deepEqual(await rename('Noon'), { ok: true, name: 'Noon' });
    assert.deepEqual((await chats.bookmarks({ tree: t, limit: 10 })).rows.map(row => row.name), ['Morning', 'Noon']);
    assert.ok((await mark({ tree: (await fresh()).t, node_id: null })).ok, 'another history may have it');
});

/** Messages for `importChat`, without alternatives. */
const only = (/** @type {string[]} */ ...given) => given.map(mes => ({ contents: [msg(mes)], selected: 0 }));

test('importing a chat under a name that is taken keeps both', async () => {
    const { t } = await fresh();
    const [first, second] = /** @type {any[]} */ ([
        await chats.importChat({ tree: t, name: 'Imported', messages: only('g', 'reply'), actor: a }),
        await chats.importChat({ tree: t, name: 'Imported', messages: only('g', 'another reply'), actor: a }),
    ]);
    assert.deepEqual([first.name, second.name], ['Imported', 'Imported (2)']);
    assert.notEqual(second.bookmark, first.bookmark);
    assert.equal(second.node_ids[0], first.node_ids[0], 'what is the same is stored once');
    assert.deepEqual(await texts(first.node_ids), ['g', 'reply']);
});

test('an import moves no tab', async () => {
    const { t } = await fresh();
    const before = await chats.pointer(a.session);
    const imported = async (/** @type {string[]} */ ...given) => /** @type {any} */ (await chats.importChat({ tree: t, name: null, messages: only(...given), actor: a })).node_ids.at(-1);
    const [end, other] = [await imported('g', 'u1'), await imported('h')];
    assert.deepEqual(await chats.pointer(a.session), before);
    const landing = () => chats.landingOf(t, { user: a.user, session: null });
    assert.deepEqual(await chats.rememberUserPosition({ tree: t, at: end, user: a.user }), { ok: true });
    assert.equal(await landing(), end);
    assert.deepEqual(await chats.rememberUserPosition({ tree: t, at: 'no-such-message', user: a.user }), { ok: false, reason: 'unknown node' });
    await chats.goTo({ tree: t, node_id: other, actor: b });
    assert.equal(await landing(), other);
});

test('an import has alternatives, and its end holds what it is given', async () => {
    const { t } = await fresh();
    const messages = [...only('g', 'u1'), { contents: ['r0', 'r1', 'r2'].map(msg), selected: 1 }, ...only('u2')];
    const { node_ids: nodes } = /** @type {any} */ (await chats.importChat({ tree: t, name: 'Imported', messages, set: { scenario: 'An inn.' }, actor: a }));
    const loaded = /** @type {any} */ (await chats.load({ tree: t, at: nodes[3] }));
    assert.deepEqual(loaded.messages.map((/** @type {any} */ m) => [m.mes, m.sibling_index, m.sibling_count]), [['g', 0, 1], ['u1', 0, 1], ['r1', 1, 3], ['u2', 0, 1]]);
    assert.equal(loaded.metadata.scenario, 'An inn.');
    assert.equal((await chats.stateAt({ tree: t, at: nodes[2] }))?.state.scenario, undefined);
    const swipes = await chats.swipes({ node_id: nodes[2], offset: 0, limit: 10 });
    assert.deepEqual([swipes?.total, swipes?.selected, swipes?.swipes.map(x => x.mes)], [3, 1, ['r0', 'r1', 'r2']]);
});
