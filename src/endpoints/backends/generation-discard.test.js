import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import express from 'express';

import { write as writeCard } from '../../character-card-parser.js';
import '../../fetch-patch.js';
import { streamAsSetting } from '../../../tests/util/stream-as-setting.js';
import { handleGenerationDiscard, handleGenerationStop } from '../../generation-stop.js';
import { routerWithGenerate } from '../../../tests/util/router-with-generate.js';
import { test } from 'bun:test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const { router: textCompletionsRouter, generateTextCompletion } = await import('./text-completions.js');
const { router: chatCompletionsRouter, generateChatCompletion } = await import('./chat-completions.js');
const textRouter = routerWithGenerate(textCompletionsRouter, generateTextCompletion);
const chatRouter = routerWithGenerate(chatCompletionsRouter, generateChatCompletion);
const { writeAllSettings } = await import('../../settings-store.js');
const { CompactStreamDecoder } = await import('../../../public/scripts/llamacpp-compact-stream.js');
const { newSessionKey } = await import('../../chat-engine.js');
const { SESSION_HEADER } = await import('../../request-session.js');
const { convertedUser, writeLibraryCard, seedMessages, sessionPath, repliesOf, treeOf } = await import('../../../tests/converted-user.fixture.js');

const user = await convertedUser('st-generation-discard-test-');
const { directories } = user;
globalThis.DATA_ROOT = user.dataRoot;

const baseImage = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'public', 'img', 'ai4.png'));

async function writeCharacter(avatar, name) {
    const card = {
        spec: 'chara_card_v2', spec_version: '2.0', name, description: '', personality: '', scenario: '',
        first_mes: '', mes_example: '', avatar,
        data: {
            name, description: '', personality: '', scenario: '', first_mes: 'Hi.', mes_example: '',
            system_prompt: '', post_history_instructions: '', character_version: '', creator_notes: '',
            alternate_greetings: [], extensions: {},
        },
    };
    const cardJson = JSON.stringify(card);
    await writeLibraryCard(user, avatar, cardJson, writeCard(baseImage, cardJson));
    return avatar;
}

function textSettings(type, url) {
    return {
        main_api: 'textgenerationwebui',
        username: 'Tester', amount_gen: 100, max_context: 4096,
        power_user: { instruct: { enabled: false }, context: {}, reasoning: {}, sysprompt: {} },
        world_info: { globalSelect: [], charLore: [] }, world_info_settings: {},
        textgenerationwebui_settings: { type, generic_model: 'test-model-7b', temp: 0.9, server_urls: { [type]: url } },
        extension_settings: { note: {}, cfg: {} },
    };
}

function chatSettings(url) {
    return {
        main_api: 'openai',
        username: 'Tester',
        power_user: { pin_examples: false, request_token_probabilities: false },
        world_info: { globalSelect: [], charLore: [] },
        oai_settings: {
            chat_completion_source: 'custom', custom_model: 'test-model', custom_url: url,
            openai_max_context: 4096, openai_max_tokens: 300, temp_openai: 1, freq_pen_openai: 0, pres_pen_openai: 0, top_p_openai: 1,
            prompts: [
                { identifier: 'main', name: 'Main Prompt', role: 'system', content: 'You are {{char}}.', system_prompt: true },
                { identifier: 'chatHistory', name: 'Chat History', role: 'system', content: '', system_prompt: true },
            ],
            prompt_order: [{ character_id: 100000, order: [{ identifier: 'main', enabled: true }, { identifier: 'chatHistory', enabled: true }] }],
        },
    };
}

/**
 * @param {{ count?: number, delayMs?: number, format: (text: string, last: boolean) => string, holdTokenizeAfterEnd?: boolean }} options
 *   holdTokenizeAfterEnd: once the reply has ended, /tokenize answers only when `state.release()` is called
 */
async function startPacedBackend({ count = 30, delayMs = 60, format, holdTokenizeAfterEnd = false }) {
    /** @type {() => void} */
    let release = () => {};
    const released = new Promise(resolve => { release = () => resolve(undefined); });
    const state = { written: 0, closedEarly: false, finished: false, tokenizeHeld: false, release };
    const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', async () => {
            const route = (req.url ?? '').split('?')[0];
            const json = (value) => {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(value));
            };
            if (route === '/props') return json({ model_path: '/models/discard.gguf', build_info: 'b-discard', default_generation_settings: { n_ctx: 8192 } });
            if (route === '/tokenize') {
                if (holdTokenizeAfterEnd && state.finished) {
                    state.tokenizeHeld = true;
                    await released;
                }
                return json({ tokens: String(JSON.parse(body || '{}').content ?? '').split(/(?=\s)/).filter(Boolean).map((_, i) => i) });
            }
            if (route.endsWith('/models')) return json({ data: [] });
            req.socket.on('close', () => {
                if (!state.finished) state.closedEarly = true;
            });
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            for (let i = 0; i < count; i++) {
                if (state.closedEarly) return;
                res.write(format(`w${i} `, false));
                state.written++;
                await new Promise(resolve => setTimeout(resolve, delayMs));
            }
            state.finished = true;
            res.end(format('', true));
        });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return { server, state, url: `http://127.0.0.1:${server.address().port}` };
}

