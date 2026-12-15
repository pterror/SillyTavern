import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { TYPE } from '../library-codes.js';
import { CONNECTION_PRESET_KEYS, default_settings as ccDefaults } from '../../public/scripts/chat-completion-defaults.js';
import { modelPathOf } from './connections.js';
import { connectionIdOf } from '../../public/scripts/connection-settings.js';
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

test('states each connection value as a setting of its own, each source its own model', () => {
    const settings = {
        main_api: 'textgenerationwebui',
        oai_settings: { chat_completion_source: 'claude', claude_model: 'claude-x', openrouter_model: 'meta/llama', reverse_proxy: 'http://proxy' },
        textgenerationwebui_settings: { type: 'llamacpp', server_urls: { llamacpp: 'http://127.0.0.1:8080', koboldcpp: 'http://127.0.0.1:5001' }, llamacpp_model: 'm.gguf' },
        kai_settings: { api_server: 'http://kobold' },
        horde_settings: { models: ['a'] },
    };
    const made = model(settings);
    assert.equal(made.entities.some(e => e.type === TYPE.connection), false);
    assert.deepEqual(Object.fromEntries(Object.entries(singlesOf(made.user)).filter(([id]) => !id.startsWith('ext'))), {
        'connection/api': 'textgenerationwebui',
        'connection/chat/source': 'claude', 'connection/chat/claude/model': 'claude-x', 'connection/chat/openrouter/model': 'meta/llama',
        'connection/proxy/url': 'http://proxy',
        'connection/text/source': 'llamacpp', 'connection/text/llamacpp/model': 'm.gguf',
        'connection/text/url': 'http://127.0.0.1:8080',
        'connection/kobold/url': 'http://kobold', 'connection/horde/models': ['a'],
    });
    const back = assemble(JSON.parse(JSON.stringify(made))).settings;
    assert.equal(back.main_api, 'textgenerationwebui');
    assert.equal(back.oai_settings.claude_model, 'claude-x');
    assert.equal(back.oai_settings.openai_model, ccDefaults.openai_model, 'a source no one stated has its default');
    assert.deepEqual(back.textgenerationwebui_settings.server_urls, { llamacpp: 'http://127.0.0.1:8080' }, 'the server of the backend in use');
    assert.deepEqual(unitOfPath(['textgenerationwebui_settings', 'server_urls', 'llamacpp']), { kind: 'connection', path: 'textgenerationwebui_settings.server_urls' });
    assert.deepEqual(unitOfPath(['main_api']), { kind: 'field', field: 'connection/api', path: 'main_api' });
});

test('keeps the Extras key in secrets and its address as settings', () => {
    const made = model({ extension_settings: { apiUrl: 'http://extras', apiKey: 'k', autoConnect: true } });
    assert.deepEqual(made.secrets, [{ value: 'k' }]);
    assert.equal(singlesOf(made.user)['connection/extras/url'], 'http://extras');
    assert.equal(singlesOf(made.user)['connection/extras/auto_connect'], true);
    const back = assemble(JSON.parse(JSON.stringify(made)), { extrasApiKey: 'k' }).settings;
    assert.deepEqual([back.extension_settings.apiUrl, back.extension_settings.apiKey, back.extension_settings.autoConnect], ['http://extras', 'k', true]);
});

test('takes the connection a selected preset states, unless the user states another', () => {
    const profile = presetDraft('p', 'Local', singles({ 'connection/api': 'textgenerationwebui', 'connection/text/source': 'koboldcpp' }));
    const on = [{ set: true, aspect: 'on:preset:p', value: true }];
    const same = model({ main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'koboldcpp' } }, [profile], on);
    assert.equal(singlesOf(same.user)['connection/api'], undefined);
    assert.equal(singlesOf(same.user)['connection/text/source'], undefined);
    assert.equal(assemble(JSON.parse(JSON.stringify(same))).settings.textgenerationwebui_settings.type, 'koboldcpp');
    const other = model({ main_api: 'openai' }, [profile], on);
    assert.equal(singlesOf(other.user)['connection/api'], 'openai');
    assert.equal(assemble(JSON.parse(JSON.stringify(other))).settings.main_api, 'openai');
});

test('reads a chat completion preset\'s connection as the connection settings', () => {
    const statements = sectionStatements('preset.openai', { temperature: 0.5, chat_completion_source: 'custom', custom_url: 'http://local/v1', custom_model: 'qwen' });
    assert.deepEqual(statements, {
        'preset.openai/temperature': 0.5, 'connection/chat/source': 'custom', 'connection/chat/custom/url': 'http://local/v1', 'connection/chat/custom/model': 'qwen',
    });
    assert.deepEqual(sectionFile('preset.openai', statements), { temperature: 0.5, chat_completion_source: 'custom', custom_url: 'http://local/v1', custom_model: 'qwen' });
    assert.equal(modelPathOf('openai', 'claude'), 'oai_settings.claude_model');
    assert.equal(modelPathOf('textgenerationwebui', 'ooba'), 'textgenerationwebui_settings.custom_model');
});

test('names each connection setting our own way, under `connection/`, and maps it back to the page\'s paths', () => {
    assert.equal(connectionIdOf('oai_settings.temp_openai'), undefined);
    assert.equal(connectionIdOf('oai_settings.group_models'), undefined, 'a preference');
    for (const [path, id] of [
        ['main_api', 'connection/api'], ['oai_settings.azure_base_url', 'connection/chat/azure_openai/base_url'],
        ['oai_settings.google_model', 'connection/chat/makersuite/model'], ['horde_settings.models', 'connection/horde/models'],
        ['nai_settings.model_novel', 'connection/novel/model'],
    ]) {
        assert.equal(connectionIdOf(path), id);
        assert.deepEqual(pagePathsOf(id), [path]);
    }
    assert.deepEqual(pagePathsOf('connection/secret'), ['oai_settings.secret_id', 'textgenerationwebui_settings.secret_id']);
    const ids = CONNECTION_PATHS.map(connectionIdOf).filter(id => id !== undefined);
    assert.equal(new Set(ids).size, ids.length, 'no two of the page\'s connection keys share a setting');
});
