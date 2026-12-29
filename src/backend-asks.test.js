import assert from 'node:assert/strict';
import net from 'node:net';
import { serve, sleep } from 'bun';
import { afterEach, test } from 'bun:test';

const { TEXTGEN_TYPES } = await import('./constants.js');
const {
    FAILURE_KEPT_MS, ServerNotReady, askAfresh, askAgainWhile, askServer, forgetServers, isFailing, onServerReady, recoveriesOf,
} = await import('./backend-asks.js');
const { fetchLlamaCppProps } = await import('./llamacpp-props.js');
const { lookupBackendModel } = await import('./backend-status.js');
const { lookupCustomLlamaCppModel } = await import('./custom-llamacpp.js');
const { encodeWithTokenizer, resolveTokenizer } = await import('./tokenizer-resolve.js');

/** @returns {Promise<string>} */
function closedPortUrl() {
    return new Promise((resolve, reject) => {
        const probe = net.createServer();
        probe.once('error', reject);
        probe.listen(0, '127.0.0.1', () => {
            const { port } = /** @type {net.AddressInfo} */ (probe.address());
            probe.close(() => resolve(`http://127.0.0.1:${port}`));
        });
    });
}

/** @type {(() => void)[]} */
const cleanups = [];
afterEach(() => {
    askAgainWhile(() => false);
    forgetServers();
    for (const clean of cleanups.splice(0)) clean();
});

/** A model's server that is loading until `state.isLoading` is false. */
function modelServer({ listsWhileLoading = false } = {}) {
    /** @type {string[]} */
    const asked = [];
    const state = { isLoading: true, status: 503 };
    const server = serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch(request) {
            const { pathname } = new URL(request.url);
            asked.push(pathname);
            const isList = pathname === '/v1/models';
            if (state.isLoading && !(isList && listsWhileLoading)) return new Response('{}', { status: state.status });
            if (isList) return Response.json({ data: [{ id: 'the-model' }] });
            if (pathname === '/props') return Response.json({ model_path: '/the-model.gguf', build_info: 'b1' });
            return Response.json({ tokens: [1, 2] });
        },
    });
    cleanups.push(() => void server.stop(true));
    return { url: `http://127.0.0.1:${server.port}`, asked, state };
}

/** Moves the clock past the time a failure is remembered. */
function passFailure() {
    const real = Date.now;
    Date.now = () => real() + FAILURE_KEPT_MS;
    cleanups.push(() => { Date.now = real; });
}

/** @param {string} url */
const askTokens = url => askServer(`${url}/tokenize`, { method: 'POST', body: '{"content":"a b"}' }, { server: url });

/**
 * @param {() => Promise<void>} fn
 * @returns {Promise<string[]>}
 */
async function consoleLinesOf(fn) {
    const methods = /** @type {const} */ (['log', 'info', 'warn', 'error', 'debug']);
    const saved = methods.map(name => console[name]);
    /** @type {string[]} */
    const lines = [];
    for (const name of methods) {
        console[name] = (...args) => {
            lines.push(...args.map(arg => arg instanceof Error ? String(arg.stack) : typeof arg === 'string' ? arg : JSON.stringify(arg)).join(' ').split('\n'));
        };
    }
    try {
        await fn();
    } finally {
        methods.forEach((name, i) => { console[name] = saved[i]; });
    }
    return lines;
}

test('logs an unreachable llama.cpp once without a stack trace', async () => {
    const url = await closedPortUrl();
    const lines = await consoleLinesOf(async () => {
        assert.equal(await fetchLlamaCppProps({ url, model: '' }), null);
        assert.equal(await lookupBackendModel({ api: 'textgenerationwebui', type: TEXTGEN_TYPES.LLAMACPP, url }), null);
        assert.equal(await lookupCustomLlamaCppModel({ url, headers: {} }), null);
        const remote = /** @type {any} */ ({ kind: 'remote', name: 'API (Text Completion)', llamaCpp: { url, model: '', headers: {} } });
        for (let i = 0; i < 3; i++) {
            assert.equal(await encodeWithTokenizer(remote, `Text ${i}`), null);
        }
    });
    assert.equal(lines.length, 1, `expected one line, got:\n${lines.join('\n')}`);
    assert.ok(lines[0].includes(url));
    assert.match(lines[0], /ECONNREFUSED/);
});

