import { afterAll, test } from 'bun:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { USER_DIRECTORY_TEMPLATE } from './constants.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';

const here = path.dirname(fileURLToPath(import.meta.url));

const { setStoreEngine, closeUserStores } = await import('./user-stores.js');
const settingsStore = await import('./settings-store.js');
const { openSettingsDocument } = await import('./settings-document.js');
const { setSettingsDocument } = await import('./settings-documents.js');
const { deleteBundle, listBundles, readBundle, renameBundle, writeBundle } = await import('./bundle-store.js');
const { loadEngine } = await import('../engine/load.js');
const { presetPorts } = await import('./preset-ui-ports.js');
const { singleOf, singles, singlesOf, switchesOf } = await import('./settings-cascade.js');

/**
 * The statement switching a preset on (or off) for every setting.
 * @param {string} key
 * @param {boolean} [value]
 */
const on = (key, value = true) => ({ set: true, aspect: `on:preset:${key}`, value });

const CONTENT = path.join(here, '../default/content');
const SHIPPED = JSON.parse(fs.readFileSync(path.join(CONTENT, 'settings.json'), 'utf8'));
setStoreEngine(() => loadEngine().binding);
const dataRoot = fs.mkdtempSync(path.join(testTmpdir(), 'settings-document-test-'));
afterAll(async () => {
    await closeUserStores();
    fs.rmSync(dataRoot, { recursive: true, force: true });
});

/**
 * @param {string} root
 * @param {string} handle
 * @returns {any}
 */
function directoriesFor(root, handle) {
    return Object.fromEntries(Object.entries(USER_DIRECTORY_TEMPLATE).map(([key, sub]) => [key, path.join(root, handle, sub)]));
}

/**
 * @param {string} handle
 */
function seedUser(handle) {
    const directories = directoriesFor(dataRoot, handle);
    for (const dir of Object.values(directories)) fs.mkdirSync(dir, { recursive: true });
    for (const [key, file] of [['openAI_Settings', 'presets/openai/Default.json'], ['themes', 'themes/Dark Lite.json'], ['instruct', 'presets/instruct/ChatML.json'], ['textGen_Settings', 'presets/textgen/Default.json']]) {
        fs.copyFileSync(path.join(CONTENT, file), path.join(directories[key], path.basename(file)));
    }
    fs.writeFileSync(path.join(directories.root, 'settings.json'), JSON.stringify(SHIPPED));
    return directories;
}

/**
 * @param {{ handle: string, directories: any }} user
 * @param {import('@st/protocol').ChatOwner | null} [owner]
 * @param {'user' | 'group' | 'character'} [to]
 */
const userScope = (user, owner = null, to = 'user') => ({ user, owner, range: { from: 'default', to } });

/**
 * @param {any} directories
 * @param {string} handle
 */
async function reopen(directories, handle) {
    setSettingsDocument(directories, undefined);
    await openSettingsDocument(directories, handle);
}

/**
 * The key of the preset of a section with the name.
 * @param {import('./settings-documents.js').OpenSettingsDocument} document
 * @param {string} section
 * @param {string} name
 */
const presetKey = (document, section, name) => /** @type {string} */ (document.presets().find(p => p.name === name && Object.keys(singlesOf(p)).some(field => field.startsWith(`${section}/`)))?.key);

test('captures canonical values in Solid preset ports', async () => {
    const handle = 'preset-ui';
    const directories = seedUser(handle);
    await openSettingsDocument(directories, handle);
    const user = { handle, directories };
    await settingsStore.writeSettingsKeys(directories, { 'oai_settings.temp_openai': 0.43 });
    const current = await presetPorts.current(userScope(user), 'openai');
    assert.equal(current.temperature, 0.43);
    await presetPorts.save(user, 'openai', { name: 'UI custom', data: { temperature: 0.29, chat_completion_source: 'custom', custom_url: 'http://localhost:1234' } });
    await presetPorts.select(userScope(user), 'openai', 'UI custom');
    let savedSettings = settingsStore.readAllSettings(directories);
    assert.equal(savedSettings.oai_settings.temp_openai, 0.29);
    assert.equal(savedSettings.oai_settings.chat_completion_source, 'custom', 'a preset holding a connection gives it');
    assert.equal(savedSettings.oai_settings.custom_url, 'http://localhost:1234');
    await reopen(directories, handle);
    savedSettings = settingsStore.readAllSettings(directories);
    assert.equal(savedSettings.oai_settings.temp_openai, 0.29);
    assert.equal(savedSettings.oai_settings.preset_settings_openai, 'UI custom');
    assert.equal(await presetPorts.save(user, 'openai', { name: 'UI/custom', data: {} }), null);
});

test('reads imported NovelAI lengths in the right units', async () => {
    const handle = 'preset-ui-novel';
    const directories = seedUser(handle);
    await openSettingsDocument(directories, handle);
    const user = { handle, directories };
    await presetPorts.save(user, 'novel', { name: 'UI novel', data: { temperature: 1.1, max_length: 123, max_context: 8000 } });
    await presetPorts.select(userScope(user), 'novel', 'UI novel');
    const savedSettings = settingsStore.readAllSettings(directories);
    assert.equal(savedSettings.amount_gen, 123);
    assert.equal(savedSettings.max_context, 8000);
    const current = await presetPorts.current(userScope(user), 'novel');
    assert.equal(current.genamt, 123);
    assert.equal(current.max_length, 8000);
});

test('writes only what a selected preset changes', async () => {
    const handle = 'preset-ui-concurrent';
    const directories = seedUser(handle);
    await openSettingsDocument(directories, handle);
    const user = { handle, directories };
    await presetPorts.save(user, 'openai', { name: 'Calm', data: { temperature: 0.21 } });
    await presetPorts.save(user, 'context', { name: 'Calm', data: { story_string: 'Calm story' } });
    const selecting = Promise.all([presetPorts.select(userScope(user), 'openai', 'Calm'), presetPorts.select(userScope(user), 'context', 'Calm')]);
    const writing = settingsStore.writeSettingsKeys(directories, { 'power_user.auto_swipe': true, 'oai_settings.top_p_openai': 0.55 });
    await Promise.all([selecting, writing]);
    for (const savedSettings of [settingsStore.readAllSettings(directories), (await reopen(directories, handle), settingsStore.readAllSettings(directories))]) {
        assert.equal(savedSettings.power_user.auto_swipe, true);
        assert.equal(savedSettings.oai_settings.top_p_openai, 0.55);
        assert.equal(savedSettings.oai_settings.preset_settings_openai, 'Calm');
        assert.equal(savedSettings.oai_settings.temp_openai, 0.21);
        assert.equal(savedSettings.power_user.context.preset, 'Calm');
    }
});

