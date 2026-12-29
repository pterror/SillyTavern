import fs from 'node:fs';
import path from 'node:path';
import { afterAll, expect, test } from 'bun:test';

import { characterEditorFeature } from '@st/character-editor/server';
import { CARD_VIEW, EDITS_VIEW } from '@st/character-editor/protocol';
import { characterEditorPorts } from './character-editor-store.js';
import { FIELD, HASH } from './library-codes.js';

/**
 * @typedef {import('@st/character-editor/protocol').CardView} CardView
 * @typedef {import('@st/character-editor/protocol').EditsView} EditsView
 */

const { emptyUser, writeLibraryCard } = await import('../tests/converted-user.fixture.js');
const image = fs.readFileSync(path.join(import.meta.dirname, '..', 'public', 'img', 'ai4.png'));
const user = await emptyUser('st-character-editor-store-test-');
afterAll(() => user.close());
const lib = user.store.lib;
const uiUser = /** @type {import('@st/server-ui').User} */ ({ handle: 'u', directories: user.directories });
const notUsed = () => { throw new Error('not used here'); };
/** @type {any[]} */
const made = [];
const editor = characterEditorFeature(characterEditorPorts({
    libOf: async () => lib,
    greetings: {
        write: (_user, actor, character, id, edit) => lib.writeGreeting(BigInt(character), id, edit, actor),
        change: notUsed, shown: async () => null, show: notUsed,
    },
    elsewhere: {
        makeCharacter: async (_user, o) => {
            made.push(o);
            return writeLibraryCard(user, `made-${made.length}.png`, o.card, o.image ?? image);
        },
        counts: notUsed, names: notUsed, shownTab: async () => null, showTab: notUsed,
    },
}));
const TAB = { user: 'u', session: 'tab-1' };

/** @param {string} session */
const context = session => ({ user: uiUser, session, actsFor: session, device: null, chat: null, upload: null });
/**
 * @param {string} session
 * @param {string} type
 * @param {unknown} payload
 */
const act = (session, type, payload) => editor.feature.actions[type](context(session), payload);
/**
 * @param {string} session
 * @param {string} type
 * @param {unknown} payload
 */
const outcome = async (session, type, payload) => (await act(session, type, payload)).outcome;
/** @param {string} session */
const card = async session => /** @type {CardView} */ (await editor.feature.views[CARD_VIEW](context(session))).card;
/** @param {string} session */
const edits = async session => /** @type {EditsView} */ (await editor.feature.views[EDITS_VIEW](context(session)));

/**
 * The edit a page sends to turn `from` into `to`: one replacement of the differing middle.
 * @param {string} from
 * @param {string} to
 * @param {string} change
 */
function typed(from, to, change) {
    let start = 0;
    while (start < from.length && start < to.length && from[start] === to[start]) start++;
    let end = 0;
    while (end < from.length - start && end < to.length - start && from.at(-1 - end) === to.at(-1 - end)) end++;
    const replaced = { from: start, to: from.length - end };
    const insert = to.slice(start, to.length - end);
    const changes = [{ ...replaced, insert, deleted: from.slice(start, replaced.to) }];
    return { field: 'description', text: to, changes, change };
}

/**
 * @param {string} avatar
 * @param {string} name
 */
async function makeCard(avatar, name) {
    const data = {
        name, description: 'A rogue.', personality: '', scenario: '', mes_example: '', first_mes: 'Hi', tags: [],
        extensions: { depth_prompt: { prompt: 'Stay sly.', depth: 4, role: 'system' } },
    };
    const json = { spec: 'chara_card_v2', spec_version: '2.0', name, description: 'A rogue.', data };
    return writeLibraryCard(user, avatar, JSON.stringify(json), image);
}

/**
 * @param {Awaited<ReturnType<typeof lib.editCardField>>} written
 */
function stored(written) {
    if (written === 'missing' || 'refused' in written) throw new Error('not written');
    return written;
}

