import assert from 'node:assert/strict';
import { test } from 'node:test';

import { filledChat, scopedContext } from './message-scope.js';

const powerUser = {
    personas: { 'pat.png': 'Pat', 'sam.png': 'Sam' },
    persona_data: { 'pat.png': { description: '{{user}} is tall.' }, 'sam.png': { description: '{{user}} is short.' } },
};
const context = { name1: 'Pat', name2: 'Ann' };

test('fills names from the message speaker and persona', () => {
    const [user, greeting, other] = filledChat([
        { name: 'Sam', is_user: true, persona: 'sam.png', mes: 'I am {{user}} ({{persona}}), you are {{char}}.', extra: {} },
        { name: 'Bo', is_user: false, mes: 'Hello {{user}}, I am {{char}}.', extra: {} },
        { name: 'Bo', is_user: false, persona: 'gone.png', mes: '{{user}}', extra: {} },
    ], context, powerUser, 'The Inn');
    assert.equal(user.mes, 'I am Sam ({{persona}}), you are The Inn.', 'any other macro is sent as written');
    assert.equal(greeting.mes, 'Hello Pat, I am Bo.', 'one that records no persona is filled with the chat\'s now');
    assert.equal(other.mes, 'Pat', 'a persona no longer the person\'s is the chat\'s now');
});

test('sends model text as written and what a person wrote filled in, without its bias', () => {
    const generated = 'and {{user}}';
    const person = '{{user}} {{bias "Calmly"}}';
    const [reply, continued, sent] = filledChat([
        { name: 'Ann', is_user: false, mes: 'Hi {{user}}, {{roll:d6}}', extra: { api: 'openai' } },
        { name: 'Ann', is_user: false, mes: person + generated, extra: { api: 'openai', generated: [[person.length, person.length + generated.length]] } },
        { name: 'Pat', is_user: true, mes: '{{random::a::b}} {{user}}{{bias "x"}}', extra: {} },
    ], context, powerUser, 'Ann');
    assert.equal(reply.mes, 'Hi {{user}}, {{roll:d6}}');
    assert.equal(continued.mes, `Pat ${generated}`);
    assert.equal(sent.mes, '{{random::a::b}} Pat');
});

test('falls back to the given context and the chat name', () => {
    assert.deepEqual(scopedContext(context, { speaker: null, persona: null }, powerUser, 'The Inn'), { ...context, name2: 'The Inn' });
});
