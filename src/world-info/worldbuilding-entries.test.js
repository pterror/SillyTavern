import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

import { ENTRY_SETTINGS_DEFAULTS, editedEntry, entrySettingsOf, sentenceAround, worldbuildingEntryPorts } from './worldbuilding-entries.js';
import { References } from './references.js';
import { entryAsWorld } from '../world-info-engine.js';
import { matchDefaultsOf } from './key-matching.js';
import { worldInfoGlobalsOf } from '../../public/scripts/world-info-globals.js';
import { GENERATION_TYPE_TRIGGERS } from '../../public/scripts/constants.js';
import { MENTION_CHECKS_PER_REQUEST, MENTIONS_PER_PAGE, TEXT_LINK_READS_PER_REQUEST, TRIGGERS } from '@st/worldbuilding/protocol';
import { TYPE } from '../library-codes.js';
import { lorebookLibrary } from './test-lorebooks.js';

const { lib, placesOf, close } = await lorebookLibrary('st-worldbuilding-entries-test-');
afterAll(close);
const uiUser = /** @type {import('@st/server-ui').User} */ (/** @type {unknown} */ ({ handle: 'u', directories: {} }));
const tab = { user: uiUser, session: 's', actsFor: 's', device: null, chat: null };
const who = { user: uiUser, session: 's' };

/**
 * @param {string} name
 * @param {Record<string, unknown>} world
 */
async function write(name, world) {
    const written = await lib.books.create(name, world);
    if (written === 'taken') throw new Error(`${name} is taken`);
    const places = await placesOf(written.book);
    return { book: written.book, place: (/** @type {number} */ uid) => String(places.get(uid)) };
}

/**
 * @param {import('@st/worldbuilding/server').Who} by
 * @param {string} book
 * @param {string} entry
 * @param {import('@st/worldbuilding/server').EntryEdit} change
 * @param {string | null} version
 * @returns {Promise<any>} 'ok' when it was carried out
 */
async function editOver(by, book, entry, change, version) {
    const done = await ports.editEntry(by, book, entry, change, version, 'everywhere');
    return typeof done === 'object' && 'undo' in done ? 'ok' : done;
}

/**
 * Applies `change` against the entry's current version.
 * @param {string} book
 * @param {string} entry
 * @param {import('@st/worldbuilding/server').EntryEdit} change
 */
const edit = async (book, entry, change) => editOver(who, book, entry, change, (await ports.readCardSettings(uiUser, book, [entry], false))[0]?.version ?? '0');
const ports = worldbuildingEntryPorts({
    libOf: async () => lib,
    referencesOf: async () => new References(lib, { defaults: matchDefaultsOf(worldInfoGlobalsOf(undefined)) }),
    countTokens: async (_user, texts) => ({ counts: texts.map(text => text.split(' ').length), key: 'test' }),
});

test('cuts a mention sentence at a word past 200 characters', () => {
    const text = 'The lamp went out. Then Ilse Varro lit it again, slowly. Nobody saw.';
    const at = text.indexOf('Ilse');
    assert.deepEqual(sentenceAround(text, [at, at + 4]), { before: 'Then ', mention: 'Ilse', after: ' Varro lit it again, slowly.' });
    const long = `${'word '.repeat(100)}Ilse ${'more '.repeat(100)}end.`;
    const far = long.indexOf('Ilse');
    const cut = sentenceAround(long, [far, far + 4]);
    assert.ok(cut.before.length <= 200 && cut.before.startsWith('word'));
    assert.ok(cut.after.length <= 200 && cut.after.startsWith(' more') && cut.after.endsWith('more'));
    assert.deepEqual(sentenceAround('Ilse.', [0, 4]), { before: '', mention: 'Ilse', after: '.' });
});

test('reads placement from stored upstream fields with defaults', () => {
    assert.deepEqual(TRIGGERS, GENERATION_TYPE_TRIGGERS);
    assert.ok(!('key' in ENTRY_SETTINGS_DEFAULTS) && !('content' in ENTRY_SETTINGS_DEFAULTS) && !('comment' in ENTRY_SETTINGS_DEFAULTS));
    const plain = entrySettingsOf({ key: ['x'], content: 'y' });
    assert.equal(plain.differs, false);
    assert.equal(plain.settings.depth, 4);
    assert.deepEqual(plain.settings.characterFilter, { isExclude: false, names: [], tags: [] });
    const placed = entrySettingsOf({ depth: 2, characterFilter: { isExclude: false, names: [], tags: [] } });
    assert.equal(placed.differs, true);
    assert.equal(placed.settings.depth, 2);
});

