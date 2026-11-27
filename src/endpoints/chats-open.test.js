import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';

import express from 'express';

import { write as writeCard } from '../character-card-parser.js';
import '../fetch-patch.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const { router } = await import('./chats.js');
const { router: tokenizersRouter } = await import('./tokenizers-current.js');
const { router: avatarsRouter } = await import('./avatars.js');
const { writeAllSettings, readSettingsAtPaths } = await import('../settings-store.js');
const { newSessionKey, chatNameAt, sessionTime, greetingGroup } = await import('../chat-engine.js');
const { SESSION_HEADER } = await import('../request-session.js');
const { TYPE } = await import('../library-engine.js');
const { convertedUser, writeLibraryCard, seedMessages, sessionPath, treeOf, namedChat } = await import('../../tests/converted-user.fixture.js');

const user = await convertedUser('st-chats-open-test-');
const { directories } = user;
globalThis.DATA_ROOT = user.dataRoot;
writeAllSettings(directories, { username: 'Tester' });

const baseImage = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'img', 'ai4.png'));

async function writeCharacter(avatar, name, firstMes, { description = '', alternateGreetings = [] } = {}) {
    const card = {
        spec: 'chara_card_v2', spec_version: '2.0', name, description, personality: '', scenario: '',
        first_mes: firstMes, mes_example: '', avatar,
        data: {
            name, description, personality: '', scenario: '', first_mes: firstMes, mes_example: '',
            system_prompt: '', post_history_instructions: '', character_version: '', creator_notes: '',
            alternate_greetings: alternateGreetings, extensions: {},
        },
    };
    const cardJson = JSON.stringify(card);
    await writeLibraryCard(user, avatar, cardJson, writeCard(baseImage, cardJson));
}

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
    req.user = { directories, profile: { handle: 'u' } };
    next();
});
app.use('/api/chats', router);
app.use('/api/tokenizers', tokenizersRouter);
app.use('/api/avatars', avatarsRouter);
const server = app.listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

