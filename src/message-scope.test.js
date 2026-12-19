import assert from 'node:assert/strict';
import { test } from 'bun:test';

import { filledChat, scopedContext } from './message-scope.js';

const personas = { 'pat.png': { name: 'Pat', description: '{{user}} is tall.' }, 'sam.png': { name: 'Sam', description: '{{user}} is short.' } };
const context = { name1: 'Pat', name2: 'Ann' };

test('fills names from the message speaker and persona', () => {
    const [user, greeting, other] = filledChat([
        { name: 'Sam', is_user: true, persona: 'sam.png', mes: 'I am {{user}} ({{persona}}), you are {{char}}.', extra: {} },
        { name: 'Bo', is_user: false, mes: 'Hello {{user}}, I am {{char}}.', extra: {} },
        { name: 'Bo', is_user: false, persona: 'gone.png', mes: '{{user}}', extra: {} },
    ], context, personas, 'The Inn');
    assert.equal(user.mes, 'I am Sam ({{persona}}), you are The Inn.', 'other macros unchanged');
    assert.equal(greeting.mes, 'Hello Pat, I am Bo.', 'no recorded persona: uses the chat persona');
    assert.equal(other.mes, 'Pat', 'persona no longer owned: uses the chat persona');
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
    assert.deepEqual(scopedContext(context, { speaker: null, persona: null }, personas, 'The Inn'), { ...context, name2: 'The Inn' });
});
