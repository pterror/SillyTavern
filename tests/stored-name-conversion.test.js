import { afterEach, beforeAll, expect, test } from 'bun:test';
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

test('makes each chat\'s locked background the chat\'s statement of the background', async () => {
    const fixture = await import('./converted-user.fixture.js');
    /** @type {string[]} */
    let nodes = [];
    /** @type {bigint} */
    let tree = 0n;
    const user = await oldUser(async (lib, { store, directories }) => {
        const card = JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', name: 'Nia', data: { name: 'Nia', description: '', first_mes: '', extensions: {} } });
        await lib.writeCard(directories, 'nia.png', card);
        nodes = await fixture.seedMessages(store, { avatar: 'nia.png' }, null, [
            { name: 'You', is_user: true, mes: 'Where are we?', extra: {} },
            { name: 'Nia', is_user: false, mes: 'A tavern.', extra: {} },
        ]);
        tree = await fixture.treeOf(store, { avatar: 'nia.png' });
        const actor = { user: 'u', session: null };
        await store.chats.mergeMetadata({ tree, at: null, set: { custom_background: 'url("backgrounds/forest.png")' }, unset: [], actor });
        await store.chats.mergeMetadata({ tree, at: nodes[1], set: { custom_background: 'url("backgrounds/old%20tavern.png")' }, unset: [], actor });
    });

    expect((await conversion.convertStoredNames({ engine, dataRoot: user.dataRoot })).counts).toMatchObject({ backgroundLocks: 2 });

    const { chats } = await stores.userStore(user.directories, 'u');
    const settings = async (/** @type {string | null} */ at) => {
        const [message] = at === null ? [null] : await chats.messageIds([at]);
        const state = await chats.store.chatQuery('state', { tree, ...(message === null ? {} : { at: message }) });
        return Object.fromEntries(state.map((/** @type {{ field: string, json: string }} */ e) => [e.field, JSON.parse(e.json)]));
    };
    expect(await settings(null)).toEqual({ 'setting:background.name': 'forest.png' });
    expect(await settings(nodes[0])).toEqual({ 'setting:background.name': 'forest.png' });
    expect(await settings(nodes[1])).toEqual({ 'setting:background.name': 'old tavern.png' });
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

test('moves name styles to their new fields and renames their hover states', async () => {
    const shared = '8a4e7c1e-0f63-4d2b-9a8e-2b7c3d1f5e60';
    const red = [{ property: 'color', value: 'red' }];
    const gold = [{ property: 'color', value: 'gold' }];
    const old = { rest: red, messagePointed: gold, wordPointed: red, note: 'the heir', uses: [shared] };
    const renamed = { rest: red, messageHover: gold, wordHover: red, note: 'the heir', uses: [shared] };
    /** @type {Record<string, bigint>} */
    const ids = {};
    const user = await oldUser(async (lib, { directories }) => {
        const card = JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', name: 'Nia', data: { name: 'Nia', description: '', first_mes: '', extensions: {} } });
        await lib.writeCard(directories, 'nia.png', card);
        ids.character = /** @type {bigint} */ ((await lib.ids(codes.TYPE.character, ['nia.png']))[0]);
        await lib.books.write('Atlas', { entries: { 0: { uid: 0, key: ['harbor'], content: 'A harbor.', extensions: { position: 1, look: old } } } });
        ids.book = /** @type {bigint} */ ((await lib.books.find('Atlas')).id);
        ids.entry = /** @type {bigint} */ ((await lib.ids(codes.TYPE.entry, [`${ids.book}:0`]))[0]);
        await lib.store.commit([
            { kind: 'jsonValue', entity: ids.character, field: '\u0001look', json: JSON.stringify(old) },
            { kind: 'jsonValue', entity: ids.book, field: '\u0001look', json: JSON.stringify({ rest: gold }) },
            { kind: 'jsonValue', entity: ids.book, field: `\u0001sharedLook:${shared}`, json: JSON.stringify({ name: 'House', look: { messagePointed: red } }) },
        ]);
        await storeFields(lib, codes.TYPE.nameStyle, 'user', {
            theme: { wordPointed: gold },
            mark: { rest: { style: 'dotted' }, messagePointed: { style: 'none' }, wordPointed: { opacity: 0.5 } },
            [`shared:${shared}`]: { name: 'Gold', look: { rest: gold, messagePointed: red } },
        });
        fs.mkdirSync(path.join(directories.root, 'look-images'));
        fs.writeFileSync(path.join(directories.root, 'look-images', 'a.png'), 'an image');
    });

    expect((await conversion.convertStoredNames({ engine, dataRoot: user.dataRoot, now: new Date('2026-11-23T00:00:00.000Z') })).counts).toMatchObject({
        nameStyles: 3, sharedNameStyles: 2, storedImages: 1,
    });

    const fieldsOf = (/** @type {import('../src/library-engine.js').LibraryEngine} */ lib, /** @type {bigint} */ id) => lib.entities([id]).then(([entity]) => Object.fromEntries((entity?.values ?? []).map(v => [String(v.field), v.json !== undefined && v.json !== '' ? JSON.parse(v.json) : v.text])));
    const read = await readStore(user.root, async lib => ({
        character: await fieldsOf(lib, ids.character),
        book: await fieldsOf(lib, ids.book),
        user: await storedFields(lib, codes.TYPE.nameStyle, 'user'),
        world: await lib.books.read('Atlas'),
    }));
    expect(read.character['\u0001look']).toBeUndefined();
    expect(read.character['\u0001nameStyle']).toEqual(renamed);
    expect(read.book['\u0001look']).toBeUndefined();
    expect(read.book[`\u0001sharedLook:${shared}`]).toBeUndefined();
    expect(read.world.nameStyle).toEqual({ rest: gold });
    expect(read.world.sharedNameStyles).toEqual([{ id: shared, name: 'House', nameStyle: { messageHover: red } }]);
    expect(read.world.entries[0].extensions).toEqual({ position: 1, nameStyle: renamed });
    expect(read.user).toMatchObject({
        theme: { wordHover: gold },
        mark: { rest: { style: 'dotted' }, messageHover: { style: 'none' }, wordHover: { opacity: 0.5 } },
        [`shared:${shared}`]: { name: 'Gold', nameStyle: { rest: gold, messageHover: red } },
    });
    expect(fs.existsSync(path.join(user.root, 'look-images'))).toBe(false);
    expect(fs.readFileSync(path.join(user.root, 'stored-images', 'a.png'), 'utf8')).toBe('an image');
    expect(fs.readFileSync(path.join(user.root, conversion.STORED_NAMES_BACKUPS, '2026-11-23T00-00-00-000Z', 'look-images', 'a.png'), 'utf8')).toBe('an image');
});
