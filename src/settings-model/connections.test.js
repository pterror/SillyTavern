import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { TYPE } from '../library-codes.js';
import { CONNECTION_PRESET_KEYS, default_settings as ccDefaults } from '../../public/scripts/chat-completion-defaults.js';
import { CONNECTION_TYPES, connectionIdOf, hasModes, modeOf, modelPathOf, pickersOf, typeOfPickers } from '../../public/scripts/connection-settings.js';
import { pagePathsOf, settingAtPage } from '../../public/scripts/setting-schemas.js';
import { presetDraft, presetsIn, sectionFile, sectionStatements } from './presets.js';
import { assemble, modelOf, unitOfPath } from './settings-compat.js';
import { singles, singlesOf } from '../settings-cascade.js';

const newKey = (/** @type {string} */ hint) => hint;

/**
 * @param {Record<string, any>} settings
 * @param {import('./entity-draft.js').EntityDraft[]} [drafts]
 * @param {import('../settings-cascade.js').Statement[]} [statements] the user's statements before
 */
function model(settings, drafts = [], statements = []) {
    const made = modelOf(structuredClone(settings), { presets: presetsIn(drafts), newKey, statements });
    return { ...made, entities: [...drafts, ...made.entities] };
}

/** The page's paths of every connection key of chat and text completion; a backend's server is one of upstream's map. */
const CONNECTION_PATHS = [
    ...CONNECTION_PRESET_KEYS.map(key => `oai_settings.${key}`),
    ...['mancer_model', 'togetherai_model', 'infermaticai_model', 'ollama_model', 'openrouter_model', 'openrouter_providers', 'openrouter_quantizations', 'vllm_model', 'aphrodite_model', 'dreamgen_model', 'tabby_model', 'llamacpp_model', 'custom_model', 'bypass_status_check', 'openrouter_allow_fallbacks', 'featherless_model', 'generic_model']
        .map(key => `textgenerationwebui_settings.${key}`),
];

test('covers every connection key of chat and text completion', () => {
    assert.deepEqual(CONNECTION_PATHS.filter(path => settingAtPage(path) === undefined), []);
});

test('states the connection as its type, model and URL, read at the paths of the type in use', () => {
    const settings = {
        main_api: 'textgenerationwebui',
        oai_settings: { chat_completion_source: 'claude', claude_model: 'claude-x', openrouter_model: 'meta/llama', reverse_proxy: 'http://proxy', openrouter_providers: ['chat'] },
        textgenerationwebui_settings: { type: 'llamacpp', server_urls: { llamacpp: 'http://127.0.0.1:8080', koboldcpp: 'http://127.0.0.1:5001' }, llamacpp_model: 'm.gguf', openrouter_providers: ['text'] },
        kai_settings: { api_server: 'http://kobold/api' },
        horde_settings: { models: ['a'] },
    };
    const made = model(settings);
    assert.equal(made.entities.some(e => e.type === TYPE.connection), false);
    assert.deepEqual(Object.fromEntries(Object.entries(singlesOf(made.user)).filter(([id]) => !id.startsWith('ext'))), {
        'connection/type': 'llamacpp', 'connection/model': 'm.gguf', 'connection/url': 'http://127.0.0.1:8080',
        'connection/openrouter/providers': ['text'], 'connection/horde/models': ['a'],
    });
    const back = assemble(JSON.parse(JSON.stringify(made))).settings;
    assert.equal(back.main_api, 'textgenerationwebui');
    assert.equal(back.textgenerationwebui_settings.type, 'llamacpp');
    assert.equal(back.textgenerationwebui_settings.llamacpp_model, 'm.gguf');
    assert.equal(back.oai_settings.chat_completion_source, 'openai', 'a picker not shown has its default');
    assert.equal(back.oai_settings.claude_model, ccDefaults.claude_model, 'another type\'s model is its default');
    assert.deepEqual(back.textgenerationwebui_settings.server_urls, { llamacpp: 'http://127.0.0.1:8080' }, 'the server of the type in use');
    assert.deepEqual(back.oai_settings.openrouter_providers, ['text'], 'one setting, at each of its paths');
    assert.deepEqual(unitOfPath(['textgenerationwebui_settings', 'server_urls', 'llamacpp']), { kind: 'field', field: 'connection/url', path: 'textgenerationwebui_settings.server_urls.llamacpp' });
    assert.deepEqual(unitOfPath(['main_api']), { kind: 'field', field: 'connection/type', path: 'main_api' });
});

