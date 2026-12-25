import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spyOn } from 'bun:test';

import express from 'express';
import { testTmpdir } from '../tests/util/temp-run-root.js';
import { mockOutgoing } from '../tests/util/outgoing-mock.js';


const MODELS_URL = 'https://openrouter.ai/api/v1/models';

const LISTED = [
    { id: 'deepseek/deepseek-chat-v3.1', hugging_face_id: 'deepseek-ai/DeepSeek-V3.1' },
    { id: 'anthropic/claude-sonnet-4', hugging_face_id: '' },
    { id: 'openrouter/auto' },
    { id: 'google/gemma-4-31b-it:free', hugging_face_id: 'google/gemma-4-31B-it' },
];

/** @type {string[]} */
const requests = [];
/** @type {() => Response} */
let respond = () => new Response('not found', { status: 404, statusText: 'Not Found' });
await mockOutgoing(async (url, options, realFetch) => {
    if (String(url).startsWith('http://127.0.0.1:')) return realFetch(url, options);
    requests.push(String(url));
    if (String(url) !== MODELS_URL) {
        throw new Error(`unexpected request: ${url}`);
    }
    return respond();
});

const listReply = (data = LISTED) => () => new Response(JSON.stringify({ data }), { status: 200, headers: { 'Content-Type': 'application/json', 'X-ST-Session': 'none' } });

const {
    fetchOpenRouterModels, clearOpenRouterModels, lookupOpenRouterHuggingFaceId, rememberOpenRouterModels,
    OPENROUTER_MODELS_MAX_AGE_MS,
} = await import('./openrouter-models.js');

/**
 * @param {string} name
 * @param {() => Promise<void> | void} fn
 */
async function testCase(name, fn) {
    requests.length = 0;
    clearOpenRouterModels();
    respond = listReply();
    try {
        await fn();
        console.log(`ok - ${name}`);
    } catch (error) {
        console.log(`not ok - ${name}`);
        throw error;
    }
}

const noFetch = async () => {
    throw new Error('the list was fetched');
};

await testCase('fetchOpenRouterModels: reads data[] without a key', async () => {
    assert.deepEqual(await fetchOpenRouterModels(), LISTED);
    assert.deepEqual(requests, [MODELS_URL]);
    respond = () => new Response('down', { status: 503, statusText: 'Service Unavailable' });
    assert.equal(await fetchOpenRouterModels(), null);
    respond = () => new Response(JSON.stringify({ models: [] }), { status: 200 });
    assert.equal(await fetchOpenRouterModels(), null);
});

await testCase('lookup: one fetch, returns hugging_face_id per model', async () => {
    const [first, second] = await Promise.all([
        lookupOpenRouterHuggingFaceId('deepseek/deepseek-chat-v3.1'),
        lookupOpenRouterHuggingFaceId('anthropic/claude-sonnet-4'),
    ]);
    assert.deepEqual(first, { ok: true, huggingFaceId: 'deepseek-ai/DeepSeek-V3.1' });
    assert.deepEqual(second, { ok: true, huggingFaceId: null }, 'empty hugging_face_id is null');
    assert.deepEqual(await lookupOpenRouterHuggingFaceId('openrouter/auto'), { ok: true, huggingFaceId: null });
    assert.deepEqual(await lookupOpenRouterHuggingFaceId('some/unlisted-model'), { ok: true, huggingFaceId: null });
    assert.deepEqual(requests, [MODELS_URL], 'one fetch for all lookups');
});

await testCase('unlisted variant suffix: looked up without it', async () => {
    assert.deepEqual(await lookupOpenRouterHuggingFaceId('deepseek/deepseek-chat-v3.1:nitro'), { ok: true, huggingFaceId: 'deepseek-ai/DeepSeek-V3.1' });
    assert.deepEqual(await lookupOpenRouterHuggingFaceId('google/gemma-4-31b-it:free'), { ok: true, huggingFaceId: 'google/gemma-4-31B-it' });
});

await testCase('alias: gives its target and the target\'s hugging_face_id, and follows it when the list is fetched anew', async () => {
    const alias = '~deepseek/deepseek-latest';
    const listWith = slug => listReply([...LISTED, { id: alias, alias_target: { slug } }]);
    const realNow = Math.floor(performance.now());
    const clock = spyOn(performance, 'now').mockImplementation(() => realNow);
    try {
        respond = listWith('deepseek/deepseek-chat-v3.1');
        const first = { ok: true, huggingFaceId: 'deepseek-ai/DeepSeek-V3.1', aliasOf: 'deepseek/deepseek-chat-v3.1' };
        assert.deepEqual(await lookupOpenRouterHuggingFaceId(alias), first);
        assert.deepEqual(await lookupOpenRouterHuggingFaceId(`${alias}:nitro`), first, 'with a variant suffix');

        respond = listWith('anthropic/claude-sonnet-4');
        assert.deepEqual(await lookupOpenRouterHuggingFaceId(alias), first, 'the list is still remembered');
        clock.mockImplementation(() => realNow + OPENROUTER_MODELS_MAX_AGE_MS);
        assert.deepEqual(await lookupOpenRouterHuggingFaceId(alias), { ok: true, huggingFaceId: null, aliasOf: 'anthropic/claude-sonnet-4' });
    } finally {
        clock.mockRestore();
    }
});

