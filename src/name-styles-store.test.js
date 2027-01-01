import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, test } from 'bun:test';

import { nameStylesFeature } from '@st/name-styles/server';
import { HAS_LOOK, NO_NAME_STYLE_ID, nameStyleCss } from '@st/protocol/name-styles';
import { FIELD, NAME_STYLE_FIELD, TYPE } from './library-codes.js';
import { fontsDirectory, storedImagesDirectory, nameStylesPorts } from './name-styles-store.js';
import { bookmarkNameStyleDeletes } from './bookmark-name-styles.js';
import { write as writeCard } from './character-card-parser.js';
import { cardParts } from './library-engine.js';
import { worldbuildingWorldPorts } from './world-info/worldbuilding-worlds.js';

const { emptyUser, writeCardWithImage, writeLibraryCard } = await import('../tests/converted-user.fixture.js');
const image = fs.readFileSync(path.join(import.meta.dirname, '..', 'public', 'img', 'ai4.png'));
const user = await emptyUser('st-name-styles-store-test-');
afterAll(() => user.close());
const lib = user.store.lib;
const uiUser = /** @type {import('@st/server-ui').User} */ ({ handle: 'u', directories: user.directories });
const who = { user: uiUser, session: 's' };
const context = { user: uiUser, session: 's', chat: null, upload: null };

const holder = lib.nextId++;
await lib.store.commit([{ kind: 'entityCreate', entity: holder, type: TYPE.user, key: 'u', added: 0 }]);
const worlds = worldbuildingWorldPorts({ libOf: async () => lib, booksChanged: async (_user, change) => change() });
/** @type {import('@st/server-ui').User[]} */
const renderedChanges = [];
const nameStyles = nameStylesFeature(nameStylesPorts({ libOf: async () => lib }), { renderedChanged: user => renderedChanges.push(user) });

/**
 * @param {string} type
 * @param {unknown} payload
 * @param {import('@st/server-ui').Upload | null} [upload]
 */
const act = (type, payload, upload = null) => nameStyles.feature.actions[type]({ ...context, upload }, payload);

/**
 * @param {string} name
 * @param {string | Buffer} contents
 */
function upload(name, contents) {
    const file = path.join(user.dataRoot, `upload-${crypto.randomUUID()}-${name}`);
    fs.writeFileSync(file, contents);
    return { path: file, name, type: 'application/octet-stream', size: Buffer.byteLength(contents) };
}

/**
 * @param {unknown} file
 * @param {string} name
 */
async function importWorld(file, name) {
    const made = await worlds.importWorld(who, upload(`${name}.json`, JSON.stringify(file)));
    if (!('book' in made)) throw new Error(`no world: ${JSON.stringify(made)}`);
    return made.book;
}

/**
 * @param {string} book
 * @param {number} uid
 */
const entryOf = async (book, uid) => String((await lib.ids(TYPE.place, [`${book}:${uid}`]))[0]);

/**
 * @param {string[]} things
 */
async function renderedNameStyles(things) {
    const foundNameStyles = await nameStyles.nameStylesFor(uiUser, things);
    return Object.fromEntries(things.map(t => [t, (foundNameStyles.things[t] ?? NO_NAME_STYLE_ID) === NO_NAME_STYLE_ID ? null : foundNameStyles.styles[foundNameStyles.things[t]]]));
}

const red = [{ property: 'color', value: 'red' }];
const set = (level, state, declarations) => act('nameStyles.setDeclarations', { level, state, set: declarations, reset: [] });

test('stores an entry style sanitized on every write', async () => {
    const book = await importWorld({
        entries: {
            0: { uid: 0, key: ['Ilse'], content: 'x', extensions: { nameStyle: { rest: [{ property: 'color', value: 'teal' }, { property: 'position', value: 'fixed' }] } } },
        },
    }, 'Sanitized');
    const entry = await entryOf(book, 0);
    const [{ entry: own }] = await lib.store.worldQuery('places', { ids: [BigInt(entry)] });
    const [stored] = await lib.entities([own], { fields: [NAME_STYLE_FIELD], lists: [] });
    assert.deepEqual(JSON.parse(stored.values[0].json), { rest: [{ property: 'color', value: 'teal' }] });
    const declarationsChange = await set({ thing: entry }, 'wordHover', [{ property: 'text-shadow', value: '0 0 2px gold' }, { property: 'width', value: '9px' }]);
    assert.deepEqual(declarationsChange.own, ['nameStyles.nameStyle', 'nameStyles.rendered']);
    assert.deepEqual(declarationsChange.outcome, { rejected: [{ property: 'width', value: '9px', why: 'This property can’t be set.' }] });
    const exported = JSON.parse((await worlds.exportWorld(uiUser, book)).json);
    assert.deepEqual(exported.entries[0].extensions.nameStyle, {
        rest: [{ property: 'color', value: 'teal' }],
        wordHover: [{ property: 'text-shadow', value: '0 0 2px gold' }],
    });
});

