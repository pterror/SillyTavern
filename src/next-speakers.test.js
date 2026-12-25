import assert from 'node:assert/strict';
import { test } from 'bun:test';

import { nextSpeakers, SpeakerUnknown } from './next-speakers.js';
import { CHOOSING } from './present.js';

const NAMES = ['Ada', 'Bo Barnes', 'Cy', 'Mute', 'Guest'];
const person = (/** @type {string} */ name, muted = false) => ({ id: BigInt(NAMES.indexOf(name) + 1), avatar: `${name}.png`, name, muted });
const ada = person('Ada');
const bo = person('Bo Barnes');
const cy = person('Cy');
const mute = person('Mute', true);

const by = (/** @type {import('./present.js').Person} */ { id, name }, mes = 'Hm.') => ({ name, mes, is_user: false, speaker: String(id) });
const user = (mes = 'Hello.') => ({ name: 'You', mes, is_user: true, speaker: '90' });
const system = { name: 'System', mes: 'Ada and Cy are here.', is_user: false, is_system: true, speaker: 'nobody' };
const narrated = { name: 'Narrator', mes: 'Rain falls.', is_user: false, speaker: 'nobody' };
const unnamed = { name: 'Ada', mes: 'Who wrote this?', is_user: false, speaker: 'unknown' };

/**
 * @param {string} type
 * @param {{ people?: import('./present.js').Person[], speaker?: import('./present.js').Person | null, choosing?: string, allowSelf?: boolean, chat?: Record<string, any>[], typed?: string, talks?: Record<string, number>, random?: number[] | number }} of
 */
async function chosen(type, { people = [ada, bo, cy], speaker = null, choosing = CHOOSING.natural, allowSelf = false, chat = [], typed = '', talks = {}, random = 0.99 }) {
    const rolls = Array.isArray(random) ? [...random] : [];
    const present = /** @type {any} */ ({ people, several: people.length > 1, speaker });
    const speakers = await nextSpeakers(type, present, /** @type {any} */ ({ choosing, allowSelf }), {
        said: { typed, up: async function* () { yield* [...chat].reverse(); } },
        talkativeness: async () => new Map(Object.entries(talks).map(([name, talk]) => [BigInt(NAMES.indexOf(name) + 1), talk])),
        random: () => rolls.shift() ?? (typeof random === 'number' ? random : 0.99),
    });
    return speakers.map(({ id }) => NAMES[Number(id) - 1]);
}

test('whoever is asked speaks alone, also muted or from outside', async () => {
    assert.deepEqual(await chosen('normal', { people: [ada, mute], speaker: mute, choosing: CHOOSING.list }), ['Mute']);
    assert.deepEqual(await chosen('normal', { speaker: person('Guest'), typed: 'Ada?' }), ['Guest']);
});

test('with one person present every way of choosing gives them', async () => {
    for (const choosing of [CHOOSING.natural, CHOOSING.list, CHOOSING.pooled, CHOOSING.manual]) {
        assert.deepEqual(await chosen('normal', { people: [ada], choosing, chat: [user(), by(ada)] }), ['Ada'], choosing);
    }
    for (const type of ['swipe', 'continue', 'quiet', 'impersonate']) assert.deepEqual(await chosen(type, { people: [ada], chat: [unnamed] }), ['Ada'], type);
});

test('list order: everyone who isn\'t muted, in order', async () => {
    assert.deepEqual(await chosen('normal', { people: [cy, mute, ada, bo], choosing: CHOOSING.list, chat: [by(cy)] }), ['Cy', 'Ada', 'Bo Barnes']);
    assert.deepEqual(await chosen('normal', { people: [mute], choosing: CHOOSING.list }), []);
});

test('manual order: nobody after the user wrote, else one at random', async () => {
    assert.deepEqual(await chosen('normal', { choosing: CHOOSING.manual, typed: 'Ada?' }), []);
    assert.deepEqual(await chosen('normal', { people: [ada, mute, cy], choosing: CHOOSING.manual, random: 0.5 }), ['Cy']);
});

