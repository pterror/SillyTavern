import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, spyOn, test } from 'bun:test';

import express from 'express';
import { chatsFeature } from '@st/chats/server';

import { write as writeCard } from '../character-card-parser.js';
import { damageText, damageable } from '../../tests/util/damage.js';
import '../fetch-patch.js';

const { router: chatsRouter } = await import('./chats.js');
const { router: charactersRouter } = await import('./characters.js');
const { router: generationRouter } = await import('./generation.js');
const { writeAllSettings } = await import('../settings-store.js');
const { newSessionKey } = await import('../chat-engine.js');
const { chatChanges } = await import('../chats-changes.js');
const { chatReads } = await import('../chats-reads.js');
const { emptyBin, listBin, restoreFromBin } = await import('../bin.js');
const { isDamage } = await import('../damaged.js');
const { statementKey } = await import('../held.js');
const { characterPorts } = await import('../library-ports.js');
const { SESSION_HEADER } = await import('../request-session.js');
const { TYPE } = await import('../library-codes.js');
const { importWorldInfoFromRaw } = await import('./worldinfo.js');
const { resolveTextCompletionGenerationInput } = await import('../text-completion-generation-input.js');
const { resolveChatCompletionGenerationInput } = await import('../chat-completion-generation-input.js');
const { convertedUser, writeLibraryCard, namedChat, replyAsked, treeOf } = await import('../../tests/converted-user.fixture.js');

const user = await convertedUser('st-damaged-items-test-');
const { directories, store } = user;
globalThis.DATA_ROOT = user.dataRoot;
writeAllSettings(directories, { username: 'Tester', main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'generic', generic_model: 'test' } });

const baseImage = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'public', 'img', 'ai4.png'));

async function writeCharacter(avatar, name, { description = '', first_mes = 'Hi.', world = '' } = {}) {
    const fields = { name, description, personality: '', scenario: '', first_mes, mes_example: '' };
    const card = {
        spec: 'chara_card_v2', spec_version: '2.0', ...fields, avatar,
        data: { ...fields, system_prompt: '', post_history_instructions: '', character_version: '', creator_notes: '', alternate_greetings: [], extensions: world ? { world } : {} },
    };
    const cardJson = JSON.stringify(card);
    return String(await writeLibraryCard(user, avatar, cardJson, writeCard(baseImage, cardJson)));
}

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
    req.user = user.user;
    next();
});
app.use('/api/chats', chatsRouter);
app.use('/api/characters', charactersRouter);
app.use('/api/generation', generationRouter);
const server = app.listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));

async function post(route, body, session = newSessionKey()) {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/${route}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', [SESSION_HEADER]: session }, body: JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not every answer is JSON */ }
    return { status: res.status, body: json, text };
}

afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    await user.close();
});

const inputs = {
    text: (/** @type {any} */ params) => resolveTextCompletionGenerationInput(directories, { countTokens: async text => text.length, encodeTokens: () => [], ...params }),
    chat: (/** @type {any} */ params) => resolveChatCompletionGenerationInput(directories, { countTokenAsyncFn: async () => 1, ...params }),
};

/** @typedef {import('../../tests/converted-user.fixture.js').People} People */

/**
 * @param {People} people
 * @param {{ nodeId?: string, speaker?: string, session?: string }} [of]
 */
async function asked(people, of = {}) {
    const { chat: chatContext, speaker } = await replyAsked(user, people, of);
    return { chatContext, speaker, nodeId: of.nodeId ?? null };
}

const historyOf = async (/** @type {People} */ people) => String(await treeOf(store, people));

/**
 * @param {{ status: number, body: any }} answer
 * @param {string} message
 */
function refused(answer, message) {
    assert.equal(answer.status, 409);
    assert.equal(answer.body.message, message);
    assert.equal(answer.body.error, message);
}

const ada = await writeCharacter('Ada.png', 'Ada');
const bo = await writeCharacter('Bo.png', 'Bo', { description: damageable('bo') });
const cy = await writeCharacter('Cy.png', 'Cy');
await writeCharacter('Eve.png', 'Eve', { first_mes: damageable('eve') });
const zed = await writeCharacter('Zed.png', damageable('zed'));
await writeCharacter('Zz.png', `${'x'.repeat(6000)}<zz`);
for (const mark of ['bo', 'eve', 'zed']) assert.ok(damageText(user, mark) > 0);

