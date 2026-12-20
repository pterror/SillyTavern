import { afterEach, test } from 'bun:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { testTmpdir } from '../tests/util/temp-run-root.js';

import './fetch-patch.js';
import { chatTemplatesVersion, clearChatTemplateMemory, learnChatTemplate, modelPlaceOf, rememberChatTemplate, templateOfChatTemplate } from './model-templates.js';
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