test('resolves styles from theme, world and shared styles, then the item', async () => {
    const book = await importWorld({ entries: { 0: { uid: 0, key: ['A'], content: 'a' }, 1: { uid: 1, key: ['B'], content: 'b' } } }, 'Cascade');
    const [a, b] = [await entryOf(book, 0), await entryOf(book, 1)];
    await set({ theme: true }, 'rest', [{ property: 'color', value: 'gray' }, { property: 'font-style', value: 'italic' }]);
    await set({ thing: book }, 'rest', [{ property: 'color', value: 'teal' }]);
    const house = (await act('nameStyles.makeShared', { name: 'House', world: book, usedBy: a })).outcome.id;
    const everywhere = (await act('nameStyles.makeShared', { name: 'Everywhere', world: null, usedBy: null })).outcome.id;
    await set({ shared: { id: house, world: book } }, 'rest', [{ property: 'color', value: 'gold' }, { property: 'font-weight', value: 'bold' }]);
    await set({ shared: { id: everywhere, world: null } }, 'rest', [{ property: 'font-weight', value: '300' }]);
    await act('nameStyles.use', { thing: a, shared: everywhere, before: null });
    await set({ thing: a }, 'selected', red);
    const nameStyle = await renderedNameStyles([a, b, book]);
    assert.deepEqual(nameStyle[a].layers, {
        rest: [{ property: 'font-style', value: 'italic' }, { property: 'color', value: 'gold' }, { property: 'font-weight', value: '300' }],
        selected: red,
    });
    assert.deepEqual(nameStyle[b].layers.rest, [{ property: 'font-style', value: 'italic' }, { property: 'color', value: 'teal' }]);
    assert.deepEqual(nameStyle[book].layers.rest, [{ property: 'font-style', value: 'italic' }, { property: 'color', value: 'teal' }]);
    await act('nameStyles.use', { thing: a, shared: everywhere, before: house });
    assert.deepEqual((await renderedNameStyles([a]))[a].layers.rest.slice(0, 2), [{ property: 'font-style', value: 'italic' }, { property: 'color', value: 'gold' }]);
    assert.equal((await renderedNameStyles([a]))[a].layers.rest.find(d => d.property === 'font-weight').value, 'bold');
    const other = await importWorld({ entries: { 0: { uid: 0, key: ['C'], content: 'c' } } }, 'Elsewhere');
    const c = await entryOf(other, 0);
    assert.equal((await act('nameStyles.use', { thing: c, shared: house, before: null })).rejected, 'That shared look isn’t available here.');
    assert.equal((await act('nameStyles.makeShared', { name: 'Stray', world: book, usedBy: c })).rejected, 'That shared look isn’t available here.');
    assert.deepEqual(nameStyleCss(a, (await renderedNameStyles([a]))[a]).split('\n')[0], `.name-style-${a}${HAS_LOOK} { font-style: italic; color: gold; font-weight: bold; }`);
    await set({ theme: true }, 'rest', []);
    await act('nameStyles.setDeclarations', { level: { theme: true }, state: 'rest', set: [], reset: ['color', 'font-style'] });
});

test('moves a shared style between world and user without rewriting its uses', async () => {
    const book = await importWorld({ entries: { 0: { uid: 0, key: ['A'], content: 'a' } } }, 'Mover');
    const a = await entryOf(book, 0);
    const id = (await act('nameStyles.makeShared', { name: 'Moving', world: book, usedBy: a })).outcome.id;
    await set({ shared: { id, world: book } }, 'rest', red);
    assert.deepEqual((await renderedNameStyles([a]))[a].layers.rest, red);
    assert.deepEqual((await act('nameStyles.moveShared', { shared: { id, world: book }, to: null })).own, ['nameStyles.nameStyle', 'nameStyles.rendered', 'nameStyles.theme']);
    assert.deepEqual((await renderedNameStyles([a]))[a].layers.rest, red);
    const exported = JSON.parse((await worlds.exportWorld(uiUser, book)).json);
    assert.equal(exported.sharedNameStyles, undefined);
    assert.deepEqual((await nameStylesPorts({ libOf: async () => lib }).listShared(uiUser, book)).find(s => s.id === id), { id, world: null, name: 'Moving' });
    await act('nameStyles.moveShared', { shared: { id, world: null }, to: book });
    assert.equal(JSON.parse((await worlds.exportWorld(uiUser, book)).json).sharedNameStyles[0].id, id);
    await act('nameStyles.renameShared', { shared: { id, world: book }, name: 'Moved' });
    await act('nameStyles.deleteShared', { shared: { id, world: book } });
    assert.equal((await renderedNameStyles([a]))[a], null);
    await act('nameStyles.open', { thing: a });
    const view = await nameStyles.feature.views['nameStyles.nameStyle'](context);
    assert.deepEqual(view.uses, [{ id, world: null, name: null, nameStyle: null }]);
    await act('nameStyles.stopUsing', { thing: a, shared: id });
    assert.deepEqual((await nameStyles.feature.views['nameStyles.nameStyle'](context)).uses, []);
});

