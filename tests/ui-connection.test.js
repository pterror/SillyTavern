import { test, expect, beforeAll, afterAll } from 'bun:test';
import { connectionServer, pageAt, slowLine, CSRF } from './util/page-connection.js';
import { windowCopy } from './util/ui-window.js';

const session = (/** @type {number} */ n) => `0190a1b2-0000-7000-8000-${String(n).padStart(12, '0')}`;
const WORLDS = 'worldbuilding.worlds';
const overview = { layout: { regionsByNestingLevel: [], cardTextCharacters: 0 }, ahead: 1 };

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {Awaited<ReturnType<typeof connectionServer>>} */
let server;
let previousDataRoot;

beforeAll(async () => {
    // Before the store opens: it follows the stores opened after it.
    await import('../src/ui-wiring.js');
    user = await (await import('./converted-user.fixture.js')).emptyUser('st-ui-connection-test-');
    previousDataRoot = globalThis.DATA_ROOT;
    globalThis.DATA_ROOT = user.dataRoot;
    server = await connectionServer(user);
});

afterAll(async () => {
    await server.close();
    globalThis.DATA_ROOT = previousDataRoot;
    await user.close();
});

/** Opens the worlds view in the page's session. */
const showWorlds = (/** @type {ReturnType<typeof pageAt>} */ page, /** @type {number} */ n) =>
    page.act('window.sync', { held: {}, sessions: { [session(n)]: { views: [WORLDS] } } });

/** The names in the worlds view as the page shows it. */
function worldsShown(/** @type {ReturnType<typeof pageAt>} */ page, /** @type {number} */ n) {
    const copy = windowCopy();
    for (const push of page.got.filter(m => m.type === 'views')) copy.apply(push);
    const { value } = /** @type {any} */ (copy.entities.get(`${session(n)} ${WORLDS}`));
    return value.worlds.map((/** @type {any} */ world) => world.name);
}

test('a change on one page reaches another, and its own page has it before the answer', async () => {
    const one = pageAt(server.port, { session: session(1), tab: 'test-tab-1' });
    const two = pageAt(server.port, { session: session(2), tab: 'test-tab-2' });
    for (const page of [one, two]) expect(await page.connect()).toMatchObject({ held: false, resumed: false });
    await showWorlds(one, 1);
    await showWorlds(two, 2);
    const answer = await one.act('worldbuilding.createWorld', { name: 'Shared', overview });
    expect(answer.ok).toBe(true);
    expect(one.got.filter(m => m.type === 'views').at(-1).seq).toBeGreaterThanOrEqual(answer.at.seq);
    expect(worldsShown(one, 1)).toContain('Shared');
    expect(await two.gets(() => worldsShown(two, 2).includes('Shared'))).toBe(true);
});

test('a page cut off in the middle of a change does it once and is sent only what it missed', async () => {
    const page = pageAt(server.port, { session: session(3), tab: 'test-tab-3' });
    await page.connect();
    await showWorlds(page, 3);
    const doing = page.act('worldbuilding.createWorld', { name: 'Cut', overview });
    page.cut();
    await user.store.lib.books.create('Meanwhile', { entries: {} });
    const pushes = page.got.length;
    expect(await page.connect()).toMatchObject({ held: false, resumed: true });
    expect((await doing).ok).toBe(true);
    expect(await page.gets(() => worldsShown(page, 3).includes('Meanwhile'))).toBe(true);
    expect(worldsShown(page, 3).filter((/** @type {string} */ name) => name.startsWith('Cut'))).toEqual(['Cut']);
    const missed = page.got.slice(pushes).flatMap(m => (m.type === 'views' ? m.entities : []));
    expect(missed.every(change => change.f !== undefined || !change.k.endsWith(WORLDS))).toBe(true);
});

test('another browser tab with the same session is told so', async () => {
    const page = pageAt(server.port, { session: session(4), tab: 'test-tab-4' });
    expect(await page.connect()).toMatchObject({ held: false });
    expect(await pageAt(server.port, { session: session(4), tab: 'test-tab-4b' }).connect()).toMatchObject({ held: true });
});

