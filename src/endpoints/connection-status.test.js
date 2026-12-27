import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { test } from 'bun:test';
import '../fetch-patch.js';

const { router: textCompletionsRouter } = await import('./backends/text-completions.js');
const { markSettingsWrites, ui } = await import('../ui-wiring.js');
const { koboldCppAt, rememberKoboldFlavor } = await import('../backend-status.js');
const { writeAllSettings } = await import('../settings-store.js');
const { convertedUser } = await import('../../tests/converted-user.fixture.js');
const user = await convertedUser('st-connection-status-test-');
const { directories } = user;
globalThis.DATA_ROOT = user.dataRoot;
// Opened here, not by the debounced settings backup a carried change starts, which would switch `settle` from files to
// the document partway through a test.
await (await import('../settings-document.js')).openSettingsDocument(directories, 'u');

/**
 * Fake backend that responds with `answer(path)` and records request paths and bodies.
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
app.use('/text', textCompletionsRouter);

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

test('model download to settings TabbyAPI/Ollama server, minimal body', async () => {
    const backend = await startBackend(path => (path === '/v1/auth/permission' ? { permission: 'admin' } : {}));
    try {
        await settle({ main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'ollama', server_urls: { ollama: backend.url } } });
        const pulled = await post('/text/ollama/download', { name: 'llama2:latest', api_server: 'http://127.0.0.1:9' });
        assert.equal(pulled.status, 200);
        assert.deepEqual(JSON.parse(backend.bodies['/api/pull']), { name: 'llama2:latest', stream: false });
        assert.equal((await post('/text/tabby/download', { repo_id: 'a/b' })).status, 400, 'Ollama, not TabbyAPI');

        await settle({ main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'tabby', server_urls: { tabby: backend.url } } });
        const downloaded = await post('/text/tabby/download', { repo_id: 'a/b', revision: 'main', api_server: 'http://127.0.0.1:9', avatar_url: 'x.png' });
        assert.equal(downloaded.status, 200);
        assert.deepEqual(JSON.parse(backend.bodies['/v1/download']), { repo_id: 'a/b', revision: 'main' });
    } finally {
        await backend.close();
    }
});

test('KoboldAI pick saved as shown until detection overrides', async () => {
    await (await import('../settings-document.js')).openSettingsDocument(directories, 'u');
    const url = 'http://127.0.0.1:9';
    try {
        const textgen = { main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'koboldcpp', server_urls: { koboldcpp: url } } };
        await settle(textgen);
        assert.equal(koboldCppAt(url), true, 'text picker: KoboldCpp');
        await settle({ main_api: 'kobold', kai_settings: { api_server: `${url}/api` } });
        assert.equal(koboldCppAt(url), false, 'KoboldAI picker: KoboldAI Classic');
        rememberKoboldFlavor(url, true);
        await settle({ main_api: 'kobold', kai_settings: { api_server: `${url}/api` }, power_user: { a: 1 } });
        assert.equal(koboldCppAt(url), true, 'unchanged pick keeps detected type');
    } finally {
        await user.close();
    }
});

test('markSettingsWrites: a settings write outside the UI actions marks settings.live, which holds the status check', async () => {
    // The page shows the status of the connection it last read settings.live for; unmarked, a connection saved by
    // /api/settings/save-partial keeps the previous connection's status.
    const marked = [];
    const changed = ui.changed;
    ui.changed = (_user, keys) => { marked.push([...keys]); };
    const writes = express();
    writes.use((req, _res, next) => {
        // @ts-ignore
        req.user = { directories, profile: { handle: 'u' } };
        next();
    });
    writes.use(markSettingsWrites);
    writes.post('/api/settings/save-partial', (_req, res) => res.send({ result: 'ok' }));
    writes.post('/carried', (_req, res) => res.setHeader('X-ST-Settings-Saved', '{}').send({}));
    writes.post('/plain', (_req, res) => res.send({}));
    const server = writes.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const address = /** @type {import('node:net').AddressInfo} */ (server.address());
    try {
        for (const route of ['/api/settings/save-partial', '/carried', '/plain']) {
            await fetch(`http://127.0.0.1:${address.port}${route}`, { method: 'POST' });
        }
        await new Promise(resolve => setTimeout(resolve, 50));
        assert.equal(marked.length, 2, 'only the two settings writes');
        for (const keys of marked) assert.ok(keys.includes('settings.live') && keys.includes('settings'), JSON.stringify(keys));
    } finally {
        ui.changed = changed;
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
    }
});
