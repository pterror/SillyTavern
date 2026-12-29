import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, test } from 'bun:test';

import { characterBrowserFeature } from '@st/character-browser/server';
import { charactersFeature } from '@st/characters/server';
import { emptyUser, writeCardWithImage, writeLibraryCard } from '../tests/converted-user.fixture.js';
import { characterListPorts } from './character-list-ports.js';
import { openSettingsDocument } from './settings-document.js';
import { settingsDocumentOf } from './settings-documents.js';
import { characterPorts } from './library-ports.js';
import { characterWork } from './character-work.js';
import { listsOf } from './library-engine.js';

const user = await emptyUser('st-character-list-ports-test-');
afterAll(() => user.close());
const { lib } = user.store;
await openSettingsDocument(user.directories, 'u');
const PNG = fs.readFileSync(path.join(import.meta.dirname, '../public/img/ai4.png'));

const work = characterWork({ jobsChanged: () => {}, userNameOf: async () => 'Me' });
const { feature: list } = characterBrowserFeature(characterListPorts({ nameStylesOf: async () => /** @type {any} */ ({}), run: work.run, namesRoles: work.namesRoles }));
const characters = charactersFeature({ ...characterPorts({ historiesDeleted: async () => {} }), ...work.ports });
const contextOf = (/** @type {string} */ session) => /** @type {any} */ ({ user: { handle: 'u', directories: user.directories }, session, actsFor: session, device: null, chat: null, upload: null });
const context = contextOf('s');

const act = async (/** @type {string} */ type, /** @type {any} */ payload = {}, as = context) => /** @type {any} */ (await (list.actions[type] ?? characters.actions[type])(as, payload));
const view = async (/** @type {string} */ name, as = context) => /** @type {any} */ (await list.views[name](as, undefined));
// Kept rows are read as the page does.
const names = async (as = context) => {
    const { rows, folders } = await view('characterList.rows', as);
    return [...folders.map((/** @type {any} */ folder) => `[${folder.name}]`), ...rows.map((/** @type {any} */ row) => (row.read?.() ?? row).name)];
};
const job = async () => {
    for (;;) {
        const { jobs } = work.ports.jobs.read(context.user);
        const [last] = Object.values(jobs).slice(-1);
        if (last && last.state !== 'running') {
            await act('characters.dismissJob', { job: last.id });
            return last;
        }
        await new Promise(resolve => setTimeout(resolve, 5));
    }
};

/** @type {Record<string, string>} */
const ids = {};
for (const name of ['Ann', 'Bea', 'Cy', 'Dee', 'Eve', 'Fay', 'Gil']) {
    ids[name] = String(await writeLibraryCard(user, `${name}.png`, JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name, description: `about ${name}`, creator_notes: 'x'.repeat(name === 'Ann' ? 1000 : 3), extensions: {} } }), PNG));
}
const tagged = async (/** @type {string} */ id, /** @type {string[]} */ who, more = {}) => {
    await lib.tags.create({ id, name: id, ...more });
    for (const name of who) await lib.tags.assign(BigInt(ids[name]), id);
};
await tagged('calm', ['Ann', 'Bea']);
await tagged('loud', ['Bea', 'Cy']);
await tagged('port', ['Dee', 'Eve'], { folder_type: 'CLOSED' });
await tagged('town', ['Fay'], { folder_type: 'OPEN' });

const change = (/** @type {any} */ change, as = context) => act('characterList.change', change, as);

test('a page has the rows asked for, folders first, and what closed folders have only in them', async () => {
    assert.deepEqual(await names(), ['[port]', '[town]', 'Ann', 'Bea', 'Cy', 'Fay', 'Gil']);
    await change({ what: 'size', size: 10 });
    await change({ what: 'filter', folderCase: 'port' });
    assert.deepEqual(await names(), ['Dee', 'Eve']);
    assert.equal((await view('characterList.rows')).folder.name, 'port');
    await change({ what: 'filter', folderCase: 'none' });
    const [ann] = (await view('characterList.rows')).rows;
    assert.ok((ann.read?.() ?? ann).description.length < 1000);
});