test('picks a connection profile as a section\'s preset is picked: its connection shows, at the user level and at a character', async () => {
    const { userStore } = await import('./user-stores.js');
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const handle = 'profile-picker';
    const directories = seedUser(handle);
    await openSettingsDocument(directories, handle);
    const { lib } = await userStore(directories, handle);
    const card = JSON.stringify({ name: 'Cara', spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Cara', first_mes: 'Hi.', alternate_greetings: [], tags: [], extensions: {} } });
    await lib.writeCard(directories, 'Cara.png', card);
    const user = { handle, directories };
    const document = settingsDocumentOf(directories);
    await document.writePresets({ put: [
        { key: 'profile-local', name: 'Local', statements: singles({ 'connection/api': 'textgenerationwebui', 'connection/text/source': 'koboldcpp', 'connection/text/koboldcpp/url': 'http://kobold' }) },
        { key: 'profile-claude', name: 'Claude', statements: singles({ 'connection/api': 'openai', 'connection/chat/source': 'claude', 'connection/chat/claude/model': 'claude-x' }) },
    ] });
    const listed = await presetPorts.list(userScope(user), 'connection');
    assert.deepEqual([listed.selected, listed.presets.map(p => p.name)], ['', ['Claude', 'Local']], 'a chat completion preset holding a connection is no profile');
    assert.deepEqual(listed.presets[1].data, { api: 'textgenerationwebui', 'text/source': 'koboldcpp', 'text/koboldcpp/url': 'http://kobold' });

    assert.equal(await presetPorts.select(userScope(user), 'connection', 'Local'), null);
    let settings = document.view({}).settings;
    assert.deepEqual([settings.connection_profile, settings.main_api, settings.textgenerationwebui_settings.type, settings.textgenerationwebui_settings.server_urls.koboldcpp], ['Local', 'textgenerationwebui', 'koboldcpp', 'http://kobold']);
    assert.equal(singlesOf(document.model().user)['connection/api'], undefined, 'the profile gives it');

    assert.equal(await presetPorts.select(userScope(user), 'connection', 'Claude'), null);
    settings = document.view({}).settings;
    assert.deepEqual([settings.connection_profile, settings.main_api, settings.oai_settings.chat_completion_source, settings.oai_settings.claude_model], ['Claude', 'openai', 'claude', 'claude-x']);
    const userOn = switchesOf(document.model().user);
    assert.deepEqual([userOn['preset:profile-claude'], userOn['preset:profile-local']], [true, false], 'the profile switched on, the other off');

    const cara = userScope(user, { avatar: 'Cara.png' }, 'character');
    assert.equal(await presetPorts.select(cara, 'connection', 'Local'), null);
    assert.deepEqual(document.model().statements.levels['character:Cara.png'].statements, [on('profile-local'), on('profile-claude', false)]);
    assert.equal(document.view({ avatar: 'Cara.png' }).settings.main_api, 'textgenerationwebui');
    assert.equal(document.view({}).settings.main_api, 'openai');
    const shown = await presetPorts.connection(cara);
    assert.deepEqual([shown.main_api, shown['textgenerationwebui_settings.server_urls.koboldcpp']], ['textgenerationwebui', 'http://kobold'], 'the page is given the connection its range resolves');
    assert.notEqual(shown['oai_settings.claude_model'], 'claude-x', 'the profile the character takes back gives nothing there');
    assert.equal((await presetPorts.connection(userScope(user))).main_api, 'openai');
    assert.equal(typeof (await presetPorts.settingsHashes(cara))['textgenerationwebui_settings.type'], 'number');

    assert.equal(await presetPorts.select(userScope(user), 'connection', ''), null);
    settings = document.view({}).settings;
    assert.equal(settings.connection_profile, undefined);
    assert.equal(settings.main_api, 'openai', 'the user keeps what the profile gave');

    const current = await presetPorts.current(userScope(user), 'connection');
    assert.equal(current.api, 'openai');
    assert.equal(current['chat/claude/model'], 'claude-x');
    assert.ok(!Object.keys(current).some(key => key.startsWith('text/') || key.startsWith('chat/openrouter/')), 'only the API and source in use');
    assert.deepEqual(await presetPorts.save(user, 'connection', { name: 'Mine', data: current }), { name: 'Mine', warnings: [] });
    assert.equal(await presetPorts.rename(user, 'connection', 'Mine', 'Ours'), 'Ours');
    assert.equal(await presetPorts.rename(user, 'connection', 'Ours', 'Default (Chat Completion)'), null, 'no two presets have a name');
    assert.equal(await presetPorts.save(user, 'connection', { name: 'Default (Chat Completion)', data: current }), null, 'a section\'s preset doesn\'t become a profile');
    assert.ok((await presetPorts.list(userScope(user), 'connection')).presets.some(p => p.name === 'Ours'));
    await document.writePresets({ put: [{ key: 'profile-local', name: 'Local', statements: [on('profile-claude'), ...singles({ 'connection/api': 'textgenerationwebui' })] }] });
    assert.equal(await presetPorts.remove(user, 'connection', 'Local'), true);
    assert.equal(document.presets().some(p => p.key === 'profile-local'), false, 'a profile goes whole');
});

test('writes a preset chosen at the character level there, discarding its overrides', async () => {
    const { userStore } = await import('./user-stores.js');
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const handle = 'preset-ui-character';
    const directories = seedUser(handle);
    await openSettingsDocument(directories, handle);
    const { lib } = await userStore(directories, handle);
    const card = JSON.stringify({ name: 'Cara', spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Cara', first_mes: 'Hi.', alternate_greetings: [], tags: [], extensions: {} } });
    await lib.writeCard(directories, 'Cara.png', card);
    const user = { handle, directories };
    const preset = await readBundle(directories, 'preset.openai', 'Default (Chat Completion)');
    await writeBundle(directories, 'preset.openai', 'Hot', { ...preset, temperature: 1.9 });
    await writeBundle(directories, 'preset.openai', 'Cold', { ...preset, temperature: 0.1 });
    const document = settingsDocumentOf(directories);
    const [hot, cold, user0] = ['Hot', 'Cold', 'Default (Chat Completion)'].map(name => presetKey(document, 'preset.openai', name));
    await document.writeLevel('character:Cara.png', { put: [on(hot)], set: { 'preset.openai/temperature': 1.2 } });
    const userBefore = structuredClone(document.view({}).settings.oai_settings);
    const cara = userScope(user, { avatar: 'Cara.png' }, 'character');

    await presetPorts.select(cara, 'openai', 'Cold');
    const savedSettings = document.view({ avatar: 'Cara.png' });
    assert.equal(savedSettings.settings.oai_settings.preset_settings_openai, 'Cold');
    assert.equal(savedSettings.sources['oai_settings.preset_settings_openai'], 'character');
    assert.equal(savedSettings.settings.oai_settings.temp_openai, 0.1);
    const level = document.model().statements.levels['character:Cara.png'];
    assert.deepEqual(level.statements[0], on(cold), 'the preset picked, first');
    assert.deepEqual(switchesOf(level), { [`preset:${cold}`]: true, [`preset:${hot}`]: false, [`preset:${user0}`]: false });
    assert.deepEqual(singlesOf(level), {});
    assert.deepEqual(document.view({}).settings.oai_settings, userBefore);
    assert.equal((await presetPorts.list(cara, 'openai')).selected, 'Cold');
    assert.equal((await presetPorts.list(userScope(user), 'openai')).selected, userBefore.preset_settings_openai);
});

test('states what a template chosen at the character level sets besides its values there, and its order', async () => {
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const handle = 'preset-ui-character-sets';
    const directories = seedUser(handle);
    await openSettingsDocument(directories, handle);
    const user = { handle, directories };
    const document = settingsDocumentOf(directories);
    await settingsStore.writeSettingsKeys(directories, { 'power_user.instruct.enabled': false });
    await presetPorts.save(user, 'instruct', { name: 'Own', data: { input_sequence: 'Own:' } });
    const cara = userScope(user, { avatar: 'Cara.png' }, 'character');

    assert.equal(await presetPorts.select(cara, 'instruct', 'Own'), null);
    const level = document.model().statements.levels['character:Cara.png'];
    assert.equal(switchesOf(level)[`preset:${presetKey(document, 'template.instruct', 'Own')}`], true);
    assert.equal(singlesOf(level)['power_user.instruct.enabled'], true);
    assert.equal(document.settings.power_user.instruct.enabled, false);

    const names = (await presetPorts.list(cara, 'instruct')).presets.map(preset => preset.name).reverse();
    assert.equal(await presetPorts.order(cara, 'instruct', names), null);
    assert.deepEqual(document.view({ avatar: 'Cara.png' }).settings.power_user.preset_order.instruct, names);
    assert.equal(document.settings.power_user.preset_order?.instruct, undefined);
});

test('selects one template, of its kind, and applies it', async () => {
    const handle = 'preset-ui-linked';
    const directories = seedUser(handle);
    await openSettingsDocument(directories, handle);
    const user = { handle, directories };
    await presetPorts.save(user, 'context', { name: 'Paired', data: {
        story_string: 'Paired story', story_string_position: 1, always_force_name2: false, single_line: true,
    } });
    await presetPorts.save(user, 'instruct', { name: 'Paired instruct', data: {
        input_sequence: 'User:', separator_sequence: 'Legacy suffix', names: false, names_force_groups: true,
        enabled: false, bind_to_context: false, system_same_as_user: true,
    } });
    await settingsStore.writeSettingsKeys(directories, { 'power_user.instruct.bind_to_context': true, 'power_user.instruct.enabled': false });
    await presetPorts.select(userScope(user), 'context', 'Paired');
    let savedSettings = settingsStore.readAllSettings(directories);
    assert.equal(savedSettings.power_user.context.preset, 'Paired');
    assert.deepEqual(savedSettings.power_user.context.prompts.map((/** @type {any} */ prompt) => prompt.content), ['Paired story']);
    assert.equal(savedSettings.power_user.context.story_string, undefined);
    assert.notEqual(savedSettings.power_user.instruct.preset, 'Paired instruct');
    assert.equal(savedSettings.power_user.instruct.enabled, false);
    assert.equal(savedSettings.power_user.always_force_name2, false);
    assert.equal(savedSettings.power_user.single_line, true);
    await presetPorts.save(user, 'context', { name: 'Other', data: { story_string: 'Other story', story_string_position: 0 } });
    await presetPorts.save(user, 'instruct', { name: 'Other instruct', data: { input_sequence: 'Other user:' } });
    await presetPorts.select(userScope(user), 'instruct', 'Other instruct');
    savedSettings = settingsStore.readAllSettings(directories);
    assert.equal(savedSettings.power_user.instruct.preset, 'Other instruct');
    assert.equal(savedSettings.power_user.instruct.enabled, true);
    assert.equal(savedSettings.power_user.context.preset, 'Paired');
    await presetPorts.select(userScope(user), 'instruct', 'Paired instruct');
    savedSettings = settingsStore.readAllSettings(directories);
    assert.equal(savedSettings.power_user.instruct.output_suffix, 'Legacy suffix');
    assert.equal(savedSettings.power_user.instruct.names_behavior, 'force');
});

test('saves a template under a preset\'s name into that preset, which then holds both', async () => {
    const handle = 'preset-ui-same-name';
    const directories = seedUser(handle);
    await openSettingsDocument(directories, handle);
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const document = settingsDocumentOf(directories);
    const user = { handle, directories };
    await presetPorts.save(user, 'context', { name: 'Paired', data: { story_string: 'Paired story' } });
    await presetPorts.save(user, 'instruct', { name: 'Paired', data: { input_sequence: 'User:' } });
    const paired = document.presets().filter(p => p.name === 'Paired');
    assert.equal(paired.length, 1);
    assert.equal(singlesOf(paired[0])['template.instruct/input_sequence'], 'User:');
    assert.ok(singlesOf(paired[0])['template.context/prompts']);
    await presetPorts.select(userScope(user), 'context', 'Paired');
    assert.notEqual(settingsStore.readAllSettings(directories).power_user.instruct.input_sequence, 'User:', 'the instruct template chosen is closer');
    await presetPorts.select(userScope(user), 'instruct', 'Paired');
    const settings = settingsStore.readAllSettings(directories);
    assert.equal(settings.power_user.instruct.input_sequence, 'User:');
    assert.equal(settings.power_user.context.preset, 'Paired');
});

test('carries overrides in template views until reload', async () => {
    const handle = 'preset-ui-current';
    const directories = seedUser(handle);
    await openSettingsDocument(directories, handle);
    const user = { handle, directories };
    await presetPorts.save(user, 'context', { name: 'Current', data: {
        story_string: '{{description}}', always_force_name2: false, extensions: { example: { retained: true } }, custom_metadata: 7,
    } });
    await presetPorts.select(userScope(user), 'context', 'Current');
    const original = /** @type {Record<string, any>} */ ((await presetPorts.list(userScope(user), 'context')).current);
    assert.deepEqual(original.prompts.map((/** @type {any} */ prompt) => prompt.identifier), ['anchorBefore', 'charDescription', 'anchorAfter']);
    const edited = [{ identifier: 'storyText1', name: 'Text 1', content: 'Edited story' }];
    await settingsStore.writeSettingsKeys(directories, { 'power_user.context.prompts': edited });
    assert.deepEqual((await presetPorts.list(userScope(user), 'context')).current.prompts, edited);
    const updated = await presetPorts.current(userScope(user), 'context');
    assert.equal(Object.hasOwn(updated, 'custom_metadata'), false, 'a key naming no setting isn\'t kept');
    assert.deepEqual(updated.prompts, edited);
    assert.equal(updated.always_force_name2, false);
    assert.deepEqual(updated.extensions, { example: { retained: true } });
    await presetPorts.select(userScope(user), 'context', 'Current');
    assert.deepEqual((await presetPorts.list(userScope(user), 'context')).current.prompts, original.prompts);
});

test('keeps runtime options when selecting a reasoning template', async () => {
    const handle = 'preset-ui-reasoning';
    const directories = seedUser(handle);
    await openSettingsDocument(directories, handle);
    const user = { handle, directories };
    const before = settingsStore.readAllSettings(directories);
    const defaults = await presetPorts.list(userScope(user), 'reasoning');
    assert.equal(defaults.selected, 'Think XML');
    assert.equal(defaults.current.prefix, '<think>');
    assert.equal(defaults.current.suffix, '</think>');
    assert.equal(defaults.current.separator, '\n');
    assert.deepEqual(settingsStore.readAllSettings(directories), before);
    await settingsStore.writeSettingsKeys(directories, {
        'power_user.reasoning.auto_parse': true, 'power_user.reasoning.auto_expand': true,
        'power_user.reasoning.add_to_prompts': true, 'power_user.reasoning.show_hidden': true,
        'power_user.reasoning.max_additions': 4,
    });
    await presetPorts.save(user, 'reasoning', { name: 'Reasoning', data: {
        name: 'Ignored file name', prefix: '<reason>', suffix: '</reason>', separator: '\n\n',
        auto_parse: false, auto_expand: false, add_to_prompts: false, show_hidden: false, max_additions: 1,
        extensions: { example: true }, custom_metadata: 7,
    } });
    await presetPorts.select(userScope(user), 'reasoning', 'Reasoning');
    const applied = settingsStore.readAllSettings(directories).power_user.reasoning;
    assert.equal(applied.name, 'Reasoning');
    assert.equal(applied.prefix, '<reason>');
    assert.equal(applied.suffix, '</reason>');
    assert.equal(applied.separator, '\n\n');
    for (const key of ['auto_parse', 'auto_expand', 'add_to_prompts', 'show_hidden']) assert.equal(applied[key], true);
    assert.equal(applied.max_additions, 4);
    await settingsStore.writeSettingsKeys(directories, { 'power_user.reasoning.prefix': '<edited>' });
    const current = await presetPorts.current(userScope(user), 'reasoning');
    assert.equal(current.prefix, '<edited>');
    assert.equal(Object.hasOwn(current, 'custom_metadata'), false, 'a key naming no setting isn\'t kept');
    assert.deepEqual(current.extensions, { example: true });
    for (const key of ['auto_parse', 'auto_expand', 'add_to_prompts', 'show_hidden', 'max_additions']) assert.equal(Object.hasOwn(current, key), false);
    await presetPorts.select(userScope(user), 'reasoning', 'Reasoning');
    assert.equal((await presetPorts.list(userScope(user), 'reasoning')).current.prefix, '<reason>');
    await presetPorts.save(user, 'reasoning', { name: 'Minimal', data: { prefix: '<minimal>' } });
    await presetPorts.select(userScope(user), 'reasoning', 'Minimal');
    assert.equal(settingsStore.readAllSettings(directories).power_user.reasoning.suffix, '');
    assert.equal(settingsStore.readAllSettings(directories).power_user.reasoning.separator, '');
});

test('converts, moves aside and reads the files on open', async () => {
    const directories = seedUser('fresh');
    await openSettingsDocument(directories, 'fresh');
    assert.equal(fs.existsSync(path.join(directories.root, 'settings.json')), false);
    assert.ok(fs.existsSync(path.join(directories.root, settingsStore.FILES_ASIDE, 'settings', 'power_user.json')));
    assert.deepEqual(fs.readdirSync(directories.openAI_Settings), []);
    const settings = settingsStore.readAllSettings(directories);
    assert.equal(settings.oai_settings.preset_settings_openai, 'Default (Chat Completion)');
    assert.equal(settings.power_user.theme, SHIPPED.power_user.theme);
    assert.equal(settingsStore.readSettingsAtPaths(directories, ['power_user.theme'])['power_user.theme'], SHIPPED.power_user.theme);
    setSettingsDocument(directories, undefined);
    assert.throws(() => settingsStore.readAllSettings(directories), /settings model/);
    await openSettingsDocument(directories, 'fresh');
});

test('shows a write at once and keeps it after reopen', async () => {
    const directories = seedUser('writes');
    await openSettingsDocument(directories, 'writes');
    const pending = settingsStore.writeSettingsKeys(directories, { 'power_user.auto_swipe': true, 'oai_settings.temp_openai': 0.42, main_api: 'openai' });
    assert.equal(settingsStore.readSettingsAtPaths(directories, ['power_user.auto_swipe'])['power_user.auto_swipe'], true);
    await pending;
    await reopen(directories, 'writes');
    const back = settingsStore.readAllSettings(directories);
    assert.equal(back.power_user.auto_swipe, true);
    assert.equal(back.oai_settings.temp_openai, 0.42);
    assert.equal(back.main_api, 'openai');
    await settingsStore.writeNamedSettings(directories, { ...back, firstRun: false });
    await reopen(directories, 'writes');
    assert.equal(settingsStore.readAllSettings(directories).firstRun, false);
    await settingsStore.deleteAllSettings(directories);
    await reopen(directories, 'writes');
    assert.equal(settingsStore.readAllSettings(directories).firstRun, SHIPPED.firstRun);
});

test('warns once about statements at a missing character', async () => {
    const directories = seedUser('kept');
    const upstream = structuredClone(SHIPPED);
    upstream.power_user.persona_descriptions = { 'me.png': { description: '', position: 0, connections: [{ type: 'character', id: 'Gone.png' }] } };
    fs.writeFileSync(path.join(directories.root, 'settings.json'), JSON.stringify(upstream));
    /** @type {string[]} */
    const warned = [];
    const warn = console.warn;
    console.warn = (/** @type {unknown[]} */ ...args) => { warned.push(args.map(String).join(' ')); };
    try {
        await openSettingsDocument(directories, 'kept');
        assert.equal(warned.filter(w => w.includes('Gone.png')).length, 1);
        await settingsStore.writeSettingsKeys(directories, { 'power_user.auto_swipe': true });
        await settingsStore.writeSettingsKeys(directories, { 'power_user.auto_swipe': false });
        await settingsStore.writeNamedSettings(directories, settingsStore.readAllSettings(directories));
        assert.equal(warned.filter(w => w.includes('Gone.png')).length, 1);
    } finally {
        console.warn = warn;
    }
});

test('lists, saves, renames and deletes bundles in the store', async () => {
    const directories = seedUser('bundles');
    await openSettingsDocument(directories, 'bundles');
    assert.deepEqual((await listBundles(directories, 'preset.openai')).map(b => b.name), ['Default (Chat Completion)']);
    const preset = await readBundle(directories, 'preset.openai', 'Default (Chat Completion)');
    assert.ok(preset);
    assert.equal(await writeBundle(directories, 'preset.openai', 'Mine/2', { ...preset, temperature: 0.9 }), 'Mine2');
    assert.equal((await readBundle(directories, 'preset.openai', 'Mine2'))?.temperature, 0.9);
    assert.equal(await renameBundle(directories, 'preset.openai', 'Mine2', 'Default (Text Completion)'), 'taken');
    assert.equal(await renameBundle(directories, 'preset.openai', 'Mine2', 'Ours'), 'renamed');
    assert.equal(await readBundle(directories, 'preset.openai', 'Mine2'), null);
    assert.deepEqual((await readBundle(directories, 'preset.openai', 'Ours'))?.prompts, preset.prompts);
    assert.equal(await deleteBundle(directories, 'preset.openai', 'Ours'), true);
    assert.equal(await deleteBundle(directories, 'preset.openai', 'Ours'), false);
    assert.deepEqual((await listBundles(directories, 'preset.openai')).map(b => b.name), ['Default (Chat Completion)']);
    await writeBundle(directories, 'preset.openai', 'Warm', { ...preset, temperature: 1.7 });
    const settings = settingsStore.readAllSettings(directories);
    await settingsStore.writeNamedSettings(directories, { oai_settings: { ...settings.oai_settings, preset_settings_openai: 'Warm', temp_openai: 1.7 } });
    await reopen(directories, 'bundles');
    const back = settingsStore.readAllSettings(directories);
    assert.equal(back.oai_settings.preset_settings_openai, 'Warm');
    assert.equal(back.oai_settings.temp_openai, 1.7);
});

test('imports a newer bundle file on open', async () => {
    const directories = seedUser('arrivals');
    await openSettingsDocument(directories, 'arrivals');
    await writeBundle(directories, 'theme', 'Dark Lite', { name: 'Dark Lite', main_text_color: 'rgb(1, 2, 3)' });
    fs.copyFileSync(path.join(CONTENT, 'themes/Azure.json'), path.join(directories.themes, 'Azure.json'));
    fs.copyFileSync(path.join(CONTENT, 'themes/Dark Lite.json'), path.join(directories.themes, 'Dark Lite.json'));
    await reopen(directories, 'arrivals');
    assert.ok(await readBundle(directories, 'theme', 'Azure'));
    assert.equal((await readBundle(directories, 'theme', 'Dark Lite'))?.main_text_color, 'rgb(1, 2, 3)');
    assert.deepEqual(fs.readdirSync(directories.themes), []);
});

test('keeps a character preset and override in its own context', async () => {
    const { userStore } = await import('./user-stores.js');
    const { readSettingsFor } = await import('./settings-reads.js');
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const directories = seedUser('levels');
    await openSettingsDocument(directories, 'levels');
    const { lib } = await userStore(directories, 'levels');
    const card = name => JSON.stringify({ name, description: '', personality: '', scenario: '', first_mes: 'Hi.', mes_example: '', spec: 'chara_card_v2', spec_version: '2.0', data: { name, description: '', personality: '', scenario: '', first_mes: 'Hi.', mes_example: '', creator_notes: '', system_prompt: '', post_history_instructions: '', alternate_greetings: [], tags: [], creator: '', character_version: '', extensions: {} } });
    await lib.writeCard({}, 'Cara.png', card('Cara'));
    const preset = await readBundle(directories, 'preset.openai', 'Default (Chat Completion)');
    await writeBundle(directories, 'preset.openai', 'Hot', { ...preset, temperature: 1.9, top_p: 0.3 });
    const document = settingsDocumentOf(directories);
    const hot = presetKey(document, 'preset.openai', 'Hot');
    await document.writeLevel('character:Cara.png', { put: [on(hot)], set: { 'preset.openai/top_p': 0.6 } });

    const read = context => readSettingsFor(directories, context, ['oai_settings.temp_openai', 'oai_settings.top_p_openai', 'oai_settings.preset_settings_openai']);
    assert.deepEqual(Object.values(read({ avatar: 'Cara.png' })), [1.9, 0.6, 'Hot']);
    assert.notEqual(read({ avatar: 'Other.png' })['oai_settings.temp_openai'], 1.9);
    assert.notEqual(readSettingsFor(directories, {}, ['oai_settings.temp_openai'])['oai_settings.temp_openai'], 1.9);

    await settingsStore.writeSettingsKeys(directories, { 'power_user.auto_swipe': true });
    assert.equal(read({ avatar: 'Cara.png' })['oai_settings.temp_openai'], 1.9);
    await reopen(directories, 'levels');
    assert.deepEqual(Object.values(read({ avatar: 'Cara.png' })), [1.9, 0.6, 'Hot']);
    await settingsDocumentOf(directories).writeLevel('character:Cara.png', { delete: ['preset.openai/top_p'], remove: [on(hot)] });
    assert.deepEqual(read({ avatar: 'Cara.png' }), read({}));
});

test('lists a preset no place switches on as a level, which a range ending on it shows and edits', async () => {
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const handle = 'preset-off-level';
    const directories = seedUser(handle);
    await openSettingsDocument(directories, handle);
    const document = settingsDocumentOf(directories);
    await document.writePresets({ put: [{ key: 'off', name: 'Off', statements: singles({ 'preset.openai/temperature': 1.7 }) }] });
    const levels = (await document.levelsOf({})).map(({ level }) => level);
    assert.ok(levels.indexOf('preset:off') > 0 && levels.indexOf('preset:off') < levels.indexOf('user'), 'off, it is listed past the defaults');
    assert.notEqual(document.view({}).settings.oai_settings.temp_openai, 1.7, 'off, it isn\'t read');
    const onIt = { from: 'default', to: 'preset:off' };
    assert.equal(document.view({}, onIt).settings.oai_settings.temp_openai, 1.7, 'the handle on it shows it');
    assert.equal(await document.writeAt({}, onIt, 'oai_settings.temp_openai', 0.9), null);
    assert.equal(singlesOf(document.presets().find(p => p.key === 'off') ?? {})['preset.openai/temperature'], 0.9, 'and edits it');
    await document.writeLevel('character:Cara.png', { put: [on('off')] });
    assert.equal(document.view({ avatar: 'Cara.png' }).settings.oai_settings.temp_openai, 0.9, 'switched on, it is read');
});

test('switches a preset on and off at the range\'s top level, and copies what a level states', async () => {
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const handle = 'preset-switch';
    const directories = seedUser(handle);
    await openSettingsDocument(directories, handle);
    const document = settingsDocumentOf(directories);
    await document.writePresets({ put: [{ key: 'warm', name: 'Warm', statements: singles({ 'preset.openai/temperature': 1.6 }) }] });
    const cara = { avatar: 'Cara.png' };
    await document.writeLevel('character:Cara.png', { set: { 'preset.openai/top_p': 0.3 } });
    assert.equal(await document.switchAt(cara, { from: 'default', to: 'character' }, 'warm', true), null);
    assert.equal(document.view(cara).settings.oai_settings.temp_openai, 1.6);
    assert.notEqual(document.view({}).settings.oai_settings.temp_openai, 1.6, 'at the character only');
    assert.equal((await document.switchedOn(cara))[0], 'warm', 'the closest place\'s first');
    assert.equal(await document.switchAt({}, { from: 'default', to: 'user' }, 'warm', true), null);
    assert.equal(document.view({}).settings.oai_settings.temp_openai, 1.6);
    await document.replace(structuredClone(document.settings));
    assert.equal(document.view({}).settings.oai_settings.temp_openai, 1.6, 'a save from the page keeps the user\'s switches');
    assert.equal(await document.switchAt(cara, { from: 'default', to: 'character' }, 'warm', false), null);
    assert.notEqual(document.view(cara).settings.oai_settings.temp_openai, 1.6, 'the closer switch wins');
    assert.equal(await document.switchAt({}, { from: 'default', to: 'default' }, 'warm', true), 'Defaults can’t be changed.');
    const stated = await document.statementsAt(cara, 'character');
    assert.equal(singlesOf({ statements: stated ?? [] })['preset.openai/top_p'], 0.3);
    assert.deepEqual(singlesOf({ statements: (await document.statementsAt(cara, 'preset:warm')) ?? [] })['preset.openai/temperature'], 1.6);
});

test('a save from the page keeps the user’s other statements where they are; a changed value goes first', async () => {
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const handle = 'save-keeps-statements';
    const directories = seedUser(handle);
    await openSettingsDocument(directories, handle);
    const document = settingsDocumentOf(directories);
    const swipes = { set: { key: 'name', contains: 'swipe' }, aspect: 'value', value: true };
    const order = { set: { key: 'name', equals: 'power_user.auto_swipe' }, aspect: 'order', value: ['user', 'tab'] };
    await document.statePlace({ level: 'user' }, { put: [swipes, order] }, { actor: null });
    const before = document.model().user.statements;
    const next = structuredClone(document.settings);
    next.power_user.collapse_newlines = !next.power_user.collapse_newlines;
    await document.replace(next);
    const after = document.model().user.statements;
    const changedAt = after.findIndex(statement => JSON.stringify(statement) === JSON.stringify(singles({ 'power_user.collapse_newlines': next.power_user.collapse_newlines })[0]));
    assert.ok(changedAt !== -1 && changedAt < after.indexOf(after.find(statement => statement.aspect === 'order')), 'the value changed goes first');
    const others = (/** @type {any[]} */ list) => list.filter(statement => singleOf(statement) === undefined);
    assert.deepEqual(others(after), others(before), 'the statements of several settings and of other aspects, as they were');
    assert.deepEqual(others(after).slice(0, 2), [swipes, order]);
});

test('saves to the top level of the context range', async () => {
    const { userStore } = await import('./user-stores.js');
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const directories = seedUser('ranges');
    await openSettingsDocument(directories, 'ranges');
    const { lib } = await userStore(directories, 'ranges');
    const card = name => JSON.stringify({ name, description: '', personality: '', scenario: '', first_mes: 'Hi.', mes_example: '', spec: 'chara_card_v2', spec_version: '2.0', data: { name, description: '', personality: '', scenario: '', first_mes: 'Hi.', mes_example: '', creator_notes: '', system_prompt: '', post_history_instructions: '', alternate_greetings: [], tags: [], creator: '', character_version: '', extensions: {} } });
    await lib.writeCard({}, 'Cara.png', card('Cara'));
    const document = settingsDocumentOf(directories);
    const cara = { avatar: 'Cara.png' };
    const all = { from: 'default', to: 'character' };
    const edit = (/** @type {any} */ range, /** @type {(s: any) => void} */ change) => {
        const saved = structuredClone(document.view(cara, range).settings);
        change(saved);
        return document.saveIn(cara, range, saved);
    };

    await edit(all, s => {
        s.oai_settings.temp_openai = 1.3;
        s.power_user.auto_swipe = true;
    });
    for (const path of ['oai_settings.temp_openai', 'power_user.auto_swipe']) assert.equal(document.view(cara).sources[path], 'character');
    assert.equal(document.view(cara).settings.oai_settings.temp_openai, 1.3);
    assert.equal(document.view(cara).settings.power_user.auto_swipe, true);
    assert.notEqual(document.settings.oai_settings.temp_openai, 1.3);
    assert.notEqual(document.settings.power_user.auto_swipe, true);
    assert.equal(await document.writeAt(cara, all, 'power_user.auto_swipe', undefined), null);
    assert.notEqual(document.view(cara).settings.power_user.auto_swipe, true);

    await edit({ from: 'default', to: 'user' }, s => { s.oai_settings.temp_openai = 0.4; });
    assert.equal(document.settings.oai_settings.temp_openai, 0.4);
    assert.equal(document.view(cara).settings.oai_settings.temp_openai, 1.3);
    assert.equal(document.view({}).sources['oai_settings.temp_openai'], 'user');

    const caraOnly = document.view(cara, { from: 'character', to: 'character' });
    assert.deepEqual(Object.values(caraOnly.sources), ['character']);

    const selected = document.settings.oai_settings.preset_settings_openai;
    await edit({ from: 'default', to: `preset:${presetKey(document, 'preset.openai', selected)}` }, s => { s.oai_settings.top_p_openai = 0.77; });
    assert.equal((await readBundle(directories, 'preset.openai', selected))?.top_p, 0.77);
});

test('writes nothing where no level of the range holds a setting', async () => {
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const directories = seedUser('no-place');
    await openSettingsDocument(directories, 'no-place');
    const document = settingsDocumentOf(directories);
    const before = structuredClone(document.settings);
    const refusals = [
        [{}, { from: 'default', to: 'default' }, [['oai_settings.temp_openai', 0.2]]],
        [{}, { from: 'character', to: 'tab' }, [['power_user.auto_swipe', true]]],
    ];
    for (const [context, range, entries] of refusals) {
        assert.equal(typeof await document.writeAll(context, range, entries), 'string', `${JSON.stringify(range)}: ${JSON.stringify(entries)}`);
    }
    assert.deepEqual(document.settings, before);
});

test('writes what the top level can\'t hold at the next level down in the range that can', async () => {
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const directories = seedUser('next-down');
    await openSettingsDocument(directories, 'next-down');
    const document = settingsDocumentOf(directories);
    const swipe = document.view({}).settings.power_user.auto_swipe;
    const source = document.settings.oai_settings.chat_completion_source === 'claude' ? 'openai' : 'claude';
    assert.equal(await document.writeAll({ groupId: 'g1' }, { from: 'default', to: 'tab' }, [['power_user.auto_swipe', !swipe], ['oai_settings.chat_completion_source', source]]), null);
    assert.equal(document.view({ groupId: 'g1' }).sources['power_user.auto_swipe'], 'group');
    assert.equal(document.view({ groupId: 'g1' }).sources['oai_settings.chat_completion_source'], 'group', 'a connection is a setting like any other');
    assert.equal(document.view({ groupId: 'g1' }).settings.oai_settings.chat_completion_source, source);
    assert.equal(document.view({}).settings.power_user.auto_swipe, swipe);
    assert.notEqual(document.settings.oai_settings.chat_completion_source, source);
    assert.equal(await document.writeAt({}, { from: 'default', to: 'character' }, 'power_user.auto_swipe', true), null);
    assert.equal(document.view({}).sources['power_user.auto_swipe'], 'user');
});

test('writes a text preset length into the selected preset at the preset level', async () => {
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const directories = seedUser('preset-length');
    await openSettingsDocument(directories, 'preset-length');
    const document = settingsDocumentOf(directories);
    await settingsStore.writeSettingsKeys(directories, { main_api: 'textgenerationwebui', 'textgenerationwebui_settings.type': 'ooba', 'textgenerationwebui_settings.server_urls': { ooba: 'http://127.0.0.1:5000' }, 'textgenerationwebui_settings.preset': 'Default (Text Completion)' });
    assert.equal(await document.writeAt({}, { from: 'default', to: `preset:${presetKey(document, 'preset.textgenerationwebui', 'Default (Text Completion)')}` }, 'amount_gen', 321), null);
    assert.equal((await readBundle(directories, 'preset.textgenerationwebui', 'Default (Text Completion)'))?.genamt, 321);
});

test('clamps a value to the model limit on read', async () => {
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const { readSettingsFor } = await import('./settings-reads.js');
    const { rememberModelList } = await import('./model-lists.js');
    const directories = seedUser('limits');
    await openSettingsDocument(directories, 'limits');
    await settingsStore.writeSettingsKeys(directories, {
        'oai_settings.chat_completion_source': 'mistralai',
        'oai_settings.mistralai_model': 'm',
        'oai_settings.openai_max_context': 30000,
        'oai_settings.temp_openai': 1.8,
    });
    const document = settingsDocumentOf(directories);
    const paths = ['oai_settings.openai_max_context', 'oai_settings.temp_openai'];
    assert.deepEqual(readSettingsFor(directories, {}, paths), { 'oai_settings.openai_max_context': 30000, 'oai_settings.temp_openai': 1.5 });
    assert.equal(document.settings.oai_settings.temp_openai, 1.8);
    assert.equal(await rememberModelList(directories, 'mistralai', [{ id: 'm', max_context_length: 20000, description: 'x' }]), true);
    assert.equal(readSettingsFor(directories, {}, paths)['oai_settings.openai_max_context'], 20000);
    assert.equal(await rememberModelList(directories, 'mistralai', [{ id: 'm', max_context_length: 20000, description: 'y' }]), false);
    assert.equal(document.view({}, { from: 'default', to: 'user' }).settings.oai_settings.openai_max_context, 20000);
    assert.equal(document.settings.oai_settings.openai_max_context, 30000);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directories.root, 'model-lists', 'mistralai.json'), 'utf8')), [{ id: 'm', max_context_length: 20000 }]);
});

