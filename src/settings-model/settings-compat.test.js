import { test } from 'bun:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { TYPE } from '../library-codes.js';
import { DEAD_PATHS, assemble, catalogOf, importUpstream, lostLeaves, modelOf, unitOfPath, upstreamBiasKeys } from './settings-compat.js';
import { holdsSection, presetOf, presetsFromFiles, presetsIn, switchStatement } from './presets.js';
import { nameIs, resolveField, singlesOf, switchesOf } from '../settings-cascade.js';

const CONTENT = path.join(import.meta.dirname, '../../default/content');
const SHIPPED = JSON.parse(fs.readFileSync(path.join(CONTENT, 'settings.json'), 'utf8'));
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
 * The shipped files, with `changed` put in or replacing a file of the same section and name.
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
 * Upstream's settings and files imported as the document does: the files' presets, then the settings.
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
 * @returns {Record<string, string>} each section of a preset the user selects, mapped to the preset's name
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
 * The keys of the presets a place switches on for every setting, in its order.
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

test('the world upstream\'s editor last showed is the user\'s last opened world, which a page save keeps', () => {
    const model = imported({ power_user: { wi_last_editor_book: 'Ash fall' } });
    assert.equal(singlesOf(model.user)['world_info/last_opened'], 'Ash fall');
    assert.ok(!model.warnings.some(w => w.includes('wi_last_editor_book')));
    const { settings } = assemble(model);
    const saved = modelOf(settings, { presets: presetsIn(model.entities), newKey: keys(), statements: model.user.statements });
    assert.equal(singlesOf(saved.user)['world_info/last_opened'], 'Ash fall', 'the page holds no view setting without a path');
});

test('logit bias lists are presets stating the logit bias, the chosen one switched on', () => {
    const settings = structuredClone(SHIPPED);
    settings.oai_settings.bias_presets = { 'Default (Chat Completion)': [], Mine: [{ id: 'b1', text: 'hi', value: 5 }, { id: 'b2', text: '[11, 12]', value: 1 }] };
    settings.oai_settings.bias_preset_selected = 'Mine';
    const model = imported(settings);
    const mine = presetNamed(model, 'Mine');
    assert.deepEqual(singlesOf(mine ?? {})['chat/logit_bias']?.[0], { id: 'b1', text: 'hi', value: 5 });
    assert.equal(singlesOf(mine ?? {})['chat/logit_bias']?.length, 2);
    assert.deepEqual(Object.keys(singlesOf(mine ?? {})), ['chat/logit_bias'], 'a logit bias preset states the logit bias alone');
    assert.deepEqual(singlesOf(presetNamed(model, 'Default (Chat Completion) (Logit Bias)') ?? {}), { 'chat/logit_bias': [] }, 'a name a preset has is told apart');
    assert.ok(switchedOn(model.user).includes(/** @type {string} */ (mine?.key)));
    assert.ok(!model.warnings.some(w => w.includes('bias_presets')), model.warnings.join('\n'));
    const back = assemble(JSON.parse(JSON.stringify(model))).settings;
    assert.equal(back.oai_settings.logit_bias.length, 2, 'the page holds the logit bias the preset switched on gives');
    assert.equal(back.oai_settings.bias_presets, undefined);
    assert.equal(back.oai_settings.bias_preset_selected, undefined);
    const saved = modelOf(back, { presets: presetsIn(model.entities), newKey: keys(), statements: model.user.statements });
    assert.equal(singlesOf(saved.user)['chat/logit_bias'], undefined, 'a page save doesn\'t state what the preset gives');
});