test('filters, order and search are the tab’s, and are there when it is read again', async () => {
    const other = contextOf('other');
    await change({ what: 'filter', tags: { include: ['calm'], exclude: ['loud'], mode: 'and' } });
    assert.deepEqual(await names(), ['[port]', '[town]', 'Ann']);
    await change({ what: 'filter', tags: { include: ['calm', 'loud'], exclude: [], mode: 'or' } });
    await change({ what: 'sort', sort: 'name:desc', seed: 1 });
    assert.deepEqual((await names()).slice(2), ['Cy', 'Bea', 'Ann']);
    assert.equal((await names(other)).length, 7);
    const { state, tags } = await view('characterList.state');
    assert.deepEqual([state.filters.tags.mode, Object.keys(tags).sort()], ['or', ['calm', 'loud']]);
    await change({ what: 'filter', text: 'about', conditions: [], tags: { include: [], exclude: [], mode: 'and' } });
    assert.equal((await view('characterList.state')).state.filters.sort.field, 'search');
    await change({ what: 'filter', text: '', conditions: [] });
    assert.equal((await names())[2], 'Gil');
    await change({ what: 'sort', sort: 'name:asc', seed: 1 });
});

test('a tag that was merged is the other one, and one that was deleted is said to be gone', async () => {
    await tagged('quiet', ['Gil']);
    await tagged('brief', []);
    await change({ what: 'filter', tags: { include: ['quiet'], exclude: ['brief'], mode: 'and' } });
    await lib.tags.delete('quiet', 'calm');
    await lib.tags.delete('brief');
    const { state, gone } = await view('characterList.state');
    assert.deepEqual([state.filters.tags.include, state.filters.tags.exclude, gone.tags], [['calm'], [], 1]);
    await act('characterList.dropGone');
    assert.equal((await view('characterList.state')).gone.tags, 0);
    await change({ what: 'filter', tags: { include: [], exclude: [], mode: 'and' } });
});

test('a saved view is followed while nothing was changed since it was chosen, and named when it is gone', async () => {
    await change({ what: 'filter', tags: { include: ['loud'], exclude: [], mode: 'and' } });
    await act('characterList.save', { name: 'Loud ones' });
    const { state: { saved } } = await view('characterList.state');
    assert.equal(saved.name, 'Loud ones');
    const other = contextOf('other');
    await act('characterList.choose', { view: saved.id }, other);
    assert.deepEqual((await names(other)).slice(2), ['Bea', 'Cy']);
    await change({ what: 'filter', tags: { include: ['calm'], exclude: [], mode: 'and' } });
    await act('characterList.save', {});
    assert.deepEqual((await names(other)).slice(2, 4), ['Ann', 'Bea']);
    await act('characterList.findSaved', { search: 'loud' });
    assert.deepEqual((await view('characterList.saved')).views.map((/** @type {any} */ each) => each.name), ['Loud ones']);
    await act('characterList.deleteSaved', { view: saved.id });
    assert.equal((await view('characterList.state', other)).gone.view, 'Loud ones');
    assert.equal((await view('characterList.state')).state.saved, null);
    assert.equal((await act('characterList.choose', { view: saved.id })).rejected, 'That view is gone.');
    await act('characterList.choose', { view: null });
});

test('the page stays with the row that was in sight, and a row is found', async () => {
    const tab = contextOf('place');
    await change({ what: 'size', size: 10 }, tab);
    const state = async () => (await view('characterList.state', tab)).state;
    assert.deepEqual((await act('characterList.reveal', { row: `character:${ids.Gil}` }, tab)).outcome, { page: 1 });
    assert.deepEqual((await act('characterList.reveal', { row: `character:${ids.Dee}` }, tab)).outcome, { page: null });
    await change({ what: 'filter', text: 'Bea', conditions: [] }, tab);
    assert.deepEqual((await act('characterList.reveal', { row: `character:${ids.Gil}` }, tab)).outcome, { page: 1 });
    assert.equal((await state()).filters.text, '');
});

