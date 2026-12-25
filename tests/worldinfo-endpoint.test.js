import { describe, test, expect, beforeAll, afterAll, beforeEach, jest } from 'bun:test';

/** @type {typeof import('../src/endpoints/worldinfo.js')} */
let worldinfo;
/** @type {typeof import('../src/user-stores.js')} */
let stores;
/** @type {import('node:http').Server} */
let server;
let baseUrl = '';
/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {any} */
let directories;

beforeAll(async () => {
    user = await (await import('./converted-user.fixture.js')).emptyUser('st-worldinfo-test-');
    directories = user.directories;
    stores = await import('../src/user-stores.js');
    worldinfo = await import('../src/endpoints/worldinfo.js');
    const express = (await import('express')).default;
    const app = express();
    app.use(express.json());
    app.use((/** @type {any} */ req, _res, next) => {
        req.user = user.user;
        next();
    });
    app.use('/api/worldinfo', worldinfo.router);
    // Loaded by its own tests only, since it needs most of the server.
    app.use('/api/settings', async (req, res, next) => (await import('../src/endpoints/settings.js')).router(req, res, next));
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
});

afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    await user.close();
});

beforeEach(async () => {
    const { lib } = await stores.userStore(directories, 'u');
    for (const { id } of await lib.books.all()) await lib.books.delete(id);
});

async function postJson(urlPath, body) {
    return fetch(`${baseUrl}${urlPath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
}

/**
 * @param {{ name: string, data: object }} book
 */
async function saveBook({ name, data }) {
    return worldinfo.importWorldInfoFromRaw(directories, name, JSON.stringify(data));
}

describe('POST /api/worldinfo/additional-books', () => {
    /**
     * @param {string} name
     * @param {object} entries
     * @param {object} [extra]
     */
    async function writeBook(name, entries, extra = {}) {
        expect(await saveBook({ name, data: { entries, ...extra } })).toMatchObject({ name });
    }

    test('add, remove and set extra books without writing settings', async () => {
        const { lib } = await stores.userStore(directories, 'u');
        const { characterLinks } = await import('../src/character-links.js');
        const { readAllSettingsAsJson } = await import('../src/settings-store.js');
        const data = { name: 'Extra', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [] };
        const card = (/** @type {string} */ world) => JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', ...data, data: { ...data, extensions: { world } } });
        for (const name of ['First', 'X', 'Y']) await writeBook(name, {});
        const { id } = await lib.writeCard({ avatar: 'wi-extra.png' }, card('First'));
        const settingsBefore = readAllSettingsAsJson(directories);
        const op = async (/** @type {object} */ body) => postJson('/api/worldinfo/additional-books', { character: String(id), ...body });

        expect(await (await op({ op: 'add', books: ['X', 'Y', 'X'] })).json()).toEqual({ result: 'ok', extraBooks: ['X', 'Y'] });
        expect(await (await op({ op: 'remove', books: ['X'] })).json()).toEqual({ result: 'ok', extraBooks: ['Y'] });
        expect(await (await op({ op: 'set', books: ['X', 'First'] })).json()).toEqual({ result: 'ok', extraBooks: ['X'] });
        expect(await lib.extraBookNames(id)).toEqual(['X']);
        expect(/** @type {any} */ ((await lib.cards([id]))[0]).data.extensions.world).toBe('First');

        const unknownBook = await op({ op: 'add', books: ['Nope'] });
        expect(unknownBook.status).toBe(404);
        expect((await unknownBook.json()).unknownBooks).toEqual(['Nope']);
        const unknownCharacter = await postJson('/api/worldinfo/additional-books', { character: '999999', op: 'add', books: ['Y'] });
        expect(unknownCharacter.status).toBe(404);
        expect(await lib.extraBookNames(id)).toEqual(['X']);
        expect(readAllSettingsAsJson(directories)).toBe(settingsBefore);
        const [link] = characterLinks(await lib.character(id)).extras;
        await writeBook('X', {});
        await op({ op: 'set', books: ['X'] });
        expect(characterLinks(await lib.character(id)).extras).toEqual([link]);
        expect((await op({ op: 'add', books: [] })).status).toBe(400);
        expect(await (await op({ op: 'remove', books: [] })).json()).toEqual({ result: 'ok', extraBooks: ['X'] });
        expect(await (await op({ op: 'set', books: [] })).json()).toEqual({ result: 'ok', extraBooks: [] });
    });

});

describe('/api/settings: world_info_settings.world_info', () => {
    test('serves charLore without keyHashes; ignores client writes', async () => {
        const { lib } = await stores.userStore(directories, 'u');
        const { readSettingsAtPaths, writeSettingsKeys } = await import('../src/settings-store.js');
        const data = { name: 'Lore', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [] };
        const card = JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', ...data, data: { ...data, extensions: { world: 'P' } } });
        const [p, q, r] = await Promise.all(['P', 'Q', 'R'].map(async name => (await lib.books.create(name, { entries: {} })).book));
        const selected = [String(p)];
        const { id } = await lib.writeCard({ avatar: 'wi-lore.png' }, card);
        await lib.extraLinks(id, 'add', [q, r]);
        await (await import('../src/settings-document.js')).openSettingsDocument(directories, 'u');
        await writeSettingsKeys(directories, { world_info_settings: { world_info: { globalSelect: selected } } });

        const got = await (await postJson('/api/settings/get', {})).json();
        const settings = JSON.parse(got.settings);
        expect(settings.world_info_settings.world_info.charLore).toContainEqual({ name: 'wi-lore', extraBooks: ['Q', 'R'] });
        expect(settings.world_info_settings.world_info.globalSelect).toEqual(selected);
        expect(got.keyHashes['world_info_settings.world_info']).toBeUndefined();
        expect(got.keyHashes['world_info_settings.world_info.charLore']).toBeUndefined();

        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const settled = () => new Promise(resolve => setTimeout(resolve, 200));
        try {
            const other = { globalSelect: [String(q)], charLore: [{ name: 'wi-lore', extraBooks: ['P'] }] };
            expect((await postJson('/api/settings/save-partial', { keys: { 'world_info_settings.world_info': other } })).status).toBe(200);
            expect((await postJson('/api/settings/save-partial', { keys: { world_info_settings: { world_info: other } } })).status).toBe(200);
            await settled();
            expect(readSettingsAtPaths(directories, ['world_info_settings.world_info'])['world_info_settings.world_info']).toEqual({ globalSelect: selected });
            expect((await postJson('/api/settings/save', { ...settings, world_info_settings: { world_info: other } })).status).toBe(200);
            await settled();
            expect(readSettingsAtPaths(directories, ['world_info_settings.world_info'])['world_info_settings.world_info']).toEqual({ globalSelect: selected });
            expect(await lib.extraBookNames(id)).toEqual(['Q', 'R']);
        } finally {
            warn.mockRestore();
        }
    });
});
