import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import './fetch-patch.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';

// The server reaches pick-sources.js through ui-wiring.js, which reads its exports as it loads; entering the import
// cycle (chat-completions.js -> … -> ui-wiring.js -> pick-sources.js) at pick-sources.js would read them too early.
await import('./ui-wiring.js');
const { connectionStatus, modelsSource, secretsSource } = await import('./pick-sources.js');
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
        await connectionStatus.run(at(values, 'v'));
        assert.equal(requests, checking, 'the same settings share the check');
        assert.notEqual(connectionStatus.key(at(values, 'v')), connectionStatus.key(at({ ...values, 'connection/url': 'http://elsewhere/v1' }, 'v')));

        const skipped = { ...values, 'connection/bypass_status_check': true };
        assert.deepEqual(await connectionStatus.run(at(skipped, 'w')), { state: 'skipped' });
        assert.deepEqual(await models.options(at(skipped, 'w')), []);
        assert.equal(requests, checking);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});
