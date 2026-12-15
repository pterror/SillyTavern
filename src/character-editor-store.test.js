import fs from 'node:fs';
import path from 'node:path';
import { afterAll, expect, test } from 'bun:test';

import { characterEditorArea } from '@st/character-editor/server';
import { CARD_VIEW, EDITS_VIEW } from '@st/character-editor/protocol';
import { characterEditorPorts } from './character-editor-store.js';
import { FIELD, HASH, TYPE } from './library-codes.js';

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
const editor = characterEditorArea(characterEditorPorts({
    libOf: async () => lib,
    greetings: {
        write: (_user, actor, avatar, id, edit) => lib.writeGreeting(avatar, id, edit, actor),
        change: notUsed, shown: async () => null, show: notUsed,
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
const act = (session, type, payload) => editor.area.actions[type](context(session), payload);
/**
 * @param {string} session
 * @param {string} type
 * @param {unknown} payload
 */
const outcome = async (session, type, payload) => (await act(session, type, payload)).outcome;
/** @param {string} session */
const card = async session => /** @type {CardView} */ (await editor.area.views[CARD_VIEW](context(session))).card;
/** @param {string} session */
const edits = async session => /** @type {EditsView} */ (await editor.area.views[EDITS_VIEW](context(session)));

/**
 * What a page sends for its text `to`, typed over `from`: one replacement of the part they don't share.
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
    await writeLibraryCard(user, avatar, JSON.stringify(json), image);
    return (await lib.entity(TYPE.character, avatar)).id;
}

/**
 * @param {Awaited<ReturnType<typeof lib.editCardField>>} written
 */
function stored(written) {
    if (written === 'missing' || 'refused' in written) throw new Error('not written');
    return written;
}

test('a card field write keeps history with the session as its maker, and the card\'s figures follow', async () => {
    const id = await makeCard('history.png', 'History');
    const hashOf = async () => (await lib.entity(TYPE.character, 'history.png')).hashes
        .find(h => h.which === HASH.identity)?.hash.toString('hex');
    const hash = await hashOf();
    const edit = (/** @type {string} */ field, /** @type {(now: any) => any} */ decide, actor = TAB) =>
        lib.editCardField('history.png', field, decide, actor);
    const written = stored(await edit('description', () => ({ value: 'A sly rogue.' })));
    expect(written).toMatchObject({ previous: null, value: 'A sly rogue.', before: 'A rogue.' });
    const { changes } = await lib.books.history(id, FIELD.description);
    expect(changes.map(c => c.kind)).toEqual(['set']);
    expect(changes[0].session).not.toBeNull();
    expect(await hashOf()).not.toBe(hash);
    expect((await lib.cards(['history.png']))[0])
        .toMatchObject({ description: 'A sly rogue.', data: { description: 'A sly rogue.' } });

    const again = stored(await edit('description', now => ({ value: `${now} Quick.` })));
    expect(again).toMatchObject({ previous: written.change, value: 'A sly rogue. Quick.' });
    expect(again).not.toHaveProperty('before');
    expect(await lib.cardFieldChange('history.png', 'description', /** @type {bigint} */ (again.change)))
        .toEqual({ before: 'A sly rogue.', after: 'A sly rogue. Quick.' });
    expect(await edit('description', () => ({ refused: 'no' }))).toEqual({ refused: 'no' });
    expect(await lib.editCardField('nobody.png', 'description', () => ({ value: 'x' }), null)).toBe('missing');

    expect(await edit('depth_prompt_depth', () => ({ value: 7 }), null)).toMatchObject({ value: 7, before: 4 });
    const depthPrompt = { prompt: 'Stay sly.', depth: 7, role: 'system' };
    expect((await lib.cards(['history.png']))[0])
        .toMatchObject({ data: { extensions: { depth_prompt: depthPrompt } } });
});

test('two tabs edit a card: writes merge or are refused with the text now; undo lays steps over the rest', async () => {
    await makeCard('rogue.png', 'Rogue');
    for (const session of ['t1', 't2']) {
        const opened = await act(session, 'characterEditor.open', { character: 'rogue.png' });
        expect(opened).not.toHaveProperty('rejected');
    }
    expect(await card('t1')).toMatchObject({
        name: 'Rogue',
        text: { description: 'A rogue.', depth_prompt: 'Stay sly.' },
        values: { depth_prompt_depth: 4 },
    });
    expect(await editor.area.subject(uiUser, 't1')).toEqual({ name: 'Rogue', key: 'character:rogue.png' });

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

    await lib.deleteEntity(TYPE.character, 'rogue.png');
    expect(await editor.area.subject(uiUser, 't1')).toBe('gone');
    expect(await act('t1', write, typed('A sly rogue. Quick.', 'x', 'a3'))).toHaveProperty('rejected');
});

test('a greeting\'s text is written with history, held by the greeting rules, and undone', async () => {
    const data = {
        name: 'Bard', description: '', personality: '', scenario: '', mes_example: '', first_mes: 'Hi',
        alternate_greetings: ['Hello', 'Hey'], tags: [], extensions: {},
    };
    const json = JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data });
    await writeLibraryCard(user, 'bard.png', json, image);
    const [, hello, hey] = (await lib.greetingModel('bard.png')).greetings;
    await act('t3', 'characterEditor.open', { character: 'bard.png' });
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
    const texts = async () => (await lib.greetingModel('bard.png')).greetings.map(g => g.text);
    expect(await texts()).toEqual(['Hi', 'Hello there, friend', 'Hey']);

    expect(await act('t3', 'characterEditor.undo', { field: `greeting:${hello.id}` })).not.toHaveProperty('rejected');
    expect(await texts()).toEqual(['Hi', 'Hello', 'Hey']);
    expect(await act('t3', 'characterEditor.redo', { field: `greeting:${hello.id}` })).not.toHaveProperty('rejected');
    expect(await texts()).toEqual(['Hi', 'Hello there, friend', 'Hey']);
    // The exact-text index follows the history's edits.
    expect(await outcome('t3', write, typedGreeting(hey.id, 'Hey', 'Hello', 'g5')))
        .toEqual({ stored: 'Hello', id: hey.id });
});
