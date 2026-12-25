import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

import { emptyUser } from '../tests/converted-user.fixture.js';
import { newSessionKey } from './chat-engine.js';
import { TYPE } from './library-codes.js';
import { lorebookKey, lorebookValue } from './held.js';
import {
    DEVICE_FIELDS,
    changeDevice,
    deviceRecord,
    deviceSeen,
    listDevices,
    listHere,
    readPlaces,
    statingPlaces,
    writePlace,
} from './settings-places.js';
import { LEVELS, ORDER, nameIs, resolveField, singles } from './settings-cascade.js';

const user = await emptyUser('st-settings-places-test-');
afterAll(() => user.close());
const { store } = user;
const { lib, chats } = store;
const actor = { user: 'u', session: null };
const card = (/** @type {string} */ name) => JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name, description: '', extensions: {} } });
const bob = (await lib.writeCard({ avatar: 'Bob.png' }, card('Bob'))).id;
const history = lib.nextId++;
await lib.store.commit([{ kind: 'entityCreate', entity: history, type: TYPE.history, key: '17', added: 1 }]);
/** Two replies, `second` and `aside`, to the message `first`. */
const [first, second, aside] = [1001n, 1002n, 1003n];
{
    /** @type {object[]} */
    const records = [];
    const { user: by } = await chats.actorIds(actor, records);
    const say = (/** @type {bigint} */ id, /** @type {bigint} */ parent) => [
        {
            kind: 'messageAppend',
            id,
            owner: history,
            speaker: bob,
            time: 1,
            text: String(id),
            flags: 0,
            user: by,
            ...(parent ? { parent } : {}),
        },
        { kind: 'keyMap', message: id, key: Buffer.from(newSessionKey()) },
    ];
    await lib.store.commit([...records, ...say(first), ...say(second, first), ...say(aside, first)]);
}
const at = (/** @type {bigint | null} */ message) => ({ tree: history, at: message });
const catalog = { preset: () => undefined };
const value = async (/** @type {import('./held.js').Point} */ point, /** @type {string} */ name) => {
    const places = await readPlaces(store, { point, character: bob });
    const r = resolveField([...places, { level: 'user', statements: singles({ [name]: 'user' }) }], name, catalog);
    return [r.value, r.level];
};

test('a statement at a point holds below it on its branch only', async () => {
    await writePlace(store, { level: 'here' }, { set: { theme: 'top' } }, { actor, point: at(first) });
    await writePlace(store, { level: 'here' }, { set: { theme: 'two', other: 'x' } }, { actor, point: at(second) });
    assert.deepEqual(await value(at(second), 'theme'), ['two', 'here']);
    assert.deepEqual(await value(at(aside), 'theme'), ['top', 'here']);
    assert.deepEqual(await value(at(null), 'theme'), ['user', 'user']);
    await writePlace(store, { level: 'here' }, { delete: ['theme'] }, { actor, point: at(second) });
    assert.deepEqual(await value(at(second), 'theme'), ['user', 'user'], 'unset there');
    assert.deepEqual(await value(at(aside), 'theme'), ['top', 'here']);
    assert.deepEqual(await listHere(chats, at(second)), singles({ other: 'x' }));
});

test('moving a statement in the list of a point states again only what has to be nearer', async () => {
    await writePlace(store, { level: 'here' }, { set: { a: 1, b: 2, c: 3 } }, { actor, point: at(aside) });
    const held = await listHere(chats, at(aside));
    await writePlace(
        store,
        { level: 'here' },
        { list: { move: { from: 0, to: 2, saw: held[0] } } },
        { actor, point: at(aside) },
    );
    assert.deepEqual(await listHere(chats, at(aside)), [held[1], held[2], held[0], ...held.slice(3)]);
});

test('a character states settings of its own, and is a place to write to', async () => {
    assert.equal(await writePlace(store, { level: 'character', id: `character:${bob}` }, { set: { voice: 'bob' } }, { actor }), true);
    assert.deepEqual(await value(at(first), 'voice'), ['bob', 'character']);
    assert.equal(await writePlace(store, { level: 'character', id: `character:${bob}` }, { set: { voice: 'no' }, unless: s => s.length > 0 }, { actor }), false);
    const { places } = await statingPlaces(store, { point: at(first), character: bob, places: [] });
    assert.deepEqual(places, [
        { level: 'here', id: String(history) },
        { level: 'character', id: `character:${bob}` },
    ]);
});

test('several lorebooks at a point, nearest first', async () => {
    const ids = [lib.nextId++, lib.nextId++];
    /** @type {object[]} */
    const records = [];
    const { user: by } = await chats.actorIds(actor, records);
    await lib.store.commit([...records, ...ids.map(entity => ({ kind: 'entityCreate', entity, type: TYPE.book, key: String(entity), added: 1 })),
        ...ids.map((b, i) => ({ kind: 'stateChange', id: chats.next.change++, message: i ? second : first, time: i, author: 0, key: lorebookKey(b), value: lorebookValue(b), user: by }))]);
    for (const [i, b] of ids.entries()) await writePlace(store, { level: 'world', id: `book:${b}` }, { set: { lore: i } }, { actor });
    assert.deepEqual((await readPlaces(store, { point: at(second) })).filter(p => p.level === 'world').map(p => p.id), [`book:${ids[1]}`, `book:${ids[0]}`]);
});

test('device record created on first statement; every level read', async () => {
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

    await writePlace(store, { level: 'tab', id: tab }, { set: { look: 'tab' } }, { actor });
    await writePlace(store, { level: 'character', id: `character:${bob}` }, { set: { look: 'character' } }, { actor });
    const places = await readPlaces(store, { session: tab, device, point: at(first), character: bob });
    assert.deepEqual(
        places.map((p) => p.level),
        ['tab', 'here', 'character', 'world', 'device'],
    );
    assert.deepEqual(
        LEVELS.filter((l) => places.some((p) => p.level === l)),
        ['tab', 'here', 'character', 'world', 'device'],
    );
    assert.equal(resolveField(places, 'look', catalog).level, 'tab');
    const later = resolveField([...places, { level: 'user', statements: [{ set: nameIs('look'), aspect: ORDER, value: ['device'] }] }], 'look', catalog);
    assert.deepEqual([later.value, later.level], ['device', 'device']);
});

test('deleted device states nothing and rejects statements until restored', async () => {
    const device = '0d0e0f00-1111-4222-8333-444455557777';
    await writePlace(store, { level: 'device', id: device }, { set: { hue: 'device' } }, { actor, userAgent: 'Firefox/130.0' });
    const hue = async () => resolveField(await readPlaces(store, { device }), 'hue', catalog).value;
    assert.equal(await hue(), 'device');
    assert.equal(await changeDevice(store.lib, device, { deleted: true }), true);
    assert.equal(await hue(), undefined);
    assert.equal(typeof (await listDevices(store.lib)).find(d => d.id === device)?.deleted, 'number');
    await assert.rejects(writePlace(store, { level: 'device', id: device }, { set: { hue: 'again' } }, { actor }), /deleted/);
    await changeDevice(store.lib, device, { deleted: false, name: 'Laptop' });
    assert.equal(await hue(), 'device');
    assert.deepEqual((await listDevices(store.lib)).find(d => d.id === device)?.name, 'Laptop');
});