test('what is selected is edited in a job, which says what failed', async () => {
    await change({ what: 'selecting', selecting: true });
    await change({ what: 'selectAll', selected: true });
    await change({ what: 'select', character: ids.Ann, position: 2, range: false, selected: false });
    const { outcome } = await act('characterList.selected');
    assert.equal(outcome.count, 4);
    const all = (await act('characterList.selectedIds', { after: null })).outcome;
    assert.deepEqual(all.ids.map(Number).sort(), ['Bea', 'Cy', 'Fay', 'Gil'].map(name => Number(ids[name])).sort());
    await act('characterList.run', { action: 'tagAdd', tags: ['calm'] });
    const done = await job();
    assert.deepEqual([done.kind, done.done, done.failed, done.state], ['tagAdd', 4, 0, 'done']);
    assert.deepEqual((await act('characterList.sharedTags')).outcome.map((/** @type {any} */ tag) => tag.id), ['calm']);
    await act('characterList.run', { action: 'favorite', tags: [] });
    await job();
    await change({ what: 'selecting', selecting: false });
    await change({ what: 'filter', fav: true });
    assert.deepEqual((await names()).filter(name => !name.startsWith('[')), ['Bea', 'Cy', 'Fay', 'Gil']);
    await change({ what: 'filter', fav: null });
});

test('with `only`, it is done to that character alone, whatever is selected', async () => {
    const tab = contextOf('only');
    await lib.tags.create({ id: 'lone', name: 'lone' });
    await change({ what: 'selecting', selecting: true }, tab);
    await change({ what: 'selectAll', selected: true }, tab);
    const { outcome } = await act('characterList.selected', { only: ids.Gil }, tab);
    assert.deepEqual([outcome.count, outcome.gone, outcome.sample.map((/** @type {any} */ one) => one.name)], [1, 0, ['Gil']]);
    await act('characterList.run', { action: 'tagAdd', tags: ['lone'], only: ids.Gil }, tab);
    const done = await job();
    assert.deepEqual([done.kind, done.done, done.failed, done.state], ['tagAdd', 1, 0, 'done']);
    const shared = async (/** @type {any} */ of) => (await act('characterList.sharedTags', of, tab)).outcome.map((/** @type {any} */ tag) => tag.id);
    assert.ok((await shared({ only: ids.Gil })).includes('lone'));
    assert.ok(!(await shared({})).includes('lone'));
    assert.equal((await view('characterList.state', tab)).state.selection.all, true);
    const gone = await act('characterList.run', { action: 'favorite', tags: [], only: '999999' }, tab);
    assert.equal(gone.rejected, 'None of the selected characters exist any more.');
    assert.deepEqual((await act('characterList.selected', { only: '999999' }, tab)).outcome, { count: 0, gone: 1, sample: [] });
});

test('rows are unread until they were seen in that list', async () => {
    const tab = contextOf('seen');
    const { key, unread } = await view('characterList.rows', tab);
    assert.equal(unread.length, 7);
    await act('characterList.read', { key, rows: unread }, tab);
    assert.deepEqual((await view('characterList.rows', tab)).unread, []);
    await act('characterList.unread', { key, position: 1 }, tab);
    assert.deepEqual((await view('characterList.rows', tab)).unread, unread.slice(0, 2));
    await change({ what: 'sort', sort: 'name:desc', seed: 0 }, tab);
    assert.equal((await view('characterList.rows', tab)).unread.length, 7);
});

test('a card is imported once, over a character if asked, and a file without a card is refused', async () => {
    const file = path.join(user.directories.root, 'upload');
    const card = (/** @type {string} */ name) => fs.writeFileSync(file, JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name, description: 'd', tags: ['fresh'], extensions: {} } }));
    const upload = { path: file, name: 'Hal.json', type: 'application/json', size: 1 };
    card('Hal');
    const { outcome } = await act('characters.import', { tags: ['calm'] }, { ...context, upload });
    assert.deepEqual([outcome.name, outcome.tagged, outcome.duplicate], ['Hal', true, false]);
    assert.equal((await lib.tags.tagIdsFor([BigInt(outcome.character)]))[outcome.character].length, 2);
    card('Hal');
    assert.deepEqual((await act('characters.import', { tags: [] }, { ...context, upload })).outcome, { character: outcome.character, duplicate: true });
    card('Ida');
    assert.equal((await act('characters.import', { over: outcome.character, tags: [] }, { ...context, upload })).outcome.character, outcome.character);
    fs.writeFileSync(file, '{"entries":{}}');
    assert.equal((await act('characters.import', { tags: [] }, { ...context, upload })).rejected, 'Failed to import "Hal.json": not a recognized character card format');
    await act('characters.download', { sources: ['https://nowhere.invalid/x'], tags: [] });
    const done = await job();
    assert.deepEqual([done.state, done.failed, done.failures[0].name], ['done', 1, 'https://nowhere.invalid/x']);
});

