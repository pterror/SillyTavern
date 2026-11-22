import assert from 'node:assert/strict';
import { test } from 'node:test';

import { authoredContent } from './message-authorship.js';
import { generatedSpansOf, templateMacrosOf, macroAuthorshipOf } from '../public/scripts/text-authorship.js';

/**
 * @param {string[]} values chosen in turn
 * @returns {import('./message-authorship.js').MessageWriter & { fixRequests: string[][] }}
 */
function person(values = ['4', '2', '6']) {
    /** @type {string[][]} */
    const fixRequests = [];
    let next = 0;
    return {
        origin: 'person', persona: 'pat.png', fixRequests,
        fix: async (sources) => {
            fixRequests.push(sources);
            return sources.map(() => values[next++] ?? null);
        },
    };
}

const MODEL = /** @type {const} */ ({ origin: 'model' });
const reply = { name: 'Ann', is_user: false, mes: 'Hi {{user}}, I rolled {{roll:d6}}.', extra: { api: 'openai', model: 'm' } };

test('marks a generated reply as model text with plain macros', async () => {
    const stored = await authoredContent(null, reply, MODEL);
    assert.equal('generated' in stored.extra, false);
    assert.deepEqual(generatedSpansOf(stored), [[0, reply.mes.length]]);
    assert.deepEqual(templateMacrosOf(stored), []);
    assert.equal('persona' in stored, false);
});

test('makes an edit user-written and fixes its new random macros once', async () => {
    const writer = person();
    const edited = await authoredContent(await authoredContent(null, reply, MODEL), { ...reply, mes: `${reply.mes} {{char}}` }, writer);
    assert.deepEqual(edited.extra.generated, []);
    assert.equal(edited.persona, 'pat.png');
    assert.deepEqual(writer.fixRequests, [['{{roll:d6}}']]);
    assert.deepEqual(edited.extra.fixed_macros, { '{{roll:d6}}': ['4'] });
    assert.deepEqual(templateMacrosOf(edited).map(m => [m.source, m.fixed]), [['{{user}}', undefined], ['{{roll:d6}}', '4'], ['{{char}}', undefined]]);
});

test('keeps fixed macro values and asks only for added macros', async () => {
    const first = person(['1', '2']);
    const sent = await authoredContent(null, { name: 'You', is_user: true, persona: 'sam.png', mes: '{{roll:d20}} and {{roll:d20}}', extra: {} }, first);
    assert.deepEqual(sent.extra.fixed_macros, { '{{roll:d20}}': ['1', '2'] });
    assert.equal(sent.persona, 'sam.png', 'a user message keeps the persona it was sent as');
    const second = person(['9']);
    const edited = await authoredContent(sent, { ...sent, mes: '{{roll:d20}}, then {{random::a::b}}, and {{roll:d20}}', extra: { ...sent.extra } }, second);
    assert.deepEqual(second.fixRequests, [['{{random::a::b}}']]);
    assert.deepEqual(edited.extra.fixed_macros, { '{{roll:d20}}': ['1', '2'], '{{random::a::b}}': ['9'] });
    const kept = await authoredContent(edited, { ...edited, extra: { ...edited.extra, fixed_macros: { '{{roll:d20}}': ['x', 'y'] } } }, person([]));
    assert.deepEqual(kept.extra.fixed_macros, edited.extra.fixed_macros, 'a write that keeps the text keeps what it records');
});

test('leaves a macro stored before fixing unfixed after an edit', async () => {
    const before = { name: 'You', is_user: true, mes: 'roll {{roll:d6}}', extra: {} };
    const edited = await authoredContent(before, { ...before, mes: 'roll {{roll:d6}}!' }, person(['3']));
    assert.equal('fixed_macros' in edited.extra, false);
    assert.equal(templateMacrosOf(edited)[0].fixed, null);
});

test('marks a continuation of user text as generated after it', async () => {
    const edited = await authoredContent(await authoredContent(null, reply, MODEL), { ...reply, mes: 'Hello {{user}} {{roll:d6}}' }, person(['5']));
    const continued = await authoredContent(edited, { ...edited, mes: 'Hello {{user}} {{roll:d6}} and {{char}} said {{user}}', extra: { ...edited.extra } }, MODEL);
    assert.deepEqual(continued.extra.generated, [['Hello {{user}} {{roll:d6}}'.length, continued.mes.length]]);
    assert.equal(continued.persona, 'pat.png');
    assert.deepEqual(templateMacrosOf(continued).map(m => [m.source, m.fixed]), [['{{user}}', undefined], ['{{roll:d6}}', '5']]);
    assert.deepEqual(macroAuthorshipOf(continued), { generated: continued.extra.generated, fixed: [['Hello {{user}} '.length, '5']] });
});

test('records the chat persona on a user-stored greeting', async () => {
    const stored = await authoredContent(null, { name: 'Ann', is_user: false, mes: 'Welcome, {{user}}.', extra: {} }, person());
    assert.equal(stored.persona, 'pat.png');
    assert.equal('generated' in stored.extra, false);
});

test('follows upstream generation marks without a writer', async () => {
    const imported = await authoredContent(null, reply, null);
    assert.deepEqual(generatedSpansOf(imported), [[0, reply.mes.length]]);
    const exported = await authoredContent(null, { ...reply, extra: { ...reply.extra, generated: [] } }, null);
    assert.deepEqual(exported.extra.generated, []);
    const greeting = await authoredContent(null, { name: 'Ann', is_user: false, mes: 'Hi {{user}}', extra: {} }, null);
    assert.deepEqual(generatedSpansOf(greeting), []);
    assert.equal('persona' in greeting, false);
});