const BO = 'The character "Bo" is damaged and can\'t be read.';

test('character list gives a damaged character in its place among the others', async () => {
    const query = { page: 1, pageSize: 10, sortField: 'name', sortOrder: 'asc', filter: { lists: ['characters'] } };
    const listed = await post('characters/query', query);
    assert.equal(listed.status, 200);
    const rows = listed.body.rows.map(row => row.item ?? row);
    assert.equal(listed.body.total, rows.length);
    const at = rows.findIndex(row => row.damaged);
    assert.deepEqual([rows[at].avatar, rows[at].name, rows[at].id], ['Zed.png', '', zed]);
    assert.deepEqual(rows.slice(at - 1, at + 2).map(row => row.avatar), ['Eve.png', 'Zed.png', 'Zz.png'].slice(0, rows.length - at + 1));

    const { status, body } = await post('characters/batch', { ids: [ada, bo, cy], full: true });
    assert.equal(status, 200);
    assert.deepEqual(body.map(c => [c.name, c.damaged ?? false]), [['Ada', false], ['Bo', true], ['Cy', false]]);
});

test('a card that can\'t be put together is shown as damaged among the others, and named where it is needed', async () => {
    const ivy = await writeCharacter('Ivy.png', 'Ivy');
    const [ivyId, adaId] = [BigInt(ivy), BigInt(ada)];
    await store.lib.store.commit([{ kind: 'valueDelete', entity: ivyId, field: 'name:data' }]);
    const logged = spyOn(console, 'warn').mockImplementation(() => {});
    try {
        const shown = (/** @type {any[]} */ rows) => rows.map(row => row.item ?? row).map(row => [row.id, row.name, row.damaged ?? false]);
        const wanted = [[ada, 'Ada', false], [ivy, 'Ivy', true]];
        const listed = await post('characters/query', { filter: { ids: [ada, ivy] }, sort: { field: 'name', order: 'asc' } });
        assert.deepEqual(shown(listed.body.rows), wanted);
        assert.deepEqual(shown((await post('characters/batch', { ids: [ada, ivy] })).body), wanted);
        assert.deepEqual(shown((await post('characters/batch', { ids: [ada, ivy], full: true })).body), wanted);
        assert.deepEqual((await store.lib.cardsWith([adaId, ivyId], ['description'], { shown: true })).map(card => card?.card.data.name ?? null), ['Ada', null]);
        refused(await post('characters/get', { character: ivy }), 'The character "Ivy" is damaged and can\'t be read.');
        for (const resolve of Object.values(inputs)) await assert.rejects(resolve(await asked({ avatar: 'Ivy.png' })), { id: ivyId, name: 'BrokenCard' });
    } finally {
        logged.mockRestore();
    }
});

test('a damaged character can\'t be opened, edited, renamed, exported or duplicated', async () => {
    refused(await post('characters/get', { character: bo }), BO);
    refused(await post('characters/merge-attributes', { character: bo, data: { creator_notes: 'x' } }), `${BO} It wasn't changed.`);
    refused(await post('characters/rename', { character: bo, new_name: 'Bob' }), `${BO} It wasn't changed.`);
    refused(await post('characters/export', { character: bo, format: 'json' }), `${BO} It wasn't exported.`);
    refused(await post('characters/export', { character: bo, format: 'png' }), `${BO} It wasn't exported.`);
    assert.deepEqual(await post('characters/duplicate', { character: bo }).then(({ status, body }) => ({ status, body })), { status: 409, body: { error: true, message: `${BO} It wasn't duplicated.` } });
});

