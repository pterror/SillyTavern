import { test } from 'bun:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { DEAD_PATHS, assemble, importUpstream, lostLeaves, modelOf, unitOfPath } from './settings-compat.js';

const CONTENT = path.join(import.meta.dirname, '../../default/content');
const SHIPPED = JSON.parse(fs.readFileSync(path.join(CONTENT, 'settings.json'), 'utf8'));
const FOLDERS = {
    'preset.openai': 'presets/openai', 'preset.textgenerationwebui': 'presets/textgen', 'preset.novel': 'presets/novel', 'preset.kobold': 'presets/kobold',
    'template.instruct': 'presets/instruct', 'template.context': 'presets/context', 'template.sysprompt': 'presets/sysprompt', 'template.reasoning': 'presets/reasoning',
    'theme': 'themes',
};

/** @type {import('./settings-compat.js').BundleFiles} */
function shippedBundles(group, name) {
    const file = path.join(CONTENT, FOLDERS[group], `${name}.json`);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined;
}

function keys() {
    let n = 0;
    return () => `k${++n}`;
}

test('converts unnamed custom reasoning settings to a template', () => {
    const model = importUpstream({ power_user: { reasoning: {
        prefix: '<custom>', suffix: '</custom>', separator: 'custom separator', auto_parse: true,
    } } }, {
        bundles: (group, name) => group === 'template.reasoning' && name === '[Migrated] Custom'
            ? { name, prefix: '<existing>', suffix: '</existing>', separator: '' }
            : shippedBundles(group, name),
        newKey: keys(),
    });
    assert.equal(model.user.bundles['template.reasoning'], 'reasoning:[Migrated] Custom (1)');
    const migrated = model.entities.find(entity => entity.key === 'reasoning:[Migrated] Custom (1)');
    assert.deepEqual(migrated?.values, {
        name: '[Migrated] Custom (1)', prefix: '<custom>', suffix: '</custom>', separator: 'custom separator',
    });
});

test('only upstream settings are converted: the app’s own keep what they state', () => {
    const upstream = { user_avatar: 'a.png', power_user: { reasoning: { prefix: '<custom>', suffix: '</custom>', separator: '' } } };
    const imported = importUpstream(upstream, { bundles: shippedBundles, newKey: keys() });
    assert.equal(imported.user.overrides.persona, 'a.png');
    assert.ok(imported.entities.some(entity => entity.key.startsWith('reasoning:[Migrated]')));
    const own = modelOf({ ...upstream, persona: 'b.png' }, { bundles: shippedBundles, newKey: keys() });
    assert.equal(own.user.overrides.persona, 'b.png');
    assert.equal(own.unknown.user_avatar, 'a.png');
    assert.ok(!own.entities.some(entity => entity.key.startsWith('reasoning:')));
    assert.equal(own.user.bundles['template.reasoning'], undefined);
});

test('selects the shipped template for default reasoning settings', () => {
    const model = importUpstream({ power_user: { reasoning: {
        prefix: '<think>', suffix: '</think>', separator: '\n',
    } } }, { bundles: shippedBundles, newKey: keys() });
    assert.equal(model.user.bundles['template.reasoning'], 'reasoning:Think XML');
    assert.equal(model.entities.some(entity => entity.key.startsWith('reasoning:')), false);
});

/**
 * @param {Record<string, any>} object
 * @param {string | string[]} path
 */
function at(object, path) {
    const keys = Array.isArray(path) ? path : path.split('.');
    return keys.reduce((value, key) => (value && typeof value === 'object' ? value[key] : undefined), object);
}

/**
 * @param {Record<string, any>} settings
 */
function roundTrip(settings) {
    const model = importUpstream(structuredClone(settings), { bundles: shippedBundles, newKey: keys() });
    const { settings: back, warnings } = assemble(JSON.parse(JSON.stringify(model)), { bundles: shippedBundles, extrasApiKey: settings.extension_settings?.apiKey });
    return { model, back, warnings };
}

/**
 * @param {Record<string, any>} settings
 * @param {Record<string, any>} back
 */
function lost(settings, back) {
    return lostLeaves(settings, back).map(l => `${l.path.join('.')}: ${JSON.stringify(l.before)?.slice(0, 80)} → ${JSON.stringify(l.after)?.slice(0, 80)}`);
}