test('adds, switches and removes keys on the stored entry', () => {
    const entry = { key: ['Ilse', 'lamp'], extensions: { names: ['Ilse'], relations: [] } };
    assert.deepEqual(editedEntry(entry, { change: 'addKeys', keys: ['Varro'], as: 'name' }), { key: ['Ilse', 'lamp', 'Varro'], extensions: { names: ['Ilse', 'Varro'], relations: [] } });
    assert.deepEqual(editedEntry(entry, { change: 'addKeys', keys: ['Ilse'], as: 'trigger' }), { key: ['Ilse', 'lamp'], extensions: { names: [], relations: [] } });
    assert.deepEqual(editedEntry(entry, { change: 'setKeyAs', key: 'lamp', as: 'name' }).extensions, { names: ['Ilse', 'lamp'], relations: [] });
    assert.deepEqual(editedEntry(entry, { change: 'setKeyAs', key: 'nope', as: 'name' }), { rejected: 'That entry has no such key.' });
    assert.deepEqual(editedEntry(entry, { change: 'removeKey', key: 'Ilse' }).key, ['lamp']);
    const odd = { key: ['x'], extensions: { names: 'by another tool' } };
    assert.deepEqual(editedEntry(odd, { change: 'addKeys', keys: ['y'], as: 'trigger' }), { key: ['x', 'y'], extensions: { names: 'by another tool' } });
});

test('adds several keys and renames one in place', () => {
    const entry = { key: ['Ilse', 'lamp'], extensions: { names: ['Ilse'], relations: [] } };
    assert.deepEqual(editedEntry(entry, { change: 'addKeys', keys: ['a', 'lamp', 'b', 'a'], as: 'trigger' }).key, ['Ilse', 'lamp', 'a', 'b']);
    assert.deepEqual(editedEntry(entry, { change: 'addKeys', keys: ['a', 'b'], as: 'name' }).extensions, { names: ['Ilse', 'a', 'b'], relations: [] });
    assert.deepEqual(editedEntry(entry, { change: 'renameKey', key: 'Ilse', to: 'Ilsa' }), { key: ['Ilsa', 'lamp'], extensions: { names: ['Ilsa'], relations: [] } });
    assert.deepEqual(editedEntry(entry, { change: 'renameKey', key: 'lamp', to: 'torch' }), { key: ['Ilse', 'torch'], extensions: { names: ['Ilse'], relations: [] } });
    assert.deepEqual(editedEntry(entry, { change: 'renameKey', key: 'lamp', to: 'lamp' }), entry);
    assert.deepEqual(editedEntry(entry, { change: 'renameKey', key: 'lamp', to: 'Ilse' }), { rejected: 'That entry already has that key.' });
    assert.deepEqual(editedEntry(entry, { change: 'renameKey', key: 'nope', to: 'x' }), { rejected: 'That entry has no such key.' });
    const rejected = { rejected: 'A pattern can only be a trigger, not a name.' };
    assert.deepEqual(editedEntry(entry, { change: 'addKeys', keys: ['a', '/b+/i'], as: 'name' }), rejected);
    assert.deepEqual(editedEntry(entry, { change: 'addKeys', keys: ['/b+/i'], as: 'trigger' }).key, ['Ilse', 'lamp', '/b+/i']);
    assert.deepEqual(editedEntry({ key: ['/b+/'], extensions: {} }, { change: 'setKeyAs', key: '/b+/', as: 'name' }), rejected);
    assert.deepEqual(editedEntry(entry, { change: 'renameKey', key: 'Ilse', to: '/I.se/' }), rejected);
    assert.deepEqual(editedEntry(entry, { change: 'renameKey', key: 'lamp', to: '/l.mp/' }).key, ['Ilse', '/l.mp/']);
});

const IN = 1;

/**
 * @param {string | null} from
 * @param {number} pages
 */
