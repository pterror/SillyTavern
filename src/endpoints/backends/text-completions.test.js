import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import express from 'express';

import { write as writeCard } from '../../character-card-parser.js';
import { contextWithStoryPrompts } from '../../settings-model/story-string.js';
import { streamAsSetting } from '../../../tests/util/stream-as-setting.js';
import { routerWithGenerate } from '../../../tests/util/router-with-generate.js';
import { test } from 'bun:test';
import { mockOutgoing } from '../../../tests/util/outgoing-mock.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** @type {string|null} */
let openRouterFakeBackendUrl = null;
{
    await mockOutgoing(async (url, opts, realFetch) => {
        const target = new URL(url);
        if (openRouterFakeBackendUrl && target.origin === 'https://openrouter.ai') {
            return realFetch(new URL(target.pathname + target.search, openRouterFakeBackendUrl), opts);
        }
        return realFetch(url, opts);
    });
}

const { router: textCompletionsRouter, generateTextCompletion, buildRawActionTextCompletionRequest } = await import('./text-completions.js');
const router = routerWithGenerate(textCompletionsRouter, generateTextCompletion);
const { writeAllSettings } = await import('../../settings-store.js');
const { importWorldInfoFromRaw } = await import('../worldinfo.js');
const { writeSecret, deleteSecret, SECRET_KEYS } = await import('../secrets.js');
const { writeBack } = await import('../../token-count-store.js');
const { CompactStreamDecoder } = await import('../../../public/scripts/llamacpp-compact-stream.js');
const { SentencePieceProcessor } = await import('@agnai/sentencepiece-js');

const sentencepieceEncodes = [];
{
    const load = SentencePieceProcessor.prototype.load;
    SentencePieceProcessor.prototype.load = async function (modelPath, ...rest) {
        this.modelPathForTest = String(modelPath);
        return load.call(this, modelPath, ...rest);
    };
    const encodeIds = SentencePieceProcessor.prototype.encodeIds;
    SentencePieceProcessor.prototype.encodeIds = function (...args) {
        sentencepieceEncodes.push(this.modelPathForTest);
        return encodeIds.apply(this, args);
    };
}
const llamaEncodes = () => sentencepieceEncodes.filter(file => /[\\/]llama\.model$/.test(file ?? ''));

const { SESSION_HEADER } = await import('../../request-session.js');
const { convertedUser, writeLibraryCard, saveBranch, loadBranch, sessionAt, chatContextOf, seedMessages, treeOf, editMessage } = await import('../../../tests/converted-user.fixture.js');

const user = await convertedUser('st-text-completions-raw-action-test-');
const { directories } = user;
globalThis.DATA_ROOT = user.dataRoot;

const { newSessionKey } = await import('../../chat-engine.js');

/**
 * @param {string} avatar
 * @param {unknown} nodeId
 */
async function chatOf(avatar, nodeId) {
    return chatContextOf(user.store, { avatar }, (await sessionAt(user.store, nodeId)) ?? newSessionKey());
}

/**
 * @param {string} avatar
 * @param {string | null} after
 * @param {Record<string, any>[]} contents
 */
async function appendThrough(avatar, after, contents) {
    const session = (await sessionAt(user.store, after)) ?? newSessionKey();
    return { ok: true, node_ids: await seedMessages(user.store, { avatar }, after, contents, { session }) };
}

const baseImage = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'public', 'img', 'ai4.png'));

async function writeCharacter(avatar, overrides = {}) {
    const name = overrides.name ?? avatar.replace(/\.png$/, '');
    const card = {
        spec: 'chara_card_v2',
        spec_version: '2.0',
        name,
        description: '',
        personality: '',
        scenario: '',
        first_mes: '',
        mes_example: '',
        avatar,
        data: {
            name,
            description: '',
            personality: '',
            scenario: '',
            first_mes: '',
            mes_example: '',
            system_prompt: '',
            post_history_instructions: '',
            character_version: '',
            creator_notes: '',
            alternate_greetings: [],
            extensions: {},
        },
        ...overrides,
    };
    const cardJson = JSON.stringify(card);
    const buffer = writeCard(baseImage, cardJson);
    await writeLibraryCard(user, avatar, cardJson, buffer);
    return avatar;
}

function buildSettingsFixture() {
    return {
        main_api: 'textgenerationwebui',
        username: 'Tester',
        amount_gen: 100,
        max_context: 4096,
        power_user: {
            tokenizer: undefined,
            instruct: { enabled: false },
            context: {},
            reasoning: {},
            sysprompt: {},
        },
        world_info: { globalSelect: [], charLore: [] },
        world_info_settings: {},
        textgenerationwebui_settings: {
            type: 'generic',
            generic_model: 'test-model-7b',
            temp: 0.9,
        },
        extension_settings: { note: {}, cfg: {} },
    };
}

const fakeTokenizerOptions = {
    encodeLocal: async (_key, text) => Array.from(String(text ?? '')).map(ch => ch.codePointAt(0)),
};

