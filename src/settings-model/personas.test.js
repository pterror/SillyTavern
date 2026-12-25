import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { cardOfPersona, personaRecord, personasFromUpstream, recordOfCharacter, statementsOfPersona } from './personas.js';
import { singlesOf } from '../settings-cascade.js';

/** @param {Record<string, any>} record */
const persona = record => ({ description: '', position: 0, depth: 2, role: 0, lorebook: '', title: '', connections: [], ...record });

test('persona_data gives one record per avatar, and whom to play in whose chats', () => {
    const from = personasFromUpstream({
        persona_data: {
            'a.png': persona({ name: 'Ann', description: 'Ann is {{user}}.', lorebook: 'Ann lore', connections: [{ type: 'character', id: 'Bob.png' }, { type: 'group', id: '17' }] }),
            'b.png': persona({ name: 'Bea', position: 4, depth: 1, role: 2, connections: [{ type: 'character', id: 'Cy.png' }] }),
        },
        default_persona: 'b.png', user_avatar: 'a.png', username: 'Bea',
    });
    assert.deepEqual(from.personas, [
        { avatar: 'a.png', record: { name: 'Ann', title: '', description: 'Ann is {{user}}.', position: 0, depth: 2, role: 0, lorebook: 'Ann lore' } },
        { avatar: 'b.png', record: { name: 'Bea', title: '', description: '', position: 4, depth: 1, role: 2, lorebook: '' } },
    ]);
    assert.deepEqual(from.connected, [
        { owner: { type: 'character', id: 'Bob.png' }, persona: 'a.png' },
        { owner: { type: 'group', id: '17' }, persona: 'a.png' },
        { owner: { type: 'character', id: 'Cy.png' }, persona: 'b.png' },
    ]);
    assert.deepEqual([from.inUse, from.username, from.warnings], ['b.png', undefined, []]);
});

test('upstream dictionaries are merged into one record per avatar', () => {
    const from = personasFromUpstream({
        personas: { 'a.png': 'Ann', 'only-name.png': 'Nameless' },
        persona_descriptions: { 'a.png': { description: 'd', position: 0 }, 'only-desc.png': { description: 'x', name: 'From desc' } },
        user_avatar: 'a.png',
    });
    assert.deepEqual(from.personas.map(p => [p.avatar, p.record.name, p.record.description]), [['a.png', 'Ann', 'd'], ['only-name.png', 'Nameless', ''], ['only-desc.png', 'From desc', 'x']]);
});

test('the user name is kept only when no persona has the avatar in use', () => {
    assert.equal(personasFromUpstream({ persona_data: {}, user_avatar: 'user-default.png', username: 'Me' }).username, 'Me');
    assert.equal(personasFromUpstream({ persona_data: { 'user-default.png': persona({ name: 'P' }) }, user_avatar: 'user-default.png', username: 'Stale' }).username, undefined);
    assert.equal(personasFromUpstream({ persona_data: {}, default_persona: null }).inUse, undefined);
});

test('the first persona connected to an owner is kept; other and unknown connections are warned about', () => {
    const from = personasFromUpstream({
        persona_data: {
            'a.png': persona({ name: 'A', connections: [{ type: 'character', id: 'X.png' }, { type: 'character', id: 'X.png' }, { type: 'world', id: 'w' }, null] }),
            'b.png': persona({ name: 'B', connections: [{ type: 'character', id: 'X.png' }] }),
        },
    });
    assert.deepEqual(from.connected, [{ owner: { type: 'character', id: 'X.png' }, persona: 'a.png' }]);
    assert.equal(from.warnings.length, 3);
});

test('a persona survives becoming a character and being exported again', () => {
    for (const given of [
        {},
        { title: 'The first', description: 'd', position: 4, depth: 0, role: 1 },
        { position: 2, role: 2 }, { position: 3 }, { position: 9, depth: 7 },
    ]) {
        const record = personaRecord('Ann', { ...given, lorebook: 'Lore' });
        assert.deepEqual(recordOfCharacter(JSON.parse(cardOfPersona(record)), statementsOfPersona(record), 'Lore'), record);
    }
});

test('a character states only what differs from the defaults', () => {
    assert.deepEqual(statementsOfPersona(personaRecord('A', {})), []);
    assert.deepEqual(singlesOf({ statements: statementsOfPersona(personaRecord('A', { position: 4, depth: 3 })) }), { 'persona/description_position': 'chat', 'persona/description_depth': 3 });
    assert.deepEqual(statementsOfPersona(personaRecord('A', { position: 1 })), [], 'upstream\'s old position after the character is in the prompt');
});