test('takes server-owned fields from a newly selected preset', async () => {
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const { pageWrite } = await import('./settings-hash.js');
    const directories = seedUser('selects');
    await openSettingsDocument(directories, 'selects');
    const document = settingsDocumentOf(directories);
    await writeBundle(directories, 'preset.openai', 'Cool', { temperature: 0.4 });
    await document.writeAt({}, { from: 'default', to: 'user' }, 'oai_settings.temp_openai', 0.6);
    assert.equal(document.settings.oai_settings.temp_openai, 0.6);
    const over = settingsStore.readAllSettings(directories);
    const sent = pageWrite('oai_settings', { ...over.oai_settings, preset_settings_openai: 'Cool' }, over);
    await settingsStore.writeSettingsKeys(directories, { oai_settings: sent?.value });
    assert.equal(document.settings.oai_settings.preset_settings_openai, 'Cool');
    assert.equal(document.settings.oai_settings.temp_openai, 0.4);
    await document.writeAt({}, { from: 'default', to: 'user' }, 'oai_settings.temp_openai', 0.7);
    await settingsStore.writeSettingsKeys(directories, { oai_settings: settingsStore.readAllSettings(directories).oai_settings });
    assert.equal(document.settings.oai_settings.temp_openai, 0.7);
});

test('a setting the page states by name is kept when the page saves the object holding it', async () => {
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const { pageWrite } = await import('./settings-hash.js');
    const directories = seedUser('stated-by-name');
    await openSettingsDocument(directories, 'stated-by-name');
    const document = settingsDocumentOf(directories);
    assert.equal(document.resolve([], ['power_user.play_sound_unfocused'])['power_user.play_sound_unfocused'].value, true);
    await document.state([], 'power_user.play_message_sound', true, { actor: null, line: null, session: null, device: null, avatar: null, groupId: null });
    const sent = pageWrite('power_user', { ...settingsStore.readAllSettings(directories).power_user, play_message_sound: false }, document.settings);
    await settingsStore.writeSettingsKeys(directories, { power_user: sent?.value });
    assert.equal(document.resolve([], ['power_user.play_message_sound'])['power_user.play_message_sound'].value, true);
});

