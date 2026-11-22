import { afterEach, beforeAll, expect, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';

/** @type {typeof import('../src/user-stores.js')} */
let stores;
/** @type {typeof import('../src/stored-name-conversion.js')} */
let conversion;
/** @type {typeof import('../src/library-engine.js')} */
let engines;
/** @type {typeof import('../src/library-codes.js')} */
let codes;
/** @type {typeof import('../src/entity-values.js')} */
let values;
/** @type {any} */
let engine;
/** @type {(() => Promise<void>)[]} */
const cleanups = [];

beforeAll(async () => {
    engine = (await import('../engine/load.js')).loadEngine().binding;
    stores = await import('../src/user-stores.js');
    conversion = await import('../src/stored-name-conversion.js');
    engines = await import('../src/library-engine.js');
    codes = await import('../src/library-codes.js');
    values = await import('../src/entity-values.js');
});

afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
});

/**
 * A user's store as an older server left it: `seed` writes into it, and the stored-names markers are taken away.
 * @param {(lib: import('../src/library-engine.js').LibraryEngine, user: Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>) => Promise<void>} seed
 */
async function oldUser(seed) {
    const user = await (await import('./converted-user.fixture.js')).emptyUser('st-stored-names-', stores);
    cleanups.push(user.close);
    await seed(user.store.lib, user);
    await stores.closeUserStores();
    for (const marker of stores.STORED_NAMES_MARKERS) fs.rmSync(path.join(user.root, stores.STORE_DIR, marker));
    return user;
}

/**
 * @param {string} root
 * @param {(lib: import('../src/library-engine.js').LibraryEngine) => Promise<any>} read
 */
async function readStore(root, read) {
    const lib = await engines.LibraryEngine.open(engine, path.join(root, stores.STORE_DIR));
    try {
        return await read(lib);
    } finally {
        await lib.close();
    }
}

/**
 * @param {import('../src/library-engine.js').LibraryEngine} lib
 * @param {number} type
 * @param {string} key
 * @param {Record<string, unknown>} fields
 */
async function storeFields(lib, type, key, fields) {
    /** @type {object[]} */
    const records = [];
    let [id] = await lib.ids(type, [key]);
    if (id === null) {
        id = lib.nextId++;
        records.push({ kind: 'entityCreate', entity: id, type, key, added: Date.now() });
    }
    const writes = values.historyWrites(await lib.stamper(null, records));
    for (const [field, value] of Object.entries(fields)) records.push(...writes.json(id, field, JSON.stringify(value), undefined));
    await lib.store.commit(records);
}

/**
 * @param {import('../src/library-engine.js').LibraryEngine} lib
 * @param {number} type
 * @param {string} key
 */
async function storedFields(lib, type, key) {
    const entity = await lib.entity(type, key);
    return Object.fromEntries((entity?.values ?? []).map(v => [String(v.field), v.json !== undefined && v.json !== '' ? JSON.parse(v.json) : v.text]));
}

test('renames the swipes keybindings and the visible samplers', async () => {
    const user = await oldUser(lib => storeFields(lib, codes.TYPE.user, 'u', {
        'o:power_user.keybindings': {
            'alternatives.moveUp': { keys: ['alt+up'] },
            'message.alternatives': { keys: ['s'] },
            'chat.stop': { keys: ['ctrl+period'] },
        },
        'o:power_user.sampler_select': { llamacpp: { manual: true, shown: ['temp'] }, tabby: { manual: false, shown: [] } },
    }));

    expect(await conversion.convertStoredNames({ engine, dataRoot: user.dataRoot })).toMatchObject({
        users: 1, skipped: 0, backedUp: 1, counts: { keybindings: 2, samplerSelections: 2 },
    });

    const fields = await readStore(user.root, lib => storedFields(lib, codes.TYPE.user, 'u'));
    expect(fields['o:power_user.keybindings']).toEqual({
        'swipes.moveUp': { keys: ['alt+up'] },
        'message.swipes': { keys: ['s'] },
        'chat.stop': { keys: ['ctrl+period'] },
    });
    expect(fields['o:power_user.sampler_select']).toEqual({ llamacpp: { manual: true, visible: ['temp'] }, tabby: { manual: false, visible: [] } });
    for (const marker of stores.STORED_NAMES_MARKERS) expect(fs.existsSync(path.join(user.root, stores.STORE_DIR, marker))).toBe(true);
    expect(await stores.oldFormatLine({ root: user.root })).toBeNull();
});

test('backs up the store before converting it, and converts it once', async () => {
    const user = await oldUser(lib => storeFields(lib, codes.TYPE.user, 'u', { 'o:power_user.keybindings': { 'alternatives.moveLast': { keys: ['end'] } } }));
    expect(await stores.oldFormatLine({ root: user.root })).toContain('convert-stored-names.mjs');

    const first = await conversion.convertStoredNames({ engine, dataRoot: user.dataRoot, now: new Date('2026-11-23T01:02:03.004Z') });
    expect(first).toMatchObject({ users: 1, skipped: 0, backedUp: 1 });

    const backup = path.join(user.root, conversion.STORED_NAMES_BACKUPS, '2026-11-23T01-02-03-004Z');
    const kept = await readStore(backup, lib => storedFields(lib, codes.TYPE.user, 'u'));
    expect(kept['o:power_user.keybindings']).toEqual({ 'alternatives.moveLast': { keys: ['end'] } });

    expect(await conversion.convertStoredNames({ engine, dataRoot: user.dataRoot })).toEqual({ users: 1, skipped: 1, backedUp: 0, counts: {} });
    expect(fs.readdirSync(path.join(user.root, conversion.STORED_NAMES_BACKUPS))).toEqual(['2026-11-23T01-02-03-004Z']);
    const fields = await readStore(user.root, lib => storedFields(lib, codes.TYPE.user, 'u'));
    expect(fields['o:power_user.keybindings']).toEqual({ 'swipes.moveLast': { keys: ['end'] } });
});

