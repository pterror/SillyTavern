import { describe, test, expect, beforeAll, afterAll } from '@jest/globals';

import express from 'express';

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').convertedUser>>} */
let user;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;
/** @type {import('node:http').Server} */
let server;
let base = '';
const SESSION = '0190a1b2-0000-7000-8000-00000000c0de';
const OTHER = '0190a1b2-0000-7000-8000-00000000beef';

beforeAll(async () => {
    fixture = await import('./converted-user.fixture.js');
    user = await fixture.convertedUser('chats-open-beside-');
    const { router } = await import('../src/endpoints/chats.js');
    const app = express();
    app.use(express.json());
    app.use((/** @type {any} */ req, _res, next) => {
        req.user = user.user;
        next();
    });
    app.use('/api/chats', router);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
});

afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    await user.close();
});

const msg = (/** @type {string} */ mes) => ({ name: mes.startsWith('u') ? 'You' : 'Bob', is_user: mes.startsWith('u'), is_system: false, mes, extra: {} });

describe('a line\'s answer', () => {
    test('carries each shown message\'s siblings and the lines under those beside it', async () => {
        const owner = { avatar: 'Bob.png' };
        const [, u1] = await fixture.seedMessages(user.store, owner, null, [msg('g'), msg('u1')], { session: SESSION });
        const [b1, ux] = await fixture.seedMessages(user.store, owner, u1, [msg('b1'), msg('ux')], { session: OTHER });
        const [b2] = await fixture.seedMessages(user.store, owner, u1, [msg('b2'), msg('u2')], { session: SESSION });

        const res = await fetch(`${base}/api/chats/open`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ST-Session': SESSION }, body: JSON.stringify({ avatar_url: 'Bob.png' }) });
        expect(res.status).toBe(200);
        const opened = await res.json();
        expect(opened.messages.map((/** @type {any} */ m) => m.mes)).toEqual(['g', 'u1', 'b2', 'u2']);
        const near = opened.beside.near.find((/** @type {any} */ n) => n.siblings.some((/** @type {any} */ m) => m.node_id === b2));
        expect(near.siblings.map((/** @type {any} */ m) => m.node_id)).toEqual([b1, b2]);
        expect(near.before.map((/** @type {any} */ m) => m.node_id)).toEqual([b1, ux]);
        expect(near.after).toBeNull();
    });
});
