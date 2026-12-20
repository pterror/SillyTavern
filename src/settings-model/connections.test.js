import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { TYPE } from '../library-codes.js';
import { default_settings as ccDefaults } from '../../public/scripts/chat-completion-defaults.js';
import { CONNECTION_TYPES, hasModes, modeOf, modelPathOf, pickersOf, typeOfPickers } from '../../public/scripts/connection-settings.js';
import { presetDraft, presetsIn, sectionFile, sectionStatements } from './presets.js';
import { assemble, modelOf, unitOfPath } from './settings-compat.js';
import { singles, singlesOf } from '../settings-cascade.js';

const newKey = (/** @type {string} */ hint) => hint;

/**
 * @param {Record<string, any>} settings
 * @param {import('./entity-draft.js').EntityDraft[]} [drafts]
 * @param {import('../settings-cascade.js').Statement[]} [statements] prior user statements
 */
function model(settings, drafts = [], statements = []) {
    const made = modelOf(structuredClone(settings), { presets: presetsIn(drafts), newKey, statements });
    return { ...made, entities: [...drafts, ...made.entities] };
}

test('connection/* type, model and URL read from the active type paths', () => {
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
    assert.equal(back.oai_settings.chat_completion_source, 'openai', 'hidden picker gets its default');
    assert.equal(back.oai_settings.claude_model, ccDefaults.claude_model, 'inactive type model is its default');
    assert.deepEqual(back.textgenerationwebui_settings.server_urls, { llamacpp: 'http://127.0.0.1:8080' }, 'server_urls only for the active type');
    assert.deepEqual(back.oai_settings.openrouter_providers, ['text'], 'one setting written to all its paths');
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

test('KoboldAI and KoboldCpp share a type, shown as last detected', () => {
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

test('default model not stated; openai_compatible states connection/mode', () => {
    const made = model({ main_api: 'openai', oai_settings: { chat_completion_source: 'custom', custom_model: 'qwen', custom_url: 'http://local/v1' } });
    assert.deepEqual(Object.fromEntries(Object.entries(singlesOf(made.user)).filter(([id]) => id.startsWith('connection/'))), {
        'connection/type': 'openai_compatible', 'connection/model': 'qwen', 'connection/url': 'http://local/v1',
    }, 'chat mode is the default (not stated)');
    const text = model({ main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'generic', generic_model: 'qwen', server_urls: { generic: 'http://local' } } });
    assert.deepEqual(Object.fromEntries(Object.entries(singlesOf(text.user)).filter(([id]) => id.startsWith('connection/'))), {
        'connection/type': 'openai_compatible', 'connection/mode': 'text', 'connection/model': 'qwen', 'connection/url': 'http://local',
    });
    const defaulted = model({ main_api: 'openai', oai_settings: { chat_completion_source: 'claude', claude_model: ccDefaults.claude_model } });
    assert.equal(singlesOf(defaulted.user)['connection/model'], undefined);
});

test('drops Extras API settings', () => {
    const made = model({ extension_settings: { apiUrl: 'http://extras', apiKey: 'k', autoConnect: true } });
    assert.deepEqual(made.ext, {});
    assert.deepEqual(Object.keys(singlesOf(made.user)).filter(name => name.includes('extras')), []);
});

test('connection from the active preset unless the user overrides it', () => {
    const profile = presetDraft('p', 'Local', singles({ 'connection/type': 'llamacpp' }));
    const on = [{ set: true, aspect: 'on:preset:p', value: true }];
    const same = model({ main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'llamacpp' } }, [profile], on);
    assert.equal(singlesOf(same.user)['connection/type'], undefined);
    assert.equal(assemble(JSON.parse(JSON.stringify(same))).settings.textgenerationwebui_settings.type, 'llamacpp');
    const other = model({ main_api: 'openai' }, [profile], on);
    assert.equal(singlesOf(other.user)['connection/type'], 'openai');
    assert.equal(assemble(JSON.parse(JSON.stringify(other))).settings.main_api, 'openai');
});

test('sectionStatements drops connection keys from preset.openai', () => {
    /** @type {string[]} */
    const leftOut = [];
    const statements = sectionStatements('preset.openai', { temperature: 0.5, chat_completion_source: 'custom', custom_url: 'http://local/v1', custom_model: 'qwen' }, key => leftOut.push(key));
    assert.deepEqual(statements, { 'chat/temperature': 0.5 });
    assert.deepEqual(leftOut, [], 'no leftOut report');
    assert.deepEqual(sectionFile('preset.openai', { ...statements, 'connection/type': 'openai_compatible' }), { temperature: 0.5 });
    assert.equal(modelPathOf('claude', 'chat'), 'oai_settings.claude_model');
    assert.equal(modelPathOf('text_generation_webui', 'text'), 'textgenerationwebui_settings.custom_model');
    assert.equal(modelPathOf('openrouter', 'text'), 'textgenerationwebui_settings.openrouter_model');
});

test('secret_id changed at the inactive path wins', () => {
    const made = model({ main_api: 'koboldhorde', oai_settings: { secret_id: 'chosen' }, textgenerationwebui_settings: { secret_id: '' } }, []);
    assert.equal(singlesOf(made.user)['connection/secret'], 'chosen');
});

test('connection/mode, url and model declare the backends connectionPage has a page path for', async () => {
    const { connectionOfPage, connectionPage } = await import('../../public/scripts/connection-settings.js');
    const { CONNECTION_MODE, CONNECTION_MODEL, CONNECTION_URL } = await import('../../public/scripts/settings.js');
    /** @type {Record<string, Set<string>>} */
    const held = { [CONNECTION_MODE.name]: new Set(), [CONNECTION_URL.name]: new Set(), [CONNECTION_MODEL.name]: new Set() };
    for (const type of Object.keys(CONNECTION_TYPES)) {
        for (const koboldCpp of type === 'kobold' ? [false, true] : [false]) {
            const backend = koboldCpp ? 'koboldcpp' : type;
            if (hasModes(type)) held[CONNECTION_MODE.name].add(backend);
            for (const mode of ['chat', 'text']) {
                const stated = { 'connection/type': type, 'connection/mode': mode, 'connection/url': 'http://u', 'connection/model': 'm' };
                /** @type {Record<string, any>} */
                const page = {};
                for (const [path, value] of Object.entries(connectionPage(name => stated[name], () => koboldCpp))) {
                    const keys = path.split('.');
                    let into = page;
                    for (const key of keys.slice(0, -1)) into = into[key] ??= {};
                    into[/** @type {string} */ (keys.at(-1))] = value;
                }
                const back = connectionOfPage(page);
                if (back[CONNECTION_URL.name] === 'http://u') held[CONNECTION_URL.name].add(backend);
                if (back[CONNECTION_MODEL.name] === 'm') held[CONNECTION_MODEL.name].add(backend);
            }
        }
    }
    for (const declared of [CONNECTION_MODE, CONNECTION_URL, CONNECTION_MODEL]) {
        assert.deepEqual([...(declared.schema.backends ?? [])].sort(), [...held[declared.name]].sort(), declared.name);
    }
});