test('a statement made in a reading that began before another one keeps both', async () => {
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const { reading } = await import('../engine/reads.js');
    const { userStore } = await import('./user-stores.js');
    const { TYPE } = await import('./library-codes.js');
    const directories = seedUser('stated-in-reading');
    await openSettingsDocument(directories, 'stated-in-reading');
    const document = settingsDocumentOf(directories);
    const where = { actor: null, line: null, session: null, device: null, avatar: null, groupId: null };
    const { lib } = await userStore(directories, 'stated-in-reading');
    /** @type {() => void} */
    let otherStated = () => {};
    const stated = new Promise(resolve => { otherStated = () => resolve(undefined); });
    const opening = reading(async () => {
        await lib.entity(TYPE.user, 'stated-in-reading');
        await stated;
        await document.state([], 'active_character', 'a.png', where);
    });
    await document.state([], 'power_user.play_message_sound', true, where);
    otherStated();
    await opening;
    await reopen(directories, 'stated-in-reading');
    const values = settingsDocumentOf(directories).resolve([], ['power_user.play_message_sound', 'active_character']);
    assert.equal(values['power_user.play_message_sound'].value, true);
    assert.equal(values.active_character.value, 'a.png');
});

test('imports upstream books before converting upstream settings', async () => {
    const { userStore } = await import('./user-stores.js');
    const { UPSTREAM_CHAR_LORE_META, upstreamImportPending } = await import('./upstream-import.js');
    const directories = seedUser('upstream-books');
    const upstream = structuredClone(SHIPPED);
    const charLore = [{ name: 'nia', extraBooks: ['Lore'] }];
    upstream.world_info_settings.world_info = { globalSelect: ['Lore', 'Missing'], charLore };
    upstream.power_user.persona_data = { 'me.png': { name: 'Me', description: '', lorebook: 'Lore', connections: [] }, 'you.png': { name: 'You', description: '', lorebook: 'Missing', connections: [] } };
    fs.writeFileSync(path.join(directories.root, 'settings.json'), JSON.stringify(upstream));
    fs.writeFileSync(path.join(directories.worlds, 'Lore.json'), JSON.stringify({ entries: { 0: { uid: 0, key: ['x'], content: 'x' } } }));
    const { lib } = await userStore(directories, 'upstream-books');
    assert.equal(await upstreamImportPending(lib), true);
    /** @type {string[]} */
    const warned = [];
    const warn = console.warn;
    console.warn = (/** @type {unknown[]} */ ...args) => { warned.push(args.map(String).join(' ')); };
    try {
        await openSettingsDocument(directories, 'upstream-books');
    } finally {
        console.warn = warn;
    }
    const settings = settingsStore.readAllSettings(directories);
    assert.deepEqual(settings.world_info_settings.world_info, { globalSelect: ['Lore'] });
    assert.deepEqual(JSON.parse(/** @type {string} */ ((await lib.store.meta([UPSTREAM_CHAR_LORE_META]))[0])), charLore);
    assert.equal(settings.power_user.persona_data['me.png'].lorebook, 'Lore');
    assert.equal(settings.power_user.persona_data['you.png'].lorebook, '');
    assert.deepEqual(warned.filter(w => w.includes('Missing')), [
        '[settings] upstream-books: world_info_settings.world_info.globalSelect names "Missing", which is no lorebook; left out',
        '[settings] upstream-books: persona "you.png": its lorebook "Missing" is no lorebook; left out',
    ]);
    await reopen(directories, 'upstream-books');
    assert.deepEqual(settingsStore.readAllSettings(directories).world_info_settings.world_info, { globalSelect: ['Lore'] });
});

test('keeps only real books in a book choice', async () => {
    const { userStore } = await import('./user-stores.js');
    const directories = seedUser('chooses');
    await openSettingsDocument(directories, 'chooses');
    const { lib } = await userStore(directories, 'chooses');
    await lib.books.write('Here', { entries: {} });
    const settings = settingsStore.readAllSettings(directories);
    const pending = settingsStore.writeSettingsKeys(directories, { 'world_info_settings.world_info': { globalSelect: ['Nowhere', 'Here'] } });
    assert.deepEqual(settingsStore.readAllSettings(directories).world_info_settings.world_info.globalSelect, ['Nowhere', 'Here']);
    await pending;
    assert.deepEqual(settingsStore.readAllSettings(directories).world_info_settings.world_info, { globalSelect: ['Here'] });
    settings.power_user.persona_data = { 'me.png': { name: 'Me', description: '', lorebook: 'Here', connections: [] } };
    await settingsStore.writeNamedSettings(directories, { power_user: settings.power_user });
    await reopen(directories, 'chooses');
    const back = settingsStore.readAllSettings(directories);
    assert.deepEqual(back.world_info_settings.world_info, { globalSelect: ['Here'] });
    assert.equal(back.power_user.persona_data['me.png'].lorebook, 'Here');
});