const request = /** @type {any} */ ({ body: {}, user: { directories: { root: '/nowhere' } } });
for (const type of [TEXTGEN_TYPES.LLAMACPP, TEXTGEN_TYPES.VLLM, TEXTGEN_TYPES.TABBY, TEXTGEN_TYPES.KOBOLDCPP]) {
    test(`${type}: one request while the server is loading, however many texts there are`, async () => {
        const { url, asked } = modelServer();
        const options = { request, textgenBaseUrl: url, textgenModel: '', textgenApiType: type };
        const lines = await consoleLinesOf(async () => {
            const resolved = await resolveTokenizer({ api: 'textgenerationwebui', type, url, model: '' });
            await Promise.all(Array.from({ length: 200 }, (_, i) => encodeWithTokenizer(resolved, `Text ${i}`, options)));
        });
        assert.equal(asked.length, 1, asked.join(' '));
        assert.equal(lines.length, 1, lines.join('\n'));
        assert.match(lines[0], /isn't ready \(503/);
    });
}

test('remembers a failure for a while, for every spelling of the address', async () => {
    const { url, asked } = modelServer();
    await consoleLinesOf(async () => {
        await assert.rejects(askTokens(url), ServerNotReady);
        for (const spelling of [`${url}/`, `${url}/v1`, `${url.replace('127.0.0.1', 'localhost')}/api`]) {
            assert.equal(isFailing(spelling), true);
            await assert.rejects(askServer(`${url}/props`, {}, { server: spelling }), ServerNotReady);
        }
        assert.equal(asked.length, 1);
        passFailure();
        await assert.rejects(askTokens(url), ServerNotReady);
    });
    assert.equal(asked.length, 2);
});

test('asks what the user asks for although the server just failed', async () => {
    const { url, asked } = modelServer();
    await consoleLinesOf(async () => {
        await assert.rejects(askTokens(url), ServerNotReady);
        const reply = await askServer(`${url}/v1/models`, {}, { server: url, always: true });
        assert.equal(reply.status, 503);
        askAfresh(url);
        await assert.rejects(askTokens(url), ServerNotReady);
    });
    assert.equal(asked.length, 3);
});

test('says once that the server is ready again, and tells listeners', async () => {
    const { url, state } = modelServer();
    let told = 0;
    onServerReady(() => { told++; });
    const lines = await consoleLinesOf(async () => {
        await assert.rejects(askTokens(url), ServerNotReady);
        state.isLoading = false;
        askAfresh(url);
        await Promise.all(Array.from({ length: 50 }, () => askTokens(url)));
    });
    assert.equal(lines.length, 2, lines.join('\n'));
    assert.match(lines[1], /ready again/);
    assert.equal(told, 1);
    assert.equal(recoveriesOf(url), 1);
    assert.equal(isFailing(url), false);
});

test('does not take a llama.cpp that lists its models while it loads for ready', async () => {
    const { url, state } = modelServer({ listsWhileLoading: true });
    const lines = await consoleLinesOf(async () => {
        assert.equal(await fetchLlamaCppProps({ url, model: '' }), null);
        askAfresh(url);
        await lookupBackendModel({ api: 'textgenerationwebui', type: TEXTGEN_TYPES.LLAMACPP, url });
        await sleep(50);
        assert.equal(isFailing(url), true);
        state.isLoading = false;
        askAfresh(url);
        assert.notEqual(await fetchLlamaCppProps({ url, model: '' }), null);
    });
    assert.equal(lines.length, 2, lines.join('\n'));
});

test('asks a server that failed again by itself only while somebody is there', async () => {
    const { url, asked, state } = modelServer();
    await consoleLinesOf(async () => {
        await assert.rejects(askTokens(url), ServerNotReady);
        state.isLoading = false;
        await sleep(FAILURE_KEPT_MS + 500);
        assert.equal(asked.length, 1);
        askAgainWhile(() => true);
        await sleep(FAILURE_KEPT_MS + 500);
        assert.equal(asked.length, 2);
        assert.equal(isFailing(url), false);
    });
});

test('does not take another error for a server that is not ready', async () => {
    const { url, asked, state } = modelServer();
    state.status = 500;
    for (let i = 0; i < 2; i++) assert.equal((await askTokens(url)).status, 500);
    assert.equal(asked.length, 2);
    assert.equal(isFailing(url), false);
});

test('sends and logs nothing when no URL is set', async () => {
    const lines = await consoleLinesOf(async () => {
        assert.equal(await fetchLlamaCppProps({ url: '', model: '' }), null);
        for (const type of [TEXTGEN_TYPES.LLAMACPP, TEXTGEN_TYPES.OOBA]) {
            assert.equal(await lookupBackendModel({ api: 'textgenerationwebui', type, url: '' }), null);
        }
        for (const type of [TEXTGEN_TYPES.LLAMACPP, TEXTGEN_TYPES.OOBA]) {
            const resolved = await resolveTokenizer({ api: 'textgenerationwebui', type, url: '', model: '' });
            assert.notEqual(resolved.kind, 'remote');
        }
    });
    assert.deepEqual(lines, []);
});
