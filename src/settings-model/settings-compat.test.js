import { test } from 'bun:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { TYPE } from '../library-codes.js';
import { DEAD_PATHS, assemble, catalogOf, foldLayouts, importUpstream, lostLeaves, modelOf, same, unitOfPath, upstreamBiasKeys } from './settings-compat.js';
import { layoutOfContext } from './upstream-layout.js';
import { PROMPT_LAYOUT } from '../../public/scripts/settings.js';
import { holdsSection, presetOf, presetsFromFiles, presetsIn, switchStatement } from './presets.js';
import { nameIs, resolveField, singlesOf, switchesOf } from '../settings-cascade.js';
import { CONVERTED_SETTINGS, valueFromUpstream } from '../../public/scripts/upstream-values.js';
import { pagePathsOf } from '../../public/scripts/setting-schemas.js';

const CONTENT = path.join(import.meta.dirname, '../../default/content');
const SHIPPED_FILE = JSON.parse(fs.readFileSync(path.join(CONTENT, 'settings.json'), 'utf8'));
/** An upstream user's settings: the shipped ones plus the presets, templates and theme upstream shipped selected. */
const SHIPPED = merged(SHIPPED_FILE, JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../../tests/fixtures/upstream-selections.json'), 'utf8')));

/**
 * @param {Record<string, any>} base
 * @param {Record<string, any>} over
 * @returns {Record<string, any>} `base` with `over`'s leaves set, objects merged
 */
function merged(base, over) {
    const out = structuredClone(base);
    for (const [key, value] of Object.entries(over)) {
        out[key] = value && typeof value === 'object' && !Array.isArray(value) && out[key] && typeof out[key] === 'object' && key !== 'instruct' && key !== 'context' ? merged(out[key], value) : structuredClone(value);
    }
    return out;
}
const FOLDERS = {
    'preset.openai': 'presets/openai', 'preset.textgenerationwebui': 'presets/textgen', 'preset.novel': 'presets/novel', 'preset.kobold': 'presets/kobold',
    'template.instruct': 'presets/instruct', 'template.context': 'presets/context', 'template.sysprompt': 'presets/sysprompt', 'template.reasoning': 'presets/reasoning',
    'theme': 'themes',
};

/**
 * @param {string} section
 * @returns {{ name: string, file: Record<string, any> }[]}
 */
function shippedFiles(section) {
    const folder = path.join(CONTENT, FOLDERS[section]);
    if (!fs.existsSync(folder)) return [];
    return fs.readdirSync(folder).filter(f => f.endsWith('.json')).map(f => ({ name: f.slice(0, -'.json'.length), file: JSON.parse(fs.readFileSync(path.join(folder, f), 'utf8')) }));
}

/**
 * @param {string} section
 * @param {string} name
 */
function shippedFile(section, name) {
    return shippedFiles(section).find(f => f.name === name)?.file;
}

/**
 * Shipped files, with `changed` added or replacing same section and name.
 * @param {{ section: string, name: string, file: Record<string, any> }[]} changed
 */
function filesWith(changed) {
    return (/** @type {string} */ section) => [
        ...shippedFiles(section).filter(f => !changed.some(c => c.section === section && c.name === f.name)),
        ...changed.filter(c => c.section === section),
    ];
}

function keys() {
    let n = 0;
    return () => `k${++n}`;
}

/**
 * Imports like settings-document.js: file presets first, then the settings.
 * @param {Record<string, any>} settings
 * @param {(section: string) => { name: string, file: Record<string, any> }[]} [list]
 */
function imported(settings, list = shippedFiles) {
    const newKey = keys();
    const biasKeys = upstreamBiasKeys(settings, newKey);
    const files = presetsFromFiles(list, newKey, undefined, name => biasKeys.get(name));
    const model = importUpstream(settings, { presets: files.presets, newKey, biasKeys });
    return { ...model, entities: [...files.drafts, ...model.entities], warnings: [...files.warnings, ...model.warnings] };
}

/**
 * @param {import('./settings-compat.js').UserModel} model
 * @returns {Record<string, string>} preset name by section, for presets the user switches on
 */
function selected(model) {
    const presets = model.entities.filter(e => e.type === TYPE.preset).map(presetOf);
    /** @type {Record<string, string>} */
    const out = {};
    for (const key of switchedOn(model.user)) {
        const preset = presets.find(p => p.key === key);
        for (const section of Object.keys(FOLDERS)) if (preset && holdsSection(section, singlesOf(preset))) out[section] ??= preset.name;
    }
    return out;
}

/**
 * Keys of presets the place switches on for all settings, in order.
 * @param {{ statements?: import('../settings-cascade.js').Statement[] } | undefined} place
 * @returns {string[]}
 */
function switchedOn(place) {
    return Object.entries(switchesOf(place ?? {})).filter(([id, value]) => value && id.startsWith('preset:')).map(([id]) => id.slice('preset:'.length));
}

const presetNamed = (/** @type {import('./settings-compat.js').UserModel} */ model, /** @type {string} */ name) =>
    model.entities.filter(e => e.type === TYPE.preset).map(presetOf).find(p => p.name === name);

test('converts unnamed custom reasoning settings to a template', () => {
    const model = imported({ power_user: { reasoning: {
        prefix: '<custom>', suffix: '</custom>', separator: 'custom separator', auto_parse: true,
    } } }, filesWith([{ section: 'template.reasoning', name: '[Migrated] Custom', file: { name: '[Migrated] Custom', prefix: '<existing>', suffix: '</existing>', separator: '' } }]));
    assert.equal(selected(model)['template.reasoning'], '[Migrated] Custom (1)');
    assert.deepEqual(singlesOf(presetNamed(model, '[Migrated] Custom (1)') ?? {}), {
        'reasoning/prefix': '<custom>', 'reasoning/suffix': '</custom>', 'reasoning/separator': 'custom separator',
    });
});

test('imports wi_last_editor_book as world_info/last_opened; page save keeps it', () => {
    const model = imported({ power_user: { wi_last_editor_book: 'Ash fall' } });
    assert.equal(singlesOf(model.user)['world_info/last_opened'], 'Ash fall');
    assert.ok(!model.warnings.some(w => w.includes('wi_last_editor_book')));
    const { settings } = assemble(model);
    const saved = modelOf(settings, { presets: presetsIn(model.entities), newKey: keys(), statements: model.user.statements });
    assert.equal(singlesOf(saved.user)['world_info/last_opened'], 'Ash fall', 'kept across page save');
});

test('imports an empty wi_last_editor_book as no world_info/last_opened', () => {
    const model = imported({ power_user: { wi_last_editor_book: '' } });
    assert.equal(singlesOf(model.user)['world_info/last_opened'], undefined);
});

test('lostLeaves does not report upstream keys the import states as other settings', () => {
    const settings = { power_user: { wi_last_editor_book: 'Ash fall', single_line: true, context: { story_string: '{{system}}' } } };
    assert.deepEqual(lostLeaves(settings, {}).map(l => l.path.join('.')), []);
});

test('imports bias_presets as chat/logit_bias presets; bias_preset_selected switched on', () => {
    const settings = structuredClone(SHIPPED);
    settings.oai_settings.bias_presets = { 'Default (Chat Completion)': [], Mine: [{ id: 'b1', text: 'hi', value: 5 }, { id: 'b2', text: '[11, 12]', value: 1 }] };
    settings.oai_settings.bias_preset_selected = 'Mine';
    const model = imported(settings);
    const mine = presetNamed(model, 'Mine');
    assert.deepEqual(singlesOf(mine ?? {})['chat/logit_bias']?.[0], { id: 'b1', text: 'hi', value: 5 });
    assert.equal(singlesOf(mine ?? {})['chat/logit_bias']?.length, 2);
    assert.deepEqual(Object.keys(singlesOf(mine ?? {})), ['chat/logit_bias'], 'preset states only chat/logit_bias');
    assert.deepEqual(singlesOf(presetNamed(model, 'Default (Chat Completion) (Logit Bias)') ?? {}), { 'chat/logit_bias': [] }, 'clashing name gets section suffix');
    assert.ok(switchedOn(model.user).includes(/** @type {string} */ (mine?.key)));
    assert.ok(!model.warnings.some(w => w.includes('bias_presets')), model.warnings.join('\n'));
    const back = assemble(JSON.parse(JSON.stringify(model))).settings;
    assert.equal(back.oai_settings.logit_bias.length, 2, 'page gets logit_bias from switched-on preset');
    assert.equal(back.oai_settings.bias_presets, undefined);
    assert.equal(back.oai_settings.bias_preset_selected, undefined);
    const saved = modelOf(back, { presets: presetsIn(model.entities), newKey: keys(), statements: model.user.statements });
    assert.equal(singlesOf(saved.user)['chat/logit_bias'], undefined, 'page save does not restate preset value');
});

test('preset file bias_preset_selected switches its logit bias preset on; later upstream choice wins', () => {
    const settings = structuredClone(SHIPPED);
    settings.oai_settings.bias_presets = { 'Default (none)': [], Mine: [{ id: 'b1', text: 'hi', value: 5 }] };
    settings.oai_settings.bias_preset_selected = 'Mine';
    const model = imported(settings, filesWith([{ section: 'preset.openai', name: 'Picky', file: { temperature: 0.5, bias_preset_selected: 'Default (none)' } }, { section: 'preset.openai', name: 'Lost', file: { temperature: 0.4, bias_preset_selected: 'Nowhere' } }]));
    const none = presetNamed(model, 'Default (none)');
    const picky = presetNamed(model, 'Picky');
    assert.deepEqual(switchedOn(picky), [none?.key], 'file choice is a switch in its preset');
    assert.deepEqual(switchedOn(presetNamed(model, 'Lost')), []);
    assert.ok(model.warnings.some(w => w.includes('"Lost"') && w.includes('"Nowhere"')));
    // Upstream chose Mine after loading a chat completion preset; with Picky also on, Mine still gives the bias.
    const presets = presetsIn(model.entities);
    const withPicky = [{ level: 'user', statements: [switchStatement(/** @type {string} */ (picky?.key)), ...model.user.statements] }];
    assert.equal(resolveField(withPicky, 'chat/logit_bias', catalogOf(presets.statements)).value.length, 1);
});

test('converts only upstream settings; app settings kept as stated', () => {
    const upstream = { user_avatar: 'a.png', power_user: { reasoning: { prefix: '<custom>', suffix: '</custom>', separator: '' } } };
    const model = imported(upstream);
    assert.equal(singlesOf(model.user).persona, 'a.png');
    assert.ok(presetNamed(model, '[Migrated] Custom'));
    const files = presetsFromFiles(shippedFiles, keys());
    const own = modelOf({ ...upstream, persona: 'b.png' }, { presets: files.presets, newKey: keys() });
    assert.equal(singlesOf(own.user).persona, 'b.png');
    assert.equal(own.unknown.user_avatar, 'a.png');
    assert.equal(own.entities.some(entity => entity.type === TYPE.preset), false);
    assert.deepEqual(switchesOf(own.user), {});
});

test('imports proxies as presets of connection/url and connection/proxy_password, passwords as secrets', () => {
    /** @type {[string, string, string][]} */
    const written = [];
    const newKey = keys();
    const files = presetsFromFiles(shippedFiles, newKey);
    const settings = {
        oai_settings: { reverse_proxy: 'http://p', proxy_password: 'pw' },
        proxies: [{ name: 'P', url: 'http://p', password: 'pw' }, { name: 'Q', url: 'http://q', password: 'qw' }],
    };
    const model = importUpstream(settings, { presets: files.presets, newKey, newSecret: (key, value, label) => (written.push([key, value, label]), `id-${value}`) });
    assert.deepEqual(written, [['api_key_proxy', 'pw', 'P'], ['api_key_proxy', 'qw', 'Q']], 'one secret per password');
    assert.equal(singlesOf(model.user)['connection/proxy_password'], 'id-pw', 'the password in use');
    assert.equal(singlesOf(model.user)['connection/secret'], undefined);
    assert.deepEqual(model.entities.filter(e => e.type === TYPE.proxy), [], 'no proxy entities');
    assert.deepEqual(['P', 'Q'].map(name => singlesOf(presetNamed(model, name) ?? {})), [
        { 'connection/url': 'http://p', 'connection/proxy_password': 'id-pw' },
        { 'connection/url': 'http://q', 'connection/proxy_password': 'id-qw' },
    ]);
    assert.equal(assemble(JSON.parse(JSON.stringify(model))).settings.proxies, undefined, 'the drawer lists the presets');
});

test('always_force_name2 off sets instruct/name_reply false only with instruct off', () => {
    assert.equal(singlesOf(imported({ power_user: { always_force_name2: false } }).user)['instruct/name_reply'], false);
    assert.equal(singlesOf(imported({ power_user: { always_force_name2: true } }).user)['instruct/name_reply'], undefined);
    assert.equal(singlesOf(imported({ power_user: { always_force_name2: false, instruct: { enabled: true, input_sequence: '<u>' } } }).user)['instruct/name_reply'], undefined, 'no effect with instruct on');
});

test('imports background.animation as background/animated_thumbnails', () => {
    assert.equal(singlesOf(imported({ background: { animation: false } }).user)['background/animated_thumbnails'], false);
    assert.equal(singlesOf(imported({ background: { animation: true, animatedThumbnails: false } }).user)['background/animated_thumbnails'], false, 'app setting wins');
});

test('selects the shipped template for default reasoning settings', () => {
    const model = imported({ power_user: { reasoning: {
        prefix: '<think>', suffix: '</think>', separator: '\n',
    } } });
    assert.equal(selected(model)['template.reasoning'], 'Think XML');
    assert.equal(presetNamed(model, '[Migrated] Custom'), undefined);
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
 * @param {(section: string) => { name: string, file: Record<string, any> }[]} [list]
 */
function roundTrip(settings, list) {
    const model = imported(structuredClone(settings), list);
    const { settings: back, warnings } = assemble(JSON.parse(JSON.stringify(model)), { extrasApiKey: settings.extension_settings?.apiKey });
    return { model, back, warnings };
}

/**
 * @param {Record<string, any>} settings
 * @param {Record<string, any>} back
 */
function lost(settings, back) {
    return lostLeaves(inOurForms(settings), back)
        .map(l => `${l.path.join('.')}: ${JSON.stringify(l.before)?.slice(0, 80)} → ${JSON.stringify(l.after)?.slice(0, 80)}`)
        .filter(l => !UNKNOWN_SHIPPED.some(path => l.startsWith(`${path}:`)) && ![...BIAS_PATHS, ...PERSONA_PATHS].some(path => l.startsWith(path)));
}

/**
 * Applies `valueFromUpstream` for CONVERTED_SETTINGS, as an import does.
 * @param {Record<string, any>} settings
 */
function inOurForms(settings) {
    const out = structuredClone(settings);
    for (const name of CONVERTED_SETTINGS) {
        for (const page of pagePathsOf(name)) {
            const keys = page.split('.');
            const last = /** @type {string} */ (keys.pop());
            const parent = keys.reduce((object, key) => object?.[key], out);
            if (parent && Object.hasOwn(parent, last)) parent[last] = valueFromUpstream(name, parent[last]);
        }
    }
    return out;
}

// Imported as presets and a switch; see test 'imports bias_presets as chat/logit_bias presets'.
const BIAS_PATHS = ['oai_settings.bias_presets.', 'oai_settings.bias_preset_selected:'];

// Imported as characters, by `importPersonas`.
const PERSONA_PATHS = ['username:', 'power_user.personas', 'power_user.persona_descriptions', 'power_user.persona_data'];

// Shipped keys that map to no setting; an import drops them.
const UNKNOWN_SHIPPED = ['api_server', 'preset_settings', 'textgenerationwebui_settings.rep_pen_size'];

test('the shipped settings select no preset, template or theme', () => {
    const model = imported(structuredClone(SHIPPED_FILE));
    // Upstream's logit bias lists (`oai_settings.bias_presets`) are presets of chat/logit_bias alone.
    const on = switchedOn(model.user).map(key => presetOf(/** @type {any} */ (model.entities.find(e => e.key === key))));
    assert.deepEqual(on.filter(preset => Object.keys(singlesOf(preset)).some(name => name !== 'chat/logit_bias')).map(p => p.name), []);
});

test('same compares a color setting by color, a coded choice by name, others by JSON', () => {
    assert.ok(same('theme/main_text_color', 'rgba(220, 220, 210, 1)', 'rgb(220, 220, 210)'));
    assert.ok(same('theme/main_text_color', '#dcdcd2', 'rgb(220 220 210 / 100%)'));
    assert.ok(!same('theme/main_text_color', 'rgba(220, 220, 210, 0.5)', 'rgb(220, 220, 210)'));
    assert.ok(same('theme/avatar_style', 0, 'circle'));
    assert.ok(same('theme/avatar_style', '0', 'circle'));
    assert.ok(!same('theme/avatar_style', 1, 'circle'));
    assert.ok(same('theme/border_color', { $default: true }, { $default: true }));
    assert.ok(same('theme/macro_colors', { scheme: 'spread' }, { scheme: 'spread' }));
    assert.ok(!same('chat/temperature', '1', 1));
});

test('the shipped settings and a page in another notation state no theme setting', () => {
    const model = imported(structuredClone(SHIPPED_FILE));
    const theme = (/** @type {{ statements: any[] }} */ user) => Object.keys(singlesOf(user)).filter(name => name.startsWith('theme/'));
    assert.deepEqual(theme(model.user), []);
    const files = model.entities.filter(e => e.type === TYPE.preset);
    const { settings } = assemble(model);
    settings.power_user.main_text_color = 'rgba(220, 220, 210, 1)';
    settings.power_user.avatar_style = 0;
    const saved = modelOf(settings, { presets: presetsIn(files), newKey: keys(), statements: model.user.statements });
    assert.deepEqual(theme(saved.user), []);
});

test('suffixes same-named presets across sections; switches on upstream choices', () => {
    const model = imported(structuredClone(SHIPPED));
    const names = model.entities.filter(e => e.type === TYPE.preset).map(e => presetOf(e).name);
    assert.equal(new Set(names).size, names.length);
    assert.ok(names.includes('Azure'));
    const on = switchedOn(model.user).map(key => presetOf(/** @type {any} */ (model.entities.find(e => e.key === key))).name);
    // Names shared across sections get a SECTION_LABELS suffix.
    for (const name of ['Default (Text Completion)', 'Default (Context)', 'Default (Chat Completion)']) assert.ok(on.includes(name), name);
    assert.ok(on.includes('Plain'), 'Plain template when instruct was off');
    assert.ok(!on.includes('Alpaca (Instruct)'), 'not the instruct template held while off');
});

test('round-trips the shipped settings except dead or derived keys', () => {
    const { model, back, warnings } = roundTrip(SHIPPED);
    assert.deepEqual(lost(SHIPPED, back), []);
    assert.deepEqual(warnings, []);
    assert.equal(selected(model)['preset.openai'], 'Default (Chat Completion)');
    assert.equal(selected(model).theme, 'Dark Lite');
    for (const path of DEAD_PATHS) assert.equal(at(back, path), undefined, path);
    assert.equal(back.power_user.default_persona, undefined);
    assert.equal(back.persona, SHIPPED.user_avatar);
});

test('unchanged page save adds no statements', () => {
    const model = imported(structuredClone(SHIPPED));
    const files = model.entities.filter(e => e.type === TYPE.preset);
    const { settings } = assemble(model);
    assert.deepEqual(settings.oai_settings.openrouter_providers, [], 'page gets the default');
    const saved = modelOf(settings, { presets: presetsIn(files), newKey: keys(), statements: model.user.statements });
    assert.deepEqual(saved.user.statements, model.user.statements);
});

test('stores live values the preset lacks as overrides', () => {
    const settings = structuredClone(SHIPPED);
    const preset = shippedFile('preset.textgenerationwebui', settings.textgenerationwebui_settings.preset);
    settings.textgenerationwebui_settings = { ...settings.textgenerationwebui_settings, ...structuredClone(preset), preset: settings.textgenerationwebui_settings.preset };
    delete settings.textgenerationwebui_settings.genamt;
    delete settings.textgenerationwebui_settings.max_length;
    settings.textgenerationwebui_settings.temp = 1.234;
    const { model, back } = roundTrip(settings);
    const textOverrides = Object.keys(singlesOf(model.user)).filter(k => holdsSection('preset.textgenerationwebui', { [k]: true }));
    assert.deepEqual(textOverrides, ['text/temp']);
    assert.deepEqual(lost(settings, back), []);
});

test('drops selection of missing preset; values kept as overrides', () => {
    const settings = structuredClone(SHIPPED);
    settings.power_user.theme = 'Gone';
    settings.power_user.main_text_color = 'rgba(1, 2, 3, 1)';
    const { model, back } = roundTrip(settings);
    assert.equal(selected(model).theme, undefined);
    assert.ok(model.warnings.some(w => w.includes('"Gone"')));
    assert.deepEqual(lost(settings, back).filter(l => !l.startsWith('power_user.theme:')), []);
    assert.equal(back.power_user.main_text_color, settings.power_user.main_text_color);
});

test('drops dead keys and unknown ones with warnings', () => {
    const settings = structuredClone(SHIPPED);
    settings.selected_button = 'settings';
    settings.power_user.movingUIState = { sheld: { top: 1 } };
    settings.someday_key = { a: 1 };
    const { model, back } = roundTrip(settings);
    assert.equal(back.selected_button, undefined);
    assert.equal(back.power_user.movingUIState, undefined);
    assert.equal(back.someday_key, undefined);
    assert.ok(model.warnings.some(w => w.startsWith('selected_button')));
    assert.ok(model.warnings.includes('someday_key: unknown setting; dropped'));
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
    assert.deepEqual(lost(settings, back).filter(l => !l.startsWith('extension_settings.regex_presets:')), [], 'regex_presets imported as presets');
    assert.deepEqual(['None', 'P'].map(name => singlesOf(presetNamed(model, name) ?? {})['connection/url']), ['', 'http://p'], 'proxies as presets');
    assert.deepEqual(warnings, []);
    const regex = presetNamed(model, 'Mine');
    assert.deepEqual(singlesOf(regex ?? {}), { 'regex/global': ['r1'], 'regex/scoped': [], 'regex/preset': [] });
    assert.ok(switchedOn(model.user).includes(/** @type {string} */ (regex?.key)), 'selected regex preset switched on');
    const claude = model.entities.find(e => e.values.type === 'openai:claude');
    assert.equal(model.statements.capabilities.captioning, claude.key);
});

test('connection profile: preset switching on its presets and model templates', () => {
    const settings = structuredClone(SHIPPED);
    settings.power_user.model_templates_mappings = { 'm.gguf': { instruct: 'ChatML', context: 'Alpaca' }, 'other.gguf': { instruct: 'Alpaca' } };
    settings.extension_settings.connectionManager = { profiles: [
        { id: 'p1', mode: 'tc', name: 'Local', api: 'koboldcpp', model: 'm.gguf', preset: 'Universal-Creative', context: 'ChatML', exclude: [] },
    ], selectedProfile: 'p1' };
    const model = imported(settings);
    const profile = presetNamed(model, 'Local');
    const names = (/** @type {unknown} */ list) => /** @type {string[]} */ (list).map(key => presetOf(/** @type {any} */ (model.entities.find(e => e.key === key))).name);
    assert.deepEqual(names(switchedOn(profile)), ['Universal-Creative (Text Completion)', 'ChatML (Context)', 'ChatML (Instruct)']);
    assert.deepEqual(
        ['connection/type', 'connection/mode', 'connection/model'].map(id => singlesOf(profile ?? {})[id]),
        ['kobold', undefined, undefined],
    );
    assert.ok(model.warnings.some(w => w.includes('"Local"') && w.includes('"m.gguf"')), 'warns: KoboldCpp has no model setting');
    assert.ok(model.warnings.some(w => w.includes('"other.gguf"')));
    const user = switchedOn(model.user);
    assert.equal(user.at(-1), profile?.key, 'selected profile last, after directly switched-on presets');
    assert.ok(!user.includes(/** @type {string} */ (presetNamed(model, 'Universal-Creative (Text Completion)')?.key)), 'profile presets not switched on twice');
    const back = assemble(JSON.parse(JSON.stringify(model))).settings;
    assert.equal(at(back, 'power_user.model_templates_mappings'), undefined);
    assert.equal(back.connection_profile, undefined, 'no connection_profile setting');
});

test('connection profile: connection and options as settings', () => {
    const settings = structuredClone(SHIPPED);
    settings.proxies = [{ name: 'None', url: '', password: '' }, { name: 'Mine', url: 'http://proxy', password: 'pw' }];
    settings.extension_settings.connectionManager = { profiles: [
        {
            id: 'cc', mode: 'cc', name: 'Router', api: 'openrouter', model: 'meta/llama', proxy: 'Mine', 'secret-id': 's1', 'prompt-post-processing': 'none',
            'stop-strings': '["END"]', 'start-reply-with': '', 'regex-preset': 'rp1',
        },
        { id: 'none', mode: 'cc', name: 'Lost', 'regex-preset': 'gone' },
        { id: 'tc', mode: 'tc', name: 'Llama', api: 'llamacpp', 'api-url': 'http://127.0.0.1:8080', tokenizer: 'llama3', 'instruct-state': 'false', 'sysprompt-state': 'true' },
    ] };
    settings.extension_settings.regex_presets = [{ id: 'rp1', name: 'Tidy', global: [{ id: 'r1' }] }];
    const model = imported(settings);
    assert.deepEqual(switchedOn(presetNamed(model, 'Router')), [presetNamed(model, 'Tidy')?.key], 'profile regex preset');
    assert.ok(model.warnings.some(w => w.includes('"Lost"') && w.includes('"gone"')));
    const overrides = (/** @type {string} */ name) => singlesOf(presetNamed(model, name) ?? {});
    assert.deepEqual(overrides('Router'), {
        'connection/type': 'openrouter', 'connection/mode': 'chat', 'connection/model': 'meta/llama',
        'connection/url': 'http://proxy', 'connection/secret': 's1',
        'connection/prompt_post_processing': '', 'custom_stopping_strings': '["END"]', 'user_prompt_bias': '',
    });
    assert.deepEqual(overrides('Llama'), {
        'connection/type': 'llamacpp', 'connection/url': 'http://127.0.0.1:8080',
        'tokenizer': 'llama3', 'sysprompt/enabled': true,
    });
    assert.deepEqual(switchedOn(presetNamed(model, 'Llama')), [presetNamed(model, 'Plain')?.key], 'instruct off: Plain template');
});

test('connection profile: a type with its own server keeps its api-url over the profile proxy', () => {
    const settings = structuredClone(SHIPPED);
    settings.proxies = [{ name: 'None', url: '', password: '' }, { name: 'Mine', url: 'http://proxy', password: '' }];
    settings.extension_settings.connectionManager = { profiles: [
        { id: 'c', mode: 'cc', name: 'Gemma', api: 'custom', model: 'gemma.gguf', 'api-url': 'http://127.0.0.1:8080/v1', proxy: 'None' },
        { id: 't', mode: 'tc', name: 'Tabby', api: 'tabby', 'api-url': 'http://127.0.0.1:5000', proxy: 'Mine' },
        { id: 'g', mode: 'cc', name: 'Gemini', api: 'makersuite', model: 'gemini-2.5-flash-lite', proxy: 'None' },
    ] };
    const model = imported(settings);
    const stated = (/** @type {string} */ name) => singlesOf(presetNamed(model, name) ?? {});
    assert.deepEqual(stated('Gemma'), { 'connection/type': 'openai_compatible', 'connection/mode': 'chat', 'connection/model': 'gemma.gguf', 'connection/url': 'http://127.0.0.1:8080/v1' });
    assert.deepEqual(stated('Tabby'), { 'connection/type': 'tabby', 'connection/url': 'http://127.0.0.1:5000' });
    assert.deepEqual(stated('Gemini'), { 'connection/type': 'google_ai_studio', 'connection/model': 'gemini-2.5-flash-lite', 'connection/url': '' });
});

test('imports connection type, URL and model; one preset per text completion server', () => {
    const settings = structuredClone(SHIPPED);
    settings.main_api = 'openai';
    settings.oai_settings = { ...settings.oai_settings, chat_completion_source: 'claude', claude_model: 'claude-x', reverse_proxy: 'http://proxy', openrouter_providers: ['p'] };
    settings.textgenerationwebui_settings = { ...settings.textgenerationwebui_settings, type: 'llamacpp', server_urls: { llamacpp: 'http://127.0.0.1:8080', generic: 'http://local' }, openrouter_providers: ['q'] };
    const newKey = keys();
    const files = presetsFromFiles(shippedFiles, newKey);
    const model = importUpstream(settings, { presets: files.presets, newKey, activeSecret: key => (key === 'api_key_claude' ? 'claude-key' : undefined) });
    const user = singlesOf(model.user);
    assert.deepEqual(['connection/type', 'connection/model', 'connection/url', 'connection/secret', 'connection/openrouter/providers'].map(name => user[name]), ['claude', 'claude-x', 'http://proxy', 'claude-key', ['p']], 'active secret for the type');
    const servers = model.entities.filter(e => e.type === TYPE.preset).map(e => presetOf(e)).filter(p => p.name.endsWith(' server'));
    assert.deepEqual(servers.map(p => [p.name, singlesOf(p)]), [
        ['llamacpp server', { 'connection/type': 'llamacpp', 'connection/url': 'http://127.0.0.1:8080' }],
        ['generic server', { 'connection/type': 'openai_compatible', 'connection/mode': 'text', 'connection/url': 'http://local' }],
    ]);
    const kobold = importUpstream({ ...structuredClone(SHIPPED), main_api: 'kobold', kai_settings: { ...SHIPPED.kai_settings, api_server: 'http://127.0.0.1:5001/api' } }, { presets: files.presets, newKey });
    assert.deepEqual(['connection/type', 'connection/url'].map(name => singlesOf(kobold.user)[name]), ['kobold', 'http://127.0.0.1:5001'], 'server URL without /api');
});

test('kai_settings.preset_settings gui: gui_settings on, no preset, no warning', () => {
    const gui = structuredClone(SHIPPED);
    gui.kai_settings.preset_settings = 'gui';
    const { model, back } = roundTrip(gui);
    assert.equal(back.kai_settings?.preset_settings, undefined);
    assert.equal(back.kai_settings?.gui_settings, true);
    assert.equal(Object.hasOwn(singlesOf(model.user), 'kobold/gui_settings'), false, 'default, as upstream');
    assert.equal(selected(model)['preset.kobold'], undefined);
    assert.ok(!model.warnings.some(w => w.includes('"gui"')));
});

test('top-level preset_settings gui: gui_settings on', () => {
    const older = structuredClone(SHIPPED);
    delete older.kai_settings.preset_settings;
    older.preset_settings = 'gui';
    const { back } = roundTrip(older);
    assert.equal(back.kai_settings?.gui_settings, true);
    assert.equal(back.preset_settings, undefined);
    assert.equal(roundTrip(SHIPPED).back.kai_settings?.gui_settings, false);
});

test('missing field at preset default: no statement', () => {
    assert.equal(Object.hasOwn(SHIPPED.power_user, 'reduced_motion'), false);
    assert.equal(shippedFile('theme', SHIPPED.power_user.theme)?.reduced_motion, false);
    const { model, back } = roundTrip(SHIPPED);
    assert.equal(back.power_user.reduced_motion, false);
    assert.equal(Object.hasOwn(singlesOf(model.user), 'theme/reduced_motion'), false);
});

test('missing field preset sets otherwise: states $default', () => {
    const settings = structuredClone(SHIPPED);
    const theme = { ...shippedFile('theme', SHIPPED.power_user.theme), name: 'Moving', reduced_motion: true };
    settings.power_user.theme = 'Moving';
    const { model, back } = roundTrip(settings, filesWith([{ section: 'theme', name: 'Moving', file: theme }]));
    assert.equal(Object.hasOwn(back.power_user, 'reduced_motion'), false);
    assert.deepEqual(singlesOf(model.user)['theme/reduced_motion'], { $default: true });
});

test('drops the "Tags as folders" setting', () => {
    const upstream = structuredClone(SHIPPED);
    upstream.power_user.bogus_folders = true;
    const theme = shippedFile('theme', SHIPPED.power_user.theme);
    const model = imported(upstream, filesWith([{ section: 'theme', name: SHIPPED.power_user.theme, file: { ...theme, bogus_folders: true } }]));
    assert.ok(model.warnings.includes('power_user.bogus_folders is no longer read; dropped'));
    assert.equal(Object.keys(singlesOf(model.user)).some(id => id.endsWith('bogus_folders')), false);
    const { settings } = assemble(JSON.parse(JSON.stringify(model)));
    assert.equal(Object.hasOwn(settings.power_user, 'bogus_folders'), false);
    assert.deepEqual(unitOfPath(['power_user', 'bogus_folders']), { kind: 'ignored', path: 'power_user.bogus_folders' });
});

test('drops the global variables', () => {
    const upstream = structuredClone(SHIPPED);
    upstream.extension_settings.variables = { global: { score: 3 } };
    const model = imported(upstream);
    assert.ok(model.warnings.includes('extension_settings.variables is no longer read; dropped'));
    const { settings } = assemble(JSON.parse(JSON.stringify(model)));
    assert.equal(Object.hasOwn(settings.extension_settings, 'variables'), false);
});

test('reads places before the user level', () => {
    const model = JSON.parse(JSON.stringify(imported(structuredClone(SHIPPED))));
    const userTemp = assemble(model).settings.oai_settings.temp_openai;
    const keyOf = (/** @type {string} */ name) => presetNamed(model, name)?.key;
    const on = (/** @type {string} */ name) => ({ set: true, aspect: `on:preset:${keyOf(name)}`, value: true });
    const value = (/** @type {string} */ name, /** @type {unknown} */ v) => ({ set: nameIs(name), aspect: 'value', value: v });
    const character = { level: 'character', statements: [on('Azure'), value('chat/temperature', 1.25)] };
    const group = { level: 'character', statements: [on('Default (Chat Completion)'), value('chat/temperature', 0.1), value('chat/top_p', 0.5)] };
    const { settings, sources } = assemble(model, { places: [character, group] });
    assert.equal(settings.oai_settings.temp_openai, 1.25);
    assert.equal(settings.oai_settings.top_p_openai, 0.5);
    assert.equal(settings.power_user.main_text_color, shippedFile('theme', 'Azure')?.main_text_color, 'switched-on theme gives its settings');
    assert.equal(sources['power_user.main_text_color'], `preset:${keyOf('Azure')}`);
    assert.equal(settings.power_user.theme, undefined, 'no theme setting');
    assert.notEqual(userTemp, 1.25);
    const shown = assemble(model, { places: [{ level: 'device', statements: [value('theme/chat_display', 'bubbles')] }] });
    assert.equal(shown.settings.power_user.chat_display, 'bubbles');
    assert.equal(shown.sources['power_user.chat_display'], 'device');
});

test('of upstream\'s two prompt lists one is in use, the other a preset that is off', () => {
    const scenarioOnly = '{{#if scenario}}{{scenario}}\n{{/if}}';
    const settings = structuredClone(SHIPPED);
    settings.power_user.context = { preset: 'Old', story_string: `${scenarioOnly}{{#unless x}}y{{/unless}}`, story_string_position: 0 };
    const old = { section: 'template.context', name: 'Old', file: { name: 'Old', story_string: '{{description}}', story_string_position: 0 } };
    const model = imported(settings, filesWith([old]));
    assert.deepEqual(model.warnings.filter(warning => warning.startsWith('power_user.context')), ['power_user.context: cannot convert {{#unless x}}y{{/unless}} to the prompt layout; dropped']);
    const layout = assemble(model).settings.prompt_layout;
    assert.deepEqual(layout, PROMPT_LAYOUT.schema.default, 'the messages\' list is in use, over the chosen template\'s');
    const text = presetNamed(model, 'Prompts of text completion');
    assert.deepEqual(singlesOf(text ?? {})['prompt/layout'], layoutOfContext({ story_string: scenarioOnly, story_string_position: 0 }).layout);
    assert.equal(switchedOn(model.user).includes(/** @type {string} */ (text?.key)), false);

    const flipped = structuredClone(settings);
    flipped.oai_settings.wi_format = '[{0}]';
    const { drafts } = foldLayouts(flipped, presetsIn([]), keys(), 'text');
    assert.deepEqual(flipped.prompt_layout, singlesOf(text ?? {})['prompt/layout']);
    assert.deepEqual(drafts.map(entity => presetOf(entity).name), ['Prompts of chat completion']);
    assert.equal(['prompts', 'prompt_order', 'wi_format'].some(key => Object.hasOwn(flipped.oai_settings, key)), false);
});

test('states default of a page-missing setting only where chosen preset differs', () => {
    const model = imported(structuredClone(SHIPPED));
    const user = singlesOf(model.user);
    const chosen = presetNamed(model, SHIPPED.oai_settings.preset_settings_openai === 'Default' ? 'Default (Chat Completion)' : SHIPPED.oai_settings.preset_settings_openai);
    const given = singlesOf(chosen ?? {});
    // Missing from the page: the chosen preset gives the default, so no user statement.
    for (const id of ['chat/top_a', 'chat/min_p', 'chat/seed', 'chat/n']) {
        assert.ok(Object.hasOwn(given, id), id);
        assert.equal(Object.hasOwn(user, id), false, id);
    }
});

test('chosen KoboldAI preset: gui_settings off', () => {
    const chosen = structuredClone(SHIPPED);
    chosen.kai_settings.preset_settings = 'Deterministic';
    const { model, back } = roundTrip(chosen);
    assert.equal(selected(model)['preset.kobold'], 'Deterministic (KoboldAI)');
    assert.equal(back.kai_settings?.gui_settings, false);
    assert.equal(singlesOf(presetNamed(model, 'Deterministic (KoboldAI)') ?? {})['kobold/gui_settings'], false);
    assert.equal(Object.hasOwn(singlesOf(model.user), 'kobold/gui_settings'), false);
    const gone = structuredClone(SHIPPED);
    gone.kai_settings.preset_settings = 'Gone';
    assert.equal(singlesOf(roundTrip(gone).model.user)['kobold/gui_settings'], false, 'missing preset: gui_settings still off');
});

test('top-level preset_settings switches on its KoboldAI preset', () => {
    assert.equal(SHIPPED.preset_settings, 'RecoveredRuins');
    assert.equal(SHIPPED.kai_settings.preset_settings, undefined);
    const { model, back, warnings } = roundTrip(SHIPPED);
    assert.equal(selected(model)['preset.kobold'], 'RecoveredRuins');
    assert.equal(back.kai_settings.gui_settings, false);
    assert.equal(back.preset_settings, undefined);
    assert.ok(!warnings.some(w => w.includes('preset_settings')));
    const newer = structuredClone(SHIPPED);
    newer.kai_settings.preset_settings = 'Neutral';
    assert.equal(selected(roundTrip(newer).model)['preset.kobold'], 'Neutral (KoboldAI)', 'newer choice wins');
});

test('imports legacy tag and CFG setting names', () => {
    const older = structuredClone(SHIPPED);
    delete older.power_user.tag_sort_mode;
    Object.assign(older.power_user, { auto_sort_tags: true, import_card_tags: false, guidance_scale: 1.5, negative_prompt: 'blurry', context_size_derived: true });
    const { model, back } = roundTrip(older);
    const user = singlesOf(model.user);
    assert.equal(user.tag_sort_mode, 'alphabetical');
    assert.equal(user.tag_import_setting, undefined, 'tag_import_setting is gone');
    assert.equal(user.context_size_derived, true, 'kept as a setting');
    assert.deepEqual([back.extension_settings.cfg?.global?.guidance_scale, back.extension_settings.cfg?.global?.negative_prompt], [1.5, 'blurry']);
    assert.equal(back.power_user.auto_sort_tags, undefined);
});

test('imports single_line as context/single_line, not a stop string', () => {
    const on = structuredClone(SHIPPED);
    Object.assign(on.power_user, { single_line: true, custom_stopping_strings: '["END"]', trim_spaces: false, collapse_newlines: true });
    const { model, back } = roundTrip(on);
    assert.equal(singlesOf(model.user)['context/single_line'], true);
    assert.equal(singlesOf(model.user).custom_stopping_strings, '["END"]');
    assert.deepEqual([back.power_user.context.single_line, back.power_user.single_line, back.power_user.trim_spaces, back.power_user.collapse_newlines], [true, undefined, undefined, undefined]);
    const off = structuredClone(SHIPPED);
    Object.assign(off.power_user, { single_line: false });
    assert.notEqual(singlesOf(roundTrip(off).model.user)['context/single_line'], true);
});
