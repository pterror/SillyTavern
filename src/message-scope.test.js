import assert from 'node:assert/strict';
import { test } from 'bun:test';

import { filledChat, scopedContext } from './message-scope.js';

const personas = { 1: { name: 'Pat' }, 2: { name: 'Sam' } };
const context = { name1: 'Pat', name2: 'Ann' };

test('fills names from the message speaker and persona', () => {
    const [user, greeting, other, nobody] = filledChat([
        { name: 'Sam', is_user: true, speaker: '2', mes: 'I am {{user}} ({{persona}}), you are {{char}}.', extra: {} },
        { name: 'Bo', is_user: false, mes: 'Hello {{user}}, I am {{char}}.', extra: {} },
        { name: 'Bo', is_user: false, persona: '9', mes: '{{user}}', extra: {} },
        { name: 'Kim', is_user: true, speaker: 'nobody', mes: '{{user}}', extra: {} },
    ], context, personas, 'The Inn');
    assert.equal(user.mes, 'I am Sam ({{persona}}), you are The Inn.', 'other macros unchanged');
    assert.equal(greeting.mes, 'Hello Pat, I am Bo.', 'no recorded persona: uses the chat persona');
    assert.equal(other.mes, 'Pat', 'played character is gone: uses the chat persona');
    assert.equal(nobody.mes, 'Kim', 'written as no character: uses the name on the message');
});

test('model text unchanged; user text filled, bias removed', () => {
    const generated = 'and {{user}}';
    const person = '{{user}} {{bias "Calmly"}}';
    const [reply, continued, sent] = filledChat([
        { name: 'Ann', is_user: false, mes: 'Hi {{user}}, {{roll:d6}}', extra: { api: 'openai' } },
        { name: 'Ann', is_user: false, mes: person + generated, extra: { api: 'openai', generated: [[person.length, person.length + generated.length]] } },
        { name: 'Pat', is_user: true, mes: '{{random::a::b}} {{user}}{{bias "x"}}', extra: {} },
    ], context, personas, 'Ann');
    assert.equal(reply.mes, 'Hi {{user}}, {{roll:d6}}');
    assert.equal(continued.mes, `Pat ${generated}`);
    assert.equal(sent.mes, '{{random::a::b}} Pat');
});

test('falls back to context and chat name', () => {
    assert.deepEqual(scopedContext(context, { speaker: null, persona: null, user: null }, personas, 'The Inn'), { ...context, name2: 'The Inn' });
});
