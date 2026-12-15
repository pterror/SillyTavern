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
import { LEVELS, ORDER, VALUE, nameIs, resolveField, singles } from './settings-cascade.js';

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
    return resolveField([...places, { level: 'user', statements: singles({ [name]: 'user' }) }], name, catalog);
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
    assert.equal(Object.keys(shown).some(key => key.startsWith('stmt:')), false);
});

test('a message’s statements are one list in their order, read before those above it, which still hold below it', async () => {
    const top = await append(null, 'shared top');
    const below = await append(top, 'shared below');
    const under = await append(below, 'shared under');
    const moods = { set: { key: 'name', contains: 'mood' }, aspect: VALUE, value: 'shared' };
    await writePlace(store, { level: 'chat' }, { put: [moods] }, { actor, line: { tree, at: below } });
    await writePlace(store, { level: 'chat' }, { set: { 'mood/b': 'own' } }, { actor, line: { tree, at: below } });
    const [chat] = (await readPlaces(store, model, { line: await lineAt(under) })).filter(p => p.level === 'chat');
    assert.deepEqual(chat.statements, [...singles({ 'mood/b': 'own' }), moods], 'one list, the last edit first');
    assert.equal((await resolveAt(under, 'mood/a')).value, 'shared');
    assert.equal((await resolveAt(under, 'mood/b')).value, 'own');
    assert.equal((await resolveAt(top, 'mood/a')).value, 'user', 'above its message it isn’t made');
    assert.equal(Object.keys(await store.chats.metadata(tree, (await lineAt(below)).at)).some(key => key.startsWith('stmt:')), false, 'no reader takes it as metadata');

    await writePlace(store, { level: 'chat' }, { set: { 'mood/a': 'at top', voice: 'at top' } }, { actor, line: { tree, at: top } });
    assert.equal((await resolveAt(under, 'voice')).value, 'at top', 'a statement made above later holds below');
    assert.equal((await resolveAt(under, 'mood/a')).value, 'shared', 'the nearer message’s statements are read first');
    await writePlace(store, { level: 'chat' }, { remove: [moods] }, { actor, line: { tree, at: below } });
    assert.equal((await resolveAt(under, 'mood/a')).value, 'at top', 'taken back, the statement above holds again');
    await writePlace(store, { level: 'chat' }, { delete: ['mood/b'] }, { actor, line: { tree, at: below } });
    const [after] = (await readPlaces(store, model, { line: await lineAt(under) })).filter(p => p.level === 'chat');
    assert.deepEqual(after.statements, singles({ 'mood/a': 'at top', voice: 'at top' }));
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
    const levels = { statements: { levels: { [`character:${avatar}`]: { statements: singles({ look: 'character' }) } } } };
    const places = await readPlaces(store, levels, { session: tab, device, line: await lineAt(node), avatar });
    assert.deepEqual(places.map(p => p.level), ['tab', 'chat', 'character', 'device']);
    assert.deepEqual(LEVELS.filter(l => places.some(p => p.level === l)), ['tab', 'chat', 'character', 'device']);
    assert.equal(resolveField(places, 'look', catalog).level, 'tab');
    const later = resolveField([...places, { level: 'user', statements: [{ set: nameIs('look'), aspect: ORDER, value: ['device'] }] }], 'look', catalog);
    assert.deepEqual([later.value, later.level], ['device', 'device']);
});

