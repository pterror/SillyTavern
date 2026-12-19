import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

import express from 'express';
import { afterAll, test } from 'bun:test';


const { router: groupsRouter } = await import('./groups.js');

const { convertedUser, writeLibraryCard } = await import('../../tests/converted-user.fixture.js');
const { write: writeCard } = await import('../character-card-parser.js');

const { writeAllSettings } = await import('../settings-store.js');
const { textCountKey } = await import('../../public/scripts/text-count-key.js');

const user = await convertedUser('st-groups-save-partial-test-');
const { directories } = user;
globalThis.DATA_ROOT = user.dataRoot;
writeAllSettings(directories, { main_api: 'textgenerationwebui', power_user: { tokenizer: 'gpt2' }, textgenerationwebui_settings: { type: 'ooba', server_urls: { ooba: '' } } });

function buildTestApp() {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        req.user = { directories, profile: { handle: 'u' } };
        next();
    });
    app.use('/api/groups', groupsRouter);
    return app;
}

async function postJson(app, urlPath, body) {
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const port = server.address().port;
    try {
        const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-ST-Session': 'none' },
            body: JSON.stringify(body),
        });
        const data = await res.json().catch(() => ({}));
        return { status: res.status, data };
    } finally {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
    }
}

/**
 * @param {string} id
 * @returns {object}
 */
async function writeGroupFixture(id) {
    const fixture = {
        id,
        name: 'Original Name',
        members: ['alice.png', 'bob.png'],
        disabled_members: ['bob.png'],
        chat_id: 'chat-1',
        chats: ['chat-1'],
        generation_mode: 0,
        generation_mode_join_prefix: '',
        generation_mode_join_suffix: '',
        activation_strategy: 0,
        auto_mode_delay: 5,
        allow_self_responses: false,
        avatar_url: '',
        fav: false,
        date_last_chat: 1000,
    };
    await user.store.lib.writeGroup(fixture);
    return await readGroupFromDisk(id);
}

async function readGroupFromDisk(id) {
    const [group] = await user.store.lib.groups([id]);
    if (!group) return group;
    const stored = { ...group };
    delete stored.member_thumbnails;
    return stored;
}

const app = buildTestApp();
test('member stored by name resolves to character', async () => {
    const png = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'public', 'img', 'ai4.png'));
    const card = { spec: 'chara_card_v2', spec_version: '2.0', name: 'Bob Named', data: { name: 'Bob Named', first_mes: 'Hi.', alternate_greetings: [], extensions: {} } };
    const json = JSON.stringify(card);
    await writeLibraryCard(user, 'bob-named.png', json, writeCard(png, json));
    await user.store.lib.writeGroup({ id: 'by-name', name: 'Old', members: ['Bob Named', 'nobody.png'], disabled_members: ['Bob Named'], fav: false });
    const [group] = await user.store.lib.groups(['by-name']);
    assert.deepEqual(group.members, ['bob-named.png', 'nobody.png']);
    assert.deepEqual(group.disabled_members, ['bob-named.png']);
    const { status, data } = await postJson(app, '/api/groups/batch', { ids: ['by-name'] });
    assert.equal(status, 200);
    assert.deepEqual(data[0].members, ['bob-named.png', 'nobody.png']);
});

