import assert from 'node:assert/strict';
import { test } from 'bun:test';

import { authoredContent } from './message-authorship.js';
import { generatedSpansOf, macroAuthorshipOf } from '../public/scripts/text-authorship.js';

/** @type {import('./message-authorship.js').MessageWriter} */
const PERSON = { origin: 'person', persona: 'pat.png' };
const MODEL = /** @type {const} */ ({ origin: 'model' });
const reply = { name: 'Ann', is_user: false, mes: 'Hi {{user}}, I rolled {{roll:d6}}.', extra: { api: 'openai', model: 'm' } };

test('marks a generated reply as model text', () => {
    const stored = authoredContent(null, reply, MODEL);
    assert.equal('generated' in stored.extra, false);
    assert.deepEqual(generatedSpansOf(stored), [[0, reply.mes.length]]);
    assert.equal('persona' in stored, false);
});

test('makes an edit user-written', () => {
    const edited = authoredContent(authoredContent(null, reply, MODEL), { ...reply, mes: `${reply.mes} {{char}}` }, PERSON);
    assert.deepEqual(edited.extra.generated, []);
    assert.equal(edited.persona, 'pat.png');
    assert.equal(macroAuthorshipOf(edited), null);
});

test('text-preserving write keeps authorship', () => {
    const generated = authoredContent(null, reply, MODEL);
    const kept = authoredContent(generated, { ...generated, extra: { ...generated.extra, generated: [] } }, PERSON);
    assert.equal('generated' in kept.extra, false, 'text-preserving write keeps extra.generated');
});

test('continuation of user text: generated range after it', () => {
    const edited = authoredContent(authoredContent(null, reply, MODEL), { ...reply, mes: 'Hello {{user}}' }, PERSON);
    const continued = authoredContent(edited, { ...edited, mes: 'Hello {{user}} and {{char}} said {{user}}', extra: { ...edited.extra } }, MODEL);
    assert.deepEqual(continued.extra.generated, [['Hello {{user}}'.length, continued.mes.length]]);
    assert.equal(continued.persona, 'pat.png');
    assert.deepEqual(macroAuthorshipOf(continued), { generated: continued.extra.generated });
});

test('a user message says who wrote it by its speaker alone', () => {
    const sent = authoredContent(null, { name: 'You', speaker: '12', is_user: true, mes: 'Hi {{char}}', extra: {} }, PERSON);
    assert.equal(sent.speaker, '12');
    assert.equal('persona' in sent, false);
});

test('user-stored greeting gets the chat persona', () => {
    const stored = authoredContent(null, { name: 'Ann', is_user: false, mes: 'Welcome, {{user}}.', extra: {} }, PERSON);
    assert.equal(stored.persona, 'pat.png');
    assert.equal('generated' in stored.extra, false);
});

test('no writer: uses upstream generation marks', () => {
    const imported = authoredContent(null, reply, null);
    assert.deepEqual(generatedSpansOf(imported), [[0, reply.mes.length]]);
    const exported = authoredContent(null, { ...reply, extra: { ...reply.extra, generated: [] } }, null);
    assert.deepEqual(exported.extra.generated, []);
    const greeting = authoredContent(null, { name: 'Ann', is_user: false, mes: 'Hi {{user}}', extra: {} }, null);
    assert.deepEqual(generatedSpansOf(greeting), []);
    assert.equal('persona' in greeting, false);
});