async function run() {
    writeAllSettings(directories, buildSettingsFixture());
    const avatar = await writeCharacter('Rex.png', {
        name: 'Rex',
        description: 'Rex is a {{char}}.',
        data: { name: 'Rex', description: 'Rex is a {{char}}.', first_mes: 'Hi, I am Rex.' },
    });

    const ownerId = avatar;
    const branchName = 'main-chat';
    await saveBranch(user.store, { avatar: ownerId }, branchName, [
        { chat_metadata: {} },
        { name: 'Rex', is_user: false, mes: 'Hello there, traveler.', send_date: 1, extra: {} },
        { name: 'Tester', is_user: true, mes: 'Hi Rex, nice to meet you.', send_date: 2, extra: {} },
        { name: 'Rex', is_user: false, mes: 'Likewise!', send_date: 3, extra: {} },
    ]);
    const mainBranchInfo = await loadBranch(user.store, { avatar: ownerId }, branchName);
    const mainLeafId = mainBranchInfo.branch.leaf_id;

    const built = await buildRawActionTextCompletionRequest(directories, {
        characterAvatar: avatar, chat: await chatOf(avatar, mainLeafId), nodeId: mainLeafId,
        type: 'normal', userMessageText: 'What happens next, Rex?',
        tokenizerOptions: fakeTokenizerOptions,
    });

    assert.equal(built.backend.type, 'generic', 'backend from resolveTextGenBackend()');
    assert.equal(built.backend.model, 'test-model-7b');
    assert.equal(built.name1, 'Tester', 'name1 is the settings username');
    assert.ok(built.anchorNodeId, 'anchorNodeId is the branch leaf');

    const branchBeforeAppend = await loadBranch(user.store, { avatar: ownerId }, branchName);
    assert.equal(built.anchorNodeId, branchBeforeAppend.branch.leaf_id, 'anchorNodeId is node_id leaf_id');
    assert.equal(built.anchorNodeId, mainLeafId, 'anchorNodeId is node_id');

    assert.ok(built.params && typeof built.params === 'object', 'params is an object');
    assert.equal(built.params.model, 'test-model-7b', 'params.model is the resolved backend model');
    assert.equal(typeof built.params.prompt, 'string');
    assert.ok(built.params.prompt.includes('Hello there, traveler.'), 'chat history in prompt');
    assert.ok(built.params.prompt.includes('What happens next, Rex?'), 'user_message in prompt');

    const appendResult = await appendThrough(ownerId, built.anchorNodeId, [
        { name: built.name1, is_user: true, mes: 'What happens next, Rex?', extra: {}, send_date: Date.now() },
    ]);
    assert.equal(appendResult.ok, true, 'appendMessages() accepts anchorNodeId');
    const branchAfterAppend = await loadBranch(user.store, { avatar: ownerId }, branchName);
    assert.equal(branchAfterAppend.messages.length, 4, 'user message on branch');
    assert.equal(branchAfterAppend.messages[3].mes, 'What happens next, Rex?');

    const continued = await buildRawActionTextCompletionRequest(directories, {
        characterAvatar: avatar, chat: await chatOf(avatar, branchAfterAppend.branch.leaf_id), nodeId: branchAfterAppend.branch.leaf_id, type: 'continue', isContinue: true,
        tokenizerOptions: fakeTokenizerOptions,
    });
    assert.ok(continued.params.prompt.includes('Likewise!'), 'continue: no message appended');
    assert.equal(continued.anchorNodeId, branchAfterAppend.branch.leaf_id, 'continue: anchor is leaf');
    assert.equal(continued.anchorContent?.mes, 'What happens next, Rex?', 'continue: anchorContent is the leaf text (is_continue oldText)');

    const quietLeafId = branchAfterAppend.branch.leaf_id;
    const quiet = await buildRawActionTextCompletionRequest(directories, {
        characterAvatar: avatar, chat: await chatOf(avatar, quietLeafId), nodeId: quietLeafId, type: 'quiet',
        quiet: { quietPrompt: 'Summarize the scene in one line.' },
        tokenizerOptions: fakeTokenizerOptions,
    });
    assert.ok(quiet.params.prompt.endsWith('What happens next, Rex?\nSummarize the scene in one line.'), 'quiet prompt at end');
    const impersonated = await buildRawActionTextCompletionRequest(directories, {
        characterAvatar: avatar, chat: await chatOf(avatar, quietLeafId), nodeId: quietLeafId, type: 'impersonate', isImpersonate: true,
        quiet: { quietPrompt: 'Tester waves.', quietToLoud: true },
        tokenizerOptions: fakeTokenizerOptions,
    });
    assert.match(impersonated.params.prompt, /\nTester waves\.\nTester:$/, 'impersonate prompt before name1 line');

    await assert.rejects(
        async () => buildRawActionTextCompletionRequest(directories, {
            characterAvatar: 'NoSuchCharacter.png', chat: await chatOf(avatar, mainLeafId), nodeId: mainLeafId,
            tokenizerOptions: fakeTokenizerOptions,
        }),
        /Character not found/,
    );

    await assert.rejects(
        async () => buildRawActionTextCompletionRequest(directories, {
            characterAvatar: avatar, chat: await chatOf(avatar, 'no-such-node-id'), nodeId: 'no-such-node-id',
            tokenizerOptions: fakeTokenizerOptions,
        }),
        /Chat node not found/,
    );

    await assert.rejects(
        async () => buildRawActionTextCompletionRequest(directories, {
            characterAvatar: avatar, chat: await chatOf(avatar, undefined),
            tokenizerOptions: fakeTokenizerOptions,
        }),
        /node_id is required \(pass null explicitly for a brand-new, empty conversation\)/,
    );

    await assert.rejects(
        async () => buildRawActionTextCompletionRequest(directories, {
            characterAvatar: avatar, chat: await chatOf(avatar, null), nodeId: null,
            tokenizerOptions: fakeTokenizerOptions,
        }),
        /node_id is required: this chat is not at its start/,
    );

    const freshAvatar = await writeCharacter('Fresh.png', {
        name: 'Fresh',
        description: 'Fresh is a brand-new character with no chat history yet.',
        data: { name: 'Fresh', description: 'Fresh is a brand-new character with no chat history yet.', first_mes: 'Hello, this is Fresh.' },
    });
    const builtFresh = await buildRawActionTextCompletionRequest(directories, {
        characterAvatar: freshAvatar, chat: await chatOf(freshAvatar, null), nodeId: null,
        type: 'normal', userMessageText: 'Hi Fresh, this is our first message ever.',
        tokenizerOptions: fakeTokenizerOptions,
    });
    assert.equal(builtFresh.anchorNodeId, null, 'empty conversation: anchor is tree root');
    assert.ok(!builtFresh.params.prompt.includes('Hello there, traveler.'), 'empty history: no other character history in prompt');
    assert.ok(builtFresh.params.prompt.includes('Hi Fresh, this is our first message ever.'), 'empty history: user_message in prompt');
    const freshAppendResult = await appendThrough(freshAvatar, builtFresh.anchorNodeId, [
        { name: builtFresh.name1, is_user: true, mes: 'Hi Fresh, this is our first message ever.', extra: {}, send_date: Date.now() },
    ]);
    assert.equal(freshAppendResult.ok, true, 'empty conversation: anchor is appendable');

    await assert.rejects(
        () => buildRawActionTextCompletionRequest(directories, {
            nodeId: mainLeafId,
            tokenizerOptions: fakeTokenizerOptions,
        }),
        /character_avatar or group_id is required/,
    );

    async function startFakeBackend(handler) {
        const server = http.createServer((req, res) => {
            let body = '';
            req.on('data', chunk => { body += chunk; });
            req.on('end', () => handler(req, res, body));
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        return { server, url: `http://127.0.0.1:${server.address().port}` };
    }

    function buildTestApp() {
        const app = express();
        app.use(express.json());
        app.use((req, _res, next) => {
            req.user = { directories, profile: { handle: 'u' } };
            if (req.get(SESSION_HEADER)) return next();
            sessionAt(user.store, req.body?.node_id).then(session => {
                req.headers[SESSION_HEADER.toLowerCase()] = session ?? 'none';
                next();
            }, next);
        });
        app.use(streamAsSetting());
        app.use('/', router);
        return app;
    }

    async function postGenerate(app, body) {
        const server = app.listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        const port = server.address().port;
        try {
            const res = await fetch(`http://127.0.0.1:${port}/generate`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            const data = await res.json();
            return { status: res.status, data };
        } finally {
            server.closeAllConnections?.();
            await new Promise(resolve => server.close(resolve));
        }
    }

    function pointBackendAt(url) {
        const settings = buildSettingsFixture();
        settings.textgenerationwebui_settings.server_urls = { generic: url };
        writeAllSettings(directories, settings);
    }

    function pointOllamaBackendAt(url) {
        const settings = buildSettingsFixture();
        settings.textgenerationwebui_settings.type = 'ollama';
        settings.textgenerationwebui_settings.ollama_model = 'test-ollama-model';
        settings.textgenerationwebui_settings.server_urls = { ollama: url };
        writeAllSettings(directories, settings);
    }

    function pointLlamaCppBackendAt(url) {
        const settings = buildSettingsFixture();
        settings.textgenerationwebui_settings.type = 'llamacpp';
        settings.textgenerationwebui_settings.server_urls = { llamacpp: url };
        writeAllSettings(directories, settings);
    }

    async function waitFor(check, { timeoutMs = 2000, intervalMs = 10 } = {}) {
        const deadline = Date.now() + timeoutMs;
        for (; ;) {
            const result = await check();
            if (result) return result;
            if (Date.now() > deadline) {
                throw new Error('waitFor() timed out waiting for condition to become true');
            }
            await new Promise(resolve => setTimeout(resolve, intervalMs));
        }
    }

    async function startFakeSseBackend(textChunks) {
        const sseBody = textChunks.map(text => `data: ${JSON.stringify({ choices: [{ text }] })}\n\n`).join('') + 'data: [DONE]\n\n';
        return { ...await startFakeBackend((_req, res) => {
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            res.end(sseBody);
        }), expectedBody: sseBody };
    }

    async function startFakeSseBackendPaced(chunks, delayMs = 3) {
        return await startFakeBackend((_req, res) => {
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            (async () => {
                for (const { text, reasoning } of chunks) {
                    const choice = { text };
                    if (reasoning) choice.reasoning = reasoning;
                    res.write(`data: ${JSON.stringify({ choices: [choice] })}\n\n`);
                    await new Promise(resolve => setTimeout(resolve, delayMs));
                }
                res.end('data: [DONE]\n\n');
            })();
        });
    }

    async function postGenerateStreamBytes(app, body) {
        const server = app.listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        const port = server.address().port;
        try {
            const res = await fetch(`http://127.0.0.1:${port}/generate`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            const bytes = Buffer.from(await res.arrayBuffer());
            return { status: res.status, headers: res.headers, bytes };
        } finally {
            server.closeAllConnections?.();
            await new Promise(resolve => server.close(resolve));
        }
    }

    function decodeCompactStream(bytes) {
        const decoder = new CompactStreamDecoder();
        const events = [...decoder.push(new Uint8Array(bytes)), ...decoder.flush()];
        let text = '';
        let reasoning = '';
        const swipes = [];
        let currentIndex = 0;
        let assistantNodeId = null;
        let itemization = null;
        const warnings = [];
        for (const event of events) {
            if ('index' in event) {
                currentIndex = event.index;
            } else if ('reasoning' in event) {
                reasoning += event.reasoning;
            } else if (typeof event.control?.reply?.node_id === 'string') {
                assistantNodeId = event.control.reply.node_id;
            } else if ('control' in event && event.control?.itemization) {
                itemization = event.control.itemization;
            } else if ('control' in event && event.control?.warnings) {
                warnings.push(...event.control.warnings);
            } else if ('content' in event) {
                if (currentIndex > 0) {
                    const swipeIndex = currentIndex - 1;
                    swipes[swipeIndex] = (swipes[swipeIndex] || '') + event.content;
                } else {
                    text += event.content;
                }
            }
        }
        return { text, reasoning, swipes, assistantNodeId, itemization, warnings };
    }

    {
        const fakeBackend = await startFakeBackend((_req, res) => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ choices: [{ text: 'Rex says hello back.' }] }));
        });
        pointBackendAt(fakeBackend.url);

        const branchBefore = await loadBranch(user.store, { avatar: ownerId }, branchName);
        const messageCountBefore = branchBefore.messages.length;

        const app = buildTestApp();
        const { status, data } = await postGenerate(app, {
            owner_id: ownerId, character_avatar: avatar, node_id: branchBefore.branch.leaf_id,
            type: 'normal', user_message: { is_user: true, name: 'User', mes: 'One more time, Rex?' }, stream: false,
        });
        fakeBackend.server.close();

        assert.equal(status, 200, 'response forwarded');
        assert.equal(data.choices?.[0]?.text, 'Rex says hello back.', 'response body unchanged');
        assert.equal(typeof data.reply?.node_id, 'string', 'response names the node persistAssistantReply() wrote');

        const branchAfter = await loadBranch(user.store, { avatar: ownerId }, branchName);
        assert.equal(branchAfter.messages.length, messageCountBefore + 2, 'user message and reply appended');
        const [userMsg, assistantMsg] = branchAfter.messages.slice(-2);
        assert.equal(userMsg.mes, 'One more time, Rex?');
        assert.equal(userMsg.is_user, true);
        assert.equal(assistantMsg.mes, 'Rex says hello back.', 'reply text from data.choices[0].text');
        assert.equal(assistantMsg.is_user, false);
        assert.equal(assistantMsg.name, 'Rex', 'reply name is name2');
    }

    {
        const fakeBackend = await startFakeBackend((_req, res) => {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'backend exploded' }));
        });
        pointBackendAt(fakeBackend.url);

        const branchBefore = await loadBranch(user.store, { avatar: ownerId }, branchName);
        const messageCountBefore = branchBefore.messages.length;

        const app = buildTestApp();
        const { status } = await postGenerate(app, {
            owner_id: ownerId, character_avatar: avatar, node_id: branchBefore.branch.leaf_id,
            type: 'normal', user_message: { is_user: true, name: 'User', mes: 'Are you there, Rex?' }, stream: false,
        });
        fakeBackend.server.close();

        assert.equal(status, 200, 'backend error: error body, no throw');

        const branchAfter = await loadBranch(user.store, { avatar: ownerId }, branchName);
        assert.equal(branchAfter.messages.length, messageCountBefore + 1, 'failed generation: only user message appended');
        assert.equal(branchAfter.messages[branchAfter.messages.length - 1].mes, 'Are you there, Rex?');
        assert.equal(branchAfter.messages[branchAfter.messages.length - 1].is_user, true);
    }

    const nonStreamReplyFailures = [];
    async function nonStreamReplyCase(name, fn) {
        try {
            await fn();
            console.log(`  pass: ${name}`);
        } catch (error) {
            nonStreamReplyFailures.push(name);
            console.log(`  FAIL: ${name}: ${error.message}`);
        }
    }

    /**
     * @param {string} chatName
     * @param {string} replyText
     */
    async function assertNonStreamSendStored(chatName, replyText) {
        await saveBranch(user.store, { avatar: ownerId }, chatName, [
            { chat_metadata: {} },
            { name: 'Rex', is_user: false, mes: `Hello there, ${chatName}.`, send_date: 1, extra: {} },
        ]);
        const branchBefore = await loadBranch(user.store, { avatar: ownerId }, chatName);

        const { status, data } = await postGenerate(buildTestApp(), {
            owner_id: ownerId, character_avatar: avatar, node_id: branchBefore.branch.leaf_id,
            type: 'normal', user_message: { is_user: true, name: 'User', mes: `Question for ${chatName}?` }, stream: false,
        });

        assert.equal(status, 200);
        assert.ok(JSON.stringify(data).includes(replyText), `backend reply in response: ${JSON.stringify(data)}`);
        const branchAfter = await loadBranch(user.store, { avatar: ownerId }, chatName);
        assert.deepEqual(
            branchAfter.messages.slice(branchBefore.messages.length).map(m => ({ is_user: m.is_user, mes: m.mes })),
            [{ is_user: true, mes: `Question for ${chatName}?` }, { is_user: false, mes: replyText }],
            'user message and reply stored before response',
        );
        assert.equal(data.reply?.node_id, branchAfter.branch.leaf_id, 'response names reply node');
        return data;
    }

    await nonStreamReplyCase('llama.cpp non-streaming: `content` stored, node in response', async () => {
        const backend = await startFakeBackend((req, res, body) => {
            const json = (value) => {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(value));
            };
            const route = (req.url ?? '').split('?')[0];
            if (route === '/props') return json({ model_path: '/models/nonstream.gguf', build_info: 'b-nonstream', default_generation_settings: { n_ctx: 8192 } });
            if (route === '/tokenize') return json({ tokens: String(JSON.parse(body || '{}').content ?? '').split(/(?=\s)/).filter(Boolean).map((_, i) => i) });
            if (route === '/completion') return json({ content: 'Rex answers through llama.cpp.', completion_probabilities: [{ content: 'Rex', top_logprobs: [{ token: 'Rex', logprob: 0 }] }] });
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end('{}');
        });
        pointLlamaCppBackendAt(backend.url);
        try {
            const data = await assertNonStreamSendStored('nonstream-llamacpp-chat', 'Rex answers through llama.cpp.');
            assert.deepEqual(data.generated?.logprobs, [{ token: 'Rex', topLogprobs: [['Rex', 1]] }], 'llama.cpp token candidates parsed');
        } finally {
            backend.server.close();
            writeAllSettings(directories, buildSettingsFixture());
        }
    });

    {
        await nonStreamReplyCase('OpenRouter text non-streaming: `choices[0].message.content` stored, node in response', async () => {
            const backend = await startFakeBackend((req, res) => {
                const json = (value) => {
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify(value));
                };
                const route = (req.url ?? '').split('?')[0];
                if (route === '/api/v1/models') return json({ data: [] });
                if (route === '/api/v1/chat/completions') return json({ choices: [{ message: { role: 'assistant', content: 'Rex answers through OpenRouter.' } }] });
                res.writeHead(404, { 'Content-Type': 'application/json' });
                res.end('{}');
            });
            const settings = buildSettingsFixture();
            settings.textgenerationwebui_settings.type = 'openrouter';
            settings.textgenerationwebui_settings.openrouter_model = 'test/openrouter-model';
            writeAllSettings(directories, settings);
            openRouterFakeBackendUrl = backend.url;
            try {
                await assertNonStreamSendStored('nonstream-openrouter-chat', 'Rex answers through OpenRouter.');
            } finally {
                openRouterFakeBackendUrl = null;
                backend.server.close();
                writeAllSettings(directories, buildSettingsFixture());
            }
        });
    }

    await nonStreamReplyCase('llama.cpp non-streaming, unreadable reply: warning, keys logged, content not', async () => {
        const backend = await startFakeBackend((req, res, body) => {
            const json = (value) => {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(value));
            };
            const route = (req.url ?? '').split('?')[0];
            if (route === '/props') return json({ model_path: '/models/nonstream.gguf', build_info: 'b-nonstream', default_generation_settings: { n_ctx: 8192 } });
            if (route === '/tokenize') return json({ tokens: String(JSON.parse(body || '{}').content ?? '').split(/(?=\s)/).filter(Boolean).map((_, i) => i) });
            if (route === '/completion') return json({ unexpected_field: 'Secret unreadable reply.' });
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end('{}');
        });
        pointLlamaCppBackendAt(backend.url);
        const chatName = 'nonstream-unreadable-chat';
        await saveBranch(user.store, { avatar: ownerId }, chatName, [
            { chat_metadata: {} },
            { name: 'Rex', is_user: false, mes: `Hello there, ${chatName}.`, send_date: 1, extra: {} },
        ]);
        const branchBefore = await loadBranch(user.store, { avatar: ownerId }, chatName);
        const logged = [];
        const realWarn = console.warn;
        console.warn = (...args) => { logged.push(args.map(String).join(' ')); };
        let reply;
        try {
            reply = await postGenerate(buildTestApp(), {
                owner_id: ownerId, character_avatar: avatar, node_id: branchBefore.branch.leaf_id,
                type: 'normal', user_message: { is_user: true, name: 'User', mes: `Question for ${chatName}?` }, stream: false,
            });
        } finally {
            console.warn = realWarn;
            backend.server.close();
            writeAllSettings(directories, buildSettingsFixture());
        }

        const { status, data } = reply;
        assert.equal(status, 200);
        assert.equal(data.unexpected_field, 'Secret unreadable reply.', 'response forwarded unchanged');
        assert.equal(data.reply?.node_id, undefined, 'nothing stored: no node');
        assert.deepEqual(
            data.warnings?.filter(w => w.kind === 'unreadable-reply').map(w => w.message),
            ['The reply came back in a format SillyTavern can\'t read, so it wasn\'t saved.'],
            'unreadable-reply warning in response',
        );
        const keyLines = logged.filter(line => line.includes('unexpected_field'));
        assert.equal(keyLines.length, 1, `response keys logged once: ${JSON.stringify(logged)}`);
        assert.equal(logged.some(line => line.includes('Secret unreadable reply.')), false, 'response content not logged');
        const branchAfter = await loadBranch(user.store, { avatar: ownerId }, chatName);
        assert.deepEqual(
            branchAfter.messages.slice(branchBefore.messages.length).map(m => ({ is_user: m.is_user, mes: m.mes })),
            [{ is_user: true, mes: `Question for ${chatName}?` }],
        );
    });

    assert.deepEqual(nonStreamReplyFailures, [], 'non-streaming reply storage cases');

    const storedRefFailures = [];
    /**
     * @param {string} name
     * @param {{ stream: boolean, point: (url: string) => void, handler: (req: any, res: any, body: string) => void }} options
     */
    async function storedRefCase(name, { stream, point, handler }) {
        const chatName = `stored-ref-${name.replace(/\W+/g, '-')}`;
        const backend = await startFakeBackend(handler);
        point(backend.url);
        try {
            await saveBranch(user.store, { avatar: ownerId }, chatName, [
                { chat_metadata: {} },
                { name: 'Rex', is_user: false, mes: `Hello there, ${chatName}.`, send_date: 1, extra: {} },
            ]);
            const branchBefore = await loadBranch(user.store, { avatar: ownerId }, chatName);
            const ref = `ref-${chatName}`;
            const body = {
                owner_id: ownerId, character_avatar: avatar, node_id: branchBefore.branch.leaf_id,
                type: 'normal', user_message: { is_user: true, name: 'User', mes: `Question for ${chatName}?` }, user_message_ref: ref, stream,
            };
            let stored;
            if (stream) {
                const { bytes } = await postGenerateStreamBytes(buildTestApp(), body);
                const decoder = new CompactStreamDecoder();
                const events = [...decoder.push(new Uint8Array(bytes)), ...decoder.flush()];
                assert.ok('control' in events[0] && events[0].control.stored, `first frame is stored control frame: ${JSON.stringify(events[0])}`);
                stored = events[0].control.stored;
            } else {
                const { data } = await postGenerate(buildTestApp(), body);
                stored = data.stored;
            }
            const branchAfter = await waitFor(async () => {
                const branch = await loadBranch(user.store, { avatar: ownerId }, chatName);
                return branch.messages.length === branchBefore.messages.length + 2 ? branch : null;
            });
            const userNode = branchAfter.messages[branchBefore.messages.length];
            assert.equal(userNode.mes, `Question for ${chatName}?`);
            assert.deepEqual(stored, [{ ref, node_id: userNode.node_id }], 'user message ref echoed with its node');
            console.log(`  pass: ${name}`);
        } catch (error) {
            storedRefFailures.push(name);
            console.log(`  FAIL: ${name}: ${error.message}`);
        } finally {
            backend.server.close();
            writeAllSettings(directories, buildSettingsFixture());
        }
    }
    const jsonReply = (value) => (_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(value));
    };
    const llamaCppBackend = (reply) => (req, res, body) => {
        const route = (req.url ?? '').split('?')[0];
        res.writeHead(200, { 'Content-Type': route === '/completion' && JSON.parse(body || '{}').stream ? 'text/event-stream' : 'application/json' });
        if (route === '/props') return res.end(JSON.stringify({ model_path: '/models/stored.gguf', build_info: 'b-stored', default_generation_settings: { n_ctx: 8192 } }));
        if (route === '/tokenize') return res.end(JSON.stringify({ tokens: String(JSON.parse(body || '{}').content ?? '').split(/(?=\s)/).filter(Boolean).map((_, i) => i) }));
        if (route === '/completion') return res.end(reply);
        res.end('{}');
    };

    await storedRefCase('generic, non-streaming', { stream: false, point: pointBackendAt, handler: jsonReply({ choices: [{ text: 'Stored reply.' }] }) });
    await storedRefCase('generic, streaming', {
        stream: true, point: pointBackendAt,
        handler: (_req, res) => {
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            res.end(`data: ${JSON.stringify({ choices: [{ text: 'Stored reply.' }] })}\n\ndata: [DONE]\n\n`);
        },
    });
    await storedRefCase('llama.cpp, non-streaming', { stream: false, point: pointLlamaCppBackendAt, handler: llamaCppBackend(JSON.stringify({ content: 'Stored reply.' })) });
    await storedRefCase('llama.cpp, streaming', {
        stream: true, point: pointLlamaCppBackendAt,
        handler: llamaCppBackend(`data: ${JSON.stringify({ content: 'Stored reply.', stop: false })}\n\ndata: ${JSON.stringify({ content: '', stop: true })}\n\n`),
    });
    await storedRefCase('Ollama, streaming', {
        stream: true, point: pointOllamaBackendAt,
        handler: (_req, res) => {
            res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
            (async () => {
                res.write(JSON.stringify({ response: 'Stored reply.', done: false }));
                await new Promise(resolve => setTimeout(resolve, 5));
                res.end(JSON.stringify({ response: '', done: true }));
            })();
        },
    });

    assert.deepEqual(storedRefFailures, [], 'stored ref cases');

    const storedErrorFailures = [];
    /**
     * @param {string} name
     * @param {{ stream: boolean, point: (url: string) => void, handler?: (req: any, res: any, body: string) => void, expect: (reply: { status: number, headers: Headers, text: string }, stored: object[]) => void }} options
     */
    async function storedErrorCase(name, { stream, point, handler, expect }) {
        const chatName = `stored-error-${name.replace(/\W+/g, '-')}`;
        const backend = handler ? await startFakeBackend(handler) : null;
        point(backend ? backend.url : 'http://127.0.0.1:9');
        const app = buildTestApp();
        const server = app.listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        try {
            await saveBranch(user.store, { avatar: ownerId }, chatName, [
                { chat_metadata: {} },
                { name: 'Rex', is_user: false, mes: `Hello there, ${chatName}.`, send_date: 1, extra: {} },
            ]);
            const branchBefore = await loadBranch(user.store, { avatar: ownerId }, chatName);
            const ref = `ref-${chatName}`;
            const res = await fetch(`http://127.0.0.1:${server.address().port}/generate`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    owner_id: ownerId, character_avatar: avatar, node_id: branchBefore.branch.leaf_id,
                    type: 'normal', user_message: { is_user: true, name: 'User', mes: `Question for ${chatName}?` }, user_message_ref: ref, stream,
                }),
            });
            const reply = { status: res.status, headers: res.headers, text: await res.text() };
            const branchAfter = await loadBranch(user.store, { avatar: ownerId }, chatName);
            const added = branchAfter.messages.slice(branchBefore.messages.length);
            assert.deepEqual(added.map(m => m.mes), [`Question for ${chatName}?`], 'only user message stored');
            const stored = [{ ref, node_id: added[0].node_id }];
            assert.deepEqual(JSON.parse(reply.headers.get('X-ST-Stored') ?? 'null'), stored, `X-ST-Stored names user message (status ${reply.status}, body ${reply.text})`);
            expect(reply, stored);
            console.log(`  pass: ${name}`);
        } catch (error) {
            storedErrorFailures.push(name);
            console.log(`  FAIL: ${name}: ${error.message}`);
        } finally {
            backend?.server.close();
            server.closeAllConnections?.();
            await new Promise(resolve => server.close(resolve));
            writeAllSettings(directories, buildSettingsFixture());
        }
    }
    const backendError = (req, res) => {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('backend exploded');
    };
    const llamaCppError = (req, res, body) => {
        const route = (req.url ?? '').split('?')[0];
        if (route === '/completion') return backendError(req, res);
        return llamaCppBackend('')(req, res, body);
    };

    await storedErrorCase('generic, non-streaming, backend error (200 error body)', {
        stream: false, point: pointBackendAt, handler: backendError,
        expect: (reply, stored) => {
            assert.equal(reply.status, 200);
            assert.deepEqual(JSON.parse(reply.text), { error: true, status: 500, response: 'backend exploded', stored });
        },
    });
    await storedErrorCase('generic, non-streaming, backend unreachable (catch-all)', {
        stream: false, point: pointBackendAt,
        expect: (reply, stored) => {
            const body = JSON.parse(reply.text);
            assert.equal(body.error, true);
            assert.deepEqual(body.stored, stored);
        },
    });
    await storedErrorCase('generic, streaming, backend error passed on', {
        stream: true, point: pointBackendAt, handler: backendError,
        expect: (reply) => {
            assert.equal(reply.status, 500, 'backend status kept');
            assert.equal(reply.text, 'backend exploded', 'backend body kept');
        },
    });
    await storedErrorCase('llama.cpp, streaming, backend error passed on', {
        stream: true, point: pointLlamaCppBackendAt, handler: llamaCppError,
        expect: (reply) => {
            assert.equal(reply.status, 500, 'backend status kept');
            assert.equal(reply.text, 'backend exploded', 'backend body kept');
        },
    });

    assert.deepEqual(storedErrorFailures, [], 'stored error cases');

    {
        const fakeBackend = await startFakeBackend((_req, res) => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ choices: [{ text: 'I think you should go north.' }] }));
        });
        pointBackendAt(fakeBackend.url);

        const branchBefore = await loadBranch(user.store, { avatar: ownerId }, branchName);
        const messageCountBefore = branchBefore.messages.length;
        const leafBefore = branchBefore.branch.leaf_id;

        const app = buildTestApp();
        const { status, data } = await postGenerate(app, {
            owner_id: ownerId, character_avatar: avatar, node_id: leafBefore,
            type: 'impersonate', is_impersonate: true,
            user_message: { is_user: true, name: 'User', mes: 'This should never be persisted.' },
            stream: false,
        });
        fakeBackend.server.close();

        assert.equal(status, 200, 'response forwarded');
        assert.deepEqual(data, { choices: [{ text: 'I think you should go north.' }], reply: { mes: 'I think you should go north.', extra: {} }, generated: { text: 'I think you should go north.', reasoning: '', signature: null, logprobs: null } }, 'response has generated text, finished reply (unstored) and parsed text');

        const branchAfter = await loadBranch(user.store, { avatar: ownerId }, branchName);
        assert.equal(branchAfter.messages.length, messageCountBefore, 'is_impersonate: nothing appended');
        assert.equal(branchAfter.branch.leaf_id, leafBefore, 'branch path unchanged');
    }

    {
        const fakeBackend = await startFakeBackend((_req, res) => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ choices: [{ text: 'Meta/background result.' }] }));
        });
        pointBackendAt(fakeBackend.url);

        const branchBefore = await loadBranch(user.store, { avatar: ownerId }, branchName);
        const messageCountBefore = branchBefore.messages.length;
        const leafBefore = branchBefore.branch.leaf_id;

        const app = buildTestApp();
        const { status, data } = await postGenerate(app, {
            owner_id: ownerId, character_avatar: avatar, node_id: leafBefore,
            type: 'quiet',
            user_message: { is_user: true, name: 'User', mes: 'This should never be persisted.' },
            stream: false,
        });
        fakeBackend.server.close();

        assert.equal(status, 200, 'response forwarded');
        assert.deepEqual(data, { choices: [{ text: 'Meta/background result.' }], reply: { mes: 'Meta/background result.', extra: {} }, generated: { text: 'Meta/background result.', reasoning: '', signature: null, logprobs: null } }, 'response has generated text, finished reply (unstored) and parsed text');

        const branchAfter = await loadBranch(user.store, { avatar: ownerId }, branchName);
        assert.equal(branchAfter.messages.length, messageCountBefore, 'type quiet: nothing appended');
        assert.equal(branchAfter.branch.leaf_id, leafBefore, 'branch path unchanged');
    }

    {
        const swipeBranch = 'swipe-chat';
        await saveBranch(user.store, { avatar: ownerId }, swipeBranch, [
            { chat_metadata: {} },
            { name: 'Tester', is_user: true, mes: 'Hi Rex.', send_date: 1, extra: {} },
            { name: 'Rex', is_user: false, mes: 'Hello there!', send_date: 2, extra: {} },
        ]);

        const branchBefore = await loadBranch(user.store, { avatar: ownerId }, swipeBranch);
        const messageCountBefore = branchBefore.messages.length;
        const swipedNodeId = branchBefore.branch.leaf_id;
        const swipedAncestry = (await user.store.chats.load({ tree: await treeOf(user.store, { avatar: ownerId }), at: swipedNodeId })).messages;
        const parentNodeId = swipedAncestry[swipedAncestry.length - 2].node_id;

        const fakeBackend = await startFakeBackend((_req, res) => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ choices: [{ text: 'Greetings, traveler!' }] }));
        });
        pointBackendAt(fakeBackend.url);

        const app = buildTestApp();
        const { status, data } = await postGenerate(app, {
            owner_id: ownerId, character_avatar: avatar, node_id: swipedNodeId,
            type: 'swipe', is_swipe: true, stream: false,
        });
        fakeBackend.server.close();

        assert.equal(status, 200, 'response forwarded');
        assert.equal(data.choices?.[0]?.text, 'Greetings, traveler!', 'generated text unchanged');
        assert.equal(typeof data.reply?.node_id, 'string', 'response names the node persistAssistantReply() wrote');

        const branchAfter = await loadBranch(user.store, { avatar: ownerId }, swipeBranch);
        assert.equal(branchAfter.messages.length, messageCountBefore, 'swipe: path depth unchanged');
        assert.notEqual(branchAfter.branch.leaf_id, swipedNodeId, 'swipe: leaf is the new swipe');
        assert.equal(branchAfter.messages[branchAfter.messages.length - 1].mes, 'Greetings, traveler!', 'swipe: new text on default path');

        const newNodeId = branchAfter.branch.leaf_id;
        const newAncestry = (await user.store.chats.load({ tree: await treeOf(user.store, { avatar: ownerId }), at: newNodeId })).messages;
        assert.equal(newAncestry.length, swipedAncestry.length, 'swipe: sibling, not child');
        assert.equal(newAncestry[newAncestry.length - 2].node_id, parentNodeId, 'swipe: same parent');

        const swipes = await user.store.chats.swipes({ node_id: swipedNodeId });
        assert.equal(swipes.total, 2, 'swipe: two siblings under parent');
        assert.ok(swipes.swipes.some(a => a.node_id === swipedNodeId && a.mes === 'Hello there!'), 'swipe: original text unchanged');
        assert.ok(swipes.swipes.some(a => a.node_id === newNodeId && a.mes === 'Greetings, traveler!'));

        const parentSwipes = await user.store.chats.swipes({ node_id: newNodeId });
        assert.equal(parentSwipes.selected, parentSwipes.swipes.findIndex(a => a.node_id === newNodeId), 'swipe: getAlternatives() selects new swipe');
    }

    {
        const regenBranch = 'regenerate-chat';
        await saveBranch(user.store, { avatar: ownerId }, regenBranch, [
            { chat_metadata: {} },
            { name: 'Tester', is_user: true, mes: 'Hi Rex, regenerate test.', send_date: 101, extra: {} },
            { name: 'Rex', is_user: false, mes: 'Hello there, regenerate test!', send_date: 102, extra: {} },
        ]);

        const branchBefore = await loadBranch(user.store, { avatar: ownerId }, regenBranch);
        const swipedNodeId = branchBefore.branch.leaf_id;

        const fakeBackend = await startFakeBackend((_req, res) => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ choices: [{ text: 'A completely new reply.' }] }));
        });
        pointBackendAt(fakeBackend.url);

        const app = buildTestApp();
        const { status } = await postGenerate(app, {
            owner_id: ownerId, character_avatar: avatar, node_id: swipedNodeId,
            type: 'regenerate', is_swipe: true, stream: false,
        });
        fakeBackend.server.close();

        assert.equal(status, 200);
        const branchAfter = await loadBranch(user.store, { avatar: ownerId }, regenBranch);
        assert.notEqual(branchAfter.branch.leaf_id, swipedNodeId, 'regenerate: new sibling selected');
        const swipes = await user.store.chats.swipes({ node_id: swipedNodeId });
        assert.equal(swipes.total, 2, 'regenerate: sibling, not child');
    }

    {
        const continueBranch = 'continue-chat';
        await saveBranch(user.store, { avatar: ownerId }, continueBranch, [
            { chat_metadata: {} },
            { name: 'Tester', is_user: true, mes: 'Tell me a story, Rex.', send_date: 1, extra: {} },
            { name: 'Rex', is_user: false, mes: 'Once upon a time,', send_date: 2, extra: {} },
        ]);

        const branchBefore = await loadBranch(user.store, { avatar: ownerId }, continueBranch);
        const messageCountBefore = branchBefore.messages.length;
        const leafBefore = branchBefore.branch.leaf_id;
        assert.equal(branchBefore.messages[branchBefore.messages.length - 1].mes, 'Once upon a time,');

        const fakeBackend = await startFakeBackend((_req, res) => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ choices: [{ text: ' there was a brave adventurer.' }] }));
        });
        pointBackendAt(fakeBackend.url);

        const app = buildTestApp();
        const { status, data } = await postGenerate(app, {
            owner_id: ownerId, character_avatar: avatar, node_id: leafBefore,
            type: 'continue', is_continue: true, stream: false,
        });
        fakeBackend.server.close();

        assert.equal(status, 200, 'response forwarded');
        assert.equal(data.choices?.[0]?.text, ' there was a brave adventurer.', 'generated text unchanged');
        assert.equal(typeof data.reply?.node_id, 'string', 'response names the node persistAssistantReply() wrote');

        const branchAfter = await loadBranch(user.store, { avatar: ownerId }, continueBranch);
        assert.equal(branchAfter.messages.length, messageCountBefore, 'continue: no new node');
        assert.equal(branchAfter.branch.leaf_id, leafBefore, 'continue: leaf unchanged (editMessage() in place)');
        assert.equal(branchAfter.messages[branchAfter.messages.length - 1].mes, 'Once upon a time, there was a brave adventurer.', 'continue: text is oldText + newText');
        assert.equal(branchAfter.messages[branchAfter.messages.length - 1].name, 'Rex', 'continue: speaker unchanged');
        assert.equal(branchAfter.messages[branchAfter.messages.length - 1].is_user, false);
    }

    {
        const continueWithUserTextBranch = 'continue-with-user-text-chat';
        await saveBranch(user.store, { avatar: ownerId }, continueWithUserTextBranch, [
            { chat_metadata: {} },
            { name: 'Tester', is_user: true, mes: 'Tell me a story, Rex.', send_date: 1, extra: {} },
            { name: 'Rex', is_user: false, mes: 'Once upon a time,', send_date: 2, extra: {} },
        ]);

        const branchBefore = await loadBranch(user.store, { avatar: ownerId }, continueWithUserTextBranch);
        const messageCountBefore = branchBefore.messages.length;
        const originalLeafId = branchBefore.branch.leaf_id;

        const fakeBackend = await startFakeBackend((_req, res) => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ choices: [{ text: ' And elves too.' }] }));
        });
        pointBackendAt(fakeBackend.url);

        const app = buildTestApp();
        const { status, data: body } = await postGenerate(app, {
            owner_id: ownerId, character_avatar: avatar, node_id: originalLeafId,
            type: 'continue', is_continue: true,
            user_message: { is_user: true, name: 'User', mes: 'Wait, actually - tell me about dragons instead.' },
            stream: false,
        });
        fakeBackend.server.close();

        assert.equal(status, 200);

        const branchAfter = await loadBranch(user.store, { avatar: ownerId }, continueWithUserTextBranch);
        assert.equal(branchAfter.messages.length, messageCountBefore + 1, 'one message added: the continued user message');
        const newLeaf = branchAfter.messages[branchAfter.messages.length - 1];
        assert.equal(newLeaf.is_user, true);
        assert.equal(newLeaf.mes, 'Wait, actually - tell me about dragons instead. And elves too.', 'reply appended to user message');
        assert.equal(body.reply?.node_id, branchAfter.branch.leaf_id, 'response names reply node');

        const originalNode = (await user.store.chats.swipes({ node_id: originalLeafId })).swipes.find(a => a.node_id === originalLeafId);
        assert.equal(originalNode.mes, 'Once upon a time,', 'previous assistant message unchanged');
    }

    {
        const nova = await writeCharacter('Nova.png', {
            name: 'Nova',
            description: 'Nova is a stoic starship engineer. Party: {{group}}.',
            data: { name: 'Nova', description: 'Nova is a stoic starship engineer. Party: {{group}}.', first_mes: 'Systems nominal.' },
        });
        const zephyr = await writeCharacter('Zephyr.png', {
            name: 'Zephyr',
            description: 'Zephyr is a chaotic weather spirit.',
            data: { name: 'Zephyr', description: 'Zephyr is a chaotic weather spirit.', first_mes: 'Winds are shifting!' },
        });

        const groupId = 'test-group-1';
        const groupChatId = 'test-group-1-chat';
        const groupMetadata = {
            id: groupId,
            name: 'Adventuring Party',
            members: [nova, zephyr],
            avatar_url: 'img/ai4.png',
            allow_self_responses: false,
            activation_strategy: 0,
            generation_mode: 0,
            disabled_members: [zephyr],
            fav: false,
            chat_id: groupChatId,
            chats: [groupChatId],
            auto_mode_delay: 5,
            generation_mode_join_prefix: '',
            generation_mode_join_suffix: '',
        };
        await user.store.lib.writeGroup(groupMetadata);

        const groupSettings = buildSettingsFixture();
        groupSettings.power_user.context.names_as_stop_strings = true;
        Object.assign(groupSettings.power_user.context, contextWithStoryPrompts({ story_string: '{{#if description}}{{description}}\n{{/if}}', story_string_position: 0 }).context);
        writeAllSettings(directories, groupSettings);

        await saveBranch(user.store, { group: groupId }, groupChatId, [
            { chat_metadata: {} },
            { name: 'Tester', is_user: true, mes: 'Hello, party!', send_date: 1, extra: {} },
            { name: 'Zephyr', is_user: false, mes: 'Winds are shifting!', send_date: 2, extra: {}, original_avatar: zephyr },
        ]);
        const groupLeafId = (await loadBranch(user.store, { group: groupId }, groupChatId)).branch.leaf_id;

        const builtGroup = await buildRawActionTextCompletionRequest(directories, {
            characterAvatar: nova, groupId, chat: await chatContextOf(user.store, { group: groupId }, await sessionAt(user.store, groupLeafId)), nodeId: groupLeafId,
            type: 'normal', userMessageText: 'Nova, status report?',
            tokenizerOptions: fakeTokenizerOptions,
        });

        assert.equal(builtGroup.name2, 'Nova', 'group: name2 is the responding member (characterAvatar)');
        assert.ok(builtGroup.params.prompt.includes('Nova is a stoic starship engineer.'), 'group: prompt has responding member card');
        assert.ok(builtGroup.params.prompt.includes('Party: Nova, Zephyr.'), '{{group}} lists all members, muted included');
        assert.ok(!builtGroup.params.prompt.includes('Zephyr is a chaotic weather spirit.'), 'group: no other member card in prompt');
        assert.ok(builtGroup.params.prompt.includes('Winds are shifting!'), 'group: history loaded from group owner');

        const stopStrings = builtGroup.params.stop ?? builtGroup.params.stopping_strings ?? [];
        assert.ok(Array.isArray(stopStrings) && stopStrings.length > 0, 'stop strings present');
        assert.ok(stopStrings.some(s => s.includes('Zephyr')), 'namesAsStopStrings includes non-responding member');
        assert.ok(!stopStrings.some(s => s.includes('Nova')), 'groupMemberNames stop strings exclude name2');

        const branchBeforeGroup = await loadBranch(user.store, { group: groupId }, groupChatId);
        const messageCountBeforeGroup = branchBeforeGroup.messages.length;

        const fakeBackend = await startFakeBackend((_req, res) => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ choices: [{ text: 'All systems nominal, Captain.' }] }));
        });
        pointBackendAt(fakeBackend.url);

        const app = buildTestApp();
        const { status, data } = await postGenerate(app, {
            owner_id: groupId, character_avatar: nova, group_id: groupId, node_id: branchBeforeGroup.branch.leaf_id,
            type: 'normal', user_message: { is_user: true, name: 'User', mes: 'Nova, status report?' }, stream: false,
        });
        fakeBackend.server.close();

        assert.equal(status, 200, 'group raw action: 200');
        assert.equal(data.choices?.[0]?.text, 'All systems nominal, Captain.', 'response body unchanged');
        assert.equal(typeof data.reply?.node_id, 'string', 'response names the node persistAssistantReply() wrote');

        const branchAfterGroup = await loadBranch(user.store, { group: groupId }, groupChatId);
        assert.equal(branchAfterGroup.messages.length, messageCountBeforeGroup + 2, 'group: both messages stored under group owner_id');
        const [userMsg, assistantMsg] = branchAfterGroup.messages.slice(-2);
        assert.equal(userMsg.mes, 'Nova, status report?');
        assert.equal(userMsg.is_user, true);
        assert.equal(assistantMsg.mes, 'All systems nominal, Captain.');
        assert.equal(assistantMsg.is_user, false);
        assert.equal(assistantMsg.name, 'Nova', 'group: reply name is the responding member');

        const rexBranchUnaffected = await loadBranch(user.store, { avatar: ownerId }, branchName);
        assert.ok(rexBranchUnaffected.messages.every(m => m.mes !== 'All systems nominal, Captain.'), 'group: nothing stored under character owner');
    }

    {
        const streamBranch = 'stream-plain-chat';
        await saveBranch(user.store, { avatar: ownerId }, streamBranch, [
            { chat_metadata: {} },
            { name: 'Rex', is_user: false, mes: 'Hello there, traveler.', send_date: 1, extra: {} },
        ]);

        const fakeBackend = await startFakeSseBackend(['Rex ', 'says ', 'hello ', 'back, ', 'streamed.']);
        pointBackendAt(fakeBackend.url);

        const branchBefore = await loadBranch(user.store, { avatar: ownerId }, streamBranch);
        const messageCountBefore = branchBefore.messages.length;

        const app = buildTestApp();
        const { status, headers, bytes } = await postGenerateStreamBytes(app, {
            owner_id: ownerId, character_avatar: avatar, node_id: branchBefore.branch.leaf_id,
            type: 'normal', user_message: { is_user: true, name: 'User', mes: 'Say hi, streamed.' }, stream: true,
        });
        fakeBackend.server.close();

        assert.equal(status, 200);
        assert.equal(headers.get('X-ST-Stream-Format'), 'compact-v1', 'raw-action stream uses compact wire format');
        const decoded = decodeCompactStream(bytes);
        assert.equal(decoded.text, 'Rex says hello back, streamed.', 'decoded stream text joins every SSE chunk');
        assert.ok(decoded.assistantNodeId, 'reply frame is last');

        const branchAfter = await waitFor(async () => {
            const branch = await loadBranch(user.store, { avatar: ownerId }, streamBranch);
            return branch.messages.length === messageCountBefore + 2 ? branch : null;
        });
        const [userMsg, assistantMsg] = branchAfter.messages.slice(-2);
        assert.equal(userMsg.mes, 'Say hi, streamed.');
        assert.equal(userMsg.is_user, true);
        assert.equal(assistantMsg.mes, 'Rex says hello back, streamed.', 'stored message equals decoded text');
        assert.equal(assistantMsg.is_user, false);
        assert.equal(assistantMsg.name, 'Rex');
        assert.equal(assistantMsg.node_id, decoded.assistantNodeId, 'reply frame nodeId is the stored node');
    }

    {
        const streamSwipeBranch = 'stream-swipe-chat';
        await saveBranch(user.store, { avatar: ownerId }, streamSwipeBranch, [
            { chat_metadata: {} },
            { name: 'Tester', is_user: true, mes: 'Hi Rex, streaming swipe test.', send_date: 1, extra: {} },
            { name: 'Rex', is_user: false, mes: 'Hello there, streaming swipe test!', send_date: 2, extra: {} },
        ]);

        const branchBefore = await loadBranch(user.store, { avatar: ownerId }, streamSwipeBranch);
        const swipedNodeId = branchBefore.branch.leaf_id;

        const fakeBackend = await startFakeSseBackend(['Greetings, ', 'traveler, ', 'streamed!']);
        pointBackendAt(fakeBackend.url);

        const app = buildTestApp();
        const { status, headers, bytes } = await postGenerateStreamBytes(app, {
            owner_id: ownerId, character_avatar: avatar, node_id: swipedNodeId,
            type: 'swipe', is_swipe: true, stream: true,
        });
        fakeBackend.server.close();

        assert.equal(status, 200);
        assert.equal(headers.get('X-ST-Stream-Format'), 'compact-v1');
        const decoded = decodeCompactStream(bytes);
        assert.equal(decoded.text, 'Greetings, traveler, streamed!', 'decoded swipe text');
        assert.ok(decoded.assistantNodeId);

        const branchAfter = await waitFor(async () => {
            const branch = await loadBranch(user.store, { avatar: ownerId }, streamSwipeBranch);
            return branch.branch.leaf_id !== swipedNodeId ? branch : null;
        });
        assert.equal(branchAfter.messages[branchAfter.messages.length - 1].mes, 'Greetings, traveler, streamed!');
        assert.equal(branchAfter.messages[branchAfter.messages.length - 1].node_id, decoded.assistantNodeId, 'reply frame nodeId is the swipe node');
        const swipes = await user.store.chats.swipes({ node_id: swipedNodeId });
        assert.equal(swipes.total, 2, 'streamed swipe: sibling, not child');
        assert.ok(swipes.swipes.some(a => a.mes === 'Hello there, streaming swipe test!'), 'swiped message unchanged');
    }

    {
        const streamContinueBranch = 'stream-continue-chat';
        await saveBranch(user.store, { avatar: ownerId }, streamContinueBranch, [
            { chat_metadata: {} },
            { name: 'Tester', is_user: true, mes: 'Tell me a streaming story, Rex.', send_date: 1, extra: {} },
            { name: 'Rex', is_user: false, mes: 'Once upon a streaming time,', send_date: 2, extra: {} },
        ]);

        const branchBefore = await loadBranch(user.store, { avatar: ownerId }, streamContinueBranch);
        const leafBefore = branchBefore.branch.leaf_id;
        const messageCountBefore = branchBefore.messages.length;

        const fakeBackend = await startFakeSseBackend([' there was ', 'a brave, ', 'streamed adventurer.']);
        pointBackendAt(fakeBackend.url);

        const app = buildTestApp();
        const { status, headers, bytes } = await postGenerateStreamBytes(app, {
            owner_id: ownerId, character_avatar: avatar, node_id: leafBefore,
            type: 'continue', is_continue: true, stream: true,
        });
        fakeBackend.server.close();

        assert.equal(status, 200);
        assert.equal(headers.get('X-ST-Stream-Format'), 'compact-v1');
        const decoded = decodeCompactStream(bytes);
        assert.equal(decoded.text, ' there was a brave, streamed adventurer.', 'decoded continue text');
        assert.equal(decoded.assistantNodeId, leafBefore, 'continue: reply frame nodeId is the original node');

        const branchAfter = await waitFor(async () => {
            const branch = await loadBranch(user.store, { avatar: ownerId }, streamContinueBranch);
            const leaf = branch.messages[branch.messages.length - 1];
            return leaf.mes === 'Once upon a streaming time, there was a brave, streamed adventurer.' ? branch : null;
        });
        assert.equal(branchAfter.messages.length, messageCountBefore, 'streamed continue: no new node');
        assert.equal(branchAfter.branch.leaf_id, leafBefore, 'leaf unchanged');
    }

    {
        const ollamaBranch = 'stream-ollama-chat';
        await saveBranch(user.store, { avatar: ownerId }, ollamaBranch, [
            { chat_metadata: {} },
            { name: 'Rex', is_user: false, mes: 'Hello there, traveler.', send_date: 1, extra: {} },
        ]);

        const ollamaChunks = ['Hello ', 'from ', 'Ollama, ', 'streamed.'];
        const fakeBackend = await startFakeBackend((_req, res) => {
            res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
            (async () => {
                for (const text of ollamaChunks) {
                    res.write(JSON.stringify({ response: text, done: false }));
                    await new Promise(resolve => setTimeout(resolve, 5));
                }
                res.end(JSON.stringify({ response: '', done: true }));
            })();
        });
        pointOllamaBackendAt(fakeBackend.url);

        const branchBefore = await loadBranch(user.store, { avatar: ownerId }, ollamaBranch);
        const messageCountBefore = branchBefore.messages.length;

        const app = buildTestApp();
        const { status, headers, bytes } = await postGenerateStreamBytes(app, {
            owner_id: ownerId, character_avatar: avatar, node_id: branchBefore.branch.leaf_id,
            type: 'normal', user_message: { is_user: true, name: 'User', mes: 'Say hi via Ollama.' }, stream: true,
        });
        fakeBackend.server.close();

        assert.equal(status, 200);
        assert.equal(headers.get('X-ST-Stream-Format'), 'compact-v1', 'Ollama raw-action stream uses compact wire format');
        const decoded = decodeCompactStream(bytes);
        assert.equal(decoded.text, ollamaChunks.join(''), 'content frames equal Ollama chunks, no frame for done:true');
        assert.ok(decoded.assistantNodeId, 'reply frame is last');

        const branchAfter = await waitFor(async () => {
            const branch = await loadBranch(user.store, { avatar: ownerId }, ollamaBranch);
            return branch.messages.length === messageCountBefore + 2 ? branch : null;
        });
        const [userMsg, assistantMsg] = branchAfter.messages.slice(-2);
        assert.equal(userMsg.mes, 'Say hi via Ollama.');
        assert.equal(assistantMsg.mes, 'Hello from Ollama, streamed.', 'stored text joins every Ollama chunk');
        assert.equal(assistantMsg.is_user, false);
        assert.equal(assistantMsg.name, 'Rex');
        assert.equal(assistantMsg.node_id, decoded.assistantNodeId, 'reply frame nodeId is the stored node');
    }

    {
        const llamaCppBranch = 'stream-llamacpp-chat';
        await saveBranch(user.store, { avatar: ownerId }, llamaCppBranch, [
            { chat_metadata: {} },
            { name: 'Rex', is_user: false, mes: 'Hello there, traveler.', send_date: 1, extra: {} },
        ]);

        const llamaCppChunks = ['Hello ', 'from ', 'llama.cpp, ', 'streamed.'];
        const fakeBackend = await startFakeBackend((_req, res) => {
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            for (const content of llamaCppChunks) {
                res.write(`data: ${JSON.stringify({ content, stop: false })}\n\n`);
            }
            res.end(`data: ${JSON.stringify({ content: '', stop: true })}\n\n`);
        });
        pointLlamaCppBackendAt(fakeBackend.url);

        const branchBefore = await loadBranch(user.store, { avatar: ownerId }, llamaCppBranch);
        const messageCountBefore = branchBefore.messages.length;

        const app = buildTestApp();
        const { status, bytes } = await postGenerateStreamBytes(app, {
            owner_id: ownerId, character_avatar: avatar, node_id: branchBefore.branch.leaf_id,
            type: 'normal', user_message: { is_user: true, name: 'User', mes: 'Say hi via llama.cpp.' }, stream: true, itemization: { presetName: 'Page preset', rawPrompt: 'page' },
        });
        fakeBackend.server.close();

        assert.equal(status, 200);
        const decoded = decodeCompactStream(bytes);
        assert.equal(decoded.text, llamaCppChunks.join(''), 'decoded stream text joins every chunk');
        assert.equal(decoded.itemization, null, 'itemization not streamed');

        const branchAfter = await waitFor(async () => {
            const branch = await loadBranch(user.store, { avatar: ownerId }, llamaCppBranch);
            return branch.messages.length === messageCountBefore + 2 ? branch : null;
        });
        const [userMsg, assistantMsg] = branchAfter.messages.slice(-2);
        assert.equal(userMsg.mes, 'Say hi via llama.cpp.');
        assert.equal(assistantMsg.mes, 'Hello from llama.cpp, streamed.', 'stored text joins every stream event');
        assert.equal(assistantMsg.name, 'Rex');
        const stored = /** @type {any} */ (await user.store.chats.readItemization({ node_id: assistantMsg.node_id }));
        assert.equal(stored?.entry.api, 'textgenerationwebui', 'server stores its prompt itemization');
        assert.equal(stored.entry.presetName, undefined, 'page itemization not stored');
        assert.ok(String(stored.entry.rawPrompt).includes('Say hi via llama.cpp.'), 'itemization: prompt as sent');
        assert.equal(stored.entry.sampler_config.prompt, undefined, 'itemization: params without prompt');
        assert.ok(stored.entry.total > 0 && stored.entry.parts.some((/** @type {any} */ p) => p.part === 'chat_history' && p.tokens > 0), 'itemization: part counts');
        assert.equal(stored.entry.parts.some((/** @type {any} */ p) => p.part === 'post_history'), false, 'itemization: no post-history instructions');
    }

    {
        const fakeBackend = await startFakeSseBackend(['This ', 'is ', 'a ', 'plain ', 'legacy ', 'stream.']);
        pointBackendAt(fakeBackend.url);

        const app = buildTestApp();
        const { status, headers, bytes } = await postGenerateStreamBytes(app, {
            prompt: 'Legacy raw prompt, no raw-action fields.', stream: true,
        });
        fakeBackend.server.close();

        assert.equal(status, 200);
        assert.equal(headers.get('x-st-stream-format'), 'compact-v1', 'non-raw-action stream uses compact wire format');
        const decoded = decodeCompactStream(bytes);
        assert.equal(decoded.text, 'This is a plain legacy stream.');
        assert.equal(decoded.assistantNodeId, null, 'non-raw-action stream: no reply frame');
    }

    {
        const coalesceBranch = 'stream-compact-coalesce-chat';
        await saveBranch(user.store, { avatar: ownerId }, coalesceBranch, [
            { chat_metadata: {} },
            { name: 'Rex', is_user: false, mes: 'Hello there, traveler.', send_date: 1, extra: {} },
        ]);
        const branchBefore = await loadBranch(user.store, { avatar: ownerId }, coalesceBranch);

        const textChunks = Array.from({ length: 12 }, (_, i) => `tok${i} `);
        const reasoningByIndex = { 0: 'think0 ', 1: 'think1 ', 2: 'think2 ' };
        const chunks = textChunks.map((text, i) => ({ text, reasoning: reasoningByIndex[i] }));
        const fakeBackend = await startFakeSseBackendPaced(chunks);
        pointBackendAt(fakeBackend.url);

        const app = buildTestApp();
        const server = app.listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        const port = server.address().port;

        let status, headers, readChunkCount = 0, bytes;
        try {
            const res = await fetch(`http://127.0.0.1:${port}/generate`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    owner_id: ownerId, character_avatar: avatar, node_id: branchBefore.branch.leaf_id,
                    type: 'normal', user_message: { is_user: true, name: 'User', mes: 'Coalesce test.' }, stream: true,
                }),
            });
            status = res.status;
            headers = res.headers;
            const reader = res.body.getReader();
            const received = [];
            for (; ;) {
                const { done, value } = await reader.read();
                if (done) break;
                if (value && value.length) {
                    received.push(Buffer.from(value));
                    readChunkCount++;
                }
            }
            bytes = Buffer.concat(received);
        } finally {
            fakeBackend.server.close();
            server.closeAllConnections?.();
            await new Promise(resolve => server.close(resolve));
        }

        assert.equal(status, 200);
        assert.equal(headers.get('X-ST-Stream-Format'), 'compact-v1');
        const decoded = decodeCompactStream(bytes);
        assert.equal(decoded.text, textChunks.join(''), 'coalesced stream text joins small chunks');
        assert.equal(decoded.reasoning, 'think0 think1 think2 ', 'reasoning deltas joined in order');
        assert.ok(decoded.assistantNodeId);
        assert.ok(readChunkCount < textChunks.length, `fewer reads (${readChunkCount}) than upstream chunks (${textChunks.length})`);

        const branchAfter = await waitFor(async () => {
            const branch = await loadBranch(user.store, { avatar: ownerId }, coalesceBranch);
            const leaf = branch.messages[branch.messages.length - 1];
            return leaf.mes === textChunks.join('') ? branch : null;
        });
        assert.equal(branchAfter.messages[branchAfter.messages.length - 1].node_id, decoded.assistantNodeId);
    }

    {
        const disconnectBranch = 'stream-compact-disconnect-chat';
        await saveBranch(user.store, { avatar: ownerId }, disconnectBranch, [
            { chat_metadata: {} },
            { name: 'Rex', is_user: false, mes: 'Hello there, traveler.', send_date: 1, extra: {} },
        ]);
        const branchBefore = await loadBranch(user.store, { avatar: ownerId }, disconnectBranch);

        let releaseStream = () => { };
        const streamGate = new Promise(resolve => { releaseStream = resolve; });
        const fakeBackend = await startFakeBackend((_req, res) => {
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            res.write(`data: ${JSON.stringify({ choices: [{ text: 'Partial before disconnect.' }] })}\n\n`);
            streamGate.then(() => {
                try {
                    res.write(`data: ${JSON.stringify({ choices: [{ text: ' Still generated after disconnect.' }] })}\n\n`);
                    res.end('data: [DONE]\n\n');
                } catch {
                    // The fake backend socket may already be closed; not under test.
                }
            });
        });
        pointBackendAt(fakeBackend.url);

        const app = buildTestApp();
        const server = app.listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        const port = server.address().port;

        const controller = new AbortController();
        try {
            const res = await fetch(`http://127.0.0.1:${port}/generate`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    owner_id: ownerId, character_avatar: avatar, node_id: branchBefore.branch.leaf_id,
                    type: 'normal', user_message: { is_user: true, name: 'User', mes: 'Disconnect me, Rex.' }, stream: true,
                }),
                signal: controller.signal,
            });
            assert.equal(res.headers.get('X-ST-Stream-Format'), 'compact-v1');

            const reader = res.body.getReader();
            const { value: firstChunk } = await reader.read();
            assert.ok(firstChunk && firstChunk.length > 0, 'chunk before disconnect');

            controller.abort();
            releaseStream();
        } finally {
            fakeBackend.server.close();
            server.closeAllConnections?.();
            await new Promise(resolve => server.close(resolve));
        }

        const branchAfter = await waitFor(async () => {
            const branch = await loadBranch(user.store, { avatar: ownerId }, disconnectBranch);
            const leaf = branch.messages[branch.messages.length - 1];
            return leaf?.mes === 'Partial before disconnect. Still generated after disconnect.' ? branch : null;
        });
        const assistantMsg = branchAfter.messages[branchAfter.messages.length - 1];
        assert.equal(assistantMsg.mes, 'Partial before disconnect. Still generated after disconnect.', 'disconnect: full text stored, including after disconnect');
    }

    {
        const app = buildTestApp();
        const { status, data } = await postGenerate(app, {
            owner_id: ownerId, character_avatar: avatar,
            type: 'normal', user_message: { is_user: true, name: 'User', mes: 'This should be rejected.' }, stream: false,
        });
        assert.equal(status, 400, 'missing node_id: 400');
        assert.match(data.message, /node_id is required/, 'error names node_id');
    }

    {
        const app = buildTestApp();
        const { status, data } = await postGenerate(app, {
            owner_id: ownerId, character_avatar: avatar, node_id: null,
            type: 'normal', user_message: { is_user: true, name: 'User', mes: 'This should also be rejected.' }, stream: false,
        });
        assert.equal(status, 400, 'node_id null with history: 400');
        assert.match(data.message, /is not at its start/, 'error explains null rejection');
    }

    {
        fs.writeFileSync(path.join(directories.files, 'raw-action-attach.txt'), 'The password is hunter2.');

        let capturedRequestBody = null;
        const fakeBackend = await startFakeBackend((_req, res, body) => {
            capturedRequestBody = JSON.parse(body);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ choices: [{ text: 'Got your file.' }] }));
        });
        pointBackendAt(fakeBackend.url);

        const branchBefore = await loadBranch(user.store, { avatar: ownerId }, branchName);
        const app = buildTestApp();
        const { status } = await postGenerate(app, {
            owner_id: ownerId, character_avatar: avatar, node_id: branchBefore.branch.leaf_id,
            type: 'normal', stream: false,
            user_message: { is_user: true, name: 'User', mes: 'Check the attached file.', extra: { files: [{ url: '/user/files/raw-action-attach.txt', size: 25, name: 'raw-action-attach.txt', created: 1700000000000 }] } },
        });
        fakeBackend.server.close();

        assert.equal(status, 200);
        assert.ok(capturedRequestBody, 'backend received request');
        const promptField = JSON.stringify(capturedRequestBody);
        assert.ok(
            promptField.includes('The password is hunter2.'),
            'user_message_extra attachment inlined in prompt',
        );

        const branchAfter = await loadBranch(user.store, { avatar: ownerId }, branchName);
        const persistedUserMsg = branchAfter.messages[branchAfter.messages.length - 2];
        assert.equal(persistedUserMsg.mes, 'Check the attached file.');
        assert.deepEqual(
            persistedUserMsg.extra,
            { files: [{ url: '/user/files/raw-action-attach.txt', size: 25, name: 'raw-action-attach.txt', created: 1700000000000 }] },
            'stored user message has sanitized extra',
        );
    }

    {
        const fakeBackend = await startFakeBackend((_req, res) => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ choices: [{ text: 'Fine either way.' }] }));
        });
        pointBackendAt(fakeBackend.url);

        const branchBefore = await loadBranch(user.store, { avatar: ownerId }, branchName);
        const app = buildTestApp();
        const { status } = await postGenerate(app, {
            owner_id: ownerId, character_avatar: avatar, node_id: branchBefore.branch.leaf_id,
            type: 'normal', stream: false,
            user_message: { is_user: true, name: 'User', mes: 'This has a garbage attachment payload.', extra: {
                evil_script: '<script>alert(1)</script>',
                files: [{ url: 12345, name: 'not-a-real-url.txt' }],
                media: [{ url: '/user/files/whatever.png', type: 'application/x-not-a-real-media-type' }],
                media_index: 'not-a-number',
                inline_image: 'yes',
            } },
        });
        fakeBackend.server.close();
        assert.equal(status, 200, 'malformed extra: no crash');

        const branchAfter = await loadBranch(user.store, { avatar: ownerId }, branchName);
        const persistedUserMsg = branchAfter.messages[branchAfter.messages.length - 2];
        assert.equal(persistedUserMsg.mes, 'This has a garbage attachment payload.');
        assert.equal(persistedUserMsg.extra.evil_script, '<script>alert(1)</script>', 'extra stored as sent; prompt reads attachments via allowlist');
    }

    const tokenizerCaseFailures = [];
    async function tokenizerCase(name, fn) {
        try {
            await fn();
            console.log(`  pass: ${name}`);
        } catch (error) {
            tokenizerCaseFailures.push(name);
            console.log(`  FAIL: ${name}: ${error.message}`);
        }
    }

    await tokenizerCase('raw action, unmapped model: id-based bans and bias dropped and listed', async () => {
        const entryAvatar = await writeCharacter('EntryDrop.png', { name: 'EntryDrop', data: { name: 'EntryDrop', first_mes: 'Hi.' } });
        await saveBranch(user.store, { avatar: entryAvatar }, 'entry-drop-chat', [
            { chat_metadata: {} },
            { name: 'EntryDrop', is_user: false, mes: 'Hi.', send_date: 1, extra: {} },
        ]);
        const entryBranch = await loadBranch(user.store, { avatar: entryAvatar }, 'entry-drop-chat');

        let backendBody = null;
        const fakeBackend = await startFakeBackend((_req, res, body) => {
            backendBody = JSON.parse(body);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ choices: [{ text: 'ok' }] }));
        });
        const settings = buildSettingsFixture();
        settings.power_user.tokenizer = 99;
        Object.assign(settings.textgenerationwebui_settings, {
            server_urls: { generic: fakeBackend.url },
            send_banned_tokens: true,
            banned_tokens: 'forbidden\n"quoted phrase"\n[7,8]',
            logit_bias: [{ id: 'a', text: 'hello', value: -5 }, { id: 'b', text: '[11]', value: 2 }],
        });
        writeAllSettings(directories, settings);

        const llamaBefore = llamaEncodes().length;
        const app = buildTestApp();
        const { status, data } = await postGenerate(app, {
            owner_id: entryAvatar, character_avatar: entryAvatar, node_id: entryBranch.branch.leaf_id,
            type: 'normal', user_message: { is_user: true, name: 'User', mes: 'Go on.' }, stream: false,
        });
        fakeBackend.server.close();
        const built = await buildRawActionTextCompletionRequest(directories, {
            characterAvatar: entryAvatar, chat: await chatOf(entryAvatar, entryBranch.branch.leaf_id), nodeId: entryBranch.branch.leaf_id,
            type: 'continue', isContinue: true,
        });
        writeAllSettings(directories, buildSettingsFixture());

        assert.equal(status, 200);
        assert.equal(llamaEncodes().length, llamaBefore, 'no llama encode');
        assert.deepEqual(backendBody.logit_bias, { 11: 2 });
        assert.equal(built.params.custom_token_bans, '7,8');
        assert.deepEqual(built.params.banned_strings, ['quoted phrase']);
        const dropped = (data.warnings ?? []).filter(w => w.kind === 'dropped');
        assert.equal(dropped.length, 1);
        assert.deepEqual(dropped[0].entries, ['forbidden', 'hello']);
        assert.deepEqual(built.warnings.map(w => w.entries), [['forbidden', 'hello']]);
    });

    await tokenizerCase('unmapped model over budget: estimate trim, no warning', async () => {
        const trimAvatar = await writeCharacter('TrimEst.png', { name: 'TrimEst', data: { name: 'TrimEst', first_mes: 'Hi.' } });
        const line = 'abcdefghij'.repeat(20);
        const history = Array.from({ length: 40 }, (_, i) => ({ name: i % 2 ? 'Tester' : 'TrimEst', is_user: i % 2 === 1, mes: `m${String(i).padStart(2, '0')} ${line}`, send_date: i + 1, extra: {} }));
        await saveBranch(user.store, { avatar: trimAvatar }, 'trim-chat', [{ chat_metadata: {} }, ...history]);
        const trimBranch = await loadBranch(user.store, { avatar: trimAvatar }, 'trim-chat');

        const settings = buildSettingsFixture();
        settings.power_user.tokenizer = 99;
        settings.max_context = 1400;
        writeAllSettings(directories, settings);

        let localEncodes = 0;
        const built = await buildRawActionTextCompletionRequest(directories, {
            characterAvatar: trimAvatar, chat: await chatOf(trimAvatar, trimBranch.branch.leaf_id), nodeId: trimBranch.branch.leaf_id,
            type: 'continue', isContinue: true,
            tokenizerOptions: { encodeLocal: async (_key, text) => { localEncodes++; return Array.from(String(text)); } },
        });
        writeAllSettings(directories, buildSettingsFixture());

        const kept = history.filter(m => built.params.prompt.includes(m.mes.slice(0, 4)));
        assert.equal(localEncodes, 0, 'counted without a tokenizer');
        assert.ok(!built.params.prompt.includes('m00 '), 'oldest message trimmed');
        assert.ok(built.params.prompt.includes('m39 '), 'newest message kept');
        assert.ok(kept.length >= 15, `estimate trim, not per character (kept ${kept.length})`);
        assert.deepEqual((built.warnings ?? null), [], 'estimate trim: no warnings');
    });

    async function startFailingTokenizeLlamaCpp(reply) {
        const paths = [];
        const backend = await startFakeBackend((req, res) => {
            paths.push(req.url);
            if (req.url === '/tokenize') {
                res.writeHead(500);
                res.end('tokenize failed');
                return;
            }
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            res.write(`data: ${JSON.stringify({ content: reply, stop: false })}\n\n`);
            res.end(`data: ${JSON.stringify({ content: '', stop: true })}\n\n`);
        });
        return { ...backend, paths };
    }

    await tokenizerCase('raw-action stream, /tokenize down, gemma-2: gemma for fields, estimate for prompt start, no llama', async () => {
        const failAvatar = await writeCharacter('TokenizeFail.png', { name: 'TokenizeFail', data: { name: 'TokenizeFail', first_mes: 'Hi.' } });
        await saveBranch(user.store, { avatar: failAvatar }, 'tokenize-fail-chat', [
            { chat_metadata: {} },
            { name: 'TokenizeFail', is_user: false, mes: 'Hi.', send_date: 1, extra: {} },
        ]);
        const failBranch = await loadBranch(user.store, { avatar: failAvatar }, 'tokenize-fail-chat');

        const backend = await startFailingTokenizeLlamaCpp('ok');
        const settings = buildSettingsFixture();
        settings.power_user.tokenizer = 99;
        Object.assign(settings.textgenerationwebui_settings, {
            type: 'llamacpp',
            llamacpp_model: 'gemma-2-9b-it',
            server_urls: { llamacpp: backend.url },
            logit_bias: [{ id: 'a', text: 'hello', value: -5 }],
        });
        writeAllSettings(directories, settings);

        const llamaBefore = llamaEncodes().length;
        const gemmaBefore = sentencepieceEncodes.filter(file => /[\\/]gemma\.model$/.test(file ?? '')).length;
        const { status, bytes } = await postGenerateStreamBytes(buildTestApp(), {
            owner_id: failAvatar, character_avatar: failAvatar, node_id: failBranch.branch.leaf_id,
            type: 'normal', user_message: { is_user: true, name: 'User', mes: 'Go on.' }, stream: true,
        });
        backend.server.close();
        writeAllSettings(directories, buildSettingsFixture());

        assert.equal(status, 200);
        assert.ok(backend.paths.includes('/tokenize'), 'remote tokenizer tried');
        assert.equal(llamaEncodes().length, llamaBefore, 'no llama encode');
        assert.ok(sentencepieceEncodes.filter(file => /[\\/]gemma\.model$/.test(file ?? '')).length > gemmaBefore, 'gemma encode');
        const decoded = decodeCompactStream(bytes);
        assert.equal(decoded.text, 'ok');
        assert.deepEqual(decoded.warnings.map(w => w.kind), ['fallback-copy', 'trim-estimate']);
        assert.ok(decoded.warnings[0].message.includes('Gemma'), decoded.warnings[0].message);
    });

    await tokenizerCase('raw-action stream, /tokenize down, unmapped model over budget: trim-estimate and dropped in control frame', async () => {
        const trimAvatar = await writeCharacter('TokenizeFailTrim.png', { name: 'TokenizeFailTrim', data: { name: 'TokenizeFailTrim', first_mes: 'Hi.' } });
        const line = 'abcdefghij'.repeat(20);
        const history = Array.from({ length: 40 }, (_, i) => ({ name: i % 2 ? 'Tester' : 'TokenizeFailTrim', is_user: i % 2 === 1, mes: `m${String(i).padStart(2, '0')} ${line}`, send_date: i + 1, extra: {} }));
        await saveBranch(user.store, { avatar: trimAvatar }, 'tokenize-fail-trim-chat', [{ chat_metadata: {} }, ...history]);
        const trimBranch = await loadBranch(user.store, { avatar: trimAvatar }, 'tokenize-fail-trim-chat');

        const backend = await startFailingTokenizeLlamaCpp('ok');
        const settings = buildSettingsFixture();
        settings.power_user.tokenizer = 99;
        settings.max_context = 1400;
        Object.assign(settings.textgenerationwebui_settings, {
            type: 'llamacpp',
            llamacpp_model: 'some-unheard-of-model',
            server_urls: { llamacpp: backend.url },
            logit_bias: [{ id: 'a', text: 'hello', value: -5 }],
        });
        writeAllSettings(directories, settings);

        const llamaBefore = llamaEncodes().length;
        const { status, bytes } = await postGenerateStreamBytes(buildTestApp(), {
            owner_id: trimAvatar, character_avatar: trimAvatar, node_id: trimBranch.branch.leaf_id,
            type: 'normal', user_message: { is_user: true, name: 'User', mes: 'Go on.' }, stream: true,
        });
        backend.server.close();
        writeAllSettings(directories, buildSettingsFixture());

        assert.equal(status, 200);
        assert.equal(llamaEncodes().length, llamaBefore, 'no llama encode');
        const decoded = decodeCompactStream(bytes);
        assert.deepEqual(decoded.warnings.map(w => w.kind), ['trim-estimate', 'dropped']);
        assert.deepEqual(decoded.warnings[1].entries, ['hello']);
    });

    await tokenizerCase('llama.cpp raw action: fixed prefix counted with add_special true, messages as upstream', async () => {
        const bosAvatar = await writeCharacter('BosCount.png', { name: 'BosCount', data: { name: 'BosCount', description: 'BosCount tells stories.', first_mes: 'Hi.' } });
        await saveBranch(user.store, { avatar: bosAvatar }, 'bos-chat', [
            { chat_metadata: {} },
            { name: 'BosCount', is_user: false, mes: 'Hi.', send_date: 1, extra: {} },
            { name: 'Tester', is_user: true, mes: 'Tell me one.', send_date: 2, extra: {} },
        ]);
        const bosBranch = await loadBranch(user.store, { avatar: bosAvatar }, 'bos-chat');

        const tokenizeBodies = [];
        const backend = await startFakeBackend((req, res, body) => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            if (req.url === '/tokenize') {
                const parsed = JSON.parse(body);
                tokenizeBodies.push(parsed);
                return res.end(JSON.stringify({ tokens: Array.from(Buffer.from(parsed.content), (_, i) => i) }));
            }
            res.end('{}');
        });
        const settings = buildSettingsFixture();
        settings.power_user.tokenizer = 99;
        Object.assign(settings.textgenerationwebui_settings, {
            type: 'llamacpp',
            llamacpp_model: 'gemma-2-9b-it',
            server_urls: { llamacpp: backend.url },
        });
        writeAllSettings(directories, settings);

        const built = await buildRawActionTextCompletionRequest(directories, {
            request: /** @type {any} */ ({ body: { api_type: 'llamacpp' }, user: { directories } }),
            characterAvatar: bosAvatar, chat: await chatOf(bosAvatar, bosBranch.branch.leaf_id), nodeId: bosBranch.branch.leaf_id,
            type: 'continue', isContinue: true,
        });
        backend.server.close();
        writeAllSettings(directories, buildSettingsFixture());

        const promptStart = tokenizeBodies.filter(body => body.add_special === true);
        const fields = tokenizeBodies.filter(body => !('add_special' in body));
        assert.equal(promptStart.length + fields.length, tokenizeBodies.length, 'add_special always true');
        assert.deepEqual(promptStart.map(body => body.content), [
            'Write BosCount\'s next reply in a fictional chat between BosCount and Tester.\nBosCount tells stories.\n***\nTester: Tell me one.',
        ], 'story string, chat start and continued message counted once as prefix');
        assert.deepEqual(fields, [{ model: 'gemma-2-9b-it', content: 'BosCount: Hi.\n' }], 'message counted with { model, content }');
        assert.ok(built.params.prompt.endsWith('Tell me one.'));
        assert.deepEqual(built.warnings ?? [], []);
    });

    async function startPropsLlamaCpp({ props, modelsId = 'from-v1-models', failTokenize = false }) {
        const requests = [];
        const backend = await startFakeBackend((req, res, body) => {
            requests.push({ url: req.url, headers: req.headers, body });
            if (req.url.startsWith('/props')) {
                res.writeHead(props ? 200 : 500, { 'Content-Type': 'application/json' });
                return res.end(props ? JSON.stringify(props) : '{}');
            }
            if (req.url === '/v1/models') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ data: [{ id: modelsId }] }));
            }
            if (req.url === '/tokenize' && !failTokenize) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ tokens: Array.from(Buffer.from(JSON.parse(body).content), (_, i) => i) }));
            }
            res.writeHead(500);
            res.end('no');
        });
        return { ...backend, requests, urls: () => requests.map(r => r.url) };
    }

    let propsChats = 0;
    async function buildOnPropsLlamaCpp(backend, model, secretId = '') {
        const name = `PropsCheck${++propsChats}`;
        const avatar = await writeCharacter(`${name}.png`, { name, data: { name, first_mes: 'Hi.' } });
        await saveBranch(user.store, { avatar: avatar }, 'props-chat', [
            { chat_metadata: {} },
            { name, is_user: false, mes: 'Hi.', send_date: 1, extra: {} },
            { name: 'Tester', is_user: true, mes: 'Tell me one.', send_date: 2, extra: {} },
        ]);
        const branch = await loadBranch(user.store, { avatar: avatar }, 'props-chat');
        const settings = buildSettingsFixture();
        settings.power_user.tokenizer = 99;
        Object.assign(settings.textgenerationwebui_settings, {
            type: 'llamacpp',
            llamacpp_model: model,
            server_urls: { llamacpp: backend.url },
            // A user-given server gets only the `secret_id` key.
            secret_id: secretId,
        });
        writeAllSettings(directories, settings);
        try {
            return await buildRawActionTextCompletionRequest(directories, {
                request: /** @type {any} */ ({ body: { api_type: 'llamacpp' }, user: { directories } }),
                characterAvatar: avatar, chat: await chatOf(avatar, branch.branch.leaf_id), nodeId: branch.branch.leaf_id,
                type: 'continue', isContinue: true,
            });
        } finally {
            backend.server.close();
            writeAllSettings(directories, buildSettingsFixture());
        }
    }

    await tokenizerCase('llama.cpp /props with model_alias: one /props, no /v1/models, identity from model_path + build_info', async () => {
        const props = { model_alias: 'gemma-2-9b-it', model_path: '/models/gemma-2-9b-it-Q4_K_M.gguf', build_info: 'b4000-abc' };
        const backend = await startPropsLlamaCpp({ props });
        const built = await buildOnPropsLlamaCpp(backend, '');
        assert.deepEqual(backend.urls().filter(url => url.startsWith('/props') || url === '/v1/models'), ['/props']);
        assert.equal(built.tokenizerIdentity, `llamacpp:${JSON.stringify([props.model_path, props.build_info])}`);
    });

    await tokenizerCase('llama.cpp router mode: one /props?model= with key, no /v1/models', async () => {
        const secretId = writeSecret(directories, SECRET_KEYS.LLAMACPP, 'props-llamacpp-key');
        const backend = await startPropsLlamaCpp({ props: { model_path: '/m/a.gguf', build_info: 'b1' } });
        try {
            await buildOnPropsLlamaCpp(backend, 'gemma 2', secretId);
        } finally {
            deleteSecret(directories, SECRET_KEYS.LLAMACPP);
        }
        const propsRequests = backend.requests.filter(r => r.url.startsWith('/props') || r.url === '/v1/models');
        assert.deepEqual(propsRequests.map(r => r.url), ['/props?model=gemma%202']);
        assert.equal(propsRequests[0].headers.authorization, 'Bearer props-llamacpp-key');
    });

    await tokenizerCase('llama.cpp /props without model_alias: /v1/models name mapped', async () => {
        const backend = await startPropsLlamaCpp({ props: { model_path: '/models/x.gguf', build_info: 'b1' }, modelsId: 'gemma-2-9b-it', failTokenize: true });
        const built = await buildOnPropsLlamaCpp(backend, '');
        assert.deepEqual(backend.urls().filter(url => url.startsWith('/props') || url === '/v1/models'), ['/props', '/v1/models']);
        const copy = built.warnings.find(w => w.kind === 'fallback-copy');
        assert.ok(copy?.message.includes('Gemma'), 'gemma from /v1/models name');
    });

    await tokenizerCase('llama.cpp model_alias == model_path: map file basename', async () => {
        const modelPath = '/models/Meta-Llama-3-8B-Instruct/gemma-2-9b-it.gguf';
        const backend = await startPropsLlamaCpp({ props: { model_alias: modelPath, model_path: modelPath, build_info: 'b1' }, failTokenize: true });
        const built = await buildOnPropsLlamaCpp(backend, '');
        assert.deepEqual(backend.urls().filter(url => url.startsWith('/props') || url === '/v1/models'), ['/props']);
        const copy = built.warnings.find(w => w.kind === 'fallback-copy');
        assert.ok(copy?.message.includes('Gemma'), 'gemma from gemma-2-9b-it.gguf');
    });

    await tokenizerCase('llama.cpp /props down: no identity, no stored counts', async () => {
        const backend = await startPropsLlamaCpp({ props: null });
        const built = await buildOnPropsLlamaCpp(backend, 'gemma-2-9b-it');
        assert.deepEqual(backend.urls().filter(url => url.startsWith('/props')), ['/props?model=gemma-2-9b-it']);
        assert.equal(built.tokenizerIdentity, null);
        assert.ok(backend.urls().includes('/tokenize'), 'counts via /tokenize');
    });

    await tokenizerCase('llama.cpp stored counts: reused unchanged, edit recounts its text, new build_info recounts all', async () => {
        const name = 'StoreCheck';
        const avatar = await writeCharacter(`${name}.png`, {
            name,
            data: {
                name, description: 'StoreCheck keeps the old lighthouse.', first_mes: 'Welcome.',
                mes_example: '<START>\n{{user}}: What do you keep?\n{{char}}: The light, always.',
            },
        });
        importWorldInfoFromRaw(directories, 'StoreLore', JSON.stringify({
            entries: {
                1: { uid: 1, key: ['lighthouse'], keysecondary: [], comment: '', content: 'The lighthouse stands on a black rock.', constant: false, selective: false, order: 10, position: 0, disable: false },
            },
        }));
        const lines = [
            [name, 'Welcome.'],
            ['Tester', 'Is this the lighthouse?'],
            [name, 'It is, and it has stood for a century.'],
            ['Tester', 'Who built it?'],
            [name, 'My grandfather, stone by stone.'],
            ['Tester', 'Does the lamp still turn?'],
            [name, 'Every night, without fail.'],
            ['Tester', 'May I climb the stairs?'],
            [name, 'Mind the loose step near the top.'],
            ['Tester', 'I will be careful.'],
        ];
        await saveBranch(user.store, { avatar: avatar }, 'store-chat', [
            { chat_metadata: {} },
            ...lines.map(([speaker, mes], i) => ({ name: speaker, is_user: speaker === 'Tester', mes, send_date: i + 1, extra: {} })),
        ]);
        const branch = await loadBranch(user.store, { avatar: avatar }, 'store-chat');
        assert.equal(branch.messages.length, 10);

        const props = { model_alias: 'tokenstore-model', model_path: '/models/tokenstore-model.gguf', build_info: 'b1-store' };
        const backend = await startPropsLlamaCpp({ props });
        const tokenizeBodies = () => backend.requests.filter(r => r.url === '/tokenize').map(r => JSON.parse(r.body));
        const settings = buildSettingsFixture();
        settings.power_user.tokenizer = 99;
        settings.power_user.context = contextWithStoryPrompts({ story_string: '{{wiBefore}}\n{{description}}\n{{wiAfter}}' }).context;
        settings.world_info_settings = {
            world_info: { globalSelect: ['StoreLore'], charLore: [] },
            world_info_depth: 10,
            world_info_budget: 100,
        };
        Object.assign(settings.textgenerationwebui_settings, {
            type: 'llamacpp',
            llamacpp_model: '',
            server_urls: { llamacpp: backend.url },
            send_banned_tokens: true,
            banned_tokens: 'forbidden\nbanished',
            logit_bias: [{ id: 'a', text: 'hello', value: -5 }],
        });
        writeAllSettings(directories, settings);

        const keyOf = body => JSON.stringify([body.content, body.add_special ?? null]);
        const generate = async () => {
            const start = tokenizeBodies().length;
            const leaf = (await loadBranch(user.store, { avatar: avatar }, 'store-chat')).branch.leaf_id;
            const built = await buildRawActionTextCompletionRequest(directories, {
                request: /** @type {any} */ ({ body: { api_type: 'llamacpp' }, user: { directories } }),
                characterAvatar: avatar, chat: await chatOf(avatar, leaf), nodeId: leaf, type: 'normal',
            });
            return { built, sent: tokenizeBodies().slice(start) };
        };

        try {
            const first = await generate();
            assert.ok(first.sent.length > 0, 'first generation tokenizes');
            assert.ok(first.built.params.prompt.includes('The lighthouse stands on a black rock.'), 'world info entry active');
            assert.ok(first.built.params.prompt.includes('The light, always.'), 'example messages in prompt');
            assert.ok(first.sent.some(body => body.content.includes('forbidden')), 'banned string encoded');
            assert.ok(first.sent.some(body => body.content.includes('hello')), 'bias entry encoded');
            await writeBack(directories, first.built.tokenCountRows);

            const firstKeys = new Set(first.sent.map(keyOf));
            const second = await generate();
            assert.deepEqual(second.sent.filter(body => firstKeys.has(keyOf(body))), [], 'second generation: no re-tokenize');
            assert.deepEqual(second.built.params, first.built.params, 'same prompt, banned ids and logit_bias');

            props.build_info = 'b2-store';
            const rebuilt = await generate();
            assert.deepEqual(new Set(rebuilt.sent.map(keyOf)), firstKeys, 'same (content, add_special) as first generation');
            assert.deepEqual(rebuilt.built.params, first.built.params);
            props.build_info = 'b1-store';

            await writeBack(directories, second.built.tokenCountRows);
            const edited = branch.messages[4];
            const newText = 'My grandmother, stone by patient stone.';
            const editResult = await editMessage(user.store, { avatar: avatar }, edited.node_id, { ...edited, mes: newText });
            assert.equal(editResult.ok, true, editResult.reason);
            const afterEdit = await generate();
            assert.ok(afterEdit.sent.length > 0, 'edited text tokenized');
            assert.deepEqual(afterEdit.sent.filter(body => !body.content.includes(newText)).map(body => body.content), [],
                'every /tokenize has the edited text');
        } finally {
            backend.server.close();
            writeAllSettings(directories, buildSettingsFixture());
        }
    });

    const written = new Map();
    const realWriteBack = user.store.tokens.writeBack.bind(user.store.tokens);
    user.store.tokens.writeBack = async (pending, now) => {
        for (const [table, rows] of [['token_counts', pending.counts ?? []], ['token_ids', pending.ids ?? []]]) {
            for (const { identity, hash } of rows) {
                if (!written.has(identity)) written.set(identity, { token_counts: new Set(), token_ids: new Set() });
                written.get(identity)[table].add(hash);
            }
        }
        return realWriteBack(pending, now);
    };
    async function storedRowsUnder(identity) {
        const w = written.get(identity);
        return w ? w.token_counts.size + w.token_ids.size : 0;
    }

    let writeBackChats = 0;
    async function setUpWriteBackGeneration(props, onCompletion) {
        const name = `WriteBack${++writeBackChats}`;
        const avatar = await writeCharacter(`${name}.png`, { name, data: { name, description: `${name} tends the garden.`, first_mes: 'Hello.' } });
        await saveBranch(user.store, { avatar: avatar }, 'write-back-chat', [
            { chat_metadata: {} },
            { name, is_user: false, mes: 'Hello.', send_date: 1, extra: {} },
            { name: 'Tester', is_user: true, mes: 'What grows here?', send_date: 2, extra: {} },
            { name, is_user: false, mes: 'Roses, mostly.', send_date: 3, extra: {} },
        ]);
        const branch = await loadBranch(user.store, { avatar: avatar }, 'write-back-chat');
        const urls = [];
        const requests = [];
        const backend = await startFakeBackend((req, res, body) => {
            urls.push(req.url);
            requests.push({ url: req.url, body });
            if (req.url.startsWith('/props')) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify(props));
            }
            if (req.url === '/tokenize') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ tokens: Array.from(Buffer.from(JSON.parse(body).content), (_, i) => i) }));
            }
            if (req.url === '/completion') return onCompletion(req, res, body);
            res.writeHead(500);
            res.end('no');
        });
        const settings = buildSettingsFixture();
        settings.power_user.tokenizer = 99;
        Object.assign(settings.textgenerationwebui_settings, {
            type: 'llamacpp',
            llamacpp_model: '',
            server_urls: { llamacpp: backend.url },
            logit_bias: [{ id: 'a', text: 'thorn', value: -5 }],
        });
        writeAllSettings(directories, settings);
        return {
            backend, urls, requests,
            body: { owner_id: avatar, character_avatar: avatar, node_id: branch.branch.leaf_id, type: 'normal', user_message: { is_user: true, name: 'User', mes: 'Any tulips?' } },
        };
    }

    for (const stream of [false, true]) {
        await tokenizerCase(`llama.cpp /generate (${stream ? 'stream' : 'non-stream'}): counts stored after backend request`, async () => {
            const props = { model_alias: 'write-back-model', model_path: '/models/write-back-model.gguf', build_info: `b-write-back-${stream}` };
            let rowsWhenReceived = null;
            const identity = `llamacpp:${JSON.stringify([props.model_path, props.build_info])}`;
            const { backend, urls, body } = await setUpWriteBackGeneration(props, async (_req, res) => {
                rowsWhenReceived = await storedRowsUnder(identity);
                if (stream) {
                    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
                    res.write(`data: ${JSON.stringify({ content: 'Yes.', stop: false })}\n\n`);
                    return res.end(`data: ${JSON.stringify({ content: '', stop: true })}\n\n`);
                }
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ content: 'Yes.', choices: [{ text: 'Yes.' }] }));
            });
            try {
                const { status } = stream
                    ? await postGenerateStreamBytes(buildTestApp(), { ...body, stream: true })
                    : await postGenerate(buildTestApp(), body);
                assert.equal(status, 200);
                assert.ok(urls.includes('/tokenize'), 'generation tokenized');
                assert.ok(urls.includes('/completion'), 'backend received request');
                assert.equal(rowsWhenReceived, 0, 'nothing stored before backend request');
                await waitFor(async () => (await storedRowsUnder(identity)) > 0);
            } finally {
                backend.server.close();
                writeAllSettings(directories, buildSettingsFixture());
            }
        });
    }

    await tokenizerCase('llama.cpp /generate: request throws before send: nothing stored', async () => {
        const props = { model_alias: 'write-back-model', model_path: '/models/write-back-model.gguf', build_info: 'b-write-back-throws' };
        const identity = `llamacpp:${JSON.stringify([props.model_path, props.build_info])}`;
        const { backend, urls, body } = await setUpWriteBackGeneration(props, (_req, res) => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ content: 'Yes.', choices: [{ text: 'Yes.' }] }));
        });
        let rejected = 0;
        const restoreOutgoing = await mockOutgoing(async (url, init, realFetch) => {
            if (String(url).endsWith('/completion')) {
                rejected++;
                throw new Error('refused before sending');
            }
            return realFetch(url, init);
        });
        try {
            const { data } = await postGenerate(buildTestApp(), body);
            assert.equal(data.error, true, 'generation failed');
            assert.equal(rejected, 1, 'backend request threw');
            assert.ok(urls.includes('/tokenize'), 'generation tokenized');
            assert.ok(!urls.includes('/completion'), 'backend got no request');
            await new Promise(resolve => setTimeout(resolve, 200));
            assert.equal(await storedRowsUnder(identity), 0, 'nothing stored');
        } finally {
            restoreOutgoing();
            backend.server.close();
            writeAllSettings(directories, buildSettingsFixture());
        }
    });

    await tokenizerCase('llama.cpp /generate, token table read failure: fresh-count prompt and bias, generation ok', async () => {
        const props = { model_alias: 'write-back-model', model_path: '/models/write-back-model.gguf', build_info: 'b-read-fails' };
        const identity = `llamacpp:${JSON.stringify([props.model_path, props.build_info])}`;
        const completions = [];
        const { backend, urls, body } = await setUpWriteBackGeneration(props, (_req, res, completionBody) => {
            completions.push(JSON.parse(completionBody));
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ content: 'Yes.', choices: [{ text: 'Yes.' }] }));
        });
        const tokens = user.store.tokens;
        const realRead = tokens.read;
        try {
            const fresh = await postGenerate(buildTestApp(), body);
            assert.equal(fresh.status, 200);
            await waitFor(async () => (await storedRowsUnder(identity)) > 0);
            const freshTokenizes = urls.filter(url => url === '/tokenize').length;
            urls.length = 0;

            tokens.read = async () => {
                throw new Error('token table read failed (test)');
            };
            const failing = await postGenerate(buildTestApp(), body);
            tokens.read = realRead;
            assert.equal(failing.status, 200);
            assert.notEqual(failing.data?.error, true, 'generation ok');
            assert.equal(completions.length, 2, 'backend got both requests');
            assert.equal(completions[1].prompt, completions[0].prompt, 'same prompt');
            assert.deepEqual(completions[1].logit_bias, completions[0].logit_bias, 'same bias');
            assert.equal(urls.filter(url => url === '/tokenize').length, freshTokenizes, 'all counted and encoded fresh');
        } finally {
            tokens.read = realRead;
            backend.server.close();
            writeAllSettings(directories, buildSettingsFixture());
        }
    });

    assert.deepEqual(tokenizerCaseFailures, [], 'tokenizer resolution cases');

    console.log('text-completions.test.js: all assertions passed');
}

test('text-completions', async () => {
    try {
        await run();
    } finally {
        await user.close();
    }
});
