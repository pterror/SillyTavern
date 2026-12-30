// The request body each sender builds from `reasoning_effort` off/min/auto, as
// src/chat-completion-generation-data.js `getReasoningEffort` hands it over.
import assert from 'node:assert/strict';
import http from 'node:http';

import express from 'express';
import { test } from 'bun:test';

import '../../fetch-patch.js';
import { mockOutgoing } from '../../../tests/util/outgoing-mock.js';
import { routerWithGenerate } from '../../../tests/util/router-with-generate.js';
import { streamAsSetting } from '../../../tests/util/stream-as-setting.js';

await mockOutgoing(async (url, opts, realFetch) => realFetch(url, opts));

const { generateChatCompletion } = await import('./chat-completions.js');
const router = routerWithGenerate(generateChatCompletion);
const { writeSecret, SECRET_KEYS } = await import('../secrets.js');
const { SESSION_HEADER } = await import('../../request-session.js');
const { convertedUser } = await import('../../../tests/converted-user.fixture.js');

const user = await convertedUser('st-reasoning-effort-request-test-');
const { directories } = user;
globalThis.DATA_ROOT = user.dataRoot;

const REPLIES = {
    claude: { content: [{ type: 'text', text: 'ok' }] },
    makersuite: { candidates: [{ content: { parts: [{ text: 'ok' }], role: 'model' } }] },
    openai: { choices: [{ message: { role: 'assistant', content: 'ok' } }] },
};

/**
 * Posts a legacy (no raw action) generate body and returns the JSON body the backend received.
 * @param {Record<string, any>} body
 * @param {keyof typeof REPLIES} reply
 */
