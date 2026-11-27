import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';

import express from 'express';

import { write as writeCard } from '../../character-card-parser.js';
import { streamAsSetting } from '../../../tests/util/stream-as-setting.js';
import { routerWithGenerate } from '../../../tests/util/router-with-generate.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const { router: textCompletionsRouter, generateTextCompletion } = await import('./text-completions.js');
const { router: generationRouter } = await import('../generation.js');
const { writeAllSettings } = await import('../../settings-store.js');
const { CompactStreamDecoder } = await import('../../../public/scripts/llamacpp-compact-stream.js');
const { reasoningOf } = await import('../../../public/scripts/reasoning-block.js');
const { SESSION_HEADER } = await import('../../request-session.js');
const { convertedUser, writeLibraryCard, saveBranch, loadBranch, sessionAt } = await import('../../../tests/converted-user.fixture.js');

const user = await convertedUser('st-reply-reasoning-split-test-');
const { directories } = user;
globalThis.DATA_ROOT = user.dataRoot;
after(() => user.close());

const router = routerWithGenerate(textCompletionsRouter, generateTextCompletion);
const AVATAR = 'Rex.png';
const OWNER = { avatar: AVATAR };

/**
 * @param {string} url
 * @param {{autoParse?: boolean}} [options]
 */
function settingsFor(url, { autoParse = true } = {}) {
    return {
        main_api: 'textgenerationwebui',
        username: 'Tester',
        amount_gen: 100,
        max_context: 4096,
        power_user: {
            instruct: { enabled: false },
            context: {},
            reasoning: { auto_parse: autoParse, prefix: '<think>', suffix: '</think>' },
            sysprompt: {},
        },
        world_info: { globalSelect: [], charLore: [] },
        world_info_settings: {},
        textgenerationwebui_settings: { type: 'generic', generic_model: 'test-model-7b', server_urls: { generic: url } },
        extension_settings: { note: {}, cfg: {} },
    };
}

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
 * A text completion backend that answers every request with the reply, whole or streamed in small pieces.
 * @param {string} reply
 */
async function startBackend(reply) {
    const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
            if (JSON.parse(body || '{}').stream !== true) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ choices: [{ text: reply }] }));
                return;
            }
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            for (let i = 0; i < reply.length; i += 4) res.write(`data: ${JSON.stringify({ choices: [{ text: reply.slice(i, i + 4) }] })}\n\n`);
            res.end('data: [DONE]\n\n');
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
    made.use('/api/backends/text-completions', router);
    made.use('/api/generation', generationRouter);
    return made;
}

/**
 * @param {string} urlPath
 * @param {object} body
 * @returns {Promise<{status: number, json: any, events: any[]}>} events: a streamed answer's, decoded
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
            const events = [...decoder.push(new Uint8Array(await res.arrayBuffer())), ...decoder.flush()];
            return { status: res.status, json: null, events };
        }
        return { status: res.status, json: await res.json(), events: [] };
    } finally {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
    }
}

/**
 * A chat of its own: the store keeps one node for the same message under the same parent, so each chat's first
 * message is told apart by the chat's name.
 * @param {string} name
 * @param {Record<string, any>[]} messages
 */
async function branch(name, messages) {
    const [first, ...rest] = messages;
    await saveBranch(user.store, OWNER, name, [{ chat_metadata: {} }, { ...first, mes: `${first.mes} (${name})` }, ...rest]);
    return loadBranch(user.store, OWNER, name);
}

/**
 * @param {string} name
 * @param {number} length
 */
async function storedAfter(name, length) {
    const deadline = Date.now() + 5000;
    for (; ;) {
        const loaded = await loadBranch(user.store, OWNER, name);
        if (loaded.messages.length === length || Date.now() > deadline) return loaded;
        await new Promise(resolve => setTimeout(resolve, 10));
    }
}

/**
 * @param {Record<string, any>} message
 */
function split(message) {
    return { mes: message.mes, reasoning: reasoningOf(message.extra), type: message.extra?.reasoning_type };
}

const REPLY = '<think>\nWeighing the road.\n</think>\n\nTwo days on foot.';
const SPLIT = { mes: 'Two days on foot.', reasoning: 'Weighing the road.', type: 'parsed' };