test('save activation_strategy alone', async () => {
    const id = 'group-activation';
    const fixture = await writeGroupFixture(id);
    const { status, data } = await postJson(app, '/api/groups/save-partial', { id, props: { activation_strategy: 2 } });
    assert.equal(status, 200);
    assert.deepEqual(data, { ok: true });
    const onDisk = await readGroupFromDisk(id);
    assert.equal(onDisk.activation_strategy, 2, 'activation_strategy updated');
    assert.deepEqual({ ...onDisk, activation_strategy: fixture.activation_strategy }, fixture, 'other fields unchanged');
});
test('save both generation mode template fields', async () => {
    const id = 'group-templates';
    const fixture = await writeGroupFixture(id);
    const { status: s1, data: d1 } = await postJson(app, '/api/groups/save-partial', { id, props: { generation_mode_join_prefix: '<PREFIX>' } });
    assert.equal(s1, 200);
    assert.deepEqual(Object.keys(d1.text_counts.counts), [textCountKey('<PREFIX>')], 'save returns saved text count');
    const { status: s2 } = await postJson(app, '/api/groups/save-partial', { id, props: { generation_mode_join_suffix: '<SUFFIX>' } });
    assert.equal(s2, 200);
    const onDisk = await readGroupFromDisk(id);
    assert.equal(onDisk.generation_mode_join_prefix, '<PREFIX>');
    assert.equal(onDisk.generation_mode_join_suffix, '<SUFFIX>');
    assert.deepEqual(
        { ...onDisk, generation_mode_join_prefix: fixture.generation_mode_join_prefix, generation_mode_join_suffix: fixture.generation_mode_join_suffix },
        fixture,
        'other fields unchanged',
    );
});
test('save empty avatar_url', async () => {
    const id = 'group-avatar';
    const fixture = { ...await writeGroupFixture(id), avatar_url: 'user/images/custom.png' };
    await user.store.lib.writeGroup(fixture);
    const { status } = await postJson(app, '/api/groups/save-partial', { id, props: { avatar_url: '' } });
    assert.equal(status, 200);
    const onDisk = await readGroupFromDisk(id);
    assert.equal(onDisk.avatar_url, '', 'empty avatar_url written');
    assert.deepEqual({ ...onDisk, avatar_url: fixture.avatar_url }, fixture, 'other fields unchanged');
});
test('save members change alone', async () => {
    const id = 'group-members';
    const fixture = await writeGroupFixture(id);
    const newMembers = ['alice.png', 'bob.png', 'carol.png'];
    const { status, data } = await postJson(app, '/api/groups/save-partial', { id, props: { members: newMembers } });
    assert.equal(status, 200);
    assert.deepEqual(data, { ok: true });
    const onDisk = await readGroupFromDisk(id);
    assert.deepEqual(onDisk.members, newMembers, 'member added');
    assert.deepEqual({ ...onDisk, members: fixture.members }, fixture, 'members save: other fields unchanged');

    const prunedMembers = ['alice.png', 'carol.png'];
    const prunedDisabled = [];
    const { status: s2 } = await postJson(app, '/api/groups/save-partial', { id, props: { members: prunedMembers, disabled_members: prunedDisabled } });
    assert.equal(s2, 200);
    const onDisk2 = await readGroupFromDisk(id);
    assert.deepEqual(onDisk2.members, prunedMembers);
    assert.deepEqual(onDisk2.disabled_members, prunedDisabled);
    assert.deepEqual({ ...onDisk2, members: fixture.members, disabled_members: fixture.disabled_members }, fixture, 'other fields still unchanged');
});
test('id in props ignored', async () => {
    const id = 'group-id-guard';
    const fixture = await writeGroupFixture(id);
    const { status } = await postJson(app, '/api/groups/save-partial', { id, props: { id: 'some-other-id', name: 'Still This Group' } });
    assert.equal(status, 200);
    assert.equal(await readGroupFromDisk('some-other-id'), null, 'no group at spoofed id');
    const onDisk = await readGroupFromDisk(id);
    assert.equal(onDisk.id, id, 'stored id unchanged');
    assert.equal(onDisk.name, 'Still This Group', 'allowed field applied');
    assert.deepEqual({ ...onDisk, name: fixture.name }, fixture, 'other fields unchanged');
});
test('unknown keys and __proto__ dropped', async () => {
    const id = 'group-allowlist-guard';
    const fixture = await writeGroupFixture(id);
    const maliciousProps = JSON.parse('{"__proto__": {"polluted": true}, "someStrayField": "nope", "auto_mode_delay": 30}');
    const { status } = await postJson(app, '/api/groups/save-partial', { id, props: maliciousProps });
    assert.equal(status, 200);
    const onDisk = await readGroupFromDisk(id);
    assert.equal(onDisk.auto_mode_delay, 30, 'allowed field applied');
    assert.equal(onDisk.someStrayField, undefined, 'unknown key not written');
    assert.equal(Object.prototype.polluted, undefined, 'Object.prototype unchanged');
    assert.deepEqual({ ...onDisk, auto_mode_delay: fixture.auto_mode_delay }, fixture, 'other fields unchanged');
});
test('concurrent saves of different fields both kept', async () => {
    const id = 'group-concurrent-fields';
    await writeGroupFixture(id);
    const [first, second] = await Promise.all([
        postJson(app, '/api/groups/save-partial', { id, props: { name: 'Renamed Concurrently' } }),
        postJson(app, '/api/groups/save-partial', { id, props: { fav: true } }),
    ]);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    const onDisk = await readGroupFromDisk(id);
    assert.equal(onDisk.name, 'Renamed Concurrently', 'first edit kept');
    assert.equal(onDisk.fav, true, 'second edit kept');
});
test('unknown id: 404', async () => {
    const { status } = await postJson(app, '/api/groups/save-partial', { id: 'does-not-exist', props: { name: 'x' } });
    assert.equal(status, 404);
});
test('non-object props: 400', async () => {
    const { status } = await postJson(app, '/api/groups/save-partial', { id: 'group-name', props: 'not-an-object' });
    assert.equal(status, 400);
});
test('/members change applied to stored group', async () => {
    const id = 'group-members';
    await writeGroupFixture(id);
    const step = async (op, avatar, extra = {}) => (await postJson(app, '/api/groups/members', { id, op, avatar, ...extra })).data;

    assert.deepEqual(await step('add', 'carol.png'), { members: ['carol.png', 'alice.png', 'bob.png'], disabled_members: ['bob.png'] });
    await step('add', 'dave.png');
    assert.deepEqual((await step('remove', 'alice.png')).members, ['dave.png', 'carol.png', 'bob.png']);
    assert.deepEqual((await step('down', 'dave.png')).members, ['carol.png', 'dave.png', 'bob.png']);
    assert.deepEqual((await step('up', 'bob.png')).members, ['carol.png', 'bob.png', 'dave.png']);
    assert.deepEqual((await step('unmute', 'bob.png')).disabled_members, []);
    assert.deepEqual((await step('mute', 'dave.png')).disabled_members, ['dave.png']);
    assert.deepEqual(await step('replace', 'dave.png', { new_avatar: 'erin.png' }), { members: ['carol.png', 'bob.png', 'erin.png'], disabled_members: ['erin.png'] });
    assert.deepEqual((await step('remove', 'erin.png')).disabled_members, [], 'removed member unmuted');

    const stored = await readGroupFromDisk(id);
    assert.deepEqual(stored.members, ['carol.png', 'bob.png']);
    assert.equal(stored.name, 'Original Name', 'rest of group unchanged');

    const commits = user.store.lib.store.commit;
    let written = 0;
    user.store.lib.store.commit = (...args) => { written++; return commits.apply(user.store.lib.store, args); };
    await step('add', 'carol.png');
    user.store.lib.store.commit = commits;
    assert.equal(written, 0, 'no change, no write');

    assert.equal((await postJson(app, '/api/groups/members', { id, op: 'swap', avatar: 'x.png' })).status, 400);
    assert.equal((await postJson(app, '/api/groups/members', { id: 'nope', op: 'add', avatar: 'x.png' })).status, 404);
});

afterAll(() => user.close());
