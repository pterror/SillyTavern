import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setConfigFilePath } from './util.js';
import { openingMessageEdit } from '../public/scripts/opening-message-edit.js';
import { openingView } from '../public/scripts/opening-view.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
const { openingState } = await import('./opening-state.js');
const actor = { user: 'u', session: '0190a1b2-0000-7000-8000-0000000000b1' };
const nodeId = alt => `greeting:${alt.greeting.avatar}:${alt.greeting.id}:${alt.greeting.hash}`;
const page = { first: undefined, count: 1, speaker: 'Cara', sendDate: '', greetingNodeId: nodeId,
    isStored: id => typeof id === 'string' && !id.startsWith('greeting:'), isProvisional: id => typeof id === 'string' && id.startsWith('greeting:') };

test('stored opening edit deltas match fresh projections without rebuilding the opening projection', async () => {
    const user = await (await import('../tests/converted-user.fixture.js')).emptyUser('opening-message-edit-');
    try {
        const { chats, lib } = user.store;
        await lib.writeCard(user.directories, 'Cara.png', JSON.stringify({ name: 'Cara', spec: 'chara_card_v2', spec_version: '2.0', data: {
            name: 'Cara', description: '', personality: '', scenario: '', first_mes: 'Hello', mes_example: '', alternate_greetings: ['Other', 'Unused'],
            creator_notes: '', system_prompt: '', post_history_instructions: '', tags: [], creator: '', character_version: '', extensions: {},
        } }));
        const [tree] = await user.store.people.trees([{ avatar: 'Cara.png' }]);
        const speaker = (await user.store.people.speakers([tree])).get(tree);
        const sent = await chats.appendMessages({ tree, treeSpeaker: speaker, after: null, actor, contents: [
            { name: 'Cara', mes: 'Hello', is_user: false, extra: {} }, { name: 'You', mes: 'Reply', is_user: true, extra: {} },
        ] });
        /** @type {any} */
        let state = await openingState({ store: user.store, tree, actor });
        const shown = openingView(state, page);
        assert.equal(shown.kind, 'show');
        let first = shown.message;
        for (const text of ['Changed', 'Other', 'Again', 'Hello', 'Hello']) {
            const alternatives = chats.openingAlternatives;
            chats.openingAlternatives = () => { throw Error('full opening projection during edit'); };
            let result;
            try {
                result = await chats.editMessages({ tree, treeSpeaker: speaker, actor,
                    edits: [{ node_id: sent.node_ids[0], patch: { mes: text }, finished: true }] });
            } finally { chats.openingAlternatives = alternatives; }
            assert.equal(result.refused.length, 0);
            if (result.shown.length) {
                assert.equal(result.opening_edit, undefined);
                state = await openingState({ store: user.store, tree, actor });
                const reshown = openingView(state, page);
                assert.equal(reshown.kind, 'show');
                first = reshown.message;
                continue;
            }
            if (!result.opening_edit) continue;
            assert.ok(result.opening_edit.groups.length <= 2);
            assert.equal(JSON.stringify(result.opening_edit).includes('Unused'), false);
            const delta = openingMessageEdit(state.opening_layout, first, result.opening_edit, nodeId);
            assert.ok(delta);
            const fresh = await openingState({ store: user.store, tree, actor });
            assert.deepEqual(delta.opening_layout, fresh.opening_layout);
            const actual = openingView(delta, { ...page, first, count: 2 });
            const expected = openingView(fresh, { ...page, first, count: 2 });
            assert.deepEqual(actual, expected);
            if (actual.kind === 'update') first = { ...first, ...actual.updates };
            const stale = structuredClone(state.opening_layout);
            stale.find(group => group.group === result.opening_edit.before[0].group).count++;
            assert.equal(openingMessageEdit(stale, first, result.opening_edit, nodeId), null);
            state = delta;
        }
        const more = await chats.appendMessages({ tree, treeSpeaker: speaker, after: null, actor,
            contents: [{ name: 'Cara', mes: 'Another root', is_user: false, extra: {} }] });
        state = await openingState({ store: user.store, tree, actor });
        const nextShown = openingView(state, page);
        assert.equal(nextShown.kind, 'show');
        first = nextShown.message;
        const batch = await chats.editMessages({ tree, treeSpeaker: speaker, actor, edits: [
            { node_id: sent.node_ids[0], patch: { mes: 'Batch one' }, finished: true },
            { node_id: more.node_ids[0], patch: { mes: 'Batch two' }, finished: true },
        ] });
        assert.equal(batch.opening_edit.moves.length, 2);
        const projected = openingMessageEdit(state.opening_layout, first, batch.opening_edit, nodeId);
        assert.ok(projected);
        const refreshed = await openingState({ store: user.store, tree, actor });
        assert.deepEqual(projected.opening_layout, refreshed.opening_layout);
        assert.deepEqual(openingView(projected, { ...page, first }), openingView(refreshed, { ...page, first }));
        // Missing pages remain holes; the edited roots supply their own content.
        const sparse = structuredClone(first);
        const hidden = sparse.swipe_info.findIndex(info => info?.node_id === sent.node_ids[0]);
        sparse.swipes[hidden] = null;
        sparse.swipe_info[hidden] = null;
        assert.deepEqual(openingMessageEdit(state.opening_layout, sparse, batch.opening_edit, nodeId), projected);
        const reply = await chats.editMessages({ tree, treeSpeaker: speaker, actor,
            edits: [{ node_id: sent.node_ids[1], patch: { mes: 'Changed reply' }, finished: true }] });
        assert.equal(reply.opening_edit, undefined);
    } finally { await user.close(); }
});