const woff2 = (seed) => Buffer.concat([Buffer.from('wOF2'), Buffer.from(seed)]);

test('stores world fonts once by hash and exports them with the world', async () => {
    const book = await importWorld({ entries: { 0: { uid: 0, key: ['A'], content: 'a' } } }, 'Typeset');
    const second = await importWorld({ entries: {} }, 'Typeset again');
    const bytes = woff2('glyphs');
    const hash = crypto.createHash('sha256').update(bytes).digest('hex');
    const one = await act('nameStyles.uploadFont', { world: book, name: 'Gothic' }, upload('g.woff2', bytes));
    const two = await act('nameStyles.uploadFont', { world: second, name: 'Gothic too' }, upload('g2.woff2', bytes));
    assert.equal(one.outcome.id, `${hash}.woff2`);
    assert.equal(two.outcome.id, one.outcome.id);
    assert.deepEqual(fs.readdirSync(fontsDirectory(user.directories.root)), [`${hash}.woff2`]);
    assert.equal((await act('nameStyles.uploadFont', { world: book, name: 'No' }, upload('n.txt', 'hello'))).rejected, 'That file isn’t a font. Use a WOFF2, WOFF, TTF or OTF file.');
    const a = await entryOf(book, 0);
    const font = one.outcome.id;
    assert.equal((await set({ thing: (await entryOf(book, 0)) }, 'rest', [{ property: 'font-family', value: `"${font}", serif` }])).outcome.rejected.length, 0);
    const nameStyle = (await renderedNameStyles([a]))[a];
    assert.deepEqual(nameStyle.fonts, [{ family: `name-style-font-${hash.slice(0, 16)}`, url: `/fonts/${font}`, format: 'woff2' }]);
    assert.equal((await set({ theme: true }, 'rest', [{ property: 'font-family', value: `"${font}"` }])).outcome.rejected.length, 1);
    const shared = (await act('nameStyles.makeShared', { name: 'Gothic look', world: book, usedBy: null })).outcome.id;
    await set({ shared: { id: shared, world: book } }, 'rest', [{ property: 'font-family', value: `"${font}"` }, { property: 'color', value: 'plum' }]);
    await set({ thing: book }, 'rest', red);
    const file = JSON.parse((await worlds.exportWorld(uiUser, book)).json);
    assert.deepEqual(file.fonts, [{ id: font, name: 'Gothic', data: bytes.toString('base64') }]);
    assert.deepEqual(file.nameStyle, { rest: red });
    assert.deepEqual(file.sharedNameStyles, [{ id: shared, name: 'Gothic look', nameStyle: { rest: [{ property: 'font-family', value: `"${font}"` }, { property: 'color', value: 'plum' }] } }]);
    fs.rmSync(path.join(fontsDirectory(user.directories.root), font));
    const copy = await importWorld(file, 'Typeset copy');
    assert.ok(fs.existsSync(path.join(fontsDirectory(user.directories.root), font)));
    const copied = await nameStylesPorts({ libOf: async () => lib }).worldFonts(uiUser, copy);
    assert.deepEqual(copied, [{ id: font, name: 'Gothic' }]);
    const copyEntry = await entryOf(copy, 0);
    assert.deepEqual((await renderedNameStyles([copyEntry]))[copyEntry].layers.rest, [{ property: 'color', value: 'red' }, { property: 'font-family', value: `"name-style-font-${hash.slice(0, 16)}", serif` }]);
    const duplicated = await worlds.duplicateWorld(who, book);
    assert.deepEqual(await nameStylesPorts({ libOf: async () => lib }).worldFonts(uiUser, duplicated.book), [{ id: font, name: 'Gothic' }]);
    await act('nameStyles.moveShared', { shared: { id: shared, world: copy }, to: null });
    const moved = await nameStylesPorts({ libOf: async () => lib }).readShared(uiUser, null, [shared]);
    assert.deepEqual(moved[0].nameStyle, { rest: [{ property: 'color', value: 'plum' }] });
});