async function open(body, tab) {
    const res = await fetch(`${base}/api/chats/open`, { method: 'POST', headers: { 'Content-Type': 'application/json', [SESSION_HEADER]: tab ?? 'none' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
}

const message = (mes, extra = {}) => ({ name: 'Rex', is_user: false, mes, send_date: 1, extra, ...extra });

const conversationOf = (/** @type {string | null} */ character, /** @type {string} */ tab) => chatNameAt({ group: character === null, name: character ?? '' }, /** @type {number} */ (sessionTime(tab)));

/**
 * @param {Record<string, any>} owner
 * @param {string} name
 * @param {Record<string, any>[]} chat
 * @returns {Promise<string>}
 */
async function saveWholeChat(owner, name, chat) {
    const tab = newSessionKey();
    if (!owner.group) {
        await namedChat(user.store, owner, name, chat.slice(1), { session: tab, metadata: chat[0].chat_metadata });
        return tab;
    }
    const res = await fetch(`${base}/api/chats/group/save`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', [SESSION_HEADER]: tab },
        body: JSON.stringify({ id: name, group_id: owner.group, chat }),
    });
    assert.equal(res.status, 200, `saving ${name}`);
    return tab;
}

after(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    await user.close();
    setImmediate(() => process.exit(0));
});

test('opens an unchatted card on its greeting, writing only last opened', async () => {
    await writeCharacter('Fresh.png', 'Fresh', 'Hello there.');
    const first = await open({ avatar_url: 'Fresh.png' });
    assert.equal(first.status, 200);
    assert.match(first.body.chat, /^Fresh - \d{4}-\d{2}-\d{2}@\d{2}h\d{2}m\d{2}s\d{3}ms$/);
    assert.deepEqual(first.body.messages, []);
    assert.equal(first.body.first_message_swipes.swipes[0].mes, 'Hello there.');
    assert.equal(fs.existsSync(path.join(directories.chats, 'Fresh')), false, 'no chat folder is created');
    assert.deepEqual(readSettingsAtPaths(directories, ['active_character', 'active_group']), { active_character: 'Fresh.png', active_group: null });
    assert.equal(typeof first.body.settings_hash, 'number', 'the new settings hash comes with a write');
    const again = await open({ avatar_url: 'Fresh.png' });
    assert.equal(again.body.settings_hash, undefined, 'opening it again writes nothing');
    assert.equal(again.body.chat, first.body.chat);
});

test('opens a character on its current, named or new chat', async () => {
    await writeCharacter('Rex.png', 'Rex', 'Hi.');
    const owner = { avatar: 'Rex.png' };
    const older = await saveWholeChat(owner, 'older', [{ chat_metadata: { note: 'old' } }, message('Hi, before.'), message('older reply')]);
    const newer = await saveWholeChat(owner, 'newer', [{ chat_metadata: { note: 'new' } }, message('Hi.'), message('newer reply')]);

    const onPointer = await open({ avatar_url: 'Rex.png' }, older);
    assert.equal(onPointer.body.chat, conversationOf('Rex', older));
    assert.deepEqual(onPointer.body.messages.map(m => m.mes), ['Hi, before.', 'older reply']);
    assert.equal(onPointer.body.chat_metadata.note, 'old');

    const stale = await open({ avatar_url: 'Rex.png' }, newSessionKey());
    assert.deepEqual(stale.body.messages.map(m => m.mes).at(-1), 'newer reply', 'the most recently active bookmark');

    const named = await open({ avatar_url: 'Rex.png', chat: 'older' }, newer);
    assert.deepEqual(named.body.messages.map(m => m.mes), ['Hi, before.', 'older reply']);
    assert.equal(named.body.chat, conversationOf('Rex', newer));
    assert.deepEqual((await sessionPath(user.store, owner, newer)).map(m => m.mes), ['Hi.', 'newer reply']);
    const switched = await open({ avatar_url: 'Rex.png', chat: 'older', make_current: true }, newer);
    assert.deepEqual((await sessionPath(user.store, owner, newer)).map(m => m.mes), ['Hi, before.', 'older reply']);
    assert.equal(switched.body.chat, 'older');

    const fresh = await open({ avatar_url: 'Rex.png', fresh: true }, newer);
    assert.equal(fresh.body.chat, switched.body.chat);
    assert.deepEqual(fresh.body.messages, []);
    assert.deepEqual((await sessionPath(user.store, owner, newer)).map(m => m.mes), ['Hi, before.', 'older reply']);
});

test('opens a character on its last choices without a current chat', async () => {
    await writeCharacter('Ivy.png', 'Ivy', 'Hey.');
    await writeCharacter('Rex2.png', 'Rex2', 'Hi.');
    const [firstMessageId] = await seedMessages(user.store, { avatar: 'Ivy.png' }, null, [message('Hey.')]);
    await seedMessages(user.store, { avatar: 'Ivy.png' }, firstMessageId, [{ name: 'User', is_user: true, mes: 'Hi Ivy', send_date: 2, extra: {} }]);
    const opened = await open({ avatar_url: 'Ivy.png' });
    assert.deepEqual(opened.body.messages.map(m => m.mes), ['Hey.', 'Hi Ivy']);
    const tree = await treeOf(user.store, { avatar: 'Ivy.png' });
    const session = await user.store.chats.resolveSession({ tree, user: 'u', header: 'none' });
    assert.equal(opened.body.chat, await user.store.chats.conversationName(session.session, session.identifier, tree));
    assert.match(opened.body.chat, /^Ivy - \d{4}-/);

    await user.store.chats.appendMessages({
        tree: await treeOf(user.store, { avatar: 'Ivy.png' }), treeSpeaker: null, after: firstMessageId,
        contents: [{ name: 'User', is_user: true, mes: 'Kept?', send_date: 3, extra: {} }], sendKeys: ['key-stored'], actor: { user: 'u', session: newSessionKey() },
    });
    const reopened = await open({ avatar_url: 'Ivy.png', send_keys: ['key-stored', 'key-never-arrived'] });
    assert.deepEqual(reopened.body.stored_sends, ['key-stored']);
    const otherOwner = await open({ avatar_url: 'Rex2.png', send_keys: ['key-stored'] });
    assert.deepEqual(otherOwner.body.stored_sends, [], 'another owner\'s key is not this one\'s');
});

test('opens a group on its current or named chat', async () => {
    await user.store.lib.writeGroup({ id: 'g1', name: 'Band', members: ['Rex.png'] });
    const c1 = newSessionKey();
    await user.store.chats.newChat({ tree: await treeOf(user.store, { group: 'g1' }), actor: { user: 'u', session: c1 } });
    await user.store.chats.nameSession({ session: c1, name: 'c1', actor: { user: 'u', session: c1 } });
    await saveWholeChat({ group: 'g1' }, 'c2', [{ chat_metadata: {} }, message('group says')]);
    const current = await open({ group_id: 'g1' }, c1);
    assert.equal(current.body.chat, conversationOf(null, c1));
    assert.deepEqual(current.body.messages, [], 'a chat with no messages yet');
    assert.deepEqual(readSettingsAtPaths(directories, ['active_character', 'active_group']), { active_character: null, active_group: 'g1' });

    const named = await open({ group_id: 'g1', chat: 'c2' }, c1);
    assert.deepEqual(named.body.messages.map(m => m.mes), ['group says']);
    const switched = await open({ group_id: 'g1', chat: 'c2', make_current: true }, c1);
    assert.deepEqual(switched.body.messages.map(m => m.mes), ['group says']);
    assert.equal(switched.body.chat, 'c2');
    assert.ok(switched.body.date_last_chat > 5);
});

test('includes the whole group only when the page asks', async () => {
    await user.store.lib.writeGroup({ id: 'g2', name: 'Duo', members: ['Rex.png'], disabled_members: [] });
    const tab = newSessionKey();
    const opened = await open({ group_id: 'g2', with_group: true }, tab);
    assert.equal(opened.status, 200);
    assert.equal(opened.body.group.id, 'g2');
    assert.equal(opened.body.group.name, 'Duo');
    assert.deepEqual(opened.body.group.members, ['Rex.png']);
    assert.equal(opened.body.group.chat_id, opened.body.chat);
    assert.deepEqual(opened.body.group.chats, opened.body.chats);
    assert.equal((await open({ group_id: 'g2' }, tab)).body.group, undefined);
});

test('returns 404 for unknown owners', async () => {
    assert.equal((await open({ avatar_url: 'Nobody.png' })).status, 404);
    assert.equal((await open({ group_id: 'nope' })).status, 404);
});

/**
 * @param {string} route
 * @param {'GET'|'POST'} method
 * @param {object} [body]
 */
async function postJson(route, method, body) {
    const res = await fetch(`${base}${route}`, { method, headers: { 'Content-Type': 'application/json', 'X-ST-Session': 'none' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    assert.equal(res.status, 200, route);
    return res.json();
}

test('includes the whole card only when the page asks', async () => {
    await writeCharacter('Card.png', 'Card', 'Hi from Card.', { description: 'About Card.' });
    const opened = await open({ avatar_url: 'Card.png', with_character: true });
    assert.equal(opened.status, 200);
    assert.equal(opened.body.character.avatar, 'Card.png');
    assert.equal(opened.body.character.description, 'About Card.');
    assert.equal((await open({ avatar_url: 'Card.png' })).body.character, undefined);
});

test('returns only the requested parts as their own routes would', async () => {
    await writeCharacter('Parts.png', 'Parts', 'Hello, {{user}}.', { description: 'I am {{char}}.', alternateGreetings: ['Second\r\ngreeting.'] });
    writeAllSettings(directories, { username: 'Tester', main_api: 'textgenerationwebui', power_user: { tokenizer: 1 }, textgenerationwebui_settings: { type: 'ooba', server_urls: { ooba: '' } } });
    const tokenizer = { api: 'textgenerationwebui', type: 'ooba', url: '', model: '', tokenizerSetting: 1 };

    const opened = await open({ avatar_url: 'Parts.png', parts: { card_token_counts: { page_macro_context: {} }, personas: {}, unknown: {} } });
    assert.equal(opened.status, 200);
    const { parts } = opened.body;
    assert.deepEqual(Object.keys(parts).sort(), ['card_token_counts', 'personas']);

    const texts = ['Parts', 'I am Parts.', '', '', '', '', '', '', '', 'Hello, Tester.', 'Second\ngreeting.'];
    const counted = await postJson('/api/tokenizers/current/count', 'POST', { state: tokenizer, texts, padding: 0 });
    assert.deepEqual(parts.card_token_counts.counts, counted.counts, 'counted with the connection the settings choose');
    assert.equal(parts.card_token_counts.avatar, 'Parts.png');
    assert.deepEqual(parts.card_token_counts.tokenizer, counted.tokenizer);

    assert.deepEqual(parts.personas, await postJson('/api/avatars/get', 'POST'));

    await user.store.lib.writeGroup({ id: 'g3', name: 'Trio', members: ['Parts.png', 'Rex.png'], disabled_members: [] });
    const group = await open({ group_id: 'g3', parts: { card_token_counts: {}, personas: {} } });
    assert.deepEqual(Object.keys(group.body.parts), ['personas'], 'a group\'s open has no card to count');
    assert.deepEqual((await open({ avatar_url: 'Parts.png' })).body.parts, {});
    writeAllSettings(directories, { username: 'Tester' });
});

test('opens with the counts of the texts it shows, and a metadata save answers with the counts of the texts it saved', async () => {
    const { textCountKey } = await import('../../public/scripts/text-count-key.js');
    await writeCharacter('Noted.png', 'Noted', 'Hello.');
    writeAllSettings(directories, {
        username: 'Tester', main_api: 'textgenerationwebui', user_avatar: 'me.png', power_user: { tokenizer: 1, persona_data: { 'me.png': { description: 'A tall traveller.' } }, context: { story_string: '{{description}}' } },
        textgenerationwebui_settings: { type: 'ooba', server_urls: { ooba: '' } },
        extension_settings: { note: { default: 'Keep it short.', chara: [{ name: 'Noted', prompt: 'Noted limps.' }] } },
    });
    const tokenizer = { api: 'textgenerationwebui', type: 'ooba', url: '', model: '', tokenizerSetting: 1 };
    const countOf = async (/** @type {string[]} */ texts) => (await postJson('/api/tokenizers/current/count', 'POST', { state: tokenizer, texts, padding: 0 })).counts;

    const tab = newSessionKey();
    const opened = await open({ avatar_url: 'Noted.png', parts: { text_counts: {} } }, tab);
    const shown = ['A tall traveller.', '{{description}}', 'Keep it short.', 'Noted limps.'];
    const counts = await countOf(shown);
    for (const [i, text] of shown.entries()) assert.equal(opened.body.parts.text_counts.counts[textCountKey(text)], counts[i], text);

    const saved = await fetch(`${base}/api/chats/metadata`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', [SESSION_HEADER]: tab },
        body: JSON.stringify({ avatar_url: 'Noted.png', set: { note_prompt: 'It rains all day.', note_depth: 4 } }),
    });
    const answer = await saved.json();
    assert.deepEqual(answer.text_counts.counts, { [textCountKey('It rains all day.')]: (await countOf(['It rains all day.']))[0] });
    const reopened = await open({ avatar_url: 'Noted.png', parts: { text_counts: {} } }, tab);
    assert.equal(typeof reopened.body.parts.text_counts.counts[textCountKey('It rains all day.')], 'number', 'the chat\'s own note opens with its count');
    writeAllSettings(directories, { username: 'Tester' });
});

test('a change of tokenizer answers with the counts of every text shown and of the shown card, by the new tokenizer', async () => {
    const { textCountKey } = await import('../../public/scripts/text-count-key.js');
    await writeCharacter('Shown card.png', 'Shown card', 'Hello.', { description: 'Tall and quiet.' });
    const state = (/** @type {number} */ tokenizerSetting) => ({ api: 'textgenerationwebui', type: 'ooba', url: '', model: '', tokenizerSetting });
    const shown = ['A draft no request saved.', 'A worldbuilding entry\'s text.'];
    const refresh = (/** @type {number} */ tokenizerSetting, /** @type {string | null} */ countsKey) => postJson('/api/tokenizers/current/tokenizer', 'POST', {
        state: state(tokenizerSetting), shown_texts: shown, displayed_card: 'Shown card.png', counts_key: countsKey,
    });

    const first = await refresh(1, null);
    const counted = await postJson('/api/tokenizers/current/count', 'POST', { state: state(1), texts: shown, padding: 0 });
    assert.deepEqual(first.text_counts.counts, Object.fromEntries(shown.map((text, i) => [textCountKey(text), counted.counts[i]])));
    assert.equal(first.text_counts.key, first.counts_key, 'the counts name the tokenizer that counted them');
    assert.equal(first.card_token_counts.key, first.counts_key);
    assert.equal(first.card_token_counts.avatar, 'Shown card.png');
    assert.ok(first.card_token_counts.counts[1] > 0, 'the description is counted');

    const same = await refresh(1, first.counts_key);
    assert.deepEqual(Object.keys(same), ['counts_key', 'tokenizer'], 'the same tokenizer counts nothing again');

    const changed = await refresh(0, first.counts_key);
    assert.notEqual(changed.counts_key, first.counts_key);
    const recounted = await postJson('/api/tokenizers/current/count', 'POST', { state: state(0), texts: shown, padding: 0 });
    assert.deepEqual(changed.text_counts.counts, Object.fromEntries(shown.map((text, i) => [textCountKey(text), recounted.counts[i]])));
    assert.equal(changed.card_token_counts.counts.length, first.card_token_counts.counts.length);
});

test('opens with the tab\'s current greeting, tracked by id', async () => {
    await writeCharacter('Shown.png', 'Shown', 'First', { alternateGreetings: ['Second', 'Third'] });
    const tab = newSessionKey();
    const { showGreeting } = await import('../tab-views.js');
    const { hashGreetingText } = await import('../greeting-ops.js');
    assert.equal((await open({ avatar_url: 'Shown.png' }, tab)).body.greeting_selected, null);
    const { greetings } = await user.store.lib.greetingModel('Shown.png');
    assert.equal(await showGreeting(user.store.lib, tab, 'Shown.png', greetings[2].id, 2), true);
    assert.equal(await showGreeting(user.store.lib, tab, 'Shown.png', greetings[0].id, 1), false, 'a move made earlier that arrives later is not kept');
    assert.deepEqual((await open({ avatar_url: 'Shown.png' }, tab)).body.greeting_selected, { id: greetings[2].id });
    assert.equal((await open({ avatar_url: 'Shown.png' }, newSessionKey())).body.greeting_selected, null, 'another tab has its own');

    const { changeGreetings } = await import('./characters.js');
    await changeGreetings({ directories, store: user.store, actor: null, avatar: 'Shown.png', change: { op: 'delete', id: greetings[0].id, hash: hashGreetingText('First') } });
    assert.deepEqual((await open({ avatar_url: 'Shown.png' }, tab)).body.greeting_selected, { id: greetings[2].id });
    await changeGreetings({ directories, store: user.store, actor: null, avatar: 'Shown.png', change: { op: 'delete', id: greetings[2].id, hash: hashGreetingText('Third') } });
    assert.equal((await open({ avatar_url: 'Shown.png' }, tab)).body.greeting_selected, null, 'a deleted greeting gives way to the first');
});

test('returns the character\'s styles again after a style edit', async () => {
    await writeCharacter('Looked.png', 'Looked', 'Hi.');
    const tab = newSessionKey();
    const opened = await open({ avatar_url: 'Looked.png' }, tab);
    assert.equal(opened.status, 200);
    const [thing] = await user.store.lib.ids(TYPE.character, ['Looked.png']);
    assert.deepEqual(Object.keys(opened.body.nameStyles.things), [String(thing)]);
    assert.deepEqual(opened.body.nameStyles.styles[opened.body.nameStyles.things[String(thing)]], { layers: {}, picture: { before: false, after: false, crop: null, image: null }, note: null, fonts: [] });

    const { nameStyles } = await import('../ui-wiring.js');
    const uiUser = { handle: 'u', directories };
    const context = { user: uiUser, session: tab, chat: null, upload: null };
    const edit = await nameStyles.area.actions['nameStyles.setDeclarations'](context, { level: { thing: String(thing) }, state: 'rest', set: [{ property: 'color', value: 'teal' }], reset: [] });
    assert.deepEqual(edit.changed, ['nameStyles.nameStyle', 'nameStyles.rendered']);
    const renderedView = await nameStyles.area.views['nameStyles.rendered'](context);
    assert.deepEqual(renderedView.nameStyles.styles[renderedView.nameStyles.things[String(thing)]].layers.rest, [{ property: 'color', value: 'teal' }]);

    const untabbed = await open({ avatar_url: 'Looked.png' });
    assert.deepEqual(untabbed.body.nameStyles, { styles: {}, things: {} });
});

test('opens a new group chat with every member\'s greetings as swipes', async () => {
    await writeCharacter('Mo.png', 'Mo', 'Mo here.', { alternateGreetings: ['Mo again.'] });
    await writeCharacter('Quiet.png', 'Quiet', '');
    await writeCharacter('Lu.png', 'Lu', 'Lu here.');
    await user.store.lib.writeGroup({ id: 'g-fresh', name: 'Fresh band', members: ['Quiet.png', 'Mo.png', 'Lu.png'] });
    const tab = newSessionKey();
    await user.store.chats.startChat({ tree: await treeOf(user.store, { group: 'g-fresh' }), actor: { user: 'u', session: tab } });
    const opened = await open({ group_id: 'g-fresh' }, tab);
    assert.equal(opened.body.group_openings, undefined);
    const { first_message_swipes } = opened.body;
    const listed = first_message_swipes.swipes.map((/** @type {any} */ a) => [a.name, a.original_avatar, a.mes, a.node_id]);
    assert.deepEqual(listed, [['Mo', 'Mo.png', 'Mo here.', null], ['Mo', 'Mo.png', 'Mo again.', null], ['Lu', 'Lu.png', 'Lu here.', null]], 'a member with no greeting offers none');
    assert.equal(first_message_swipes.default_index, 0);
    const { greetings } = await user.store.lib.greetingModel('Mo.png');
    assert.deepEqual(first_message_swipes.swipes.map((/** @type {any} */ a) => a.extra.greeting_id).slice(0, 2), greetings.map(g => g.id));
});

test('stores a group greeting in its member\'s greeting group', async () => {
    await writeCharacter('Ned.png', 'Ned', 'Ned here.', { alternateGreetings: ['Ned again.'] });
    await user.store.lib.writeGroup({ id: 'g-stored', name: 'Stored band', members: ['Ned.png'] });
    const tree = await treeOf(user.store, { group: 'g-stored' });
    const [ned] = await user.store.lib.ids(TYPE.character, ['Ned.png']);
    await user.store.chats.appendMessages({
        tree, treeSpeaker: null, after: null, actor: { user: 'u', session: newSessionKey() },
        contents: [{ name: 'Ned', is_user: false, mes: 'Ned again.', send_date: 1, original_avatar: 'Ned.png', extra: { greeting_id: 1 } }],
    });
    assert.deepEqual((await user.store.chats.store.chatQuery('rootGroups', { tree })).map(g => g.group), [greetingGroup(tree, ned, 1)]);
});

test('picks a group greeting by id and character, never text', async () => {
    const { hashGreetingText } = await import('../greeting-ops.js');
    const { readCardGreetings } = await import('../first-message-state.js');
    await writeCharacter('Pip.png', 'Pip', 'Hi.');
    await writeCharacter('Pop.png', 'Pop', 'Hi.', { alternateGreetings: ['', 'Bye.'] });
    await writeCharacter('Out.png', 'Out', 'Hi.');
    await user.store.lib.writeGroup({ id: 'g-chosen', name: 'Chosen band', members: ['Pip.png', 'Pop.png'] });
    const tab = newSessionKey();
    await user.store.chats.startChat({ tree: await treeOf(user.store, { group: 'g-chosen' }), actor: { user: 'u', session: tab } });
    const choose = async (/** @type {Record<string, unknown>} */ body) => {
        const res = await fetch(`${base}/api/chats/first-message/choose`, { method: 'POST', headers: { 'Content-Type': 'application/json', [SESSION_HEADER]: tab }, body: JSON.stringify({ group_id: 'g-chosen', ...body }) });
        return res.status;
    };
    const rejection = async (/** @type {Record<string, unknown>} */ body) => {
        const res = await fetch(`${base}/api/chats/first-message/choose`, { method: 'POST', headers: { 'Content-Type': 'application/json', [SESSION_HEADER]: tab }, body: JSON.stringify({ group_id: 'g-chosen', ...body }) });
        return [res.status, await res.json()];
    };
    const greetingShown = async () => {
        const { first_message_swipes } = (await open({ group_id: 'g-chosen' }, tab)).body;
        const a = first_message_swipes.swipes[first_message_swipes.default_index - (first_message_swipes.offset ?? 0)];
        return [a.original_avatar, a.mes];
    };
    const pop = /** @type {import('../first-message-state.js').CardGreetingList} */ (await readCardGreetings(user.store, 'Pop.png'));
    assert.deepEqual(pop.texts, ['Hi.', '', 'Bye.']);
    assert.equal(pop.ids.length, pop.texts.length, 'each greeting, an empty one too, has its id');
    const { character } = (await open({ avatar_url: 'Pop.png', with_character: true }, tab)).body;
    const { revision, ...cardGreetings } = character.card_greetings;
    assert.match(revision, /^\d+$/);
    assert.deepEqual(cardGreetings, { ids: pop.ids, texts: pop.texts, default_index: pop.defaultIndex }, 'the character the page gets has its greetings with their ids');
    const [hi, bye] = ['Hi.', 'Bye.'].map(text => pop.ids[pop.texts.indexOf(text)]);

    assert.deepEqual(await greetingShown(), ['Pip.png', 'Hi.']);
    assert.equal(await choose({ greeting_avatar: 'Pop.png', greeting_id: hi, expected_hash: hashGreetingText('Hi.') }), 200);
    assert.deepEqual(await greetingShown(), ['Pop.png', 'Hi.'], 'the second member\'s greeting with the first\'s text');
    assert.equal(await choose({ greeting_avatar: 'Pop.png', greeting_id: bye, expected_hash: hashGreetingText('Bye.') }), 200);
    assert.deepEqual(await greetingShown(), ['Pop.png', 'Bye.'], 'the greeting after an empty one is its own');

    assert.equal(await choose({ greeting_avatar: 'Pop.png', text: 'Hi.' }), 400, 'a text names no greeting');
    assert.deepEqual(await rejection({ greeting_avatar: 'Pop.png', greeting_id: hi, expected_hash: hashGreetingText('Hi!') }), [409, { ok: false, reason: 'the greeting changed' }], 'a greeting whose text changed is refused');
    assert.deepEqual(await rejection({ greeting_avatar: 'Pop.png', greeting_id: 99, expected_hash: hashGreetingText('Hi.') }), [409, { ok: false, reason: 'no such greeting' }], 'a greeting the card doesn\'t have is refused');
    assert.deepEqual(await rejection({ greeting_avatar: 'Out.png', greeting_id: 0, expected_hash: hashGreetingText('Hi.') }), [409, { ok: false, reason: 'not in this chat' }], 'a non-member\'s greeting is none the group offers');
    assert.deepEqual(await rejection({ greeting_avatar: 'Nobody.png', greeting_id: 0, expected_hash: hashGreetingText('Hi.') }), [409, { ok: false, reason: 'not in this chat' }], 'nor is an unknown character\'s');
    assert.deepEqual(await greetingShown(), ['Pop.png', 'Bye.']);

    const use = async (/** @type {string} */ avatar, /** @type {Record<string, unknown>} */ greeting, /** @type {string} */ text) => {
        const res = await fetch(`${base}/api/chats/first-message/use-greeting`, { method: 'POST', headers: { 'Content-Type': 'application/json', [SESSION_HEADER]: tab }, body: JSON.stringify({ avatar_url: avatar, group_id: 'g-chosen', ...greeting, expected_hash: hashGreetingText(text) }) });
        return { status: res.status, body: await res.json().catch(() => null) };
    };
    const used = await use('Pip.png', { greeting_id: 0 }, 'Hi.');
    assert.equal(used.status, 200, 'a member\'s greeting is used in its group\'s chat');
    assert.equal(typeof used.body.opened, 'object');
    assert.deepEqual(await greetingShown(), ['Pip.png', 'Hi.']);
    assert.equal((await use('Pop.png', { greeting_id: bye }, 'Bye.')).status, 200, 'the greeting after an empty one is used by its id');
    assert.deepEqual(await greetingShown(), ['Pop.png', 'Bye.']);
    assert.equal((await use('Pop.png', { greeting_id: bye }, 'Hi.')).status, 409, 'a greeting whose text changed is refused, though another has that text');
    assert.equal((await use('Pop.png', { position: 0 }, 'Hi.')).status, 400, 'a position names no greeting');
    assert.equal((await use('Out.png', { greeting_id: 0 }, 'Hi.')).status, 409, 'a non-member\'s greeting is not the group\'s');
});

test('returns affected greeting groups for stored message edits', async () => {
    const avatar = 'CompactEdit.png';
    await writeCharacter(avatar, 'CompactEdit', 'Hello', { alternateGreetings: ['Other', 'Unrelated greeting'] });
    const tab = await saveWholeChat({ avatar }, 'compact-edit', [
        { chat_metadata: {} }, message('Hello'), { ...message('Reply'), is_user: true },
    ]);
    const opened = await open({ avatar_url: avatar, chat: 'compact-edit' }, tab);
    assert.equal(opened.status, 200);
    const [root, reply] = opened.body.messages;
    const post = async (route, body) => {
        const response = await fetch(`${base}/api/chats/${route}`, { method: 'POST',
            headers: { 'Content-Type': 'application/json', [SESSION_HEADER]: tab },
            body: JSON.stringify({ avatar_url: avatar, ...body }) });
        assert.equal(opened.status, 200);
        return response.json();
    };
    for (const typing of [true, false]) {
        const editReply = await post('message/edit', { node_id: root.node_id, patch: { mes: typing ? 'Typing edit' : 'Finished edit' }, typing });
        assert.equal(editReply.ok, true);
        for (const key of ['first_message_swipes', 'unstored_greetings', 'first_message_layout', 'first_message_macros']) assert.equal(key in editReply, false, key);
        assert.equal(editReply.first_message_edit.moves.length, 1);
        assert.ok(editReply.first_message_edit.groups.length <= 2);
        assert.equal(JSON.stringify(editReply.first_message_edit).includes('Unrelated greeting'), false);
    }
    const editReply = await post('message/edit-batch', { edits: [
        { node_id: root.node_id, patch: { mes: 'Batch edit' }, finished: true },
        { node_id: reply.node_id, patch: { mes: 'Batch reply' }, finished: true },
    ] });
    assert.equal(editReply.first_message_edit.moves.length, 1);
    assert.equal('first_message_layout' in editReply, false);
    assert.equal('first_message_swipes' in editReply, false);
    const nonFirstMessage = await post('message/edit', { node_id: reply.node_id, patch: { mes: 'Only reply' } });
    assert.equal('first_message_edit' in nonFirstMessage, false);
    assert.equal('first_message_swipes' in nonFirstMessage, false);
    const refresh = await post('first-message/state', {});
    assert.ok(Array.isArray(refresh.first_message_layout));
    assert.ok(refresh.first_message_swipes);
});

test('refuses an edit to another swipe\'s text while a reply is pending, and merges it once finished', async () => {
    const avatar = 'PendingMerge.png';
    await writeCharacter(avatar, 'PendingMerge', 'Hello');
    const tab = await saveWholeChat({ avatar }, 'pending-merge', [
        { chat_metadata: {} }, message('Hello'), { ...message('Question'), is_user: true }, message('A'),
    ]);
    const opened = await open({ avatar_url: avatar, chat: 'pending-merge' }, tab);
    assert.equal(opened.status, 200);
    const [, , reply] = opened.body.messages;
    const post = async (/** @type {string} */ route, /** @type {object} */ body) => {
        const response = await fetch(`${base}/api/chats/${route}`, { method: 'POST',
            headers: { 'Content-Type': 'application/json', [SESSION_HEADER]: tab },
            body: JSON.stringify({ avatar_url: avatar, ...body }) });
        return { status: response.status, body: await response.json() };
    };
    const [made] = (await post('message/swipe', { sibling_node_id: reply.node_id, contents: [message('B')] })).body.node_ids;
    const swipes = async () => (await post('swipes', { node_id: reply.node_id })).body.swipes.map((/** @type {any} */ s) => s.mes);
    assert.deepEqual(await swipes(), ['A', 'B']);

    const pending = await post('message/edit', { node_id: made, patch: { mes: 'A' }, reply_pending: true });
    assert.deepEqual([pending.status, pending.body.same], [409, { node_id: reply.node_id }]);
    assert.deepEqual(await swipes(), ['A', 'B']);

    const finished = await post('message/edit', { node_id: made, patch: { mes: 'A' } });
    assert.deepEqual([finished.status, finished.body.sameSwipe.same], [200, { node_id: reply.node_id }]);
    assert.deepEqual(await swipes(), ['A']);
});