const entryRequest = (from, pages) => ({ mentions: { from, pages }, mentionChecks: MENTION_CHECKS_PER_REQUEST, textLinkReads: TEXT_LINK_READS_PER_REQUEST });
const FIRST = entryRequest(null, 1);

test('edits, deletes, restores and moves entries over the store', async () => {
    const entries = {
        1: { uid: 1, key: ['Ilse', 'Varro'], comment: '', content: 'Ilse Varro keeps the lamp.', displayIndex: 0, depth: 2, extensions: { names: ['Varro'], picture: 'p1' } },
        2: { uid: 2, key: ['Ilse', 'house'], comment: 'The Lantern House', content: 'A house. Ilse Varro lives here, mostly. Nobody else.', displayIndex: 1, extensions: { picture: 'p2' } },
    };
    const { book, place } = await write('Entries', { relationKinds: [{ id: IN, name: 'in' }], entries });
    const { book: other } = await write('Elsewhere', { entries: {} });
    const [first, second] = [place(1), place(2)];
    const B = String(book);

    let entryContent = await ports.readEntry(tab, B, first, FIRST);
    assert.ok(entryContent && !entryContent.deleted);
    assert.deepEqual(entryContent.label, { thing: first, text: 'Varro', labelKind: 'name' });
    assert.deepEqual(entryContent.keys, [{ text: 'Ilse', isName: false, alsoBringsUp: 1 }, { text: 'Varro', isName: true, alsoBringsUp: 0 }]);
    assert.equal(entryContent.settings.depth, 2);
    assert.equal(entryContent.settingsDifferFromDefaults, true);
    assert.equal(entryContent.tokens, 5);
    assert.equal(entryContent.tokensKey, 'test', 'count names its tokenizer');
    assert.deepEqual(entryContent.mentionedIn, { pages: [{
        cursor: null,
        entries: [{
            from: { thing: second, text: 'The Lantern House', labelKind: 'title' },
            picture: '/stored-images/p2',
            sentence: { before: '', mention: 'Ilse', after: ' Varro lives here, mostly.' },
        }],
        next: null,
        lookedThrough: 1,
        stoppedForBound: false,
    }] });
    assert.deepEqual(entryContent.links, [], 'non-name key links nothing');
    assert.equal(entryContent.linksComplete, true);
    assert.deepEqual(await ports.readKeyEntries(uiUser, { book: B, entry: first, key: 'Ilse', limit: 5 }), { entries: [{ thing: second, text: 'The Lantern House', labelKind: 'title' }], more: false });
    assert.deepEqual(await ports.readKeyEntries(uiUser, { book: B, entry: first, key: 'Ilse', limit: 0 }), { entries: [], more: true });
    assert.deepEqual(await ports.readKeyEntries(uiUser, { book: B, entry: first, key: 'Varro', limit: 5 }), { entries: [], more: false });
    assert.equal(await ports.readKeyEntries(uiUser, { book: '424242', entry: first, key: 'Ilse', limit: 5 }), null);
    assert.equal(await edit(B, first, { change: 'setKeyAs', key: 'Ilse', as: 'name' }), 'ok');
    let linked = await ports.readEntry(tab, B, second, FIRST);
    assert.ok(linked && !linked.deleted);
    assert.deepEqual(linked.links, [{ entry: first, from: 9, to: 13, picture: '/stored-images/p1' }, { entry: first, from: 14, to: 19, picture: '/stored-images/p1' }], 'each name links where written, with its target picture');
    assert.equal(await edit(B, first, { change: 'addKeys', keys: ['Ilse Varro'], as: 'name' }), 'ok');
    linked = await ports.readEntry(tab, B, second, FIRST);
    assert.ok(linked && !linked.deleted);
    assert.deepEqual(linked.links, [{ entry: first, from: 9, to: 19, picture: '/stored-images/p1' }], 'overlapping names: longest earliest-starting links');
    assert.equal(await edit(B, first, { change: 'removeKey', key: 'Ilse Varro' }), 'ok');
    assert.equal(await edit(B, first, { change: 'setKeyAs', key: 'Ilse', as: 'trigger' }), 'ok');

    assert.equal(await edit(B, second, { change: 'addKeys', keys: ['The Lantern House'], as: 'name' }), 'ok');
    entryContent = await ports.readEntry(tab, B, second, FIRST);
    assert.ok(entryContent && !entryContent.deleted);
    assert.deepEqual(entryContent.label, { thing: second, text: 'The Lantern House', labelKind: 'name' });
    assert.equal(await edit(B, second, { change: 'removeKey', key: 'Ilse' }), 'ok');
    assert.deepEqual(/** @type {any} */ (await ports.readEntry(tab, B, first, FIRST)).keys[0], { text: 'Ilse', isName: false, alsoBringsUp: 0 });
    assert.equal(await edit(B, first, { change: 'settings', fields: { depth: 4 } }), 'ok');
    assert.equal(/** @type {any} */ (await ports.readEntry(tab, B, first, FIRST)).settingsDifferFromDefaults, false);
    assert.deepEqual(await edit(B, first, { change: 'setKeyAs', key: 'nope', as: 'name' }), { rejected: 'That entry has no such key.' });
    assert.equal(await edit(String(other), first, { change: 'text', text: '' }), 'no entry');
    assert.equal(await edit(B, first, { change: 'text', text: 'Varro keeps the lamp.' }), 'ok');
    assert.equal((await lib.books.read('Entries')).entries[1].content, 'Varro keeps the lamp.');

    const made = await ports.createEntry(who, B, { after: first, name: 'Saltmarrow', relation: { kind: String(IN), target: second } }, 100);
    assert.ok(typeof made === 'object' && 'entry' in made);
    const written = (await lib.books.read('Entries')).entries;
    const newest = /** @type {any} */ (Object.values(written).find((/** @type {any} */ e) => e.key[0] === 'Saltmarrow'));
    assert.equal(newest.displayIndex, 0.5, 'after first entry, before second');
    assert.deepEqual(newest.extensions.names, ['Saltmarrow']);
    assert.deepEqual(newest.extensions.relations.map((/** @type {any} */ r) => [r.kind, r.target]), [[IN, 2]]);
    assert.equal(newest.probability, 100, 'new entry has upstream field defaults');
    const createdEntryView = await ports.readEntry(tab, B, made.entry, FIRST);
    assert.ok(createdEntryView && !createdEntryView.deleted);
    assert.deepEqual(createdEntryView.relations.map(r => [r.kind, r.targetEntry, r.target?.text]), [['1', second, 'The Lantern House']]);
    assert.deepEqual(await ports.createEntry(who, B, { after: null, name: null, relation: { kind: '9', target: second } }, 100), { rejected: 'This world has no such relation kind.' });

    const deleted = await ports.removeEntry(who, B, second, 'delete');
    assert.ok(typeof deleted === 'object' && 'label' in deleted);
    assert.deepEqual(deleted.label, { thing: second, text: 'The Lantern House', labelKind: 'name' });
    assert.deepEqual(await ports.readEntry(tab, B, second, FIRST), { deleted: true });
    assert.equal(await ports.removeEntry(who, B, second, 'delete'), 'no entry');
    const restored = await ports.restoreEntry(who, B, second);
    assert.ok(typeof restored === 'object' && 'unreachableLoops' in restored);
    await lib.books.jobs.settled();
    const back = await ports.readEntry(tab, B, second, FIRST);
    assert.ok(back && !back.deleted);
    assert.deepEqual(back.keys.map(k => [k.text, k.alsoBringsUp]), [['house', 0], ['The Lantern House', 0]]);
    assert.equal(await ports.restoreEntry(who, B, second), 'no entry');
    await edit(B, first, { change: 'addKeys', keys: ['house'], as: 'trigger' });
    assert.deepEqual(/** @type {any} */ (await ports.readEntry(tab, B, second, FIRST)).keys[0], { text: 'house', isName: false, alsoBringsUp: 1 }, 'restored entry keys counted again');

    const moved = await ports.putEntryInWorld(who, B, first, String(other), true);
    assert.ok(typeof moved === 'object' && 'entry' in moved);
    assert.equal(await ports.readEntry(tab, B, first, FIRST).then(r => r && 'deleted' in r && r.deleted), true);
    const there = await ports.readEntry(tab, String(other), moved.entry, FIRST);
    assert.ok(there && 'text' in there);
    assert.equal(there.text, 'Varro keeps the lamp.');
    assert.deepEqual(await ports.putEntryInWorld(who, B, first, String(other), true), 'no entry');
    assert.deepEqual(await ports.putEntryInWorld(who, B, second, '424242', false), { rejected: 'That world no longer exists.' });
    const undone = await ports.undoPutIn(who, String(other), moved.entry, { book: B, set: String(moved.set) });
    assert.ok(typeof undone === 'object' && 'unreachableLoops' in undone);
    assert.equal(/** @type {any} */ (await ports.readEntry(tab, B, first, FIRST)).text, 'Varro keeps the lamp.');
    assert.equal(/** @type {any} */ (await ports.readEntry(tab, String(other), moved.entry, FIRST)).deleted, true);
    assert.equal(await ports.readEntry(tab, B, '424242', FIRST), null);
});