for (const stream of [false, true]) {
    const how = stream ? 'streamed' : 'whole';

    test(`a sent message's reply is stored with its reasoning split off (${how})`, async () => {
        const backend = await startBackend(REPLY);
        writeAllSettings(directories, settingsFor(backend.url));
        try {
            const name = `send-${how}`;
            const before = await branch(name, [{ name: 'Rex', is_user: false, mes: 'Hello.', send_date: 1, extra: {} }]);
            const { status } = await post('/api/backends/text-completions/generate', {
                owner_id: AVATAR, character_avatar: AVATAR, node_id: before.branch.leaf_id,
                type: 'normal', user_message: { is_user: true, name: 'Tester', mes: 'How far is it?' }, stream,
            });
            assert.equal(status, 200);
            const after = await storedAfter(name, before.messages.length + 2);
            assert.deepEqual(split(after.messages[after.messages.length - 1]), SPLIT);
        } finally {
            await backend.close();
        }
    });

    for (const type of ['swipe', 'regenerate']) {
        test(`a ${type}'s new alternative is stored with its reasoning split off (${how})`, async () => {
            const backend = await startBackend(REPLY);
            writeAllSettings(directories, settingsFor(backend.url));
            try {
                const name = `${type}-${how}`;
                const before = await branch(name, [
                    { name: 'Tester', is_user: true, mes: 'How far is it?', send_date: 1, extra: {} },
                    { name: 'Rex', is_user: false, mes: 'Far.', send_date: 2, extra: {} },
                ]);
                const { status } = await post('/api/backends/text-completions/generate', {
                    owner_id: AVATAR, character_avatar: AVATAR, node_id: before.branch.leaf_id, type, is_swipe: true, stream,
                });
                assert.equal(status, 200);
                const swipes = await user.store.chats.swipes({ node_id: before.branch.leaf_id });
                const made = swipes.swipes.find(s => s.node_id !== before.branch.leaf_id);
                assert.ok(made, 'the new alternative is stored');
                assert.deepEqual(split(made), SPLIT);
            } finally {
                await backend.close();
            }
        });
    }

    test(`a continued message is stored with the reasoning it now closes split off (${how})`, async () => {
        const backend = await startBackend(' road.\n</think>\n\nTwo days on foot.');
        writeAllSettings(directories, settingsFor(backend.url));
        try {
            const name = `continue-${how}`;
            const before = await branch(name, [
                { name: 'Tester', is_user: true, mes: 'How far is it?', send_date: 1, extra: {} },
                { name: 'Rex', is_user: false, mes: '<think>\nWeighing the', send_date: 2, extra: {} },
            ]);
            const { status } = await post('/api/backends/text-completions/generate', {
                owner_id: AVATAR, character_avatar: AVATAR, node_id: before.branch.leaf_id, type: 'continue', is_continue: true, stream,
            });
            assert.equal(status, 200);
            const after = await storedAfter(name, before.messages.length);
            assert.deepEqual(split(after.messages[after.messages.length - 1]), SPLIT);
        } finally {
            await backend.close();
        }
    });

    test(`an impersonation is answered split by the server and nothing is stored (${how})`, async () => {
        const backend = await startBackend('<think>What would I say?</think>I wave back.');
        writeAllSettings(directories, settingsFor(backend.url));
        try {
            const name = `impersonate-${how}`;
            const before = await branch(name, [{ name: 'Rex', is_user: false, mes: 'Hello.', send_date: 1, extra: {} }]);
            const { status, json, events } = await post('/api/backends/text-completions/generate', {
                owner_id: AVATAR, character_avatar: AVATAR, node_id: before.branch.leaf_id, type: 'impersonate', stream,
            });
            assert.equal(status, 200);
            const finished = stream ? events.find(e => e.control?.finished_reply)?.control.finished_reply : json.assistant_message;
            assert.deepEqual(finished, { mes: 'I wave back.', extra: { reasoning: 'What would I say?', reasoning_type: 'parsed' } });
            const after = await loadBranch(user.store, OWNER, name);
            assert.deepEqual(after.messages.map(m => m.mes), before.messages.map(m => m.mes), 'nothing is stored');
        } finally {
            await backend.close();
        }
    });
}

test('a quiet prompt is answered split by the server and nothing is stored', async () => {
    const backend = await startBackend('<think>Summing up.</think>They talked.');
    writeAllSettings(directories, settingsFor(backend.url));
    try {
        const before = await branch('quiet', [{ name: 'Rex', is_user: false, mes: 'Hello.', send_date: 1, extra: {} }]);
        const { status, json } = await post('/api/backends/text-completions/generate', {
            owner_id: AVATAR, character_avatar: AVATAR, node_id: before.branch.leaf_id, type: 'quiet', quiet_prompt: 'Summarize.', stream: false,
        });
        assert.equal(status, 200);
        assert.deepEqual(json.assistant_message, { mes: 'They talked.', extra: { reasoning: 'Summing up.', reasoning_type: 'parsed' } });
        assert.equal(json.assistant_node_id, undefined);
        const after = await loadBranch(user.store, OWNER, 'quiet');
        assert.equal(after.messages.length, before.messages.length, 'nothing is stored');
    } finally {
        await backend.close();
    }
});

test('a raw generation is answered split by the server', async () => {
    const backend = await startBackend('<think>Checking.</think>{"ok":true}');
    writeAllSettings(directories, settingsFor(backend.url));
    try {
        const { status, json } = await post('/api/generation/raw', { character_avatar: AVATAR, prompt: 'Answer in JSON.' });
        assert.equal(status, 200);
        assert.deepEqual(json.assistant_message, { mes: '{"ok":true}', extra: { reasoning: 'Checking.', reasoning_type: 'parsed' } });
    } finally {
        await backend.close();
    }
});

test('with auto-parse off a reply is stored as generated', async () => {
    const backend = await startBackend(REPLY);
    writeAllSettings(directories, settingsFor(backend.url, { autoParse: false }));
    try {
        const before = await branch('no-parse', [{ name: 'Rex', is_user: false, mes: 'Hello.', send_date: 1, extra: {} }]);
        const { status } = await post('/api/backends/text-completions/generate', {
            owner_id: AVATAR, character_avatar: AVATAR, node_id: before.branch.leaf_id,
            type: 'normal', user_message: { is_user: true, name: 'Tester', mes: 'How far is it?' }, stream: false,
        });
        assert.equal(status, 200);
        const after = await storedAfter('no-parse', before.messages.length + 2);
        const reply = after.messages[after.messages.length - 1];
        assert.equal(reply.mes, REPLY.trim());
        assert.equal(reasoningOf(reply.extra), null);
    } finally {
        await backend.close();
    }
});