test('in a group, the character level is the speaker, the chat’s group, then every other group the speaker is a member of', async () => {
    await store.lib.writeGroup({ id: 'chat-group', name: 'Chat', members: [avatar] });
    await store.lib.writeGroup({ id: 'by-name', name: 'Old', members: ['Aria'] });
    await store.lib.writeGroup({ id: 'without', name: 'Other', members: ['someone.png'] });
    const statements = Object.fromEntries(['chat-group', 'by-name', 'without'].map(id => [`group:${id}`, { statements: singles({ mood: id }) }]));
    const levels = { statements: { levels: { [`character:${avatar}`]: { statements: singles({ voice: 'speaker' }) }, ...statements } } };
    const places = await readPlaces(store, levels, { avatar, groupId: 'chat-group' });
    assert.deepEqual(places.map(p => p.id), [`character:${avatar}`, 'group:chat-group', 'group:by-name']);
    assert.equal(resolveField(places, 'voice', catalog).value, 'speaker');
    assert.equal(resolveField(places, 'mood', catalog).value, 'chat-group');
    assert.deepEqual((await readPlaces(store, levels, { avatar })).map(p => p.id), [`character:${avatar}`]);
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

test('a tab states at its tab, its line’s chat and nearest pinned bookmark, its character, its world and its device', async () => {
    const { statingPlaces } = await import('./settings-places.js');
    const top = await append(null, 'stating top');
    const mid = await append(top, 'stating mid');
    const end = await append(mid, 'stating end');
    const session = actor.session;
    const pointer = await store.chats.pointer(session);
    assert.deepEqual(pointer, { tree, at: end });
    const above = await store.chats.createBookmark({ tree, node_id: top, name: 'stating above', mode: MODE.pinned, actor });
    const nearer = await store.chats.createBookmark({ tree, node_id: mid, name: 'stating nearer', mode: MODE.pinned, actor });
    const following = await store.chats.createBookmark({ tree, node_id: end, name: 'stating following', mode: MODE.following, actor });
    assert.ok(above.ok && nearer.ok && following.ok);
    const device = '0d0e0f00-1111-4222-8333-444455558888';
    const world = { level: 'world', id: 'book:7' };
    const { places, line } = await statingPlaces(store, { session, device, avatar, places: [world] });
    assert.deepEqual(line, pointer);
    assert.deepEqual(places, [
        { level: 'tab', id: session },
        { level: 'chat', id: String(tree) },
        { level: 'bookmarks', id: `bookmark:${nearer.bookmark}` },
        { level: 'character', id: `character:${avatar}` },
        world,
        { level: 'device', id: device },
    ]);
    const group = await statingPlaces(store, { groupId: 'chat-group', places: [] });
    assert.deepEqual(group, { places: [{ level: 'group', id: 'group:chat-group' }], line: null });
});

/**
 * How many store calls `read` makes.
 * @param {() => Promise<unknown>} read
 */
async function storeCalls(read) {
    const engines = [store.lib, store.chats];
    const was = engines.map(engine => engine.store);
    let calls = 0;
    for (const [i, engine] of engines.entries()) {
        engine.store = new Proxy(was[i], {
            get(target, key) {
                const value = Reflect.get(target, key);
                return typeof value === 'function' ? (/** @type {unknown[]} */ ...args) => { calls++; return value.apply(target, args); } : value;
            },
        });
    }
    try {
        await read();
    } finally {
        for (const [i, engine] of engines.entries()) engine.store = was[i];
    }
    return calls;
}

test('the bookmarks level is read in as many store calls however many bookmarks the tree has, and states nearest first', async () => {
    const { statingPlaces } = await import('./settings-places.js');
    const aside = await append(null, 'many aside');
    const top = await append(null, 'many top');
    const end = await append(top, 'many end');
    const mark = async (/** @type {string} */ node, /** @type {string} */ name) => {
        const made = await store.chats.createBookmark({ tree, node_id: node, name, mode: MODE.pinned, actor });
        assert.ok(made.ok);
        return made.bookmark;
    };
    const atTop = await mark(top, 'many at top');
    const atEnd = await mark(end, 'many at end');
    await writePlace(store, { level: 'bookmarks', id: `bookmark:${atTop}` }, { set: { tone: 'top', pace: 'top' } }, { actor, line: { tree, at: null } });
    await writePlace(store, { level: 'bookmarks', id: `bookmark:${atEnd}` }, { set: { tone: 'end' } }, { actor, line: { tree, at: null } });
    const line = await lineAt(end);
    const read = async () => {
        const places = await readPlaces(store, model, { session: actor.session, line });
        const stating = await statingPlaces(store, { session: actor.session, places });
        return { places, stating };
    };
    const { places, stating } = await read();
    assert.deepEqual(places.filter(p => p.level === 'bookmarks'), [
        { level: 'bookmarks', id: `bookmark:${atEnd}`, statements: singles({ tone: 'end' }) },
        { level: 'bookmarks', id: `bookmark:${atTop}`, statements: singles({ tone: 'top', pace: 'top' }) },
    ]);
    assert.deepEqual(stating.places.find(p => p.level === 'bookmarks'), { level: 'bookmarks', id: `bookmark:${atEnd}` });
    const few = await storeCalls(read);
    for (let i = 0; i < 520; i++) {
        const b = await mark(aside, `many aside ${i}`);
        if (i % 50 === 0) await writePlace(store, { level: 'bookmarks', id: `bookmark:${b}` }, { set: { tone: 'aside' } }, { actor, line: { tree, at: null } });
    }
    assert.equal(await storeCalls(read), few);
    assert.deepEqual(await read(), { places, stating });
});

test('an imported chat’s locked background and persona are its statements at its last message', async () => {
    const done = await store.chats.importChat({
        tree, treeSpeaker, name: 'imported', actor, bookmark: false,
        messages: [{ name: 'User', is_user: true, mes: 'one' }, { name: 'Aria', is_user: false, mes: 'two' }],
        metadata: { custom_background: 'url("backgrounds/inn.png")', persona: 'ann.png', note_prompt: 'kept' },
    });
    assert.ok(done.ok);
    const last = done.node_ids[done.node_ids.length - 1];
    assert.equal((await resolveAt(last, 'background.name')).value, 'inn.png');
    assert.equal((await resolveAt(last, 'persona')).value, 'ann.png');
    assert.equal((await resolveAt(done.node_ids[0], 'persona')).value, 'user', 'above its last message it isn’t made');
    assert.equal((await store.chats.metadata(tree, (await lineAt(last)).at)).note_prompt, 'kept');
});