test('round-trips the shipped settings except dead or derived keys', () => {
    const { model, back, warnings } = roundTrip(SHIPPED);
    assert.deepEqual(lost(SHIPPED, back), []);
    assert.deepEqual(warnings, []);
    assert.equal(model.user.bundles['preset.openai'], 'openai:Default');
    assert.equal(model.user.bundles.theme, 'Dark Lite');
    for (const path of DEAD_PATHS) assert.equal(at(back, path), undefined, path);
    assert.equal(back.power_user.default_persona, undefined);
    assert.equal(back.persona, SHIPPED.user_avatar);
});

test('stores live values the preset lacks as overrides', () => {
    const settings = structuredClone(SHIPPED);
    const preset = shippedBundles('preset.textgenerationwebui', settings.textgenerationwebui_settings.preset);
    settings.textgenerationwebui_settings = { ...settings.textgenerationwebui_settings, ...structuredClone(preset), preset: settings.textgenerationwebui_settings.preset };
    delete settings.textgenerationwebui_settings.genamt;
    delete settings.textgenerationwebui_settings.max_length;
    settings.textgenerationwebui_settings.temp = 1.234;
    const { model, back } = roundTrip(settings);
    const textOverrides = Object.keys(model.user.overrides).filter(k => k.startsWith('preset.textgenerationwebui/'));
    assert.deepEqual(textOverrides, ['preset.textgenerationwebui/temp']);
    assert.deepEqual(lost(settings, back), []);
});

test('keeps a missing bundle selection with every value an override', () => {
    const settings = structuredClone(SHIPPED);
    settings.power_user.theme = 'Gone';
    const { model, back } = roundTrip(settings);
    const warnings = model.warnings;
    assert.equal(model.user.bundles.theme, 'Gone');
    assert.ok(warnings.some(w => w.includes('"Gone"')));
    assert.deepEqual(lost(settings, back), []);
});

test('drops dead keys and keeps unknown ones with warnings', () => {
    const settings = structuredClone(SHIPPED);
    settings.selected_button = 'settings';
    settings.power_user.movingUIState = { sheld: { top: 1 } };
    settings.someday_key = { a: 1 };
    const { model, back } = roundTrip(settings);
    assert.equal(back.selected_button, undefined);
    assert.equal(back.power_user.movingUIState, undefined);
    assert.deepEqual(back.someday_key, { a: 1 });
    assert.ok(model.warnings.some(w => w.startsWith('selected_button')));
    assert.ok(model.warnings.some(w => w.startsWith('someday_key')));
});

test('round-trips a settings file using every catalog', () => {
    const settings = structuredClone(SHIPPED);
    Object.assign(settings.power_user, {
        default_persona: 'a.png',
        persona_data: { 'a.png': { name: 'Ann', description: 'd', position: 0, depth: 2, role: 0, lorebook: '', title: '', connections: [{ type: 'character', id: 'Bob.png' }] } },
        servers: [{ label: 'kobold', url: 'http://127.0.0.1:5001', lastConnection: 5 }],
        model_templates_mappings: { 'm.gguf': { instruct: 'ChatML', context: 'ChatML' } },
    });
    settings.power_user.personas = { 'a.png': 'Ann' };
    settings.power_user.persona_descriptions = { 'a.png': { description: 'd', position: 0, depth: 2, role: 0, lorebook: '', title: '', connections: [{ type: 'character', id: 'Bob.png' }] } };
    settings.user_avatar = 'a.png';
    settings.username = 'Ann';
    settings.proxies = [{ name: 'None', url: '', password: '' }, { name: 'P', url: 'http://p', password: 'x' }];
    settings.selected_proxy = { name: 'P', url: 'http://p', password: 'x' };
    settings.oai_settings.chat_completion_source = 'claude';
    settings.oai_settings.claude_model = 'claude-x';
    settings.oai_settings.bias_presets = { 'Default (none)': [], Mine: [{ id: 'b1', text: 'hi', value: 5 }] };
    Object.assign(settings.extension_settings, {
        connectionManager: { profiles: [{ id: 'p1', mode: 'cc', name: 'Claude', api: 'claude', preset: 'Default', exclude: [] }], selectedProfile: 'p1' },
        regex: [{ id: 'r1', scriptName: 'x', findRegex: '/a/', replaceString: 'b', trimStrings: [], placement: [2], disabled: false, markdownOnly: false, promptOnly: false, runOnEdit: true, substituteRegex: 0, minDepth: null, maxDepth: null }],
        regex_presets: [{ id: 'rp', name: 'Mine', isSelected: true, global: [{ id: 'r1' }], scoped: [], preset: [] }],
        attachments: [{ url: '/f.txt', size: 1, name: 'f.txt', created: 1 }],
        character_attachments: { 'Bob.png': [{ url: '/g.txt', size: 2, name: 'g.txt', created: 2 }] },
        disabled_attachments: ['/f.txt'],
    });
    settings.extension_settings.caption = { ...settings.extension_settings.caption, source: 'multimodal', multimodal_api: 'anthropic' };
    settings.extension_settings.tts = { ...settings.extension_settings.tts, currentProvider: 'System' };
    const { model, back, warnings } = roundTrip(settings);
    assert.deepEqual(lost(settings, back), []);
    assert.deepEqual(warnings, []);
    const claude = model.entities.find(e => e.values.type === 'openai:claude');
    assert.equal(model.statements.capabilities.captioning, claude.key);
});

