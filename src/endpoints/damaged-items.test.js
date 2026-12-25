import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, test } from 'bun:test';

import express from 'express';

import { write as writeCard } from '../character-card-parser.js';
import { damageText, damageable } from '../../tests/util/damage.js';
import '../fetch-patch.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const { router: chatsRouter } = await import('./chats.js');
const { router: charactersRouter } = await import('./characters.js');
const { router: groupsRouter } = await import('./groups.js');
const { router: generationRouter } = await import('./generation.js');
const { writeAllSettings } = await import('../settings-store.js');
const { newSessionKey } = await import('../chat-engine.js');
const { SESSION_HEADER } = await import('../request-session.js');
const { TYPE } = await import('../library-codes.js');
const { importWorldInfoFromRaw } = await import('./worldinfo.js');
const { resolveTextCompletionGenerationInput } = await import('../text-completion-generation-input.js');
const { resolveChatCompletionGenerationInput } = await import('../chat-completion-generation-input.js');
const { convertedUser, writeLibraryCard, namedChat, chatContextOf } = await import('../../tests/converted-user.fixture.js');

const user = await convertedUser('st-damaged-items-test-');
const { directories, store } = user;
globalThis.DATA_ROOT = user.dataRoot;
writeAllSettings(directories, { username: 'Tester', main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'generic', generic_model: 'test' } });

const baseImage = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'img', 'ai4.png'));

async function writeCharacter(avatar, name, { description = '', first_mes = 'Hi.', world = '' } = {}) {
    const fields = { name, description, personality: '', scenario: '', first_mes, mes_example: '' };
    const card = {
        spec: 'chara_card_v2', spec_version: '2.0', ...fields, avatar,
        data: { ...fields, system_prompt: '', post_history_instructions: '', character_version: '', creator_notes: '', alternate_greetings: [], extensions: world ? { world } : {} },
    };
    const cardJson = JSON.stringify(card);
    await writeLibraryCard(user, avatar, cardJson, writeCard(baseImage, cardJson));
}

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
    req.user = user.user;
    next();
});
app.use('/api/chats', chatsRouter);
app.use('/api/characters', charactersRouter);
app.use('/api/groups', groupsRouter);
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

/**
 * @param {{ status: number, body: any }} answer
 * @param {string} message
 */
function refused(answer, message) {
    assert.equal(answer.status, 409);
    assert.equal(answer.body.message, message);
    assert.equal(answer.body.error, message);
}

await writeCharacter('Ada.png', 'Ada');
await writeCharacter('Bo.png', 'Bo', { description: damageable('bo') });
await writeCharacter('Cy.png', 'Cy');
await writeCharacter('Eve.png', 'Eve', { first_mes: damageable('eve') });
await writeCharacter('Zed.png', damageable('zed'));
await writeCharacter('Zz.png', `${'x'.repeat(6000)}<zz`);
const group = (await post('groups/create', { name: 'Trio', members: ['Ada.png', 'Bo.png', 'Cy.png'] })).body;
const lost = (await post('groups/create', { name: damageable('lost'), members: ['Ada.png'] })).body;
const [boThing, zedThing] = (await store.lib.ids(TYPE.character, ['Bo.png', 'Zed.png'])).map(String);
for (const mark of ['bo', 'eve', 'zed', 'lost']) assert.ok(damageText(user, mark) > 0);

const BO = 'The character "Bo" is damaged and can\'t be read.';

test('character list gives a damaged character in its place among the others', async () => {
    const query = { page: 1, pageSize: 10, sortField: 'name', sortOrder: 'asc', includeGroups: false };
    const listed = await post('characters/query', query);
    assert.equal(listed.status, 200);
    const rows = listed.body.rows.map(row => row.item ?? row);
    assert.equal(listed.body.total, rows.length);
    const at = rows.findIndex(row => row.damaged);
    assert.deepEqual(rows[at], { damaged: true, name: '', avatar: 'Zed.png', thing: zedThing });
    assert.deepEqual(rows.slice(at - 1, at + 2).map(row => row.avatar), ['Eve.png', 'Zed.png', 'Zz.png'].slice(0, rows.length - at + 1));

    const { status, body } = await post('characters/batch', { avatars: ['Ada.png', 'Bo.png', 'Cy.png'] });
    assert.equal(status, 200);
    const batch = Array.isArray(body) ? body : body.data ?? body.characters;
    assert.deepEqual(batch.map(c => [c.name, c.damaged ?? false]), [['Ada', false], ['Bo', true], ['Cy', false]]);
});

