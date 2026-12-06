import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { write as writeCardIntoPng } from './character-card-parser.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';
import { TYPE } from './library-codes.js';
import { MODE } from './chat-engine.js';
import { DEVICE_FIELDS, deviceRecord, deviceSeen, readPlaces, writePlace } from './settings-places.js';
import { LEVELS, resolveField } from './settings-cascade.js';

const stores = await import('./user-stores.js');
const { loadEngine } = await import('../engine/load.js');
const engineBinding = loadEngine().binding;
stores.setStoreEngine(() => engineBinding);
afterAll(() => stores.closeUserStores());

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = fs.mkdtempSync(path.join(testTmpdir(), 'st-settings-places-test-'));
const directories = { characters: path.join(root, 'characters'), chats: path.join(root, 'chats'), root, files: path.join(root, 'user', 'files') };
for (const dir of [directories.characters, directories.chats, directories.files]) fs.mkdirSync(dir, { recursive: true });
const avatar = 'aria.png';
const cardJson = JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', name: 'Aria', data: { name: 'Aria', first_mes: '', alternate_greetings: [], extensions: {} } });
fs.writeFileSync(path.join(directories.characters, avatar), writeCardIntoPng(fs.readFileSync(path.join(__dirname, '..', 'public', 'img', 'ai4.png')), cardJson));
const store = await stores.userStore(directories);
await store.lib.writeCard(directories, avatar, cardJson);
const [tree] = await store.people.trees([{ avatar }]);
const treeSpeaker = (await store.people.byAvatar([avatar])).get(avatar) ?? null;
const actor = { user: 'u', session: '018f0000-0000-7000-8000-000000000001' };
const model = { statements: {} };
const catalog = { groupOf: () => null, bundle: () => undefined, profile: () => undefined };

/**
 * @param {string | null} parent
 * @param {string} mes
 */
async function append(parent, mes) {
    const done = await store.chats.appendMessages({ tree, treeSpeaker, after: parent, contents: [{ name: 'User', is_user: true, mes }], actor });
    assert.ok(done.ok);
    return done.node_ids[0];
}

const lineAt = async (/** @type {string} */ node) => ({ tree, at: (await store.chats.messageIds([node]))[0] });
const resolveAt = async (/** @type {string} */ node, /** @type {string} */ name, extra = {}) => {
    const places = await readPlaces(store, model, { line: await lineAt(node), avatar, ...extra });
    return resolveField([...places, { level: 'user', overrides: { [name]: 'user' } }], name, catalog);
};

test('a statement at a message holds under it, on that branch only', async () => {
    const top = await append(null, 'top');
    const left = await append(top, 'left');
    const leftChild = await append(left, 'left child');
    const right = await append(top, 'right');
    await writePlace(store, { level: 'chat' }, { set: { theme: 'at top' } }, { actor, line: { tree, at: top } });
    await writePlace(store, { level: 'chat' }, { set: { theme: 'at left' } }, { actor, line: { tree, at: left } });
    for (const [node, theme] of [[top, 'at top'], [left, 'at left'], [leftChild, 'at left'], [right, 'at top']]) {
        const r = await resolveAt(node, 'theme');
        assert.equal(r.value, theme, node);
        assert.equal(r.level, 'chat');
    }
    await writePlace(store, { level: 'chat' }, { delete: ['theme'] }, { actor, line: { tree, at: left } });
    assert.equal((await resolveAt(leftChild, 'theme')).value, 'at top');
    const shown = await store.chats.metadata(tree, (await lineAt(leftChild)).at);
    assert.equal(Object.keys(shown).some(key => key.startsWith('setting:')), false);
});

test('a pinned bookmark’s statements hold below it on its branch; a following one’s do not', async () => {
    const start = await append(null, 'start');
    const mid = await append(start, 'mid');
    const below = await append(mid, 'below');
    const aside = await append(start, 'aside');
    const pinned = await store.chats.createBookmark({ tree, node_id: mid, name: 'pinned', mode: MODE.pinned, actor });
    const following = await store.chats.createBookmark({ tree, node_id: below, name: 'following', mode: MODE.following, actor });
    assert.ok(pinned.ok && following.ok);
    await writePlace(store, { level: 'bookmarks', id: `bookmark:${pinned.bookmark}` }, { set: { voice: 'pinned' } }, { actor, line: { tree, at: null } });
    await writePlace(store, { level: 'bookmarks', id: `bookmark:${following.bookmark}` }, { set: { voice: 'following' } }, { actor, line: { tree, at: null } });
    const r = await resolveAt(below, 'voice');
    assert.deepEqual([r.value, r.level, r.place], ['pinned', 'bookmarks', `bookmark:${pinned.bookmark}`]);
    assert.equal((await resolveAt(aside, 'voice')).value, 'user');
    assert.equal((await resolveAt(start, 'voice')).value, 'user');
});

