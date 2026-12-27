import assert from 'node:assert/strict';
import http from 'node:http';
import { afterAll, spyOn, test } from 'bun:test';

import { mockOutgoing } from '../../tests/util/outgoing-mock.js';


let fakeUrl = null;
/** @type {{ status: number, body: any }} */
let modelsMock = { status: 200, body: [] };
/** @type {{ status: number, body: any }} */
let metadataMock = { status: 200, body: {} };

{
    await mockOutgoing(async (url, opts, realFetch) => {
        const target = new URL(url);
        if (fakeUrl && (target.origin === 'https://aihorde.net' || target.origin === 'https://raw.githubusercontent.com')) {
            return realFetch(new URL(`/${target.hostname}${target.pathname}`, fakeUrl), opts);
        }
        return realFetch(url, opts);
    });
}

const fake = http.createServer((req, res) => {
    const mockedResponse = req.url.startsWith('/aihorde.net/') ? modelsMock : metadataMock;
    res.writeHead(mockedResponse.status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(mockedResponse.body));
});
await new Promise(resolve => fake.listen(0, '127.0.0.1', resolve));
fakeUrl = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (fake.address()).port}`;

const { hordeTextModels } = await import('./horde.js');

afterAll(() => {
    fake.close();
});

const textModels = () => hordeTextModels(true);

test('Horde error object: failed fetch', async () => {
    modelsMock = { status: 429, body: { message: 'Too many requests from this client agent' } };
    metadataMock = { status: 200, body: {} };
    const warnings = [];
    const errors = [];
    const warn = spyOn(console, 'warn').mockImplementation((...args) => warnings.push(args.join(' ')));
    const error = spyOn(console, 'error').mockImplementation((...args) => errors.push(args.join(' ')));
    try {
        const result = await textModels();
        assert.equal(result.status, 502);
        assert.equal(result.body.error, true);
        assert.match(result.body.message, /HTTP 429: Too many requests from this client agent/);
        assert.ok(warnings.some(w => w.includes('Too many requests')));
        assert.ok(!errors.some(e => e.includes('TypeError')), `no TypeError logged: ${errors.join('\n')}`);
    } finally {
        warn.mockRestore();
        error.mockRestore();
    }
});

test('non-list 200: fails, not cached', async () => {
    modelsMock = { status: 200, body: { message: 'maintenance' } };
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
        const failed = await textModels();
        assert.equal(failed.status, 502);
        assert.match(failed.body.message, /maintenance/);
    } finally {
        warn.mockRestore();
    }

    modelsMock = { status: 200, body: [{ name: 'koboldcpp/Model-A', performance: 1 }] };
    metadataMock = { status: 200, body: { 'Model-A': { baseline: 'llama' } } };
    const ok = await textModels();
    assert.equal(ok.status, 200);
    assert.ok(Array.isArray(ok.body));
    assert.equal(ok.body[0].name, 'koboldcpp/Model-A');
});

test('non-object model metadata: models returned', async () => {
    modelsMock = { status: 200, body: [{ name: 'Model-B', performance: 2 }] };
    metadataMock = { status: 200, body: ['not', 'an', 'object'] };
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
        const result = await textModels();
        assert.equal(result.status, 200);
        assert.deepEqual(result.body.map(m => m.name), ['Model-B']);
    } finally {
        warn.mockRestore();
    }
});