test('groups are listed with a damaged one, and one with a damaged member, in their places', async () => {
    const { status, body } = await post('groups/batch', { ids: [lost.id, group.id] });
    assert.equal(status, 200);
    const [damaged, read] = Array.isArray(body) ? body : body.data ?? body.groups;
    assert.deepEqual([damaged.damaged, damaged.id, damaged.name], [true, lost.id, '']);
    assert.deepEqual(read.members, ['Ada.png', 'Bo.png', 'Cy.png']);
});

test('a damaged character can\'t be opened, edited, renamed, exported or duplicated', async () => {
    refused(await post('characters/get', { avatar_url: 'Bo.png' }), BO);
    refused(await post('characters/merge-attributes', { avatar: 'Bo.png', data: { creator_notes: 'x' } }), `${BO} It wasn't changed.`);
    refused(await post('characters/rename', { avatar_url: 'Bo.png', new_name: 'Bob' }), `${BO} It wasn't changed.`);
    refused(await post('characters/export', { avatar_url: 'Bo.png', format: 'json' }), `${BO} It wasn't exported.`);
    refused(await post('characters/export', { avatar_url: 'Bo.png', format: 'png' }), `${BO} It wasn't exported.`);
    assert.deepEqual(await post('characters/duplicate', { avatar_url: 'Bo.png' }).then(({ status, body }) => ({ status, body })), { status: 409, body: { error: true, message: `${BO} It wasn't duplicated.` } });
    assert.equal((await post('chats/open', { avatar_url: 'Bo.png' })).body.first_message.mes, 'Hi.', 'its chat needs only the greeting');
    refused(await post('chats/open', { avatar_url: 'Eve.png' }), 'Something this needs is damaged and can\'t be read. The chat wasn\'t opened.');
    refused(await post('characters/delete', { avatar_url: 'Bo.png', delete_chats: true }), `${BO} It wasn't deleted.`);
    const [still] = await store.lib.ids(TYPE.character, ['Bo.png']);
    assert.equal(String(still), boThing);
});

test('a prompt that needs a damaged card is refused and names it', async () => {
    const session = newSessionKey();
    const chatContext = await chatContextOf(store, { group: group.id }, session);
    const joined = (await post('groups/create', { name: 'Joined', members: ['Ada.png', 'Bo.png'], generation_mode: 1 })).body;
    const joinedChat = await chatContextOf(store, { group: joined.id }, session);
    for (const [api, resolve] of Object.entries(inputs)) {
        await assert.rejects(resolve({ avatar: 'Bo.png', chatContext: null }), { id: BigInt(boThing) }, api);
        await assert.rejects(resolve({ avatar: 'Ada.png', groupId: joined.id, chatContext: joinedChat }), { id: BigInt(boThing) }, `${api}, with everyone's definitions`);
        assert.equal((await resolve({ avatar: 'Ada.png', groupId: group.id, chatContext })).name2, 'Ada', `${api}, with only the speaker's`);
        assert.equal((await resolve({ avatar: 'Ada.png', chatContext: null })).name2, 'Ada', api);
    }
    const answer = await post('generation/prompt', { character_avatar: 'Bo.png', type: 'normal' });
    assert.equal(answer.status, 400);
    assert.equal(answer.body.error.message, `${BO} The prompt wasn't sent.`);
});

const said = (/** @type {string} */ mes, is_user = false) => ({ name: is_user ? 'Tester' : 'Ada', is_user, mes, send_date: 1, extra: {} });

