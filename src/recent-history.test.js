import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { testTmpdir } from '../tests/util/temp-run-root.js';
import { uiWindow } from '../tests/util/ui-window.js';
import { says, userSays } from './chat-test-library.js';

const { ui } = await import('./ui-wiring.js');
const stores = await import('./user-stores.js');
const engineBinding = (await import('../engine/load.js')).loadEngine().binding;
stores.setStoreEngine(() => engineBinding);

const dataRoot = fs.mkdtempSync(path.join(testTmpdir(), 'recent-history-test-'));
const root = path.join(dataRoot, 'default-user');
const directories = { root };
const SESSION = '0190a1b2-0000-7000-8000-0000000000d1';
const OTHER = '0190a1b2-0000-7000-8000-0000000000d2';
// Recent history page bound to chat tab SESSION.
const PAGE = '0190a1b2-0000-7000-8000-0000000000d3';
const VIEW = 'recentHistory.list';


/** @type {Awaited<ReturnType<typeof uiWindow>> | null} */
let shown = null;

/**
 * @param {string} type
 * @param {unknown} payload
 * @param {string} [session] acting tab: the page or its chat tab
 * @returns {Promise<any>} recent history as shown after the action
 */
async function act(type, payload, session = PAGE) {
    shown ??= await uiWindow(ui, { handle: 'default-user', directories }, SESSION, { [PAGE]: SESSION });
    const answer = await shown.act(type, payload, session);
    assert.equal(answer.ok, true, answer.error);
    return structuredClone(shown.view(VIEW, PAGE));
}

const card = (/** @type {string} */ name) => JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name, description: '', personality: '', scenario: '', mes_example: '', first_mes: '', tags: [], extensions: {} } });

try {
    let store = await stores.userStore(directories, 'default-user');
    const me = { user: 'default-user', session: SESSION };
    const rexId = (await store.lib.writeCard({ avatar: 'rex.png' }, card('Rex'))).id;
    const amyId = (await store.lib.writeCard({ avatar: 'amy.png' }, card('Amy'))).id;
    const chatWith = async (/** @type {bigint} */ character) => (await store.chats.start({ people: [{ character }], actor: me })).tree;
    const [rex, amy] = [await chatWith(rexId), await chatWith(amyId)];
    const said = (/** @type {string} */ mes) => (mes.startsWith('u') ? userSays('nobody', 'You', mes) : says(rexId, 'Rex', mes));
    /** @type {Record<string, string>} */
    const id = {};
    const send = async (/** @type {string | null} */ after, /** @type {string[]} */ texts, actor = me, tree = rex) => {
        const made = await store.chats.appendMessages({ tree, after: after === null ? null : id[after], contents: texts.map(said), actor });
        texts.forEach((text, i) => (id[text] = made.node_ids[i]));
    };
    const go = (/** @type {string} */ to) => store.chats.goTo({ tree: rex, node_id: id[to], actor: me });

    await send(null, ['g', 'u1', 'r1']);
    await send('u1', ['r2']);
    await go('r1');
    await send('r1', ['u2', 'r3']);
    await send('r2', ['u3', 'r4']);
    await go('r3');
    await send('u1', ['r5']);
    await send(null, ['a'], { user: 'default-user', session: OTHER }, amy);

    await act('chat.open', { history: String(rex) }, SESSION);
    const entriesOf = (/** @type {any} */ view) => view.entries.map((/** @type {any} */ e) => [e.message.text, e.split, e.others]);

    const one = await act('recentHistory.open', { of: 'chat' });
    assert.equal(one.of, 'chat');
    assert.deepEqual(entriesOf(one), [['r5', null, 0], ['r3', { number: 1 }, 1]], 'tab position first, then lines left at message 1, excluding last-message swipes');
    assert.deepEqual(one.entries[0].chat, { history: String(rex), name: null, people: [{ id: String(rexId), name: 'Rex' }], picture: { images: [{ url: 'img/ai4.png', still: null }], collage: false } });
    assert.equal(one.entries[0].message.nodeId, id.r5);
    assert.equal(one.more, false);

    const expanded = await act('recentHistory.expand', { id: one.entries[1].id, open: true });
    assert.deepEqual(expanded.leaves[expanded.entries[1].id].messages.map((/** @type {any} */ m) => m.text), ['r4']);

    const all = await act('recentHistory.open', { of: 'all' });
    assert.deepEqual(all.entries.map((/** @type {any} */ e) => [e.chat.history, e.message.text]), [
        [String(amy), 'a'],
        [String(rex), 'r5'],
        [String(rex), 'r3'],
    ]);

    {
        const rexNow = () => shown?.view(VIEW, PAGE).entries.find((/** @type {any} */ e) => e.split === null && e.chat.history === String(rex)).message.text;
        await go('r4');
        while (rexNow() !== 'r4') await shown?.pushed();
    }

    const before = await store.chats.recentHistory({ tree: null, limit: 100 });

    await stores.closeUserStores();
    store = await stores.userStore(directories, 'default-user');
    assert.deepEqual(await store.chats.recentHistory({ tree: null, limit: 100 }), before, 'recentHistory survives store reopen');
    console.log('recent history: ok');
} finally {
    await shown?.close();
    await stores.closeUserStores();
    fs.rmSync(dataRoot, { recursive: true, force: true });
}