test('maps each type to the page\'s pickers and back', () => {
    for (const type of Object.keys(CONNECTION_TYPES)) {
        for (const mode of hasModes(type) ? /** @type {const} */ (['chat', 'text']) : [modeOf(type, undefined)]) {
            for (const koboldCpp of type === 'kobold' ? [false, true] : [false]) {
                const pickers = pickersOf(type, mode, koboldCpp);
                assert.deepEqual(typeOfPickers(pickers.main_api, pickers.source, pickers.textType), { type, mode }, `${type} ${mode}`);
            }
        }
    }
    assert.deepEqual(pickersOf('openai_compatible', 'text', false), { main_api: 'textgenerationwebui', source: 'openai', textType: 'generic' });
    assert.deepEqual(pickersOf('openai_compatible', 'chat', false), { main_api: 'openai', source: 'custom', textType: 'ooba' });
    assert.deepEqual(pickersOf('kobold', 'text', true), { main_api: 'textgenerationwebui', source: 'openai', textType: 'koboldcpp' });
    assert.deepEqual(pickersOf('kobold', 'text', false), { main_api: 'kobold', source: 'openai', textType: 'ooba' });
    assert.deepEqual(pickersOf('horde', 'text', false).main_api, 'koboldhorde');
    assert.deepEqual(pickersOf('novel', 'text', false).main_api, 'novel');
});

test('KoboldAI and KoboldCpp are one type, shown as the server was last found to be', () => {
    const asKobold = model({ main_api: 'kobold', kai_settings: { api_server: 'http://127.0.0.1:5001/api' } });
    const asCpp = model({ main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'koboldcpp', server_urls: { koboldcpp: 'http://127.0.0.1:5001' } } });
    for (const made of [asKobold, asCpp]) {
        assert.equal(singlesOf(made.user)['connection/type'], 'kobold');
        assert.equal(singlesOf(made.user)['connection/url'], 'http://127.0.0.1:5001');
    }
    const kobold = assemble(JSON.parse(JSON.stringify(asCpp))).settings;
    assert.equal(kobold.main_api, 'kobold');
    assert.equal(kobold.kai_settings.api_server, 'http://127.0.0.1:5001/api');
    const cpp = assemble(JSON.parse(JSON.stringify(asKobold)), { koboldCpp: url => url === 'http://127.0.0.1:5001' }).settings;
    assert.equal(cpp.main_api, 'textgenerationwebui');
    assert.equal(cpp.textgenerationwebui_settings.type, 'koboldcpp');
    assert.equal(cpp.textgenerationwebui_settings.server_urls.koboldcpp, 'http://127.0.0.1:5001');
});

test('a model the type\'s default is no model stated; an OpenRouter or OpenAI-compatible connection states its mode', () => {
    const made = model({ main_api: 'openai', oai_settings: { chat_completion_source: 'custom', custom_model: 'qwen', custom_url: 'http://local/v1' } });
    assert.deepEqual(Object.fromEntries(Object.entries(singlesOf(made.user)).filter(([id]) => id.startsWith('connection/'))), {
        'connection/type': 'openai_compatible', 'connection/model': 'qwen', 'connection/url': 'http://local/v1',
    }, 'chat, the default mode');
    const text = model({ main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'generic', generic_model: 'qwen', server_urls: { generic: 'http://local' } } });
    assert.deepEqual(Object.fromEntries(Object.entries(singlesOf(text.user)).filter(([id]) => id.startsWith('connection/'))), {
        'connection/type': 'openai_compatible', 'connection/mode': 'text', 'connection/model': 'qwen', 'connection/url': 'http://local',
    });
    const defaulted = model({ main_api: 'openai', oai_settings: { chat_completion_source: 'claude', claude_model: ccDefaults.claude_model } });
    assert.equal(singlesOf(defaulted.user)['connection/model'], undefined);
});

