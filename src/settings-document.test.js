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
const { openSettingsDocument, upstreamModel } = await import('./settings-document.js');
const { setSettingsDocument } = await import('./settings-documents.js');
const { deleteBundle, listBundles, readBundle, writeBundle } = await import('./bundle-store.js');
const { loadEngine } = await import('../engine/load.js');
const { presetPorts } = await import('./preset-ui-ports.js');
const { resolveField, singleOf, singles, singlesOf, switchesOf } = await import('./settings-cascade.js');
const { holdsSection, presetDraft, presetOf, presetsIn } = await import('./settings-model/presets.js');
const { catalogOf } = await import('./settings-model/settings-compat.js');
const { TYPE } = await import('./library-codes.js');

/**
 * Switches preset `key` for all settings.
 * @param {string} key
 * @param {boolean} [value]
 */
const on = (key, value = true) => ({ set: true, aspect: `on:preset:${key}`, value });

const CONTENT = path.join(here, '../default/content');
const SHIPPED_FILE = JSON.parse(fs.readFileSync(path.join(CONTENT, 'settings.json'), 'utf8'));
/** An upstream user's settings: the shipped ones plus the presets, templates and theme upstream shipped selected. */
const SHIPPED = (() => {
    const settings = structuredClone(SHIPPED_FILE);
    const selections = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../tests/fixtures/upstream-selections.json'), 'utf8'));
    for (const [key, value] of Object.entries(selections)) settings[key] = typeof value === 'object' ? { ...settings[key], ...value } : value;
    return settings;
})();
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
 * Upstream data: changed copies of four bundled files (an `extensions` key, which the importer drops silently), and
 * an unchanged copy of a bundled NovelAI preset, which isn't imported.
 * @param {string} handle
 * @param {Record<string, any>} [settings] settings.json
 */
function seedUser(handle, settings = SHIPPED) {
    const directories = directoriesFor(dataRoot, handle);
    for (const dir of Object.values(directories)) fs.mkdirSync(dir, { recursive: true });
    for (const [key, file] of [['openAI_Settings', 'presets/openai/Default.json'], ['themes', 'themes/Dark Lite.json'], ['instruct', 'presets/instruct/ChatML.json'], ['textGen_Settings', 'presets/textgen/Default.json']]) {
        const changed = { ...JSON.parse(fs.readFileSync(path.join(CONTENT, file), 'utf8')), extensions: { changed: true } };
        fs.writeFileSync(path.join(directories[key], path.basename(file)), JSON.stringify(changed));
    }
    fs.copyFileSync(path.join(CONTENT, 'presets/novel/Talker-Chat-Clio.json'), path.join(directories.novelAI_Settings, 'Talker-Chat-Clio.json'));
    fs.writeFileSync(path.join(directories.root, 'settings.json'), JSON.stringify(settings));
    return directories;
}

/**
 * Tab scope as the presets feature passes it to its ports.
 * @param {{ handle: string, directories: any }} user
 * @param {import('@st/protocol').ChatOwner | null} [owner]
 * @param {'user' | 'group' | 'character'} [to]
 * @returns {any}
 */
const tabScope = (user, owner = null, to = 'user') => ({ user, session: 's', actsFor: 's', device: null, chat: null, owner, range: { from: 'default', to } });

/**
 * @param {any} directories
 * @param {string} handle
 */
async function reopen(directories, handle) {
    setSettingsDocument(directories, undefined);
    await openSettingsDocument(directories, handle);
}

/**
 * @param {import('./settings-documents.js').OpenSettingsDocument} document
 * @param {string} section
 * @param {string} name
 */
const presetKey = (document, section, name) => /** @type {string} */ (document.presets().find(p => p.name === name && holdsSection(section, singlesOf(p)))?.key);