test('a damaged character goes to the bin, comes back and is erased', async () => {
    const [fay, gil] = [await writeCharacter('Fay.png', 'Fay', { description: damageable('fay') }), await writeCharacter('Gil.png', damageable('gil'))];
    for (const mark of ['fay', 'gil']) assert.ok(damageText(user, mark) > 0);
    const bin = async () =>
        (await listBin(store, { limit: 10 }))
            .map(({ thing, kind, name }) => [Object.values(thing)[0], kind, name])
            .sort();
    const there = async () => (await store.lib.ids(TYPE.character, ['Fay.png', 'Gil.png'])).map((id) => id !== null);
    const remove = () =>
        characterPorts({ historiesDeleted: async () => {} }).delete({ handle: 'u', directories }, newSessionKey(), {
            characters: [fay, gil],
            keepPictures: true,
        });
    const deleted = { done: true, linked: null };
    assert.deepEqual(await remove(), deleted);
    assert.deepEqual(await bin(), [
        [fay, 'character', 'Fay'],
        [gil, 'character', null],
    ]);
    assert.deepEqual(await there(), [false, false]);
    assert.equal(await remove(), 'character gone');

    for (const id of [fay, gil]) assert.equal(await restoreFromBin(store, { entity: BigInt(id) }), 'ok');
    assert.deepEqual(await there(), [true, true]);

    assert.deepEqual(await remove(), deleted);
    await emptyBin(store, directories);
    assert.deepEqual(await bin(), []);
    assert.deepEqual(await store.lib.entities([BigInt(fay), BigInt(gil)]), [null, null]);
    for (const file of ['Fay.png', 'Gil.png']) assert.equal(fs.existsSync(path.join(directories.characters, file)), false);
});

test('a damaged entry and a damaged lorebook go to the bin, come back and are erased', async () => {
    const { books } = store.lib;
    await importWorldInfoFromRaw(directories, 'Marsh', JSON.stringify({ description: damageable('lore'), entries: {
        0: { uid: 0, key: ['fen'], comment: 'Fen', content: damageable('fen') },
        1: { uid: 1, key: ['moor'], comment: 'Moor', content: 'Whole.' },
    } }));
    const { id: book } = await books.find('Marsh');
    const [fen, moor] = await books.listed(book);
    for (const mark of ['lore', 'fen']) assert.ok(damageText(user, mark) > 0);
    const bin = async () => (await listBin(store, { limit: 10 })).map(({ thing, kind }) => [String(Object.values(thing)[0]), kind]);
    const listed = async () => (await books.listed(book)).map(x => x.place);

    assert.equal((await books.removeEntry(book, fen.place, 'delete')).binned, true);
    assert.deepEqual([await bin(), await listed()], [[[String(fen.entity.id), 'entry']], [moor.place]]);
    assert.ok('unreachableLoops' in await books.restoreIn(book, fen.place));
    assert.deepEqual([await bin(), await listed()], [[], [fen.place, moor.place]]);

    assert.deepEqual(await books.delete(book), { choosers: [] });
    assert.deepEqual(await bin(), [[String(book), 'lorebook']]);
    assert.deepEqual(await books.undelete(book), { choosers: [] });
    assert.deepEqual([await bin(), await listed()], [[], [fen.place, moor.place]]);

    await books.removeEntry(book, fen.place, 'delete');
    await books.delete(book);
    await emptyBin(store, directories);
    assert.deepEqual(await bin(), []);
    assert.deepEqual(await store.lib.entities([book, fen.entity.id]), [null, null]);
});

test('a prompt that needs a damaged card is refused and names it', async () => {
    const everyones = { set: { key: 'name', equals: 'replies/definitions' }, aspect: 'value', value: 'unmuted' };
    const { tree } = await store.chats.start({
        people: [ada, bo].map(id => ({ character: BigInt(id) })), set: { [statementKey(everyones)]: everyones }, actor: { user: 'u', session: null },
    });
    for (const [api, resolve] of Object.entries(inputs)) {
        await assert.rejects(resolve(await asked({ avatar: 'Bo.png' })), { id: BigInt(bo) }, api);
        await assert.rejects(resolve(await asked({ avatars: ['Ada.png', 'Bo.png'], tree: String(tree) })), { id: BigInt(bo) }, `${api}, with everyone's definitions`);
        assert.equal((await resolve(await asked({ avatars: ['Ada.png', 'Bo.png', 'Cy.png'] }))).name2, 'Ada', `${api}, with only the speaker's`);
    }
    const answer = await post('generation/prompt', { history: await historyOf({ avatar: 'Bo.png' }), speaker: bo, node_id: null, type: 'normal' });
    assert.equal(answer.status, 400);
    assert.equal(answer.body.error.message, `${BO} The prompt wasn't sent.`);
});