test('a page of another site is refused, and told apart from a proxy that changes the address', async () => {
    const at = (/** @type {Record<string, string>} */ headers) => pageAt(server.port, { session: session(5), tab: 'test-tab-5', headers }).connect();
    expect(await at({ Origin: 'https://elsewhere.example' })).toEqual({ status: 403 });
    expect(await at({ Origin: 'null' })).toEqual({ status: 403 });
    expect(await at({ Origin: `http://127.0.0.1:${server.port}` })).toMatchObject({ held: false });
    expect(await at({ Origin: 'https://chat.example', 'X-Forwarded-Host': 'chat.example' })).toMatchObject({ held: false });
    const probe = async (/** @type {string} */ origin) => {
        const response = await fetch(`http://127.0.0.1:${server.port}/api/ui/connection?origin=${encodeURIComponent(origin)}`);
        return [response.status, await response.json()];
    };
    expect(await probe('https://elsewhere.example')).toEqual([426, { origin: false }]);
    expect(await probe(`http://127.0.0.1:${server.port}`)).toEqual([426, { origin: true }]);
});

test('a wrong CSRF token gets no window', async () => {
    expect(await pageAt(server.port, { session: session(6), csrf: `${CSRF}x` }).connect()).toEqual({ status: 4401 });
});

test('the checks in front of the route apply to the connection', async () => {
    const refusing = await connectionServer(user, app => app.use((_request, response) => void response.status(401).send('no')));
    try {
        expect(await pageAt(refusing.port, { session: session(7) }).connect()).toEqual({ status: 401 });
    } finally {
        await refusing.close();
    }
});

test('a ticket opens one connection, and nothing else', async () => {
    const { makeTicket, takeTicket } = await import('../src/connection-tickets.js');
    const guarded = await connectionServer(user, app => app.use((request, response, next) => {
        if (takeTicket(request)) return next();
        response.sendStatus(401);
    }));
    try {
        const query = `?ticket=${makeTicket()}`;
        const at = (/** @type {string} */ q) => pageAt(guarded.port, { session: session(8), tab: 'test-tab-8', query: q }).connect();
        for (const path of ['connection', 'usageStats.get']) {
            const response = await fetch(`http://127.0.0.1:${guarded.port}/api/ui/${path}${query}`, { method: path === 'connection' ? 'GET' : 'POST' });
            expect(response.status).toBe(401);
        }
        expect(await at(query)).toMatchObject({ held: false });
        expect(await at(query)).toEqual({ status: 401 });
        expect(await at('?ticket=made-up')).toEqual({ status: 401 });
    } finally {
        await guarded.close();
    }
});

test('repeated content costs next to nothing with compression, and the connection works without it', async () => {
    const notice = { tags: Array.from({ length: 300 }, (_, i) => `${i} ${Math.sin(i)}`) };
    const size = JSON.stringify(notice).length;
    const received = async (/** @type {boolean} */ deflate, /** @type {number} */ n) => {
        const line = await slowLine(server.port);
        const page = pageAt(line.port, { session: session(n), tab: `test-tab-${n}`, deflate });
        await page.connect();
        const times = async (/** @type {number} */ count) => {
            const before = line.bytes;
            for (let i = 0; i < count; i++) user.store.events.emit('greeting-edited', { card: 1n, edit: notice, base_revision: 1, revision: 2 });
            const all = page.got.filter(m => m.type === 'greeting-edit').length + count;
            expect(await page.gets(() => page.got.filter(m => m.type === 'greeting-edit').length === all)).toBe(true);
            return line.bytes - before;
        };
        await times(1);
        const bytes = await times(5);
        line.close();
        return bytes;
    };
    expect(await received(true, 9)).toBeLessThan(size);
    expect(await received(false, 10)).toBeGreaterThan(5 * size);
});

test('a page that stops reading is not sent more and more, and is up to date once it reads again', async () => {
    const { lib } = user.store;
    for (let i = 0; i < 300; i++) await lib.books.create(`World ${i} ${'x'.repeat(300)}`, { entries: {} });
    const line = await slowLine(server.port);
    const page = pageAt(line.port, { session: session(11), tab: 'test-tab-11', deflate: false });
    await page.connect();
    await showWorlds(page, 11);
    const once = line.bytes;
    line.stop();
    for (let i = 0; i < 100; i++) {
        await lib.books.create(`Later ${i} ${'y'.repeat(300)}`, { entries: {} });
        // Long enough for a push of its own, which has the whole list.
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    await lib.books.create('Last', { entries: {} });
    line.start();
    expect(await page.gets(() => worldsShown(page, 11).includes('Last'))).toBe(true);
    expect(line.bytes).toBeLessThan(15 * once);
    line.close();
}, 30_000);
