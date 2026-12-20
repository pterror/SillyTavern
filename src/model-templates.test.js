import { afterEach, test } from 'bun:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { testTmpdir } from '../tests/util/temp-run-root.js';

import './fetch-patch.js';
import { chatTemplatesVersion, clearChatTemplateMemory, learnChatTemplate, modelPlaceOf, rememberChatTemplate, rememberServedModel, templateOfChatTemplate, templateOfModelName } from './model-templates.js';
import { bundledPresets } from './bundled-presets.js';
import { connectionOf } from './connection.js';
import { MODEL_LEVEL, singlesOf } from './settings-cascade.js';

afterEach(() => clearChatTemplateMemory());

const CHATML = '<|im_start|>user\n{{ content }}<|im_end|><|im_start|>assistant';
const llamaCpp = (/** @type {string} */ url, model = '') => connectionOf({ 'connection/type': 'llamacpp', 'connection/url': url, 'connection/model': model });

test('templateOfChatTemplate: by hash, else by markers; none for empty or unknown', () => {
    assert.equal(templateOfChatTemplate(CHATML), 'ChatML');
    assert.equal(templateOfChatTemplate('<|start|>user<|message|> <|start|>assistant<|channel|>final<|message|> <|end|> <|im_start|>user<|im_start|>assistant<|im_end|>'), 'OpenAI Harmony', 'first matching markers win');
    assert.equal(templateOfChatTemplate('  \n'), null);
    assert.equal(templateOfChatTemplate('{{ messages }}'), null);
});

test('templateOfModelName: by model family; every name it gives is a bundled instruct template', () => {
    const cases = {
        'Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf': 'Llama 3 Instruct', 'meta-llama/llama3-70b': 'Llama 3 Instruct', 'codellama-34b': null,
        'gemma-4-27b-it': 'Gemma 4', 'google/gemma-2-9b-it': 'Gemma 2', 'gemma3-12b': 'Gemma 2',
        'Mistral-Nemo-Instruct-2407': 'Mistral V3-Tekken', 'Mistral-Small-3.2-24B-Instruct': 'Mistral V7-Tekken', 'Magistral-Small-2509': 'Mistral V7-Tekken',
        'Mistral-Large-Instruct-2411': 'Mistral V7', 'Mixtral-8x7B-Instruct-v0.1': 'Mistral V2 & V3', 'mistral-7b-instruct-v0.3': 'Mistral V2 & V3',
        'Qwen2.5-32B-Instruct': 'ChatML', 'QwQ-32B': 'ChatML', 'DeepSeek-R1-Distill': 'DeepSeek-V2.5', 'gpt-oss-20b': 'OpenAI Harmony',
        'GLM-4.5-Air': 'GLM-4', 'Phi-3-mini': 'Phi', 'Kimi-K2': 'Moonshot AI', 'sophia-7b': null, 'unknown.gguf': null,
    };
    for (const [model, name] of Object.entries(cases)) assert.equal(templateOfModelName(model), name, model);
    const instruct = new Set(bundledPresets().filter(p => p.section === 'template.instruct').map(p => p.name));
    for (const name of Object.values(cases)) if (name !== null) assert.ok(instruct.has(name), name);
});

test('modelPlaceOf: a chat template wins over the model name; the name, else the served model, when none is known', () => {
    const url = 'http://127.0.0.1:5002';
    const place = modelPlaceOf(llamaCpp(url, 'gpt-oss-20b.gguf'));
    assert.equal(place?.id, 'OpenAI Harmony', 'by name');
    assert.ok(Object.keys(singlesOf(/** @type {any} */ (place))).some(name => name.startsWith('reasoning/')), 'reasoning template of the same name');
    rememberChatTemplate({ type: 'llamacpp', serverUrl: url, model: 'gpt-oss-20b.gguf' }, CHATML);
    assert.equal(modelPlaceOf(llamaCpp(url, 'gpt-oss-20b.gguf'))?.id, 'ChatML', 'chat template wins');
    assert.equal(modelPlaceOf(llamaCpp(url, 'qwen2.5-7b'))?.id, 'ChatML');
    assert.equal(Object.keys(singlesOf(/** @type {any} */ (modelPlaceOf(llamaCpp(url, 'qwen2.5-7b'))))).some(name => name.startsWith('reasoning/')), false, 'no bundled ChatML reasoning template');

    const ollama = connectionOf({ 'connection/type': 'ollama', 'connection/url': url });
    assert.equal(modelPlaceOf(ollama), null);
    rememberServedModel({ type: 'ollama', serverUrl: url }, 'deepseek-r1:14b');
    const served = /** @type {import('./settings-cascade.js').Place} */ (modelPlaceOf(ollama));
    assert.equal(served.id, 'DeepSeek-V2.5', 'served model');
    assert.equal(singlesOf(served)['reasoning/prefix'], '<think>\n', 'DeepSeek reasoning template');
    assert.equal(modelPlaceOf(connectionOf({ 'connection/type': 'ollama', 'connection/url': url, 'connection/model': 'phi4' }))?.id, 'Phi', 'the connection\'s model over the served one');
});

test('modelPlaceOf: the matched instruct and context templates, for llama.cpp and KoboldCpp only', () => {
    const url = 'http://localhost:5001/v1';
    assert.equal(modelPlaceOf(llamaCpp(url)), null, 'nothing remembered');
    const before = chatTemplatesVersion();
    rememberChatTemplate({ type: 'llamacpp', serverUrl: 'http://127.0.0.1:5001' }, `${CHATML}\u0000`);
    assert.ok(chatTemplatesVersion() > before);
    const place = modelPlaceOf(llamaCpp(url));
    assert.deepEqual([place?.level, place?.id], [MODEL_LEVEL, 'ChatML']);
    const values = singlesOf(/** @type {import('./settings-cascade.js').Place} */ (place));
    assert.equal(values['instruct/input_sequence'], '<|im_start|>user');
    assert.ok(Object.keys(values).some(name => name.startsWith('context/')), 'context template too');
    assert.equal(modelPlaceOf(llamaCpp(url, 'other.gguf')), null, 'llama.cpp router: per model');
    assert.equal(modelPlaceOf(connectionOf({ 'connection/type': 'ollama', 'connection/url': url })), null);
    assert.equal(modelPlaceOf(connectionOf({ 'connection/type': 'ollama', 'connection/url': url })), null);
});

test('learnChatTemplate: asks /props once, again only when told', async () => {
    let asked = 0;
    const server = http.createServer((req, res) => {
        asked++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(req.url === '/props' ? { chat_template: CHATML } : {}));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
    const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
    const serverUrl = `http://127.0.0.1:${port}`;
    try {
        const directories = /** @type {any} */ ({ root: fs.mkdtempSync(path.join(testTmpdir(), 'model-templates-')) });
        await learnChatTemplate(directories, { type: 'koboldcpp', serverUrl });
        await learnChatTemplate(directories, { type: 'koboldcpp', serverUrl });
        assert.equal(asked, 1);
        await learnChatTemplate(directories, { type: 'koboldcpp', serverUrl }, { again: true });
        assert.equal(asked, 2);
        assert.equal(modelPlaceOf(connectionOf({ 'connection/type': 'kobold', 'connection/mode': 'text', 'connection/url': serverUrl }, () => true))?.id, 'ChatML');
        await learnChatTemplate(directories, { type: 'ollama', serverUrl });
        assert.equal(asked, 2, 'types without /props are not asked');
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});