const said = (/** @type {string} */ mes, is_user = false) => ({ name: is_user ? 'Tester' : 'Ada', is_user, mes, send_date: 1, extra: {} });

test('a chat gives a damaged message in its place; changes and prompts that need it are refused', async () => {
    const session = newSessionKey();
    const people = { avatar: 'Ada.png' };
    const ids = await namedChat(store, people, 'Harbor', [said('One', true), said(damageable('two')), said('Three', true), said(damageable('four'))], { session });
    assert.ok(damageText(user, 'two') > 0);

    const history = await historyOf(people);
    const context = /** @type {any} */ ({ user: { handle: 'u', directories }, session, actsFor: session, device: null, chat: null, upload: null });
    const feature = chatsFeature({
        ...chatReads({ nameStylesFor: async () => ({ styles: {}, things: {} }) }),
        ...chatChanges({ shows: () => {}, historyDeleted: async () => {} }),
    });
    const texts = async () => /** @type {any} */ (await feature.queries['messages.read'].run(context, { history, at: ids[3], limit: 10 }))
        .messages.map((/** @type {any} */ m) => (m.damaged ? 'damaged' : m.text)).reverse();
    const stored = ['One', 'damaged', 'Three', damageable('four')];
    assert.deepEqual(await texts(), stored);

    await assert.rejects(async () => feature.actions['messages.edit'](context, { history, edits: [{ message: ids[1], text: 'Changed' }], finished: true }), isDamage);
    assert.deepEqual(await texts(), stored, 'nothing was written over it');

    refused(await post('chats/export', { history, format: 'jsonl', node_id: ids[3] }, session), 'Message #1 in this chat is damaged and can\'t be read. The chat wasn\'t exported.');

    for (const [api, resolve] of Object.entries(inputs)) {
        await assert.rejects(resolve(await asked(people, { session, nodeId: ids[3] })), /Message #1 in this chat is damaged/u, api);
        await resolve(await asked(people, { session, nodeId: ids[0] }));
    }
    const prompt = await post('generation/prompt', { history, node_id: ids[3], type: 'normal' }, session);
    assert.equal(prompt.status, 400);
    assert.equal(prompt.body.error.message, 'Message #1 in this chat is damaged and can\'t be read. The prompt wasn\'t sent.');
});

test('a damaged last reply doesn\'t stop its own regeneration, which leaves it out', async () => {
    const session = newSessionKey();
    const people = { avatar: 'Cy.png' };
    const [, nodeId] = await namedChat(store, people, 'Pier', [said('One', true), said(damageable('last'))], { session });
    assert.ok(damageText(user, 'last') > 0);
    const at = await asked(people, { session, nodeId });
    for (const [api, resolve] of Object.entries(inputs)) {
        await assert.rejects(resolve(at), /Message #1 in this chat is damaged/u, api);
        await resolve({ ...at, isSwipe: true, type: 'regenerate' });
    }
});

test('a prompt that sends a damaged lorebook entry is refused and names it', async () => {
    await importWorldInfoFromRaw(directories, 'Coast', JSON.stringify({ entries: {
        0: { uid: 0, key: ['pier'], comment: 'Pier', content: 'Old.' },
        1: { uid: 1, key: ['quay'], constant: true, comment: 'Quay', content: damageable('quay') },
    } }));
    const dee = await writeCharacter('Dee.png', 'Dee', { world: 'Coast' });
    assert.ok(damageText(user, 'quay') > 0);
    const answer = await post('generation/prompt', { history: await historyOf({ avatar: 'Dee.png' }), speaker: dee, node_id: null, type: 'normal' });
    assert.equal(answer.status, 400);
    assert.equal(answer.body.error.message, 'The lorebook entry "Quay" in "Coast" is damaged and can\'t be read. The prompt wasn\'t sent.');
});
