import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { test } from 'bun:test';
import '../fetch-patch.js';

const { router: chatCompletionsRouter } = await import('./backends/chat-completions.js');
const { router: textCompletionsRouter } = await import('./backends/text-completions.js');
const { router: koboldRouter } = await import('./backends/kobold.js');
const { router: tokenizersRouter } = await import('./tokenizers.js');
const { rememberModelLists } = await import('../ui-wiring.js');
const { modelListOf } = await import('../model-lists.js');
const { koboldCppAt, rememberKoboldFlavor } = await import('../backend-status.js');
const { writeAllSettings, readAllSettings } = await import('../settings-store.js');
const { convertedUser } = await import('../../tests/converted-user.fixture.js');
const user = await convertedUser('st-connection-status-test-');
const { directories } = user;
globalThis.DATA_ROOT = user.dataRoot;

/**
 * A backend answering every request with `answer(path)`, recording the paths asked and the bodies sent.
 * @param {(path: string) => unknown} answer
 */
async function startBackend(answer) {
    /** @type {string[]} */
    const paths = [];
    /** @type {Record<string, string>} */
    const bodies = {};
    const server = http.createServer((req, res) => {
        paths.push(String(req.url));
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
            bodies[String(req.url)] = body;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(answer(String(req.url))));
        });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
    const address = /** @type {import('node:net').AddressInfo} */ (server.address());
    return { paths, bodies, url: `http://127.0.0.1:${address.port}`, close: () => new Promise(resolve => server.close(resolve)) };
}

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
    // @ts-ignore
    req.user = { directories, profile: { handle: 'u' } };
    next();
});
app.post('/chat/status', rememberModelLists);
app.use('/chat', chatCompletionsRouter);
app.use('/text', textCompletionsRouter);
app.use('/kobold', koboldRouter);
app.use('/tokenizers', tokenizersRouter);

/**
 * @param {string} route
 * @param {object} body
 */