test('an entry of two worlds says where else it is, and is edited here or everywhere, each undoable', async () => {
    const { book: coast, place } = await write('Coast', { entries: { 1: { uid: 1, key: ['pier'], content: 'Old.' } } });
    const { book: trade } = await write('Trade', { entries: {} });
    const [C, T, here] = [String(coast), String(trade), place(1)];
    const put = await ports.putEntryInWorld(who, C, here, T, false);
    assert.ok(typeof put === 'object' && 'entry' in put);
    assert.equal(put.set, null);
    const read = async (/** @type {string} */ book, /** @type {string} */ entry) => /** @type {any} */ (await ports.readEntry(tab, book, entry, FIRST));
    const texts = async () => [(await read(C, here)).text, (await read(T, put.entry)).text];
    assert.deepEqual((await read(C, here)).alsoIn, [{ book: T, name: 'Trade', entry: put.entry }]);
    assert.equal((await read(C, here)).ownId, (await read(T, put.entry)).ownId);

    for (const [scope, after] of /** @type {const} */ ([['everywhere', ['New.', 'New.']], ['here', ['New.', 'Old.']]])) {
        const done = await ports.editEntry(who, C, here, { change: 'text', text: 'New.' }, null, scope);
        assert.ok(typeof done === 'object' && 'undo' in done && done.undo);
        assert.deepEqual(await texts(), after);
        assert.equal((await read(C, here)).alsoIn.length, scope === 'here' ? 0 : 1);
        await ports.undoEdit(who, C, here, done.undo);
        assert.deepEqual(await texts(), ['Old.', 'Old.']);
    }

    const out = await ports.removeEntry(who, C, here, 'takeOut');
    assert.ok(typeof out === 'object' && 'set' in out);
    assert.deepEqual([(await read(C, here)).deleted, (await read(T, put.entry)).text, (await read(T, put.entry)).alsoIn], [true, 'Old.', []]);
    await ports.restoreEntry(who, C, here);
    assert.deepEqual(await texts(), ['Old.', 'Old.']);
});

