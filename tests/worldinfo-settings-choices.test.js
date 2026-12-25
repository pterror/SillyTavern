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
    app.use('/api/settings', (await import('../src/endpoints/settings.js')).router);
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
 * @param {Record<string, string>} lorebooks
 */
async function chooseBooks(globalSelect, lorebooks) {
    const settings = settingsStore.readAllSettings(directories);
    await settingsStore.writeAllSettings(directories, {
        ...settings,
        world_info_settings: { ...settings.world_info_settings, world_info: { globalSelect, charLore: [{ name: 'a', extraBooks: globalSelect }] } },
        power_user: { ...settings.power_user, persona_data: Object.fromEntries(Object.entries(lorebooks).map(([avatar, lorebook]) => [avatar, { name: avatar, description: '', lorebook, connections: [] }])) },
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
    const savedSettings = settingsStore.readSettingsAtPaths(directories, ['world_info_settings.world_info', 'power_user.persona_data']);
    return {
        globalSelect: savedSettings['world_info_settings.world_info'].globalSelect,
        lorebooks: Object.fromEntries(Object.entries(/** @type {Record<string, any>} */ (savedSettings['power_user.persona_data'])).map(([avatar, p]) => [avatar, p.lorebook])),
    };
}

async function settingsVersions() {
    const { TYPE } = await import('../src/library-codes.js');
    const { lib } = user.store;
    const ids = [...await lib.ids(TYPE.user, ['u']), ...await lib.ids(TYPE.persona, ['p.png', 'q.png'])];
    return (await lib.entities(/** @type {bigint[]} */ (ids))).map(e => e?.version);
}

describe('worldbuildingWorldPorts: settings lorebook choices', () => {

    test('renameWorld renames globalSelect and persona lorebook choices', async () => {
        await writeBook('Old');
        await writeBook('Other');
        await chooseBooks(['Old', 'Other'], { 'p.png': 'Old', 'q.png': 'Other' });
        const versions = await settingsVersions();

        expect(await worlds.renameWorld(who, await bookId('Old'), 'New')).toBe('ok');
        expect(chosen()).toEqual({ globalSelect: ['New', 'Other'], lorebooks: { 'p.png': 'New', 'q.png': 'Other' } });
        expect(await settingsVersions()).toEqual(versions);
        const { settingsDocumentOf } = await import('../src/settings-documents.js');
        expect(settingsDocumentOf(directories)?.settingsFor({ avatar: 'nobody.png', groupId: 'nogroup' }).world_info_settings.world_info.globalSelect).toEqual(['New', 'Other']);

    });

    test('deleteWorld drops the book from globalSelect and persona lorebooks', async () => {
        await writeBook('Gone');
        await writeBook('Stays');
        await chooseBooks(['Gone', 'Stays'], { 'p.png': 'Gone', 'q.png': 'Stays' });
        expect(await worlds.deleteWorld(who, await bookId('Gone'))).toMatchObject({ next: expect.any(String) });
        expect(chosen()).toEqual({ globalSelect: ['Stays'], lorebooks: { 'p.png': '', 'q.png': 'Stays' } });
        const page = settingsStore.readAllSettings(directories);
        const hash = settingsHash.pageSettingsHash(page);
        const save = await postJson('/api/settings/save', { ...page, swipes: !page.swipes }, { 'X-Settings-Hash': String(hash) });
        expect(save.status).toBe(200);

        await writeBook('Gone');
        expect(chosen().globalSelect).toEqual(['Stays']);
        const { setSettingsDocument } = await import('../src/settings-documents.js');
        const { openSettingsDocument } = await import('../src/settings-document.js');
        setSettingsDocument(directories, undefined);
        await openSettingsDocument(directories, 'u');
        expect(chosen()).toEqual({ globalSelect: ['Stays'], lorebooks: { 'p.png': '', 'q.png': 'Stays' } });
    });

    test('/api/settings/save without world_info_settings keeps globalSelect', async () => {
        await writeBook('Everywhere');
        await chooseBooks(['Everywhere'], { 'p.png': 'Everywhere' });
        const page = settingsStore.readAllSettings(directories);
        const { world_info_settings: _held, ...sent } = page;
        const save = await postJson('/api/settings/save', { ...sent, swipes: !page.swipes }, { 'X-Settings-Hash': String(settingsHash.pageSettingsHash(page)) });
        expect(save.status).toBe(200);
        expect(chosen().globalSelect).toEqual(['Everywhere']);
    });
});