test('a chat completion file naming a logit bias list switches its preset on, and the one upstream chose since wins', () => {
    const settings = structuredClone(SHIPPED);
    settings.oai_settings.bias_presets = { 'Default (none)': [], Mine: [{ id: 'b1', text: 'hi', value: 5 }] };
    settings.oai_settings.bias_preset_selected = 'Mine';
    const model = imported(settings, filesWith([{ section: 'preset.openai', name: 'Picky', file: { temperature: 0.5, bias_preset_selected: 'Default (none)' } }, { section: 'preset.openai', name: 'Lost', file: { temperature: 0.4, bias_preset_selected: 'Nowhere' } }]));
    const none = presetNamed(model, 'Default (none)');
    const picky = presetNamed(model, 'Picky');
    assert.deepEqual(switchedOn(picky), [none?.key], 'the file\'s choice is a switch inside its preset');
    assert.deepEqual(switchedOn(presetNamed(model, 'Lost')), []);
    assert.ok(model.warnings.some(w => w.includes('"Lost"') && w.includes('"Nowhere"')));
    // Upstream's settings chose Mine after loading a chat completion preset; with Picky on too, Mine still gives the bias.
    const presets = presetsIn(model.entities);
    const withPicky = [{ level: 'user', statements: [switchStatement(/** @type {string} */ (picky?.key)), ...model.user.statements] }];
    assert.equal(resolveField(withPicky, 'chat/logit_bias', catalogOf(presets.statements)).value.length, 1);
});