test('card field write: history made by session, card counts updated', async () => {
    const id = await makeCard('history.png', 'History');
    const hashOf = async () => (await lib.character(id)).hashes
        .find(h => h.which === HASH.identity)?.hash.toString('hex');
    const hash = await hashOf();
    const edit = (/** @type {string} */ field, /** @type {(now: any) => any} */ decide, actor = TAB) =>
        lib.editCardField(id, field, decide, actor);
    const written = stored(await edit('description', () => ({ value: 'A sly rogue.' })));
    expect(written).toMatchObject({ previous: null, value: 'A sly rogue.', before: 'A rogue.' });
    const { changes } = await lib.store.worldQuery('history', { entity: id, field: FIELD.description, limit: 10 });
    expect(changes.map(c => c.kind)).toEqual(['set']);
    expect(changes[0].session).not.toBeNull();
    expect(await hashOf()).not.toBe(hash);
    expect((await lib.cards([id]))[0])
        .toMatchObject({ description: 'A sly rogue.', data: { description: 'A sly rogue.' } });

    const again = stored(await edit('description', now => ({ value: `${now} Quick.` })));
    expect(again).toMatchObject({ previous: written.change, value: 'A sly rogue. Quick.' });
    expect(again).not.toHaveProperty('before');
    expect(await lib.cardFieldChange(id, 'description', /** @type {bigint} */ (again.change)))
        .toEqual({ before: 'A sly rogue.', after: 'A sly rogue. Quick.' });
    expect(await edit('description', () => ({ refused: 'no' }))).toEqual({ refused: 'no' });
    expect(await lib.editCardField(id + 100n, 'description', () => ({ value: 'x' }), null)).toBe('missing');

    expect(await edit('depth_prompt_depth', () => ({ value: 7 }), null)).toMatchObject({ value: 7, before: 4 });
    const depthPrompt = { prompt: 'Stay sly.', depth: 7, role: 'system' };
    expect((await lib.cards([id]))[0])
        .toMatchObject({ data: { extensions: { depth_prompt: depthPrompt } } });
});

test('two tabs: writes merge or refuse with current text; undo rebases over other steps', async () => {
    const rogue = await makeCard('rogue.png', 'Rogue');
    for (const session of ['t1', 't2']) {
        const opened = await act(session, 'characterEditor.open', { character: String(rogue) });
        expect(opened).not.toHaveProperty('rejected');
    }
    expect(await card('t1')).toMatchObject({
        character: String(rogue), name: 'Rogue', hasSource: false, extraBooks: [],
        text: { description: 'A rogue.', depth_prompt: 'Stay sly.' },
        values: { depth_prompt_depth: 4 },
    });
    expect(await editor.feature.subject(uiUser, 't1')).toEqual({ name: 'Rogue', key: `character:${rogue}` });

    const write = 'characterEditor.write';
    expect(await outcome('t1', write, typed('A rogue.', 'A sly rogue.', 'a1'))).toEqual({ stored: 'A sly rogue.' });
    expect(await outcome('t2', write, typed('A rogue.', 'A rogue. Quick.', 'b1')))
        .toEqual({ stored: 'A sly rogue. Quick.' });
    expect(await outcome('t1', write, typed('A sly rogue. Quick.', 'A sly thief. Quick.', 'a2')))
        .toEqual({ stored: 'A sly thief. Quick.' });
    expect(await outcome('t2', write, typed('A sly rogue. Quick.', 'A sly bandit. Quick.', 'b2')))
        .toEqual({ stale: 'A sly thief. Quick.' });
    expect(await edits('t2')).toMatchObject({ includes: { description: 'b1' } });

    expect(await act('t1', 'characterEditor.undo', { field: 'description' })).not.toHaveProperty('rejected');
    expect((await card('t2')).text.description).toBe('A sly rogue. Quick.');
    expect(await act('t1', 'characterEditor.undo', { field: 'description' })).not.toHaveProperty('rejected');
    expect((await card('t2')).text.description).toBe('A rogue. Quick.');
    expect(await act('t1', 'characterEditor.redo', { field: 'description' })).not.toHaveProperty('rejected');
    expect((await card('t2')).text.description).toBe('A sly rogue. Quick.');

    const set = 'characterEditor.set';
    expect(await outcome('t1', set, { field: 'depth_prompt_role', value: 'user', base: 'system' }))
        .toEqual({ stored: 'user' });
    expect(await outcome('t2', set, { field: 'depth_prompt_role', value: 'assistant', base: 'system' }))
        .toEqual({ stale: 'user' });
    expect(await act('t1', 'characterEditor.undo', { field: 'depth_prompt_role' })).not.toHaveProperty('rejected');
    expect((await card('t2')).values.depth_prompt_role).toBe('system');

    await lib.store.commit([{ kind: 'binned', entity: rogue, time: 1 }]);
    expect(await editor.feature.subject(uiUser, 't1')).toBe('gone');
    expect(await act('t1', write, typed('A sly rogue. Quick.', 'x', 'a3'))).toHaveProperty('rejected');
});

