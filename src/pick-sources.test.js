import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import './fetch-patch.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';
import { mockOutgoing } from '../tests/util/outgoing-mock.js';

// The server reaches pick-sources.js through ui-wiring.js, which reads its exports as it loads; entering the import
// cycle (chat-completions.js -> … -> ui-wiring.js -> pick-sources.js) at pick-sources.js would read them too early.
await import('./ui-wiring.js');
const { connectionStatus, modelsSource, nanoGptProvidersSource, openRouterProvidersSource, openRouterQuantizationsSource, secretsSource, tokenizersSource } = await import('./pick-sources.js');
const { SecretManager } = await import('./endpoints/secrets.js');

const root = fs.mkdtempSync(path.join(testTmpdir(), 'pick-sources-test-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

/**
 * @param {Record<string, unknown>} values
 * @param {string} [handle]
 * @returns {import('@st/settings/server').LiveContext}
 */
const at = (values, handle = 'u') => /** @type {any} */ ({ context: { user: { handle, directories: { root, backups: root } } }, owner: null, values });

test('secrets lists the type’s keys by label, saves a typed key under the type’s entry, renames and removes', async () => {
    const custom = at({ 'connection/type': 'openai_compatible', 'connection/mode': 'chat' });
    assert.deepEqual(await secretsSource.options(custom), []);
    const made = await secretsSource.create?.(custom, 'sk-0123456789abcdef');
    assert.ok(made && 'value' in made);
    const state = new SecretManager(/** @type {any} */ ({ root })).getSecretState();
    assert.equal(state.api_key_custom?.[0]?.id, made.value);
    assert.equal(state.api_key_generic, null, 'text mode keeps its keys apart');
    const listed = await secretsSource.options(custom);
    assert.equal(listed.length, 1);
    assert.ok(!listed[0].label.includes('0123456789'), 'the label holds no part of the key');
    assert.equal(await secretsSource.rename?.(custom, made.value, 'Work'), null);
    assert.deepEqual(await secretsSource.options(custom), [{ value: made.value, label: 'Work' }]);
    assert.equal(await secretsSource.remove?.(at({ 'connection/type': 'openai' }), made.value), 'There is no such key.');
    assert.equal(await secretsSource.remove?.(custom, made.value), null);
    assert.deepEqual(await secretsSource.options(custom), []);
});

test('a Vertex AI service account is checked before it is saved, and labeled with its client email', async () => {
    const full = at({ 'connection/type': 'vertexai', 'connection/vertexai/auth_mode': 'full' });
    assert.deepEqual(await secretsSource.create?.(full, '{nope'), { rejected: 'The service account isn’t valid JSON.' });
    assert.deepEqual(await secretsSource.create?.(full, JSON.stringify({ type: 'service_account', project_id: 'p' })), { rejected: 'The service account lacks private_key, client_email, client_id.' });
    const account = { type: 'service_account', project_id: 'p', private_key: 'k', client_email: 'bot@p.iam', client_id: '1' };
    const made = await secretsSource.create?.(full, JSON.stringify(account));
    assert.ok(made && 'value' in made);
    assert.deepEqual(await secretsSource.options(full), [{ value: made.value, label: 'bot@p.iam' }]);
    assert.deepEqual(await secretsSource.options(at({ 'connection/type': 'vertexai' })), [], 'express mode lists API keys');
});

test('the status and the model list come from one status check, which a skipped check doesn’t make', async () => {
    let requests = 0;
    const server = http.createServer((req, res) => {
        requests++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'm1', name: 'Model one' }, { id: 'm2' }] }));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
    const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
    try {
        const values = { 'connection/type': 'vllm', 'connection/url': `http://127.0.0.1:${port}`, 'connection/model': 'm2' };
        /** @type {boolean[]} */
        const checked = [];
        const models = modelsSource((_at, check) => checked.push(check.ok));
        const [status, options] = await Promise.all([connectionStatus.run(at(values, 'v')), models.options(at(values, 'v'))]);
        assert.deepEqual(status, { state: 'ok', model: 'm1' }, 'the loaded model');
        assert.deepEqual(options, [{ value: 'm1', label: 'Model one' }, { value: 'm2', label: 'm2' }]);
        assert.deepEqual(checked, [true]);
        const checking = requests;
        assert.notEqual(connectionStatus.key(at(values, 'v')), connectionStatus.key(at({ ...values, 'connection/url': 'http://elsewhere/v1' }, 'v')));

        const skipped = { ...values, 'connection/bypass_status_check': true };
        assert.deepEqual(await connectionStatus.run(at(skipped, 'w')), { state: 'skipped' });
        assert.deepEqual(await models.options(at(skipped, 'w')), []);
        assert.equal(requests, checking);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});

test('tokenizers and OpenRouter quantizations are their declared choices', async () => {
    const tokenizers = await tokenizersSource.options(at({}));
    assert.deepEqual(tokenizers[0], { value: 'best_match', label: 'Best match (recommended)' });
    assert.ok(tokenizers.some(choice => choice.value === 'api_current'));
    assert.deepEqual((await openRouterQuantizationsSource.options(at({}))).map(choice => choice.value), ['int4', 'int8', 'fp4', 'fp6', 'fp8', 'fp16', 'bf16', 'fp32', 'unknown']);
});

test('OpenRouter and NanoGPT providers are those serving the model, fetched by the server', async () => {
    /** @type {string[]} */
    const asked = [];
    const restore = await mockOutgoing(async input => {
        const url = String(input);
        asked.push(url);
        if (url.endsWith('/models/meta/llama/endpoints')) return Response.json({ data: { endpoints: [{ provider_name: 'Groq' }, { provider_name: 'Together' }] } });
        if (url.endsWith('/models/meta/none/endpoints')) return Response.json({ data: { endpoints: [] } });
        if (url.endsWith('/models/chosen-model/providers')) return Response.json({ supportsProviderSelection: true, providers: [{ provider: 'akash' }, { provider: 'gone', available: false }, { provider: 'new-one' }] });
        if (url.endsWith('/models/fixed-model/providers')) return Response.json({ supportsProviderSelection: false, providers: [] });
        return new Response('', { status: 404 });
    });
    try {
        const router = (/** @type {string} */ model) => at({ 'connection/type': 'openrouter', 'connection/model': model });
        assert.deepEqual(await openRouterProvidersSource.options(router('meta/llama')), [{ value: 'Groq', label: 'Groq' }, { value: 'Together', label: 'Together' }]);
        assert.notEqual(openRouterProvidersSource.key(router('meta/llama')), openRouterProvidersSource.key(router('meta/none')));
        const every = await openRouterProvidersSource.options(router('meta/none'));
        assert.ok(every.length > 10 && every.some(choice => choice.value === 'Anthropic'), 'every provider when OpenRouter names none');

        const nano = (/** @type {string} */ model) => at({ 'connection/type': 'nanogpt', 'connection/model': model });
        assert.deepEqual(await nanoGptProvidersSource.options(nano('chosen-model')), [{ value: '', label: 'Auto' }, { value: 'akash', label: 'Akash' }, { value: 'new-one', label: 'new-one' }]);
        assert.deepEqual(await nanoGptProvidersSource.options(nano('fixed-model')), [{ value: '', label: 'Auto' }]);
        assert.equal(asked.length, 4);
    } finally {
        restore();
    }
});