test('runs a step again without its marker, changing only what is still under an old name', async () => {
    const user = await oldUser(lib => storeFields(lib, codes.TYPE.user, 'u', { 'o:power_user.keybindings': { 'swipes.moveUp': { keys: ['k'] }, 'alternatives.moveUp': { keys: ['alt+up'] } } }));

    const done = await conversion.convertStoredNames({ engine, dataRoot: user.dataRoot, now: new Date('2026-11-23T00:00:00.000Z') });
    expect(done.counts.keybindings).toBe(1);
    const fields = await readStore(user.root, lib => storedFields(lib, codes.TYPE.user, 'u'));
    expect(fields['o:power_user.keybindings']).toEqual({ 'swipes.moveUp': { keys: ['k'] } });

    for (const marker of stores.STORED_NAMES_MARKERS) fs.rmSync(path.join(user.root, stores.STORE_DIR, marker));
    const again = await conversion.convertStoredNames({ engine, dataRoot: user.dataRoot, now: new Date('2026-11-23T00:00:01.000Z') });
    expect(again).toMatchObject({ users: 1, skipped: 0, backedUp: 1 });
    expect(Object.values(again.counts).every(count => count === 0)).toBe(true);
    expect(fs.readdirSync(path.join(user.root, conversion.STORED_NAMES_BACKUPS)).sort()).toEqual(['2026-11-23T00-00-00-000Z', '2026-11-23T00-00-01-000Z']);
});

test('renames a world\'s name suggestion and its saved views\' row fields', async () => {
    const view = (/** @type {string} */ id) => ({ id, name: id, groupBy: null, drawing: 'rows', fields: ['triggers', 'comesIn', 'goes', 'order'] });
    /** @type {bigint} */
    let book = 0n;
    const user = await oldUser(async lib => {
        await lib.books.write('Atlas', { entries: { 0: { uid: 0, key: ['harbor'], content: 'A harbor.' } } });
        book = /** @type {bigint} */ ((await lib.books.find('Atlas')).id);
        await lib.store.commit([
            { kind: 'textValue', entity: book, field: '\u0001namesOffer', text: 'done' },
            { kind: 'jsonValue', entity: book, field: 'views', json: JSON.stringify([view('prompt'), { id: 'plain', name: 'Plain', fields: ['order'] }]) },
            { kind: 'textValue', entity: book, field: '\u0001views', text: JSON.stringify({ changed: { prompt: view('prompt') }, own: [view('mine')] }) },
        ]);
    });

    expect((await conversion.convertStoredNames({ engine, dataRoot: user.dataRoot })).counts).toMatchObject({ nameSuggestions: 1, savedViews: 3 });

    const renamed = ['triggers', 'status', 'position', 'order'];
    const fields = await readStore(user.root, async lib => Object.fromEntries((await lib.entities([book]))[0].values.map(v => [String(v.field), v.json ?? v.text])));
    expect(fields['\u0001namesOffer']).toBeUndefined();
    expect(fields['\u0001nameSuggestion']).toBe('done');
    expect(JSON.parse(fields.views).map((/** @type {any} */ v) => v.fields)).toEqual([renamed, ['order']]);
    const userViews = JSON.parse(fields['\u0001views']);
    expect([userViews.changed.prompt.fields, userViews.own[0].fields]).toEqual([renamed, renamed]);
});

test('renames the reasons in each message\'s activation record', async () => {
    const fixture = await import('./converted-user.fixture.js');
    const ref = { book: '1', entry: '2' };
    const record = {
        entries: [{ ref, why: 'key', step: 1, keys: [], via: [], position: 0, depth: null, role: null }],
        cut: [{ ref: { book: '1', entry: '3' }, why: 'budget' }],
    };
    /** @type {string[]} */
    let nodes = [];
    const user = await oldUser(async (lib, { store, directories }) => {
        const card = JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', name: 'Nia', data: { name: 'Nia', description: '', first_mes: '', extensions: {} } });
        await lib.writeCard(directories, 'nia.png', card);
        nodes = await fixture.seedMessages(store, { avatar: 'nia.png' }, null, [
            { name: 'You', is_user: true, mes: 'The lantern?', extra: {} },
            { name: 'Nia', is_user: false, mes: 'It glows.', extra: { activations: record, api: 'openai' } },
        ]);
    });

    expect((await conversion.convertStoredNames({ engine, dataRoot: user.dataRoot })).counts).toMatchObject({ activationRecords: 1 });

    const { chats } = await stores.userStore(user.directories, 'u');
    const [, reply] = await chats.decoded([...(await chats.stored(await chats.messageIds(nodes))).values()]);
    expect(reply.extra).toEqual({
        activations: {
            entries: [{ ref, reason: 'key', step: 1, keys: [], via: [], position: 0, depth: null, role: null }],
            cut: [{ ref: { book: '1', entry: '3' }, reason: 'budget' }],
        },
        api: 'openai',
    });
});