const llamaFormat = (content, stop) => `data: ${JSON.stringify({ content, stop })}\n\n`;
const chatFormat = (content, last) => last ? 'data: [DONE]\n\n' : `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;

function startApp(router) {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        req.user = { directories, profile: { handle: req.get('X-Test-User') ?? 'u' } };
        next();
    });
    app.use(streamAsSetting());
    app.post('/generate/stop/:id', handleGenerationStop);
    app.post('/generate/discard/:id', handleGenerationDiscard);
    app.use('/', router);
    const server = app.listen(0, '127.0.0.1');
    return new Promise(resolve => server.once('listening', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` })));
}

async function closeApp(server) {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
}

let branches = 0;

async function newBranch(avatar) {
    const session = newSessionKey();
    const [greeting] = await seedMessages(user.store, { avatar }, null, [{ name: 'Rex', is_user: false, mes: `Hello there. (${++branches})`, send_date: 1, extra: {} }], { session });
    return { session, leaf: greeting, messages: await sessionPath(user.store, { avatar }, session) };
}

async function waitFor(check, timeoutMs = 5000) {
    const deadline = Date.now() + timeoutMs;
    for (; ;) {
        const result = await check();
        if (result) return result;
        if (Date.now() > deadline) throw new Error('waitFor() timed out');
        await new Promise(resolve => setTimeout(resolve, 10));
    }
}

/**
 * Starts a streamed reply and reads it until `until` holds of what it streamed.
 * @returns {Promise<{ id: string, branch: any, streamed: { text: string, nodeId: string|null }, drain: () => Promise<void> }>}
 */
async function startReply({ base, avatar, until = (/** @type {{ text: string }} */ s) => s.text !== '' }) {
    const branch = await newBranch(avatar);
    const id = randomUUID();
    const res = await fetch(`${base}/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Generation-Id': id, [SESSION_HEADER]: branch.session },
        body: JSON.stringify({ owner_id: avatar, character_avatar: avatar, node_id: branch.leaf, type: 'normal', user_message: { is_user: true, name: 'User', mes: 'Go on.' }, stream: true }),
    });
    assert.equal(res.status, 200);
    const reader = res.body.getReader();
    const decoder = new CompactStreamDecoder();
    const streamed = { text: '', nodeId: null, ended: false };
    const take = (events) => {
        for (const event of events) {
            if ('content' in event) streamed.text += event.content;
            else if (typeof event.control?.reply?.node_id === 'string') streamed.nodeId = event.control.reply.node_id;
        }
    };
    const readOne = async () => {
        const { value, done } = await reader.read();
        if (done) {
            take(decoder.flush());
            streamed.ended = true;
        } else take(decoder.push(value));
    };
    while (!until(streamed)) {
        assert.ok(!streamed.ended, 'the stream went on long enough');
        await readOne();
    }
    const drain = async () => { while (!streamed.ended) await readOne(); };
    return { id, branch, streamed, drain };
}

/**
 * What is stored after the generation's chat began: the session's path from its greeting, and every reply under the
 * message sent.
 */
async function storedAfter(avatar, branch) {
    const now = await sessionPath(user.store, { avatar }, branch.session);
    const added = now.slice(branch.messages.length);
    const sent = added.find(m => m.is_user);
    return {
        added: added.map(m => (m.is_user ? 'user' : 'reply')),
        repliesToSent: sent ? (await repliesOf(user.store, { avatar }, sent.node_id)).length : null,
    };
}

async function nodeExists(avatar, nodeId) {
    return (await user.store.chats.messageOf(await treeOf(user.store, { avatar }), nodeId)) !== null;
}

const post = (base, route, headers = {}) => fetch(`${base}${route}`, { method: 'POST', headers });

async function discardMidStream({ label, router, settings, format, avatar }) {
    const backend = await startPacedBackend({ format });
    writeAllSettings(directories, settings(backend.url));
    const { server, base } = await startApp(router);
    try {
        const { id, branch, streamed, drain } = await startReply({ base, avatar });

        assert.equal((await post(base, `/generate/discard/${id}`, { 'X-Test-User': 'mallory' })).status, 404, `${label}: another user can't discard it`);
        assert.equal(backend.state.closedEarly, false, `${label}: another user's discard did nothing`);

        const discard = await (await post(base, `/generate/discard/${id}`)).json();
        assert.deepEqual(discard, { state: 'discarded' }, `${label}: the discard answers discarded`);
        await waitFor(() => backend.state.closedEarly, 1000).catch(() => assert.fail(`${label}: the upstream request was closed`));
        await drain();
        assert.equal(streamed.nodeId, null, `${label}: the stream names no stored reply`);
        assert.deepEqual(await storedAfter(avatar, branch), { added: ['user'], repliesToSent: 0 }, `${label}: the message sent is stored, nothing of the reply`);

        const stop = await (await post(base, `/generate/stop/${id}`)).json();
        assert.deepEqual(stop, { state: 'discarded', reply: null }, `${label}: a stop after the discard stores nothing`);
        assert.deepEqual(await storedAfter(avatar, branch), { added: ['user'], repliesToSent: 0 }, `${label}: still nothing of the reply`);
    } finally {
        backend.server.close();
        await closeApp(server);
    }
}