test('reads entry mentions as pages from a cursor', async () => {
    const many = 260;
    const sources = Object.fromEntries(Array.from({ length: many }, (_, at) => [at + 2, { uid: at + 2, key: [`source ${at}`], comment: '', content: `Ilse ${at}.`, displayIndex: at + 1 }]));
    const { book, place } = await write('Mentioned', { entries: { 1: { uid: 1, key: ['Ilse'], comment: '', content: 'Ilse.', displayIndex: 0, extensions: { names: ['Ilse'] } }, ...sources } });
    const ilse = place(1);
    const run = /** @type {any} */ (await ports.readEntry(tab, String(book), ilse, entryRequest(null, 30))).mentionedIn.pages;
    assert.equal(run.length, Math.ceil(many / MENTIONS_PER_PAGE));
    assert.equal(run.reduce((/** @type {number} */ sum, /** @type {any} */ page) => sum + page.entries.length, 0), many);
    assert.equal(run[0].cursor, null);
    for (let at = 1; at < run.length; at++) assert.equal(run[at].cursor, run[at - 1].next, 'each page starts at previous cursor');
    assert.equal(run.at(-1).next, null);
    const later = /** @type {any} */ (await ports.readEntry(tab, String(book), ilse, entryRequest(run[0].next, 1))).mentionedIn.pages;
    assert.deepEqual(later, [run[1]]);
});

