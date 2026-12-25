import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, spyOn, test } from 'bun:test';

const { emptyUser } = await import('../tests/converted-user.fixture.js');
const { TYPE } = await import('./library-codes.js');
const { userStore } = await import('./user-stores.js');
const { ui } = await import('./ui-wiring.js');
const { actionsOf, duringAction, KEPT_MS, watchSaves } = await import('./action-memory.js');

/** @type {Awaited<ReturnType<typeof emptyUser>>} */
let user;
beforeAll(async () => user = await emptyUser('st-action-memory-test-'));
afterAll(() => user.close());
afterEach(() => watchSaves(() => {}));

let made = 0;
const newId = () => `00000000-0000-4000-b000-${String(++made).padStart(12, '0')}`;
const session = newId();
const overview = { layout: { regionsByNestingLevel: [], cardTextCharacters: 0 }, ahead: 1 };

/** @returns {Promise<{ user: any, connection: import('@st/server-ui').Connection }>} */
async function connected(/** @type {any} */ directories, /** @type {string} */ handle) {
    const owner = { handle, directories };
    const connection = ui.connect(owner, session, null, { push: () => {} });
    connection.attach(session);
    return { user: owner, connection };
}

/** The user as a server finds it that starts after this one was killed now. */
async function afterKill() {
    const handle = `after-kill-${++made}`;
    const root = path.join(user.dataRoot, handle);
    fs.cpSync(user.root, root, { recursive: true });
    const directories = Object.fromEntries(Object.entries(user.directories).map(([key, dir]) => [key, dir.replace(user.root, root)]));
    const { lib } = await userStore(/** @type {any} */ (directories), handle);
    return { ...await connected(directories, handle), lib };
}

const worlds = async (/** @type {any} */ lib) => (await lib.books.list()).map((/** @type {any} */ book) => book.name ?? book);

async function newBook(/** @type {string} */ name) {
    const { lib } = user.store;
    await lib.books.write(name, { entries: {} });
    return String((await lib.ids(TYPE.book, [name]))[0]);
}

test('an action sent again after the server was killed is not done twice', async () => {
    const { connection } = await connected(user.directories, 'u');
    const sent = { id: newId(), session, type: 'worldbuilding.createWorld', payload: { name: 'Once', overview } };
    assert.equal((await connection.act(sent)).ok, true);
    const next = await afterKill();
    const before = (await worlds(next.lib)).length;
    const answer = await next.connection.act({ ...sent, again: true });
    assert.deepEqual(answer, { ok: false, error: 'The server stopped during this change. It may be incomplete.', at: null });
    assert.equal((await worlds(next.lib)).length, before);
    connection.close();
});

test('an action that is one save is known to be complete after the server was killed', async () => {
    const { connection } = await connected(user.directories, 'u');
    const book = await newBook('Described');
    const sent = { id: newId(), session, type: 'worldbuilding.setWorldDescription', payload: { book, description: 'one' } };
    assert.equal((await connection.act(sent)).ok, true);
    const next = await afterKill();
    const answer = await next.connection.act({ ...sent, again: true });
    assert.deepEqual(answer, { ok: false, error: 'This was saved, but the server stopped before it could answer. Reload the page to see it.', at: null });
    connection.close();
});

test('an action that was not saved before the server was killed is done when it is sent again', async () => {
    const next = await afterKill();
    const sent = { id: newId(), session, type: 'worldbuilding.createWorld', payload: { name: 'Late', overview }, again: true };
    const before = (await worlds(next.lib)).length;
    assert.equal((await next.connection.act(sent)).ok, true);
    assert.equal((await worlds(next.lib)).length, before + 1);
});

test('an answer the page did not confirm is stored when the server stops, and given after it starts again', async () => {
    const { connection } = await connected(user.directories, 'u');
    const sent = { id: newId(), session, type: 'worldbuilding.createWorld', payload: { name: 'Answered', overview } };
    const { ok } = await connection.act(sent);
    await actionsOf(user.store.lib.store).flush();
    const next = await afterKill();
    const again = await next.connection.act({ ...sent, again: true });
    assert.deepEqual([ok, again.ok], [true, true]);
    connection.close();
});

test('remembering costs no save: the id is in the first one, and a confirmed action leaves with a later one', async () => {
    const { lib } = user.store;
    const book = await newBook('Cheap');
    /** @type {any[][]} */
    const commits = [];
    const listen = (/** @type {any[]} */ records) => commits.push(records);
    user.store.events.on('commit', listen);
    /** @type {[string, number][]} */
    const saves = [];
    watchSaves((type, count) => saves.push([type, count]));
    const { connection } = await connected(user.directories, 'u');
    const id = newId();
    await connection.act({ id, session, type: 'worldbuilding.setWorldDescription', payload: { book, description: 'cheap' } });
    assert.deepEqual(saves, [['worldbuilding.setWorldDescription', 1]]);
    connection.confirmed(id);
    await new Promise(resolve => setTimeout(resolve, 2500));
    user.store.events.off('commit', listen);
    assert.equal(commits.length, 1);
    assert.equal((await lib.store.meta([`action:${id}`]))[0] === null, false);
    await connection.act({ id: newId(), session, type: 'worldbuilding.createWorld', payload: { name: 'Next', overview } });
    assert.deepEqual(await lib.store.meta([`action:${id}`]), [null]);
    connection.close();
});

test('an action that writes files is remembered before it starts, and not repeated after it was cut short', async () => {
    const { store } = user.store.lib;
    const id = newId();
    let release = () => {};
    const held = new Promise(resolve => release = () => resolve(undefined));
    const doing = duringAction(store, { id, type: 'personas.restore', saves: 'files' }, () => held);
    while (!actionsOf(store).find(id)) await new Promise(resolve => setTimeout(resolve, 5));
    await store.commit([]).catch(() => {});
    const next = await afterKill();
    const answer = await next.connection.act({ id, session, type: 'personas.restore', payload: { backup: {} }, again: true });
    assert.deepEqual(answer, { ok: false, error: 'The server stopped during this change. It may be incomplete.', at: null });
    release();
    await doing;
});

test('entries older than the limit are not loaded', async () => {
    const { store } = user.store.lib;
    const [index] = await store.meta(['actions']);
    const id = newId();
    await store.commit([
        { kind: 'metaValue', key: 'actions', json: JSON.stringify([...JSON.parse(index ?? '[]'), id]) },
        { kind: 'metaValue', key: `action:${id}`, json: JSON.stringify({ at: Date.now() - KEPT_MS - 1000 }) },
    ]);
    const next = await afterKill();
    assert.equal(actionsOf(next.lib.store).find(id), null);
});

test('warns about an action that saves in several steps without saying so', async () => {
    const warned = spyOn(console, 'warn').mockImplementation(() => {});
    const { store } = user.store.lib;
    const twice = async () => {
        await store.commit([{ kind: 'metaValue', key: 'test:a', json: '1' }]);
        await store.commit([{ kind: 'metaValue', key: 'test:a', json: '2' }]);
    };
    await duringAction(store, { id: newId(), type: 'a.declared', saves: 'steps' }, twice);
    assert.deepEqual(warned.mock.calls, []);
    await duringAction(store, { id: newId(), type: 'a.hidden', saves: null }, twice);
    assert.equal(warned.mock.calls.length, 1);
    warned.mockRestore();
});