async function run() {
    const avatar = await writeCharacter('Rex.png', 'Rex');

    await discardMidStream({ label: 'text-llamacpp', router: textRouter, settings: url => textSettings('llamacpp', url), format: llamaFormat, avatar });
    await discardMidStream({ label: 'chat-custom', router: chatRouter, settings: url => chatSettings(url), format: chatFormat, avatar });

    for (const order of ['stop first', 'discard first']) {
        const backend = await startPacedBackend({ format: llamaFormat });
        writeAllSettings(directories, textSettings('llamacpp', backend.url));
        const { server, base } = await startApp(textRouter);
        try {
            const { id, branch, drain } = await startReply({ base, avatar });
            const stopping = order === 'stop first' ? post(base, `/generate/stop/${id}`) : null;
            const discarding = post(base, `/generate/discard/${id}`);
            const stop = await (await (stopping ?? post(base, `/generate/stop/${id}`))).json();
            const discard = await (await discarding).json();
            await drain();
            assert.deepEqual(discard, { state: 'discarded' }, `${order}: the discard answers discarded`);
            assert.equal(stop.reply, null, `${order}: the stop answers with no stored reply`);
            assert.deepEqual(await storedAfter(avatar, branch), { added: ['user'], repliesToSent: 0 }, `${order}: nothing of the reply is stored`);
        } finally {
            backend.server.close();
            await closeApp(server);
        }
    }

    {
        const backend = await startPacedBackend({ count: 4, delayMs: 10, format: llamaFormat });
        writeAllSettings(directories, textSettings('llamacpp', backend.url));
        const { server, base } = await startApp(textRouter);
        try {
            const { id, branch, streamed } = await startReply({ base, avatar, until: s => s.ended });
            assert.ok(streamed.nodeId && await nodeExists(avatar, streamed.nodeId), 'ended: the reply was stored');
            assert.deepEqual(await (await post(base, `/generate/discard/${id}`)).json(), { state: 'discarded' });
            assert.equal(await nodeExists(avatar, streamed.nodeId), false, 'ended: the stored reply is removed');
            assert.deepEqual(await storedAfter(avatar, branch), { added: ['user'], repliesToSent: 0 }, 'ended: the session is back at the message sent');
            assert.deepEqual(await (await post(base, `/generate/discard/${id}`)).json(), { state: 'discarded' }, 'ended: a second discard finds nothing more to remove');
        } finally {
            backend.server.close();
            await closeApp(server);
        }
    }

    {
        const backend = await startPacedBackend({ count: 4, delayMs: 10, format: llamaFormat, holdTokenizeAfterEnd: true });
        writeAllSettings(directories, textSettings('llamacpp', backend.url));
        const { server, base } = await startApp(textRouter);
        try {
            const { id, branch, streamed, drain } = await startReply({ base, avatar, until: s => s.text.includes('w3') });
            await waitFor(() => backend.state.tokenizeHeld);
            const during = await storedAfter(avatar, branch);
            assert.deepEqual(during.added, ['user', 'reply'], 'storing: the reply is stored while it is being counted');
            const discard = await (await post(base, `/generate/discard/${id}`)).json();
            backend.state.release();
            await drain();
            assert.deepEqual(discard, { state: 'discarded' }, 'storing: the discard answers once the storing is undone');
            assert.equal(streamed.nodeId, null, 'storing: the stream names no stored reply');
            assert.deepEqual(await storedAfter(avatar, branch), { added: ['user'], repliesToSent: 0 }, 'storing: nothing of the reply is stored');
        } finally {
            backend.state.release();
            backend.server.close();
            await closeApp(server);
        }
    }

    assert.equal((await (async () => {
        const { server, base } = await startApp(textRouter);
        try {
            return (await post(base, `/generate/discard/${randomUUID()}`)).status;
        } finally {
            await closeApp(server);
        }
    })()), 404, 'an unknown generation is not found');

    console.log('generation-discard.test.js: all assertions passed');
}

test('generation-discard', async () => {
    try {
        await run();
    } finally {
        await user.close();
    }
});
