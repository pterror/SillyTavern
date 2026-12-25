import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, spyOn, test } from 'bun:test';

import { mockOutgoing } from '../tests/util/outgoing-mock.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';
import { TEXTGEN_TYPES } from './constants.js';

const MISTRAL_MODELS_URL = 'https://api.mistral.ai/v1/models';
const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

/** @type {{ url: string, authorization: string | undefined }[]} */
const mistralRequests = [];
/** @type {() => Response} */
let mistralReply;
await mockOutgoing(async (url, options, next) => {
    if (new URL(url).hostname === '127.0.0.1') return next(url, options);
    mistralRequests.push({ url: String(url), authorization: options?.headers?.Authorization });
    return mistralReply();
});

const { clearModelAliases, lookupModelAliases } = await import('./model-aliases.js');
const { resolveTokenizer, tokenizers } = await import('./tokenizer-resolve.js');
const { writeSecret, SECRET_KEYS } = await import('./endpoints/secrets.js');
const { writeSettingsKeys } = await import('./settings-store.js');
const engine = (await import('../engine/load.js')).loadEngine().binding;
(await import('./user-stores.js')).setStoreEngine(() => engine);

const root = fs.mkdtempSync(path.join(testTmpdir(), 'model-aliases-'));
const directories = /** @type {any} */ ({ root });
const secretId = writeSecret(directories, SECRET_KEYS.MISTRALAI, 'made-up-key');
const settingsContext = {};