test('greeting text: write with history, greeting rules, undo', async () => {
    const data = {
        name: 'Bard', description: '', personality: '', scenario: '', mes_example: '', first_mes: 'Hi',
        alternate_greetings: ['Hello', 'Hey'], tags: [], extensions: {},
    };
    const json = JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data });
    const bard = await writeLibraryCard(user, 'bard.png', json, image);
    const [, hello, hey] = (await lib.greetingModel(bard)).greetings;
    await act('t3', 'characterEditor.open', { character: String(bard) });
    /** @param {number} id @param {string} from @param {string} to @param {string} change */
    const typedGreeting = (id, from, to, change) => {
        const { text, changes } = typed(from, to, change);
        return { id, text, changes, change };
    };
    const write = 'characterEditor.greetingWrite';
    expect(await outcome('t3', write, typedGreeting(hello.id, 'Hello', 'Hello there', 'g1')))
        .toEqual({ stored: 'Hello there', id: hello.id });
    expect(await outcome('t3', write, typedGreeting(hello.id, 'Hello there', 'Hello there, friend', 'g2')))
        .toEqual({ stored: 'Hello there, friend', id: hello.id });
    expect(await outcome('t3', write, typedGreeting(hey.id, 'Hey', 'Hello there, friend', 'g3')))
        .toEqual({ same: hello.id });
    expect(await outcome('t3', write, typedGreeting(hey.id, 'Hey', '', 'g4'))).toEqual({ blank: true });
    expect(await edits('t3')).toMatchObject({ includes: { [`greeting:${hello.id}`]: 'g2' } });
    const texts = async () => (await lib.greetingModel(bard)).greetings.map(g => g.text);
    expect(await texts()).toEqual(['Hi', 'Hello there, friend', 'Hey']);

    expect(await act('t3', 'characterEditor.undo', { field: `greeting:${hello.id}` })).not.toHaveProperty('rejected');
    expect(await texts()).toEqual(['Hi', 'Hello', 'Hey']);
    expect(await act('t3', 'characterEditor.redo', { field: `greeting:${hello.id}` })).not.toHaveProperty('rejected');
    expect(await texts()).toEqual(['Hi', 'Hello there, friend', 'Hey']);
    // The exact-text index tracks history edits.
    expect(await outcome('t3', write, typedGreeting(hey.id, 'Hey', 'Hello', 'g5')))
        .toEqual({ stored: 'Hello', id: hey.id });
});

test('a new character is created with its texts, greetings, lorebooks and image, and says what is gone', async () => {
    await lib.books.create('Lore', { entries: {} });
    const lore = await lib.books.find('Lore');
    await lib.tags.create({ id: 'brief', name: 'Brief' });
    await lib.tags.delete('brief');
    await lib.tags.create({ id: 'kept', name: 'Kept' });
    const session = 'new-1';
    await act(session, 'characterEditor.new', {});
    await act(session, 'characterEditor.newParts', {
        name: 'Bard', fav: true, world: 'Lore', extraBooks: ['Gone'], tags: ['brief', 'kept'], tagUses: { kept: false }, crop: null,
    });
    await act(session, 'characterEditor.write', typed('', 'A bard.', 'n1'));
    await act(session, 'characterEditor.greetingAdd', { text: 'Hi.', change: 'n2' });
    await act(session, 'characterEditor.greetingAdd', { text: 'Hello.', change: 'n3' });
    const file = path.join(user.directories.root, 'bard.png');
    fs.writeFileSync(file, image);
    const upload = { path: file, name: 'bard.png', type: 'image/png', size: image.length };
    const kept = await editor.feature.actions['characterEditor.newImage']({ ...context(session), upload }, {});
    expect(kept).not.toHaveProperty('rejected');
    const done = await outcome(session, 'characterEditor.create', {});
    expect(done).toMatchObject({ missing: { tags: 1, lorebooks: ['Gone'] } });
    expect(made.at(-1)).toMatchObject({ fav: true });
    expect(made.at(-1).image.equals(image)).toBe(true);
    const { character } = /** @type {{ character: string }} */ (done);
    expect((await lib.cards([BigInt(character)]))[0]).toMatchObject({
        name: 'Bard', data: { name: 'Bard', description: 'A bard.', first_mes: 'Hi.', alternate_greetings: ['Hello.'] },
    });
    expect((await lib.tags.tagIdsFor([BigInt(character)]))[character]).toEqual(['kept']);
    expect((await lib.tags.useOverrides([BigInt(character)]))[character]).toEqual({ kept: false });
    expect(await card(session)).toMatchObject({ character, lorebook: { id: String(lore.id), name: 'Lore' } });
});

test('an image that can’t be read is refused by the user’s name for it', async () => {
    await act('new-2', 'characterEditor.new', {});
    const file = path.join(user.directories.root, 'upload-temp');
    fs.writeFileSync(file, 'not an image');
    const upload = { path: file, name: 'mine.png', type: 'image/png', size: 12 };
    const result = await editor.feature.actions['characterEditor.newImage']({ ...context('new-2'), upload }, {});
    expect(result).toMatchObject({ rejected: expect.stringContaining('mine.png') });
});
