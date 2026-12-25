import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

import { damageMessage } from '../damaged.js';
import { damageText, damageable } from '../../tests/util/damage.js';
import { TYPE } from '../library-codes.js';
import { worldbuildingEntryPorts } from './worldbuilding-entries.js';
import { worldbuildingWorldPorts } from './worldbuilding-worlds.js';

const { emptyUser } = await import('../../tests/converted-user.fixture.js');
const user = await emptyUser('st-worldbuilding-damaged-test-');
afterAll(() => user.close());
const { lib } = user.store;
const uiUser = /** @type {import('@st/server-ui').User} */ ({ handle: 'u', directories: user.directories });
const who = { user: uiUser, session: 's' };
const libOf = async () => lib;
const countTokens = async (/** @type {unknown} */ _user, /** @type {string[]} */ texts) => ({ counts: texts.map(text => text.length), key: 'test' });
const worlds = worldbuildingWorldPorts({ libOf, countTokens, booksChanged: async (_user, change) => change() });
const entries = worldbuildingEntryPorts({ libOf, countTokens, referencesOf: async () => ({ links: async () => ({ links: [], complete: true }), to: async () => null }) });

await lib.store.commit([{ kind: 'entityCreate', entity: lib.nextId++, type: TYPE.user, key: 'u', added: 0 }]);
await lib.books.create('Coast', { entries: {
    0: { uid: 0, key: ['pier'], comment: 'Pier', content: 'Old.' },
    1: { uid: 1, key: ['quay'], comment: 'Quay', content: damageable('quay') },
    2: { uid: 2, key: ['dune'], comment: 'Dune', content: 'Long.' },
} });
const { id: bookId } = await lib.books.find('Coast');
const book = String(bookId);
const [pier, quay, dune] = (await lib.ids(TYPE.place, [0, 1, 2].map(uid => `${book}:${uid}`))).map(String);
assert.equal(damageText(user, 'quay'), 1);

const DAMAGED = 'The lorebook entry "Quay" in "Coast" is damaged and can\'t be read. It wasn\'t changed.';

/** @param {Promise<unknown>} change */
async function refused(change) {
    const error = await change.then(() => assert.fail('it was carried out'), (/** @type {unknown} */ e) => e);
    assert.equal(await damageMessage(user.directories, error), DAMAGED);
}

test('the overview gives a damaged entry in its place among the others', async () => {
    const overview = await lib.store.worldQuery('worldbuildingOverview', {
        book: bookId, groupBy: null, firstRank: 0, endRank: 10, stepLandedOn: null, cardTextCharacters: 100, regionColumns: [], regionRows: [],
    });
    assert.equal(overview.topLevelCount, 3);
    assert.deepEqual(overview.entries.map(cell => [cell.cell, cell.entry, cell.label?.text]), [
        ['entry', pier, 'Pier'], ['damagedEntry', quay, 'Quay'], ['entry', dune, 'Dune'],
    ]);
    const settings = await entries.readCardSettings(uiUser, book, [pier, quay, dune], true);
    assert.deepEqual(settings.map(one => one?.status ?? null), ['keyword', null, 'keyword']);
});

test('an opened damaged entry is given without its content', async () => {
    const context = /** @type {any} */ (who);
    const request = /** @type {any} */ ({ mentions: { cursor: null, pages: 1 }, mentionChecks: 1, textLinkReads: 1 });
    const read = /** @type {any} */ (await entries.readEntry(context, book, quay, request));
    assert.deepEqual(read, { deleted: false, damaged: true, label: { thing: quay, text: 'Quay', labelKind: 'title' } });
    assert.equal(/** @type {any} */ (await entries.readEntry(context, book, pier, request)).text, 'Old.');
});

test('a damaged entry can\'t be edited, duplicated, put in another world or exported', async () => {
    await refused(entries.editEntry(who, book, quay, { change: 'text', text: 'New.' }, null, 'everywhere'));
    await refused(entries.editEntry(who, book, quay, { change: 'text', text: 'New.' }, null, 'here'));
    await refused(entries.duplicateEntry(who, book, quay, 1));
    const other = /** @type {{ book: string }} */ (await worlds.createWorld(who, 'Inland'));
    await refused(entries.putEntryInWorld(who, book, quay, other.book, false));
    await refused(entries.putEntryInWorld(who, book, quay, other.book, true));
    await refused(lib.books.startBulk(bookId, { selected: { world: true }, except: [] }, { putIn: other.book }, 1));
    await refused(worlds.exportWorld(uiUser, book));
    await refused(worlds.duplicateWorld(who, book));
    assert.deepEqual((await worlds.readWorlds(uiUser)).map(world => [world.name, world.entries]), [['Coast', 3], ['Inland', 0]]);
    assert.deepEqual((await lib.books.list()).map(one => one.file_id).sort(), ['Coast', 'Inland']);
    assert.ok('undo' in /** @type {any} */ (await entries.editEntry(who, book, dune, { change: 'text', text: 'New.' }, null, 'everywhere')));
});
