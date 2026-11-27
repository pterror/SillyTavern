import assert from 'node:assert/strict';
import { test } from 'node:test';
import { firstMessageStoredEdit } from '../public/scripts/first-message-stored-edit.js';
import { firstMessageView } from '../public/scripts/first-message-view.js';

const { firstMessageState } = await import('./first-message-state.js');
const actor = { user: 'u', session: '0190a1b2-0000-7000-8000-0000000000b1' };
const nodeId = alt => `greeting:${alt.greeting.avatar}:${alt.greeting.id}:${alt.greeting.hash}`;
const page = { first: undefined, count: 1, speaker: 'Cara', sendDate: '', greetingNodeId: nodeId,
    isStored: id => typeof id === 'string' && !id.startsWith('greeting:'), isProvisional: id => typeof id === 'string' && id.startsWith('greeting:') };

test('matches fresh projections with stored edit deltas', async () => {
    const user = await (await import('../tests/converted-user.fixture.js')).emptyUser('first-message-stored-edit-');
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
        let state = await firstMessageState({ store: user.store, tree, actor });
        const view = firstMessageView(state, page);
        assert.equal(view.kind, 'show');
        let first = view.message;
        let edited = sent.node_ids[0];
        for (const text of ['Changed', 'Other', 'Again', 'Hello', 'Hello']) {
            const swipes = chats.firstMessageSwipes;
            chats.firstMessageSwipes = () => { throw Error('full opening projection during edit'); };
            let result;
            try {
                result = await chats.editMessages({ tree, treeSpeaker: speaker, actor,
                    edits: [{ node_id: edited, patch: { mes: text }, finished: true }] });
            } finally { chats.firstMessageSwipes = swipes; }
            assert.equal(result.rejected.length, 0);
            if (result.sameTextSwipes.length) {
                assert.equal(result.first_message_edit, undefined);
                edited = result.sameTextSwipes[0].same.node_id;
                state = await firstMessageState({ store: user.store, tree, actor });
                const reshown = firstMessageView(state, page);
                assert.equal(reshown.kind, 'show');
                first = reshown.message;
                continue;
            }
            if (!result.first_message_edit) continue;
            assert.ok(result.first_message_edit.groups.length <= 2);
            assert.equal(JSON.stringify(result.first_message_edit).includes('Unused'), false);
            const delta = firstMessageStoredEdit(state.first_message_layout, first, result.first_message_edit, nodeId);
            assert.ok(delta);
            const fresh = await firstMessageState({ store: user.store, tree, actor });
            assert.deepEqual(delta.first_message_layout, fresh.first_message_layout);
            const actual = firstMessageView(delta, { ...page, first, count: 2 });
            const expected = firstMessageView(fresh, { ...page, first, count: 2 });
            assert.deepEqual(actual, expected);
            if (actual.kind === 'update') first = { ...first, ...actual.updates };
            const stale = structuredClone(state.first_message_layout);
            stale.find(group => group.group === result.first_message_edit.before[0].group).count++;
            assert.equal(firstMessageStoredEdit(stale, first, result.first_message_edit, nodeId), null);
            state = delta;
        }
        const more = await chats.appendMessages({ tree, treeSpeaker: speaker, after: null, actor,
            contents: [{ name: 'Cara', mes: 'Another root', is_user: false, extra: {} }] });
        state = await firstMessageState({ store: user.store, tree, actor });
        const nextView = firstMessageView(state, page);
        assert.equal(nextView.kind, 'show');
        first = nextView.message;
        const batch = await chats.editMessages({ tree, treeSpeaker: speaker, actor, edits: [
            { node_id: edited, patch: { mes: 'Batch one' }, finished: true },
            { node_id: more.node_ids[0], patch: { mes: 'Batch two' }, finished: true },
        ] });
        assert.equal(batch.first_message_edit.moves.length, 2);
        const projected = firstMessageStoredEdit(state.first_message_layout, first, batch.first_message_edit, nodeId);
        assert.ok(projected);
        const refreshed = await firstMessageState({ store: user.store, tree, actor });
        assert.deepEqual(projected.first_message_layout, refreshed.first_message_layout);
        assert.deepEqual(firstMessageView(projected, { ...page, first }), firstMessageView(refreshed, { ...page, first }));
        // Missing pages remain holes; the edited roots supply their own content.
        const sparse = structuredClone(first);
        const hidden = sparse.swipe_info.findIndex(info => info?.node_id === edited);
        sparse.swipes[hidden] = null;
        sparse.swipe_info[hidden] = null;
        assert.deepEqual(firstMessageStoredEdit(state.first_message_layout, sparse, batch.first_message_edit, nodeId), projected);
        const reply = await chats.editMessages({ tree, treeSpeaker: speaker, actor,
            edits: [{ node_id: sent.node_ids[1], patch: { mes: 'Changed reply' }, finished: true }] });
        assert.equal(reply.first_message_edit, undefined);
    } finally { await user.close(); }
});
