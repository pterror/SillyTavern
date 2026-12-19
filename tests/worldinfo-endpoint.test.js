import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach, jest } from 'bun:test';



/** @type {typeof import('../src/endpoints/worldinfo.js')} */
let worldinfo;
/** @type {typeof import('../src/world-info-files.js')} */
let worldInfoFiles;
/** @type {typeof import('../src/user-stores.js')} */
let stores;
/** @type {import('node:http').Server} */
let server;
let baseUrl = '';
/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').convertedUser>>} */
let user;
/** @type {any} */
let directories;

beforeAll(async () => {
    user = await (await import('./converted-user.fixture.js')).convertedUser('st-worldinfo-test-');
    directories = user.directories;
    stores = await import('../src/user-stores.js');
    worldinfo = await import('../src/endpoints/worldinfo.js');
    worldInfoFiles = await import('../src/world-info-files.js');
    const express = (await import('express')).default;
    const app = express();
    app.use(express.json());
    app.use((/** @type {any} */ req, _res, next) => {
        req.user = user.user;
        next();
    });
    app.use('/api/worldinfo', worldinfo.router);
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

beforeEach(async () => {
    const { lib } = await stores.userStore(directories, 'u');
    for (const book of await lib.books.list()) await lib.books.delete(book.file_id);
});

async function postJson(urlPath, body) {
    return fetch(`${baseUrl}${urlPath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
}

function makeEntry(uid, content) {
    return { uid, key: [`key${uid}`], content, comment: '', disable: false };
}

/**
 * @param {{ name: string, data: object }} book
 * @returns {Promise<string | null>} the stored book's name; null when nothing was stored
 */
async function saveBook({ name, data }) {
    return worldinfo.importWorldInfoFromRaw(directories, name, JSON.stringify(data));
}

async function getBook(name) {
    return worldInfoFiles.readWorldInfo(directories, name, true);
}

describe('readWorldInfoFile', () => {
    test('matches the asynchronous read', async () => {
        const data = { entries: { 0: makeEntry(0, 'Alpha') }, name: 'Sync' };
        await saveBook({ name: 'Sync', data });
        expect(worldInfoFiles.readWorldInfoFile(directories, 'Sync', false)).toEqual(await getBook('Sync'));
        expect(worldInfoFiles.readWorldInfoFile(directories, 'Missing', true, { logMissing: false })).toEqual({ entries: {} });
        expect(worldInfoFiles.readWorldInfoFile(directories, 'Missing', false, { logMissing: false })).toBeNull();
        expect(worldInfoFiles.readWorldInfoFile(directories, '', true)).toEqual({ entries: {} });
    });

    test('opens the store synchronously after closeUserStores', async () => {
        await saveBook({ name: 'Before', data: { entries: { 0: makeEntry(0, 'kept') } } });
        await stores.closeUserStores();
        expect(worldInfoFiles.readWorldInfoFile(directories, 'Before', false).entries['0'].content).toBe('kept');
        await saveBook({ name: 'Before', data: { entries: { 0: makeEntry(0, 'changed') } } });
        expect(worldInfoFiles.readWorldInfoFile(directories, 'Before', false).entries['0'].content).toBe('changed');
        expect((await getBook('Before')).entries['0'].content).toBe('changed');
    });
});

describe('books.delete', () => {
    test('clears extensions.world, chat world_info and deleted entries', async () => {
        const store = await stores.userStore(directories, 'u');
        const { lib, chats } = store;
        await saveBook({ name: 'Linked', data: { entries: { 0: makeEntry(0, 'Alpha'), 1: makeEntry(1, 'Beta') } } });
        const removed = await lib.books.apply('Linked', [{ uid: 1, base_hash: (await import('../public/scripts/hash-utils.js')).jsonHash(makeEntry(1, 'Beta')), data: null }], []);
        expect(removed).toMatchObject({ deleted: ['1'] });
        expect(/** @type {any} */ (await lib.books.deleted('Linked')).entries).toHaveLength(1);
        const card = { spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Linker', extensions: { world: 'Linked' } } };
        await lib.writeCard(directories, 'linker.png', JSON.stringify(card));
        const [tree] = await lib.ids((await import('../src/library-codes.js')).TYPE.character, ['linker.png']);
        await chats.mergeMetadata({ tree, at: null, set: { world_info: 'Linked' }, unset: [], actor: { user: 'u' } });
        expect((await chats.metadata(tree, null)).world_info).toBe('Linked');
        const book = await lib.books.find('Linked');

        const gone = await lib.books.delete('Linked');
        expect(await lib.store.libraryKeys(/** @type {any} */ (gone).characters)).toMatchObject([{ key: 'linker.png' }]);
        expect(await lib.store.libraryKeys(/** @type {any} */ (gone).trees)).toMatchObject([{ key: 'linker.png' }]);

        expect((await chats.metadata(tree, null)).world_info).toBeUndefined();
        expect(/** @type {any} */ ((await lib.cards(['linker.png']))[0]).data.extensions.world).toBeUndefined();
        expect(await lib.store.worldQuery('linkers', { book: book?.id, limit: 10 })).toEqual({ ids: [], more: false });
        expect(await lib.store.worldQuery('chatLinks', { book: book?.id, limit: 10 })).toEqual({ changes: [], more: false });
        await saveBook({ name: 'Linked', data: { entries: {} } });
        expect(/** @type {any} */ (await lib.books.deleted('Linked')).entries).toEqual([]);
        expect((await chats.metadata(tree, null)).world_info).toBeUndefined();
        expect(/** @type {any} */ ((await lib.cards(['linker.png']))[0]).data.extensions.world).toBeUndefined();
    });
});

describe('importWorldInfoFromRaw: card copies', () => {
    const copy = { entries: { 0: makeEntry(0, 'Card lore') }, originalData: { name: 'Card book', entries: [{ id: 0, keys: ['key0'], content: 'Card lore', enabled: true, insertion_order: 100 }] } };

    test('returns null for a book with originalData', async () => {
        expect(await saveBook({ name: 'Copy', data: copy })).toBeNull();
        expect(await getBook('Copy')).toEqual({ entries: {} });
    });
});

describe('readWorldInfo: missing books', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    /**
     * @param {import('bun:test').Mock<typeof console.error>} errorSpy
     * @param {string} name
     */
    function printsFor(errorSpy, name) {
        return errorSpy.mock.calls.filter(([message]) => String(message).includes(`${name}.json`)).length;
    }

    test('returns { entries: {} } and logs once per absence', async () => {
        const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
        for (let i = 0; i < 3; i++) {
            expect(await getBook('Ghost Get')).toEqual({ entries: {} });
            expect(worldInfoFiles.readWorldInfoFile(directories, 'Ghost Get', true)).toEqual({ entries: {} });
        }
        expect(printsFor(errors, 'Ghost Get')).toBe(1);
        await saveBook({ name: 'Ghost Get', data: { entries: {} } });
        await getBook('Ghost Get');
        await (await stores.userStore(directories, 'u')).lib.books.delete('Ghost Get');
        await getBook('Ghost Get');
        expect(printsFor(errors, 'Ghost Get')).toBe(2);
    });
});

describe('POST /api/worldinfo/additional-books', () => {
    /**
     * @param {string} name
     * @param {object} entries
     * @param {object} [extra]
     */
    async function writeBook(name, entries, extra = {}) {
        expect(await saveBook({ name, data: { entries, ...extra } })).toBe(name);
    }

    test('add, remove and set extra books without writing settings', async () => {
        const { lib } = await stores.userStore(directories, 'u');
        const { readAllSettingsAsJson } = await import('../src/settings-store.js');
        const data = { name: 'Extra', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [] };
        const card = (/** @type {string} */ world) => JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', ...data, data: { ...data, extensions: { world } } });
        for (const name of ['First', 'X', 'Y']) await writeBook(name, {});
        await lib.writeCard(directories, 'wi-extra.png', card('First'));
        const settingsBefore = readAllSettingsAsJson(directories);
        const op = async (/** @type {object} */ body) => postJson('/api/worldinfo/additional-books', { characterAvatar: 'wi-extra', ...body });

        expect(await (await op({ op: 'add', books: ['X', 'Y', 'X'] })).json()).toEqual({ result: 'ok', extraBooks: ['X', 'Y'] });
        expect(await (await op({ op: 'remove', books: ['X'] })).json()).toEqual({ result: 'ok', extraBooks: ['Y'] });
        expect(await (await op({ op: 'set', books: ['X', 'First'] })).json()).toEqual({ result: 'ok', extraBooks: ['X'] });
        expect(await lib.extraBookNames('wi-extra.png')).toEqual(['X']);
        expect(/** @type {any} */ ((await lib.cards(['wi-extra.png']))[0]).data.extensions.world).toBe('First');

        const unknownBook = await op({ op: 'add', books: ['Nope'] });
        expect(unknownBook.status).toBe(404);
        expect((await unknownBook.json()).unknownBooks).toEqual(['Nope']);
        const unknownCharacter = await postJson('/api/worldinfo/additional-books', { characterAvatar: 'nobody', op: 'add', books: ['Y'] });
        expect(unknownCharacter.status).toBe(404);
        expect(await lib.extraBookNames('wi-extra.png')).toEqual(['X']);
        expect(readAllSettingsAsJson(directories)).toBe(settingsBefore);
        expect((await op({ op: 'set', books: [] })).status).toBe(400);
        expect(await (await op({ op: 'remove', books: [] })).json()).toEqual({ result: 'ok', extraBooks: ['X'] });
    });

});

describe('/api/settings: world_info_settings.world_info', () => {
    test('serves charLore without keyHashes; ignores client writes', async () => {
        const { lib } = await stores.userStore(directories, 'u');
        const { readSettingsAtPaths, writeSettingsKeys } = await import('../src/settings-store.js');
        const data = { name: 'Lore', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [] };
        const card = JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', ...data, data: { ...data, extensions: { world: 'P' } } });
        for (const name of ['P', 'Q', 'R']) await lib.books.write(name, { entries: {} });
        await lib.writeCard(directories, 'wi-lore.png', card);
        await lib.extraLinks('wi-lore.png', 'add', ['Q', 'R']);
        writeSettingsKeys(directories, { world_info_settings: { world_info: { globalSelect: ['P'] } } });

        const got = await (await postJson('/api/settings/get', {})).json();
        const settings = JSON.parse(got.settings);
        expect(settings.world_info_settings.world_info.charLore).toContainEqual({ name: 'wi-lore', extraBooks: ['Q', 'R'] });
        expect(settings.world_info_settings.world_info.globalSelect).toEqual(['P']);
        expect(got.keyHashes['world_info_settings.world_info']).toBeUndefined();
        expect(got.keyHashes['world_info_settings.world_info.charLore']).toBeUndefined();

        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const settled = () => new Promise(resolve => setTimeout(resolve, 200));
        try {
            const other = { globalSelect: ['Q'], charLore: [{ name: 'wi-lore', extraBooks: ['P'] }] };
            expect((await postJson('/api/settings/save-partial', { keys: { 'world_info_settings.world_info': other } })).status).toBe(200);
            expect((await postJson('/api/settings/save-partial', { keys: { world_info_settings: { world_info: other } } })).status).toBe(200);
            await settled();
            expect(readSettingsAtPaths(directories, ['world_info_settings.world_info'])['world_info_settings.world_info']).toEqual({ globalSelect: ['P'] });
            expect((await postJson('/api/settings/save', { ...settings, world_info_settings: { world_info: other } })).status).toBe(200);
            await settled();
            expect(readSettingsAtPaths(directories, ['world_info_settings.world_info'])['world_info_settings.world_info']).toEqual({ globalSelect: ['P'] });
            expect(await lib.extraBookNames('wi-lore.png')).toEqual(['Q', 'R']);
        } finally {
            warn.mockRestore();
        }
    });
});