test('pooled order: who hasn\'t spoken since the user did, then anyone but the last', async () => {
    const choosing = CHOOSING.pooled;
    assert.deepEqual(await chosen('normal', { choosing, chat: [by(bo), user(), by(ada), system, by(cy)] }), ['Bo Barnes']);
    assert.deepEqual(await chosen('normal', { choosing, chat: [user(), by(ada), by(bo), by(cy)], random: 0 }), ['Ada']);
    assert.deepEqual(await chosen('normal', { choosing, chat: [user(), by(cy), by(bo), by(ada)], random: 0 }), ['Bo Barnes']);
    assert.deepEqual(await chosen('normal', { choosing, chat: [by(ada)], typed: 'Go on.', random: 0 }), ['Ada'], 'after the user writes everyone is in the pool');
});

test('natural order: those named speak first, in the order named', async () => {
    assert.deepEqual(await chosen('normal', { typed: 'Cy, did you see barnes?' }), ['Cy', 'Bo Barnes']);
    assert.deepEqual(await chosen('normal', { chat: [user('Bo?')] }), ['Bo Barnes'], 'the last message when nothing was typed');
    assert.deepEqual(await chosen('normal', { chat: [user('Bo?'), system], random: 0.99 }).then(all => all.length), 1, 'a system message names nobody');
});

test('natural order: the others speak by talkativeness, someone always does', async () => {
    const talks = { Ada: 1, 'Bo Barnes': 0, Cy: 0.4 };
    // Two rolls shuffle three people, then each gets one.
    assert.deepEqual((await chosen('normal', { typed: 'Hello.', talks, random: [0.99, 0.99, 0.9, 0.9, 0.9] })), ['Ada']);
    assert.deepEqual((await chosen('normal', { typed: 'Hello.', talks, random: [0.99, 0.99, 0.9, 0.9, 0.3] })), ['Ada', 'Cy']);
    assert.deepEqual((await chosen('normal', { typed: 'Hello.', random: [0.99, 0.99, 0.4, 0.6, 0.6] })), ['Ada'], 'half the time where it isn\'t set');
    assert.deepEqual((await chosen('normal', { typed: 'Hello.', talks: { Ada: 0, 'Bo Barnes': 0, Cy: 0.1 }, random: 0.99 })), ['Cy'], 'one of those who talk at all');
});

test('natural order: nobody answers themselves unless allowed', async () => {
    const chat = [by(ada, 'I, Ada, think Cy knows.')];
    assert.deepEqual(await chosen('normal', { chat }), ['Cy']);
    assert.deepEqual(await chosen('normal', { chat, allowSelf: true }), ['Ada', 'Cy']);
    assert.deepEqual(await chosen('normal', { chat, typed: 'Ada?' }), ['Ada'], 'the user\'s message is between');
});

test('swipe and continue: whoever wrote the message, by id', async () => {
    for (const type of ['swipe', 'continue']) {
        assert.deepEqual(await chosen(type, { chat: [by(ada), user(), { ...by(bo), name: 'Ada' }] }), ['Bo Barnes']);
        assert.deepEqual(await chosen(type, { chat: [by(cy), user(), system, narrated] }), ['Cy'], 'passing over the user, the system and the narrator');
        assert.deepEqual(await chosen(type, { chat: [user()], random: 0 }), ['Ada'], 'anyone where nobody has spoken');
        await assert.rejects(chosen(type, { chat: [by(cy), unnamed] }), SpeakerUnknown);
    }
});

test('quiet: whoever spoke last, else the first', async () => {
    assert.deepEqual(await chosen('quiet', { chat: [by(cy), user()] }), ['Cy']);
    assert.deepEqual(await chosen('quiet', { chat: [by(cy), unnamed] }), ['Ada']);
});

test('impersonate: anyone', async () => {
    assert.deepEqual(await chosen('impersonate', { chat: [by(ada)], random: 0.5 }), ['Bo Barnes']);
    assert.deepEqual(await chosen('impersonate', { people: [] }), []);
});