async function sentBody(body, reply = 'openai') {
    /** @type {any} */
    let received = null;
    const backend = http.createServer((req, res) => {
        let text = '';
        req.on('data', chunk => { text += chunk; });
        req.on('end', () => {
            if (req.method === 'POST') received = JSON.parse(text);
            res.writeHead(req.method === 'POST' ? 200 : 404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(REPLIES[reply]));
        });
    });
    await new Promise(resolve => backend.listen(0, '127.0.0.1', () => resolve(undefined)));
    const backendUrl = `http://127.0.0.1:${/** @type {any} */ (backend.address()).port}`;

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        req.user = { directories, profile: { handle: 'u' } };
        req.headers[SESSION_HEADER.toLowerCase()] = 'none';
        next();
    });
    app.use(streamAsSetting());
    app.use('/', router);
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    try {
        const proxied = body.chat_completion_source === 'custom'
            ? { custom_url: backendUrl }
            : { reverse_proxy: backendUrl, secret_id: writeSecret(directories, SECRET_KEYS.PROXY, 'test-proxy-password') };
        const res = await fetch(`http://127.0.0.1:${/** @type {any} */ (server.address()).port}/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], max_tokens: 300, stream: false, ...proxied, ...body }),
        });
        assert.equal(res.status, 200, await res.clone().text());
        await res.text();
        return received;
    } finally {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
        backend.closeAllConnections?.();
        await new Promise(resolve => backend.close(resolve));
    }
}

test('custom: off sends chat_template_kwargs, other levels reasoning_effort', async () => {
    const off = await sentBody({ chat_completion_source: 'custom', model: 'gemma-4', reasoning_effort: 'off' });
    assert.deepEqual(off.chat_template_kwargs, { enable_thinking: false });
    assert.equal(off.reasoning_effort, undefined);

    const min = await sentBody({ chat_completion_source: 'custom', model: 'gemma-4', reasoning_effort: 'low' });
    assert.equal(min.reasoning_effort, 'low', 'min arrives as low');
    assert.equal(min.chat_template_kwargs, undefined);

    const auto = await sentBody({ chat_completion_source: 'custom', model: 'gemma-4' });
    assert.equal(auto.reasoning_effort, undefined);
    assert.equal(auto.chat_template_kwargs, undefined);

    const openAiModel = await sentBody({ chat_completion_source: 'custom', model: 'gpt-5', reasoning_effort: 'min' });
    assert.equal(openAiModel.reasoning_effort, 'minimal', 'OpenAI model names keep the OpenAI mapping');

    const userFields = await sentBody({
        chat_completion_source: 'custom', model: 'gemma-4', reasoning_effort: 'off',
        custom_include_body: 'chat_template_kwargs:\n  enable_thinking: true\n',
    });
    assert.deepEqual(userFields.chat_template_kwargs, { enable_thinking: true }, 'extra request fields win');
});

test('openai: the effort generation data resolved', async () => {
    const off = await sentBody({ chat_completion_source: 'openai', model: 'gpt-5.1', reasoning_effort: 'none' });
    assert.equal(off.reasoning_effort, 'none');
    const min = await sentBody({ chat_completion_source: 'openai', model: 'gpt-5', reasoning_effort: 'min' });
    assert.equal(min.reasoning_effort, 'minimal');
    const auto = await sentBody({ chat_completion_source: 'openai', model: 'gpt-5.1' });
    assert.equal(auto.reasoning_effort, undefined);
});

test('claude: off disables thinking where the model allows it', async () => {
    const claude = (model, reasoning_effort) => sentBody({ chat_completion_source: 'claude', model, reasoning_effort, include_reasoning: true }, 'claude');

    assert.deepEqual((await claude('claude-sonnet-4-5', 'off')).thinking, { type: 'disabled' });
    assert.deepEqual((await claude('claude-opus-5', 'off')).thinking, { type: 'disabled' });
    assert.deepEqual((await claude('claude-sonnet-5-5', 'off')).thinking, { type: 'between_tools' });
    const alwaysThinks = await claude('claude-opus-5-5', 'off');
    assert.equal(alwaysThinks.thinking?.type, 'adaptive', 'Opus 5.5 can\'t stop: lowest effort');
    assert.equal(alwaysThinks.output_config?.effort, 'low');

    const min = await claude('claude-sonnet-4-5', 'min');
    assert.deepEqual(min.thinking, { type: 'enabled', budget_tokens: 1024 });
    const auto = await claude('claude-sonnet-4-5', 'auto');
    assert.equal(auto.thinking, undefined);
});

test('google: off is a zero budget where the model allows it, else the lowest', async () => {
    const google = async (model, reasoning_effort) =>
        (await sentBody({ chat_completion_source: 'makersuite', model, reasoning_effort, include_reasoning: true }, 'makersuite')).generationConfig.thinkingConfig;

    assert.equal((await google('gemini-2.5-flash', 'off')).thinkingBudget, 0);
    assert.equal((await google('gemini-2.5-pro', 'off')).thinkingBudget, 128, '2.5 Pro can\'t stop: lowest budget');
    assert.equal((await google('gemini-2.5-flash', 'min')).thinkingBudget, 0);
    assert.equal((await google('gemini-2.5-flash', 'auto')).thinkingBudget, -1);
    for (const newer of ['gemini-4-carbon', 'gemini-7-unheard-of']) {
        assert.deepEqual(await google(newer, 'off'), { includeThoughts: true, thinkingLevel: 'low' });
        assert.deepEqual(await google(newer, 'auto'), { includeThoughts: true });
    }
});

test('deepseek: off disables thinking', async () => {
    const off = await sentBody({ chat_completion_source: 'deepseek', model: 'deepseek-flash', reasoning_effort: 'off', include_reasoning: true });
    assert.deepEqual(off.thinking, { type: 'disabled' });
    assert.equal(off.reasoning_effort, undefined);
    const low = await sentBody({ chat_completion_source: 'deepseek', model: 'deepseek-flash', reasoning_effort: 'low', include_reasoning: true });
    assert.deepEqual(low.thinking, { type: 'enabled' });
    assert.equal(low.reasoning_effort, 'low');
});