test('bounds a mention page run by MENTION_CHECKS_PER_REQUEST', async () => {
    const others = MENTION_CHECKS_PER_REQUEST + 10;
    const sources = Object.fromEntries(Array.from({ length: others }, (_, at) => [at + 2, { uid: at + 2, key: [], comment: '', content: at === others - 1 ? 'Ilse, at last.' : 'nobody', displayIndex: at + 1 }]));
    const { book, place } = await write('Far', { entries: { 1: { uid: 1, key: ['Ilse'], comment: '', content: 'Ilse.', displayIndex: 0, extensions: { names: ['Ilse'] } }, ...sources } });
    const ilse = place(1);
    const run = /** @type {any} */ (await ports.readEntry(tab, String(book), ilse, entryRequest(null, 3))).mentionedIn.pages;
    assert.equal(run.length, 1, 'run ends at the page stopped by the bound');
    assert.deepEqual([run[0].entries, run[0].lookedThrough, run[0].stoppedForBound], [[], MENTION_CHECKS_PER_REQUEST, true]);
    assert.notEqual(run[0].next, null);
    const further = /** @type {any} */ (await ports.readEntry(tab, String(book), ilse, entryRequest(run[0].next, 3))).mentionedIn.pages;
    assert.equal(further.length, 1);
    assert.equal(further[0].entries.length, 1);
    assert.deepEqual([further[0].lookedThrough, further[0].stoppedForBound, further[0].next], [others, false, null]);
});

test('stores the character filter in upstream form', async () => {
    const card = (/** @type {string} */ name) => JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', name, data: { name, tags: ['npc'] } });
    const { id: wren } = await lib.writeCard({ avatar: 'Wren.png' }, card('Wren'));
    const { tagIds: [npc] } = await lib.tags.seedCardTags(wren);
    const [npcThing] = (await lib.ids(TYPE.tag, [npc])).map(String);
    const npcNamed = { thing: npcThing, text: 'npc', labelKind: 'name' };
    const { book, place } = await write('Filtered', { entries: { 1: { uid: 1, key: ['x'], content: 'x', displayIndex: 0 } } });
    const [B, E] = [String(book), place(1)];
    const storedFilter = async () => /** @type {any} */ (entryAsWorld(/** @type {any} */ (await lib.books.entryIn(book, BigInt(E))))).characterFilter;
    for (const filter of [{ add: { character: 'Wren' } }, { add: { character: 'Gone' } }, { add: { tag: npc } }, { exclude: true }, { add: { character: 'Wren' } }]) {
        assert.equal(await edit(B, E, { change: 'characterFilter', filter }), 'ok');
    }
    assert.deepEqual(await storedFilter(), { isExclude: true, names: ['Gone', 'Wren'], tags: [npc] });
    const entryContent = /** @type {any} */ (await ports.readEntry(tab, B, E, FIRST));
    assert.equal(entryContent.characterFilter.exclude, true);
    assert.deepEqual(entryContent.characterFilter.characters.map((/** @type {any} */ c) => [c.key, c.named?.text ?? null]), [['Gone', null], ['Wren', 'Wren']]);
    assert.deepEqual(entryContent.characterFilter.tags, [{ key: npc, named: npcNamed }]);
    assert.equal(entryContent.characterFilter.more, 0);
    assert.equal(await edit(B, E, { change: 'characterFilter', filter: { remove: { character: 'Gone' } } }), 'ok');
    assert.deepEqual((await storedFilter()).names, ['Wren']);
    const found = await ports.findCharacters(uiUser, { query: 'wre', limit: 20 });
    assert.deepEqual(found.characters.map(c => [c.key, c.named?.text]), [['Wren', 'Wren']]);
    assert.deepEqual((await ports.findCharacters(uiUser, { query: 'np', limit: 20 })).tags, [{ key: npc, named: npcNamed }]);
});