await testCase('list refetched after an hour', async () => {
    // Integer ms: elapsed times from a fractional base aren't exact.
    const realNow = Math.floor(performance.now());
    const clock = spyOn(performance, 'now').mockImplementation(() => realNow);
    try {
        await lookupOpenRouterHuggingFaceId('deepseek/deepseek-chat-v3.1');
        clock.mockImplementation(() => realNow + OPENROUTER_MODELS_MAX_AGE_MS - 1);
        await lookupOpenRouterHuggingFaceId('deepseek/deepseek-chat-v3.1');
        assert.equal(requests.length, 1, 'not refetched within the hour');

        respond = listReply([{ id: 'deepseek/deepseek-chat-v3.1', hugging_face_id: 'deepseek-ai/DeepSeek-V3.1-Terminus' }]);
        clock.mockImplementation(() => realNow + OPENROUTER_MODELS_MAX_AGE_MS);
        assert.deepEqual(await lookupOpenRouterHuggingFaceId('deepseek/deepseek-chat-v3.1'), { ok: true, huggingFaceId: 'deepseek-ai/DeepSeek-V3.1-Terminus' });
        assert.equal(requests.length, 2, 'refetched after an hour');
    } finally {
        clock.mockRestore();
    }
});

await testCase('failed fetch: not ok, no retry for 60 s', async () => {
    const realNow = Math.floor(performance.now());
    const clock = spyOn(performance, 'now').mockImplementation(() => realNow);
    try {
        respond = () => new Response('down', { status: 503, statusText: 'Service Unavailable' });
        assert.deepEqual(await lookupOpenRouterHuggingFaceId('deepseek/deepseek-chat-v3.1'), { ok: false });
        respond = listReply();
        clock.mockImplementation(() => realNow + 59_999);
        assert.deepEqual(await lookupOpenRouterHuggingFaceId('deepseek/deepseek-chat-v3.1'), { ok: false });
        assert.equal(requests.length, 1, 'one request within 60 s');

        clock.mockImplementation(() => realNow + 60_000);
        assert.deepEqual(await lookupOpenRouterHuggingFaceId('deepseek/deepseek-chat-v3.1'), { ok: true, huggingFaceId: 'deepseek-ai/DeepSeek-V3.1' });
        assert.equal(requests.length, 2, 'fetched again after 60 s');
    } finally {
        clock.mockRestore();
    }
});

await testCase('network error: not ok', async () => {
    assert.deepEqual(await lookupOpenRouterHuggingFaceId('x', { fetchModels: async () => { throw new Error('ECONNREFUSED'); } }), { ok: false });
});

await testCase('stale list with failing refetch: not ok', async () => {
    const realNow = Math.floor(performance.now());
    const clock = spyOn(performance, 'now').mockImplementation(() => realNow);
    try {
        rememberOpenRouterModels(LISTED);
        clock.mockImplementation(() => realNow + OPENROUTER_MODELS_MAX_AGE_MS);
        assert.deepEqual(await lookupOpenRouterHuggingFaceId('deepseek/deepseek-chat-v3.1', { fetchModels: async () => null }), { ok: false });
    } finally {
        clock.mockRestore();
    }
});

const root = fs.mkdtempSync(path.join(testTmpdir(), 'st-openrouter-models-'));
globalThis.DATA_ROOT = root;
const directories = { root };
const { writeSecret, SECRET_KEYS } = await import('./endpoints/secrets.js');
const secretId = writeSecret(directories, SECRET_KEYS.OPENROUTER, 'sk-or-test');
// /status reads the connection from the user's stored settings.
{
    const engine = (await import('../engine/load.js')).loadEngine().binding;
    (await import('./user-stores.js')).setStoreEngine(() => engine);
}
const { writeSettingsKeys } = await import('./settings-store.js');
const { router: chatCompletionsRouter } = await import('./endpoints/backends/chat-completions.js');
const { router: textCompletionsRouter } = await import('./endpoints/backends/text-completions.js');

/**
 * @param {import('express').Router} router
 * @param {Record<string, unknown>} connection connection settings by upstream path
 */
async function postStatus(router, connection) {
    writeSettingsKeys(directories, connection);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        // @ts-ignore
        req.user = { directories };
        next();
    });
    app.use('/', router);
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    try {
        const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
        const reply = await fetch(`http://127.0.0.1:${port}/status`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-ST-Session': 'none' },
            body: '{}',
        });
        assert.equal(reply.status, 200);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
}

await testCase('chat completion OpenRouter /status refreshes the list', async () => {
    await postStatus(chatCompletionsRouter, { main_api: 'openai', 'oai_settings.chat_completion_source': 'openrouter', 'oai_settings.secret_id': secretId });
    assert.deepEqual(requests, [MODELS_URL]);
    assert.deepEqual(await lookupOpenRouterHuggingFaceId('deepseek/deepseek-chat-v3.1', { fetchModels: noFetch }), { ok: true, huggingFaceId: 'deepseek-ai/DeepSeek-V3.1' });
});

await testCase('text completion OpenRouter /status refreshes the list', async () => {
    await postStatus(textCompletionsRouter, { main_api: 'textgenerationwebui', 'textgenerationwebui_settings.type': 'openrouter', 'textgenerationwebui_settings.secret_id': secretId });
    assert.deepEqual(requests, [MODELS_URL]);
    assert.deepEqual(await lookupOpenRouterHuggingFaceId('deepseek/deepseek-chat-v3.1', { fetchModels: noFetch }), { ok: true, huggingFaceId: 'deepseek-ai/DeepSeek-V3.1' });
});

fs.rmSync(root, { recursive: true, force: true });
console.log('openrouter-models.test.js: all passed');
