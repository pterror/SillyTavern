import { describe, test, expect, jest, beforeAll, afterAll } from 'bun:test';

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {import('node:http').Server} */
let server;
/** @type {string[]} */
let output;

const CHARACTER_COUNT = 12;

beforeAll(async () => {
    const fixture = await import('./converted-user.fixture.js');
    user = await fixture.emptyUser('st-stats-script-');
    globalThis.DATA_ROOT = user.dataRoot;
    const { lib } = user.store;

    /** @type {bigint[]} */
    const characters = [];
    for (let i = 1; i <= CHARACTER_COUNT; i++) {
        const name = `char${i}`;
        const card = { name, data: { name, description: 'd'.repeat(i * 100), tags: [], extensions: { fav: false, world: '' } } };
        const { id } = await lib.writeCard({ avatar: `${name}.png` }, JSON.stringify(card), { fav: i % 2 === 1, dateAdded: Date.UTC(2026, 0, i) });
        characters.push(id);
        await lib.tags.create({ id: `tag${i}`, name: `Tag ${i}` });
    }
    for (let i = 1; i <= CHARACTER_COUNT; i++) {
        for (let n = 1; n <= i; n++) await lib.tags.assign(characters[n - 1], `tag${i}`);
    }
    for (let i = 1; i <= CHARACTER_COUNT; i++) {
        await fixture.saveBranch(user.store, { avatar: `char${i}.png` }, `chat ${i}`, [{}, ...Array.from({ length: i }, (_, m) => ({ name: `char${i}`, is_user: false, mes: `message ${m}`, send_date: 'x', extra: {} }))]);
    }
    await fixture.writeHistory(lib, { name: 'Trio', fav: true });

    const express = (await import('express')).default;
    const app = express();
    app.use(express.json());
    app.get('/csrf-token', (_req, res) => res.json({ token: 'test' }));
    app.use((req, _res, next) => {
        req.user = user.user;
        next();
    });
    app.use('/api/characters', (await import('../src/endpoints/characters.js')).router);
    app.use('/api/tags', (await import('../src/endpoints/tags.js')).router);
    app.use('/api/ui', (await import('../src/ui-wiring.js')).ui.router);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));

    output = [];
    const log = jest.spyOn(console, 'log').mockImplementation((...args) => { output.push(args.join(' ')); });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const argv = process.argv;
    process.argv = [argv[0], 'stats.js', '--url', `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`];
    try {
        await import('../scripts/stats.js');
    } finally {
        process.argv = argv;
        log.mockRestore();
        warn.mockRestore();
    }
});

afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
    await user.close();
});

function section(title) {
    const start = output.indexOf(title);
    expect(start).toBeGreaterThanOrEqual(0);
    const end = output.indexOf('', start);
    return output.slice(start + 2, end === -1 ? undefined : end);
}

describe('scripts/stats.js', () => {
    test('prints the overview totals', () => {
        expect(output).toEqual(expect.arrayContaining([
            expect.stringMatching(/Total characters:\s+12$/),
            expect.stringMatching(/Total histories:\s+13$/),
            expect.stringMatching(/Total favorites:\s+6 characters, 1 histories$/),
            expect.stringMatching(/Messages counted:\s+0 user, 66 character$/),
        ]));
    });

    test('lists the 10 highest rows of each top-10 section', () => {
        const top = (from) => Array.from({ length: 10 }, (_, i) => from - i);
        expect(section('Top 10 tags by usage').slice(2).map(l => l.trim().split(/\s{2,}/)))
            .toEqual(top(12).map(i => [`Tag ${i}`, String(i)]));
        for (const title of [
            '10 most recently added characters',
            '10 most recently chatted characters',
            'Top 10 characters by data size',
            'Top 10 characters by chat size',
        ]) {
            expect(section(title).slice(2).map(l => l.trim().split(/\s{2,}/)[0])).toEqual(top(12).map(i => `char${i}`));
        }
    });
});