async function post(route, body = {}) {
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const address = /** @type {import('node:net').AddressInfo} */ (server.address());
    try {
        const response = await fetch(`http://127.0.0.1:${address.port}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        return { status: response.status, body: await response.json().catch(() => null), saved: response.headers.get('X-ST-Settings-Saved') };
    } finally {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
    }
}

/**
 * @param {Record<string, any>} connection the settings' connection, at upstream's paths
 */
function settle(connection) {
    return writeAllSettings(directories, { username: 'Tester', power_user: {}, oai_settings: {}, textgenerationwebui_settings: {}, kai_settings: {}, ...connection });
}

test('a status check reads the connection from the settings, with the changes it carries', async () => {
    const models = { object: 'list', data: [{ id: 'model-a' }] };
    const first = await startBackend(() => models);
    const second = await startBackend(() => models);
    try {
        await settle({ main_api: 'openai', oai_settings: { chat_completion_source: 'custom', custom_url: first.url } });
        const checked = await post('/chat/status', { chat_completion_source: 'openai', custom_url: second.url });
        assert.equal(checked.status, 200);
        assert.deepEqual(checked.body.data, models.data, 'the models the server in the settings lists');
        assert.ok(first.paths.includes('/models'), 'the body names no connection: the settings do');
        assert.deepEqual(second.paths, []);
        await new Promise(resolve => setTimeout(resolve, 50));
        assert.deepEqual(modelListOf(directories, 'custom').map(model => model.id), ['model-a'], 'the list is kept for the source the settings name');

        const carried = await post('/chat/status', { settings_changes: { keys: { 'oai_settings.custom_url': second.url }, expectedHashes: {} } });
        assert.equal(carried.status, 200);
        assert.ok(carried.saved, 'the answer names the changes it saved');
        assert.ok(second.paths.includes('/models'), 'the URL the page changed and hasn\'t saved yet is checked');
        assert.equal(readAllSettings(directories).oai_settings.custom_url, second.url, 'and saved');

        await settle({ main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'generic', server_urls: { generic: first.url } } });
        assert.equal((await post('/chat/status')).status, 400, 'a text completion connection has no chat completion status');
    } finally {
        await first.close();
        await second.close();
    }
});

test('a text completion status check and props read the connection from the settings', async () => {
    const backend = await startBackend(path => (path === '/props' ? { chat_template: 'x', default_generation_settings: { n_ctx: 4096 } } : { object: 'list', data: [{ id: 'served' }] }));
    try {
        await settle({ main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'llamacpp', server_urls: { llamacpp: backend.url } } });
        const checked = await post('/text/status', { api_server: 'http://127.0.0.1:9', api_type: 'ooba' });
        assert.equal(checked.status, 200);
        assert.ok(backend.paths.includes('/v1/models'), 'the server in the settings is asked');
        const props = await post('/text/props', { api_server: 'http://127.0.0.1:9' });
        assert.equal(props.status, 200);
        assert.equal(props.body.default_generation_settings.n_ctx, 4096);
        assert.ok(backend.paths.includes('/props'));

        await settle({ main_api: 'openai', oai_settings: { chat_completion_source: 'claude' } });
        assert.equal((await post('/text/status')).status, 400, 'a chat completion connection has no text completion status');
    } finally {
        await backend.close();
    }
});

test('a KoboldAI status check asks the API at the URL in the settings', async () => {
    const backend = await startBackend(path => (path === '/api/v1/model' ? { result: 'kobold/model' } : path === '/api/v1/info/version' ? { result: '1.2.3' } : {}));
    try {
        await settle({ main_api: 'kobold', kai_settings: { api_server: `${backend.url}/api` } });
        const checked = await post('/kobold/status', { api_server: 'http://127.0.0.1:9/api' });
        assert.equal(checked.status, 200);
        assert.equal(checked.body.model, 'kobold/model');
        assert.ok(backend.paths.includes('/api/v1/model'));
    } finally {
        await backend.close();
    }
});

test('a model download goes to the TabbyAPI or Ollama server in the settings, with only what the download takes', async () => {
    const backend = await startBackend(path => (path === '/v1/auth/permission' ? { permission: 'admin' } : {}));
    try {
        await settle({ main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'ollama', server_urls: { ollama: backend.url } } });
        const pulled = await post('/text/ollama/download', { name: 'llama2:latest', api_server: 'http://127.0.0.1:9' });
        assert.equal(pulled.status, 200);
        assert.deepEqual(JSON.parse(backend.bodies['/api/pull']), { name: 'llama2:latest', stream: false });
        assert.equal((await post('/text/tabby/download', { repo_id: 'a/b' })).status, 400, 'the connection is Ollama, not TabbyAPI');

        await settle({ main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'tabby', server_urls: { tabby: backend.url } } });
        const downloaded = await post('/text/tabby/download', { repo_id: 'a/b', revision: 'main', api_server: 'http://127.0.0.1:9', avatar_url: 'x.png' });
        assert.equal(downloaded.status, 200);
        assert.deepEqual(JSON.parse(backend.bodies['/v1/download']), { repo_id: 'a/b', revision: 'main' });
    } finally {
        await backend.close();
    }
});

test('the OpenAI tokenizer routes count with the chat completion connection in the settings', async () => {
    const backend = await startBackend(path => (path === '/props' ? { default_generation_settings: { n_ctx: 4096 }, total_slots: 1, build_info: 'b1' } : path === '/tokenize' ? { tokens: [{ id: 7, piece: 'a' }, { id: 8, piece: 'b' }] } : {}));
    try {
        await settle({ main_api: 'openai', oai_settings: { chat_completion_source: 'custom', custom_url: backend.url, custom_model: 'served.gguf' } });
        const encoded = await post('/tokenizers/openai/encode?model=gpt-4o', { text: 'ab' });
        assert.deepEqual(encoded.body.ids, [7, 8], 'the llama.cpp server the settings name counts, not the model the query names');
        assert.ok(backend.paths.includes('/tokenize'));
    } finally {
        await backend.close();
    }
});

test('a save picking a KoboldAI server notes it as the picker shows it, until detection says otherwise', async () => {
    await (await import('../settings-document.js')).openSettingsDocument(directories, 'u');
    const url = 'http://127.0.0.1:9';
    try {
        const textgen = { main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'koboldcpp', server_urls: { koboldcpp: url } } };
        await settle(textgen);
        assert.equal(koboldCppAt(url), true, 'the text completion picker picks KoboldCpp');
        await settle({ main_api: 'kobold', kai_settings: { api_server: `${url}/api` } });
        assert.equal(koboldCppAt(url), false, 'KoboldAI\'s picker picks KoboldAI Classic');
        rememberKoboldFlavor(url, true);
        await settle({ main_api: 'kobold', kai_settings: { api_server: `${url}/api` }, power_user: { a: 1 } });
        assert.equal(koboldCppAt(url), true, 'a save leaving the pick as it was keeps what a detection found');
    } finally {
        await user.close();
    }
});
