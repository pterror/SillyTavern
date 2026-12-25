import { afterAll, beforeEach, expect, test } from 'bun:test';

import { BULK_JOBS_VIEW } from '@st/worldbuilding/protocol';
import { worldbuildingFeature } from '@st/worldbuilding/server';
import { lorebookLibrary } from './test-lorebooks.js';
import { worldbuildingBulkPorts } from './worldbuilding-bulk.js';
import { worldbuildingEntryPorts } from './worldbuilding-entries.js';
import { worldbuildingViewPorts } from './worldbuilding-views.js';
import { worldbuildingWorldPorts } from './worldbuilding-worlds.js';

const { lib, placesOf, close } = await lorebookLibrary('worldbuilding-bulk-actions-');
afterAll(close);

const libOf = async () => lib;
const countTokens = async (/** @type {unknown} */ _user, /** @type {string[]} */ texts) => ({ counts: texts.map(text => text.length), key: 'test' });
const feature = worldbuildingFeature(/** @type {any} */ ({
    nameStylesOf: async () => ({ things: {} }),
    ...worldbuildingWorldPorts({ libOf, countTokens, userSetting: async () => undefined, stateUserSetting: async () => {}, booksChanged: async (_user, change) => change() }),
    ...worldbuildingEntryPorts({ libOf, countTokens, referencesOf: async () => { throw new Error('reads no references'); } }),
    ...worldbuildingBulkPorts({ libOf }),
    ...worldbuildingViewPorts({ libOf }),
}));
const context = /** @type {any} */ ({ user: { handle: 'u', directories: { root: '' } }, session: 's', actsFor: 's', device: null, chat: null, upload: null });
const act = async (/** @type {string} */ type, /** @type {unknown} */ payload) => /** @type {any} */ (await feature.actions[type](context, /** @type {any} */ (payload)));

const IN = 1;
const related = (/** @type {number} */ uid, /** @type {number[]} */ targets) => ({ uid, key: [`k${uid}`], comment: '', content: `c${uid}`, order: 1, extensions: { relations: targets.map(target => ({ kind: IN, target })) } });
const FILE = {
    relationKinds: [{ id: IN, name: 'in' }],
    relationOrder: [{ kind: IN, target: 0, entries: [3, 1, 2] }],
    entries: { 0: related(0, []), 1: related(1, [0]), 2: related(2, [0]), 3: related(3, [0]) },
};

/** @type {{ from: string, to: string, uids: Map<number, bigint> }} */
let at;
let made = 0;
beforeEach(async () => {
    made++;
    const from = /** @type {{ book: bigint }} */ (await lib.books.create(`From ${made}`, FILE));
    const to = /** @type {{ book: bigint }} */ (await lib.books.create(`To ${made}`, { entries: {} }));
    at = { from: String(from.book), to: String(to.book), uids: await placesOf(from.book) };
    await act('worldbuilding.navigate', { to: { kind: 'world', book: at.from, groupBy: null, around: null }, overview: { layout: { regionsByNestingLevel: [{ columns: 1, rows: 1 }], cardTextCharacters: 10 }, ahead: 1 } });
});

const worldOf = async (/** @type {string} */ book) => /** @type {any} */ (await lib.books.readById(BigInt(book)));
const contentsOf = async (/** @type {string} */ book) => Object.values((await worldOf(book)).entries).map((/** @type {any} */ entry) => entry.content);
const orderOf = async (/** @type {string} */ book) => (await worldOf(book)).relationOrder;

/**
 * @param {number[] | 'all'} uids
 * @param {import('@st/worldbuilding/protocol').BulkAction} action
 */
async function bulk(uids, action) {
    if (uids === 'all') await act('worldbuilding.selectAllMatching', { book: at.from });
    else await act('worldbuilding.select', { book: at.from, entries: uids.map(uid => String(at.uids.get(uid))), selected: true });
    const done = await act('worldbuilding.bulk', { book: at.from, action, loopCheckLimit: 100 });
    expect(done).not.toHaveProperty('rejected');
    await lib.books.jobs.settled();
    return done;
}