test('a device’s record is made with its first statement, and every level is read', async () => {
    const device = '0d0e0f00-1111-4222-8333-444455556666';
    const tab = '018f0000-0000-7000-8000-0000000000aa';
    const phone = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36';
    assert.equal(await store.lib.entity(TYPE.device, device), null);
    await writePlace(store, { level: 'device', id: device }, { set: { look: 'device' } }, { actor, userAgent: phone });
    const made = await store.lib.entity(TYPE.device, device);
    assert.ok(made);
    const record = deviceRecord(made);
    assert.deepEqual([record.id, record.name, record.mobile], [device, 'Chrome on Android', true]);
    assert.equal(typeof record.seen, 'number');
    await deviceSeen(store.lib, device, 'Mozilla/5.0 (X11; Linux x86_64) Firefox/130.0');
    const seen = deviceRecord(/** @type {any} */ (await store.lib.entity(TYPE.device, device)));
    assert.equal(seen.mobile, false);
    assert.equal(seen.name, 'Chrome on Android');
    assert.ok(made.values.some(v => v.field === DEVICE_FIELDS.name));

    const node = await append(null, 'levels');
    await writePlace(store, { level: 'tab', id: tab }, { set: { look: 'tab' } }, { actor });
    const levels = { statements: { levels: { [`character:${avatar}`]: { overrides: { look: 'character' } } } } };
    const places = await readPlaces(store, levels, { session: tab, device, line: await lineAt(node), avatar });
    assert.deepEqual(places.map(p => p.level), ['tab', 'chat', 'character', 'device']);
    assert.deepEqual(LEVELS.filter(l => places.some(p => p.level === l)), ['tab', 'chat', 'character', 'device']);
    assert.equal(resolveField(places, 'look', catalog).level, 'tab');
    const later = resolveField([...places, { level: 'user', overrides: { 'order/look': ['device'] } }], 'look', catalog);
    assert.deepEqual([later.value, later.level], ['device', 'device']);
});

test('in a group, the character level is the speaker, the chat’s group, then every other group the speaker is a member of', async () => {
    await store.lib.writeGroup({ id: 'chat-group', name: 'Chat', members: [avatar] });
    await store.lib.writeGroup({ id: 'by-name', name: 'Old', members: ['Aria'] });
    await store.lib.writeGroup({ id: 'without', name: 'Other', members: ['someone.png'] });
    const statements = Object.fromEntries(['chat-group', 'by-name', 'without'].map(id => [`group:${id}`, { overrides: { mood: id } }]));
    const levels = { statements: { levels: { [`character:${avatar}`]: { overrides: { voice: 'speaker' } }, ...statements } } };
    const places = await readPlaces(store, levels, { avatar, groupId: 'chat-group' });
    assert.deepEqual(places.map(p => p.id), [`character:${avatar}`, 'group:chat-group', 'group:by-name']);
    assert.equal(resolveField(places, 'voice', catalog).value, 'speaker');
    assert.equal(resolveField(places, 'mood', catalog).value, 'chat-group');
    assert.deepEqual((await readPlaces(store, levels, { avatar })).map(p => p.id), [`character:${avatar}`]);
});

test('a shown greeting kept before it was a statement reads as the tab’s statement until the tab states one', async () => {
    const tab = '018f0000-0000-7000-8000-0000000000bb';
    const { SHOWN_GREETING, SHOWN_GREETING_FIELD } = await import('./settings-places.js');
    const name = `${SHOWN_GREETING}${avatar}`;
    const id = store.lib.nextId++;
    await store.lib.store.commit([
        { kind: 'entityCreate', entity: id, type: TYPE.tabView, key: tab, added: Date.now() },
        { kind: 'jsonValue', entity: id, field: `${SHOWN_GREETING_FIELD}${avatar}`, json: JSON.stringify({ id: 2, order: 5 }) },
    ]);
    const shown = async () => resolveField(await readPlaces(store, model, { session: tab }), name, catalog);
    assert.deepEqual([(await shown()).value, (await shown()).level], [{ id: 2, order: 5 }, 'tab']);
    await writePlace(store, { level: 'tab', id: tab }, { set: { [name]: { id: 1, order: 6 } } }, { actor });
    assert.deepEqual((await shown()).value, { id: 1, order: 6 });
    await writePlace(store, { level: 'tab', id: tab }, { delete: [name] }, { actor });
    assert.equal((await shown()).value, undefined);
});

test('a deleted device states nothing and takes no statement until it is restored', async () => {
    const { changeDevice, listDevices } = await import('./settings-places.js');
    const device = '0d0e0f00-1111-4222-8333-444455557777';
    await writePlace(store, { level: 'device', id: device }, { set: { hue: 'device' } }, { actor, userAgent: 'Firefox/130.0' });
    const hue = async () => resolveField(await readPlaces(store, model, { device }), 'hue', catalog).value;
    assert.equal(await hue(), 'device');
    assert.equal(await changeDevice(store.lib, device, { deleted: true }), true);
    assert.equal(await hue(), undefined);
    assert.equal(typeof (await listDevices(store.lib)).find(d => d.id === device)?.deleted, 'number');
    await assert.rejects(writePlace(store, { level: 'device', id: device }, { set: { hue: 'again' } }, { actor }), /deleted/);
    await changeDevice(store.lib, device, { deleted: false, name: 'Laptop' });
    assert.equal(await hue(), 'device');
    assert.deepEqual((await listDevices(store.lib)).find(d => d.id === device)?.name, 'Laptop');
});