test('an opened chat gives a damaged message in its place; changes and prompts that need it are refused', async () => {
    const session = newSessionKey();
    const ids = await namedChat(store, { avatar: 'Ada.png' }, 'Harbor', [said('One', true), said(damageable('two')), said('Three', true), said(damageable('four'))], { session });
    assert.ok(damageText(user, 'two') > 0);

    const opened = await post('chats/open', { avatar_url: 'Ada.png' }, session);
    assert.equal(opened.status, 200, opened.text.slice(0, 300));
    const { messages } = opened.body;
    assert.equal(messages.length, 4);
    assert.deepEqual([messages[0].mes, messages[2].mes, messages[3].mes], ['One', 'Three', damageable('four')]);
    assert.equal(messages[1].damaged, true);
    assert.equal(messages[1].mes, '');
    const damagedNode = messages[1].node_id;
    assert.equal(typeof damagedNode, 'string');

    const edit = await post('chats/message/edit', { avatar_url: 'Ada.png', node_id: damagedNode, content: said('Changed') }, session);
    assert.equal(edit.status, 409, edit.text);
    assert.match(edit.body.message, /is damaged and can't be read\. It wasn't changed\.$/u);
    const again = await post('chats/open', { avatar_url: 'Ada.png' }, session);
    assert.equal(again.body.messages[1].damaged, true, 'nothing was written over it');

    const exported = await post('chats/export', { avatar_url: 'Ada.png', format: 'jsonl', node_id: ids[3], file: 'Harbor.jsonl', exportfilename: 'h.jsonl' }, session);
    refused(exported, 'Message #1 in this chat is damaged and can\'t be read. The chat wasn\'t exported.');

    const chatContext = await chatContextOf(store, { avatar: 'Ada.png' }, session);
    for (const [api, resolve] of Object.entries(inputs)) {
        await assert.rejects(resolve({ avatar: 'Ada.png', chatContext, nodeId: ids[3] }), /Message #1 in this chat is damaged/u, api);
        await resolve({ avatar: 'Ada.png', chatContext, nodeId: ids[0] });
    }
    const prompt = await post('generation/prompt', { character_avatar: 'Ada.png', node_id: ids[3], type: 'normal' }, session);
    assert.equal(prompt.status, 400);
    assert.equal(prompt.body.error.message, 'Message #1 in this chat is damaged and can\'t be read. The prompt wasn\'t sent.');
});

test('a damaged last reply doesn\'t stop its own regeneration, which leaves it out', async () => {
    const session = newSessionKey();
    const [, nodeId] = await namedChat(store, { avatar: 'Cy.png' }, 'Pier', [said('One', true), said(damageable('last'))], { session });
    assert.ok(damageText(user, 'last') > 0);
    const chatContext = await chatContextOf(store, { avatar: 'Cy.png' }, session);
    for (const [api, resolve] of Object.entries(inputs)) {
        await assert.rejects(resolve({ avatar: 'Cy.png', chatContext, nodeId }), /Message #1 in this chat is damaged/u, api);
        await resolve({ avatar: 'Cy.png', chatContext, nodeId, isSwipe: true, type: 'regenerate' });
    }
});

test('a prompt that reads a damaged lorebook entry is refused and names it', async () => {
    await importWorldInfoFromRaw(directories, 'Coast', JSON.stringify({ entries: {
        0: { uid: 0, key: ['pier'], comment: 'Pier', content: 'Old.' },
        1: { uid: 1, key: ['quay'], comment: 'Quay', content: damageable('quay') },
    } }));
    await writeCharacter('Dee.png', 'Dee', { world: 'Coast' });
    assert.ok(damageText(user, 'quay') > 0);
    const answer = await post('generation/prompt', { character_avatar: 'Dee.png', type: 'normal' });
    assert.equal(answer.status, 400);
    assert.equal(answer.body.error.message, 'The lorebook entry "Quay" in "Coast" is damaged and can\'t be read. The prompt wasn\'t sent.');
});