test('keeps character styles through their own writes', async () => {
    const card = name => JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', name, data: { name, first_mes: 'Hi.', alternate_greetings: [], extensions: {} } });
    await writeLibraryCard(user, 'c.png', card('Wren'), writeCard(image, card('Wren')));
    const character = String((await lib.ids(TYPE.character, ['c.png']))[0]);
    assert.deepEqual((await renderedNameStyles([character]))[character], null);
    await set({ thing: character }, 'rest', red);
    await lib.writeCard(BigInt(character), card('Wren Vell'));
    assert.deepEqual((await renderedNameStyles([character]))[character].layers.rest, red);
    const [stored] = await lib.entities([BigInt(character)]);
    assert.equal(JSON.stringify(cardParts(stored)).includes('nameStyle'), false);
});

test('deletes a bookmark style with the bookmark', async () => {
    const id = lib.nextId++;
    await lib.store.commit([{ kind: 'entityCreate', entity: id, type: TYPE.nameStyle, key: 'bookmark:77', added: 0 }]);
    const deletes = await bookmarkNameStyleDeletes(lib.store, [77n, 78n]);
    assert.deepEqual(deletes, [{ kind: 'entityDelete', entity: id }]);
    await lib.store.commit(deletes);
    assert.deepEqual(await lib.ids(TYPE.nameStyle, ['bookmark:77']), [null]);
});

test('resends rendered styles to sessions after an edit', async () => {
    const book = await importWorld({ entries: { 0: { uid: 0, key: ['A'], content: 'a' } } }, 'Drawn');
    const a = await entryOf(book, 0);
    await nameStyles.nameStylesOf(context, 'worldbuilding.overview', [a]);
    await set({ thing: a }, 'rest', [{ property: 'color', value: 'navy' }]);
    const view = await nameStyles.feature.views['nameStyles.rendered'](context);
    assert.deepEqual(view.nameStyles.styles[view.nameStyles.things[a]].layers.rest, [{ property: 'color', value: 'navy' }]);
    nameStyles.feature.sessionClosed('s');
    const { styles, things } = (await nameStyles.feature.views['nameStyles.rendered'](context)).nameStyles;
    assert.deepEqual({ styles, things }, { styles: {}, things: {} });
});

test('sends a thing without a look only once it has lost one', async () => {
    const book = await importWorld({ entries: { 0: { uid: 0, key: ['A'], content: 'a' }, 1: { uid: 1, key: ['B'], content: 'b' } } }, 'Plain');
    const [a, b] = [await entryOf(book, 0), await entryOf(book, 1)];
    assert.deepEqual(await nameStyles.nameStylesFor(uiUser, [a, b]), { styles: {}, things: {} });
    await set({ thing: a }, 'rest', red);
    assert.deepEqual(Object.keys((await nameStyles.nameStylesFor(uiUser, [a, b])).things), [a]);
    await act('nameStyles.setDeclarations', { level: { thing: a }, state: 'rest', set: [], reset: ['color'] });
    assert.deepEqual((await nameStyles.nameStylesFor(uiUser, [a, b])).things, { [a]: NO_NAME_STYLE_ID });
});

test('asks for the rendered view to be reread when a session draws a thing it did not', async () => {
    const book = await importWorld({ entries: { 0: { uid: 0, key: ['A'], content: 'a' }, 1: { uid: 1, key: ['B'], content: 'b' } } }, 'Drawn more');
    const [a, b] = [await entryOf(book, 0), await entryOf(book, 1)];
    renderedChanges.length = 0;
    await nameStyles.nameStylesOf(context, 'page.characters', [a]);
    assert.equal(renderedChanges.length, 1);
    await nameStyles.nameStylesOf(context, 'page.characters', [a]);
    await nameStyles.nameStylesOf(context, 'page.chats', [a]);
    assert.equal(renderedChanges.length, 1, 'no new thing');
    await nameStyles.nameStylesOf(context, 'page.chats', [b], { adding: true });
    assert.deepEqual(renderedChanges, [uiUser, uiUser]);
    nameStyles.feature.sessionClosed('s');
});

