import assert from 'node:assert/strict';
import { mock, test } from 'bun:test';

/** @typedef {import('./message-scope.js').TextScope} TextScope */

/** @type {{ scope: TextScope, macros: string[] }[]} */
const scopeRequests = [];
mock.module('./endpoints/macros.js', () => ({
    macroValuesIn: async (/** @type {any} */ _directories, /** @type {any} */ _place, /** @type {TextScope} */ scope, /** @type {string[]} */ macros) => {
        scopeRequests.push({ scope, macros });
        return {
            values: macros.map(source => `${source}@${scope.speaker ?? scope.user}`),
            about: macros.includes('{{user}}') ? { user: `about@${scope.speaker}` } : {},
        };
    },
}));

const { sentMacroValues } = await import('./message-macros.js');

const place = {};

test('resolves name macros once per speaker', async () => {
    scopeRequests.length = 0;
    const messages = [
        { name: 'You', is_user: true, mes: 'Hi {{char}}', extra: {} },
        { name: 'Ann', is_user: false, mes: 'Hello {{user}} {{random::a::b}}', extra: { reasoning: 'Think of {{user}}' } },
        { name: 'Ann', is_user: false, mes: 'And {{ Char }}', extra: {} },
    ];
    const scopeValues = await sentMacroValues(/** @type {any} */ ({}), place, messages);
    assert.deepEqual(scopeValues, [
        { speaker: null, persona: null, user: 'You', values: { '{{char}}': '{{char}}@You' } },
        { speaker: 'Ann', persona: null, user: null, values: { '{{user}}': '{{user}}@Ann', '{{ Char }}': '{{ Char }}@Ann' }, about: { user: 'about@Ann' } },
    ]);
    assert.deepEqual(scopeRequests.map(each => each.scope.speaker), [null, 'Ann']);
    assert.equal(messages.some(message => 'macro_values' in message.extra), false);
});

test('a scope is also who the user played', async () => {
    const said = { name: 'Bo', is_user: true, mes: '{{user}}', extra: {} };
    const values = await sentMacroValues(/** @type {any} */ ({}), place, [{ ...said, speaker: '7' }, { ...said, speaker: '8' }, { ...said, speaker: '7' }]);
    assert.deepEqual(values?.map(each => each.persona), ['7', '8']);
});
