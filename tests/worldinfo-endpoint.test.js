import { describe, test, expect, beforeAll, afterAll, beforeEach } from 'bun:test';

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

test('characters.lorebooks sets a character\'s other lorebooks without writing settings', async () => {
    const { lib } = await stores.userStore(directories, 'u');
    const { characterLinks } = await import('../src/character-links.js');
    const { readAllSettingsAsJson } = await import('../src/settings-store.js');
    const { act } = await (await import('./character-actions.fixture.js')).characterActions(user);
    const data = { name: 'Extra', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [] };
    const card = JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', ...data, data: { ...data, extensions: { world: 'First' } } });
    const [first, x, y] = await Promise.all(['First', 'X', 'Y'].map(async name => String((await lib.books.create(name, { entries: {} })).book)));
    const { id } = await lib.writeCard({ avatar: 'wi-extra.png' }, card);
    const settingsBefore = readAllSettingsAsJson(directories);
    const set = (/** @type {string[]} */ lorebooks, character = String(id)) => act('characters.lorebooks', { character, lorebooks });

    expect(await set([x, y])).toEqual({ changed: [] });
    expect(await lib.extraBookNames(id)).toEqual(['X', 'Y']);
    expect(await set([x, first])).toEqual({ changed: [] });
    expect(await lib.extraBookNames(id)).toEqual(['X']);
    expect(/** @type {any} */ ((await lib.cards([id]))[0]).data.extensions.world).toBe('First');

    expect((await set(['999999'])).rejected).toBeString();
    expect((await set([y], '999999')).rejected).toBeString();
    expect(await lib.extraBookNames(id)).toEqual(['X']);
    expect(readAllSettingsAsJson(directories)).toBe(settingsBefore);

    const [link] = characterLinks(await lib.character(id)).extras;
    await worldinfo.importWorldInfoFromRaw(directories, 'X', JSON.stringify({ entries: {} }));
    await set([x]);
    expect(characterLinks(await lib.character(id)).extras).toEqual([link]);
    await set([]);
    expect(await lib.extraBookNames(id)).toEqual([]);
});

describe('/api/settings: world_info_settings.world_info', () => {
    test('serves globalSelect without charLore and keyHashes; ignores client writes', async () => {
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
        expect(settings.world_info_settings.world_info).toEqual({ globalSelect: selected });
        expect(got.keyHashes['world_info_settings.world_info']).toBeUndefined();

        const settled = () => new Promise(resolve => setTimeout(resolve, 200));
        const other = { globalSelect: [String(q)], charLore: [{ name: 'wi-lore', extraBooks: ['P'] }] };
        expect((await postJson('/api/settings/save-partial', { keys: { 'world_info_settings.world_info': other } })).status).toBe(200);
        expect((await postJson('/api/settings/save-partial', { keys: { world_info_settings: { world_info: other } } })).status).toBe(200);
        await settled();
        expect(readSettingsAtPaths(directories, ['world_info_settings.world_info'])['world_info_settings.world_info']).toEqual({ globalSelect: selected });
        expect((await postJson('/api/settings/save', { ...settings, world_info_settings: { world_info: other } })).status).toBe(200);
        await settled();
        expect(readSettingsAtPaths(directories, ['world_info_settings.world_info'])['world_info_settings.world_info']).toEqual({ globalSelect: selected });
        expect(await lib.extraBookNames(id)).toEqual(['Q', 'R']);
    });
});