test('merges an edit against an older version', async () => {
    const entries = {
        1: { uid: 1, key: ['Ilse'], comment: 'Ilse', content: 'Ilse keeps the lamp by the door. She sleeps late.', displayIndex: 0, depth: 4, extensions: { names: ['Ilse'] } },
    };
    const { book, place } = await write('Two tabs', { entries });
    const [B, E] = [String(book), place(1)];
    const tab = (/** @type {string} */ session) => ({ user: uiUser, session });
    const [one, two] = [tab('one'), tab('two')];
    const version = async () => /** @type {any} */ (await ports.readEntry(tab, B, E, FIRST)).version;
    const entry = async () => /** @type {any} */ (await ports.readEntry(tab, B, E, FIRST));

    let v0 = await version();
    assert.equal(await editOver(one, B, E, { change: 'text', text: 'Ilse keeps the old lamp by the door. She sleeps late.' }, v0), 'ok');
    assert.notEqual(await version(), v0, 'edit creates new version');
    assert.equal(await editOver(two, B, E, { change: 'text', text: 'Ilse keeps the lamp by the door. She wakes early.' }, v0), 'ok');
    assert.equal((await entry()).text, 'Ilse keeps the old lamp by the door. She wakes early.', 'non-overlapping text changes merge');

    v0 = await version();
    assert.equal(await editOver(one, B, E, { change: 'title', title: 'Ilse Varro' }, v0), 'ok');
    assert.equal(await editOver(two, B, E, { change: 'settings', fields: { depth: 2 } }, v0), 'ok');
    assert.equal(await editOver(two, B, E, { change: 'addKeys', keys: ['lamp'], as: 'trigger' }, v0), 'ok');
    assert.equal(await editOver(one, B, E, { change: 'addKeys', keys: ['door'], as: 'trigger' }, v0), 'ok');
    let entryContent = await entry();
    assert.equal(entryContent.title, 'Ilse Varro');
    assert.equal(entryContent.settings.depth, 2);
    assert.deepEqual(entryContent.keys.map((/** @type {{ text: string }} */ key) => key.text), ['Ilse', 'lamp', 'door'], 'keys from both tabs kept');

    v0 = await version();
    assert.equal(await editOver(one, B, E, { change: 'settings', fields: { depth: 6 } }, v0), 'ok');
    assert.equal(await editOver(one, B, E, { change: 'settings', fields: { depth: 7 } }, v0), 'ok', 'own later changes never conflict');
    const depth = await editOver(two, B, E, { change: 'settings', fields: { depth: 1 } }, v0);
    assert.ok(typeof depth === 'object' && 'conflict' in depth);
    assert.equal(depth.conflict.version, await version());
    assert.deepEqual(depth.conflict.fields, [{ field: 'depth', mine: 1, theirs: 7, merged: null, diff: null }]);
    assert.equal((await entry()).settings.depth, 7, 'refused edit: no write');

    v0 = await version();
    assert.equal(await editOver(one, B, E, { change: 'text', text: 'Ilse keeps the old lamp by the window. She wakes early.' }, v0), 'ok');
    const text = await editOver(two, B, E, { change: 'text', text: 'Ilse keeps the old lamp by the gate. She wakes early.' }, v0);
    assert.ok(typeof text === 'object' && 'conflict' in text);
    const [field] = text.conflict.fields;
    assert.equal(field.field, 'content');
    assert.equal(field.mine, 'Ilse keeps the old lamp by the gate. She wakes early.');
    assert.equal(field.theirs, 'Ilse keeps the old lamp by the window. She wakes early.');
    assert.equal(field.merged, 'Ilse keeps the old lamp by the windowgate. She wakes early.');
    assert.deepEqual(field.diff, [
        { text: 'Ilse keeps the old lamp by the ', in: 'both' },
        { text: 'gate', in: 'mine' },
        { text: 'window', in: 'theirs' },
        { text: '. She wakes early.', in: 'both' },
    ]);
    assert.equal(await editOver(two, B, E, { change: 'text', text: 'Ilse keeps the old lamp by the gate. She wakes early.' }, text.conflict.version), 'ok', 'kept against the refused version');
    entryContent = await entry();
    assert.equal(entryContent.text, 'Ilse keeps the old lamp by the gate. She wakes early.');
    assert.equal(entryContent.title, 'Ilse Varro');
});

test('distinguishes vector search in card facts', async () => {
    const { book, place } = await write('Status dots', { entries: {
        1: { uid: 1, vectorized: true },
        2: { uid: 2, vectorized: true, constant: true },
        3: { uid: 3, vectorized: true, constant: true, disable: true },
        4: { uid: 4 },
    } });
    const cardSettings = await ports.readCardSettings(uiUser, String(book), [1, 2, 3, 4].map(place), false);
    assert.deepEqual(cardSettings.map(settings => settings.status), ['found', 'always', 'never', 'keyword']);
});