test('serves a font by id with an immutable cache', async () => {
    const express = (await import('express')).default;
    const { router } = await import('./endpoints/fonts.js');
    const app = express();
    app.use((request, _response, next) => {
        /** @type {any} */ (request).user = { directories: user.directories };
        next();
    });
    app.use('/fonts', router);
    const bytes = woff2('served');
    const id = (await act('nameStyles.uploadFont', { world: await importWorld({ entries: {} }, 'Served'), name: 'S' }, upload('s.woff2', bytes))).outcome.id;
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    try {
        const at = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}/fonts/`;
        const served = await fetch(at + id);
        assert.equal(served.status, 200);
        assert.equal(served.headers.get('cache-control'), 'public, max-age=31536000, immutable');
        assert.equal(served.headers.get('content-type'), 'font/woff2');
        assert.deepEqual(Buffer.from(await served.arrayBuffer()), bytes);
        assert.equal((await fetch(at + `${'0'.repeat(64)}.woff2`)).status, 404);
        assert.equal((await fetch(at + '..%2Fsecret')).status, 404);
    } finally {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
    }
});

test('shows every state across levels on the Look screen', async () => {
    const book = await importWorld({ entries: { 0: { uid: 0, key: ['Ilse'], comment: 'Ilse Varro', content: 'x' } } }, 'Shown');
    const ilse = await entryOf(book, 0);
    await set({ theme: true }, 'rest', [{ property: 'color', value: 'gray' }]);
    await set({ thing: book }, 'wordHover', [{ property: 'text-shadow', value: '0 0 2px gold' }]);
    const regulars = (await act('nameStyles.makeShared', { name: 'Regulars', world: book, usedBy: ilse })).outcome.id;
    await set({ shared: { id: regulars, world: book } }, 'rest', [{ property: 'color', value: 'gold' }]);
    await set({ thing: ilse }, 'selected', red);
    await act('nameStyles.setNote', { level: { thing: ilse }, note: 'the innkeeper' });
    assert.deepEqual((await act('nameStyles.open', { thing: ilse })).opensViews, ['nameStyles.nameStyle', 'nameStyles.rendered']);
    const view = await nameStyles.feature.views['nameStyles.nameStyle'](context);
    assert.deepEqual(view.named, { thing: ilse, text: 'Ilse Varro', labelKind: 'title' });
    assert.deepEqual(view.levels, [
        { kind: 'theme', level: { theme: true } },
        { kind: 'world', level: { thing: book }, name: 'Shown' },
        { kind: 'shared', level: { shared: { id: regulars, world: book } }, name: 'Regulars', by: 'thing' },
        { kind: 'thing', level: { thing: ilse } },
    ]);
    assert.deepEqual(view.effectiveDeclarations.rest, [{ property: 'color', value: 'gold', state: 'rest', level: 2 }]);
    assert.deepEqual(view.effectiveDeclarations.wordHover, [
        { property: 'color', value: 'gold', state: 'rest', level: 2 },
        { property: 'text-shadow', value: '0 0 2px gold', state: 'wordHover', level: 1 },
    ]);
    assert.deepEqual(view.effectiveDeclarations.selected.at(-1), { property: 'color', value: 'red', state: 'selected', level: 3 });
    assert.deepEqual(view.placement, { before: null, after: null, note: { value: 'the innkeeper', level: 3 } });
    assert.deepEqual(view.picture, { own: null, image: null, crop: null });
    assert.deepEqual(view.fonts.map(f => f.family), ['Noto Sans', 'Noto Sans Mono']);
    assert.deepEqual(view.nameStyles.styles[view.nameStyles.things[ilse]].layers.selected, red);
    await set({ theme: true }, 'rest', []);
    await act('nameStyles.setDeclarations', { level: { theme: true }, state: 'rest', set: [], reset: ['color'] });
});

test('nameStyles.applyTo moves an effect between levels', async () => {
    const book = await importWorld({ entries: { 0: { uid: 0, key: ['A'], content: 'a' }, 1: { uid: 1, key: ['B'], content: 'b' } } }, 'Applied');
    const [a, b] = [await entryOf(book, 0), await entryOf(book, 1)];
    const teal = [{ property: 'color', value: 'teal' }];
    await set({ thing: a }, 'rest', [...teal, { property: 'font-style', value: 'italic' }]);
    const moved = await act('nameStyles.applyTo', {
        thing: a, what: { state: 'rest', properties: ['color'] }, from: { thing: a }, to: { newShared: { name: 'Teal', world: book } },
    });
    assert.deepEqual(moved.own, ['nameStyles.nameStyle', 'nameStyles.rendered']);
    await act('nameStyles.open', { thing: a });
    const view = await nameStyles.feature.views['nameStyles.nameStyle'](context);
    const shared = view.levels[2];
    assert.equal(shared.kind, 'shared');
    assert.equal(shared.name, 'Teal');
    assert.deepEqual(view.own.rest, [{ property: 'font-style', value: 'italic' }]);
    assert.deepEqual(view.effectiveDeclarations.rest, [{ property: 'font-style', value: 'italic', state: 'rest', level: 3 }, { property: 'color', value: 'teal', state: 'rest', level: 2 }].reverse());
    await act('nameStyles.applyTo', { thing: a, what: { state: 'rest', properties: ['color'] }, from: shared.level, to: { thing: book } });
    assert.deepEqual((await renderedNameStyles([b]))[b].layers.rest, teal);
    assert.deepEqual((await nameStyles.feature.views['nameStyles.nameStyle'](context)).uses[0].nameStyle, {});
    await act('nameStyles.applyTo', { thing: a, what: { state: 'wordHover', properties: ['color'] }, from: { thing: book }, to: { thing: a } });
    assert.deepEqual((await renderedNameStyles([a]))[a].layers.wordHover, teal);
    assert.deepEqual((await renderedNameStyles([b]))[b].layers.rest, teal);
    await act('nameStyles.applyTo', { thing: a, what: { note: true }, from: { thing: a }, to: { thing: book } });
    assert.equal((await act('nameStyles.applyTo', { thing: a, what: { note: true }, from: { thing: b }, to: { theme: true } })).rejected, 'That look isn’t applied to this name.');
    await act('nameStyles.setPicture', { level: { thing: a }, before: true, after: null });
    await act('nameStyles.applyTo', { thing: a, what: { picture: true }, from: { thing: a }, to: { thing: book } });
    assert.deepEqual((await renderedNameStyles([b]))[b].picture, { before: true, after: false, crop: null, image: null });
    assert.equal((await renderedNameStyles([a]))[a].picture.before, true);
    assert.equal((await nameStyles.feature.views['nameStyles.nameStyle'](context)).own.picture, undefined);
});

test('crops a thumbnail from the item picture or another image', async () => {
    const book = await importWorld({ entries: { 0: { uid: 0, key: ['A'], content: 'a' } } }, 'Pictured');
    const a = await entryOf(book, 0);
    const crop = { x: 0.25, y: 0, width: 0.5, height: 0.75 };
    await act('nameStyles.setPicture', { level: { thing: a }, before: true, after: null });
    await act('nameStyles.cropPicture', { thing: a, crop });
    assert.deepEqual((await renderedNameStyles([a]))[a].picture, { before: true, after: false, crop, image: null });
    assert.equal((await act('nameStyles.cropPicture', { thing: a, crop: { x: 0.9, y: 0, width: 0.5, height: 0.5 } })).rejected, 'The crop must cover at least 5% of each side.');
    assert.equal((await act('nameStyles.uploadPicture', { thing: a }, upload('n.txt', 'hello'))).rejected, 'Not an image. Use PNG, JPEG, WebP or GIF.');
    const sent = await act('nameStyles.uploadPicture', { thing: a }, upload('i.png', image));
    assert.deepEqual(sent.own, ['nameStyles.nameStyle', 'nameStyles.rendered']);
    const id = `${crypto.createHash('sha256').update(image).digest('hex')}.png`;
    assert.deepEqual((await renderedNameStyles([a]))[a].picture, { before: true, after: false, crop: null, image: `/stored-images/${id}` });
    assert.ok(fs.existsSync(path.join(storedImagesDirectory(user.directories.root), id)));
    await act('nameStyles.useOwnPicture', { thing: a });
    assert.deepEqual((await renderedNameStyles([a]))[a].picture, { before: true, after: false, crop: null, image: null });

    assert.ok('undo' in await worlds.setPicture(who, book, a, upload('own.png', image), 'everywhere'));
    await act('nameStyles.open', { thing: a });
    assert.equal((await nameStyles.feature.views['nameStyles.nameStyle'](context)).picture.own, `/stored-images/${id}`);
    assert.equal('ok', await worlds.setPicture(who, book, null, upload('world.png', image), 'everywhere'));
    await act('nameStyles.open', { thing: book });
    assert.equal((await nameStyles.feature.views['nameStyles.nameStyle'](context)).picture.own, `/stored-images/${id}`);

    const wrenCard = JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', name: 'Wren', data: { name: 'Wren', first_mes: 'Hi.', alternate_greetings: [], extensions: {} } });
    await writeCardWithImage(user, 'pictured.png', wrenCard, writeCard(image, wrenCard));
    const wren = String((await lib.ids(TYPE.character, ['pictured.png']))[0]);
    await act('nameStyles.open', { thing: wren });
    const view = await nameStyles.feature.views['nameStyles.nameStyle'](context);
    assert.deepEqual(view.named, { thing: wren, text: 'Wren', labelKind: 'name' });
    assert.match(view.picture.own, /^\/thumbnail\/s[0-9a-f]{64}\./);
    assert.deepEqual(view.levels.map(l => l.kind), ['theme', 'thing']);

    const express = (await import('express')).default;
    const { storedImagesRouter } = await import('./endpoints/fonts.js');
    const app = express();
    app.use((request, _response, next) => {
        /** @type {any} */ (request).user = { directories: user.directories };
        next();
    });
    app.use('/stored-images', storedImagesRouter);
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    try {
        const at = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}/stored-images/`;
        const served = await fetch(at + id);
        assert.equal(served.status, 200);
        assert.equal(served.headers.get('content-type'), 'image/png');
        assert.equal(served.headers.get('cache-control'), 'public, max-age=31536000, immutable');
        assert.equal((await fetch(at + `${'0'.repeat(64)}.png`)).status, 404);
    } finally {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
    }
});

