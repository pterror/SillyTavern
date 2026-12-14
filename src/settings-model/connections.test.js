import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { TYPE } from '../library-codes.js';
import { CONNECTION_PRESET_KEYS, default_settings as ccDefaults } from '../../public/scripts/chat-completion-defaults.js';
import { textgen_connection_defaults } from '../../public/scripts/textgen-connection-defaults.js';
import { COVERED, modelSettingOf } from './connections.js';
import { presetDraft, presetsIn, sectionFile, sectionStatements } from './presets.js';
import { assemble, modelOf, unitOfPath } from './settings-compat.js';

const newKey = (/** @type {string} */ hint) => hint;

/**
 * @param {Record<string, any>} settings
 * @param {import('./entity-draft.js').EntityDraft[]} [drafts]
 */
function model(settings, drafts = []) {
    const made = modelOf(structuredClone(settings), { presets: presetsIn(drafts), newKey });
    return { ...made, entities: [...drafts, ...made.entities] };
}

test('covers every connection key of chat and text completion', () => {
    assert.deepEqual([...COVERED.chat].sort(), [...CONNECTION_PRESET_KEYS].sort());
    assert.deepEqual([...COVERED.text].sort(), Object.keys(textgen_connection_defaults).sort());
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
    assert.deepEqual(Object.fromEntries(Object.entries(made.user.overrides).filter(([id]) => !id.startsWith('ext'))), {
        main_api: 'textgenerationwebui',
        'oai_settings.chat_completion_source': 'claude', 'oai_settings.claude_model': 'claude-x', 'oai_settings.openrouter_model': 'meta/llama',
        'oai_settings.reverse_proxy': 'http://proxy',
        'textgenerationwebui_settings.type': 'llamacpp', 'textgenerationwebui_settings.llamacpp_model': 'm.gguf',
        'textgenerationwebui_settings.server_urls.llamacpp': 'http://127.0.0.1:8080', 'textgenerationwebui_settings.server_urls.koboldcpp': 'http://127.0.0.1:5001',
        'kai_settings.api_server': 'http://kobold', 'horde_settings.models': ['a'],
    });
    const back = assemble(JSON.parse(JSON.stringify(made))).settings;
    assert.equal(back.main_api, 'textgenerationwebui');
    assert.equal(back.oai_settings.claude_model, 'claude-x');
    assert.equal(back.oai_settings.openai_model, ccDefaults.openai_model, 'a source no one stated has its default');
    assert.deepEqual(back.textgenerationwebui_settings.server_urls, settings.textgenerationwebui_settings.server_urls);
    assert.deepEqual(unitOfPath(['textgenerationwebui_settings', 'server_urls', 'llamacpp']), { kind: 'field', field: 'textgenerationwebui_settings.server_urls.llamacpp', path: 'textgenerationwebui_settings.server_urls.llamacpp' });
    assert.deepEqual(unitOfPath(['main_api']), { kind: 'field', field: 'main_api', path: 'main_api' });
});

test('keeps the Extras key in secrets and its address as settings', () => {
    const made = model({ extension_settings: { apiUrl: 'http://extras', apiKey: 'k', autoConnect: true } });
    assert.deepEqual(made.secrets, [{ value: 'k' }]);
    assert.equal(made.user.overrides['extension_settings.apiUrl'], 'http://extras');
    assert.equal(made.user.overrides['extension_settings.autoConnect'], true);
    const back = assemble(JSON.parse(JSON.stringify(made)), { extrasApiKey: 'k' }).settings;
    assert.deepEqual([back.extension_settings.apiUrl, back.extension_settings.apiKey, back.extension_settings.autoConnect], ['http://extras', 'k', true]);
});

test('takes the connection a selected preset states, unless the user states another', () => {
    const profile = presetDraft('p', 'Local', { main_api: 'textgenerationwebui', 'textgenerationwebui_settings.type': 'koboldcpp' });
    const same = model({ presets: ['p'], main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'koboldcpp' } }, [profile]);
    assert.equal(same.user.overrides.main_api, undefined);
    assert.equal(same.user.overrides['textgenerationwebui_settings.type'], undefined);
    assert.equal(assemble(JSON.parse(JSON.stringify(same))).settings.textgenerationwebui_settings.type, 'koboldcpp');
    const other = model({ presets: ['p'], main_api: 'openai' }, [profile]);
    assert.equal(other.user.overrides.main_api, 'openai');
    assert.equal(assemble(JSON.parse(JSON.stringify(other))).settings.main_api, 'openai');
});

test('reads a chat completion preset\'s connection as the connection settings', () => {
    const statements = sectionStatements('preset.openai', { temperature: 0.5, chat_completion_source: 'custom', custom_url: 'http://local/v1', custom_model: 'qwen' });
    assert.deepEqual(statements, {
        'preset.openai/temperature': 0.5, 'oai_settings.chat_completion_source': 'custom', 'oai_settings.custom_url': 'http://local/v1', 'oai_settings.custom_model': 'qwen',
    });
    assert.deepEqual(sectionFile('preset.openai', statements), { temperature: 0.5, chat_completion_source: 'custom', custom_url: 'http://local/v1', custom_model: 'qwen' });
    assert.equal(modelSettingOf('openai', 'claude'), 'oai_settings.claude_model');
    assert.equal(modelSettingOf('textgenerationwebui', 'ooba'), 'textgenerationwebui_settings.custom_model');
});