/** @type {{ status: number, body: any }} */
let ollamaReply;
/** @type {any[]} */
const ollamaRequests = [];
const ollama = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
        ollamaRequests.push({ method: req.method, path: req.url, body: JSON.parse(raw) });
        res.statusCode = ollamaReply.status;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(ollamaReply.body));
    });
});
await new Promise(resolve => ollama.listen(0, '127.0.0.1', () => resolve(undefined)));
const ollamaUrl = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (ollama.address()).port}`;

let now = 0;
/** @type {import('bun:test').Mock<() => number>} */
let clock;

beforeEach(() => {
    clearModelAliases();
    mistralRequests.length = 0;
    ollamaRequests.length = 0;
    now = Math.floor(performance.now());
    clock = spyOn(performance, 'now').mockImplementation(() => now);
    writeSettingsKeys(directories, { main_api: 'openai', 'oai_settings.chat_completion_source': 'mistralai', 'oai_settings.secret_id': secretId });
});
afterEach(() => clock.mockRestore());
afterAll(async () => {
    await new Promise(resolve => ollama.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
});

/** @param {any[]} cards */
const mistralLists = (cards) => { mistralReply = () => Response.json({ data: cards }); };

/** @param {string} model */
async function resolveMistral(model) {
    const { kind, source } = await resolveTokenizer({ api: 'openai', source: 'mistralai', model }, { directories, settingsContext });
    return { kind, source };
}

/** @param {Record<string, string>} info fields of the GGUF's `general` section */
const ollamaShows = (info) => {
    ollamaReply = { status: 200, body: { model_info: Object.fromEntries(Object.entries(info).map(([key, value]) => [`general.${key}`, value])) } };
};

/** @param {string} model */
async function resolveOllama(model) {
    const { kind, source } = await resolveTokenizer({
        api: 'textgenerationwebui', type: TEXTGEN_TYPES.OLLAMA, url: ollamaUrl, model, tokenizerSetting: tokenizers.BEST_MATCH,
    }, { directories });
    return { kind, source };
}

const ESTIMATE = { kind: 'estimate', source: undefined };

test('Mistral: an alias resolves by the names listed for it, asked for with the connection\'s key', async () => {
    mistralLists([
        { id: 'mistral-large-2411', name: 'mistral-large-2411', aliases: ['mistral-large-latest'] },
        { id: 'mistral-small-2603', name: 'mistral-small-2603', aliases: ['mistral-small-latest'] },
    ]);
    assert.deepEqual(await resolveMistral('mistral-large-latest'), { kind: 'local', source: 'mistral-large-2411' });
    assert.deepEqual(await resolveMistral('mistral-small-latest'), { kind: 'local', source: 'nemo-tekken' });
    assert.deepEqual(await resolveMistral('mistral-unlisted'), ESTIMATE);
    assert.deepEqual(mistralRequests, [{ url: MISTRAL_MODELS_URL, authorization: 'Bearer made-up-key' }], 'one list for all');
});

test('Mistral: a name that says its tokenizer is not asked about', async () => {
    mistralLists([]);
    assert.deepEqual(await resolveMistral('mistral-large-2411'), { kind: 'local', source: 'mistral-large-2411' });
    assert.deepEqual(mistralRequests, []);
});

test('Mistral: a moved alias is followed once the list is an hour old', async () => {
    mistralLists([{ id: 'mistral-large-2411', aliases: ['mistral-large-latest'] }]);
    await resolveMistral('mistral-large-latest');
    mistralLists([{ id: 'mistral-large-2512', aliases: ['mistral-large-latest'] }]);
    now += HOUR_MS - 1;
    assert.deepEqual(await resolveMistral('mistral-large-latest'), { kind: 'local', source: 'mistral-large-2411' });
    now += 1;
    assert.deepEqual(await resolveMistral('mistral-large-latest'), { kind: 'local', source: 'nemo-tekken' });
    assert.equal(mistralRequests.length, 2);
});

test('Mistral: names that mean different tokenizers give an estimate', async () => {
    mistralLists([
        { id: 'mistral-large-2411', aliases: ['mistral-large-latest'] },
        { id: 'mistral-large-2512', aliases: ['mistral-large-latest'] },
    ]);
    assert.deepEqual(await resolveMistral('mistral-large-latest'), ESTIMATE);
});

test('Mistral: after a failed request, an estimate, and no new request for a minute', async () => {
    mistralReply = () => new Response('down', { status: 503 });
    assert.deepEqual(await resolveMistral('mistral-large-latest'), ESTIMATE);
    mistralLists([{ id: 'mistral-large-2411', aliases: ['mistral-large-latest'] }]);
    now += MINUTE_MS - 1;
    assert.deepEqual(await resolveMistral('mistral-large-latest'), ESTIMATE);
    assert.equal(mistralRequests.length, 1);
    now += 1;
    assert.deepEqual(await resolveMistral('mistral-large-latest'), { kind: 'local', source: 'mistral-large-2411' });
});

test('Mistral: without a key, or while the connection is to another service, nothing is asked', async () => {
    mistralLists([{ id: 'mistral-large-2411', aliases: ['mistral-large-latest'] }]);
    writeSettingsKeys(directories, { 'oai_settings.secret_id': 'no-such-secret' });
    assert.deepEqual(await resolveMistral('mistral-large-latest'), ESTIMATE);
    writeSettingsKeys(directories, { 'oai_settings.chat_completion_source': 'groq', 'oai_settings.secret_id': secretId });
    assert.deepEqual(await resolveMistral('mistral-large-latest'), ESTIMATE);
    assert.deepEqual(mistralRequests, []);
});

test('Ollama: a tag resolves by what its GGUF file says of itself', async () => {
    ollamaShows({ name: 'Qwen3 8B', basename: 'Qwen3', size_label: '8B' });
    assert.deepEqual(await resolveOllama('mychat:latest'), { kind: 'local', source: 'qwen3' });
    assert.deepEqual(ollamaRequests, [{ method: 'POST', path: '/api/show', body: { model: 'mychat:latest' } }]);
});

test('Ollama: the file\'s size completes a tag without one', async () => {
    ollamaShows({ size_label: '8B' });
    assert.deepEqual(await resolveOllama('llama3.1:latest'), { kind: 'local', source: 'llama3.1' });
});

test('Ollama: a tag that got another model is followed after a minute', async () => {
    ollamaShows({ name: 'Qwen3 8B' });
    await resolveOllama('mychat');
    ollamaShows({ name: 'Meta Llama 3.1 8B Instruct' });
    now += MINUTE_MS - 1;
    assert.deepEqual(await resolveOllama('mychat'), { kind: 'local', source: 'qwen3' });
    now += 1;
    assert.deepEqual(await resolveOllama('mychat'), { kind: 'local', source: 'llama3.1' });
});

test('Ollama: names that mean different tokenizers give an estimate', async () => {
    ollamaShows({ name: 'Qwen3 8B', size_label: '8B' });
    assert.deepEqual(await resolveOllama('llama3.1:latest'), ESTIMATE);
});

test('Ollama: a file that says nothing, or a failed request, gives an estimate', async () => {
    ollamaShows({});
    assert.deepEqual(await resolveOllama('mychat'), ESTIMATE);
    ollamaReply = { status: 404, body: { error: 'model not found' } };
    assert.deepEqual(await resolveOllama('missing'), ESTIMATE);
});

test('Ollama: a cloud model is not asked about', async () => {
    ollamaShows({ name: 'Qwen3 8B' });
    assert.deepEqual(await resolveOllama('mychat:cloud'), ESTIMATE);
    assert.deepEqual(ollamaRequests, []);
});

test('services without a lookup give no names', async () => {
    assert.deepEqual(await lookupModelAliases('some-model', { api: 'openai', source: 'groq' }, { directories, settingsContext }), []);
    assert.deepEqual(await lookupModelAliases('some-model', { api: 'textgenerationwebui', type: TEXTGEN_TYPES.OLLAMA }), [], 'no URL');
});