test('renders the theme trigger mark per state in every view', async () => {
    const at = { style: 'dotted', color: 'currentColor', opacity: 1 };
    assert.deepEqual((await nameStyles.feature.views['nameStyles.rendered'](context)).nameStyles.mark, { rest: at, earlierReply: at, messageHover: at, wordHover: at });
    const changed = await act('nameStyles.setMark', { change: { rest: { style: 'none' }, messageHover: { style: 'dashed', color: ' #ff0000 ' } } });
    assert.deepEqual(changed.own, ['nameStyles.nameStyle', 'nameStyles.rendered', 'nameStyles.theme']);
    const pointed = { style: 'dashed', color: '#ff0000', opacity: 1 };
    assert.deepEqual((await nameStyles.feature.views['nameStyles.rendered'](context)).nameStyles.mark, {
        rest: { ...at, style: 'none' },
        earlierReply: { ...at, style: 'none' },
        messageHover: pointed,
        wordHover: pointed,
    });
    const theme = await nameStyles.feature.views['nameStyles.theme'](context);
    assert.deepEqual(theme.mark.stored, { rest: { style: 'none' }, messageHover: { style: 'dashed', color: '#ff0000' } });

    const book = await importWorld({ entries: { 0: { uid: 0, key: ['Mark'], content: 'm' } } }, 'Marked');
    const entry = await entryOf(book, 0);
    await act('nameStyles.open', { thing: entry });
    assert.deepEqual((await nameStyles.feature.views['nameStyles.nameStyle'](context)).mark, theme.mark);

    assert.equal((await act('nameStyles.setMark', { change: { rest: { color: 'red; position: fixed' } } })).rejected.startsWith('Highlight color'), true);
    await act('nameStyles.setMark', { change: { rest: { style: null }, messageHover: { color: null } } });
    assert.deepEqual((await nameStyles.feature.views['nameStyles.theme'](context)).mark.stored, { messageHover: { style: 'dashed' } });
    await act('nameStyles.resetMark', {});
    assert.deepEqual((await nameStyles.feature.views['nameStyles.theme'](context)).mark.stored, {});
    const { values } = (await lib.entities(await lib.ids(TYPE.nameStyle, ['user'])))[0];
    assert.equal(values.some(v => v.field === 'mark'), false);
    const { styles } = await nameStyles.nameStylesFor(uiUser, [entry]);
    assert.equal(Object.values(styles).some(style => JSON.stringify(style).includes('dashed')), false);
});

