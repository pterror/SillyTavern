import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, test } from 'bun:test';

import express from 'express';

import '../../fetch-patch.js';
import { write as writeCard } from '../../character-card-parser.js';
import { streamAsSetting } from '../../../tests/util/stream-as-setting.js';
import { routerWithGenerate } from '../../../tests/util/router-with-generate.js';
import { mockOutgoing } from '../../../tests/util/outgoing-mock.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** @type {Map<string, string>} where a fixed server's requests go instead, by its origin */
const redirected = new Map();
{
    await mockOutgoing(async (url, opts, realFetch) => {
        const target = new URL(String(url));
        const to = redirected.get(target.origin);
        return to ? realFetch(new URL(target.pathname + target.search, to), opts) : realFetch(url, opts);
    });
}

const textCompletions = await import('./text-completions.js');
const chatCompletions = await import('./chat-completions.js');
const { writeAllSettings } = await import('../../settings-store.js');
const { writeSecret, SECRET_KEYS } = await import('../secrets.js');
const { CompactStreamDecoder } = await import('../../../public/scripts/llamacpp-compact-stream.js');
const { reasoningOf } = await import('../../../public/scripts/reasoning-block.js');
const { SESSION_HEADER } = await import('../../request-session.js');
const { convertedUser, writeLibraryCard, saveBranch, loadBranch, sessionAt } = await import('../../../tests/converted-user.fixture.js');

const user = await convertedUser('st-reply-choices-test-');
const { directories } = user;
globalThis.DATA_ROOT = user.dataRoot;
afterAll(() => user.close());

const AVATAR = 'Rex.png';
const OWNER = { avatar: AVATAR };
const CHOICES = 3;
const REASONING = { auto_parse: true, prefix: '<think>', suffix: '</think>' };

{
    const baseImage = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'public', 'img', 'ai4.png'));
    const card = {
        spec: 'chara_card_v2', spec_version: '2.0', name: 'Rex', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', avatar: AVATAR,
        data: { name: 'Rex', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', system_prompt: '', post_history_instructions: '', character_version: '', creator_notes: '', alternate_greetings: [], extensions: {} },
    };
    const cardJson = JSON.stringify(card);
    await writeLibraryCard(user, AVATAR, cardJson, writeCard(baseImage, cardJson));
}

/**
 * The text choice `index` is generated with: the first is the shortest, so it ends while the others go on.
 * @param {number} index
 */
const choiceText = (index) => `<think>Plan ${index}.</think>Reply ${index}.${' More words.'.repeat(index)}`;
const choiceSplit = (/** @type {number} */ index) => ({ mes: `Reply ${index}.${' More words.'.repeat(index)}`, reasoning: `Plan ${index}.` });

/**
 * A backend that answers with `n` choices, whole or streamed with the choices' pieces interleaved, in the format the
 * path asks for.
 */
async function startBackend() {
    const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
            const request = JSON.parse(body || '{}');
            const count = Math.max(1, Number(request.n) || 1);
            const llamaCpp = (req.url ?? '').startsWith('/completion');
            const texts = Array.from({ length: count }, (_, i) => choiceText(i));
            if (request.stream !== true) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                if (llamaCpp) return res.end(JSON.stringify(count === 1 ? { content: texts[0], stop: true } : texts.map((content, index) => ({ index, content, stop: true }))));
                return res.end(JSON.stringify({ choices: texts.map((text, index) => ({ index, text, message: { role: 'assistant', content: text }, finish_reason: 'stop' })) }));
            }
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            const pieces = texts.map(text => text.match(/.{1,4}/gs) ?? []);
            const longest = Math.max(...pieces.map(p => p.length));
            for (let k = 0; k < longest; k++) {
                for (let index = 0; index < count; index++) {
                    const piece = pieces[index][k];
                    if (piece === undefined) continue;
                    const last = k === pieces[index].length - 1;
                    const event = llamaCpp
                        ? { index, content: piece, stop: false }
                        : { choices: [{ index, text: piece, delta: { content: piece } }] };
                    res.write(`data: ${JSON.stringify(event)}\n\n`);
                    if (last && llamaCpp) res.write(`data: ${JSON.stringify({ index, content: '', stop: true })}\n\n`);
                }
            }
            res.end(llamaCpp ? '' : 'data: [DONE]\n\n');
        });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    return { url, close: () => new Promise(resolve => server.close(resolve)) };
}