test.each(/** @type {const} */ ([
    ['deleted', { delete: true }],
    ['taken out', { takeOut: true }],
]))('entries that are %s come back in the order their relations had', async (_name, action) => {
    const { outcome } = await bulk([1, 3], action);
    expect([await contentsOf(at.from), await orderOf(at.from)]).toEqual([['c0', 'c2'], undefined]);
    await act('worldbuilding.undoDelete', { book: at.from, set: outcome.deleted.set });
    await lib.books.jobs.settled();
    expect([await contentsOf(at.from), await orderOf(at.from)]).toEqual([['c0', 'c1', 'c2', 'c3'], FILE.relationOrder]);
});

test('entries moved to another world leave their relations; undoing puts them back in order and leaves them there too', async () => {
    const { outcome } = await bulk([1, 3], { moveToWorld: at.to });
    expect([await contentsOf(at.from), await contentsOf(at.to), await orderOf(at.to)]).toEqual([['c0', 'c2'], ['c1', 'c3'], undefined]);
    await act('worldbuilding.undoDelete', { book: at.from, set: outcome.deleted.set });
    await lib.books.jobs.settled();
    expect([await contentsOf(at.from), await orderOf(at.from), await contentsOf(at.to)]).toEqual([['c0', 'c1', 'c2', 'c3'], FILE.relationOrder, ['c1', 'c3']]);
});

test('entries put in another world too keep their relations and order here', async () => {
    expect(await bulk('all', { putIn: at.to })).not.toHaveProperty('outcome');
    expect([await contentsOf(at.to), await orderOf(at.from), await orderOf(at.to)]).toEqual([['c0', 'c1', 'c2', 'c3'], FILE.relationOrder, undefined]);
});

test('settings changed only here leave the entries of the other world, and the order of relations', async () => {
    await bulk('all', { putIn: at.to });
    await bulk('all', { set: { order: 5 }, scope: 'here' });
    const orders = async (/** @type {string} */ book) => Object.values((await worldOf(book)).entries).map((/** @type {any} */ entry) => entry.order);
    expect([await orders(at.from), await orders(at.to), await orderOf(at.from)]).toEqual([[5, 5, 5, 5], [1, 1, 1, 1], FILE.relationOrder]);
    await bulk([1], { set: { order: 7 }, scope: 'everywhere' });
    expect([(await orders(at.from))[1], (await orders(at.to))[1]]).toEqual([7, 1]);
});

test('entries put in one of the world go last among its relations, in the order of the world', async () => {
    await act('worldbuilding.select', { book: at.from, entries: [1, 2].map(uid => String(at.uids.get(uid))), selected: true });
    await act('worldbuilding.bulk', { book: at.from, action: { alsoPutIn: { kind: String(IN), target: String(at.uids.get(3)) } }, loopCheckLimit: 100 });
    await lib.books.jobs.settled();
    expect(await orderOf(at.from)).toEqual([FILE.relationOrder[0], { kind: IN, target: 3, entries: [1, 2] }]);
});

test('a running action names the world it puts entries in', async () => {
    const many = Object.fromEntries(Array.from({ length: 2500 }, (_, uid) => [uid, { uid, key: [], content: 'x' }]));
    await lib.books.write(`From ${made}`, { entries: many });
    await act('worldbuilding.selectAllMatching', { book: at.from });
    const action = { putIn: at.to };
    await act('worldbuilding.bulk', { book: at.from, action, loopCheckLimit: 100 });
    const view = /** @type {any} */ (await feature.views[BULK_JOBS_VIEW](context));
    expect(view.jobs).toMatchObject([{ action, target: { thing: at.to, text: `To ${made}`, labelKind: 'name' } }]);
    await lib.books.jobs.settled();
    expect(await contentsOf(at.to)).toHaveLength(2500);
});