test('nameStyles.writeCss writes each declaration to its level', async () => {
    const book = await importWorld({ entries: { 0: { uid: 0, key: ['Css'], content: 'c' } } }, 'Css');
    const entry = await entryOf(book, 0);
    await set({ theme: true }, 'rest', [{ property: 'text-shadow', value: '0 0 1px gray' }]);
    await set({ thing: entry }, 'rest', [{ property: 'letter-spacing', value: '1px' }]);
    await set({ thing: book }, 'rest', [{ property: 'font-weight', value: '600' }]);
    const written = await act('nameStyles.writeCss', {
        thing: entry,
        state: 'rest',
        css: 'text-shadow: 0 0 2px gold; letter-spacing: 1px; font-style: italic; width: 9px',
        replaces: ['text-shadow', 'letter-spacing', 'font-weight'],
        newAt: { thing: book },
    });
    assert.deepEqual(written.outcome.rejected, [{ property: 'width', value: '9px', why: 'This property can’t be set.' }]);
    await act('nameStyles.open', { thing: entry });
    const effectiveDeclarations = (await nameStyles.feature.views['nameStyles.nameStyle'](context)).effectiveDeclarations.rest.map(d => [d.property, d.value, d.level]);
    assert.deepEqual(effectiveDeclarations.sort(), [['font-style', 'italic', 1], ['letter-spacing', '1px', 2], ['text-shadow', '0 0 2px gold', 0]]);

    await act('nameStyles.writeCss', { thing: entry, state: 'rest', css: 'letter-spacing: 2px', replaces: ['text-shadow', 'letter-spacing', 'font-style'], newAt: { thing: entry } });
    const after = (await nameStyles.feature.views['nameStyles.nameStyle'](context)).effectiveDeclarations.rest.map(d => [d.property, d.value, d.level]);
    assert.deepEqual(after, [['letter-spacing', '2px', 2]]);
    assert.equal((await act('nameStyles.writeCss', { thing: entry, state: 'rest', css: '', replaces: [], newAt: { thing: '1' } })).rejected, 'That look isn’t applied to this name.');
    await act('nameStyles.setDeclarations', { level: { thing: entry }, state: 'rest', set: [], reset: ['letter-spacing'] });
});

