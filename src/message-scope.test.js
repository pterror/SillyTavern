import assert from 'node:assert/strict';
import { test } from 'node:test';

import { filledChat, scopedContext } from './message-scope.js';

const powerUser = {
    personas: { 'pat.png': 'Pat', 'sam.png': 'Sam' },
    persona_data: { 'pat.png': { description: '{{user}} is tall.' }, 'sam.png': { description: '{{user}} is short.' } },
};
const context = { name1: 'Pat', name2: 'Ann', characterCard: { persona: 'Pat is tall.' } };

test('a message\'s macros are filled in from its scope: its speaker, and the persona it was written with', () => {
    const [user, greeting, other] = filledChat([
        { name: 'Sam', is_user: true, persona: 'sam.png', mes: 'I am {{user}} ({{persona}}), you are {{char}}.', extra: {} },
        { name: 'Bo', is_user: false, mes: 'Hello {{user}}, I am {{char}}.', extra: {} },
        { name: 'Bo', is_user: false, persona: 'gone.png', mes: '{{user}}', extra: {} },
    ], context, powerUser, 'The Inn');
    assert.equal(user.mes, 'I am Sam (Sam is short.), you are The Inn.');
    assert.equal(greeting.mes, 'Hello Pat, I am Bo.', 'one that records no persona is filled with the chat\'s now');
    assert.equal(other.mes, 'Pat', 'a persona no longer the person\'s is the chat\'s now');
});

test('text a model wrote is sent as written; a varying macro a person wrote is sent with the value kept with it', () => {
    const generated = 'and {{user}} {{roll:d6}}';
    const person = '{{user}} {{roll:d6}} ';
    const [reply, continued, sent] = filledChat([
        { name: 'Ann', is_user: false, mes: 'Hi {{user}}, {{roll:d6}}', extra: { api: 'openai' } },
        { name: 'Ann', is_user: false, mes: person + generated, extra: { api: 'openai', generated: [[person.length, person.length + generated.length]], fixed_macros: { '{{roll:d6}}': ['4'] } } },
        { name: 'Pat', is_user: true, mes: '{{random::a::b}} {{user}}', extra: { fixed_macros: { '{{random::a::b}}': ['b'] } } },
    ], context, powerUser, 'Ann');
    assert.equal(reply.mes, 'Hi {{user}}, {{roll:d6}}');
    assert.equal(continued.mes, `Pat 4 ${generated}`);
    assert.equal(sent.mes, 'b Pat');
});

test('a scope with neither a speaker nor a known persona is the context as given, with the chat\'s own name', () => {
    assert.deepEqual(scopedContext(context, { speaker: null, persona: null }, powerUser, 'The Inn'), { ...context, name2: 'The Inn' });
});
