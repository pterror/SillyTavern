import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

import { TYPE } from '../library-codes.js';
import { worldbuildingViewPorts } from './worldbuilding-views.js';

const { lorebookLibrary } = await import('./test-lorebooks.js');
const { lib, placesOf, close } = await lorebookLibrary('st-worldbuilding-views-test-');
afterAll(close);
const uiUser = /** @type {import('@st/server-ui').User} */ ({ handle: 'u', directories: {} });
const who = { user: uiUser, session: 's' };
const views = worldbuildingViewPorts({ libOf: async () => lib });

const holder = lib.nextId++;
await lib.store.commit([{ kind: 'entityCreate', entity: holder, type: TYPE.user, key: 'u', added: 0 }]);

const imported = async (/** @type {string} */ name) => ({ book: String((await lib.books.write(name, WORLD)).book) });
const fileOf = async (/** @type {{ book: string }} */ { book }) => /** @type {any} */ (await lib.books.readById(BigInt(book)));

const WORLD = {
    relationKinds: [{ id: 1, name: 'in' }],
    views: [
        { id: 'places', name: 'Places', groupBy: 1, drawing: 'cards', chips: [{ kind: 1, target: 0, depth: 'anyDepth' }] },
        { id: 'board', name: 'Who', groupBy: null, columns: [{ kind: 1, is: { target: 1 } }, { kind: 1, is: 'none' }] },
        { id: 'Bad Id', name: 'Dropped' },
        { id: 'places', name: 'A second view of the same id is dropped' },
    ],
    entries: {
        0: { uid: 0, key: ['Saltmarrow'], content: 'A town.' },
        1: { uid: 1, key: ['Lantern House'], content: 'An inn.', extensions: { relations: [{ kind: 1, target: 0 }] } },
    },
};

test('world file views separate from reader views', async () => {
    const made = await imported('Coast');
    const places = await placesOf(BigInt(made.book));
    const [town, inn] = [places.get(0), places.get(1)];
    const storedViews = await views.readViews(uiUser, made.book);
    assert.deepEqual(storedViews?.world.map(view => view.id), ['places', 'board']);
    assert.deepEqual(storedViews?.world[0].chips, [{ kind: '1', target: String(town), depth: 'anyDepth' }]);
    assert.deepEqual(storedViews?.world[1].columns, [{ kind: '1', is: { target: String(inn), depth: 'directly' } }, { kind: '1', is: 'none' }]);
    assert.deepEqual(storedViews?.userViews, { changed: {}, own: [] });

    const changed = { ...storedViews?.world[0], drawing: /** @type {const} */ ('rows'), fields: /** @type {const} */ (['tokens']) };
    const own = { ...changed, id: 'own-1', name: 'Mine' };
    assert.equal(await views.writeUserViews(who, made.book, { changed: { places: /** @type {any} */ (changed) }, own: [(own)] }), 'ok');
    const again = await views.readViews(uiUser, made.book);
    assert.deepEqual(again?.userViews.changed.places?.drawing, 'rows');
    assert.deepEqual(again?.userViews.own.map(view => view.name), ['Mine']);
    assert.equal(again?.world[0].drawing, 'cards', 'reader change leaves world view unchanged');

    const exported = await fileOf(made);
    assert.deepEqual(exported.views.map((/** @type {any} */ view) => view.id), ['places', 'board', 'Bad Id', 'places'], 'file keeps imported views');
    assert.equal(exported.views[0].chips[0].target, 0, 'file view names targets by key');
    assert.ok(!JSON.stringify(exported).includes('Mine'), 'reader views not in file');

    assert.equal(await views.writeUserViews(who, made.book, { changed: {}, own: [] }), 'ok');
    assert.deepEqual((await views.readViews(uiUser, made.book))?.userViews, { changed: {}, own: [] });
    assert.equal(await views.readViews(uiUser, '999999'), null);
});

test('renames or deletes a world view in one write', async () => {
    const made = await imported('Shore');
    const storedViews = await views.readViews(uiUser, made.book);
    const copy = { ...storedViews?.world[0], drawing: /** @type {const} */ ('rows') };
    const userViews = { changed: { places: /** @type {any} */ ({ ...copy, name: 'Towns' }) }, own: [] };
    assert.equal(await views.changeWorldView(who, made.book, 'places', { name: 'Towns' }, userViews), 'ok');
    const renamed = await views.readViews(uiUser, made.book);
    assert.deepEqual(renamed?.world.map(view => view.name), ['Towns', 'Who']);
    assert.equal(renamed?.userViews.changed.places?.name, 'Towns');
    assert.equal(renamed?.world[0].chips[0]?.target, storedViews?.world[0].chips[0]?.target, 'targets unchanged');

    assert.equal(await views.changeWorldView(who, made.book, 'places', { deleted: true }, { changed: {}, own: [] }), 'ok');
    const left = await views.readViews(uiUser, made.book);
    assert.deepEqual(left?.world.map(view => view.id), ['board']);
    assert.deepEqual(left?.userViews, { changed: {}, own: [] });
    const exported = await fileOf(made);
    assert.ok(!exported.views.some((/** @type {any} */ view) => view.id === 'places'), 'deleted view removed from file');

    assert.equal(await views.changeWorldView(who, made.book, 'gone', { deleted: true }, { changed: {}, own: [] }), 'no view');
    assert.equal(await views.changeWorldView(who, '999999', 'board', { deleted: true }, { changed: {}, own: [] }), 'missing');
});