test('a character is renamed, copied and marked', async () => {
    const read = async (/** @type {string} */ id) => /** @type {any} */ ((await lib.rows([BigInt(id)]))[0]?.item);
    await act('characters.rename', { character: ids.Cy, name: 'Cyd', pastMessages: true });
    assert.equal((await read(ids.Cy)).name, 'Cyd');
    const { outcome } = await act('characters.duplicate', { character: ids.Cy });
    assert.equal((await read(outcome.character)).name, 'Cyd');
    await act('characters.favorite', { character: outcome.character, favorite: false });
    assert.equal((await read(outcome.character)).fav, false);
    assert.equal(typeof (await act('characters.rename', { character: '99999', name: 'x', pastMessages: true })).rejected, 'string');
});

test('characters go in Personas, swapped in a copy if their description names the roles', async () => {
    const make = async (/** @type {string} */ name, /** @type {string} */ description) => String(await writeLibraryCard(user, `${name}.png`, JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name, description, personality: '', scenario: '', first_mes: '', mes_example: '', creator_notes: '', system_prompt: '', post_history_instructions: '', alternate_greetings: [], tags: [], creator: '', character_version: '', extensions: {} } }), PNG));
    const [plain, roles] = [await make('Jo', 'a sailor'), await make('Kit', '{{char}} knows {{user}}')];
    const tab = contextOf('persona');
    await change({ what: 'selecting', selecting: true }, tab);
    const { rows } = await view('characterList.rows', tab);
    for (const [at, row] of rows.entries()) {
        if ([plain, roles].includes(String((row.read?.() ?? row).id))) await change({ what: 'select', character: String((row.read?.() ?? row).id), position: at, range: false, selected: true }, tab);
    }
    const listsNow = async () => [listsOf(/** @type {any} */ (await lib.character(BigInt(plain)))), listsOf(/** @type {any} */ (await lib.character(BigInt(roles))))];
    assert.equal((await act('characterList.run', { action: 'persona', tags: [] }, tab)).outcome.asksSwap, 'Kit');
    assert.deepEqual(await listsNow(), [['characters'], ['characters']]);
    await act('characterList.run', { action: 'persona', tags: [], swap: true }, tab);
    const done = await job();
    assert.deepEqual([done.failures, done.state, done.already], [[], 'done', 0]);
    assert.deepEqual(await listsNow(), [['characters', 'personas'], ['characters']]);
});