function app() {
    const made = express();
    made.use(express.json());
    made.use((req, _res, next) => {
        req.user = /** @type {any} */ ({ directories, profile: { handle: 'u' } });
        if (req.get(SESSION_HEADER)) return next();
        sessionAt(user.store, req.body?.node_id).then(session => {
            req.headers[SESSION_HEADER.toLowerCase()] = session ?? 'none';
            next();
        }, next);
    });
    made.use(streamAsSetting());
    made.use('/api/backends/text-completions', routerWithGenerate(textCompletions.router, textCompletions.generateTextCompletion));
    made.use('/api/backends/chat-completions', routerWithGenerate(chatCompletions.router, chatCompletions.generateChatCompletion));
    return made;
}

/**
 * @param {string} urlPath
 * @param {object} body
 * @returns {Promise<{status: number, json: any, events: any[]}>}
 */
async function post(urlPath, body) {
    const server = app().listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    try {
        const res = await fetch(`http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}${urlPath}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        if (res.headers.get('X-ST-Stream-Format') === 'compact-v1') {
            const decoder = new CompactStreamDecoder();
            return { status: res.status, json: null, events: [...decoder.push(new Uint8Array(await res.arrayBuffer())), ...decoder.flush()] };
        }
        return { status: res.status, json: await res.json(), events: [] };
    } finally {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
    }
}

function chatCompletionSettings(oai) {
    return {
        main_api: 'openai',
        username: 'Tester',
        power_user: { pin_examples: false, request_token_probabilities: false, reasoning: REASONING },
        world_info: { globalSelect: [], charLore: [] },
        oai_settings: {
            openai_max_context: 4096, openai_max_tokens: 300, temp_openai: 1, freq_pen_openai: 0, pres_pen_openai: 0, top_p_openai: 1, n: CHOICES,
            prompts: [{ identifier: 'main', name: 'Main Prompt', role: 'system', content: 'You are {{char}}.', system_prompt: true }, { identifier: 'chatHistory', name: 'Chat History', role: 'system', content: '', system_prompt: true }],
            prompt_order: [{ character_id: 100000, order: [{ identifier: 'main', enabled: true }, { identifier: 'chatHistory', enabled: true }] }],
            ...oai,
        },
    };
}

function textCompletionSettings(textgen) {
    return {
        main_api: 'textgenerationwebui',
        username: 'Tester', amount_gen: 100, max_context: 4096,
        power_user: { instruct: { enabled: false }, context: {}, reasoning: REASONING, sysprompt: {} },
        world_info: { globalSelect: [], charLore: [] }, world_info_settings: {},
        textgenerationwebui_settings: { n: CHOICES, ...textgen },
        extension_settings: { note: {}, cfg: {} },
    };
}

/** @type {{name: string, route: string, point: (url: string) => void, body?: object}[]} */
const BACKENDS = [
    { name: 'custom chat completion', route: 'chat-completions', point: url => writeAllSettings(directories, chatCompletionSettings({ chat_completion_source: 'custom', custom_model: 'm', custom_url: url })) },
    {
        name: 'custom chat completion with client tools', route: 'chat-completions',
        point: url => writeAllSettings(directories, chatCompletionSettings({ chat_completion_source: 'custom', custom_model: 'm', custom_url: url, function_calling: true })),
        body: { client_tools: [{ type: 'function', function: { name: 'open_curtains', description: 'Opens the curtains.', parameters: { type: 'object', properties: {} } } }] },
    },
    { name: 'OpenAI', route: 'chat-completions', point: url => writeAllSettings(directories, chatCompletionSettings({ chat_completion_source: 'openai', openai_model: 'gpt-4o', reverse_proxy: url, secret_id: writeSecret(directories, SECRET_KEYS.PROXY, 'k') })) },
    { name: 'Moonshot', route: 'chat-completions', point: url => writeAllSettings(directories, chatCompletionSettings({ chat_completion_source: 'moonshot', moonshot_model: 'kimi', reverse_proxy: url, secret_id: writeSecret(directories, SECRET_KEYS.PROXY, 'k') })) },
    { name: 'xAI', route: 'chat-completions', point: url => writeAllSettings(directories, chatCompletionSettings({ chat_completion_source: 'xai', xai_model: 'grok-test', reverse_proxy: url, secret_id: writeSecret(directories, SECRET_KEYS.PROXY, 'k') })) },
    {
        name: 'AI/ML API', route: 'chat-completions',
        point: (url) => {
            writeAllSettings(directories, chatCompletionSettings({ chat_completion_source: 'aimlapi', aimlapi_model: 'aimlapi-test' }));
            writeSecret(directories, SECRET_KEYS.AIMLAPI, 'k');
            redirected.set('https://api.aimlapi.com', url);
        },
    },
    {
        name: 'Azure OpenAI', route: 'chat-completions',
        point: (url) => {
            const secret_id = writeSecret(directories, SECRET_KEYS.AZURE_OPENAI, 'k');
            writeAllSettings(directories, chatCompletionSettings({ chat_completion_source: 'azure_openai', azure_openai_model: 'azure-test', azure_base_url: url, azure_deployment_name: 'd', azure_api_version: '2024-02-01', secret_id }));
        },
    },
    { name: 'vLLM', route: 'text-completions', point: url => writeAllSettings(directories, textCompletionSettings({ type: 'vllm', vllm_model: 'm', server_urls: { vllm: url } })) },
    { name: 'Aphrodite', route: 'text-completions', point: url => writeAllSettings(directories, textCompletionSettings({ type: 'aphrodite', aphrodite_model: 'm', server_urls: { aphrodite: url } })) },
    { name: 'TabbyAPI', route: 'text-completions', point: url => writeAllSettings(directories, textCompletionSettings({ type: 'tabby', tabby_model: 'm', server_urls: { tabby: url } })) },
    {
        name: 'Mancer', route: 'text-completions',
        point: (url) => {
            writeAllSettings(directories, textCompletionSettings({ type: 'mancer', mancer_model: 'm' }));
            writeSecret(directories, SECRET_KEYS.MANCER, 'k');
            redirected.set('https://neuro.mancer.tech', url);
        },
    },
    {
        name: 'InfermaticAI', route: 'text-completions',
        point: (url) => {
            writeAllSettings(directories, textCompletionSettings({ type: 'infermaticai', infermaticai_model: 'm' }));
            writeSecret(directories, SECRET_KEYS.INFERMATICAI, 'k');
            redirected.set('https://api.totalgpt.ai', url);
        },
    },
    { name: 'llama.cpp', route: 'text-completions', point: url => writeAllSettings(directories, textCompletionSettings({ type: 'llamacpp', server_urls: { llamacpp: url } })) },
];

/**
 * @param {Record<string, any>} message
 */
const split = (message) => ({ mes: message.mes, reasoning: reasoningOf(message.extra) });

for (const backend of BACKENDS) {
    for (const stream of [false, true]) {
        const how = stream ? 'streamed' : 'whole';
        test(`${backend.name}: each of ${CHOICES} choices is stored as its own swipe, its reasoning split off, the first shown (${how})`, async () => {
            const fake = await startBackend();
            backend.point(fake.url);
            try {
                const name = `${backend.name}-${how}`;
                await saveBranch(user.store, OWNER, name, [{ chat_metadata: {} }, { name: 'Rex', is_user: false, mes: `Hello (${name}).`, send_date: 1, extra: {} }]);
                const before = await loadBranch(user.store, OWNER, name);
                const { status, json } = await post(`/api/backends/${backend.route}/generate`, {
                    owner_id: AVATAR, character_avatar: AVATAR, node_id: before.branch.leaf_id,
                    type: 'normal', user_message: { is_user: true, name: 'Tester', mes: 'How far is it?' }, stream, ...backend.body,
                });
                assert.equal(status, 200, JSON.stringify(json));
                const afterSend = await loadBranch(user.store, OWNER, name);
                const reply = afterSend.messages[afterSend.messages.length - 1];
                assert.equal(afterSend.messages.length, before.messages.length + 2);
                assert.deepEqual(split(reply), choiceSplit(0), 'the first choice is the reply shown');
                const swipes = await user.store.chats.swipes({ node_id: reply.node_id });
                assert.deepEqual(
                    swipes.swipes.map(split),
                    Array.from({ length: CHOICES }, (_, i) => choiceSplit(i)),
                    'each choice is its own swipe, in order, with no text of another',
                );
                assert.equal(swipes.swipes[swipes.selected].node_id, reply.node_id);
                if (!stream) {
                    assert.deepEqual(json.reply.alternatives.map(split), Array.from({ length: CHOICES - 1 }, (_, i) => choiceSplit(i + 1)), 'the answer names the stored alternatives');
                }
            } finally {
                redirected.clear();
                await fake.close();
            }
        });
    }
}
