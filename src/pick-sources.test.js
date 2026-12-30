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
const { connectionStatus, hordeModelsSource, modelsSource, nanoGptProvidersSource, openRouterProvidersSource, openRouterQuantizationsSource, secretsSource, tokenizersSource } = await import('./pick-sources.js');
const { SecretManager } = await import('./endpoints/secrets.js');

const root = fs.mkdtempSync(path.join(testTmpdir(), 'pick-sources-test-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

/**
 * @param {Record<string, unknown>} values
 * @param {string} [handle]
 * @returns {import('@st/settings/server').LiveContext}
 */
const SECRET_FIELD = /** @type {any} */ ({ setting: 'connection/secret' });

const at = (values, handle = 'u') => /** @type {any} */ ({ context: { user: { handle, directories: { root, backups: root } } }, owner: null, values, force: false });

test('secrets lists the type’s keys by label, saves a typed key under the type’s entry, renames and removes', async () => {
    const custom = at({ 'connection/type': 'openai_compatible', 'connection/mode': 'chat' });
    assert.deepEqual(await secretsSource.options(custom, SECRET_FIELD), []);
    const made = await secretsSource.create?.(custom, 'sk-0123456789abcdef', SECRET_FIELD);
    assert.ok(made && 'value' in made);
    const state = new SecretManager(/** @type {any} */ ({ root })).getSecretState();
    assert.equal(state.api_key_custom?.[0]?.id, made.value);
    assert.equal(state.api_key_generic, null, 'text mode keeps its keys apart');
    const listed = await secretsSource.options(custom, SECRET_FIELD);
    assert.equal(listed.length, 1);
    assert.ok(!listed[0].label.includes('0123456789'), 'the label holds no part of the key');
    assert.equal(await secretsSource.rename?.(custom, made.value, 'Work', SECRET_FIELD), null);
    assert.deepEqual(await secretsSource.options(custom, SECRET_FIELD), [{ value: made.value, label: 'Work' }]);
    assert.equal(await secretsSource.remove?.(at({ 'connection/type': 'openai' }), made.value, SECRET_FIELD), 'There is no such key.');
    assert.equal(await secretsSource.remove?.(custom, made.value, SECRET_FIELD), null);
    assert.deepEqual(await secretsSource.options(custom, SECRET_FIELD), []);
});

test('a key without a label of its own is listed by its service and masked tail, never its id', async () => {
    const values = { 'connection/type': 'claude' };
    const manager = new SecretManager(/** @type {any} */ ({ root }));
    const migrated = manager.writeSecret('api_key_claude', 'sk-ant-0123456789abc', 'api_key_claude');
    const unlabeled = manager.writeSecret('api_key_claude', 'sk-ant-9876543210xyz');
    const asId = manager.writeSecret('api_key_claude', 'short', 'placeholder');
    manager.renameSecret('api_key_claude', asId, asId);
    assert.deepEqual(await secretsSource.options(at(values), SECRET_FIELD), [
        { value: migrated, label: 'Claude ••• abc' },
        { value: unlabeled, label: 'Claude ••• xyz' },
        { value: asId, label: 'Claude •••' },
    ]);
    for (const id of [migrated, unlabeled, asId]) manager.deleteSecret('api_key_claude', id);
});

test('a chosen key the type doesn’t list is still named: by its own entry’s label, or as missing', async () => {
    const manager = new SecretManager(/** @type {any} */ ({ root }));
    const other = manager.writeSecret('api_key_openrouter', 'sk-or-0123456789abc', 'api_key_openrouter');
    const chose = (/** @type {string} */ secret) => at({ 'connection/type': 'mistralai', 'connection/secret': secret });
    assert.deepEqual(await secretsSource.options(chose(other), SECRET_FIELD), [{ value: other, label: 'OpenRouter ••• abc' }]);
    assert.deepEqual(await secretsSource.options(chose('gone'), SECRET_FIELD), [{ value: 'gone', label: 'Missing key' }]);
    assert.notEqual(secretsSource.key(chose(other), SECRET_FIELD), secretsSource.key(chose('gone'), SECRET_FIELD));
    manager.deleteSecret('api_key_openrouter', other);
});

test('a Vertex AI service account is checked before it is saved, and labeled with its client email', async () => {
    const full = at({ 'connection/type': 'vertexai', 'connection/vertexai/auth_mode': 'full' });
    assert.deepEqual(await secretsSource.create?.(full, '{nope', SECRET_FIELD), { rejected: 'The service account isn’t valid JSON.' });
    assert.deepEqual(await secretsSource.create?.(full, JSON.stringify({ type: 'service_account', project_id: 'p' }), SECRET_FIELD), { rejected: 'The service account lacks private_key, client_email, client_id.' });
    const account = { type: 'service_account', project_id: 'p', private_key: 'k', client_email: 'bot@p.iam', client_id: '1' };
    const made = await secretsSource.create?.(full, JSON.stringify(account), SECRET_FIELD);
    assert.ok(made && 'value' in made);
    assert.deepEqual(await secretsSource.options(full, SECRET_FIELD), [{ value: made.value, label: 'bot@p.iam' }]);
    assert.deepEqual(await secretsSource.options(at({ 'connection/type': 'vertexai' }), SECRET_FIELD), [], 'express mode lists API keys');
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
        const [status, options] = await Promise.all([connectionStatus().run(at(values, 'v')), models.options(at(values, 'v'))]);
        assert.deepEqual(status.state === 'ok' && [status.model, status.notes, status.balance], ['m1', [], null], 'the loaded model');
        assert.ok(status.state === 'ok' && Array.isArray(/** @type {any} */ (status.answer)?.body?.data), 'the status route’s reply, for the drawers');
        assert.deepEqual(options, [{ value: 'm1', label: 'Model one' }, { value: 'm2', label: 'm2' }]);
        assert.deepEqual(checked, [true]);
        const checking = requests;
        assert.notEqual(connectionStatus().key(at(values, 'v')), connectionStatus().key(at({ ...values, 'connection/url': 'http://elsewhere/v1' }, 'v')));

        const skipped = { ...values, 'connection/bypass_status_check': true };
        assert.deepEqual(await connectionStatus().run(at(skipped, 'w')), { state: 'skipped' });
        await assert.rejects(models.options(at(skipped, 'w')), /Bypass status check/);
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

test('OpenRouter: models sorted and grouped by chat/sort_models and chat/group_models, and the balance with the status', async () => {
    /** @type {string[]} */
    const asked = [];
    const restore = await mockOutgoing(async input => {
        const url = String(input);
        asked.push(url);
        if (url.endsWith('/credits')) return Response.json({ data: { total_credits: 10, total_usage: 2.5 } });
        if (url.includes('/models')) {
            return Response.json({ data: [
                { id: 'b/small', name: 'B: Small', context_length: 8000 },
                { id: 'a/big', name: 'A: Big', context_length: 200000 },
                { id: 'b/large', name: 'B: Large', context_length: 128000 },
            ] });
        }
        return new Response('', { status: 404 });
    });
    try {
        const id = new SecretManager(/** @type {any} */ ({ root, backups: root })).writeSecret('api_key_openrouter', 'sk-or-test', 'test');
        const values = { 'connection/type': 'openrouter', 'connection/mode': 'chat', 'connection/secret': id, 'chat/sort_models': 'context_length', 'chat/group_models': true };
        const models = modelsSource();
        const [status, options] = await Promise.all([connectionStatus().run(at(values, 'or')), models.options(at(values, 'or'), /** @type {any} */ ({}))]);
        assert.equal(status.state === 'ok' && status.balance, '$7.50 of $10.00 credits left');
        assert.deepEqual(options, [
            { value: 'a/big', label: 'A: Big', group: 'a' },
            { value: 'b/large', label: 'B: Large', group: 'b' },
            { value: 'b/small', label: 'B: Small', group: 'b' },
        ]);
        assert.notEqual(models.key(at(values), /** @type {any} */ ({})), models.key(at({ ...values, 'chat/sort_models': 'alphabetically' }), /** @type {any} */ ({})), 'sorting is part of the key');
    } finally {
        restore();
    }
});

test('NovelAI models are the declared table, with no status check', async () => {
    const options = await modelsSource().options(at({ 'connection/type': 'novel' }), /** @type {any} */ ({}));
    assert.deepEqual(options.map(option => option.value), ['clio-v1', 'kayra-v1', 'llama-3-erato-v1']);
});

test('a forced read asks AI Horde again instead of its cached model list', async () => {
    let asked = 0;
    const restore = await mockOutgoing(async () => {
        asked++;
        return Response.json([{ name: 'm', count: asked }]);
    });
    try {
        await hordeModelsSource.options(at({}), /** @type {any} */ ({}));
        const first = asked;
        await hordeModelsSource.options(at({}), /** @type {any} */ ({}));
        assert.equal(asked, first, 'cached');
        await hordeModelsSource.options({ ...at({}), force: true }, /** @type {any} */ ({}));
        assert.ok(asked > first, 'asked again when forced');
    } finally {
        restore();
    }
});