test('a character’s picture is replaced, cropped and removed', async () => {
    const id = String(await writeLibraryCard(user, 'Pic.png', JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Pic', description: 'kept', extensions: {} } }), PNG));
    const read = async () => /** @type {any} */ ((await lib.rows([BigInt(id)]))[0]?.item);
    const pictureOf = async () => {
        const { rows } = await view('characterList.rows', tab);
        return rows.map((/** @type {any} */ row) => row.read?.() ?? row).find((/** @type {any} */ row) => row.name === 'Pic').picture;
    };
    const tab = contextOf('picture');
    await change({ what: 'size', size: 100 }, tab);
    const before = await pictureOf();
    const file = path.join(user.directories.root, 'picture');
    fs.copyFileSync(path.join(import.meta.dirname, '../public/img/user-default.png'), file);
    const crop = { x: 0, y: 0, width: 20, height: 30 };
    await act('characters.picture', { character: id, crop }, { ...context, upload: { path: file, name: 'p.png', type: 'image/png', size: 1 } });
    const changed = await pictureOf();
    assert.notDeepEqual(changed, before);
    assert.deepEqual([(await read()).name, (await read()).data.extensions.avatar_crop], ['Pic', crop]);
    await act('characters.crop', { character: id, crop: null });
    assert.equal((await read()).data.extensions.avatar_crop, undefined);
    await act('characters.removePicture', { character: id });
    assert.notDeepEqual(await pictureOf(), changed);
    assert.equal(typeof (await act('characters.picture', { character: id, crop: null })).rejected, 'string');
    assert.equal(typeof (await act('characters.crop', { character: '99999', crop: null })).rejected, 'string');
});

test('a character says where it is from, and has the lorebooks and the styles chosen for it', async () => {
    const source = 'https://chub.ai/characters/someone/pat';
    const { id: made } = await writeCardWithImage(user, 'Pat.png', JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Pat', description: '{{char}} sails', extensions: { chub: { full_path: 'someone/pat' } } } }), PNG);
    const id = String(made);
    const details = async (/** @type {string} */ character) => /** @type {any} */ (await characters.queries['characters.details'].run(/** @type {any} */ ({ user: context.user, tab: 's' }), { character }));
    const first = await details(id);
    assert.deepEqual([first.source, first.globalStyles, first.crop], [source, false, null]);
    assert.equal(typeof first.picture, 'string');
    await assert.rejects(details('99999'));

    await act('characters.globalStyles', { character: id, allowed: true });
    assert.equal((await details(id)).globalStyles, true);
    await act('characters.globalStyles', { character: id, allowed: false });
    assert.equal((await details(id)).globalStyles, false);

    const [main, other] = await Promise.all(['Sea', 'Land'].map(async name => String((await lib.books.create(name, { entries: {} })).book)));
    await act('characters.lorebook', { character: id, lorebook: main });
    await act('characters.lorebooks', { character: id, lorebooks: [main, other] });
    const linked = async () => [((await lib.cards([BigInt(id)]))[0]).data.extensions.world, await lib.extraBookNames(BigInt(id))];
    assert.deepEqual(await linked(), ['Sea', ['Land']]);
    await act('characters.lorebook', { character: id, lorebook: null });
    assert.deepEqual((await linked())[1], ['Land']);
    assert.ok(!(await linked())[0]);
    assert.equal(typeof (await act('characters.lorebook', { character: id, lorebook: '99999' })).rejected, 'string');

    assert.equal((await act('characters.putInPersonas', { character: id })).outcome.done, 'asks');
    assert.equal((await act('characters.putInPersonas', { character: id, swap: false })).outcome.done, 'put');
    assert.equal((await act('characters.putInPersonas', { character: id, swap: false })).outcome.done, 'already');
    assert.deepEqual(listsOf(/** @type {any} */ (await lib.character(BigInt(id)))), ['characters', 'personas']);
});

test('rows show the creator or the version, and their tags in the order chosen', async () => {
    const tab = contextOf('shown');
    const set = (/** @type {string} */ name, /** @type {string} */ value) => /** @type {any} */ (settingsDocumentOf(user.directories)).state([], name, value, { level: 'user', session: null, device: undefined, character: null, point: null, actor: { user: 'u', session: null } });
    const tagsOfBea = async () => {
        const { rows, tags } = await view('characterList.rows', tab);
        const named = new Map(tags.map((/** @type {any} */ kept) => kept.read?.() ?? kept).map((/** @type {any} */ tag) => [tag.thing, tag.name]));
        return rows.map((/** @type {any} */ row) => row.read?.() ?? row).find((/** @type {any} */ row) => row.name === 'Bea').tags.map((/** @type {string} */ thing) => named.get(thing));
    };
    await lib.tags.create({ id: 'aaa', name: 'aaa' });
    await lib.tags.assign(BigInt(ids.Bea), 'aaa');
    await change({ what: 'size', size: 100 }, tab);
    assert.equal((await view('characterList.rows', tab)).auxiliary, 'version');
    assert.deepEqual(await tagsOfBea(), ['calm', 'loud', 'aaa']);
    await set('aux_field', 'creator');
    await set('tag_sort_mode', 'alphabetical');
    assert.equal((await view('characterList.rows', tab)).auxiliary, 'creator');
    assert.deepEqual(await tagsOfBea(), ['aaa', 'calm', 'loud']);
});

test('an account that is closed leaves no jobs to one of the same name', async () => {
    const other = contextOf('closed');
    await act('characters.download', { sources: ['https://nowhere.invalid/x', 'https://nowhere.invalid/y'], tags: [] }, other);
    assert.equal(Object.keys(work.ports.jobs.read(other.user).jobs).length, 1);
    await work.closeUser(other.user);
    assert.deepEqual(work.ports.jobs.read(other.user).jobs, {});
});