test('maps upstream paths to model units', () => {
    assert.deepEqual(unitOfPath(['oai_settings', 'temp_openai']), { kind: 'field', field: 'preset.openai/temperature', path: 'oai_settings.temp_openai' });
    assert.deepEqual(unitOfPath(['oai_settings', 'claude_model']), { kind: 'connection', path: 'oai_settings.claude_model' });
    assert.deepEqual(unitOfPath(['oai_settings', 'preset_settings_openai']), { kind: 'selection', group: 'preset.openai', path: 'oai_settings.preset_settings_openai' });
    assert.deepEqual(unitOfPath(['textgenerationwebui_settings', 'temp']), { kind: 'field', field: 'preset.textgenerationwebui/temp', path: 'textgenerationwebui_settings.temp' });
    assert.deepEqual(unitOfPath(['textgenerationwebui_settings', 'streaming']), { kind: 'field', field: 'textgenerationwebui_settings.streaming', path: 'textgenerationwebui_settings.streaming' });
    assert.deepEqual(unitOfPath(['power_user', 'instruct', 'input_sequence']), { kind: 'field', field: 'template.instruct/input_sequence', path: 'power_user.instruct.input_sequence' });
    assert.deepEqual(unitOfPath(['power_user', 'instruct', 'enabled']), { kind: 'field', field: 'power_user.instruct.enabled', path: 'power_user.instruct.enabled' });
    assert.deepEqual(unitOfPath(['power_user', 'trim_sentences']), { kind: 'field', field: 'template.context/trim_sentences', path: 'power_user.trim_sentences' });
    assert.deepEqual(unitOfPath(['power_user', 'main_text_color']), { kind: 'field', field: 'theme/main_text_color', path: 'power_user.main_text_color' });
    assert.deepEqual(unitOfPath(['power_user', 'stscript', 'autocomplete', 'state']), { kind: 'ignored', path: 'power_user.stscript' });
    assert.deepEqual(unitOfPath(['extension_settings', 'dice', 'x']), { kind: 'ext', key: 'dice' });
    assert.deepEqual(unitOfPath(['extension_settings', 'regex', '0']), { kind: 'catalog', path: 'extension_settings.regex' });
    assert.deepEqual(unitOfPath(['power_user', 'movingUIState']), { kind: 'ignored', path: 'power_user.movingUIState' });
    assert.deepEqual(unitOfPath(['amount_gen']), { kind: 'field', field: 'amount_gen', path: 'amount_gen' });
    assert.deepEqual(unitOfPath(['someday']), { kind: 'unknown', key: 'someday' });
});

test('keeps the KoboldAI \'gui\' choice without a preset', () => {
    const none = structuredClone(SHIPPED);
    delete none.kai_settings.preset_settings;
    assert.equal(roundTrip(none).back.kai_settings?.preset_settings, undefined);
    const gui = structuredClone(SHIPPED);
    gui.kai_settings.preset_settings = 'gui';
    const { model, back } = roundTrip(gui);
    assert.equal(back.kai_settings.preset_settings, 'gui');
    assert.equal(model.user.bundles['preset.kobold'], undefined);
});