test('only upstream settings are converted: the app’s own keep what they state', () => {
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

test('keeps upstream\'s proxy passwords in the secrets store, the one in use the chosen secret', () => {
    /** @type {[string, string, string][]} */
    const written = [];
    const newKey = keys();
    const files = presetsFromFiles(shippedFiles, newKey);
    const settings = {
        oai_settings: { reverse_proxy: 'http://p', proxy_password: 'pw' },
        proxies: [{ name: 'P', url: 'http://p', password: 'pw' }, { name: 'Q', url: 'http://q', password: 'qw' }],
    };
    const model = importUpstream(settings, { presets: files.presets, newKey, newSecret: (key, value, label) => (written.push([key, value, label]), `id-${value}`) });
    assert.deepEqual(written, [['api_key_proxy', 'pw', 'P'], ['api_key_proxy', 'qw', 'Q']], 'one secret a password');
    assert.equal(singlesOf(model.user)['connection/secret'], 'id-pw');
    assert.equal(singlesOf(model.user)['connection/proxy/password'], undefined);
    assert.deepEqual(model.entities.filter(e => e.type === TYPE.proxy).map(e => e.values), [{ url: 'http://p', secret_id: 'id-pw' }, { url: 'http://q', secret_id: 'id-qw' }]);
});

test('reads always-add-name off as the template\'s unnamed reply where instruct mode was off', () => {
    assert.equal(singlesOf(imported({ power_user: { always_force_name2: false } }).user)['instruct/name_reply'], false);
    assert.equal(singlesOf(imported({ power_user: { always_force_name2: true } }).user)['instruct/name_reply'], undefined);
    assert.equal(singlesOf(imported({ power_user: { always_force_name2: false, instruct: { enabled: true, input_sequence: '<u>' } } }).user)['instruct/name_reply'], undefined, 'no effect with instruct mode on');
});

test('reads upstream\'s background animation as the animated thumbnails', () => {
    assert.equal(singlesOf(imported({ background: { animation: false } }).user)['background/animated_thumbnails'], false);
    assert.equal(singlesOf(imported({ background: { animation: true, animatedThumbnails: false } }).user)['background/animated_thumbnails'], false, 'the app\'s own setting first');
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
    return lostLeaves(settings, back)
        .map(l => `${l.path.join('.')}: ${JSON.stringify(l.before)?.slice(0, 80)} → ${JSON.stringify(l.after)?.slice(0, 80)}`)
        .filter(l => !UNKNOWN_SHIPPED.some(path => l.startsWith(`${path}:`)) && !BIAS_PATHS.some(path => l.startsWith(path)));
}

// Upstream's logit bias lists and its choice of one, which are presets and a switch (`logit bias lists are presets`).
const BIAS_PATHS = ['oai_settings.bias_presets.', 'oai_settings.bias_preset_selected:'];

// The keys of the shipped settings that are no setting, which an import drops.
const UNKNOWN_SHIPPED = ['api_server', 'preset_settings', 'textgenerationwebui_settings.rep_pen_size'];

test('tells apart the presets of files of several kinds with a name, and switches on the ones upstream chose', () => {
    const model = imported(structuredClone(SHIPPED));
    const names = model.entities.filter(e => e.type === TYPE.preset).map(e => presetOf(e).name);
    assert.equal(new Set(names).size, names.length);
    assert.ok(names.includes('Azure'));
    const on = switchedOn(model.user).map(key => presetOf(/** @type {any} */ (model.entities.find(e => e.key === key))).name);
    // Shipped files whose names files of other kinds have too.
    for (const name of ['Default (Text Completion)', 'Default (Context)', 'Default (Chat Completion)']) assert.ok(on.includes(name), name);
    assert.ok(on.includes('Plain'), 'the Plain template, where upstream had instruct mode off');
    assert.ok(!on.includes('Alpaca (Instruct)'), 'not the template upstream held while off');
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

test('a save of the settings as the page was given them states nothing', () => {
    const model = imported(structuredClone(SHIPPED));
    const files = model.entities.filter(e => e.type === TYPE.preset);
    const { settings } = assemble(model);
    assert.deepEqual(settings.oai_settings.openrouter_providers, [], 'the page is given the default');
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

test('drops a selection of no preset, keeping every value an override', () => {
    const settings = structuredClone(SHIPPED);
    settings.power_user.theme = 'Gone';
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
    assert.ok(model.warnings.includes('someday_key isn\'t a setting this app knows; dropped'));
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
    assert.deepEqual(lost(settings, back).filter(l => !l.startsWith('extension_settings.regex_presets:')), [], 'regex presets are presets');
    assert.deepEqual(warnings, []);
    const regex = presetNamed(model, 'Mine');
    assert.deepEqual(singlesOf(regex ?? {}), { 'regex/global': ['r1'], 'regex/scoped': [], 'regex/preset': [] });
    assert.ok(switchedOn(model.user).includes(/** @type {string} */ (regex?.key)), 'the regex preset upstream had selected');
    const claude = model.entities.find(e => e.values.type === 'openai:claude');
    assert.equal(model.statements.capabilities.captioning, claude.key);
});

test('a connection profile is a preset selecting what it names and the templates bound to its model', () => {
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
    assert.ok(model.warnings.some(w => w.includes('"Local"') && w.includes('"m.gguf"')), 'KoboldCpp has no model setting');
    assert.ok(model.warnings.some(w => w.includes('"other.gguf"')));
    const user = switchedOn(model.user);
    assert.equal(user.at(-1), profile?.key, 'the profile upstream had selected, after the presets the user switches on directly');
    assert.ok(!user.includes(/** @type {string} */ (presetNamed(model, 'Universal-Creative (Text Completion)')?.key)), 'what the profile switches on isn\'t switched on again');
    const back = assemble(JSON.parse(JSON.stringify(model))).settings;
    assert.equal(at(back, 'power_user.model_templates_mappings'), undefined);
    assert.equal(back.connection_profile, undefined, 'the profile in use is the preset switched on; no setting names it');
});

test('states a connection profile\'s connection and options as the settings they set', () => {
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
    assert.deepEqual(switchedOn(presetNamed(model, 'Router')), [presetNamed(model, 'Tidy')?.key], 'the profile\'s regex preset');
    assert.ok(model.warnings.some(w => w.includes('"Lost"') && w.includes('"gone"')));
    const overrides = (/** @type {string} */ name) => singlesOf(presetNamed(model, name) ?? {});
    assert.deepEqual(overrides('Router'), {
        'connection/type': 'openrouter', 'connection/mode': 'chat', 'connection/model': 'meta/llama',
        'connection/url': 'http://proxy', 'connection/secret': 's1',
        'connection/prompt_post_processing': '', 'custom_stopping_strings': '["END"]', 'user_prompt_bias': '',
    });
    assert.deepEqual(overrides('Llama'), {
        'connection/type': 'llamacpp', 'connection/url': 'http://127.0.0.1:8080',
        'tokenizer': 12, 'sysprompt/enabled': true,
    });
    assert.deepEqual(switchedOn(presetNamed(model, 'Llama')), [presetNamed(model, 'Plain')?.key], 'instruct mode off: the Plain template');
});

test('reads upstream\'s connection as its type, URL and model, each text completion server a preset', () => {
    const settings = structuredClone(SHIPPED);
    settings.main_api = 'openai';
    settings.oai_settings = { ...settings.oai_settings, chat_completion_source: 'claude', claude_model: 'claude-x', reverse_proxy: 'http://proxy', openrouter_providers: ['p'] };
    settings.textgenerationwebui_settings = { ...settings.textgenerationwebui_settings, type: 'llamacpp', server_urls: { llamacpp: 'http://127.0.0.1:8080', generic: 'http://local' }, openrouter_providers: ['q'] };
    const newKey = keys();
    const files = presetsFromFiles(shippedFiles, newKey);
    const model = importUpstream(settings, { presets: files.presets, newKey, activeSecret: key => (key === 'api_key_claude' ? 'claude-key' : undefined) });
    const user = singlesOf(model.user);
    assert.deepEqual(['connection/type', 'connection/model', 'connection/url', 'connection/secret', 'connection/openrouter/providers'].map(name => user[name]), ['claude', 'claude-x', 'http://proxy', 'claude-key', ['p']], 'the secret upstream had active for the type');
    const servers = model.entities.filter(e => e.type === TYPE.preset).map(e => presetOf(e)).filter(p => p.name.endsWith(' server'));
    assert.deepEqual(servers.map(p => [p.name, singlesOf(p)]), [
        ['llamacpp server', { 'connection/type': 'llamacpp', 'connection/url': 'http://127.0.0.1:8080' }],
        ['generic server', { 'connection/type': 'openai_compatible', 'connection/mode': 'text', 'connection/url': 'http://local' }],
    ]);
    const kobold = importUpstream({ ...structuredClone(SHIPPED), main_api: 'kobold', kai_settings: { ...SHIPPED.kai_settings, api_server: 'http://127.0.0.1:5001/api' } }, { presets: files.presets, newKey });
    assert.deepEqual(['connection/type', 'connection/url'].map(name => singlesOf(kobold.user)[name]), ['kobold', 'http://127.0.0.1:5001'], 'the server\'s address, without KoboldAI\'s `/api`');
});

test('maps upstream paths to model units', () => {
    assert.deepEqual(unitOfPath(['oai_settings', 'temp_openai']), { kind: 'field', field: 'chat/temperature', path: 'oai_settings.temp_openai' });
    assert.deepEqual(unitOfPath(['oai_settings', 'claude_model']), { kind: 'field', field: 'connection/model', path: 'oai_settings.claude_model' });
    assert.deepEqual(unitOfPath(['textgenerationwebui_settings', 'server_urls', 'ooba']), { kind: 'field', field: 'connection/url', path: 'textgenerationwebui_settings.server_urls.ooba' });
    assert.deepEqual(unitOfPath(['textgenerationwebui_settings', 'secret_id']), { kind: 'field', field: 'connection/secret', path: 'textgenerationwebui_settings.secret_id' });
    assert.deepEqual(unitOfPath(['oai_settings', 'preset_settings_openai']), { kind: 'ignored', path: 'oai_settings.preset_settings_openai' });
    assert.deepEqual(unitOfPath(['textgenerationwebui_settings', 'temp']), { kind: 'field', field: 'text/temp', path: 'textgenerationwebui_settings.temp' });
    assert.deepEqual(unitOfPath(['textgenerationwebui_settings', 'streaming']), { kind: 'field', field: 'text/streaming', path: 'textgenerationwebui_settings.streaming' });
    assert.deepEqual(unitOfPath(['power_user', 'instruct', 'input_sequence']), { kind: 'field', field: 'instruct/input_sequence', path: 'power_user.instruct.input_sequence' });
    assert.deepEqual(unitOfPath(['power_user', 'trim_sentences']), { kind: 'ignored', path: 'power_user.trim_sentences' }, 'a setting no code read');
    assert.deepEqual(unitOfPath(['power_user', 'main_text_color']), { kind: 'field', field: 'theme/main_text_color', path: 'power_user.main_text_color' });
    assert.deepEqual(unitOfPath(['power_user', 'stscript', 'autocomplete', 'state']), { kind: 'ignored', path: 'power_user.stscript' });
    assert.deepEqual(unitOfPath(['extension_settings', 'dice', 'x']), { kind: 'ext', key: 'dice' });
    assert.deepEqual(unitOfPath(['extension_settings', 'regex', '0']), { kind: 'catalog', path: 'extension_settings.regex' });
    assert.deepEqual(unitOfPath(['power_user', 'movingUIState']), { kind: 'ignored', path: 'power_user.movingUIState' });
    assert.deepEqual(unitOfPath(['amount_gen']), { kind: 'field', field: 'amount_gen', path: 'amount_gen' });
    assert.deepEqual(unitOfPath(['someday']), { kind: 'unknown', key: 'someday' });
});

test('reads the KoboldAI \'gui\' choice as no preset but KoboldAI\'s own settings, without a warning', () => {
    const gui = structuredClone(SHIPPED);
    gui.kai_settings.preset_settings = 'gui';
    const { model, back } = roundTrip(gui);
    assert.equal(back.kai_settings?.preset_settings, undefined);
    assert.equal(back.kai_settings?.gui_settings, true);
    assert.equal(Object.hasOwn(singlesOf(model.user), 'kobold/gui_settings'), false, 'the default, as upstream\'s');
    assert.equal(selected(model)['preset.kobold'], undefined);
    assert.ok(!model.warnings.some(w => w.includes('"gui"')));
});

test('reads an older top-level \'gui\' KoboldAI choice as KoboldAI\'s own settings', () => {
    const older = structuredClone(SHIPPED);
    delete older.kai_settings.preset_settings;
    older.preset_settings = 'gui';
    const { back } = roundTrip(older);
    assert.equal(back.kai_settings?.gui_settings, true);
    assert.equal(back.preset_settings, undefined);
    assert.equal(roundTrip(SHIPPED).back.kai_settings?.gui_settings, false);
});

test('states nothing for a missing field the chosen preset gives the default of', () => {
    assert.equal(Object.hasOwn(SHIPPED.power_user, 'reduced_motion'), false);
    assert.equal(shippedFile('theme', SHIPPED.power_user.theme)?.reduced_motion, false);
    const { model, back } = roundTrip(SHIPPED);
    assert.equal(back.power_user.reduced_motion, false);
    assert.equal(Object.hasOwn(singlesOf(model.user), 'theme/reduced_motion'), false);
});

test('keeps the page default for a missing field the chosen preset gives another value of', () => {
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

test('reads every setting at the closer places before the user’s', () => {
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
    assert.equal(settings.power_user.main_text_color, shippedFile('theme', 'Azure')?.main_text_color, 'the theme switched on gives its settings');
    assert.equal(sources['power_user.main_text_color'], `preset:${keyOf('Azure')}`);
    assert.equal(settings.power_user.theme, undefined, 'and no setting names it');
    assert.notEqual(userTemp, 1.25);
    const shown = assemble(model, { places: [{ level: 'device', statements: [value('theme/chat_display', 1)] }] });
    assert.equal(shown.settings.power_user.chat_display, 1);
    assert.equal(shown.sources['power_user.chat_display'], 'device');
});

test('imports a story string as the context template\'s list, against a template file that still has one', () => {
    const settings = structuredClone(SHIPPED);
    settings.power_user.context = { preset: 'Old', story_string: '{{#if scenario}}{{scenario}}\n{{/if}}{{#unless x}}y{{/unless}}', story_string_position: 0 };
    const old = { name: 'Old', story_string: '{{#if scenario}}{{scenario}}\n{{/if}}', story_string_position: 0 };
    const model = imported(settings, filesWith([{ section: 'template.context', name: 'Old', file: old }]));
    assert.deepEqual(Object.keys(singlesOf(model.user)).filter(key => /^template\.context\/(prompts|prompt_order|story_string)$/.test(key)), [], 'the list is the template\'s own');
    assert.deepEqual(model.warnings.filter(warning => warning.startsWith('power_user.context')), ['power_user.context: the story string\'s {{#unless x}}y{{/unless}} couldn\'t be converted into the prompt list; left out']);
});

test('states the default of a setting the page lacks only where the preset upstream chose gives another', () => {
    const model = imported(structuredClone(SHIPPED));
    const user = singlesOf(model.user);
    const chosen = presetNamed(model, SHIPPED.oai_settings.preset_settings_openai === 'Default' ? 'Default (Chat Completion)' : SHIPPED.oai_settings.preset_settings_openai);
    const given = singlesOf(chosen ?? {});
    // Settings the page lacks: the chosen preset gives each the default, so the user states none of them.
    for (const id of ['chat/top_a', 'chat/min_p', 'chat/seed', 'chat/n']) {
        assert.ok(Object.hasOwn(given, id), id);
        assert.equal(Object.hasOwn(user, id), false, id);
    }
});

test('reads a KoboldAI preset chosen as KoboldAI\'s own settings off, which the preset gives', () => {
    const chosen = structuredClone(SHIPPED);
    chosen.kai_settings.preset_settings = 'Deterministic';
    const { model, back } = roundTrip(chosen);
    assert.equal(selected(model)['preset.kobold'], 'Deterministic (KoboldAI)');
    assert.equal(back.kai_settings?.gui_settings, false);
    assert.equal(singlesOf(presetNamed(model, 'Deterministic (KoboldAI)') ?? {})['kobold/gui_settings'], false);
    assert.equal(Object.hasOwn(singlesOf(model.user), 'kobold/gui_settings'), false);
    const gone = structuredClone(SHIPPED);
    gone.kai_settings.preset_settings = 'Gone';
    assert.equal(singlesOf(roundTrip(gone).model.user)['kobold/gui_settings'], false, 'a preset of no file still wasn\'t KoboldAI\'s own settings');
});

test('switches on the KoboldAI preset an older top-level choice names', () => {
    assert.equal(SHIPPED.preset_settings, 'RecoveredRuins');
    assert.equal(SHIPPED.kai_settings.preset_settings, undefined);
    const { model, back, warnings } = roundTrip(SHIPPED);
    assert.equal(selected(model)['preset.kobold'], 'RecoveredRuins');
    assert.equal(back.kai_settings.gui_settings, false);
    assert.equal(back.preset_settings, undefined);
    assert.ok(!warnings.some(w => w.includes('preset_settings')));
    const newer = structuredClone(SHIPPED);
    newer.kai_settings.preset_settings = 'Neutral';
    assert.equal(selected(roundTrip(newer).model)['preset.kobold'], 'Neutral (KoboldAI)', 'the newer choice wins');
});

test('reads upstream\'s older names of the tag and CFG settings as the settings now', () => {
    const older = structuredClone(SHIPPED);
    delete older.power_user.tag_sort_mode;
    delete older.power_user.tag_import_setting;
    Object.assign(older.power_user, { auto_sort_tags: true, import_card_tags: false, guidance_scale: 1.5, negative_prompt: 'blurry', context_size_derived: true });
    const { model, back } = roundTrip(older);
    const user = singlesOf(model.user);
    assert.equal(user.tag_sort_mode, 'alphabetical');
    assert.equal(user.tag_import_setting, 2);
    assert.equal(user.context_size_derived, true, 'kept, as a setting');
    assert.deepEqual([back.extension_settings.cfg?.global?.guidance_scale, back.extension_settings.cfg?.global?.negative_prompt], [1.5, 'blurry']);
    assert.equal(back.power_user.auto_sort_tags, undefined);
});

test('reads upstream\'s one-line generation as the context template\'s, not a stop string', () => {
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