test('leaves out the Extras API\'s settings, as it is gone', () => {
    const made = model({ extension_settings: { apiUrl: 'http://extras', apiKey: 'k', autoConnect: true } });
    assert.deepEqual(made.ext, {});
    assert.deepEqual(Object.keys(singlesOf(made.user)).filter(name => name.includes('extras')), []);
});

test('takes the connection a selected preset states, unless the user states another', () => {
    const profile = presetDraft('p', 'Local', singles({ 'connection/type': 'llamacpp' }));
    const on = [{ set: true, aspect: 'on:preset:p', value: true }];
    const same = model({ main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'llamacpp' } }, [profile], on);
    assert.equal(singlesOf(same.user)['connection/type'], undefined);
    assert.equal(assemble(JSON.parse(JSON.stringify(same))).settings.textgenerationwebui_settings.type, 'llamacpp');
    const other = model({ main_api: 'openai' }, [profile], on);
    assert.equal(singlesOf(other.user)['connection/type'], 'openai');
    assert.equal(assemble(JSON.parse(JSON.stringify(other))).settings.main_api, 'openai');
});

test('leaves a chat completion preset file\'s connection out: a connection is a preset of its own', () => {
    /** @type {string[]} */
    const leftOut = [];
    const statements = sectionStatements('preset.openai', { temperature: 0.5, chat_completion_source: 'custom', custom_url: 'http://local/v1', custom_model: 'qwen' }, key => leftOut.push(key));
    assert.deepEqual(statements, { 'chat/temperature': 0.5 });
    assert.deepEqual(leftOut, [], 'without a word');
    assert.deepEqual(sectionFile('preset.openai', { ...statements, 'connection/type': 'openai_compatible' }), { temperature: 0.5 });
    assert.equal(modelPathOf('claude', 'chat'), 'oai_settings.claude_model');
    assert.equal(modelPathOf('ooba', 'text'), 'textgenerationwebui_settings.custom_model');
    assert.equal(modelPathOf('openrouter', 'text'), 'textgenerationwebui_settings.openrouter_model');
});

test('names each connection setting our own way, under `connection/`, and maps it back to the page\'s paths', () => {
    assert.equal(connectionIdOf('oai_settings.temp_openai'), undefined);
    assert.equal(connectionIdOf('oai_settings.group_models'), undefined, 'a preference');
    for (const [path, id] of [
        ['main_api', 'connection/type'], ['oai_settings.azure_base_url', 'connection/url'], ['kai_settings.api_server', 'connection/url'],
        ['oai_settings.google_model', 'connection/model'], ['nai_settings.model_novel', 'connection/model'], ['horde_settings.models', 'connection/horde/models'],
        ['oai_settings.azure_api_version', 'connection/azure_openai/api_version'], ['textgenerationwebui_settings.bypass_status_check', 'connection/bypass_status_check'],
    ]) {
        assert.equal(connectionIdOf(path), id);
        assert.ok(pagePathsOf(id).includes(path));
    }
    assert.deepEqual(pagePathsOf('connection/secret'), ['oai_settings.secret_id', 'textgenerationwebui_settings.secret_id']);
});

test('a setting the page holds at two paths, changed at the one the mode in use doesn\'t read, is the changed value', () => {
    const made = model({ main_api: 'koboldhorde', oai_settings: { secret_id: 'chosen' }, textgenerationwebui_settings: { secret_id: '' } }, []);
    assert.equal(singlesOf(made.user)['connection/secret'], 'chosen');
});