test('lists, renames and deletes user shared styles in theme settings', async () => {
    const made = await act('nameStyles.makeShared', { name: 'Gilded', world: null, usedBy: null });
    const shared = { id: made.outcome.id, world: null };
    assert.equal((await nameStyles.feature.views['nameStyles.theme'](context)).shared.some(s => s.id === shared.id && s.name === 'Gilded'), true);
    await act('nameStyles.renameShared', { shared, name: 'Gilt' });
    assert.equal((await nameStyles.feature.views['nameStyles.theme'](context)).shared.find(s => s.id === shared.id)?.name, 'Gilt');
    assert.deepEqual((await act('nameStyles.deleteShared', { shared })).own, ['nameStyles.nameStyle', 'nameStyles.rendered', 'nameStyles.theme']);
    assert.equal((await nameStyles.feature.views['nameStyles.theme'](context)).shared.some(s => s.id === shared.id), false);
});

test('stores the styles of tags and chats by entity id', async () => {
    await lib.tags.create({ id: 'rogue', name: 'Rogue' });
    const party = lib.nextId++;
    await lib.store.commit([{ kind: 'entityCreate', entity: party, type: TYPE.history, key: String(party), added: 0 }, { kind: 'textValue', entity: party, field: FIELD.name, text: 'Party' }]);
    const [tag] = await lib.tags.definitions(await lib.ids(TYPE.tag, ['rogue']));
    const things = { tag: String(tag?.thing), history: String(party) };
    assert.equal(things.tag, String((await lib.ids(TYPE.tag, ['rogue']))[0]));
    const teal = [{ property: 'color', value: 'teal' }];
    const own = async (/** @type {string} */ thing) => {
        const [stored] = await lib.entities([BigInt(thing)], { fields: [NAME_STYLE_FIELD], lists: [] });
        return stored?.values[0] === undefined ? undefined : JSON.parse(stored.values[0].json);
    };
    for (const [kind, thing] of Object.entries(things)) {
        assert.deepEqual((await set({ thing }, 'rest', teal)).own, ['nameStyles.nameStyle', 'nameStyles.rendered']);
        await act('nameStyles.open', { thing });
        const view = /** @type {any} */ (await nameStyles.feature.views['nameStyles.nameStyle'](context));
        assert.equal(view.kind, kind);
        assert.equal(view.named.text, kind === 'tag' ? 'Rogue' : 'Party');
        assert.deepEqual(view.own, { rest: teal });
        assert.ok((await renderedNameStyles([thing]))[thing].layers.rest.some(d => d.property === 'color' && d.value === 'teal'));
    }

    await lib.tags.edit('rogue', { name: 'Rogue II', folder_type: 'OPEN' });
    await lib.writeTag({ id: 'rogue', name: 'Rogue III' });
    assert.deepEqual(await own(things.tag), { rest: teal });

    await lib.tags.edit('rogue', { color: 'red', color2: 'navy' });
    assert.deepEqual(await own(things.tag), { rest: [{ property: 'background-color', value: 'red' }, { property: 'color', value: 'navy' }] });
    assert.deepEqual((await lib.tags.findByNames(['Rogue III'])).map(({ tag }) => tag), [{ id: 'rogue', name: 'Rogue III', thing: things.tag }]);
});

test('deleted world: readThings is null, open Look subject is gone', async () => {
    const book = await importWorld({ entries: {} }, 'Ashfall Gone');
    const session = 'look-gone';
    await nameStyles.feature.actions['nameStyles.open']({ ...context, session, upload: null }, { thing: book });
    assert.deepEqual(await nameStyles.feature.subject?.(uiUser, session), { name: 'Ashfall Gone' });
    assert.equal(await worlds.deleteWorld(who, book), 'ok');
    assert.deepEqual(await nameStylesPorts({ libOf: async () => lib }).readThings(uiUser, [book]), [null]);
    assert.equal(await nameStyles.feature.subject?.(uiUser, session), 'gone');
});