test('applyPreset: switches on at the top level; show=true drops the level\'s statements of preset settings', async () => {
    const { userStore } = await import('./user-stores.js');
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const handle = 'preset-apply';
    const directories = seedUser(handle);
    await openSettingsDocument(directories, handle);
    const { lib } = await userStore(directories, handle);
    const card = JSON.stringify({ name: 'Cara', spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Cara', first_mes: 'Hi.', alternate_greetings: [], tags: [], extensions: {} } });
    await lib.writeCard(directories, 'Cara.png', card);
    const user = { handle, directories };
    const document = settingsDocumentOf(directories);
    await document.writePresets({ put: [
        { key: 'cold', name: 'Cold', statements: singles({ 'chat/temperature': 0.1 }) },
        { key: 'hot', name: 'Hot', statements: singles({ 'chat/temperature': 1.9 }) },
    ] });
    await document.writeLevel('character:Cara.png', { put: [on('hot')], set: { 'chat/temperature': 1.2, 'chat/top_p': 0.3 } });
    const userBefore = structuredClone(document.view({}).settings.oai_settings);
    const cara = tabScope(user, { avatar: 'Cara.png' }, 'character');

    assert.equal(await presetPorts.applyPreset(cara, 'Cold', true), null);
    const level = document.model().statements.levels['character:Cara.png'];
    assert.deepEqual(level.statements[0], on('cold'), 'switch statement first');
    assert.deepEqual(switchesOf(level), { 'preset:cold': true, 'preset:hot': true });
    assert.deepEqual(singlesOf(level), { 'chat/top_p': 0.3 }, 'preset settings removed from the level; others kept');
    assert.equal(document.view({ avatar: 'Cara.png' }).settings.oai_settings.temp_openai, 0.1);
    assert.deepEqual(document.view({}).settings.oai_settings, userBefore, 'user level unchanged');
    assert.equal(await presetPorts.applyPreset(cara, 'Gone', true), 'The preset no longer exists.');

    await document.writeLevel('character:Cara.png', { set: { 'chat/temperature': 1.2 } });
    assert.equal(await presetPorts.applyPreset(cara, 'Hot', false), null);
    assert.deepEqual(document.model().statements.levels['character:Cara.png'].statements[0], on('hot'), 'show=false: switch only');
    assert.equal(document.view({ avatar: 'Cara.png' }).settings.oai_settings.temp_openai, 1.2, 'level value still wins');
});

test('importUpstream: imports into the named preset, warns about dropped keys', async () => {
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const handle = 'preset-upstream-import';
    const directories = seedUser(handle);
    await openSettingsDocument(directories, handle);
    const user = { handle, directories };
    const document = settingsDocumentOf(directories);
    const imported = await presetPorts.importUpstream(user, 'context', 'Story', {
        name: 'a file name doesn\'t name the preset', story_string: 'Story{{#unless scenario}} No scenario.{{/unless}}', chat_start: 'Start', custom_metadata: 7,
    });
    assert.ok('warnings' in imported);
    assert.ok(imported.warnings.some(warning => warning.includes('{{#unless scenario}}')), 'warns about unconvertible story string');
    assert.ok(imported.warnings.some(warning => warning.includes('custom_metadata')), 'warns about unknown key');
    assert.deepEqual(await presetPorts.importUpstream(user, 'instruct', 'Story', { input_sequence: 'U:' }), { warnings: [] });
    const story = document.presets().filter(p => p.name === 'Story');
    assert.equal(story.length, 1, 'instruct and context share one preset');
    assert.equal(singlesOf(story[0])['instruct/input_sequence'], 'U:');
    assert.equal(singlesOf(story[0])['context/chat_start'], 'Start');
    assert.deepEqual(await presetPorts.importUpstream(user, 'context', 'a/b', { story_string: '' }), { refused: 'The name has characters that aren’t allowed in file names.' });
});

test('export: resolved values per kind, upstream keys, named by supplying preset', async () => {
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const handle = 'preset-upstream-export';
    const directories = seedUser(handle);
    await openSettingsDocument(directories, handle);
    const user = { handle, directories };
    const document = settingsDocumentOf(directories);
    await settingsStore.writeSettingsKeys(directories, { 'power_user.context.chat_start': '<chat>', amount_gen: 222, max_context: 4444 });
    await presetPorts.importUpstream(user, 'reasoning', 'Reasons', { prefix: '<r>', suffix: '</r>', separator: '\n' });
    assert.equal(await presetPorts.applyPreset(tabScope(user), 'Reasons', true), null);
    const exported = await presetPorts.exportUpstream(tabScope(user), ['context', 'preset', 'reasoning']);
    assert.deepEqual([exported.reasoning?.name, exported.reasoning?.prefix], ['Reasons', '<r>']);
    assert.equal(exported.context?.chat_start, '<chat>', 'context export has resolved values');
    assert.ok(typeof exported.context?.name === 'string');
    const preset = /** @type {Record<string, unknown>} */ (exported.preset);
    assert.ok(preset.temp !== undefined);
    assert.deepEqual([preset.genamt, preset.max_length], [222, 4444], 'text completion export has genamt and max_length');
    for (const key of ['server_urls', 'type', 'streaming', 'llamacpp_model', 'preset']) assert.equal(Object.hasOwn(preset, key), false, key);
    assert.deepEqual(document.presetsGiving({}, { from: 'default', to: 'user' }, ['power_user.reasoning']), ['Reasons']);

    assert.deepEqual(await presetPorts.importUpstream(user, 'theme', 'Mine', { name: 'Mine', main_text_color: 'rgb(1, 2, 3)' }), { warnings: [] });
    assert.equal(await presetPorts.applyPreset(tabScope(user), 'Mine', true), null);
    const { theme } = await presetPorts.exportUpstream(tabScope(user), ['theme']);
    assert.deepEqual([theme?.name, theme?.main_text_color], ['Mine', 'rgb(1, 2, 3)'], 'theme export');
});

test('heldOf: returns preset-changed values outside the panel fields', async () => {
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const { heldOf } = await import('./settings-held.js');
    const handle = 'held';
    const directories = seedUser(handle);
    await openSettingsDocument(directories, handle);
    const document = settingsDocumentOf(directories);
    await document.writePresets({ put: [{ key: 'look', name: 'Look', statements: singles({ 'theme/main_text_color': 'rgb(4, 5, 6)' }) }] });
    assert.equal(await document.switchAt({}, { from: 'default', to: 'user' }, 'look', true), null);
    const held = heldOf(document.view({}).settings);
    assert.equal(held.theme.main_text_color, 'rgb(4, 5, 6)');
    assert.ok(Array.isArray(held.completions.oai_settings.prompts), 'oai_settings.prompts included');
    assert.equal(Object.hasOwn(held.completions.oai_settings, 'chat_completion_source'), false, 'connection excluded');
    assert.equal(Object.hasOwn(held.completions.textgenerationwebui_settings, 'server_urls'), false);
    assert.equal(typeof held.hashes['power_user.main_text_color'], 'number');
    const { pageSettings } = await import('./settings-hash.js');
    const { getStringHash } = await import('../public/scripts/hash-utils.js');
    const page = pageSettings(document.view({}).settings);
    assert.equal(Object.hasOwn(held.apis.kai_settings, 'streaming_kobold'), true);
    assert.equal(held.hashes.kai_settings, getStringHash(JSON.stringify(page.kai_settings, null, 4)), 'hashes match pageWrite check');
    for (const object of ['oai_settings', 'textgenerationwebui_settings']) {
        assert.equal(held.hashes[object], getStringHash(JSON.stringify(page[object], null, 4)), `${object}: a whole-object save is checked against it`);
    }
    assert.equal(Object.hasOwn(held.hashes, 'power_user'), false, 'held settings hold only parts of power_user');
});

test('converts, moves aside and reads the files on open', async () => {
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const directories = seedUser('fresh');
    await openSettingsDocument(directories, 'fresh');
    const document = settingsDocumentOf(directories);
    assert.equal(fs.existsSync(path.join(directories.root, 'settings.json')), false);
    assert.ok(fs.existsSync(path.join(directories.root, settingsStore.FILES_ASIDE, 'settings', 'power_user.json')));
    assert.deepEqual(fs.readdirSync(directories.openAI_Settings), []);
    assert.deepEqual(document.presets().filter(p => p.name.startsWith('Talker-Chat-Clio')).map(p => p.name), ['Talker-Chat-Clio'], 'unchanged bundled copy not imported');
    assert.deepEqual(fs.readdirSync(directories.novelAI_Settings), [], 'unchanged bundled copy moved aside');
    assert.equal(switchesOf(document.model().user)[`preset:${presetKey(document, 'preset.novel', 'Talker-Chat-Clio')}`], true, 'selected bundled preset made from the bundle and on');
    const plain = document.presets().find(p => p.name === 'Plain');
    assert.equal(singlesOf(/** @type {any} */ (plain))['instruct/first_input_sequence'], '', 'a preset made from the bundle states every setting of its kind');
    const settings = settingsStore.readAllSettings(directories);
    assert.equal(switchesOf(document.model().user)[`preset:${presetKey(document, 'preset.openai', 'Default (Chat Completion)')}`], true, 'upstream chosen preset on at user level');
    assert.equal(switchesOf(document.model().user)[`preset:${presetKey(document, 'theme', SHIPPED.power_user.theme)}`], true, 'upstream chosen theme on at user level');
    assert.equal(settings.power_user.theme, undefined);
    setSettingsDocument(directories, undefined);
    assert.throws(() => settingsStore.readAllSettings(directories), /converted to the model/);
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

test('page save keeps unconverted logit bias lists and bias_preset_selected', async () => {
    const { userStore } = await import('./user-stores.js');
    const { readUserModel, writeUserModel } = await import('./settings-model/user-store.js');
    const { biasListFromUpstream } = await import('./settings-model/sampler-presets.js');
    const { changed } = await import('./settings-cascade.js');
    const handle = 'unconverted-bias';
    const directories = seedUser(handle);
    await openSettingsDocument(directories, handle);
    const { lib } = await userStore(directories, handle);
    const previous = /** @type {any} */ (await readUserModel(lib, handle));
    const { list } = biasListFromUpstream('Old', [{ id: 'b1', text: 'hi', value: 5 }]);
    await writeUserModel(lib, handle, {
        ...previous,
        entities: [...previous.entities, list],
        user: { ...previous.user, statements: changed(previous.user.statements, { set: { 'chat/bias_preset_selected': 'Old' } }) },
    }, { previous });
    await reopen(directories, handle);
    await settingsStore.writeSettingsKeys(directories, { 'power_user.auto_swipe': true });
    await reopen(directories, handle);
    const after = /** @type {any} */ (await readUserModel(lib, handle));
    const kept = after.entities.find((/** @type {any} */ e) => e.key === 'Old' && e.type === list.type);
    assert.ok(kept, 'logit bias list kept');
    assert.deepEqual(kept.lists?.[0]?.map((/** @type {any} */ part) => part.values.text), ['hi'], 'logit bias entries kept');
    assert.equal(singlesOf(after.user)['chat/bias_preset_selected'], 'Old');
    assert.equal(singlesOf(after.user).auto_swipe, true, 'saved value written');
});

test('serverConnected records history; page save keeps it', async () => {
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const { sentToPage } = await import('./settings-hash.js');
    const handle = 'server-history';
    const directories = seedUser(handle);
    await openSettingsDocument(directories, handle);
    const document = /** @type {any} */ (settingsDocumentOf(directories));
    await document.serverConnected('ooba', 'http://127.0.0.1:5000');
    await document.serverConnected('kobold', 'http://127.0.0.1:5001');
    const first = document.servers()[0].lastConnection;
    await document.serverConnected('ooba', 'http://127.0.0.1:5000');
    const servers = document.servers();
    assert.deepEqual(servers.map((/** @type {any} */ s) => [s.label, s.url]), [['ooba', 'http://127.0.0.1:5000'], ['kobold', 'http://127.0.0.1:5001']], 'one entry per server, first-connected order');
    assert.ok(servers[0].lastConnection >= first);
    assert.equal(Object.hasOwn(sentToPage(settingsStore.readAllSettings(directories)).power_user, 'servers'), false, 'servers not sent to the page');
    await settingsStore.writeSettingsKeys(directories, { 'power_user.auto_swipe': true });
    await reopen(directories, handle);
    assert.deepEqual(/** @type {any} */ (settingsDocumentOf(directories)).servers(), servers);
});

test('lists, saves and deletes bundles in the store', async () => {
    const directories = seedUser('bundles');
    await openSettingsDocument(directories, 'bundles');
    assert.deepEqual((await listBundles(directories, 'preset.openai')).map(b => b.name), ['Default (Chat Completion)']);
    const preset = await readBundle(directories, 'preset.openai', 'Default (Chat Completion)');
    assert.ok(preset);
    assert.equal(await writeBundle(directories, 'preset.openai', 'Mine/2', { ...preset, temperature: 0.9 }), 'Mine2');
    assert.equal((await readBundle(directories, 'preset.openai', 'Mine2'))?.temperature, 0.9);
    assert.deepEqual((await readBundle(directories, 'preset.openai', 'Mine2'))?.prompts, preset.prompts);
    // A chat completion file's logit bias choice becomes a preset switch, exported back as `bias_preset_selected`.
    assert.equal(preset.bias_preset_selected, 'Default (none)');
    assert.equal(await writeBundle(directories, 'preset.openai', 'Mine2', { ...preset, bias_preset_selected: 'Anti-bond' }), 'Mine2');
    assert.equal((await readBundle(directories, 'preset.openai', 'Mine2'))?.bias_preset_selected, 'Anti-bond');
    const unchosen = { ...preset };
    delete unchosen.bias_preset_selected;
    await writeBundle(directories, 'preset.openai', 'Mine2', unchosen);
    assert.equal((await readBundle(directories, 'preset.openai', 'Mine2'))?.bias_preset_selected, 'Anti-bond', 'file without bias choice keeps bias_preset_selected');
    assert.equal(await deleteBundle(directories, 'preset.openai', 'Mine2'), true);
    assert.equal(await deleteBundle(directories, 'preset.openai', 'Mine2'), false);
    assert.deepEqual((await listBundles(directories, 'preset.openai')).map(b => b.name), ['Default (Chat Completion)']);
});

test('imports a newer bundle file on open, unless it is an unchanged bundled copy', async () => {
    const directories = seedUser('arrivals');
    await openSettingsDocument(directories, 'arrivals');
    await writeBundle(directories, 'theme', 'Dark Lite', { name: 'Dark Lite', main_text_color: 'rgb(1, 2, 3)' });
    const azure = JSON.parse(fs.readFileSync(path.join(CONTENT, 'themes/Azure.json'), 'utf8'));
    fs.writeFileSync(path.join(directories.themes, 'Azure.json'), JSON.stringify({ ...azure, main_text_color: 'rgb(7, 8, 9)' }));
    fs.copyFileSync(path.join(CONTENT, 'themes/Cappuccino.json'), path.join(directories.themes, 'Cappuccino.json'));
    fs.copyFileSync(path.join(CONTENT, 'themes/Dark Lite.json'), path.join(directories.themes, 'Dark Lite.json'));
    await reopen(directories, 'arrivals');
    assert.equal((await readBundle(directories, 'theme', 'Azure'))?.main_text_color, 'rgb(7, 8, 9)');
    assert.equal(await readBundle(directories, 'theme', 'Cappuccino'), null);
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
    await document.writeLevel('character:Cara.png', { put: [on(hot)], set: { 'chat/top_p': 0.6 } });

    const read = context => readSettingsFor(directories, context, ['oai_settings.temp_openai', 'oai_settings.top_p_openai']);
    assert.deepEqual(Object.values(read({ avatar: 'Cara.png' })), [1.9, 0.6]);
    assert.notEqual(read({ avatar: 'Other.png' })['oai_settings.temp_openai'], 1.9);
    assert.notEqual(readSettingsFor(directories, {}, ['oai_settings.temp_openai'])['oai_settings.temp_openai'], 1.9);

    await settingsStore.writeSettingsKeys(directories, { 'power_user.auto_swipe': true });
    assert.equal(read({ avatar: 'Cara.png' })['oai_settings.temp_openai'], 1.9);
    await reopen(directories, 'levels');
    assert.deepEqual(Object.values(read({ avatar: 'Cara.png' })), [1.9, 0.6]);
    await settingsDocumentOf(directories).writeLevel('character:Cara.png', { delete: ['chat/top_p'], remove: [on(hot)] });
    assert.deepEqual(read({ avatar: 'Cara.png' }), read({}));
});

test('off preset listed as a level; range ending on it views and edits it', async () => {
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const handle = 'preset-off-level';
    const directories = seedUser(handle);
    await openSettingsDocument(directories, handle);
    const document = settingsDocumentOf(directories);
    await document.writePresets({ put: [{ key: 'off', name: 'Off', statements: singles({ 'chat/temperature': 1.7 }) }] });
    const levels = (await document.levelsOf({})).map(({ level }) => level);
    assert.ok(levels.indexOf('preset:off') > 0 && levels.indexOf('preset:off') < levels.indexOf('user'), 'off preset listed after defaults, before user');
    assert.notEqual(document.view({}).settings.oai_settings.temp_openai, 1.7, 'off preset not read');
    const onIt = { from: 'default', to: 'preset:off' };
    assert.equal(document.view({}, onIt).settings.oai_settings.temp_openai, 1.7, 'range ending on the preset shows its value');
    assert.equal(await document.writeAt({}, onIt, 'oai_settings.temp_openai', 0.9), null);
    assert.equal(singlesOf(document.presets().find(p => p.key === 'off') ?? {})['chat/temperature'], 0.9, 'range ending on the preset edits it');
    await document.writeLevel('character:Cara.png', { put: [on('off')] });
    assert.equal(document.view({ avatar: 'Cara.png' }).settings.oai_settings.temp_openai, 0.9, 'preset read once switched on');
});

test('switchAt toggles a preset at the top level; statementsAt copies a level', async () => {
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const handle = 'preset-switch';
    const directories = seedUser(handle);
    await openSettingsDocument(directories, handle);
    const document = settingsDocumentOf(directories);
    await document.writePresets({ put: [{ key: 'warm', name: 'Warm', statements: singles({ 'chat/temperature': 1.6 }) }] });
    const cara = { avatar: 'Cara.png' };
    await document.writeLevel('character:Cara.png', { set: { 'chat/top_p': 0.3 } });
    assert.equal(await document.switchAt(cara, { from: 'default', to: 'character' }, 'warm', true), null);
    assert.equal(document.view(cara).settings.oai_settings.temp_openai, 1.6);
    assert.notEqual(document.view({}).settings.oai_settings.temp_openai, 1.6, 'user level unchanged');
    assert.equal((await document.levelsOf(cara)).find(({ level }) => level === 'preset:warm')?.on, true, 'levelsOf reports on');
    assert.equal(await document.switchAt({}, { from: 'default', to: 'user' }, 'warm', true), null);
    assert.equal(document.view({}).settings.oai_settings.temp_openai, 1.6);
    await document.replace(structuredClone(document.settings));
    assert.equal(document.view({}).settings.oai_settings.temp_openai, 1.6, 'page save keeps user switches');
    assert.equal(await document.switchAt(cara, { from: 'default', to: 'character' }, 'warm', false), null);
    assert.notEqual(document.view(cara).settings.oai_settings.temp_openai, 1.6, 'closer switch wins');
    assert.equal(await document.switchAt({}, { from: 'default', to: 'default' }, 'warm', true), 'Defaults can’t be changed.');
    const stated = await document.statementsAt(cara, 'character');
    assert.equal(singlesOf({ statements: stated ?? [] })['chat/top_p'], 0.3);
    assert.deepEqual(singlesOf({ statements: (await document.statementsAt(cara, 'preset:warm')) ?? [] })['chat/temperature'], 1.6);
});

test('page save keeps other statements in place; changed value first', async () => {
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const handle = 'save-keeps-statements';
    const directories = seedUser(handle);
    await openSettingsDocument(directories, handle);
    const document = settingsDocumentOf(directories);
    const swipes = { set: { key: 'name', contains: 'swipe' }, aspect: 'value', value: true };
    const order = { set: { key: 'name', equals: 'auto_swipe' }, aspect: 'order', value: ['user', 'tab'] };
    await document.statePlace({ level: 'user' }, { put: [swipes, order] }, { actor: null });
    const before = document.model().user.statements;
    const next = structuredClone(document.settings);
    next.power_user.auto_save_msg_edits = !next.power_user.auto_save_msg_edits;
    await document.replace(next);
    const after = document.model().user.statements;
    const changedAt = after.findIndex(statement => JSON.stringify(statement) === JSON.stringify(singles({ 'auto_save_msg_edits': next.power_user.auto_save_msg_edits })[0]));
    assert.ok(changedAt !== -1 && changedAt < after.indexOf(after.find(statement => statement.aspect === 'order')), 'changed value first');
    const others = (/** @type {any[]} */ list) => list.filter(statement => singleOf(statement) === undefined);
    assert.deepEqual(others(after), others(before), 'multi-setting and non-value statements unchanged');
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

    const selected = 'Default (Chat Completion)';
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

test('writes settings the top level cannot hold to the next level that can', async () => {
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const directories = seedUser('next-down');
    await openSettingsDocument(directories, 'next-down');
    const document = settingsDocumentOf(directories);
    const swipe = document.view({}).settings.power_user.auto_swipe;
    const source = document.settings.oai_settings.chat_completion_source === 'claude' ? 'openai' : 'claude';
    assert.equal(await document.writeAll({ groupId: 'g1' }, { from: 'default', to: 'tab' }, [['power_user.auto_swipe', !swipe], ['main_api', 'openai'], ['oai_settings.chat_completion_source', source]]), null);
    assert.equal(document.view({ groupId: 'g1' }).sources['power_user.auto_swipe'], 'group');
    assert.equal(document.view({ groupId: 'g1' }).sources['oai_settings.chat_completion_source'], 'group', 'connection setting written to group level');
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
    await settingsStore.writeSettingsKeys(directories, { main_api: 'textgenerationwebui', 'textgenerationwebui_settings.type': 'ooba', 'textgenerationwebui_settings.server_urls': { ooba: 'http://127.0.0.1:5000' } });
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
        main_api: 'openai',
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
    assert.equal(document.view({}, { from: 'default', to: 'user' }).values['chat/openai_max_context'], 20000);
    assert.equal(document.settings.oai_settings.openai_max_context, 30000);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directories.root, 'model-lists', 'mistralai.json'), 'utf8')), [{ id: 'm', max_context_length: 20000 }]);
});

test('page save of a parent object keeps a setting stated by name', async () => {
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const { pageWrite } = await import('./settings-hash.js');
    const directories = seedUser('stated-by-name');
    await openSettingsDocument(directories, 'stated-by-name');
    const document = settingsDocumentOf(directories);
    assert.equal(document.resolve([], ['play_sound_unfocused']).play_sound_unfocused.value, true);
    await document.state([], 'play_message_sound', true, { actor: null, line: null, session: null, device: null, avatar: null, groupId: null });
    const sent = pageWrite('power_user', { ...settingsStore.readAllSettings(directories).power_user, play_message_sound: false }, document.settings);
    await settingsStore.writeSettingsKeys(directories, { power_user: sent?.value });
    assert.equal(document.resolve([], ['play_message_sound']).play_message_sound.value, true);
});

test('concurrent readings keep both statements', async () => {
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
    await document.state([], 'play_message_sound', true, where);
    otherStated();
    await opening;
    await reopen(directories, 'stated-in-reading');
    const values = settingsDocumentOf(directories).resolve([], ['play_message_sound', 'active_character']);
    assert.equal(values.play_message_sound.value, true);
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
    const { personaRecordsOf } = await import('./persona-records.js');
    const { sentToPage } = await import('./settings-hash.js');
    assert.deepEqual(Object.fromEntries(Object.entries(personaRecordsOf(directories)).map(([avatar, record]) => [avatar, [record.name, record.lorebook]])), { 'me.png': ['Me', 'Lore'], 'you.png': ['You', ''] }, 'persona records name and lorebook');
    assert.deepEqual(['persona_data', 'personas', 'persona_descriptions'].filter(key => Object.hasOwn(sentToPage(settings).power_user, key)), [], 'persona maps not sent to the page');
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

test('members follow resolved metadata; touching lists places per level', async () => {
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const { PLACES } = await import('../packages/features/settings/settings-index.js');
    const handle = 'interface-places';
    const directories = seedUser(handle);
    await openSettingsDocument(directories, handle);
    const document = settingsDocumentOf(directories);
    await document.writePresets({ put: [{ key: 'warm', name: 'Warm', statements: singles({ 'chat/temperature': 1.6 }) }] });
    let shown = await document.interfaceOf({}, PLACES);
    assert.ok(shown.members.ccUtility.includes('chat/impersonation_prompt'));
    assert.ok(shown.touching['preset:warm'].includes('ccSamplers'), 'off preset still touches its places');
    assert.ok(!shown.touching['preset:warm'].includes('backgrounds'));
    const seed = { set: { key: 'name', equals: 'chat/impersonation_prompt' }, aspect: 'meta:tags', value: ['response', 'sampling'] };
    assert.equal(await document.editAt({}, 'user', { put: [seed] }), null);
    shown = await document.interfaceOf({}, PLACES);
    assert.ok(!shown.members.ccUtility.includes('chat/impersonation_prompt'), 'metadata statement moves chat/impersonation_prompt out of ccUtility');
    assert.ok(shown.members.ccSamplers.includes('chat/impersonation_prompt'), 'and in');
    assert.deepEqual((await document.listAt({}, 'user'))?.[0], seed, 'new statement first');
    assert.match(String(await document.editAt({}, 'user', { list: { remove: { at: 0, saw: { ...seed, value: 'x' } } } })), /changed/);
    assert.equal(await document.editAt({}, 'user', { list: { remove: { at: 0, saw: seed } } }), null);
    assert.ok((await document.interfaceOf({}, PLACES)).members.ccUtility.includes('chat/impersonation_prompt'));
    assert.equal(await document.editAt({}, 'default', { put: [seed] }), 'Defaults can’t be changed.');
});

test('page connection change writes changed connection/* settings', async () => {
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const directories = seedUser('connection-by-name');
    await openSettingsDocument(directories, 'connection-by-name');
    const document = settingsDocumentOf(directories);
    const range = { from: 'default', to: 'user' };
    const stated = () => Object.fromEntries(Object.entries(singlesOf(document.model().user)).filter(([name]) => name.startsWith('connection/')));
    assert.equal(await document.writeAll({}, range, [['main_api', 'openai'], ['oai_settings.chat_completion_source', 'custom'], ['oai_settings.custom_url', 'http://local/v1']]), null);
    assert.equal(stated()['connection/type'], 'openai_compatible');
    assert.equal(stated()['connection/url'], 'http://local/v1');
    assert.equal(document.view({}).settings.oai_settings.chat_completion_source, 'custom');
    assert.equal(await document.writeAll({}, range, [['oai_settings.custom_model', 'qwen']]), null);
    assert.equal(stated()['connection/model'], 'qwen');
    assert.equal(await document.writeAll({}, range, [['main_api', 'textgenerationwebui'], ['textgenerationwebui_settings.type', 'generic']]), null);
    assert.deepEqual([stated()['connection/type'], stated()['connection/mode'], stated()['connection/model'], stated()['connection/url']], ['openai_compatible', 'text', '', ''], 'text completion: model and url empty');
});

test('writes settings by name at a level; the view resolves them by name', async () => {
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const directories = seedUser('write-by-name');
    await openSettingsDocument(directories, 'write-by-name');
    const document = settingsDocumentOf(directories);
    const user = { from: 'default', to: 'user' };
    assert.equal(await document.writeAll({}, user, [['connection/type', 'openai_compatible'], ['connection/mode', 'chat'], ['connection/url', 'http://local/v1'], ['connection/model', 'qwen']]), null);
    const viewed = document.view({});
    assert.deepEqual(['connection/type', 'connection/url', 'connection/model'].map(name => [viewed.values[name], viewed.valueSources[name]]), [['openai_compatible', 'user'], ['http://local/v1', 'user'], ['qwen', 'user']]);
    assert.equal(viewed.settings.oai_settings.custom_url, 'http://local/v1', 'the page format follows');
    assert.equal(viewed.settings.oai_settings.custom_model, 'qwen');

    const group = { groupId: 'g1' };
    assert.equal(await document.writeAll(group, { from: 'default', to: 'group' }, [['chat/temperature', 0.3], ['connection/model', 'gemma']]), null);
    const inGroup = document.view(group);
    assert.deepEqual([inGroup.values['chat/temperature'], inGroup.valueSources['chat/temperature']], [0.3, 'group']);
    assert.deepEqual([inGroup.values['connection/model'], inGroup.valueSources['connection/model']], ['gemma', 'group']);
    assert.equal(document.view({}).values['connection/model'], 'qwen');
    assert.equal(await document.writeAll(group, { from: 'default', to: 'group' }, [['connection/model', undefined]]), null);
    assert.equal(document.view(group).values['connection/model'], 'qwen');
});

test('KoboldAI server shown as KoboldCpp once detected', async () => {
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const { rememberKoboldFlavor } = await import('./backend-status.js');
    const directories = seedUser('kobold-flavor');
    await openSettingsDocument(directories, 'kobold-flavor');
    const document = settingsDocumentOf(directories);
    assert.equal(await document.writeAll({}, { from: 'default', to: 'user' }, [['main_api', 'kobold'], ['kai_settings.api_server', 'http://127.0.0.1:59999/api']]), null);
    assert.equal(singlesOf(document.model().user)['connection/type'], 'kobold');
    assert.equal(singlesOf(document.model().user)['connection/url'], 'http://127.0.0.1:59999');
    assert.equal(document.view({}).settings.main_api, 'kobold', 'main_api as picked until the server responds');
    rememberKoboldFlavor('http://127.0.0.1:59999/api', true);
    const view = document.view({}).settings;
    assert.equal(view.main_api, 'textgenerationwebui');
    assert.equal(view.textgenerationwebui_settings.type, 'koboldcpp');
    assert.equal(view.textgenerationwebui_settings.server_urls.koboldcpp, 'http://127.0.0.1:59999');
});

test('setting at two page paths: written value wins in either mode', async () => {
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const directories = seedUser('two-paths');
    await openSettingsDocument(directories, 'two-paths');
    const document = settingsDocumentOf(directories);
    assert.equal(await document.writeAll({}, { from: 'default', to: 'user' }, [['main_api', 'textgenerationwebui'], ['textgenerationwebui_settings.type', 'llamacpp']]), null);
    const saved = structuredClone(document.view({}).settings);
    saved.oai_settings.secret_id = 'chosen';
    await document.saveIn({}, { from: 'default', to: 'character' }, saved);
    assert.equal(singlesOf(document.model().user)['connection/secret'], 'chosen');
    assert.equal(document.view({}).settings.textgenerationwebui_settings.secret_id, 'chosen');
});

test('model level: a llama.cpp chat template gives its bundled templates, below every stored level', async () => {
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const { clearChatTemplateMemory, rememberChatTemplate } = await import('./model-templates.js');
    const { CONNECTION_TYPE, CONNECTION_URL, INSTRUCT_INPUT_SEQUENCE } = await import('../public/scripts/settings.js');
    const handle = 'model-level';
    const directories = seedUser(handle, SHIPPED_FILE);
    await openSettingsDocument(directories, handle);
    const document = /** @type {import('./settings-documents.js').OpenSettingsDocument} */ (settingsDocumentOf(directories));
    const url = 'http://127.0.0.1:5999';
    const input = INSTRUCT_INPUT_SEQUENCE.name;
    await document.statePlace({ level: 'user' }, { set: { [CONNECTION_TYPE.name]: 'llamacpp', [CONNECTION_URL.name]: url }, delete: [input] }, { actor: null });
    try {
        assert.equal(document.resolve([], [input])[input].level, 'default', 'no chat template known');
        rememberChatTemplate({ type: 'llamacpp', serverUrl: url }, '{% for m in messages %}<|im_start|>{{ m.role }}\n{{ m.content }}<|im_end|>{% endfor %}<|im_start|>user<|im_start|>assistant');
        const given = document.resolve([], [input])[input];
        assert.deepEqual([given.value, given.level, given.place], ['<|im_start|>user', 'model', 'ChatML']);
        assert.equal(document.view({}).sources['power_user.instruct.input_sequence'], 'model');
        assert.deepEqual((await document.levelsOf({})).slice(0, 2), [{ level: 'default', name: null }, { level: 'model', name: 'ChatML' }]);
        assert.equal(await document.editAt({}, 'model', { set: { [input]: 'U: ' } }), 'Values from the model can’t be changed.');
        await document.writeAt({}, { from: 'default', to: 'user' }, 'power_user.instruct.input_sequence', 'U: ');
        const stated = document.resolve([], [input])[input];
        assert.deepEqual([stated.value, stated.level], ['U: ', 'user'], 'a write over a model value goes to the user level');
    } finally {
        clearChatTemplateMemory();
    }
});

test('bundledPresetPorts: lists the bundled catalog and stores a preset only when one is made from it', async () => {
    const { settingsDocumentOf } = await import('./settings-documents.js');
    const { bundledPresetPorts } = await import('./bundled-preset-ports.js');
    const handle = 'start-from';
    const directories = seedUser(handle);
    await openSettingsDocument(directories, handle);
    const document = /** @type {import('./settings-documents.js').OpenSettingsDocument} */ (settingsDocumentOf(directories));
    const user = /** @type {any} */ ({ handle, directories });
    const source = bundledPresetPorts.sources().find(s => s.name === 'Llama 3 Instruct' && s.label === 'Instruct');
    assert.ok(source);
    assert.equal(document.presets().some(p => p.name === 'Llama 3 Instruct'), false, 'not stored before');
    assert.equal(await bundledPresetPorts.createFrom(user, 'My Llama', source.id), null);
    const made = document.presets().find(p => p.name === 'My Llama');
    assert.equal(singlesOf(/** @type {any} */ (made))['instruct/input_sequence'], '<|start_header_id|>user<|end_header_id|>\n\n');
    assert.equal(await bundledPresetPorts.createFrom(user, 'My Llama', source.id), 'A preset with that name already exists.');
    assert.equal(await bundledPresetPorts.createFrom(user, 'Other', 'template.instruct/Missing'), 'That bundled preset doesn’t exist.');
});

/**
 * `upstreamModel` of `settings` with one chat completion file, `profiles` as upstream's connection profiles.
 * @param {Record<string, any>} file
 * @param {{ bind?: boolean, profiles?: Record<string, any>[] }} [options]
 */
function withCcFile(file, { bind, profiles = [] } = {}) {
    const folder = fs.mkdtempSync(path.join(dataRoot, 'cc-files-'));
    fs.writeFileSync(path.join(folder, 'Mine.json'), JSON.stringify(file));
    const settings = { oai_settings: bind === undefined ? {} : { bind_preset_to_connection: bind }, extension_settings: { connectionManager: { profiles } } };
    let n = 0;
    const { made } = upstreamModel(settings, { openAI_Settings: folder }, { newKey: hint => `${hint}#${++n}` });
    const presets = made.entities.filter(e => e.type === TYPE.preset).map(presetOf);
    return { made, presets, mine: /** @type {any} */ (presets.find(p => p.name === 'Mine')) };
}

test('upstreamModel: a chat completion file states its connection unless bind_preset_to_connection was off', () => {
    const file = { chat_completion_source: 'makersuite', google_model: 'gemini-2.5-pro', custom_include_body: 'top_k: 40', temperature: 0.5 };
    for (const bind of [undefined, true]) {
        const stated = singlesOf(withCcFile(file, { bind }).mine);
        assert.equal(stated['connection/type'], 'google_ai_studio');
        assert.equal(stated['connection/model'], 'gemini-2.5-pro');
        assert.equal(stated['connection/openai_compatible/include_body'], 'top_k: 40');
        assert.equal(stated['chat/temperature'], 0.5);
    }
    const unbound = singlesOf(withCcFile(file, { bind: false }).mine);
    assert.deepEqual(Object.keys(unbound).filter(name => name.startsWith('connection/')), []);
    assert.equal(unbound['chat/temperature'], 0.5);
});

test('upstreamModel: a chat completion file gets upstream\'s key migrations', () => {
    const stated = singlesOf(withCcFile({ media_inlining: true, image_inlining: false, claude_use_sysprompt: true }).mine);
    assert.equal(stated['chat/media_inlining'], false);
    assert.equal(stated['chat/use_sysprompt'], true);
});

test('upstreamModel: a connection profile\'s own connection outranks the chat completion preset it switches on', () => {
    const file = { chat_completion_source: 'makersuite', google_model: 'gemini-2.5-pro', openrouter_middleout: 'off' };
    const profile = { id: 'p', name: 'Local', mode: 'cc', api: 'custom', model: 'gemma', 'api-url': 'http://127.0.0.1:8081/v1', preset: 'Mine' };
    const { presets } = withCcFile(file, { profiles: [profile] });
    const local = /** @type {any} */ (presets.find(p => p.name === 'Local'));
    const catalog = catalogOf(presetsIn(presets.map(p => presetDraft(p.key, p.name, p.statements))).statements);
    const at = (/** @type {string} */ name) => resolveField([{ level: 'user', statements: [on(local.key)] }], name, catalog);
    assert.equal(at('connection/type').value, 'openai_compatible');
    assert.equal(at('connection/type').place, local.key);
    assert.equal(at('connection/model').value, 'gemma');
    assert.equal(at('connection/openrouter/middleout').value, 'off');
});
