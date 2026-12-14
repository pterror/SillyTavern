import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { TYPE } from '../library-codes.js';
import { personasFromUpstream, personasToUpstream } from './personas.js';

const json = value => JSON.parse(JSON.stringify(value));

/**
 * @param {Record<string, any>} record
 */
function persona(record) {
    return { description: '', position: 0, depth: 2, role: 0, lorebook: '', title: '', connections: [], ...record };
}

test('converts persona_data to one persona per avatar, a connection to its owner\'s statement', () => {
    const persona_data = {
        'a.png': persona({ name: 'Ann', description: 'Ann is {{user}}.', lorebook: 'Ann lore', connections: [{ type: 'character', id: 'Bob.png' }, { type: 'group', id: '17' }] }),
        'b.png': persona({ name: 'Bea', position: 4, depth: 1, role: 2, connections: [{ type: 'character', id: 'Cy.png' }] }),
        'c.png': persona({ name: 'Cy', extra: { kept: true } }),
    };
    const from = personasFromUpstream({ persona_data: structuredClone(persona_data), default_persona: 'b.png', user_avatar: 'b.png', username: 'Bea' });
    assert.deepEqual(from.personas.map(p => [p.type, p.key]), [[TYPE.persona, 'a.png'], [TYPE.persona, 'b.png'], [TYPE.persona, 'c.png']]);
    assert.equal(Object.hasOwn(from.personas[0].values, 'connections'), false);
    assert.deepEqual(from.connected, [
        { owner: { type: 'character', id: 'Bob.png' }, persona: 'a.png' },
        { owner: { type: 'group', id: '17' }, persona: 'a.png' },
        { owner: { type: 'character', id: 'Cy.png' }, persona: 'b.png' },
    ]);
    assert.equal(from.inUse, 'b.png');
    assert.equal(from.username, undefined);
    assert.deepEqual(from.warnings, []);

    const back = personasToUpstream(json(from.personas), { inUse: 'b.png', connected: from.connected });
    assert.deepEqual(back.persona_data, persona_data);
    assert.deepEqual(back.personas, { 'a.png': 'Ann', 'b.png': 'Bea', 'c.png': 'Cy' });
    assert.equal(back.persona_descriptions['a.png'].lorebook, 'Ann lore');
    assert.deepEqual(back.persona_descriptions, back.persona_data);
    assert.equal(back.username, 'Bea');
});

test('merges upstream dictionaries into one persona each', () => {
    const from = personasFromUpstream({
        personas: { 'a.png': 'Ann', 'only-name.png': 'Nameless' },
        persona_descriptions: { 'a.png': { description: 'd', position: 0, connections: [] }, 'only-desc.png': { description: 'x', name: 'From desc' } },
        user_avatar: 'a.png',
    });
    assert.deepEqual(from.personas.map(p => [p.key, p.values.name]), [['a.png', 'Ann'], ['only-name.png', 'Nameless'], ['only-desc.png', 'From desc']]);
    assert.equal(from.personas[0].values.description, 'd');
    assert.equal(from.inUse, 'a.png');
});

test('reads the default persona, else the current one, as the one in use', () => {
    assert.equal(personasFromUpstream({ persona_data: {}, default_persona: 'd.png', user_avatar: 'u.png' }).inUse, 'd.png');
    assert.equal(personasFromUpstream({ persona_data: {}, default_persona: null, user_avatar: 'u.png' }).inUse, 'u.png');
    assert.equal(personasFromUpstream({ persona_data: {} }).inUse, undefined);
});

test('keeps an owner\'s first connected persona, with a warning for the others', () => {
    const from = personasFromUpstream({
        persona_data: {
            'a.png': persona({ name: 'A', connections: [{ type: 'character', id: 'Bob.png' }] }),
            'b.png': persona({ name: 'B', connections: [{ type: 'character', id: 'Bob.png' }] }),
        },
    });
    assert.deepEqual(from.connected, [{ owner: { type: 'character', id: 'Bob.png' }, persona: 'a.png' }]);
    assert.equal(from.warnings.length, 1);
});

test('keeps username only when no persona has the avatar in use', () => {
    const none = personasFromUpstream({ persona_data: {}, user_avatar: 'user-default.png', username: 'Me' });
    assert.equal(none.username, 'Me');
    assert.equal(personasToUpstream([], { inUse: 'user-default.png', username: 'Me' }).username, 'Me');
    const named = personasFromUpstream({ persona_data: { 'user-default.png': persona({ name: 'Persona' }) }, user_avatar: 'user-default.png', username: 'Stale' });
    assert.equal(named.username, undefined);
    assert.equal(personasToUpstream(named.personas, { inUse: 'user-default.png' }).username, 'Persona');
});

test('drops a connection to no character or group with a warning', () => {
    const from = personasFromUpstream({
        persona_data: { 'a.png': persona({ name: 'A', connections: [{ type: 'character', id: 'X.png' }, { type: 'character', id: 'X.png' }, { type: 'world', id: 'w' }, null] }) },
    });
    assert.deepEqual(from.connected, [{ owner: { type: 'character', id: 'X.png' }, persona: 'a.png' }]);
    assert.equal(from.warnings.length, 2);
});
