import assert from 'node:assert/strict';
import { test } from 'node:test';

import { authoredContent } from './written-messages.js';
import { generatedSpansOf, templateMacrosOf, writtenMacrosOf } from '../public/scripts/written-text.js';

/**
 * @param {string[]} values chosen in turn
 * @returns {import('./written-messages.js').MessageWriter & { asked: string[][] }}
 */
function person(values = ['4', '2', '6']) {
    /** @type {string[][]} */
    const asked = [];
    let next = 0;
    return {
        origin: 'person', persona: 'pat.png', asked,
        fix: async (sources) => {
            asked.push(sources);
            return sources.map(() => values[next++] ?? null);
        },
    };
}

const MODEL = /** @type {const} */ ({ origin: 'model' });
const reply = { name: 'Ann', is_user: false, mes: 'Hi {{user}}, I rolled {{roll:d6}}.', extra: { api: 'openai', model: 'm' } };

test('a generated reply is the model\'s, as upstream\'s marks already say, and its macros are text', async () => {
    const stored = await authoredContent(null, reply, MODEL);
    assert.equal('generated' in stored.extra, false);
    assert.deepEqual(generatedSpansOf(stored), [[0, reply.mes.length]]);
    assert.deepEqual(templateMacrosOf(stored), []);
    assert.equal('persona' in stored, false);
});

test('an edit makes the text the person\'s: its macros are a template, its persona recorded, its new varying macros chosen once', async () => {
    const writer = person();
    const edited = await authoredContent(await authoredContent(null, reply, MODEL), { ...reply, mes: `${reply.mes} {{char}}` }, writer);
    assert.deepEqual(edited.extra.generated, []);
    assert.equal(edited.persona, 'pat.png');
    assert.deepEqual(writer.asked, [['{{roll:d6}}']]);
    assert.deepEqual(edited.extra.fixed_macros, { '{{roll:d6}}': ['4'] });
    assert.deepEqual(templateMacrosOf(edited).map(m => [m.source, m.fixed]), [['{{user}}', undefined], ['{{roll:d6}}', '4'], ['{{char}}', undefined]]);
});

test('an edit keeps the values its text had, and chooses only for the varying macros it adds', async () => {
    const first = person(['1', '2']);
    const sent = await authoredContent(null, { name: 'You', is_user: true, persona: 'sam.png', mes: '{{roll:d20}} and {{roll:d20}}', extra: {} }, first);
    assert.deepEqual(sent.extra.fixed_macros, { '{{roll:d20}}': ['1', '2'] });
    assert.equal(sent.persona, 'sam.png', 'a user message keeps the persona it was sent as');
    const second = person(['9']);
    const edited = await authoredContent(sent, { ...sent, mes: '{{roll:d20}}, then {{random::a::b}}, and {{roll:d20}}', extra: { ...sent.extra } }, second);
    assert.deepEqual(second.asked, [['{{random::a::b}}']]);
    assert.deepEqual(edited.extra.fixed_macros, { '{{roll:d20}}': ['1', '2'], '{{random::a::b}}': ['9'] });
    const kept = await authoredContent(edited, { ...edited, extra: { ...edited.extra, fixed_macros: { '{{roll:d20}}': ['x', 'y'] } } }, person([]));
    assert.deepEqual(kept.extra.fixed_macros, edited.extra.fixed_macros, 'a write that keeps the text keeps what it records');
});

test('a varying macro stored before values were kept is filled in when sent until an edit adds it again', async () => {
    const before = { name: 'You', is_user: true, mes: 'roll {{roll:d6}}', extra: {} };
    const edited = await authoredContent(before, { ...before, mes: 'roll {{roll:d6}}!' }, person(['3']));
    assert.equal('fixed_macros' in edited.extra, false);
    assert.equal(templateMacrosOf(edited)[0].fixed, null);
});

test('a continuation of what a person wrote is the model\'s after it, the person\'s part kept with its values', async () => {
    const edited = await authoredContent(await authoredContent(null, reply, MODEL), { ...reply, mes: 'Hello {{user}} {{roll:d6}}' }, person(['5']));
    const continued = await authoredContent(edited, { ...edited, mes: 'Hello {{user}} {{roll:d6}} and {{char}} said {{user}}', extra: { ...edited.extra } }, MODEL);
    assert.deepEqual(continued.extra.generated, [['Hello {{user}} {{roll:d6}}'.length, continued.mes.length]]);
    assert.equal(continued.persona, 'pat.png');
    assert.deepEqual(templateMacrosOf(continued).map(m => [m.source, m.fixed]), [['{{user}}', undefined], ['{{roll:d6}}', '5']]);
    assert.deepEqual(writtenMacrosOf(continued), { generated: continued.extra.generated, fixed: [['Hello {{user}} '.length, '5']] });
});

test('a greeting a person stores records the persona the chat is with', async () => {
    const stored = await authoredContent(null, { name: 'Ann', is_user: false, mes: 'Welcome, {{user}}.', extra: {} }, person());
    assert.equal(stored.persona, 'pat.png');
    assert.equal('generated' in stored.extra, false);
});

test('a text written as upstream wrote it is the model\'s when upstream\'s generation marks it, else as it records', async () => {
    const imported = await authoredContent(null, reply, null);
    assert.deepEqual(generatedSpansOf(imported), [[0, reply.mes.length]]);
    const exported = await authoredContent(null, { ...reply, extra: { ...reply.extra, generated: [] } }, null);
    assert.deepEqual(exported.extra.generated, []);
    const greeting = await authoredContent(null, { name: 'Ann', is_user: false, mes: 'Hi {{user}}', extra: {} }, null);
    assert.deepEqual(generatedSpansOf(greeting), []);
    assert.equal('persona' in greeting, false);
});