test('keeps the page default for a missing field', () => {
    assert.equal(Object.hasOwn(SHIPPED.power_user, 'reduced_motion'), false);
    assert.equal(shippedBundles('theme', SHIPPED.power_user.theme).reduced_motion, false);
    const { model, back } = roundTrip(SHIPPED);
    assert.equal(Object.hasOwn(back.power_user, 'reduced_motion'), false);
    assert.deepEqual(model.user.overrides['theme/reduced_motion'], { $default: true });
});

test('drops the "Tags as folders" setting', () => {
    const upstream = structuredClone(SHIPPED);
    upstream.power_user.bogus_folders = true;
    /** @type {import('./settings-compat.js').BundleFiles} */
    const bundles = (group, name) => {
        const file = shippedBundles(group, name);
        return group === 'theme' && file ? { ...file, bogus_folders: true } : file;
    };
    const model = importUpstream(upstream, { bundles, newKey: keys() });
    assert.ok(model.warnings.includes('power_user.bogus_folders is no longer read; dropped'));
    assert.equal(Object.keys(model.user.overrides).some(id => id.endsWith('bogus_folders')), false);
    const { settings } = assemble(JSON.parse(JSON.stringify(model)), { bundles });
    assert.equal(Object.hasOwn(settings.power_user, 'bogus_folders'), false);
    assert.deepEqual(unitOfPath(['power_user', 'bogus_folders']), { kind: 'ignored', path: 'power_user.bogus_folders' });
});

test('drops the global variables', () => {
    const upstream = structuredClone(SHIPPED);
    upstream.extension_settings.variables = { global: { score: 3 } };
    const model = importUpstream(upstream, { bundles: shippedBundles, newKey: keys() });
    assert.ok(model.warnings.includes('extension_settings.variables is no longer read; dropped'));
    const { settings } = assemble(JSON.parse(JSON.stringify(model)), { bundles: shippedBundles });
    assert.equal(Object.hasOwn(settings.extension_settings, 'variables'), false);
});

test('reads every setting at the closer places before the user’s', () => {
    const model = JSON.parse(JSON.stringify(importUpstream(structuredClone(SHIPPED), { bundles: shippedBundles, newKey: keys() })));
    const userTemp = assemble(model, { bundles: shippedBundles }).settings.oai_settings.temp_openai;
    const character = { level: 'character', bundles: { theme: 'Azure' }, overrides: { 'preset.openai/temperature': 1.25 } };
    const group = { level: 'character', bundles: { 'preset.openai': 'openai:Default' }, overrides: { 'preset.openai/temperature': 0.1, 'preset.openai/top_p': 0.5 } };
    const { settings, sources } = assemble(model, { bundles: shippedBundles, places: [character, group] });
    assert.equal(settings.oai_settings.temp_openai, 1.25);
    assert.equal(settings.oai_settings.top_p_openai, 0.5);
    assert.equal(settings.oai_settings.preset_settings_openai, 'Default');
    assert.equal(settings.power_user.theme, 'Azure');
    assert.equal(sources['power_user.theme'], 'character');
    assert.notEqual(userTemp, 1.25);
    const shown = assemble(model, { bundles: shippedBundles, places: [{ level: 'device', overrides: { 'power_user.chat_display': 1 } }] });
    assert.equal(shown.settings.power_user.chat_display, 1);
    assert.equal(shown.sources['power_user.chat_display'], 'device');
});

test('imports a story string as the context template\'s list, against a template file that still has one', () => {
    const settings = structuredClone(SHIPPED);
    settings.power_user.context = { preset: 'Old', story_string: '{{#if scenario}}{{scenario}}\n{{/if}}{{#unless x}}y{{/unless}}', story_string_position: 0 };
    const old = { name: 'Old', story_string: '{{#if scenario}}{{scenario}}\n{{/if}}', story_string_position: 0 };
    const bundles = (/** @type {string} */ group, /** @type {string} */ name) => (group === 'template.context' && name === 'Old' ? old : shippedBundles(group, name));
    const model = importUpstream(settings, { bundles, newKey: keys() });
    assert.deepEqual(Object.keys(model.user.overrides).filter(key => /^template\.context\/(prompts|prompt_order|story_string)$/.test(key)), [], 'the list is the template\'s own');
    assert.deepEqual(model.warnings.filter(warning => warning.startsWith('power_user.context')), ['power_user.context: the story string\'s {{#unless x}}y{{/unless}} couldn\'t be converted into the prompt list; left out']);
});
