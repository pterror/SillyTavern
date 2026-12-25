import { describe, test, expect, beforeAll, afterAll } from 'bun:test';



/** @type {import('node:http').Server} */
let server;
let baseUrl = '';
/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {any} */
let directories;
/** @type {typeof import('../src/settings-store.js')} */
let settingsStore;
/** @type {typeof import('../src/settings-hash.js')} */
let settingsHash;
/** @type {ReturnType<typeof import('../src/world-info/worldbuilding-worlds.js').worldbuildingWorldPorts>} */
let worlds;
/** @type {{ user: any, session: string }} */
let who;

beforeAll(async () => {
    user = await (await import('./converted-user.fixture.js')).emptyUser('st-worldinfo-choices-test-');
    directories = user.directories;
    settingsStore = await import('../src/settings-store.js');
    settingsHash = await import('../src/settings-hash.js');
    await (await import('../src/settings-document.js')).openSettingsDocument(directories, 'u');
    const { settingsDocumentOf } = await import('../src/settings-documents.js');
    const { worldbuildingWorldPorts } = await import('../src/world-info/worldbuilding-worlds.js');
    worlds = worldbuildingWorldPorts({
        libOf: async () => user.store.lib,
        userSetting: async (_user, name) => settingsDocumentOf(directories)?.resolve([], [name])[name]?.value,
        async stateUserSetting(_user, name, value) {
            await settingsDocumentOf(directories)?.state([], name, value, { level: 'user', session: null, device: undefined, avatar: null, groupId: null, line: null, actor: { user: 'u', session: null } });
        },
        booksChanged: (_user, change) => /** @type {any} */ (settingsDocumentOf(directories)).booksChanged(change),
    });
    who = { user: { handle: 'u', directories }, session: 's' };
    const express = (await import('express')).default;
    const app = express();
    app.use(express.json());
    app.use((/** @type {any} */ req, _res, next) => {
        req.user = user.user;
        next();
    });
    app.use('/api/worldinfo', (await import('../src/endpoints/worldinfo.js')).router);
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

/**
 * @param {string} urlPath
 * @param {unknown} body
 * @param {Record<string, string>} [headers]
 */
function postJson(urlPath, body, headers = {}) {
    return fetch(`${baseUrl}${urlPath}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
}

/**
 * @param {string} name
 */
async function writeBook(name) {
    const { importWorldInfoFromRaw } = await import('../src/endpoints/worldinfo.js');
    expect(await importWorldInfoFromRaw(directories, name, JSON.stringify({ entries: { 0: { uid: 0, key: ['k'], content: name } } }))).toMatchObject({ name });
}

/**
 * @param {string[]} globalSelect
 */
async function chooseBooks(globalSelect) {
    const settings = settingsStore.readAllSettings(directories);
    await settingsStore.writeAllSettings(directories, {
        ...settings,
        world_info_settings: { ...settings.world_info_settings, world_info: { globalSelect, charLore: [{ name: 'a', extraBooks: globalSelect }] } },
    });
}

/**
 * @param {string} name
 * @returns {Promise<string>}
 */
async function bookId(name) {
    return String(/** @type {{ id: bigint }} */ (await user.store.lib.books.find(name)).id);
}

function chosen() {
    return settingsStore.readSettingsAtPaths(directories, ['world_info_settings.world_info'])['world_info_settings.world_info'].globalSelect;
}

async function settingsVersion() {
    const { TYPE } = await import('../src/library-codes.js');
    const { lib } = user.store;
    const [stored] = await lib.entities(await lib.ids(TYPE.user, ['u']));
    return stored?.version;
}

describe('worldbuildingWorldPorts: settings lorebook choices', () => {

    test('renameWorld renames globalSelect choices', async () => {
        await writeBook('Old');
        await writeBook('Other');
        await chooseBooks(['Old', 'Other']);
        const version = await settingsVersion();

        expect(await worlds.renameWorld(who, await bookId('Old'), 'New')).toBe('ok');
        expect(chosen()).toEqual(['New', 'Other']);
        expect(await settingsVersion()).toBe(version);
        const { settingsDocumentOf } = await import('../src/settings-documents.js');
        expect(settingsDocumentOf(directories)?.settingsFor({ avatar: 'nobody.png', groupId: 'nogroup' }).world_info_settings.world_info.globalSelect).toEqual(['New', 'Other']);

    });

    test('deleteWorld drops the book from globalSelect until it is restored', async () => {
        await writeBook('Gone');
        await writeBook('Stays');
        await chooseBooks(['Gone', 'Stays']);
        const gone = await bookId('Gone');
        expect(await worlds.deleteWorld(who, gone)).toBe('ok');
        expect(chosen()).toEqual(['Stays']);
        expect(await worlds.restoreWorld(who, gone)).toBe('ok');
        expect(chosen()).toEqual(['Gone', 'Stays']);
        expect(await worlds.deleteWorld(who, gone)).toBe('ok');
        const page = settingsStore.readAllSettings(directories);
        const hash = settingsHash.pageSettingsHash(page);
        const save = await postJson('/api/settings/save', { ...page, swipes: !page.swipes }, { 'X-Settings-Hash': String(hash) });
        expect(save.status).toBe(200);

        await writeBook('Gone');
        expect(chosen()).toEqual(['Stays']);
        const { setSettingsDocument } = await import('../src/settings-documents.js');
        const { openSettingsDocument } = await import('../src/settings-document.js');
        setSettingsDocument(directories, undefined);
        await openSettingsDocument(directories, 'u');
        expect(chosen()).toEqual(['Stays']);
    });

    test('/api/settings/save without world_info_settings keeps globalSelect', async () => {
        await writeBook('Everywhere');
        await chooseBooks(['Everywhere']);
        const page = settingsStore.readAllSettings(directories);
        const { world_info_settings: _held, ...sent } = page;
        const save = await postJson('/api/settings/save', { ...sent, swipes: !page.swipes }, { 'X-Settings-Hash': String(settingsHash.pageSettingsHash(page)) });
        expect(save.status).toBe(200);
        expect(chosen()).toEqual(['Everywhere']);
    });
});
